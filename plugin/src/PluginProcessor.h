#pragma once
#include <juce_audio_processors/juce_audio_processors.h>
#include <juce_dsp/juce_dsp.h>
#include "Dsp.h"
#include "Reference.h"
#include "Link.h"
#include "Loopback.h"
#include <mutex>
#include <vector>

/**
 * MixHog: sits last on the master bus.
 *  - measures what you hear (mix, or the reference while B is on), like the site's live meters
 *  - records the mix while "capture" is on, for the full offline report (no export needed)
 *  - plays a reference track for A/B, synced to the song position or free-running
 */
class JambiProcessor : public juce::AudioProcessor, private juce::Timer
{
public:
    JambiProcessor();
    ~JambiProcessor() override;

    void prepareToPlay (double sampleRate, int samplesPerBlock) override;
    void releaseResources() override {}
    bool isBusesLayoutSupported (const BusesLayout& layouts) const override;
    void processBlock (juce::AudioBuffer<float>&, juce::MidiBuffer&) override;
    using AudioProcessor::processBlock;

    juce::AudioProcessorEditor* createEditor() override;
    bool hasEditor() const override { return true; }
    const juce::String getName() const override { return "MixHog"; }
    bool acceptsMidi() const override { return false; }
    bool producesMidi() const override { return false; }
    double getTailLengthSeconds() const override { return 0; }
    int getNumPrograms() override { return 1; }
    int getCurrentProgram() override { return 0; }
    void setCurrentProgram (int) override {}
    const juce::String getProgramName (int) override { return {}; }
    void changeProgramName (int, const juce::String&) override {}
    void getStateInformation (juce::MemoryBlock&) override;
    void setStateInformation (const void*, int) override;

    //============================================================================== UI side
    static constexpr int fftOrder = 13, fftSize = 1 << fftOrder; // 8192, as the site's AnalyserNode
    static constexpr int scopeSize = 2048;

    /** Calibrated one-sided bin powers of mid and side (fftSize/2 bins), like AnalyserNode × AN_CAL. */
    void spectrum (std::vector<float>& mid, std::vector<float>& side);
    /** Overlap tab: bin powers of A (this track's input, mono sum) and B (the sidechain, mono
        sum), calibrated like spectrum(). */
    void overlapSpectra (std::vector<float>& a, std::vector<float>& b);
    /** Sidechain bus enabled by the host, and its recent level (peak, linear). */
    bool sidechainConnected() const noexcept { return scConnected.load(); }
    float sidechainLevel() const noexcept { return scLevel.load(); }
    void scope (std::vector<float>& L, std::vector<float>& R);
    void popSegments (juce::Array<juce::var>& out);

    double getRate() const noexcept { return rate.load(); }
    bool isHostPlaying() const noexcept { return hostPlaying.load(); }
    double hostTimeSec() const noexcept { return hostSample.load() / std::max (1.0, rate.load()); }
    bool hasHostTransport() const noexcept { return hostHasTransport.load(); }

    // monitoring
    std::atomic<bool> monitorRef { false };
    std::atomic<int> listen { 0 }; // 0 stereo, 1 mono, 2 side
    /** Band solo on the output only (Hz): up to SoloBands::R ranges; hi <= lo means that one is off. */
    std::atomic<float> soloLo[jambi::SoloBands::R] {}, soloHi[jambi::SoloBands::R] {};
    bool soloActive() const noexcept { for (int r = 0; r < jambi::SoloBands::R; ++r) if (soloHi[r].load() > soloLo[r].load()) return true; return false; }
    void setSoloBlock (jambi::SoloBands& s);
    /** Band match preview on the output only: a gain per 1/3-octave band (J.BANDS), Q and a
        level correction, from J.matchEq() in the page. All zero = off. */
    std::atomic<float> matchGain[jambi::MatchEq::N] {}, matchQ { 4.318f }, matchLevel { 0 };
    std::atomic<bool> matchOn { false };

