"""Wie wurde etwas gesagt? Lautstärke, Flüstern, Sprechtempo und Lebendigkeit der Stimme.

Alles wird relativ gemessen: gegen die letzten Äußerungen im Raum, nicht gegen feste Grenzen.
So zählt in einem lauten Saal dasselbe als „laut“ wie in einem stillen Raum, und eine tiefe
Männerstimme gilt nicht als ruhiger als eine hohe Kinderstimme.

Ergebnis pro Äußerung (alles grob -1 .. 1, flüstern 0 .. 1):
  loud     lauter (+) oder leiser (-) als sonst
  whisper  geflüstert (kaum Stimmton)
  tempo    schneller (+) oder langsamer (-) als sonst
  lively   lebhafte Sprachmelodie (+) oder monoton (-)
"""
import re
import threading
from collections import deque

import numpy as np

RATE = 16000
FRAME = 640  # 40 ms Fenster
HOP = 320  # alle 20 ms
F0_MIN, F0_MAX = 70.0, 420.0

# Startwerte, bis genug Äußerungen im Raum gehört wurden (typische deutsche Sprache am Mikrofon)
_DEFAULTS = {"level": None, "tempo": 4.6, "spread": 2.6}
_SCALE = {"level": 6.0, "tempo": 1.3, "spread": 1.3}  # so viel Abweichung ergibt den Wert 1
_history: dict[str, deque] = {k: deque(maxlen=12) for k in _DEFAULTS}
_lock = threading.Lock()


def _frames(audio: np.ndarray) -> np.ndarray:
    n = 1 + max(0, len(audio) - FRAME) // HOP
    idx = np.arange(FRAME)[None, :] + HOP * np.arange(n)[:, None]
    return audio[np.minimum(idx, len(audio) - 1)]


def _pitch(frame: np.ndarray) -> float | None:
    """Grundfrequenz per normierter Autokorrelation; None, wenn der Laut nicht stimmhaft ist."""
    x = frame - frame.mean()
    e = float(np.dot(x, x))
    if e < 1e-8:
        return None
    spec = np.fft.rfft(x, 2 * FRAME)
    ac = np.fft.irfft(spec * np.conj(spec))[:FRAME]
    lo, hi = int(RATE / F0_MAX), int(RATE / F0_MIN)
    # Normieren auf die Überlappung, damit lange Perioden nicht benachteiligt werden
    seg = ac[lo:hi] / (ac[0] * (FRAME - np.arange(lo, hi)) / FRAME)
    k = int(np.argmax(seg))
    if seg[k] < 0.55:
        return None
    return RATE / (lo + k)


def _syllables(text: str) -> int:
    return len(re.findall(r"[aeiouyäöü]+", text.lower()))


def measure(audio: np.ndarray, threshold: float, text: str) -> dict:
    """Rohwerte einer Äußerung. threshold ist die Sprachschwelle des Mikrofons (Effektivwert)."""
    frames = _frames(audio.astype(np.float32))
    rms = np.sqrt(np.mean(frames**2, axis=1))
    active = rms > threshold
    if active.sum() < 5:
        return {}
    # Lautstärke: die lautere Hälfte der Sprachstellen, in dB
    act = np.sort(rms[active])
    level = float(20 * np.log10(np.median(act[len(act) // 2 :]) + 1e-9))

    f0 = [_pitch(f) for f in frames[active]]
    voiced = [p for p in f0 if p]
    voiced_ratio = len(voiced) / len(f0)
    spread = float(np.std(12 * np.log2(np.array(voiced) / np.median(voiced)))) if len(voiced) >= 8 else None

    # Sprechzeit ohne längere Pausen (über 0,3 s)
    step, secs, gap = HOP / RATE, 0.0, None
    for a in active:
        if a:
            secs += step + (gap * step if gap is not None and gap * step <= 0.3 else 0.0)
            gap = 0
        elif gap is not None:
            gap += 1
    syl = _syllables(text)
    tempo = syl / secs if secs > 0.4 and syl >= 3 else None
    return {"level": level, "voiced": voiced_ratio, "spread": spread, "tempo": tempo}


def _relative(key: str, value: float | None) -> float:
    if value is None:
        return 0.0
    hist = _history[key]
    ref = float(np.median(hist)) if len(hist) >= 2 else _DEFAULTS[key]
    hist.append(value)
    if ref is None:
        return 0.0
    return float(np.clip((value - ref) / _SCALE[key], -1.0, 1.0))


def analyze(audio: np.ndarray, threshold: float, text: str) -> dict | None:
    raw = measure(audio, threshold, text)
    if not raw:
        return None
    with _lock:
        loud = _relative("level", raw["level"])
        tempo = _relative("tempo", raw["tempo"])
        lively = _relative("spread", raw["spread"])
    # Flüstern hat kaum Stimmton; normale Sprache ist zu 40-70 % stimmhaft
    whisper = float(np.clip((0.3 - raw["voiced"]) / 0.2, 0.0, 1.0))
    if whisper > 0.5:
        lively = 0.0  # ohne Stimmton gibt es keine Melodie
    return {
        "loud": round(loud, 2), "whisper": round(whisper, 2), "tempo": round(tempo, 2), "lively": round(lively, 2),
        "raw": {k: (round(v, 2) if isinstance(v, float) else v) for k, v in raw.items()},
    }
