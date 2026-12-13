#include "PluginEditor.h"
#include "BinaryData.h"
#include <cstdlib>

namespace
{
juce::var obj (std::initializer_list<std::pair<const char*, juce::var>> props)
{
    auto* o = new juce::DynamicObject();
    for (auto& [k, v] : props) o->setProperty (k, v);
    return juce::var (o);
}

juce::String b64 (const std::vector<float>& v) { return juce::Base64::toBase64 (v.data(), v.size() * sizeof (float)); }

juce::String mimeFor (const juce::String& path)
{
    if (path.endsWith (".html")) return "text/html";
    if (path.endsWith (".js")) return "text/javascript";
    if (path.endsWith (".css")) return "text/css";
    if (path.endsWith (".json")) return "application/json";
    return "application/octet-stream";
}

std::vector<std::byte> bytesOf (const juce::String& s)
{
    const auto* c = s.toRawUTF8();
    const auto n = std::strlen (c);
    std::vector<std::byte> out (n);
    std::memcpy (out.data(), c, n);
    return out;
}

const char* captureName (JambiProcessor::Capture c)
{
    switch (c)
    {
        case JambiProcessor::Capture::armed: return "armed";
        case JambiProcessor::Capture::recording: return "recording";
        case JambiProcessor::Capture::done: return "done";
        default: return "idle";
    }
}
} // namespace

JambiEditor::JambiEditor (JambiProcessor& p) : AudioProcessorEditor (p), proc (p), web (options())
{
    addAndMakeVisible (web);
    auto& props = proc.link.props();
    setResizable (true, true);
    setResizeLimits (760, 520, 2600, 1800);
    setSize (props.getIntValue ("w", 1180), props.getIntValue ("h", 800));
    web.goToURL (juce::WebBrowserComponent::getResourceProviderRoot() + "index.html");
}

JambiEditor::~JambiEditor()
{
    *alive = false;
    auto& props = proc.link.props();
    props.setValue ("w", getWidth());
    props.setValue ("h", getHeight());
    props.saveIfNeeded();
}

void JambiEditor::resized() { web.setBounds (getLocalBounds()); }

void JambiEditor::completeAsync (Completion done, juce::var v)
{
    juce::MessageManager::callAsync ([a = alive, done, v] { if (*a) done (v); });
}

void JambiEditor::later (std::function<juce::var()> work, Completion done)
{
    proc.jobs.addJob ([a = alive, work, done]
    {
        auto v = work();
        juce::MessageManager::callAsync ([a, done, v] { if (*a) done (v); });
    });
}

//============================================================================== resources
std::optional<juce::WebBrowserComponent::Resource> JambiEditor::resource (const juce::String& urlPath)
{
    auto path = urlPath.upToFirstOccurrenceOf ("?", false, false).fromLastOccurrenceOf ("/", false, false);
    if (path.isEmpty()) path = "index.html";

    if (path == "capture.json" || path == "capture.bin")
    {
        int frames = 0; double sr = 0;
        auto bytes = proc.captureBytes (frames, sr);
        if (path == "capture.bin") return juce::WebBrowserComponent::Resource { std::move (bytes), "application/octet-stream" };
        return juce::WebBrowserComponent::Resource { bytesOf (juce::JSON::toString (obj ({ { "sampleRate", sr }, { "frames", frames } }), true)), "application/json" };
    }
    if (path == "ref.json" || path == "ref.bin")
    {
        std::optional<juce::WebBrowserComponent::Resource> r;
        proc.ref.withData ([&] (const jambi::Reference::Data* d)
        {
            if (d == nullptr) return;
            const int n = d->audio.getNumSamples();
            if (path == "ref.json")
                r = juce::WebBrowserComponent::Resource { bytesOf (juce::JSON::toString (obj ({ { "sampleRate", d->rate }, { "frames", n }, { "name", d->name } }), true)), "application/json" };
            else
            {
                std::vector<std::byte> out ((size_t) n * 2 * sizeof (float));
                std::memcpy (out.data(), d->audio.getReadPointer (0), (size_t) n * sizeof (float));
                std::memcpy (out.data() + (size_t) n * sizeof (float), d->audio.getReadPointer (1), (size_t) n * sizeof (float));
                r = juce::WebBrowserComponent::Resource { std::move (out), "application/octet-stream" };
            }
        });
        return r;
    }

    for (int i = 0; i < BinaryData::namedResourceListSize; ++i)
    {
        if (path != BinaryData::originalFilenames[i]) continue;
        int size = 0;
        const char* data = BinaryData::getNamedResource (BinaryData::namedResourceList[i], size);
        std::vector<std::byte> out ((size_t) size);
        std::memcpy (out.data(), data, (size_t) size);
        return juce::WebBrowserComponent::Resource { std::move (out), mimeFor (path) };
    }
    return std::nullopt;
}

