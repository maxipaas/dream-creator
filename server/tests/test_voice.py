"""Stimmauswertung und Whisper-Filter mit synthetischer Sprache testen, ohne Mikrofon und ohne Kosten.

  uv run python tests/test_voice.py

Erzeugt Sätze mit der macOS-Stimme (normal, laut, leise, schnell, langsam, geflüstert) und prüft, was voice.py misst.
Danach bekommt Whisper Rauschen, Musik und Klatschen: dabei darf kein Text herauskommen.
"""
import subprocess, sys, tempfile, wave
from pathlib import Path
import numpy as np
sys.path.insert(0, str(Path(__file__).parent.parent))
import audio, voice

RATE = 16000
def say(text, v="Anna", rate=None):
    aiff = tempfile.mktemp(suffix=".aiff"); wav = aiff[:-5] + ".wav"
    cmd = ["say", "-v", v, "-o", aiff] + (["-r", str(rate)] if rate else []) + [text]
    subprocess.run(cmd, check=True)
    subprocess.run(["afconvert", "-f", "WAVE", "-d", "LEI16@16000", "-c", "1", aiff, wav], check=True)
    with wave.open(wav) as w:
        x = np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16).astype(np.float32) / 32768
    return x

rng = np.random.default_rng(1)
room = lambda n: rng.normal(0, 0.003, n).astype(np.float32)  # leises Raumrauschen
def scene(x, gain):
    pad = np.zeros(int(0.3 * RATE), np.float32)
    y = np.concatenate([pad, x * gain, pad])
    return y + room(len(y))
THRESH = 0.003 * 3.0  # Grundrauschen x START_FACTOR wie im Mikrofon-Code

S = "Ich stand am Meer und ein riesiger Wal tauchte aus dem Wasser auf."
base = say(S)
cases = [
    ("normal 1", scene(base, 0.5)),
    ("normal 2", scene(say("Über mir flog eine Eule durch den dunklen Wald."), 0.5)),
    ("normal 3", scene(say("Auf der Wiese stand ein altes Klavier im Regen."), 0.5)),
    ("laut", scene(base, 1.4)),
    ("leise", scene(base, 0.18)),
    ("schnell", scene(say(S, rate=270), 0.5)),
    ("langsam", scene(say(S, rate=120), 0.5)),
    ("geflüstert (Whisper-Stimme)", scene(say("I was standing by the sea and a huge whale came out of the water.", v="Whisper"), 0.5)),
]
audio._transcribe(base)  # Modell laden
for name, x in cases:
    text = audio._transcribe(x)
    how = voice.analyze(x, THRESH, text or S)
    print(f"{name:28s} laut {how['loud']:+.2f}  flüstern {how['whisper']:.2f}  Tempo {how['tempo']:+.2f}  lebhaft {how['lively']:+.2f}  roh {how['raw']}")
    print(f"{'':28s} Whisper: {text!r}")

print("\n--- Filter: nichts Gesagtes ---")
noise = [
    ("Stille mit Rauschen 3 s", room(3 * RATE)),
    ("lauteres Rauschen 3 s", rng.normal(0, 0.05, 3 * RATE).astype(np.float32)),
    ("Musik-Akkord 4 s", (0.15 * sum(np.sin(2 * np.pi * f * np.arange(4 * RATE) / RATE) for f in (220, 277, 330))).astype(np.float32) / 3),
    ("Klatschen", np.concatenate([np.concatenate([rng.normal(0, 0.4, 800) * np.exp(-np.arange(800) / 150), np.zeros(5600)]) for _ in range(8)]).astype(np.float32)),
]
for name, x in noise:
    print(f"{name:28s} → {audio._transcribe(x)!r}")
