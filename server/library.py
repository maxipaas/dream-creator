"""Bibliothek der schon erzeugten Traumobjekte: gleiches Aussehen ("look", z. B. "owl", "glass whale")
-> fertiges Bild, 3D-Modell und Geräusch. Bekannte Dinge erscheinen so nach Sekunden statt nach einer Minute
und kosten nichts; neu erzeugt wird nur, was es noch nie gab (oder nur in schlechterer Qualität).

Die Liste liegt in cache/library.json und wächst mit jeder Vorführung."""
import json
import threading
import time

import generator

PATH = generator.CACHE / "library.json"
_lock = threading.Lock()


def norm(look: str | None) -> str:
    return " ".join((look or "").lower().replace("-", " ").replace("_", " ").split())


def _load() -> dict:
    try:
        return json.loads(PATH.read_text())
    except (FileNotFoundError, json.JSONDecodeError):
        return {}


def _save(data: dict) -> None:
    tmp = PATH.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, indent=1, ensure_ascii=False))
    tmp.replace(PATH)


def _exists(name: str | None) -> bool:
    return bool(name) and (generator.CACHE / name).exists()


def _good_enough(entry: dict) -> bool:
    """Gleiches 3D-Modell und mindestens die heutigen Einstellungen (Auflösung, Textur, Dreiecke: mehr ist besser).
    Wird die Qualität später erhöht, werden ältere Modelle beim nächsten Mal neu erzeugt."""
    q = entry.get("quality") or {}
    return entry.get("model") == generator.MESH_MODEL and all(
        q.get(k, 0) >= v for k, v in generator.MESH_ARGS.items() if isinstance(v, (int, float))
    )


def looks() -> list[str]:
    """Alle Aussehen mit fertigem Modell, für den Parser ("Schon erzeugt: ...")."""
    return sorted(k for k, e in _load().items() if _exists(e.get("mesh")))


def find_model(look: str | None, any_quality: bool = False) -> tuple[str, str] | None:
    """(/cache/bild, /cache/modell) für dieses Aussehen, oder None. any_quality: auch ältere Modelle (Demo-Modus)."""
    e = _load().get(norm(look))
    if not e or not _exists(e.get("mesh")) or not _exists(e.get("image")):
        return None
    if not any_quality and not _good_enough(e):
        return None
    return f"/cache/{e['image']}", f"/cache/{e['mesh']}"


def find_sound(look: str | None) -> str | None:
    e = _load().get(norm(look))
    return f"/cache/{e['sound']}" if e and _exists(e.get("sound")) else None


def add(look: str | None, **fields) -> None:
    """Trägt Dateien (nur der Name im Cache) zu einem Aussehen ein, z. B. image=..., mesh=..., sound=..."""
    key = norm(look)
    if not key:
        return
    with _lock:
        data = _load()
        entry = data.setdefault(key, {"created": time.strftime("%Y-%m-%d %H:%M")})
        entry.update({k: v for k, v in fields.items() if v is not None})
        _save(data)


def add_model(look: str | None, prompt: str, image_path: str, mesh_path: str) -> None:
    add(look, prompt=prompt, image=image_path.rsplit("/", 1)[-1], mesh=mesh_path.rsplit("/", 1)[-1],
        model=generator.MESH_MODEL, quality=dict(generator.MESH_ARGS))
