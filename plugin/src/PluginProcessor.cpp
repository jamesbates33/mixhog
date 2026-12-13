#include "PluginProcessor.h"
#include "PluginEditor.h"
#if JucePlugin_Build_Standalone
 #include <juce_audio_devices/juce_audio_devices.h>
 #include <juce_gui_extra/juce_gui_extra.h>
 #include <juce_audio_utils/juce_audio_utils.h>
 #include <juce_audio_plugin_client/Standalone/juce_StandaloneFilterWindow.h>
#endif

namespace
{
// Standalone: the audio device's input isn't used while monitoring an output, so close it
// (otherwise the default input, usually the mic, stays open and wired into the app).
void useDeviceInput (bool on)
{
   #if JucePlugin_Build_Standalone
    auto* holder = juce::StandalonePluginHolder::getInstance();
    if (holder == nullptr) return;
    auto& dm = holder->deviceManager;
    auto setup = dm.getAudioDeviceSetup();
    if (on == (setup.useDefaultInputChannels || ! setup.inputChannels.isZero())) return;
    setup.inputChannels.clear();
    setup.useDefaultInputChannels = on;
    dm.setAudioDeviceSetup (setup, true);
   #else
    juce::ignoreUnused (on);
   #endif
}
}

JambiProcessor::JambiProcessor()
    : AudioProcessor (BusesProperties()
                          .withInput ("Input", juce::AudioChannelSet::stereo(), true)
                          .withOutput ("Output", juce::AudioChannelSet::stereo(), true)
                          // Overlap tab: route another bus here to compare it with this one.
                          // Off until the host routes something to it (the standalone never does).
                          .withInput ("Sidechain", juce::AudioChannelSet::stereo(), false))
{
    window.resize (fftSize);
    for (int i = 0; i < fftSize; ++i)
    {
        // Blackman (alpha 0.16), the AnalyserNode window
        const double a = 2 * juce::MathConstants<double>::pi * i / fftSize;
        window[(size_t) i] = (float) (0.42 - 0.5 * std::cos (a) + 0.08 * std::cos (2 * a));
    }
    anCal = 2.0 / (0.42 * 0.42 + 0.5 * 0.5 / 2 + 0.08 * 0.08 / 2);
    fftBuf.resize ((size_t) fftSize * 2);
    capFifoL.resize ((size_t) capFifo.getTotalSize());
    capFifoR.resize ((size_t) capFifo.getTotalSize());
    startTimerHz (20);
    if (juce::JUCEApplicationBase::isStandaloneApp())
    {
        const auto last = link.props().getValue ("monitorSource");
        if (last != "input")
            juce::MessageManager::callAsync ([this, last] { setMonitorSource (last.isEmpty() ? "default" : last); });
    }
}

JambiProcessor::~JambiProcessor()
{
    loopback.stop();
    stopTimer();
    jobs.removeAllJobs (true, 20000);
}

bool JambiProcessor::isBusesLayoutSupported (const BusesLayout& layouts) const
{
    const auto& out = layouts.getMainOutputChannelSet();
    if (out != juce::AudioChannelSet::stereo() && out != juce::AudioChannelSet::mono()) return false;
    if (layouts.getMainInputChannelSet() != out) return false;
    if (layouts.inputBuses.size() > 1)
    {
        const auto& sc = layouts.getChannelSet (true, 1);
        if (! sc.isDisabled() && sc != juce::AudioChannelSet::stereo() && sc != juce::AudioChannelSet::mono()) return false;
    }
    return true;
}

void JambiProcessor::prepareMeasure (double sampleRate)
{
    rate = sampleRate;
    for (int c = 0; c < 2; ++c) { jambi::kWeighting (sampleRate, kShelf[c], kHp[c]); kShelf[c].reset(); kHp[c].reset(); }
    tp.reset();
    segLen = (int) std::lround (sampleRate / 10);
    segN = 0; zl = zr = ll = rr = lr = pk = tpk = 0;
    segments.clear();
}

void JambiProcessor::prepareToPlay (double sampleRate, int samplesPerBlock)
{
    {
        const juce::SpinLock::ScopedLockType l (measLock);
        deviceRate = sampleRate;
        if (! external.load()) prepareMeasure (sampleRate);
    }
    solo.prepare (sampleRate);
    match.prepare (sampleRate);
    refCap = std::max (samplesPerBlock, 512);
    refL.allocate ((size_t) refCap, true);
    refR.allocate ((size_t) refCap, true);
    ref.setHostRate (sampleRate);
}

