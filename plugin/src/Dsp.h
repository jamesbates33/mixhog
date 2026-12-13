#pragma once
// Real-time measurement pieces. They mirror the website's JavaScript (bands.js,
// analysis-worker.js and the AudioWorklet meter in app.js) so the plugin reads the same.
#include <juce_audio_basics/juce_audio_basics.h>
#include <array>
#include <atomic>
#include <cmath>

namespace jambi
{

//============================================================================== K-weighting
// ITU-R BS.1770 K-weighting for any sample rate (same derivation as bands.js / libebur128).
struct Biquad
{
    double b0 = 1, b1 = 0, b2 = 0, a1 = 0, a2 = 0;
    double x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    inline double process (double x) noexcept
    {
        const double y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
        x2 = x1; x1 = x; y2 = y1; y1 = y;
        return y;
    }
    void reset() noexcept { x1 = x2 = y1 = y2 = 0; }
};

inline void kWeighting (double fs, Biquad& shelf, Biquad& hp)
{
    double f0 = 1681.974450955533, G = 3.999843853973347, Q = 0.7071752369554196;
    double K = std::tan (juce::MathConstants<double>::pi * f0 / fs);
    const double Vh = std::pow (10.0, G / 20.0), Vb = std::pow (Vh, 0.4996667741545416);
    double a0 = 1 + K / Q + K * K;
    shelf.b0 = (Vh + Vb * K / Q + K * K) / a0;
    shelf.b1 = 2 * (K * K - Vh) / a0;
    shelf.b2 = (Vh - Vb * K / Q + K * K) / a0;
    shelf.a1 = 2 * (K * K - 1) / a0;
    shelf.a2 = (1 - K / Q + K * K) / a0;
    f0 = 38.13547087602444; Q = 0.5003270373238773;
    K = std::tan (juce::MathConstants<double>::pi * f0 / fs);
    a0 = 1 + K / Q + K * K;
    hp.b0 = 1; hp.b1 = -2; hp.b2 = 1;
    hp.a1 = 2 * (K * K - 1) / a0;
    hp.a2 = (1 - K / Q + K * K) / a0;
}

//============================================================================== band solo
// 2nd-order Butterworth high/low-pass (RBJ cookbook, Q = 1/sqrt2): the same filters as the
// website's Solo buttons (WebAudio BiquadFilterNode), two of each in series.
inline void butterworth (Biquad& f, double fs, double fc, bool highpass)
{
    fc = juce::jlimit (5.0, fs * 0.475, fc);
    const double w = 2 * juce::MathConstants<double>::pi * fc / fs, cw = std::cos (w), alpha = std::sin (w) / (2 * 0.7071067811865476);
    const double a0 = 1 + alpha;
    if (highpass) { f.b0 = (1 + cw) / 2 / a0; f.b1 = -(1 + cw) / a0; f.b2 = f.b0; }
    else { f.b0 = (1 - cw) / 2 / a0; f.b1 = (1 - cw) / a0; f.b2 = f.b0; }
    f.a1 = -2 * cw / a0;
    f.a2 = (1 - alpha) / a0;
}

// Band solo for one stereo signal: HP+HP+LP+LP, faded in/out over ~10 ms so switching doesn't click.
struct SoloFilter
{
    Biquad hp[2][2], lp[2][2];
    float lo = -1, hi = -1;
    double mix = 0, target = 0, step = 0.002;

    void prepare (double fs) { reset(); step = 1.0 / (0.01 * fs); lo = hi = -1; }
    void reset() noexcept { for (auto& c : hp) for (auto& f : c) f.reset(); for (auto& c : lp) for (auto& f : c) f.reset(); mix = 0; }
    /** Call once per block: hi <= lo means off. */
    void set (float newLo, float newHi, double fs)
    {
        const bool on = newHi > newLo && newLo >= 0;
        target = on ? 1.0 : 0.0;
        if (on && (newLo != lo || newHi != hi))
        {
            for (int c = 0; c < 2; ++c)
                for (int k = 0; k < 2; ++k) { butterworth (hp[c][k], fs, newLo, true); butterworth (lp[c][k], fs, newHi, false); }
            lo = newLo; hi = newHi;
        }
    }
    inline void process (double& l, double& r) noexcept
    {
        if (mix != target) mix = target > mix ? std::min (1.0, mix + step) : std::max (0.0, mix - step);
        if (mix <= 0) return;
        const double fl = lp[0][1].process (lp[0][0].process (hp[0][1].process (hp[0][0].process (l))));
        const double fr = lp[1][1].process (lp[1][0].process (hp[1][1].process (hp[1][0].process (r))));
        l = l * (1 - mix) + fl * mix;
        r = r * (1 - mix) + fr * mix;
    }
};

// Several solo ranges at once (J.soloRuns: neighbouring bands already merged), each its own
// HP+HP+LP+LP, summed, faded in/out over ~10 ms. One range = exactly SoloFilter.
struct SoloBands
{
    static constexpr int R = 4;
    Biquad hp[R][2][2], lp[R][2][2];
    float lo[R] {}, hi[R] {};
    bool on[R] {};
    double mix = 0, target = 0, step = 0.002;

