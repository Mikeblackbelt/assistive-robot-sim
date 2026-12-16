"""EEG preprocessing and alertness features for two frontal channels (AF7, AF8).

Specified by the proposal:
  * bandpass 1-45 Hz, 60 Hz notch
  * blink (and muscle) artefact removal by regression against an EOG channel derived
    from AF7/AF8
  * features per 4-second window: frontal alpha power, theta/beta ratio, blink rate,
    alpha asymmetry

Works at any sampling rate whose Nyquist is above 60 Hz (500 Hz headband, 160 Hz
public recording).

Honest limits written into the code, not hidden:
  * With only two frontal channels, the "EOG" is estimated from the same two channels
    (low-passed common signal during detected blinks). Regression removes that shared
    blink component; it cannot separate brain activity that has the same shape.
  * Muscle activity is broadband. Regression against an EOG channel does not remove
    it; the 1-45 Hz band limits it and windows with high 30-45 Hz power are FLAGGED,
    not cleaned.
"""
from __future__ import annotations

import numpy as np
from scipy import signal

BANDS = {"delta": (1, 4), "theta": (4, 8), "alpha": (8, 12), "beta": (13, 30), "gamma_low": (30, 45)}
WINDOW_S = 4.0
HOP_S = 1.0


def bandpass(x, fs, lo=1.0, hi=45.0, order=4):
    sos = signal.butter(order, [lo, hi], btype="bandpass", fs=fs, output="sos")
    return signal.sosfiltfilt(sos, x)


def notch(x, fs, f0=60.0, q=30.0):
    b, a = signal.iirnotch(f0, q, fs=fs)
    return signal.filtfilt(b, a, x)


def derive_eog(af7, af8, fs, k_mad=5.0):
    """Estimate a vertical-EOG channel from the two frontal electrodes.

    Blinks appear with the same polarity on AF7 and AF8, so their mean, high-passed at
    0.5 Hz and low-passed at 6 Hz, is dominated by eye movement. Blinks are peaks above
    median + k_mad * MAD (at least 0.25 s apart). The returned EOG is that signal inside
    +-0.25 s of each blink and zero elsewhere, so slow EEG outside blinks is untouched.
    """
    common = 0.5 * (af7 + af8)
    sos = signal.butter(2, [0.5, 6.0], btype="bandpass", fs=fs, output="sos")
    veog = signal.sosfiltfilt(sos, common)
    med = np.median(veog)
    mad = np.median(np.abs(veog - med)) + 1e-9
    peaks, _ = signal.find_peaks(veog, height=med + k_mad * 1.4826 * mad, distance=int(0.25 * fs))
    mask = np.zeros_like(veog)
    half = int(0.25 * fs)
    for p in peaks:
        mask[max(0, p - half): p + half] = 1.0
    if mask.any():  # smooth mask edges (Hann taper) to avoid steps
        taper = np.hanning(int(0.1 * fs) | 1)
        mask = np.clip(np.convolve(mask, taper / taper.sum(), mode="same"), 0, 1)
    return veog * mask, peaks / fs


def regress_eog(x, eog):
    """Least-squares removal of the EOG component: x_clean = x - b * eog."""
    denom = float(np.dot(eog, eog))
    if denom < 1e-12:
        return x.copy(), 0.0
    b = float(np.dot(x - x.mean(), eog) / denom)
    return x - b * eog, b


def preprocess(af7, af8, fs):
    """Full chain. Returns dict with each intermediate stage (for display) and the
    blink times."""
    stages = {"raw": (af7, af8)}
    f7, f8 = notch(bandpass(af7, fs), fs), notch(bandpass(af8, fs), fs)
    stages["filtered"] = (f7, f8)
    # EOG from the *unfiltered-above-45* signal is fine: derive from the filtered data
    eog, blink_t = derive_eog(f7, f8, fs)
    c7, b7 = regress_eog(f7, eog)
    c8, b8 = regress_eog(f8, eog)
    stages["clean"] = (c7, c8)
    return dict(stages=stages, eog=eog, blink_times=blink_t, coef={"AF7": b7, "AF8": b8})


def psd(x, fs, nperseg=None):
    nperseg = nperseg or int(min(len(x), 2 * fs))
    f, p = signal.welch(x, fs=fs, nperseg=nperseg)
    return f, p


def band_power(f, p, band):
    lo, hi = band
    m = (f >= lo) & (f < hi)
    return float(np.trapezoid(p[m], f[m])) if m.any() else float("nan")


def window_features(c7, c8, fs, blink_times, t0=0.0, window_s=WINDOW_S, hop_s=HOP_S):
    """Sliding 4 s windows (1 s hop, to match the 1 Hz risk update).

    alpha_power      log10 mean(AF7, AF8) alpha (8-12 Hz) power, uV^2
    theta_beta       theta (4-8 Hz) / beta (13-30 Hz) power, mean of both channels
    blink_rate       blinks per minute inside the window
    alpha_asym       ln(alpha AF8) - ln(alpha AF7)  (frontal alpha asymmetry)
    muscle_flag      1 if 30-45 Hz power > 35% of 1-45 Hz power on either channel
    """
    n = len(c7)
    w, h = int(window_s * fs), int(hop_s * fs)
    rows = []
    for start in range(0, n - w + 1, h):
        seg7, seg8 = c7[start:start + w], c8[start:start + w]
        f, p7 = psd(seg7, fs)
        _, p8 = psd(seg8, fs)
        a7, a8 = band_power(f, p7, BANDS["alpha"]), band_power(f, p8, BANDS["alpha"])
        th = 0.5 * (band_power(f, p7, BANDS["theta"]) + band_power(f, p8, BANDS["theta"]))
        be = 0.5 * (band_power(f, p7, BANDS["beta"]) + band_power(f, p8, BANDS["beta"]))
        tot7, tot8 = band_power(f, p7, (1, 45)), band_power(f, p8, (1, 45))
        g7, g8 = band_power(f, p7, BANDS["gamma_low"]), band_power(f, p8, BANDS["gamma_low"])
        ws, we = t0 + start / fs, t0 + (start + w) / fs
        nb = int(np.sum((blink_times >= start / fs) & (blink_times < (start + w) / fs)))
        rows.append(dict(
            t_start=round(ws, 3), t_end=round(we, 3),
            alpha_power=float(np.log10(0.5 * (a7 + a8) + 1e-12)),
            theta_beta=float(th / (be + 1e-12)),
            blink_rate=nb * 60.0 / window_s,
            alpha_asym=float(np.log(a8 + 1e-12) - np.log(a7 + 1e-12)),
            muscle_flag=int(max(g7 / (tot7 + 1e-12), g8 / (tot8 + 1e-12)) > 0.35),
        ))
    return rows