inline void JambiProcessor::measureSample (double l, double r, bool playing)
{
    const double kl = kHp[0].process (kShelf[0].process (l));
    const double kr = kHp[1].process (kShelf[1].process (r));
    zl += kl * kl; zr += kr * kr;
    ll += l * l; rr += r * r; lr += l * r;
    pk = std::max (pk, std::max (std::abs (l), std::abs (r)));
    tpk = std::max (tpk, tp.process (l, r));
    midHist.write ((float) (0.5 * (l + r)));
    sideHist.write ((float) (0.5 * (l - r)));
    scopeL.write ((float) l);
    scopeR.write ((float) r);
    if (++segN >= segLen)
    {
        segments.push ({ (float) (zl / segN), (float) (zr / segN), (float) pk, (float) ll, (float) rr, (float) lr, (float) tpk, playing });
        segN = 0; zl = zr = ll = rr = lr = pk = tpk = 0;
    }
}

// capture the mix (armed: starts with the song; stops when the song stops)
void JambiProcessor::captureWrite (const float* L, const float* R, int n, bool playing, bool transport)
{
    auto cs = (Capture) capState.load();
    if (cs == Capture::armed && playing)
    {
        capState = (int) Capture::recording;
        cs = Capture::recording;
    }
    if (cs == Capture::recording)
    {
        if (transport && wasPlaying && ! playing)
            capState = (int) Capture::done; // song stopped: the take is complete
        else if (playing)
        {
            int s1, n1, s2, n2;
            capFifo.prepareToWrite (n, s1, n1, s2, n2);
            if (n1 + n2 < n) capOverflow = true;
            if (n1 > 0) { std::memcpy (capFifoL.data() + s1, L, sizeof (float) * (size_t) n1); std::memcpy (capFifoR.data() + s1, R, sizeof (float) * (size_t) n1); }
            if (n2 > 0) { std::memcpy (capFifoL.data() + s2, L + n1, sizeof (float) * (size_t) n2); std::memcpy (capFifoR.data() + s2, R + n1, sizeof (float) * (size_t) n2); }
            capFifo.finishedWrite (n1 + n2);
        }
    }
    wasPlaying = playing;
}

