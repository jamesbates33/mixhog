#include "Reference.h"

namespace jambi
{

Reference::Reference() { formats.registerBasicFormats(); }

Reference::~Reference() { pool.removeAllJobs (true, 10000); }

juce::String Reference::getName() const   { const juce::SpinLock::ScopedLockType l (lock); return data ? data->name : juce::String(); }
juce::File Reference::getFile() const     { const juce::SpinLock::ScopedLockType l (lock); return data ? data->file : juce::File(); }
juce::String Reference::getError() const  { const juce::SpinLock::ScopedLockType l (lock); return error; }
double Reference::getDuration() const
{
    const juce::SpinLock::ScopedLockType l (lock);
    return data ? data->audio.getNumSamples() / data->rate : 0.0;
}

void Reference::clear()
{
    std::unique_ptr<Data> old;
    {
        const juce::SpinLock::ScopedLockType l (lock);
        ++generation;
        old = std::move (data);
        error.clear();
    }
    state = State::empty;
    freePos = 0;
}

void Reference::setHostRate (double rate)
{
    juce::File f;
    {
        const juce::SpinLock::ScopedLockType l (lock);
        if (std::abs (rate - hostRate) < 0.5) return;
        hostRate = rate;
        if (data && std::abs (data->rate - rate) > 0.5) f = data->file;
    }
    if (f.existsAsFile()) load (f, rate, nullptr);
}

void Reference::load (const juce::File& file, double rate, std::function<void (juce::String)> done)
{
    int gen;
    {
        const juce::SpinLock::ScopedLockType l (lock);
        gen = ++generation;
        hostRate = rate;
        error.clear();
    }
    state = State::loading;

    pool.addJob ([this, file, rate, gen, done]
    {
        juce::String err;
        auto out = std::make_unique<Data>();
        std::unique_ptr<juce::AudioFormatReader> reader (formats.createReaderFor (file));
        if (reader == nullptr)
            err = "Can't read " + file.getFileName() + " (WAV, FLAC, AIFF or MP3)";
        else if (reader->lengthInSamples <= 0 || reader->lengthInSamples > (juce::int64) (reader->sampleRate * 60 * 20))
            err = "The file is empty or longer than 20 minutes";
        else
        {
            const int len = (int) reader->lengthInSamples;
            juce::AudioBuffer<float> src (2, len);
            reader->read (&src, 0, len, 0, true, reader->numChannels > 1);
            if (reader->numChannels == 1) src.copyFrom (1, 0, src, 0, 0, len);
            const double ratio = reader->sampleRate / rate;
            if (std::abs (ratio - 1.0) < 1e-6)
                out->audio = std::move (src);
            else
            {
                const int outLen = (int) std::floor (len / ratio);
                out->audio.setSize (2, outLen);
                for (int ch = 0; ch < 2; ++ch)
                {
                    juce::WindowedSincInterpolator interp;
                    // pad the input so the interpolator never reads past the end
                    juce::HeapBlock<float> padded ((size_t) len + 512, true);
                    std::memcpy (padded.get(), src.getReadPointer (ch), sizeof (float) * (size_t) len);
                    interp.process (ratio, padded.get(), out->audio.getWritePointer (ch), outLen);
                }
            }
            out->rate = rate;
            out->name = file.getFileNameWithoutExtension();
            out->file = file;
        }

        std::unique_ptr<Data> old;
        bool current;
        {
            const juce::SpinLock::ScopedLockType l (lock);
            current = gen == generation;
            if (current)
            {
                if (err.isEmpty()) { old = std::move (data); data = std::move (out); }
                error = err;
            }
        }
        if (! current) return;
        state = err.isEmpty() ? State::ready : State::failed;
        if (err.isEmpty()) freePos = 0;
        if (done != nullptr)
            juce::MessageManager::callAsync ([done, err] { done (err); });
    });
}

void Reference::render (float* L, float* R, int n, bool hostPlaying, juce::int64 hostSample, bool monitoringRef) noexcept
{
    const juce::SpinLock::ScopedTryLockType l (lock);
    if (! l.isLocked() || data == nullptr)
    {
        juce::FloatVectorOperations::clear (L, n);
        juce::FloatVectorOperations::clear (R, n);
        return;
    }
    const auto& a = data->audio;
    const juce::int64 len = a.getNumSamples();
    const float* sl = a.getReadPointer (0);
    const float* sr = a.getReadPointer (1);
    const bool free = mode.load() == (int) Mode::free;
    const double tgt = gainTarget.load();
    const double coef = 1.0 - std::exp (-1.0 / (0.03 * data->rate));

    juce::int64 pos;
    bool run;
    if (free)
    {
        run = hostPlaying || monitoringRef;
        pos = freePos.load();
        if (run) freePos = len > 0 ? (pos + n) % len : 0;
    }
    else
    {
        run = hostPlaying;
        pos = hostSample + (juce::int64) std::llround (offsetSec.load() * data->rate);
    }
    lastPosSec = (double) pos / data->rate;

    for (int i = 0; i < n; ++i)
    {
        gain += (tgt - gain) * coef;
        juce::int64 k = pos + i;
        if (free && len > 0) k %= len;
        if (! run || k < 0 || k >= len) { L[i] = R[i] = 0; continue; }
        L[i] = (float) (sl[k] * gain);
        R[i] = (float) (sr[k] * gain);
    }
}

} // namespace jambi