//============================================================================== state for the UI
juce::var JambiEditor::refInfo()
{
    using S = jambi::Reference::State;
    const auto st = proc.ref.getState();
    return obj ({
        { "state", st == S::ready ? "ready" : st == S::loading ? "loading" : st == S::failed ? "failed" : "empty" },
        { "name", proc.ref.getName() },
        { "path", proc.ref.getFile().getFullPathName() },
        { "duration", proc.ref.getDuration() },
        { "pos", proc.ref.lastPosSec.load() },
        { "mode", proc.ref.mode.load() == (int) jambi::Reference::Mode::free ? "free" : "sync" },
        { "offset", proc.ref.offsetSec.load() },
        { "error", proc.ref.getError() },
    });
}

juce::var JambiEditor::captureInfo()
{
    return obj ({ { "state", captureName (proc.captureState()) }, { "seconds", proc.captureSeconds() }, { "overflow", proc.captureClipped() } });
}

juce::var JambiEditor::frame (bool withScope, bool withOverlap)
{
    std::vector<float> m, s;
    proc.spectrum (m, s);
    juce::Array<juce::var> segs;
    proc.popSegments (segs);
    auto o = obj ({
        { "rate", proc.getRate() },
        { "binHz", proc.getRate() / JambiProcessor::fftSize },
        { "mid", b64 (m) },
        { "side", b64 (s) },
        { "segs", segs },
        { "playing", proc.isHostPlaying() },
        { "transport", proc.hasHostTransport() },
        { "time", proc.hostTimeSec() },
        { "monitor", proc.monitorRef.load() ? "ref" : "mix" },
        { "listen", proc.listen.load() },
        { "external", proc.isExternal() },
        { "capture", captureInfo() },
        { "ref", refInfo() },
    });
    if (withOverlap)
    {
        // Overlap tab: A (this track) and B (the sidechain)
        auto* d = o.getDynamicObject();
        d->setProperty ("sc", obj ({ { "connected", proc.sidechainConnected() }, { "level", proc.sidechainLevel() } }));
        if (proc.sidechainConnected())
        {
            std::vector<float> a, b;
            proc.overlapSpectra (a, b);
            d->setProperty ("ovA", b64 (a));
            d->setProperty ("ovB", b64 (b));
        }
    }
    if (withScope)
    {
        std::vector<float> L, R;
        proc.scope (L, R);
        o.getDynamicObject()->setProperty ("scopeL", b64 (L));
        o.getDynamicObject()->setProperty ("scopeR", b64 (R));
    }
    return o;
}

// Linux standalone, monitoring an output: solo and mono/side need the audio routed through the
// app. That talks to the sound server, so it runs off the message thread.
void JambiEditor::routeLater (Completion done)
{
    if (! proc.isExternal()) { done (true); return; }
    later ([this]
    {
        const auto error = proc.updateRouting();
        auto info = proc.monitorSourceInfo();
        info.getDynamicObject()->setProperty ("error", error);
        return info;
    }, done);
}

juce::var JambiEditor::info()
{
    auto& props = proc.link.props();
    return obj ({
        { "version", JAMBI_VERSION },
        { "settings", props.getValue ("ui", "{}") },
        { "project", proc.uiState.isNotEmpty() ? proc.uiState : juce::String ("{}") },
        { "linked", proc.link.isLinked() },
        { "site", proc.link.site() },
        { "standalone", juce::JUCEApplicationBase::isStandaloneApp() },
        { "os", (juce::SystemStats::getOperatingSystemType() & juce::SystemStats::Windows) != 0 ? "windows" : "linux" },
    });
}