void JambiProcessor::processBlock (juce::AudioBuffer<float>& buffer, juce::MidiBuffer&)
{
    juce::ScopedNoDenormals noDenormals;
    const int n = buffer.getNumSamples();
    // the main bus only: with a sidechain attached the buffer has more input channels than outputs
    auto mainBuf = getBusBuffer (buffer, true, 0);
    const int nch = mainBuf.getNumChannels();
    if (n == 0 || nch == 0) return;

    // standalone monitoring an output: the loopback thread measures; nothing to play here
    if (external.load()) { buffer.clear(); return; }

    // switching source holds the lock for a moment; skip measuring rather than wait
    const juce::SpinLock::ScopedTryLockType measuring (measLock);
    const bool canMeasure = measuring.isLocked() && ! external.load();

    float* L = mainBuf.getWritePointer (0);
    float* R = nch > 1 ? mainBuf.getWritePointer (1) : L;

    // ---- Overlap tab: A (this input, as it arrives) and B (the sidechain), mono sums
    const bool sc = getBusCount (true) > 1 && getBus (true, 1) != nullptr && getBus (true, 1)->isEnabled();
    scConnected = sc;
    if (sc)
    {
        auto scBuf = getBusBuffer (buffer, true, 1);
        const int scn = scBuf.getNumChannels();
        if (scn > 0)
        {
            const float* SL = scBuf.getReadPointer (0);
            const float* SR = scn > 1 ? scBuf.getReadPointer (1) : SL;
            float peak = 0;
            for (int i = 0; i < n; ++i)
            {
                ovA.write (0.5f * (L[i] + R[i]));
                const float b = 0.5f * (SL[i] + SR[i]);
                ovB.write (b);
                peak = std::max (peak, std::abs (b));
            }
            // level with a ~1 s fall, so "is anything coming in?" doesn't flicker
            const float fall = scLevel.load() * (float) std::pow (0.001, n / std::max (1.0, rate.load()));
            scLevel = std::max (peak, fall);
        }
    }
    else scLevel = 0;

    // ---- transport
    bool playing = true, transport = false;
    juce::int64 hs = hostSample.load();
    if (auto* ph = getPlayHead())
        if (auto pos = ph->getPosition())
        {
            transport = true;
            playing = pos->getIsPlaying();
            if (auto t = pos->getTimeInSamples()) hs = *t;
        }
    hostHasTransport = transport;
    hostPlaying = playing;
    hostSample = hs;

    // ---- capture the mix (before the A/B switch)
    if (canMeasure) captureWrite (L, R, n, playing, transport);

    // ---- band solo settings (output only)
    const double sr = rate.load();
    setSoloBlock (solo);
    setMatchBlock (match, n);
    const bool matching = match.active();

    // ---- A/B: crossfade the mix with the reference (~10 ms)
    const bool wantRef = monitorRef.load() && ref.getState() == jambi::Reference::State::ready;
    const double xTarget = wantRef ? 1.0 : 0.0;
    const double xStep = 1.0 / (0.01 * sr);
    const bool needRef = wantRef || xfade > 0 || ref.mode.load() == (int) jambi::Reference::Mode::free;
    for (int off = 0; off < n; off += refCap)
    {
        const int m = std::min (refCap, n - off);
        if (needRef && ref.getState() == jambi::Reference::State::ready)
            ref.render (refL.get(), refR.get(), m, playing, hs + off, wantRef);
        else
        {
            juce::FloatVectorOperations::clear (refL.get(), m);
            juce::FloatVectorOperations::clear (refR.get(), m);
        }
        const int lis = listen.load();
        for (int i = 0; i < m; ++i)
        {
            const int k = off + i;
            if (xfade != xTarget) xfade = xTarget > xfade ? std::min (xTarget, xfade + xStep) : std::max (xTarget, xfade - xStep);
            const double l = L[k] * (1 - xfade) + refL[i] * xfade;
            const double r = (nch > 1 ? R[k] : L[k]) * (1 - xfade) + refR[i] * xfade;

            // ---- measure what you hear (before the listen matrix and solo, like the site)
            if (canMeasure) measureSample (l, r, playing);

            // ---- listen mode (what comes out only)
            double ol = l, orr = r;
            if (lis == 1) ol = orr = 0.5 * (l + r);
            else if (lis == 2) { ol = 0.5 * (l - r); orr = -ol; }

            // ---- band match preview, then band solo (what comes out only)
            if (matching) match.process (ol, orr);
            solo.process (ol, orr);
            L[k] = (float) ol;
            if (nch > 1) R[k] = (float) orr;
        }
    }
}

//============================================================================== monitor source (standalone)
void JambiProcessor::feedExternal (const float* L, const float* R, float* outL, float* outR, int n)
{
    const juce::SpinLock::ScopedLockType l (measLock);
    if (! external.load())
    {
        if (outL != nullptr) { std::memcpy (outL, L, sizeof (float) * (size_t) n); std::memcpy (outR, R, sizeof (float) * (size_t) n); }
        return;
    }
    hostHasTransport = false;
    hostPlaying = true;
    captureWrite (L, R, n, true, false);
    for (int i = 0; i < n; ++i) measureSample (L[i], R[i], true);

    // routed (Linux): what you hear, with listen mode and band solo, like processBlock
    if (outL != nullptr)
    {
        setSoloBlock (soloExt);
        setMatchBlock (matchExt, n);
        const bool matching = matchExt.active();
        const int lis = listen.load();
        for (int i = 0; i < n; ++i)
        {
            const double l = L[i], r = R[i];
            double ol = l, orr = r;
            if (lis == 1) ol = orr = 0.5 * (l + r);
            else if (lis == 2) { ol = 0.5 * (l - r); orr = -ol; }
            if (matching) matchExt.process (ol, orr);
            soloExt.process (ol, orr);
            outL[i] = (float) ol;
            outR[i] = (float) orr;
        }
    }
}

void JambiProcessor::setSoloBlock (jambi::SoloBands& s)
{
    float lo[jambi::SoloBands::R], hi[jambi::SoloBands::R];
    for (int r = 0; r < jambi::SoloBands::R; ++r) { lo[r] = soloLo[r].load(); hi[r] = soloHi[r].load(); }
    s.set (lo, hi, rate.load());
}

