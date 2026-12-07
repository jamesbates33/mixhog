#include "Loopback.h"
#include <vector>

#if JUCE_WINDOWS
 #ifndef NOMINMAX
  #define NOMINMAX
 #endif
 #include <windows.h>
 #include <mmdeviceapi.h>
 #include <audioclient.h>
#elif JUCE_LINUX
 #include <pulse/pulseaudio.h>
 #include <pulse/simple.h>
 #include <pulse/error.h>
#endif

namespace jambi
{

//==============================================================================
// The capture thread: opens the device, reports back through `opened`, then feeds blocks of
// deinterleaved stereo until stopped.
struct Loopback::Impl : public juce::Thread
{
    Impl() : juce::Thread ("MixHog loopback") {}
    ~Impl() override { stopThread (3000); }

    juce::String deviceId, error, deviceName;
    juce::String sinkName, monitorName; // Linux: the sink being monitored, and its monitor source
    uint32_t soloModule = (uint32_t) -1;
    std::atomic<bool> routeWanted { false }, routeActive { false };
    std::atomic<bool> insertMode { false }; // Linux: the monitored sink feeds a chain (EasyEffects)
    double rate = 0;
    Feed feed;
    juce::WaitableEvent opened;
    std::atomic<bool> ok { false };
    std::vector<float> L = std::vector<float> (480), R = std::vector<float> (480);

    void deliver (const float* interleaved, int frames, int channels)
    {
        if ((int) L.size() < frames) { L.resize ((size_t) frames); R.resize ((size_t) frames); }
        for (int i = 0; i < frames; ++i)
        {
            const float* f = interleaved + (size_t) i * (size_t) channels;
            L[(size_t) i] = f[0];
            R[(size_t) i] = channels > 1 ? f[1] : f[0];
        }
        feed (L.data(), R.data(), nullptr, nullptr, frames);
    }
    void deliverSilence (int frames)
    {
        if ((int) L.size() < frames) { L.resize ((size_t) frames); R.resize ((size_t) frames); }
        std::fill (L.begin(), L.begin() + frames, 0.0f);
        std::fill (R.begin(), R.begin() + frames, 0.0f);
        feed (L.data(), R.data(), nullptr, nullptr, frames);
    }

    void fail (const juce::String& e) { error = e; ok = false; opened.signal(); }

