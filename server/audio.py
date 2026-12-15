"""Hört dauerhaft am Mikrofon mit, schneidet einzelne Äußerungen an Sprechpausen heraus und transkribiert sie lokal.

Die Pausenerkennung arbeitet mit der Lautstärke: Sie misst laufend das Grundrauschen des Raums (in den Pausen
zwischen den Äußerungen), alles deutlich darüber gilt als Sprache. Wird es im Raum lauter, etwa weil mehr Leute
da sind, zieht die Schwelle mit. Reicht das im Ausstellungsraum nicht, wird sie durch Silero VAD ersetzt.
"""
import os
import queue
import re
import threading
import time
from collections import deque

import numpy as np
import sounddevice as sd

import voice

RATE = 16000
BLOCK = 480  # 30 ms
START_FACTOR = float(os.environ.get("MIC_START_FACTOR", "3.0"))  # Sprache = so viel lauter als das Grundrauschen
SILENCE_END = float(os.environ.get("MIC_SILENCE", "1.5"))  # so lange Stille beendet eine Äußerung
MIN_SPEECH = 0.6  # kürzeres gilt als Geräusch
MAX_SPEECH = 30.0
PRE_ROLL = 0.3  # so viel Audio vor dem Einsatz mitnehmen, damit der erste Laut nicht fehlt
WHISPER_MODEL = os.environ.get("WHISPER_MODEL", "mlx-community/whisper-large-v3-turbo")

# Typische Whisper-Halluzinationen bei Stille, Rauschen oder Musik. Whisper wurde viel mit untertitelten Videos
# trainiert und „hört“ deren Abspann, wo nichts gesagt wurde.
_HALLUCINATIONS = (
    "untertitel", "vielen dank fürs zuschauen", "danke fürs zuschauen", "danke fürs zuhören",
    "vielen dank für ihre aufmerksamkeit", "bis zum nächsten mal", "bis zum nächsten video", "abonniert",
    "abonnieren", "copyright", "amara.org", "swr", "zdf", "ard", "wdr", "www",
)
# als ganze Wörter suchen, sonst fiele „Leopard“ wegen „ard“ heraus
_HALLU_RE = re.compile(r"\b(" + "|".join(re.escape(h) for h in _HALLUCINATIONS) + r")\b")
# Ganze Äußerungen, die allein nie ein Traum sind
_ONLY_NOISE = {"", "musik", "applaus", "lachen", "gelächter", "stille", "tschüss", "danke", "vielen dank", "okay", "ok",
               "hm", "hmm", "äh", "ähm", "ja", "nein", "so", "und"}


def _clean(text: str) -> str:
    return " ".join(re.sub(r"[^\wäöüß ]", " ", text.lower()).split())


def _transcribe(audio: np.ndarray) -> str:
    """Text der Äußerung ohne erfundene Stücke: Whisper bewertet jedes Segment selbst, unsichere fliegen raus."""
    import mlx_whisper

    result = mlx_whisper.transcribe(
        audio,
        path_or_hf_repo=WHISPER_MODEL,
        language="de",
        condition_on_previous_text=False,
        no_speech_threshold=0.6,
        compression_ratio_threshold=2.4,
    )
    kept = []
    for seg in result.get("segments", []):
        t = seg["text"].strip()
        low = t.lower()
        why = None
        if seg.get("no_speech_prob", 0) > 0.6 and seg.get("avg_logprob", 0) < -0.6:
            why = "keine Sprache"
        elif seg.get("avg_logprob", 0) < -1.1:
            why = "unsicher"
        elif seg.get("compression_ratio", 0) > 2.4:
            why = "Wiederholung"
        elif re.fullmatch(r"[\[\(\*♪].*[\]\)\*♪]", t):
            why = "Geräusch in Klammern"
        elif _HALLU_RE.search(_clean(low).replace("amara org", "amara.org")) or re.search(r"\w\.(de|com|org)\b", low):
            why = "typische Halluzination"
        if why:
            print(f"[audio] verworfen ({why}): {t!r}", flush=True)
        else:
            kept.append(t)
    text = " ".join(kept).strip()
    if _clean(text) in _ONLY_NOISE:
        if text:
            print(f"[audio] verworfen (kein Traum): {text!r}", flush=True)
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

    # Grundrauschen messen. Die erste halbe Sekunde verwerfen: manche Mikrofone (Bluetooth) liefern
    # beim Umschalten erst Stille, dann wäre die Schwelle viel zu niedrig.
    for _ in range(int(0.5 * RATE / BLOCK)):
        blocks.get()
    noise = [float(np.sqrt(np.mean(blocks.get() ** 2))) for _ in range(int(1.0 * RATE / BLOCK))]
    floor = max(float(np.median(noise)), 1e-4)
    threshold = floor * START_FACTOR
    print(f"[audio] Grundrauschen {floor:.5f}, Schwelle {threshold:.5f}", flush=True)
    # Danach laufend nachführen: der leiseste Teil der letzten 10 Sekunden ist Raumrauschen, auch während
    # gesprochen wird (zwischen Wörtern gibt es immer kurze Pausen). So zieht die Schwelle mit, wenn es im
    # Raum lauter oder leiser wird, und erholt sich von einem schlechten Start.
    levels: deque[float] = deque(noise, maxlen=int(10.0 * RATE / BLOCK))
    since_update = 0

    pre = []
    speech: list[np.ndarray] = []
    silent_for = 0.0
    while True:
        block = blocks.get()
        level = float(np.sqrt(np.mean(block**2)))
        dt = BLOCK / RATE
        levels.append(level)
        since_update += 1
        if since_update * dt >= 1.0:
            since_update = 0
            new = max(float(np.percentile(levels, 10)), 1e-4)
            if abs(new / floor - 1) > 0.25:
                print(f"[audio] Grundrauschen {floor:.5f} → {new:.5f}", flush=True)
            floor = new
            threshold = floor * START_FACTOR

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
            how = voice.analyze(audio, threshold, text) if text else None
            if how:
                print(f"[audio] Stimme: laut {how['loud']:+.2f}, flüstern {how['whisper']:.2f}, "
                      f"Tempo {how['tempo']:+.2f}, lebhaft {how['lively']:+.2f}  {how['raw']}", flush=True)
            # Während Whisper lief, aufgelaufenes Audio verwerfen, sonst hört das System sich selbst hinterher
            while not blocks.empty():
                blocks.get_nowait()
            if text:
                on_transcript(text, how)


def start(on_listening, on_transcript) -> None:
    """Startet das Mithören in einem eigenen Thread. on_listening(bool) meldet „hört zu",
    on_transcript(text, stimme) den erkannten Text und wie er gesagt wurde (siehe voice.py)."""
    threading.Thread(target=_listen, args=(on_listening, on_transcript), daemon=True, name="audio").start()