//============================================================================== bridge
juce::WebBrowserComponent::Options JambiEditor::options()
{
    using O = juce::WebBrowserComponent::Options;
   #if JUCE_LINUX
    // WebKitGTK's DMA-BUF renderer can leave the embedded page blank (white) under XWayland
    // and some compositors. The web view runs in a child process that inherits this.
    setenv ("WEBKIT_DISABLE_DMABUF_RENDERER", "1", 0);
   #endif
    auto dataDir = proc.link.props().getFile().getParentDirectory().getChildFile ("WebView2");
    auto str = [] (const juce::Array<juce::var>& a, int i) { return i < a.size() ? a[i].toString() : juce::String(); };

    return O {}
        .withBackend (O::Backend::webview2)
        .withWinWebView2Options (O::WinWebView2 {}
                                     .withUserDataFolder (dataDir)
                                     .withStatusBarDisabled()
                                     .withBackgroundColour (juce::Colour (0xff0a0e0f)))
        .withNativeIntegrationEnabled()
        .withKeepPageLoadedWhenBrowserIsHidden()
        .withResourceProvider ([this] (const juce::String& path) { return resource (path); })

        .withNativeFunction ("frame", [this] (auto& args, Completion done)
        { done (frame (args.size() > 0 && (bool) args[0], args.size() > 1 && (bool) args[1])); })

        .withNativeFunction ("info", [this] (auto&, Completion done) { done (info()); })

        .withNativeFunction ("log", [] (auto& args, Completion done)
        {
            // page errors / self-test lines, visible when the standalone runs from a terminal
            std::fprintf (stderr, "[mixhog-ui] %s\n", args.size() ? args[0].toString().toRawUTF8() : "");
            done (true);
        })

        .withNativeFunction ("saveSettings", [this] (auto& args, Completion done)
        {
            proc.link.props().setValue ("ui", args.size() ? args[0].toString() : "{}");
            proc.link.props().saveIfNeeded();
            done (true);
        })

        .withNativeFunction ("saveProject", [this] (auto& args, Completion done)
        {
            proc.uiState = args.size() ? args[0].toString() : juce::String();
            done (true);
        })

        .withNativeFunction ("setMonitor", [this] (auto& args, Completion done)
        { proc.monitorRef = args.size() && args[0].toString() == "ref"; done (true); })

        .withNativeFunction ("setListen", [this] (auto& args, Completion done)
        { proc.listen = args.size() ? juce::jlimit (0, 2, (int) args[0]) : 0; routeLater (done); })

        .withNativeFunction ("setSolo", [this] (auto& args, Completion done)
        {
            // setSolo([lo, hi, lo, hi, ...]) for several ranges (J.soloRuns), or the old setSolo(lo, hi).
            // Each hi goes to 0 first so the audio thread never sees a half-updated range.
            float lo[jambi::SoloBands::R] {}, hi[jambi::SoloBands::R] {};
            if (args.size() > 0 && args[0].isArray())
            {
                const auto* a = args[0].getArray();
                for (int r = 0; r < jambi::SoloBands::R && 2 * r + 1 < a->size(); ++r)
                    { lo[r] = (float) (double) (*a)[2 * r]; hi[r] = (float) (double) (*a)[2 * r + 1]; }
            }
            else
            {
                lo[0] = args.size() > 0 ? (float) (double) args[0] : 0.0f;
                hi[0] = args.size() > 1 ? (float) (double) args[1] : 0.0f;
            }
            for (int r = 0; r < jambi::SoloBands::R; ++r) { proc.soloHi[r] = 0.0f; proc.soloLo[r] = lo[r]; proc.soloHi[r] = hi[r]; }
            routeLater (done);
        })

        .withNativeFunction ("setMatch", [this] (auto& args, Completion done)
        {
            // setMatch(gains[30], q, levelDb) from J.matchEq(); no gains = off
            const auto* g = args.size() > 0 ? args[0].getArray() : nullptr;
            const bool on = g != nullptr && g->size() == jambi::MatchEq::N;
            for (int i = 0; i < jambi::MatchEq::N; ++i)
                proc.matchGain[i] = on ? (float) (double) (*g)[i] : 0.0f;
            if (args.size() > 1) proc.matchQ = (float) (double) args[1];
            proc.matchLevel = on && args.size() > 2 ? (float) (double) args[2] : 0.0f;
            const bool was = proc.matchOn.exchange (on);
            if (was != on) routeLater (done); else done (true);
        })

        .withNativeFunction ("monitorSources", [this] (auto&, Completion done)
        {
            later ([this]
            {
                juce::String error;
                juce::Array<juce::var> list;
                for (auto& s : jambi::Loopback::list (error))
                    list.add (obj ({ { "id", s.id }, { "name", s.name } }));
                auto info = proc.monitorSourceInfo();
                info.getDynamicObject()->setProperty ("sources", list);
                info.getDynamicObject()->setProperty ("error", error);
                return info;
            }, done);
        })

        .withNativeFunction ("setMonitorSource", [this, str] (auto& args, Completion done)
        {
            const auto id = str (args, 0);
            later ([this, id]
            {
                const auto error = proc.setMonitorSource (id);
                auto info = proc.monitorSourceInfo();
                info.getDynamicObject()->setProperty ("error", error);
                return info;
            }, done);
        })

        .withNativeFunction ("setRefGain", [this] (auto& args, Completion done)
        { proc.ref.gainTarget = args.size() ? juce::jlimit (0.0, 16.0, (double) args[0]) : 1.0; done (true); })

        .withNativeFunction ("setRefMode", [this, str] (auto& args, Completion done)
        {
            proc.ref.mode = (int) (str (args, 0) == "free" ? jambi::Reference::Mode::free : jambi::Reference::Mode::sync);
            done (refInfo());
        })

        .withNativeFunction ("setRefOffset", [this] (auto& args, Completion done)
        { proc.ref.offsetSec = args.size() ? juce::jlimit (-3600.0, 3600.0, (double) args[0]) : 0.0; done (refInfo()); })

        .withNativeFunction ("refSeek", [this] (auto& args, Completion done)
        {
            const double frac = args.size() ? juce::jlimit (0.0, 1.0, (double) args[0]) : 0.0;
            proc.ref.freePos = (juce::int64) (frac * proc.ref.getDuration() * proc.getRate());
            done (refInfo());
        })

        .withNativeFunction ("chooseRef", [this] (auto&, Completion done)
        {
            chooser = std::make_unique<juce::FileChooser> ("Choose a reference track", juce::File(), "*.wav;*.flac;*.mp3;*.aif;*.aiff");
            chooser->launchAsync (juce::FileBrowserComponent::openMode | juce::FileBrowserComponent::canSelectFiles,
                                  [this, a = alive, done] (const juce::FileChooser& fc)
            {
                const auto f = fc.getResult();
                if (! f.existsAsFile()) { if (*a) done (obj ({ { "cancelled", true } })); return; }
                proc.ref.load (f, proc.getRate(), [a, done] (juce::String err) { if (*a) done (obj ({ { "error", err } })); });
            });
        })

        .withNativeFunction ("clearRef", [this] (auto&, Completion done)
        { proc.monitorRef = false; proc.ref.clear(); proc.uiStateRefPath.clear(); done (refInfo()); })

        .withNativeFunction ("loadLinkedRef", [this, str] (auto& args, Completion done)
        {
            // args: id, extension, title. Downloads once into the app-data cache, then loads it.
            const int id = args.size() ? (int) args[0] : 0;
            auto ext = str (args, 1).retainCharacters ("abcdefghijklmnopqrstuvwxyz0123456789");
            if (ext.isEmpty()) ext = "mp3";
            auto title = juce::File::createLegalFileName (str (args, 2)).substring (0, 80);
            const auto dest = proc.link.refCacheDir().getChildFile ("ref-" + juce::String (id) + " " + title + "." + ext);
            auto* p = &proc;
            auto a = alive;
            proc.jobs.addJob ([p, a, id, dest, done]
            {
                juce::String err;
                if (! dest.existsAsFile()) err = p->link.download ("api/ref.php?id=" + juce::String (id), dest);
                juce::MessageManager::callAsync ([p, a, err, dest, done]
                {
                    if (err.isNotEmpty()) { if (*a) done (obj ({ { "error", err } })); return; }
                    p->ref.load (dest, p->getRate(), [a, done] (juce::String e) { if (*a) done (obj ({ { "error", e } })); });
                });
            });
        })

        .withNativeFunction ("capture", [this, str] (auto& args, Completion done)
        {
            const auto cmd = str (args, 0);
            if (cmd == "arm") proc.captureArm();
            else if (cmd == "start") proc.captureStart();
            else if (cmd == "stop") proc.captureStop();
            else if (cmd == "clear") proc.captureClear();
            done (captureInfo());
        })

        .withNativeFunction ("setLinkCode", [this, str] (auto& args, Completion done)
        {
            const auto err = proc.link.setCode (str (args, 0));
            if (err.isNotEmpty()) { done (obj ({ { "error", err } })); return; }
            auto* p = &proc;
            later ([p]
            {
                auto r = p->link.get ("api/admin.php?action=plugin");
                if (r.error.isNotEmpty()) { p->link.unlink(); return obj ({ { "error", r.error } }); }
                return obj ({ { "ok", true }, { "site", p->link.site() } });
            }, done);
        })

        .withNativeFunction ("unlink", [this] (auto&, Completion done) { proc.link.unlink(); done (true); })

        .withNativeFunction ("api", [this, str] (auto& args, Completion done)
        {
            const auto path = str (args, 0);
            if (! path.startsWith ("api/")) { done (obj ({ { "error", "bad path" } })); return; }
            auto* p = &proc;
            later ([p, path]
            {
                auto r = p->link.get (path);
                return obj ({ { "status", r.status }, { "json", r.json }, { "error", r.error } });
            }, done);
        })

        .withNativeFunction ("openSite", [this, str] (auto& args, Completion done)
        {
            if (proc.link.site().isNotEmpty()) juce::URL (proc.link.site() + str (args, 0)).launchInDefaultBrowser();
            done (true);
        });
}