void JambiProcessor::setMatchBlock (jambi::MatchEq& m, int n)
{
    float gains[jambi::MatchEq::N];
    const bool on = matchOn.load();
    for (int i = 0; i < jambi::MatchEq::N; ++i) gains[i] = on ? matchGain[i].load() : 0.0f;
    m.set (gains, matchQ.load(), on ? matchLevel.load() : 0.0f, n);
}

juce::String JambiProcessor::updateRouting()
{
    const std::lock_guard<std::mutex> g (routeMutex);
    const bool want = external.load() && jambi::Loopback::canRoute()
                      && (soloActive() || listen.load() != 0 || matchOn.load());
    if (want == loopback.isRouting()) return {};
    juce::String error;
    loopback.setRouting (want, error);
    return error;
}

juce::String JambiProcessor::setMonitorSource (const juce::String& id)
{
    // back to the audio input first (also when switching between outputs)
    loopback.stop();
    {
        const juce::SpinLock::ScopedLockType l (measLock);
        if (external.load()) { external = false; prepareMeasure (deviceRate); }
    }
    captureClear();
    sourceName = {};
    juce::String error;
    if (id.isNotEmpty())
    {
        // the rate is only known once the device is open; feedExternal ignores blocks until
        // measuring has been switched over below
        const bool ok = loopback.start (id, [this] (const float* L, const float* R, float* oL, float* oR, int n)
                                        { feedExternal (L, R, oL, oR, n); }, error);
        if (ok)
        {
            {
                const juce::SpinLock::ScopedLockType l (measLock);
                prepareMeasure (loopback.getRate());
                soloExt.prepare (loopback.getRate());
                matchExt.prepare (loopback.getRate());
                external = true;
            }
            captureClear();
            juce::String listError;
            sourceName = loopback.getName();
            for (auto& s : jambi::Loopback::list (listError))
                if (s.id == id && s.name.isNotEmpty()) { sourceName = s.name; break; }
            if (sourceName.isEmpty()) sourceName = id;
        }
    }
    link.props().setValue ("monitorSource", id.isEmpty() ? "input" : error.isEmpty() ? id : juce::String());
    link.props().saveIfNeeded();
    juce::MessageManager::callAsync ([on = ! external.load()] { useDeviceInput (on); });
    if (error.isEmpty()) error = updateRouting(); // solo/mono already on: route the new output too
    return error;
}

juce::var JambiProcessor::monitorSourceInfo() const
{
    auto* o = new juce::DynamicObject();
    o->setProperty ("current", external.load() ? loopback.getId() : juce::String());
    o->setProperty ("name", sourceName);
    o->setProperty ("rate", rate.load());
    o->setProperty ("canRoute", jambi::Loopback::canRoute());
    o->setProperty ("routing", loopback.isRouting());
    return juce::var (o);
}

//============================================================================== UI data
void JambiProcessor::binPowers (const jambi::HistoryRing<16384>& h, std::vector<float>& out)
{
    const int half = fftSize / 2;
    const double norm = anCal / ((double) fftSize * fftSize);
    std::fill (fftBuf.begin(), fftBuf.end(), 0.0f);
    h.read (fftBuf.data(), fftSize);
    for (int i = 0; i < fftSize; ++i) fftBuf[(size_t) i] *= window[(size_t) i];
    fft.performRealOnlyForwardTransform (fftBuf.data(), true);
    out.resize ((size_t) half);
    for (int k = 0; k < half; ++k)
    {
        const double re = fftBuf[(size_t) (2 * k)], im = fftBuf[(size_t) (2 * k + 1)];
        out[(size_t) k] = (float) ((re * re + im * im) * norm);
    }
}

void JambiProcessor::spectrum (std::vector<float>& mid, std::vector<float>& side)
{
    binPowers (midHist, mid);
    binPowers (sideHist, side);
}

void JambiProcessor::overlapSpectra (std::vector<float>& a, std::vector<float>& b)
{
    binPowers (ovA, a);
    binPowers (ovB, b);
}

void JambiProcessor::scope (std::vector<float>& L, std::vector<float>& R)
{
    L.resize (scopeSize); R.resize (scopeSize);
    scopeL.read (L.data(), scopeSize);
    scopeR.read (R.data(), scopeSize);
}

