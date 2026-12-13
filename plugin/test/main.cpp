// Headless check of the processor: capture is bit-exact, loudness segments match BS.1770,
// the reference loads, resamples and plays in sync mode. Usage: JambiTest mix.wav ref.wav
#include "../src/PluginProcessor.h"

struct FakeHead : juce::AudioPlayHead
{
    bool playing = true; juce::int64 t = 0;
    juce::Optional<PositionInfo> getPosition() const override
    {
        PositionInfo p; p.setIsPlaying (playing); p.setTimeInSamples (t); return p;
    }
};

int main (int argc, char** argv)
{
    juce::ScopedJuceInitialiser_GUI init;
    // Overlap tab check: JambiTest --overlap
    // A = 80 Hz sine on the main input, B = 1 kHz sine on the sidechain. A's spectrum must peak at
    // 80 Hz, B's at 1 kHz, the output must be A untouched, and without a sidechain it says so.
    if (argc >= 2 && juce::String (argv[1]) == "--overlap")
    {
        const double sr = 48000; const int bs = 512;
        int fails = 0;
        auto okv = [&] (bool c, const char* what) { std::printf ("  %s %s\n", c ? "ok  " : "FAIL", what); if (! c) ++fails; };
        auto peakHz = [&] (const std::vector<float>& v) {
            size_t k = 1; for (size_t i = 2; i < v.size(); ++i) if (v[i] > v[k]) k = i;
            return (double) k * sr / JambiProcessor::fftSize; };
        for (int withSc = 1; withSc >= 0; --withSc)
        {
            JambiProcessor p;
            auto layout = p.getBusesLayout();
            layout.inputBuses.getReference (1) = withSc ? juce::AudioChannelSet::stereo() : juce::AudioChannelSet::disabled();
            okv (p.setBusesLayout (layout), withSc ? "layout: stereo + stereo sidechain accepted" : "layout: sidechain disabled accepted");
            p.prepareToPlay (sr, bs);
            const int inCh = p.getTotalNumInputChannels();
            juce::AudioBuffer<float> buf (std::max (inCh, 2), bs);
            juce::MidiBuffer midi;
            double ph = 0; float maxErr = 0;
            for (int blk = 0; blk < 40; ++blk)
            {
                std::vector<float> a ((size_t) bs);
                for (int i = 0; i < bs; ++i, ph += 1)
                {
                    a[(size_t) i] = (float) (0.5 * std::sin (2 * juce::MathConstants<double>::pi * 80 * ph / sr));
                    buf.setSample (0, i, a[(size_t) i]); buf.setSample (1, i, a[(size_t) i]);
                    if (inCh >= 4) { const float b = (float) (0.3 * std::sin (2 * juce::MathConstants<double>::pi * 1000 * ph / sr)); buf.setSample (2, i, b); buf.setSample (3, i, b); }
                }
                p.processBlock (buf, midi);
                for (int i = 0; i < bs; ++i) maxErr = std::max ({ maxErr, std::abs (buf.getSample (0, i) - a[(size_t) i]), std::abs (buf.getSample (1, i) - a[(size_t) i]) });
            }
            okv (maxErr < 1e-6f, "output = input A (sidechain only measured)");
            if (withSc)
            {
                okv (p.sidechainConnected(), "sidechain reported connected");
                okv (p.sidechainLevel() > 0.25f, "sidechain level seen");
                std::vector<float> A, B; p.overlapSpectra (A, B);
                std::printf ("       A peaks at %.1f Hz, B peaks at %.1f Hz\n", peakHz (A), peakHz (B));
                okv (std::abs (peakHz (A) - 80) < 6, "A spectrum peaks at 80 Hz");
                okv (std::abs (peakHz (B) - 1000) < 6, "B spectrum peaks at 1 kHz");
                // calibration like the main analyser: a 0.5 sine summed over its peak bins ~ 0.125 (power)
                double sa = 0; for (size_t i = 1; i < A.size(); ++i) { const double f = (double) i * sr / JambiProcessor::fftSize; if (f > 60 && f < 100) sa += A[i]; }
                std::printf ("       A power around 80 Hz: %.4f (0.5 amplitude sine -> 0.125)\n", sa);
                okv (std::abs (10 * std::log10 (sa / 0.125)) < 1.0, "A level calibrated within 1 dB");
            }
            else okv (! p.sidechainConnected(), "no sidechain: reported not connected");
        }
        std::printf ("%s\n", fails ? "OVERLAP FAILED" : "overlap: all passed");
        return fails ? 1 : 0;
    }
    // Linux routing check: JambiTest --route <monitor source> [seconds]
    // Monitors the output, turns on the Bass solo (routes the playing apps through the app),
    // waits, then turns it off. Inspect with pactl / parecord from another shell meanwhile.
    // Band match check: JambiTest --match case.txt (written by the site's J.matchEq in Node):
    // line 1 = 30 gains (dB, J.BANDS order), line 2 = Q, line 3 = level (dB), then "freq expectedDb"
    // lines. Sines through the processor must come out at the site's predicted level (±0.15 dB).
    if (argc >= 3 && juce::String (argv[1]) == "--match")
    {
        juce::StringArray lines; lines.addLines (juce::File (argv[2]).loadFileAsString());
        lines.removeEmptyStrings();
        auto nums = [] (const juce::String& l) { juce::StringArray t; t.addTokens (l, " ", ""); t.removeEmptyStrings(); return t; };
        const auto g = nums (lines[0]);
        const double sr = 48000; const int bs = 512;
        int fails = 0;
        for (int li = 3; li < lines.size(); ++li)
        {
            const auto t = nums (lines[li]);
            const double f = t[0].getDoubleValue(), want = t[1].getDoubleValue();
            JambiProcessor p;
            p.setPlayConfigDetails (2, 2, sr, bs);
            p.prepareToPlay (sr, bs);
            for (int i = 0; i < jambi::MatchEq::N; ++i) p.matchGain[i] = g[i].getFloatValue();
            p.matchQ = lines[1].getFloatValue();
            p.matchLevel = lines[2].getFloatValue();
            p.matchOn = true;
            juce::AudioBuffer<float> b (2, bs); juce::MidiBuffer midi;
            double ph = 0, inP = 0, outP = 0;
            for (int blk = 0; blk < 400; ++blk)   // ~4.3 s: glide in, settle, then measure the last 2 s
            {
                for (int i = 0; i < bs; ++i)
                {
                    const float x = (float) (0.25 * std::sin (ph)); ph += 2 * juce::MathConstants<double>::pi * f / sr;
                    b.setSample (0, i, x); b.setSample (1, i, x);
                    if (blk >= 212) inP += (double) x * x;
                }
                p.processBlock (b, midi);
                if (blk >= 212) for (int i = 0; i < bs; ++i) outP += (double) b.getSample (0, i) * b.getSample (0, i);
            }
            const double got = 10 * std::log10 (outP / inP);
            const bool ok = std::abs (got - want) < 0.15;
            if (! ok) ++fails;
            std::printf ("  %s %7.1f Hz  want %+6.2f dB  got %+6.2f dB\n", ok ? "ok  " : "FAIL", f, want, got);
        }
        std::printf ("%s\n", fails ? "MATCH FAILED" : "match: all passed");
        return fails ? 1 : 0;
    }

    if (argc >= 3 && juce::String (argv[1]) == "--route")
    {
        JambiProcessor p;
        const int secs = argc > 3 ? std::atoi (argv[3]) : 4;
        auto err = p.setMonitorSource (argv[2]);
        std::printf ("monitor: %s %s\n", err.isEmpty() ? "ok" : "FAIL", err.toRawUTF8());
        if (err.isNotEmpty()) return 1;
        juce::Thread::sleep (1000);
        p.soloLo[0] = 56; p.soloHi[0] = 140;
        err = p.updateRouting();
        std::printf ("route on: %s %s routing=%d\n", err.isEmpty() ? "ok" : "FAIL", err.toRawUTF8(), (int) p.monitorSourceInfo()["routing"]);
        std::fflush (stdout);
        juce::Thread::sleep (secs * 1000);
        p.soloHi[0] = 0;
        err = p.updateRouting();
        std::printf ("route off: %s %s routing=%d\n", err.isEmpty() ? "ok" : "FAIL", err.toRawUTF8(), (int) p.monitorSourceInfo()["routing"]);
        std::fflush (stdout);
        juce::Thread::sleep (1500);
        p.setMonitorSource ({});
        return 0;
    }
    if (argc < 3) { std::puts ("usage: JambiTest mix.wav ref.wav"); return 2; }
    juce::AudioFormatManager fm; fm.registerBasicFormats();
    std::unique_ptr<juce::AudioFormatReader> rd (fm.createReaderFor (juce::File (argv[1])));
    const int len = (int) rd->lengthInSamples; const double sr = rd->sampleRate;
    juce::AudioBuffer<float> in (2, len); rd->read (&in, 0, len, 0, true, true);

    JambiProcessor p; FakeHead head; p.setPlayHead (&head);
    p.prepareToPlay (sr, 512);
    p.captureArm();
    juce::MidiBuffer midi; juce::AudioBuffer<float> blk (2, 512);
    std::vector<jambi::Segment> segs;
    int frames = 0; double csr = 0;
    for (int pos = 0; pos < len; pos += 512)
    {
        const int n = std::min (512, len - pos);
        blk.setSize (2, n, false, false, true);
        for (int c = 0; c < 2; ++c) blk.copyFrom (c, 0, in, c, pos, n);
        head.t = pos;
        p.processBlock (blk, midi);
        // output must be the untouched mix while A is selected
        for (int c = 0; c < 2; ++c) for (int i = 0; i < n; ++i)
            if (blk.getSample (c, i) != in.getSample (c, pos + i)) { std::printf ("FAIL passthrough at %d\n", pos + i); return 1; }
        if ((pos / 512) % 200 == 0) p.captureBytes (frames, csr); // drain like the timer would
    }
    head.playing = false; blk.clear(); p.processBlock (blk, midi); // stop → take complete
    auto bytes = p.captureBytes (frames, csr);
    std::printf ("capture: state=%d frames=%d of %d\n", (int) p.captureState(), frames, len);
    const float* cl = reinterpret_cast<const float*> (bytes.data());
    for (int i = 0; i < len; ++i) if (cl[i] != in.getSample (0, i) || cl[frames + i] != in.getSample (1, i)) { std::printf ("FAIL capture mismatch at %d\n", i); return 1; }
    std::puts ("capture bit-exact: ok");

    // integrated loudness from the live segments (same gating as bands.js)
    juce::Array<juce::var> sv; p.popSegments (sv);
    std::vector<double> segPow; double tpMax = 0;
    for (auto& s : sv) { segPow.push_back ((double) s[0] + (double) s[1]); tpMax = std::max (tpMax, (double) s[6]); }
    std::vector<double> blocks;
    for (size_t i = 3; i < segPow.size(); ++i) blocks.push_back ((segPow[i] + segPow[i-1] + segPow[i-2] + segPow[i-3]) / 4);
    const double absG = std::pow (10.0, (-70 + 0.691) / 10);
    double s = 0; int n = 0; for (auto b : blocks) if (b > absG) { s += b; ++n; }
    const double rel = s / n * 0.1; double s2 = 0; int n2 = 0; for (auto b : blocks) if (b > absG && b > rel) { s2 += b; ++n2; }
    std::printf ("live: segments=%d integrated=%.2f LUFS truePeak=%.2f dBTP\n", (int) sv.size(), -0.691 + 10 * std::log10 (s2 / n2), 20 * std::log10 (tpMax));

    // spectrum calibration: summed bin powers ≈ mean-square of mid + side over the window
    std::vector<float> m, sd; p.spectrum (m, sd);
    double sum = 0; for (size_t k = 1; k < m.size(); ++k) sum += m[k] + sd[k];
    double ms = 0; for (int i = len - 8192; i < len; ++i) { const double l = in.getSample (0, i), r = in.getSample (1, i); ms += 0.5 * (l * l + r * r); }
    std::printf ("spectrum: summed bins %.2f dB vs signal power %.2f dB (windowed estimate, expect within ~1 dB)\n", 10 * std::log10 (sum), 10 * std::log10 (ms / 8192));

    // reference: load at 48k host rate (file is 44.1k) and play in sync with the song position
    p.prepareToPlay (48000, 512);
    bool loaded = false;
    p.ref.load (juce::File (argv[2]), 48000, [&] (juce::String) { loaded = true; });
    for (int i = 0; i < 200 && p.ref.getState() == jambi::Reference::State::loading; ++i) juce::Thread::sleep (50);
    std::printf ("ref: state=%d duration=%.2f s name=%s\n", (int) p.ref.getState(), p.ref.getDuration(), p.ref.getName().toRawUTF8());
    p.monitorRef = true; head.playing = true;
    double e = 0;
    for (int b = 0; b < 100; ++b) { blk.setSize (2, 512); blk.clear(); head.t = 48000 * 10 + b * 512; p.processBlock (blk, midi); if (b > 5) e += blk.getRMSLevel (0, 0, 512); }
    std::printf ("ref playback at 10 s: rms=%.4f (non-zero = playing) pos=%.2f s\n", e / 94, p.ref.lastPosSec.load());
    head.playing = false; blk.clear(); p.processBlock (blk, midi); p.processBlock (blk, midi);
    std::printf ("ref when stopped (sync): rms=%.5f\n", blk.getRMSLevel (0, 0, 512));

    // band solo (output only): 60-250 Hz passes a 120 Hz tone and cuts a 2 kHz one
    p.monitorRef = false;
    auto toneThrough = [&] (double f)
    {
        double e2 = 0, ph = 0;
        for (int b = 0; b < 200; ++b)
        {
            blk.setSize (2, 512); 
            for (int i = 0; i < 512; ++i) { const float v = (float) (0.5 * std::sin (ph)); ph += 2 * juce::MathConstants<double>::pi * f / 48000; blk.setSample (0, i, v); blk.setSample (1, i, v); }
            p.processBlock (blk, midi);
            if (b > 50) e2 += blk.getRMSLevel (0, 0, 512);
        }
        return 20 * std::log10 (e2 / 149 / (0.5 / std::sqrt (2.0)));
    };
    p.soloLo[0] = 60; p.soloHi[0] = 250;
    const double pass = toneThrough (120), cut = toneThrough (2000);
    // two ranges at once (sub + upper mids): both pass, the gap between them is cut
    p.soloLo[0] = 20; p.soloHi[0] = 56; p.soloLo[1] = 1800; p.soloHi[1] = 5500;
    const double two1 = toneThrough (35), two2 = toneThrough (3000), gap = toneThrough (400);
    p.soloHi[0] = 0; p.soloHi[1] = 0;
    const double off = toneThrough (2000);
    std::printf ("solo 60-250 Hz: 120 Hz %.1f dB, 2 kHz %.1f dB; solo off: 2 kHz %.1f dB\n", pass, cut, off);
    std::printf ("solo 20-56 + 1.8-5.5k: 35 Hz %.1f dB, 3 kHz %.1f dB, 400 Hz %.1f dB\n", two1, two2, gap);
    return 0;
}
