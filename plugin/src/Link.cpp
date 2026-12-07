#include "Link.h"

namespace jambi
{

static juce::PropertiesFile::Options propOptions (const juce::String& name)
{
    juce::PropertiesFile::Options o;
    o.applicationName = name;
    o.filenameSuffix = ".settings";
   #if JUCE_LINUX
    o.folderName = ".config/" + name; // JUCE would otherwise use ~/<name>
   #else
    o.folderName = name;
   #endif
    o.osxLibrarySubFolder = "Application Support";
    o.processLock = nullptr;
    return o;
}

// MixHog/MixHog.settings; the first run after the rename copies Jambi/Jambi.settings across
static juce::PropertiesFile::Options settingsOptions()
{
    auto o = propOptions ("MixHog");
    const auto now = o.getDefaultFile();
    const auto old = propOptions ("Jambi").getDefaultFile();
    if (! now.existsAsFile() && old.existsAsFile() && now.getParentDirectory().createDirectory())
        old.copyFileTo (now);
    return o;
}

Link::Link() : file (std::make_unique<juce::PropertiesFile> (settingsOptions())) {}

bool Link::isLinked() const { return file->getValue ("site").isNotEmpty() && file->getValue ("token").isNotEmpty(); }
juce::String Link::site() const { return file->getValue ("site"); }

static juce::String fromB64Url (juce::String s)
{
    s = s.replaceCharacter ('-', '+').replaceCharacter ('_', '/');
    while (s.length() % 4 != 0) s << "=";
    juce::MemoryOutputStream out;
    if (! juce::Base64::convertFromBase64 (out, s)) return {};
    return out.toString();
}

juce::String Link::setCode (const juce::String& codeIn)
{
    const auto code = codeIn.trim();
    juce::StringArray parts;
    parts.addTokens (code, ".", "");
    if (parts.size() != 3 || (parts[0] != "MIXHOG1" && parts[0] != "JAMBI1"))
        return "That isn't a MixHog link code. Copy it from the site: Settings → Mix bus plugin.";
    auto s = fromB64Url (parts[1]);
    if (! (s.startsWith ("https://") || s.startsWith ("http://localhost") || s.startsWith ("http://127.0.0.1")))
        return "The link code has a bad site address.";
    if (! s.endsWithChar ('/')) s << "/";
    const auto token = parts[2];
    if (token.length() < 32 || ! token.containsOnly ("0123456789abcdef"))
        return "The link code is incomplete. Copy the whole code.";
    file->setValue ("site", s);
    file->setValue ("token", token);
    file->saveIfNeeded();
    return {};
}

void Link::unlink()
{
    file->removeValue ("token");
    file->saveIfNeeded();
}

juce::URL Link::url (const juce::String& path) const { return juce::URL (site() + path); }
juce::String Link::headers() const { return "X-MixHog-Token: " + file->getValue ("token") + "\r\nAccept: application/json"; }

Link::Response Link::get (const juce::String& path) const
{
    Response r;
    if (! isLinked()) { r.error = "Not linked"; return r; }
    auto stream = url (path).createInputStream (juce::URL::InputStreamOptions (juce::URL::ParameterHandling::inAddress)
                                                    .withExtraHeaders (headers())
                                                    .withConnectionTimeoutMs (15000)
                                                    .withStatusCode (&r.status));
    if (stream == nullptr) { r.error = "Can't reach " + site(); return r; }
    const auto text = stream->readEntireStreamAsString();
    r.json = juce::JSON::parse (text);
    if (r.status == 401 || r.status == 403)
        r.error = "The site refused the link code (made a new one?). Paste the latest code in Settings.";
    else if (r.status < 200 || r.status >= 300)
        r.error = r.json.getProperty ("error", "HTTP " + juce::String (r.status)).toString();
    return r;
}

juce::String Link::download (const juce::String& path, const juce::File& dest) const
{
    if (! isLinked()) return "Not linked";
    int status = 0;
    auto stream = url (path).createInputStream (juce::URL::InputStreamOptions (juce::URL::ParameterHandling::inAddress)
                                                    .withExtraHeaders ("X-MixHog-Token: " + file->getValue ("token"))
                                                    .withConnectionTimeoutMs (15000)
                                                    .withStatusCode (&status));
    if (stream == nullptr) return "Can't reach " + site();
    if (status < 200 || status >= 300) return "Download failed (HTTP " + juce::String (status) + ")";
    dest.getParentDirectory().createDirectory();
    const auto tmp = dest.getSiblingFile (dest.getFileName() + ".part");
    {
        juce::FileOutputStream out (tmp);
        if (! out.openedOk()) return "Can't write " + tmp.getFullPathName();
        out.setPosition (0);
        out.truncate();
        out.writeFromInputStream (*stream, -1);
        out.flush();
    }
    if (! tmp.moveFileTo (dest)) return "Can't save " + dest.getFullPathName();
    return {};
}

juce::File Link::refCacheDir() const { return file->getFile().getParentDirectory().getChildFile ("refs"); }

} // namespace jambi