    void run() override;
    bool resolveTarget();
};

#if JUCE_WINDOWS
//============================================================================== Windows (WASAPI)
namespace
{
template <typename T> struct Com
{
    T* p = nullptr;
    ~Com() { if (p) p->Release(); }
    T** operator&() { return &p; }
    T* operator->() const { return p; }
    explicit operator bool() const { return p != nullptr; }
};

juce::String friendlyName (IMMDevice* dev)
{
    // PKEY_Device_FriendlyName, spelled out so no extra GUID library is needed
    static const PROPERTYKEY key { { 0xa45c254e, 0xdf1c, 0x4efd, { 0x80, 0x20, 0x67, 0xd1, 0x46, 0xa8, 0x50, 0xe0 } }, 14 };
    Com<IPropertyStore> store;
    juce::String name;
    if (SUCCEEDED (dev->OpenPropertyStore (STGM_READ, &store)))
    {
        PROPVARIANT v;
        PropVariantInit (&v);
        if (SUCCEEDED (store->GetValue (key, &v)) && v.vt == VT_LPWSTR) name = juce::String (v.pwszVal);
        PropVariantClear (&v);
    }
    return name;
}

struct ComInit
{
    HRESULT hr;
    ComInit() { hr = CoInitializeEx (nullptr, COINIT_MULTITHREADED); }
    ~ComInit() { if (SUCCEEDED (hr)) CoUninitialize(); }
};
} // namespace

juce::Array<Loopback::Source> Loopback::list (juce::String& error)
{
    juce::Array<Source> out;
    out.add ({ "default", "System default output" });
    // run on a fresh MTA thread's terms: the message thread is already COM-initialised (STA),
    // which is fine for enumeration
    Com<IMMDeviceEnumerator> en;
    if (FAILED (CoCreateInstance (__uuidof (MMDeviceEnumerator), nullptr, CLSCTX_ALL, __uuidof (IMMDeviceEnumerator), (void**) &en)))
    {
        error = "Couldn't list the audio outputs.";
        return out;
    }
    Com<IMMDeviceCollection> col;
    if (FAILED (en->EnumAudioEndpoints (eRender, DEVICE_STATE_ACTIVE, &col))) return out;
    UINT n = 0;
    col->GetCount (&n);
    for (UINT i = 0; i < n; ++i)
    {
        Com<IMMDevice> dev;
        if (FAILED (col->Item (i, &dev))) continue;
        LPWSTR wid = nullptr;
        if (FAILED (dev->GetId (&wid))) continue;
        out.add ({ juce::String (wid), friendlyName (dev.p) });
        CoTaskMemFree (wid);
    }
    return out;
}

void Loopback::Impl::run()
{
    ComInit com;
    Com<IMMDeviceEnumerator> en;
    if (FAILED (CoCreateInstance (__uuidof (MMDeviceEnumerator), nullptr, CLSCTX_ALL, __uuidof (IMMDeviceEnumerator), (void**) &en)))
        return fail ("Couldn't open the audio system.");
    Com<IMMDevice> dev;
    const HRESULT hr = deviceId == "default" ? en->GetDefaultAudioEndpoint (eRender, eConsole, &dev)
                                             : en->GetDevice (deviceId.toWideCharPointer(), &dev);
    if (FAILED (hr)) return fail ("That output isn't available any more.");
    deviceName = deviceId == "default" ? "System default output (" + friendlyName (dev.p) + ")" : friendlyName (dev.p);

    Com<IAudioClient> client;
    if (FAILED (dev->Activate (__uuidof (IAudioClient), CLSCTX_ALL, nullptr, (void**) &client)))
        return fail ("Couldn't open that output.");
    WAVEFORMATEX* wf = nullptr;
    if (FAILED (client->GetMixFormat (&wf)) || wf == nullptr) return fail ("Couldn't read the output's format.");
    const int channels = wf->nChannels;
    const int bits = wf->wBitsPerSample;
    rate = wf->nSamplesPerSec;
    int tag = wf->wFormatTag;
    if (tag == WAVE_FORMAT_EXTENSIBLE && wf->cbSize >= 22)
        tag = (int) reinterpret_cast<WAVEFORMATEXTENSIBLE*> (wf)->SubFormat.Data1; // 1 = PCM, 3 = float
    const bool isFloat = tag == WAVE_FORMAT_IEEE_FLOAT && bits == 32;
    const bool isPcm = tag == WAVE_FORMAT_PCM && (bits == 16 || bits == 24 || bits == 32);
    if (! isFloat && ! isPcm) { CoTaskMemFree (wf); return fail ("The output uses an audio format this app can't read."); }

    const HRESULT ih = client->Initialize (AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_LOOPBACK, 2000000 /* 200 ms */, 0, wf, nullptr);
    CoTaskMemFree (wf);
    if (FAILED (ih)) return fail ("Couldn't start monitoring that output.");
    Com<IAudioCaptureClient> cap;
    if (FAILED (client->GetService (__uuidof (IAudioCaptureClient), (void**) &cap))) return fail ("Couldn't start monitoring that output.");
    if (FAILED (client->Start())) return fail ("Couldn't start monitoring that output.");

    ok = true;
    opened.signal();

    std::vector<float> conv;
    // WASAPI sends nothing while nothing plays; fill the gap with silence so the meters fall
    const double t0 = juce::Time::getMillisecondCounterHiRes();
    double delivered = 0;
    while (! threadShouldExit())
    {
        wait (10);
        UINT32 packet = 0;
        bool got = false;
        while (SUCCEEDED (cap->GetNextPacketSize (&packet)) && packet > 0)
        {
            BYTE* data = nullptr;
            UINT32 frames = 0;
            DWORD flags = 0;
            if (FAILED (cap->GetBuffer (&data, &frames, &flags, nullptr, nullptr))) break;
            const size_t n = (size_t) frames * (size_t) channels;
            if (conv.size() < n) conv.resize (n);
            if ((flags & AUDCLNT_BUFFERFLAGS_SILENT) != 0 || data == nullptr) std::fill (conv.begin(), conv.begin() + (long) n, 0.0f);
            else if (isFloat) std::memcpy (conv.data(), data, n * sizeof (float));
            else if (bits == 16) { auto* s = reinterpret_cast<const int16_t*> (data); for (size_t i = 0; i < n; ++i) conv[i] = s[i] / 32768.0f; }
            else if (bits == 32) { auto* s = reinterpret_cast<const int32_t*> (data); for (size_t i = 0; i < n; ++i) conv[i] = (float) (s[i] / 2147483648.0); }
            else
            {
                for (size_t i = 0; i < n; ++i)
                {
                    const BYTE* b = data + i * 3;
                    const int32_t v = (int32_t) ((uint32_t) b[0] << 8 | (uint32_t) b[1] << 16 | (uint32_t) b[2] << 24) >> 8;
                    conv[i] = v / 8388608.0f;
                }
            }
            cap->ReleaseBuffer (frames);
            if (frames > 0) deliver (conv.data(), (int) frames, channels);
            delivered += frames;
            got = true;
        }
        const double expected = (juce::Time::getMillisecondCounterHiRes() - t0) * 0.001 * rate;
        if (! got && expected - delivered > rate * 0.05)
        {
            const int gap = (int) (std::min) (expected - delivered, rate * 0.5);
            deliverSilence (gap);
            delivered += gap;
        }
        if (delivered < expected - rate) delivered = expected - rate * 0.05; // don't build up debt
    }
    client->Stop();
}

#elif JUCE_LINUX
//============================================================================== Linux (PulseAudio / PipeWire)
namespace
{
const char* const kSoloSink = "jambi_solo";
const char* const kAppName = "MixHog";

// Small synchronous client for control operations (listing, loading a sink, moving streams).
struct PulseCtl
{
    pa_mainloop* ml = nullptr;
    pa_context* ctx = nullptr;
    bool ok = false;