    // standalone: analyse what an output device plays (loopback) instead of the audio input
    /** id "" = the audio input. Returns an error message, or empty on success. */
    juce::String setMonitorSource (const juce::String& id);
    juce::var monitorSourceInfo() const;
    bool isExternal() const noexcept { return external.load(); }
    /** Linux standalone: route the monitored output through the app while solo or mono/side is
        on, so you hear them. Call after changing solo or listen. Returns an error or empty. */
    juce::String updateRouting();

    // capture
    enum class Capture { idle, armed, recording, done };
    Capture captureState() const noexcept { return (Capture) capState.load(); }
    void captureArm();
    void captureStart();
    void captureStop();
    void captureClear();
    double captureSeconds() const;
    bool captureClipped() const noexcept { return capOverflow.load(); }
    /** Copies the capture out as float32 L then R. */
    std::vector<std::byte> captureBytes (int& frames, double& sr);

    jambi::Reference ref;
    jambi::Link link;
    /** Background work for the UI (downloads, site requests); outlives the editor. */
    juce::ThreadPool jobs { juce::ThreadPoolOptions {}.withThreadName ("MixHog jobs").withNumberOfThreads (2) };

    /** JSON the UI stores per project (reference path, sync mode, chosen album track...). */
    juce::String uiState;
    juce::String uiStateRefPath; // reference to restore when the project opens

private:
    void timerCallback() override;
    void prepareMeasure (double sampleRate);
    void feedExternal (const float* L, const float* R, float* outL, float* outR, int n);
    inline void measureSample (double l, double r, bool playing);
    void captureWrite (const float* L, const float* R, int n, bool playing, bool transport);

    std::atomic<double> rate { 44100 };
    std::atomic<bool> hostPlaying { false }, hostHasTransport { false };
    std::atomic<juce::int64> hostSample { 0 };

    // loudness segments (100 ms) of the monitored signal
    jambi::Biquad kShelf[2], kHp[2];
    jambi::TruePeak tp;
    int segLen = 4410, segN = 0;
    double zl = 0, zr = 0, ll = 0, rr = 0, lr = 0, pk = 0, tpk = 0;
    jambi::SpscRing<jambi::Segment, 512> segments;

    // spectrum + scope history of the monitored signal
    jambi::HistoryRing<16384> midHist, sideHist;
    // Overlap tab: A = the main input as it arrives (before the A/B switch), B = the sidechain
    jambi::HistoryRing<16384> ovA, ovB;
    std::atomic<bool> scConnected { false };
    std::atomic<float> scLevel { 0 };
    void binPowers (const jambi::HistoryRing<16384>& h, std::vector<float>& out);
    jambi::HistoryRing<4096> scopeL, scopeR;
    juce::dsp::FFT fft { fftOrder };
    std::vector<float> window, fftBuf;
    double anCal = 1;

    // A/B crossfade (0 = mix, 1 = ref)
    double xfade = 0;
    juce::HeapBlock<float> refL, refR;
    int refCap = 0;

    // capture: audio thread → FIFO → message thread → storage
    std::atomic<int> capState { (int) Capture::idle };
    std::atomic<bool> capOverflow { false };
    juce::AbstractFifo capFifo { 1 << 19 };
    std::vector<float> capFifoL, capFifoR;
    std::vector<float> capL, capR;
    mutable std::mutex capMutex;
    double capRate = 44100;
    bool wasPlaying = false;
    void drainCapture();

    // band solo filters (output only), ramped in/out over ~10 ms
    jambi::SoloBands solo, soloExt;  // device path / loopback path
    jambi::MatchEq match, matchExt;  // band match preview, same two paths
    void setMatchBlock (jambi::MatchEq& m, int n);
    std::mutex routeMutex;

    // monitor source: measurement + capture run either in processBlock or on the loopback thread
    std::atomic<bool> external { false };
    juce::SpinLock measLock;
    double deviceRate = 44100;
    jambi::Loopback loopback;
    juce::String sourceName;

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR (JambiProcessor)
};
