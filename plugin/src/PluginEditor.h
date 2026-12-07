#pragma once
#include <juce_gui_extra/juce_gui_extra.h>
#include "PluginProcessor.h"

/** The plugin window: a web view running the site's own analysis UI (see plugin/ui). */
class JambiEditor : public juce::AudioProcessorEditor
{
public:
    explicit JambiEditor (JambiProcessor&);
    ~JambiEditor() override;
    void resized() override;
    void paint (juce::Graphics& g) override { g.fillAll (juce::Colour (0xff0a0e0f)); }

private:
    using Completion = juce::WebBrowserComponent::NativeFunctionCompletion;
    JambiProcessor& proc;
    std::shared_ptr<std::atomic<bool>> alive = std::make_shared<std::atomic<bool>> (true);
    std::unique_ptr<juce::FileChooser> chooser;

    juce::WebBrowserComponent::Options options();
    std::optional<juce::WebBrowserComponent::Resource> resource (const juce::String& path);
    /** Run on a background thread, then complete the JS promise on the message thread. */
    void later (std::function<juce::var()> work, Completion done);
    void routeLater (Completion done);
    void completeAsync (Completion done, juce::var v);

    juce::var frame (bool withScope, bool withOverlap = false);
    juce::var info();
    juce::var refInfo();
    juce::var captureInfo();

    juce::WebBrowserComponent web;

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR (JambiEditor)
};
