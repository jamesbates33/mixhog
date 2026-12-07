#pragma once
#include <juce_core/juce_core.h>
#include <juce_data_structures/juce_data_structures.h>
#include <juce_events/juce_events.h>

namespace jambi
{

/** Settings shared by every instance of the plugin (stored in the user's app-data folder),
    and the optional read-only link to the MixHog site. */
class Link
{
public:
    Link();

    juce::PropertiesFile& props() { return *file; }

    // ---- link
    bool isLinked() const;
    juce::String site() const;             // e.g. https://mixhog.app/
    /** Parse a MIXHOG1.<site>.<token> code (JAMBI1. from before the rename too) from the Settings page. Returns an error or "". */
    juce::String setCode (const juce::String& code);
    void unlink();

    struct Response { int status = 0; juce::var json; juce::String error; };
    /** Blocking GET of site + path with the token. Call on a background thread. */
    Response get (const juce::String& path) const;
    /** Blocking download to a file. Returns an error or "". */
    juce::String download (const juce::String& path, const juce::File& dest) const;

    juce::File refCacheDir() const;

private:
    std::unique_ptr<juce::PropertiesFile> file;
    juce::URL url (const juce::String& path) const;
    juce::String headers() const;
};

} // namespace jambi
