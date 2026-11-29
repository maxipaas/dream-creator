"""Woche-1-Test Spracherkennung (mlx-whisper, lokal).

  uv run python tests/test_stt.py synth     # 10 Sätze mit der macOS-Stimme erzeugen und erkennen
  uv run python tests/test_stt.py mic       # 6 Sekunden vom Mikrofon aufnehmen und erkennen
"""
import subprocess
import sys
import tempfile
import time
from pathlib import Path

import mlx_whisper

sys.path.insert(0, str(Path(__file__).parent))
MODEL = "mlx-community/whisper-large-v3-turbo"


def transcribe(audio) -> tuple[str, float]:
    t = time.time()
    r = mlx_whisper.transcribe(audio, path_or_hf_repo=MODEL, language="de")
    return r["text"].strip(), time.time() - t


def synth():
    from sentences import SENTENCES

    transcribe(_say("Test."))  # Modell laden, zählt nicht mit
    times = []
    for s in SENTENCES:
        text, dt = transcribe(_say(s))
        times.append(dt)
        print(f"[{dt:4.1f}s] {'OK ' if _norm(text) == _norm(s) else 'ABW'} {text}")
    print(f"\nMittel: {sum(times) / len(times):.1f}s pro Satz")


def _say(text: str) -> str:
    aiff = tempfile.mktemp(suffix=".aiff")
    subprocess.run(["say", "-v", "Anna", "-o", aiff, text], check=True)
    return aiff


def _norm(s: str) -> str:
    return "".join(c for c in s.lower() if c.isalnum())


def mic(seconds: int = 6):
    import sounddevice as sd

    print(f"Sprich jetzt ({seconds} s) …")
    audio = sd.rec(int(seconds * 16000), samplerate=16000, channels=1, dtype="float32")
    sd.wait()
    text, dt = transcribe(audio.flatten())
    print(f"[{dt:.1f}s] {text}")


if __name__ == "__main__":
    {"synth": synth, "mic": mic}[sys.argv[1] if len(sys.argv) > 1 else "synth"]()