void JambiProcessor::popSegments (juce::Array<juce::var>& out)
{
    jambi::Segment s;
    while (segments.pop (s))
        out.add (juce::Array<juce::var> { s.zl, s.zr, s.pk, s.ll, s.rr, s.lr, s.tp, s.playing });
}

//============================================================================== capture
void JambiProcessor::captureArm()
{
    captureClear();
    capState = (int) Capture::armed;
}

void JambiProcessor::captureStart()
{
    if (captureState() != Capture::recording) captureClear();
    capState = (int) Capture::recording;
}

void JambiProcessor::captureStop()
{
    if (captureState() == Capture::armed) { capState = (int) Capture::idle; return; }
    if (captureState() == Capture::recording) capState = (int) Capture::done;
    drainCapture();
}

void JambiProcessor::captureClear()
{
    capState = (int) Capture::idle;
    {
        const std::lock_guard<std::mutex> l (capMutex);
        capL.clear(); capR.clear();
        capL.shrink_to_fit(); capR.shrink_to_fit();
        capRate = rate.load();
    }
    capFifo.reset();
    capOverflow = false;
}

double JambiProcessor::captureSeconds() const
{
    const std::lock_guard<std::mutex> l (capMutex);
    return capL.size() / std::max (1.0, capRate);
}

void JambiProcessor::drainCapture()
{
    int s1, n1, s2, n2;
    const int ready = capFifo.getNumReady();
    if (ready <= 0) return;
    capFifo.prepareToRead (ready, s1, n1, s2, n2);
    {
        const std::lock_guard<std::mutex> l (capMutex);
        const size_t maxFrames = (size_t) (capRate * 60 * 20); // 20 minutes
        auto add = [&] (int start, int count)
        {
            if (count <= 0) return;
            if (capL.size() + (size_t) count > maxFrames) { capState = (int) Capture::done; return; }
            capL.insert (capL.end(), capFifoL.begin() + start, capFifoL.begin() + start + count);
            capR.insert (capR.end(), capFifoR.begin() + start, capFifoR.begin() + start + count);
        };
        add (s1, n1);
        add (s2, n2);
    }
    capFifo.finishedRead (n1 + n2);
}

void JambiProcessor::timerCallback() { drainCapture(); }

std::vector<std::byte> JambiProcessor::captureBytes (int& frames, double& sr)
{
    drainCapture();
    const std::lock_guard<std::mutex> l (capMutex);
    frames = (int) capL.size();
    sr = capRate;
    std::vector<std::byte> out (capL.size() * 2 * sizeof (float));
    if (! capL.empty())
    {
        std::memcpy (out.data(), capL.data(), capL.size() * sizeof (float));
        std::memcpy (out.data() + capL.size() * sizeof (float), capR.data(), capR.size() * sizeof (float));
    }
    return out;
}

//============================================================================== state
void JambiProcessor::getStateInformation (juce::MemoryBlock& dest)
{
    juce::ValueTree t ("Jambi"); // the pre-rename name, kept so saved DAW sessions still load
    t.setProperty ("ui", uiState, nullptr);
    t.setProperty ("refPath", ref.getState() == jambi::Reference::State::ready ? ref.getFile().getFullPathName() : uiStateRefPath, nullptr);
    t.setProperty ("refMode", ref.mode.load(), nullptr);
    t.setProperty ("refOffset", ref.offsetSec.load(), nullptr);
    juce::MemoryOutputStream out (dest, false);
    t.writeToStream (out);
}

void JambiProcessor::setStateInformation (const void* data, int size)
{
    auto t = juce::ValueTree::readFromData (data, (size_t) size);
    if (! t.hasType ("Jambi")) return;
    uiState = t.getProperty ("ui").toString();
    ref.mode = (int) t.getProperty ("refMode", 0);
    ref.offsetSec = (double) t.getProperty ("refOffset", 0.0);
    uiStateRefPath = t.getProperty ("refPath").toString();
    const juce::File f (uiStateRefPath);
    if (uiStateRefPath.isNotEmpty() && f.existsAsFile())
        ref.load (f, rate.load(), nullptr);
}

juce::AudioProcessorEditor* JambiProcessor::createEditor() { return new JambiEditor (*this); }

juce::AudioProcessor* JUCE_CALLTYPE createPluginFilter() { return new JambiProcessor(); }