    PulseCtl()
    {
        ml = pa_mainloop_new();
        ctx = pa_context_new (pa_mainloop_get_api (ml), kAppName);
        if (ctx == nullptr || pa_context_connect (ctx, nullptr, PA_CONTEXT_NOFLAGS, nullptr) < 0) return;
        const auto until = juce::Time::getMillisecondCounter() + 2000;
        while (juce::Time::getMillisecondCounter() < until)
        {
            pa_mainloop_iterate (ml, 0, nullptr);
            const auto s = pa_context_get_state (ctx);
            if (s == PA_CONTEXT_READY) { ok = true; return; }
            if (! PA_CONTEXT_IS_GOOD (s)) return;
            juce::Thread::sleep (2);
        }
    }
    ~PulseCtl()
    {
        if (ctx != nullptr) { pa_context_disconnect (ctx); pa_context_unref (ctx); }
        if (ml != nullptr) pa_mainloop_free (ml);
    }
    void wait (pa_operation* op)
    {
        if (op == nullptr) return;
        const auto until = juce::Time::getMillisecondCounter() + 2000;
        while (pa_operation_get_state (op) == PA_OPERATION_RUNNING && juce::Time::getMillisecondCounter() < until)
            pa_mainloop_iterate (ml, 1, nullptr);
        pa_operation_unref (op);
    }

    struct SinkInfo { juce::String name, description, monitor; uint32_t index = PA_INVALID_INDEX, module = PA_INVALID_INDEX; };
    std::vector<SinkInfo> sinks()
    {
        std::vector<SinkInfo> out;
        wait (pa_context_get_sink_info_list (ctx, [] (pa_context*, const pa_sink_info* i, int eol, void* ud)
        {
            if (eol != 0 || i == nullptr) return;
            static_cast<std::vector<SinkInfo>*> (ud)->push_back ({ juce::String (i->name), juce::String::fromUTF8 (i->description),
                                                                   juce::String (i->monitor_source_name), i->index, i->owner_module });
        }, &out));
        return out;
    }
    const SinkInfo* find (const std::vector<SinkInfo>& all, const juce::String& n)
    {
        for (auto& s : all) if (s.name == n) return &s;
        return nullptr;
    }
    juce::String defaultSink()
    {
        juce::String name;
        wait (pa_context_get_server_info (ctx, [] (pa_context*, const pa_server_info* i, void* ud)
        {
            if (i != nullptr && i->default_sink_name != nullptr) *static_cast<juce::String*> (ud) = i->default_sink_name;
        }, &name));
        return name;
    }

