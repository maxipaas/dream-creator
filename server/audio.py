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
EARLY = 0.6  # schon nach so viel Stille auf Verdacht transkribieren; wird weitergesprochen, verfällt das Ergebnis
MIN_SPEECH = 0.6  # kürzeres gilt als Geräusch
MAX_WAITING = 3  # so viele fertige Äußerungen dürfen auf Whisper warten, dann fällt die älteste weg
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


def _whisper(audio: np.ndarray) -> dict:
    import mlx_whisper

    return mlx_whisper.transcribe(
        audio,
        path_or_hf_repo=WHISPER_MODEL,
        language="de",
        condition_on_previous_text=False,
        no_speech_threshold=0.6,
        compression_ratio_threshold=2.4,
    )


def _transcribe(audio: np.ndarray) -> str:
    """Text der Äußerung ohne erfundene Stücke: Whisper bewertet jedes Segment selbst, unsichere fliegen raus."""
    result = _whisper(audio)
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


class _Job:
    """Eine Äußerung für Whisper. Beginnt auf Verdacht; ob sie gilt, entscheidet sich erst am Ende der Pause."""

    def __init__(self, audio: np.ndarray, threshold: float):
        self.audio, self.threshold = audio, threshold
        self.valid = False
        self.decided = threading.Event()

    def decide(self, valid: bool) -> None:
        self.valid = valid
        self.decided.set()


class _Scribe:
    """Transkribiert in einem eigenen Thread, damit das Mikrofon währenddessen weiter zuhört."""

    def __init__(self, on_transcript):
        self.on_transcript = on_transcript
        self.jobs: deque[_Job] = deque()
        self.wake = threading.Condition()
        threading.Thread(target=self._run, daemon=True, name="whisper").start()

    def add(self, job: _Job) -> None:
        with self.wake:
            self.jobs.append(job)
            waiting = [j for j in self.jobs if j.valid]
            if len(waiting) > MAX_WAITING:
                self.jobs.remove(waiting[0])
                print("[audio] Whisper kommt nicht nach, älteste Äußerung verworfen", flush=True)
            self.wake.notify()

    def _run(self) -> None:
        try:  # Modell gleich laden, sonst wartet der erste Besucher darauf
            t = time.time()
            _whisper(np.zeros(RATE, dtype=np.float32))
            print(f"[audio] Whisper bereit ({time.time() - t:.1f}s)", flush=True)
        except Exception as e:
            print(f"[audio] Whisper nicht vorgeladen: {e}", flush=True)
        while True:
            with self.wake:
                while not self.jobs:
                    self.wake.wait()
                job = self.jobs.popleft()
            if job.decided.is_set() and not job.valid:
                continue
            try:
                self._work(job)
            except Exception as e:
                print(f"[audio] Transkription fehlgeschlagen: {e}", flush=True)

    def _work(self, job: _Job) -> None:
        t = time.time()
        text = _transcribe(job.audio)
        took = time.time() - t
        job.decided.wait()
        if not job.valid:
            return  # es wurde weitergesprochen, die ganze Äußerung kommt noch
        print(f"[audio] {len(job.audio) / RATE:.1f}s Audio → {took:.1f}s Whisper: {text!r}", flush=True)
        if not text:
            return
        how = voice.analyze(job.audio, job.threshold, text)
        if how:
            print(f"[audio] Stimme: laut {how['loud']:+.2f}, flüstern {how['whisper']:.2f}, "
                  f"Tempo {how['tempo']:+.2f}, lebhaft {how['lively']:+.2f}  {how['raw']}", flush=True)
        self.on_transcript(text, how)


def _listen(on_listening, on_transcript, on_level=None) -> None:
    scribe = _Scribe(on_transcript)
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
    job: _Job | None = None  # läuft auf Verdacht, solange die Pause anhält
    peak = 0.0  # lauteste Silben der letzten Zeit, in dB über dem Raumrauschen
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
        # Ausschlag fürs Zuhör-Zeichen im Browser, etwa 15-mal pro Sekunde. Gemessen an der Stimme selbst, nicht am
        # Raumrauschen: peak folgt den lautesten Silben und sinkt langsam, 20 dB darunter ist 0. So schlägt der Ring
        # in leisen und lauten Räumen gleich aus. Was im Rauschen liegt, zählt nicht.
        db = 20 * float(np.log10(max(level, 1e-6) / floor))
        peak = max(db, peak - 1.5 * dt)
        if on_level and len(speech) % max(1, round(1 / (15 * dt))) == 0:
            top = max(peak, 14.0)
            low = max(top - 20.0, 6.0)
            on_level(round(float(np.clip((db - low) / (top - low), 0.0, 1.0)), 2))
        duration = len(speech) * dt
        spoken = duration - silent_for >= MIN_SPEECH
        if job and silent_for == 0.0:  # doch noch nicht fertig
            job.decide(False)
            job = None
        if job is None and spoken and silent_for >= EARLY:
            job = _Job(np.concatenate(speech), threshold)
            scribe.add(job)
        if silent_for >= SILENCE_END or duration >= MAX_SPEECH:
            on_listening(False)
            if spoken:
                if job is None:
                    job = _Job(np.concatenate(speech), threshold)
                    job.decide(True)
                    scribe.add(job)
                else:
                    job.decide(True)
            speech, pre, job = [], [], None


def start(on_listening, on_transcript, on_level=None) -> None:
    """Startet das Mithören in einem eigenen Thread. on_listening(bool) meldet „hört zu",
    on_transcript(text, stimme) den erkannten Text und wie er gesagt wurde (siehe voice.py),
    on_level(0..1) die Lautstärke, solange jemand spricht."""
    threading.Thread(target=_listen, args=(on_listening, on_transcript, on_level), daemon=True, name="audio").start()
