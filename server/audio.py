"""Hört dauerhaft am Mikrofon mit, schneidet einzelne Äußerungen an Sprechpausen heraus und transkribiert sie lokal.

Die Pausenerkennung arbeitet mit der Lautstärke: In der ersten Sekunde misst sie das Grundrauschen des Raums,
danach gilt alles deutlich darüber als Sprache. Reicht das im Ausstellungsraum nicht, wird sie durch Silero VAD ersetzt.
"""
import os
import queue
import threading
import time

import numpy as np
import sounddevice as sd

RATE = 16000
BLOCK = 480  # 30 ms
START_FACTOR = float(os.environ.get("MIC_START_FACTOR", "3.0"))  # Sprache = so viel lauter als das Grundrauschen
SILENCE_END = float(os.environ.get("MIC_SILENCE", "1.5"))  # so lange Stille beendet eine Äußerung
MIN_SPEECH = 0.6  # kürzeres gilt als Geräusch
MAX_SPEECH = 30.0
PRE_ROLL = 0.3  # so viel Audio vor dem Einsatz mitnehmen, damit der erste Laut nicht fehlt
WHISPER_MODEL = os.environ.get("WHISPER_MODEL", "mlx-community/whisper-large-v3-turbo")

# Typische Whisper-Halluzinationen bei Stille oder Rauschen
_HALLUCINATIONS = ("untertitel", "vielen dank fürs zuschauen", "copyright", "amara.org", "swr", "zdf")


def _transcribe(audio: np.ndarray) -> str:
    import mlx_whisper

    result = mlx_whisper.transcribe(
        audio,
        path_or_hf_repo=WHISPER_MODEL,
        language="de",
        condition_on_previous_text=False,
        no_speech_threshold=0.6,
    )
    text = result["text"].strip()
    if not text or any(h in text.lower() for h in _HALLUCINATIONS):
        return ""
    return text


def _listen(on_listening, on_transcript) -> None:
    blocks: queue.Queue[np.ndarray] = queue.Queue()
    stream = sd.InputStream(
        samplerate=RATE, channels=1, dtype="float32", blocksize=BLOCK,
        device=os.environ.get("MIC_DEVICE") or None,
        callback=lambda data, *_: blocks.put(data[:, 0].copy()),
    )
    stream.start()

    # Grundrauschen messen
    noise = [np.sqrt(np.mean(blocks.get() ** 2)) for _ in range(int(1.0 * RATE / BLOCK))]
    floor = max(float(np.median(noise)), 1e-4)
    threshold = floor * START_FACTOR
    print(f"[audio] Grundrauschen {floor:.5f}, Schwelle {threshold:.5f}", flush=True)

    pre = []
    speech: list[np.ndarray] = []
    silent_for = 0.0
    while True:
        block = blocks.get()
        level = float(np.sqrt(np.mean(block**2)))
        dt = BLOCK / RATE

        if not speech:
            pre = (pre + [block])[-int(PRE_ROLL / dt) :]
            if level > threshold:
                speech = pre + [block]
                silent_for = 0.0
                on_listening(True)
            continue

        speech.append(block)
        silent_for = silent_for + dt if level < threshold * 0.7 else 0.0
        duration = len(speech) * dt
        if silent_for >= SILENCE_END or duration >= MAX_SPEECH:
            on_listening(False)
            audio = np.concatenate(speech)
            speech, pre = [], []
            if duration - silent_for < MIN_SPEECH:
                continue
            t = time.time()
            text = _transcribe(audio)
            print(f"[audio] {duration:.1f}s Audio → {time.time() - t:.1f}s Whisper: {text!r}", flush=True)
            # Während Whisper lief, aufgelaufenes Audio verwerfen, sonst hört das System sich selbst hinterher
            while not blocks.empty():
                blocks.get_nowait()
            if text:
                on_transcript(text)


def start(on_listening, on_transcript) -> None:
    """Startet das Mithören in einem eigenen Thread. on_listening(bool) meldet „hört zu", on_transcript(str) den erkannten Text."""
    threading.Thread(target=_listen, args=(on_listening, on_transcript), daemon=True, name="audio").start()