    void prepare (double fs) { reset(); step = 1.0 / (0.01 * fs); for (int r = 0; r < R; ++r) { lo[r] = hi[r] = -1; on[r] = false; } }
    void resetRun (int r) noexcept { for (auto& c : hp[r]) for (auto& f : c) f.reset(); for (auto& c : lp[r]) for (auto& f : c) f.reset(); }
    void reset() noexcept { for (int r = 0; r < R; ++r) resetRun (r); mix = 0; }
    /** Once per block: newHi <= newLo means that run is off; all off = solo off (fades out on the last ranges). */
    void set (const float* newLo, const float* newHi, double fs)
    {
        bool any = false;
        for (int r = 0; r < R; ++r) any = any || (newHi[r] > newLo[r] && newLo[r] >= 0);
        target = any ? 1.0 : 0.0;
        if (! any) { if (mix <= 0) for (int r = 0; r < R; ++r) on[r] = false; return; }
        for (int r = 0; r < R; ++r)
        {
            const bool o = newHi[r] > newLo[r] && newLo[r] >= 0;
            if (o && (newLo[r] != lo[r] || newHi[r] != hi[r]))
            {
                for (int c = 0; c < 2; ++c)
                    for (int k = 0; k < 2; ++k) { butterworth (hp[r][c][k], fs, newLo[r], true); butterworth (lp[r][c][k], fs, newHi[r], false); }
                lo[r] = newLo[r]; hi[r] = newHi[r];
            }
            if (o && ! on[r]) resetRun (r);
            on[r] = o;
        }
    }
    inline void process (double& l, double& r) noexcept
    {
        if (mix != target) mix = target > mix ? std::min (1.0, mix + step) : std::max (0.0, mix - step);
        if (mix <= 0) return;
        double fl = 0, fr = 0;
        for (int k = 0; k < R; ++k)
        {
            if (! on[k]) continue;
            fl += lp[k][0][1].process (lp[k][0][0].process (hp[k][0][1].process (hp[k][0][0].process (l))));
            fr += lp[k][1][1].process (lp[k][1][0].process (hp[k][1][1].process (hp[k][1][0].process (r))));
        }
        l = l * (1 - mix) + fl * mix;
        r = r * (1 - mix) + fr * mix;
    }
};

//============================================================================== band match preview
// One RBJ peaking bell per 1/3-octave band (the site's J.BANDS), gains from J.matchEq() in
// live.js, so the plugin plays exactly the filters the website does (Web Audio 'peaking'
// BiquadFilterNode = the same cookbook filter). Gains glide (~40 dB/s) so updates don't click;
// a bell at 0 dB is skipped but keeps its state in step, so it can come back without a jump.
struct MatchEq
{
    static constexpr int N = 30;
    static constexpr double freqs[N] = { 25, 31.5, 40, 50, 63, 80, 100, 125, 160, 200, 250, 315, 400, 500, 630, 800,
                                         1000, 1250, 1600, 2000, 2500, 3150, 4000, 5000, 6300, 8000, 10000, 12500, 16000, 20000 };
    Biquad f[2][N];
    double g[N] {}, tg[N] {}, q[N] {}, qd = 4.318;
    double lvl = 1, tlvl = 1, fs = 48000, lvlStep = 0.0005;

    void prepare (double rate)
    {
        fs = rate;
        lvlStep = 1.0 / (0.05 * rate);
        for (int i = 0; i < N; ++i) { g[i] = tg[i] = 0; q[i] = qd; design (i); }
        lvl = tlvl = 1;
        for (auto& c : f) for (auto& b : c) b.reset();
    }
    /** Once per block, before process(): target gains (dB, J.BANDS order), Q and level (dB). */
    void set (const float* gains, float newQ, float levelDb, int blockLen)
    {
        const double maxStep = 40.0 * blockLen / fs;   // dB this block
        for (int i = 0; i < N; ++i)
        {
            tg[i] = juce::jlimit (-12.0, 12.0, (double) gains[i]);
            const double nq = newQ > 0.1f ? (double) newQ : qd;
            if (g[i] != tg[i] || q[i] != nq)
            {
                g[i] = tg[i] > g[i] ? std::min (tg[i], g[i] + maxStep) : std::max (tg[i], g[i] - maxStep);
                q[i] = nq;
                design (i);
            }
        }
        tlvl = std::pow (10.0, juce::jlimit (-12.0f, 12.0f, levelDb) / 20.0);
    }
    void design (int i)
    {
        const double A = std::pow (10.0, g[i] / 40), w0 = 2 * juce::MathConstants<double>::pi * std::min (freqs[i], fs * 0.49) / fs;
        const double al = std::sin (w0) / (2 * q[i]), c = std::cos (w0), a0 = 1 + al / A;
        for (auto& ch : f)
        {
            auto& b = ch[i];
            b.b0 = (1 + al * A) / a0; b.b1 = -2 * c / a0; b.b2 = (1 - al * A) / a0;
            b.a1 = -2 * c / a0; b.a2 = (1 - al / A) / a0;
        }
    }
    bool active() const noexcept
    {
        if (lvl != 1 || tlvl != 1) return true;
        for (int i = 0; i < N; ++i) if (g[i] != 0) return true;
        return false;
    }
    inline void process (double& l, double& r) noexcept
    {
        for (int i = 0; i < N; ++i)
        {
            if (g[i] == 0)
            {
                // identity: keep the state as if it had run, so switching it on doesn't jump
                auto& L = f[0][i]; L.x2 = L.x1; L.x1 = l; L.y2 = L.y1; L.y1 = l;
                auto& R = f[1][i]; R.x2 = R.x1; R.x1 = r; R.y2 = R.y1; R.y1 = r;
                continue;
            }
            l = f[0][i].process (l);
            r = f[1][i].process (r);
        }
        if (lvl != tlvl) lvl = tlvl > lvl ? std::min (tlvl, lvl + lvlStep) : std::max (tlvl, lvl - lvlStep);
        l *= lvl; r *= lvl;
    }
};

//============================================================================== true peak
// 4x oversampling polyphase FIR (64 taps, Kaiser beta 7), identical to the worker's filter.
struct TruePeak
{
    static constexpr int P = 4, T = 16;
    double ph[P][T] {};
    double hist[2][T] {};
    int pos = 0;

