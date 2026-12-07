#pragma once
#include <juce_core/juce_core.h>
#include <functional>
#include <memory>
#include <mutex>

namespace jambi
{

/**
 * Captures what an output device is playing (standalone app only), so the app can analyse
 * music from any player without rerouting. Windows: WASAPI loopback of a render endpoint.
 * Linux: the PulseAudio/PipeWire monitor source of a sink (EasyEffects' input when it runs,
 * so the analysis is before the headphone EQ).
 *
 * Linux only: "routing" (for band solo and mono/side) temporarily moves the apps playing on the
 * monitored output into a private null sink, hands their audio to the processor, and plays the
 * processed result back into the original output. Turning it off puts everything back.
 */
class Loopback
{
public:
    struct Source { juce::String id, name; };
    /** L/R in; outL/outR are null unless routing, when the processor must fill them. */
    using Feed = std::function<void (const float* L, const float* R, float* outL, float* outR, int n)>;

    Loopback();
    ~Loopback();

    /** Output devices that can be monitored. The first entry is the system default output. */
    static juce::Array<Source> list (juce::String& error);

    /** Opens the source and starts calling feed() from a capture thread. Blocks until the device
        is open (or fails). Calls stop() first. */
    bool start (const juce::String& id, Feed feed, juce::String& error);
    void stop();

    bool isRunning() const noexcept { return running; }
    double getRate() const noexcept { return rate; }
    juce::String getId() const { return id; }
    juce::String getName() const { return name; }

    /** Whether this platform can route audio through the app (Linux only). */
    static bool canRoute() noexcept;
    /** Start or stop routing the monitored output's apps through the app. */
    bool setRouting (bool on, juce::String& error);
    bool isRouting() const noexcept { return routing.load(); }

    struct Impl;
    struct Router;

private:
    std::unique_ptr<Impl> impl;
    std::unique_ptr<Router> router;
    std::mutex routeMutex;
    std::atomic<bool> routing { false };
    bool running = false;
    double rate = 0;
    juce::String id, name;

    JUCE_DECLARE_NON_COPYABLE (Loopback)
};

} // namespace jambi
