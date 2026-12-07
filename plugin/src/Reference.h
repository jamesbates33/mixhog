#pragma once
#include <juce_audio_formats/juce_audio_formats.h>
#include <juce_events/juce_events.h>
#include <atomic>
#include <functional>
#include <memory>

namespace jambi
{

/** A reference track: decoded, resampled to the host rate, played back for A/B. */
class Reference
{
public:
    struct Data
    {
        juce::AudioBuffer<float> audio; // at hostRate
        double rate = 44100;
        juce::String name;
        juce::File file;
    };

    Reference();
    ~Reference();

    enum class State { empty, loading, ready, failed };

    /** Decode + resample on a background thread. done(error) is called on the message thread. */
    void load (const juce::File& file, double hostRate, std::function<void (juce::String)> done);
    void clear();
    void setHostRate (double rate); // reloads from the file if the rate changed

    State getState() const noexcept { return state.load(); }
    juce::String getName() const;
    juce::File getFile() const;
    juce::String getError() const;
    double getDuration() const;

    /** Audio thread: render ref audio. advance = move the free-run playhead. */
    enum class Mode { sync, free };
    void render (float* L, float* R, int n, bool hostPlaying, juce::int64 hostSample, bool monitoringRef) noexcept;

    std::atomic<int> mode { (int) Mode::sync };
    std::atomic<double> offsetSec { 0.0 };   // sync mode: ref time = song time + offset
    std::atomic<double> gainTarget { 1.0 };  // loudness match (linear)
    std::atomic<juce::int64> freePos { 0 };
    std::atomic<double> lastPosSec { 0.0 };  // where the ref playhead was on the last block

    /** Message thread: lock out the audio thread and read the data (for the UI's analysis). */
    template <typename Fn> void withData (Fn&& fn) const
    {
        const juce::SpinLock::ScopedLockType l (lock);
        fn (data.get());
    }

private:
    mutable juce::SpinLock lock;
    std::unique_ptr<Data> data;
    std::atomic<State> state { State::empty };
    juce::String error;
    double hostRate = 44100;
    double gain = 1.0;
    int generation = 0;
    juce::ThreadPool pool { juce::ThreadPoolOptions {}.withThreadName ("MixHog ref").withNumberOfThreads (1) };
    juce::AudioFormatManager formats;

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR (Reference)
};

} // namespace jambi