    TruePeak()
    {
        constexpr int N = 64;
        const double c = N / 2.0;
        auto bessel0 = [] (double x) { double s = 1, t = 1; for (int k = 1; k < 25; ++k) { t *= (x / (2 * k)) * (x / (2 * k)); s += t; } return s; };
        const double beta = 7, i0b = bessel0 (beta);
        double h[N];
        for (int j = 0; j < N; ++j)
        {
            const double t = (j - c) / P;
            const double sinc = t == 0 ? 1.0 : std::sin (juce::MathConstants<double>::pi * t) / (juce::MathConstants<double>::pi * t);
            const double r = (j - c) / c;
            h[j] = sinc * bessel0 (beta * std::sqrt (std::max (0.0, 1 - r * r))) / i0b;
        }
        for (int p = 0; p < P; ++p)
        {
            double s = 0;
            for (int k = 0; k < T; ++k) { ph[p][k] = h[p + P * k]; s += ph[p][k]; }
            for (int k = 0; k < T; ++k) ph[p][k] /= s;
        }
    }
    void reset() noexcept { std::memset (hist, 0, sizeof (hist)); pos = 0; }

    // push one stereo sample; returns the largest absolute inter-sample value
    inline double process (double l, double r) noexcept
    {
        pos = (pos + 1) % T;
        hist[0][pos] = l; hist[1][pos] = r;
        double m = 0;
        for (int ch = 0; ch < 2; ++ch)
            for (int p = 0; p < P; ++p)
            {
                double y = 0;
                int idx = pos;
                for (int k = 0; k < T; ++k) { y += hist[ch][idx] * ph[p][k]; idx = idx == 0 ? T - 1 : idx - 1; }
                m = std::max (m, std::abs (y));
            }
        return m;
    }
};

//============================================================================== lock-free rings
// 100 ms loudness segment, as the site's AudioWorklet posts them
struct Segment
{
    float zl, zr, pk, ll, rr, lr, tp;
    bool playing;
};

template <typename T, int N>
struct SpscRing
{
    std::array<T, N> buf {};
    std::atomic<int> w { 0 }, r { 0 };
    bool push (const T& v) noexcept
    {
        const int wi = w.load (std::memory_order_relaxed), next = (wi + 1) % N;
        if (next == r.load (std::memory_order_acquire)) return false;
        buf[(size_t) wi] = v;
        w.store (next, std::memory_order_release);
        return true;
    }
    bool pop (T& v) noexcept
    {
        const int ri = r.load (std::memory_order_relaxed);
        if (ri == w.load (std::memory_order_acquire)) return false;
        v = buf[(size_t) ri];
        r.store ((ri + 1) % N, std::memory_order_release);
        return true;
    }
    void clear() noexcept { r.store (w.load()); }
};

// Latest N samples of a signal (overwritten continuously; readers copy a snapshot).
template <int N>
struct HistoryRing
{
    static_assert ((N & (N - 1)) == 0, "power of two");
    std::array<float, N> buf {};
    std::atomic<uint32_t> w { 0 };
    inline void write (float v) noexcept
    {
        const auto i = w.load (std::memory_order_relaxed);
        buf[i & (N - 1)] = v;
        w.store (i + 1, std::memory_order_release);
    }
    // copy the last n samples (oldest first)
    void read (float* out, int n) const noexcept
    {
        const auto end = w.load (std::memory_order_acquire);
        for (int k = 0; k < n; ++k) out[k] = buf[(end - (uint32_t) n + (uint32_t) k) & (N - 1)];
    }
};

} // namespace jambi