    struct Input { uint32_t index, sink; juce::String app; };
    std::vector<Input> inputs()
    {
        std::vector<Input> out;
        wait (pa_context_get_sink_input_info_list (ctx, [] (pa_context*, const pa_sink_input_info* i, int eol, void* ud)
        {
            if (eol != 0 || i == nullptr) return;
            const char* app = pa_proplist_gets (i->proplist, PA_PROP_APPLICATION_NAME);
            static_cast<std::vector<Input>*> (ud)->push_back ({ i->index, i->sink, juce::String::fromUTF8 (app != nullptr ? app : "") });
        }, &out));
        return out;
    }
    /** Moves every stream on `from` (except this app's own) to the sink called `to`. */
    int moveAll (uint32_t from, const juce::String& to)
    {
        int n = 0;
        for (auto& in : inputs())
            if (in.sink == from && in.app != kAppName)
            {
                wait (pa_context_move_sink_input_by_name (ctx, in.index, to.toRawUTF8(), nullptr, nullptr));
                ++n;
            }
        return n;
    }
    uint32_t loadSoloSink()
    {
        uint32_t idx = PA_INVALID_INDEX;
        const juce::String args = juce::String ("sink_name=") + kSoloSink + " sink_properties=device.description=MixHog-solo";
        wait (pa_context_load_module (ctx, "module-null-sink", args.toRawUTF8(), [] (pa_context*, uint32_t i, void* ud)
        { *static_cast<uint32_t*> (ud) = i; }, &idx));
        return idx;
    }
    void unload (uint32_t module)
    {
        if (module != PA_INVALID_INDEX) wait (pa_context_unload_module (ctx, module, nullptr, nullptr));
    }
};

// Relinking at the PipeWire graph level (pw-link). Moving app streams with the PulseAudio API
// doesn't stick when EasyEffects processes all outputs (it moves them back), and relinking the
// apps doesn't either (the session manager links them to their target again). So when the
// monitored sink feeds a chain (EasyEffects' sink -> its first filter), the app splices itself in
// between the two instead: sink monitor -> Jambi -> solo sink monitor -> the chain. Nothing polices
// those links. A sink nobody reads from (a real device) gets its apps relinked instead.
struct PwLinks
{
    static juce::String run (const juce::StringArray& args, bool& ok)
    {
        juce::ChildProcess p;
        ok = p.start (args, juce::ChildProcess::wantStdOut);
        if (! ok) return {};
        auto out = p.readAllProcessOutput();
        p.waitForProcessToFinish (2000);
        return out;
    }
    static bool ours (const juce::String& port)
    {
        const auto node = port.upToFirstOccurrenceOf (":", false, false);
        return node.containsIgnoreCase (kAppName) || node.containsIgnoreCase ("Jambi Mix Bus") || node.containsIgnoreCase ("jambi-mixbus");
    }
    // one link of a port called "<node>:<kind>_<channel>"
    struct Link { juce::String link, channel, peerId; };
    /** Links on `node`'s ports named kind_* ("playback" = inputs, "monitor" = outputs), whose
        other end isn't this app. False if pw-link isn't available. */
    static bool links (const juce::String& node, const juce::String& kind, std::vector<Link>& out)
    {
        bool ok = false;
        const auto listing = run ({ "pw-link", "-l", "-I" }, ok);
        if (! ok) return false;
        const auto prefix = node + ":" + kind + "_";
        const juce::String arrow = kind == "playback" ? "|<-" : "|->";
        juce::String channel;
        for (auto line : juce::StringArray::fromLines (listing))
        {
            line = line.trim();
            if (line.isEmpty()) continue;
            const auto first = line.upToFirstOccurrenceOf (" ", false, false);
            auto rest = line.fromFirstOccurrenceOf (" ", false, false).trimStart();
            if (rest.startsWith ("|<-") || rest.startsWith ("|->"))
            {
                if (channel.isEmpty() || ! rest.startsWith (arrow)) continue;
                rest = rest.substring (3).trimStart();
                const auto peerId = rest.upToFirstOccurrenceOf (" ", false, false);
                if (! ours (rest.fromFirstOccurrenceOf (" ", false, false).trim())) out.push_back ({ first, channel, peerId });
            }
            else channel = rest.startsWith (prefix) ? rest.substring (prefix.length()) : juce::String();
        }
        return true;
    }
    /** Moves those links from `from` to the same-named ports on `to`. -1 = no pw-link. */
    static int move (const juce::String& from, const juce::String& to, const juce::String& kind)
    {
        std::vector<Link> ls;
        if (! links (from, kind, ls)) return -1;
        bool ok = false;
        for (auto& l : ls)
        {
            // new link first, then drop the old one, so there's no gap
            const auto port = to + ":" + kind + "_" + l.channel;
            if (kind == "playback") run ({ "pw-link", l.peerId, port }, ok);
            else run ({ "pw-link", port, l.peerId }, ok);
            run ({ "pw-link", "-d", l.link }, ok);
        }
        return (int) ls.size();
    }
    static bool feedsChain (const juce::String& sink)
    {
        std::vector<Link> ls;
        return links (sink, "monitor", ls) && ! ls.empty();
    }
};

// Which sink a source id stands for. "default" prefers EasyEffects' input sink, so the analysis
// (and the solo routing) sits before the headphone EQ.
struct Target { juce::String sink, monitor, name; };
Target resolve (PulseCtl& pc, const juce::String& id)
{
    const auto all = pc.sinks();
    if (id == "default")
    {
        if (auto* ee = pc.find (all, "easyeffects_sink"))
            return { ee->name, ee->monitor, "System default output (before EasyEffects)" };
        const auto def = pc.defaultSink();
        if (auto* d = pc.find (all, def)) return { d->name, d->monitor, "System default output (" + d->description + ")" };
        return { def, "@DEFAULT_MONITOR@", "System default output" };
    }
    for (auto& s : all)
        if (s.monitor == id) return { s.name, s.monitor, s.description };
    return { id.upToLastOccurrenceOf (".monitor", false, false), id, id };
}

// After a crash: a leftover solo sink still holding streams. Send them home and remove it.
void cleanupStale (PulseCtl& pc, const juce::String& home)
{
    const auto all = pc.sinks();
    if (auto* s = pc.find (all, kSoloSink))
    {
        PwLinks::move (kSoloSink, home, "monitor");
        if (PwLinks::move (kSoloSink, home, "playback") < 0) pc.moveAll (s->index, home);
        pc.unload (s->module);
    }
}
} // namespace

juce::Array<Loopback::Source> Loopback::list (juce::String& error)
{
    juce::Array<Source> out;
    PulseCtl pc;
    if (! pc.ok)
    {
        error = "Couldn't reach the sound server (PipeWire/PulseAudio).";
        out.add ({ "default", "System default output" });
        return out;
    }
    const auto all = pc.sinks();
    out.add ({ "default", pc.find (all, "easyeffects_sink") != nullptr ? "System default output (before EasyEffects)" : "System default output" });
    for (auto& s : all)
        if (s.name != kSoloSink) out.add ({ s.monitor, s.description });
    return out;
}

bool Loopback::canRoute() noexcept { return true; }

void Loopback::Impl::run()
{
    rate = 48000;
    const pa_sample_spec ss { PA_SAMPLE_FLOAT32LE, (uint32_t) rate, 2 };
    constexpr int block = 480; // 10 ms
    pa_buffer_attr rec;
    rec.maxlength = (uint32_t) -1;
    rec.tlength = rec.prebuf = rec.minreq = (uint32_t) -1;
    rec.fragsize = (uint32_t) (block * 2 * sizeof (float));
    pa_buffer_attr play;
    play.maxlength = (uint32_t) -1;
    play.tlength = (uint32_t) (block * 4 * 2 * sizeof (float)); // ~40 ms
    play.prebuf = (uint32_t) (block * 2 * 2 * sizeof (float));
    play.minreq = (uint32_t) -1;
    play.fragsize = (uint32_t) -1;

    int err = 0;
    auto openRec = [&] (const juce::String& dev)
    { return pa_simple_new (nullptr, kAppName, PA_STREAM_RECORD, dev.toRawUTF8(), "Monitor", &ss, nullptr, &rec, &err); };

    pa_simple* in = openRec (monitorName);
    if (in == nullptr) return fail (juce::String ("Couldn't monitor that output: ") + pa_strerror (err));
    ok = true;
    opened.signal();

    pa_simple* out = nullptr;
    std::vector<float> buf (block * 2), obuf (block * 2), oL (block), oR (block);
    while (! threadShouldExit())
    {
        const bool want = routeWanted.load();
        if (want != routeActive.load())
        {
            // routing: listen to our private sink and play the processed audio back to the real one
            pa_simple_free (in);
            in = openRec (want && ! insertMode.load() ? juce::String (kSoloSink) + ".monitor" : monitorName);
            if (out != nullptr) { pa_simple_free (out); out = nullptr; }
            if (want && in != nullptr)
                out = pa_simple_new (nullptr, kAppName, PA_STREAM_PLAYBACK, insertMode.load() ? kSoloSink : sinkName.toRawUTF8(),
                                     "Solo", &ss, nullptr, &play, &err);
            routeActive = want && out != nullptr;
            if (want && out == nullptr) routeWanted = false;
            if (in == nullptr) break;
        }
        if (pa_simple_read (in, buf.data(), buf.size() * sizeof (float), &err) < 0) break;
        for (int i = 0; i < block; ++i) { L[(size_t) i] = buf[(size_t) (2 * i)]; R[(size_t) i] = buf[(size_t) (2 * i + 1)]; }
        if (out != nullptr)
        {
            feed (L.data(), R.data(), oL.data(), oR.data(), block);
            for (int i = 0; i < block; ++i) { obuf[(size_t) (2 * i)] = oL[(size_t) i]; obuf[(size_t) (2 * i + 1)] = oR[(size_t) i]; }
            if (pa_simple_write (out, obuf.data(), obuf.size() * sizeof (float), &err) < 0) { pa_simple_free (out); out = nullptr; }
        }
        else feed (L.data(), R.data(), nullptr, nullptr, block);
    }
    if (out != nullptr) pa_simple_free (out);
    if (in != nullptr) pa_simple_free (in);
    routeActive = false;
}

// Keeps new streams (a new tab, the next app) inside the solo sink while routing is on.
struct Loopback::Router : public juce::Thread
{
    Router (Loopback& l) : juce::Thread ("MixHog solo routing"), owner (l) {}
    ~Router() override { stopThread (3000); }
    void run() override
    {
        while (! threadShouldExit())
        {
            wait (1000);
            if (threadShouldExit()) break;
            const std::lock_guard<std::mutex> lock (owner.routeMutex);
            if (! owner.routing.load() || owner.impl == nullptr) continue;
            if (owner.impl->insertMode.load()) { PwLinks::move (owner.impl->sinkName, kSoloSink, "monitor"); continue; }
            if (PwLinks::move (owner.impl->sinkName, kSoloSink, "playback") >= 0) continue;
            PulseCtl pc;
            if (! pc.ok) continue;
            const auto all = pc.sinks();
            if (auto* home = pc.find (all, owner.impl->sinkName)) pc.moveAll (home->index, kSoloSink);
        }
    }
    Loopback& owner;
};

bool Loopback::setRouting (bool on, juce::String& error)
{
    if (on && impl == nullptr) { error = "Pick an output to monitor first."; return false; }
    if (! on) router.reset(); // stop adopting streams before tearing down
    const std::lock_guard<std::mutex> lock (routeMutex);
    if (on == routing.load()) return true;
    PulseCtl pc;
    if (! pc.ok) { error = "Couldn't reach the sound server (PipeWire/PulseAudio)."; return false; }
    auto waitActive = [this] (bool v)
    {
        for (int i = 0; i < 200 && impl->routeActive.load() != v; ++i) juce::Thread::sleep (10);
        return impl->routeActive.load() == v;
    };
    if (on)
    {
        cleanupStale (pc, impl->sinkName);
        impl->soloModule = pc.loadSoloSink();
        if (impl->soloModule == PA_INVALID_INDEX) { error = "Couldn't create the solo output."; return false; }
        impl->insertMode = PwLinks::feedsChain (impl->sinkName);
        impl->routeWanted = true;
        if (! waitActive (true))
        {
            impl->routeWanted = false;
            waitActive (false);
            pc.unload (impl->soloModule);
            error = "Couldn't route the audio through the app.";
            return false;
        }
        if (impl->insertMode.load()) PwLinks::move (impl->sinkName, kSoloSink, "monitor");
        else if (PwLinks::move (impl->sinkName, kSoloSink, "playback") < 0)
        {
            const auto all = pc.sinks();
            if (auto* home = pc.find (all, impl->sinkName)) pc.moveAll (home->index, kSoloSink);
        }
        routing = true;
        router = std::make_unique<Router> (*this);
        router->startThread();
    }
    else
    {
        if (impl->insertMode.load()) PwLinks::move (kSoloSink, impl->sinkName, "monitor");
        else if (PwLinks::move (kSoloSink, impl->sinkName, "playback") < 0)
        {
            const auto all = pc.sinks();
            if (auto* s = pc.find (all, kSoloSink)) pc.moveAll (s->index, impl->sinkName);
        }
        impl->routeWanted = false;
        waitActive (false);
        pc.unload (impl->soloModule);
        impl->soloModule = PA_INVALID_INDEX;
        routing = false;
    }
    return true;
}

bool Loopback::Impl::resolveTarget()
{
    PulseCtl pc;
    if (! pc.ok) { error = "Couldn't reach the sound server (PipeWire/PulseAudio)."; return false; }
    const auto t = resolve (pc, deviceId);
    sinkName = t.sink;
    monitorName = t.monitor;
    deviceName = t.name;
    cleanupStale (pc, sinkName);
    return true;
}

#else
//============================================================================== other platforms
juce::Array<Loopback::Source> Loopback::list (juce::String& error)
{
    error = "Monitoring an output isn't supported on this system.";
    return {};
}
void Loopback::Impl::run() { fail ("Monitoring an output isn't supported on this system."); }
#endif

#if ! JUCE_LINUX
bool Loopback::canRoute() noexcept { return false; }
bool Loopback::setRouting (bool on, juce::String& error)
{
    if (on) error = "Solo isn't available while monitoring an output on this system.";
    return ! on;
}
bool Loopback::Impl::resolveTarget() { return true; }
struct Loopback::Router {};
#endif

//==============================================================================
Loopback::Loopback() = default;
Loopback::~Loopback() { stop(); }

bool Loopback::start (const juce::String& newId, Feed feed, juce::String& error)
{
    stop();
    auto im = std::make_unique<Impl>();
    im->deviceId = newId;
    im->feed = std::move (feed);
    if (! im->resolveTarget()) { error = im->error; return false; }
    im->startThread (juce::Thread::Priority::high);
    if (! im->opened.wait (5000)) { error = "The output didn't respond."; im->signalThreadShouldExit(); return false; }
    if (! im->ok) { error = im->error; return false; }
    rate = im->rate;
    id = newId;
    name = im->deviceName;
    impl = std::move (im);
    running = true;
    return true;
}

void Loopback::stop()
{
    if (routing.load()) { juce::String e; setRouting (false, e); }
    router.reset();
    impl.reset(); // stops the thread
    running = false;
    id = {};
    name = {};
}

} // namespace jambi
