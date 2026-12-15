"""Erzeugt zu einem Objekt erst ein Bild, dann ein 3D-Modell (fal.ai). Ergebnisse landen im Cache und werden wiederverwendet."""
import asyncio
import hashlib
import os
import re
import subprocess
from pathlib import Path

import httpx

CACHE = Path(__file__).parent / "cache"
CACHE.mkdir(exist_ok=True)
TOOLS = Path(__file__).parent / "tools"
# Motiv freistellen: lokal mit Apple Vision, kostenlos und ohne Netz (CUTOUT=0 schaltet es ab)
CUTOUT = os.environ.get("CUTOUT", "1") != "0"

IMAGE_MODEL = os.environ.get("IMAGE_MODEL", "fal-ai/flux/schnell")
MESH_MODEL = os.environ.get("MESH_MODEL", "fal-ai/trellis-2")
# TRELLIS.2 liefert sonst ca. 470.000 Dreiecke und 17 MB pro Objekt – viel zu schwer für 30 Objekte im Browser.
# Gemessen (Dez. 2026, freigestelltes Bild): Auflösung 1024 macht die Form sauber (Gesicht, Augen) und kostet kaum Zeit,
# ca. 20 s für 0,30 $. Textur 2048 kostet ca. +10 s, 100.000 Dreiecke noch einmal deutlich mehr (zusammen 45–70 s).
MESH_ARGS = {
    "fal-ai/trellis-2": {
        "resolution": int(os.environ.get("MESH_RESOLUTION", "1024")),
        "decimation_target": int(os.environ.get("MESH_VERTICES", "40000")),
        "texture_size": int(os.environ.get("MESH_TEXTURE", "1024")),
    },
}.get(MESH_MODEL, {})
# Ganz sichtbar, mit Rand, leicht schräg (mehr Form für das 3D-Modell), gleichmäßiges Licht ohne Schlagschatten.
# Positiv formuliert, weil Bildmodelle Verneinungen oft gerade als Anregung lesen.
OBJECT_SUFFIX = (
    ", a single complete object shown whole, centered with empty margin around it, seen from a slight three-quarter angle,"
    " soft even shadowless studio lighting, isolated on a plain pure white background, photorealistic, highly detailed"
)
# Der Himmel ist reine Stimmung: Lebewesen sollen nur aus dem Gesprochenen entstehen, nicht im Hintergrund auftauchen.
# Positiv formuliert ("leer, unbewohnt"), weil Bildmodelle Verneinungen wie "no fish" oft gerade als Anregung lesen.
SKY_SUFFIX = (
    ", 360 degree equirectangular panorama, vast empty uninhabited environment, only atmosphere, light and space,"
    " completely deserted and still, dreamlike, soft cinematic lighting"
)

# Optionales KI-Geräusch pro Objekt; ca. 0,002 $ pro Sekunde, also etwa 1 Cent pro Objekt
SOUND_MODEL = os.environ.get("SOUND_MODEL", "fal-ai/elevenlabs/sound-effects/v2")
SOUND = os.environ.get("OBJECT_SOUND", "1") == "1"

# Höchstens so viele 3D-Aufträge gleichzeitig, damit eine Gruppe nicht das Guthaben leerfegt
_mesh_slots = asyncio.Semaphore(int(os.environ.get("MESH_PARALLEL", "3")))


# Demo-Modus: nur Modelle, Himmel und Geräusche verwenden, die schon im Cache liegen; nie etwas neu erzeugen.
# Claude zerlegt die Sätze weiter wie immer, aber fal.ai wird nicht aufgerufen. Gefunden wird über Wörter im englischen Prompt.
DEMO = os.environ.get("DEMO_LIBRARY") == "1"
LIBRARY = [  # (Muster, Bild, 3D-Modell)
    (r"jelly ?fish", "29b3e132b13b74c0.jpg", "7d98b19f2a666793.glb"),
    (r"\bwhales?\b", "d0b9c63a25f9b124.jpg", "5670b13e5daf5193.glb"),
    (r"fish", "0a813c82968c1500.jpg", "447c3de6906cbfce.glb"),
    (r"\b(horse|pony|stallion|mare)s?\b", "86667080766de671.jpg", "c76256e7d687bc8a.glb"),
    (r"\bpiano", "c0de0cd7edb42a44.jpg", "lib_klavier.glb"),  # neu erzeugt (1024, freigestellt)
    (r"\bowls?\b", "1a707c649786a6f3.jpg", "lib_eule.glb"),  # neu erzeugt (1024, freigestellt)
    (r"cherry|blossom|\btrees?\b", "df9d44dc4cab6b65.jpg", "d80ad2d337e543ed.glb"),
]
SKY_LIBRARY = [
    (r"desert|dune|sand", "sky_c6524adc5176cae7.jpg"),
    (r"sea|ocean|beach|coast|shore|water|storm|rain|thunder|night", "sky_1aed4c7fd73299fb.jpg"),
]
SOUND_LIBRARY = [(r"whale", "snd_b28fe3ac1137ad7d.mp3")]


def from_library(text: str, library: list) -> list[str] | None:
    """Pfade (/cache/...) des Eintrags, dessen Muster am frühesten im Text steht; None, wenn keiner passt."""
    best = None
    for pattern, *files in library:
        m = re.search(pattern, text.lower())
        if m and (best is None or m.start() < best[0]):
            best = (m.start(), [f"/cache/{f}" for f in files])
    return best[1] if best else None


def enabled() -> bool:
    return bool(os.environ.get("FAL_KEY"))


def _key(*parts: str) -> str:
    return hashlib.sha1("|".join(parts).encode()).hexdigest()[:16]


async def _download(url: str, path: Path) -> None:
    async with httpx.AsyncClient(timeout=120) as http:
        r = await http.get(url)
        r.raise_for_status()
        path.write_bytes(r.content)


async def _run(endpoint: str, arguments: dict) -> dict:
    import fal_client

    # fal_client.subscribe blockiert bis zum Ergebnis; im Thread läuft der Server weiter
    return await asyncio.to_thread(fal_client.subscribe, endpoint, arguments=arguments)


def _find_url(result, ext: str) -> str | None:
    """Sucht in der Antwort die erste URL mit der gewünschten Endung (Feldnamen unterscheiden sich je Modell)."""
    if isinstance(result, dict):
        url = result.get("url")
        if isinstance(url, str) and ext in url:
            return url
        for v in result.values():
            if found := _find_url(v, ext):
                return found
    elif isinstance(result, list):
        for v in result:
            if found := _find_url(v, ext):
                return found
    return None


async def object_image(prompt: str) -> str:
    """Gibt den lokalen Pfad (/cache/...) des Objektbilds zurück."""
    name = f"{_key(IMAGE_MODEL, prompt)}.jpg"
    path = CACHE / name
    if not path.exists():
        res = await _run(IMAGE_MODEL, {"prompt": prompt + OBJECT_SUFFIX, "image_size": "square_hd", "num_images": 1})
        await _download(res["images"][0]["url"], path)
    return f"/cache/{name}"


_cutout_lock = asyncio.Lock()


def _cutout_tool() -> Path | None:
    """Das kleine Swift-Programm tools/cutout; wird beim ersten Gebrauch (und nach Änderungen) übersetzt."""
    src, exe = TOOLS / "cutout.swift", TOOLS / "cutout"
    if not exe.exists() or exe.stat().st_mtime < src.stat().st_mtime:
        r = subprocess.run(["swiftc", "-O", str(src), "-o", str(exe)], capture_output=True, text=True)
        if r.returncode != 0:
            raise RuntimeError(f"cutout nicht übersetzbar: {r.stderr.strip()[-300:]}")
    return exe


async def cutout(image_path: str) -> str:
    """Stellt das Motiv frei und gibt den Pfad (/cache/...) eines PNG mit Transparenz zurück.
    Die Partikel-Silhouette nimmt dann die echte Form statt "alles, was nicht weiß ist"."""
    if not CUTOUT:
        return image_path
    src = CACHE / Path(image_path).name
    dst = src.with_suffix(".png")
    if not dst.exists():
        async with _cutout_lock:
            exe = await asyncio.to_thread(_cutout_tool)
        proc = await asyncio.create_subprocess_exec(str(exe), str(src), str(dst), stderr=asyncio.subprocess.PIPE)
        _, err = await proc.communicate()
        if proc.returncode != 0 or not dst.exists():
            raise RuntimeError(f"Freistellen fehlgeschlagen: {err.decode().strip()}")
    return f"/cache/{dst.name}"


async def object_mesh(prompt: str, image_path: str) -> str:
    """Gibt den lokalen Pfad (/cache/...) des 3D-Modells zurück."""
    # Die Einstellungen gehören zum Schlüssel: nach einer Änderung wird nicht das alte Modell wiederverwendet
    name = f"{_key(MESH_MODEL, prompt, repr(sorted(MESH_ARGS.items())))}.glb"
    path = CACHE / name
    if not path.exists():
        import fal_client

        async with _mesh_slots:
            image_url = await asyncio.to_thread(fal_client.upload_file, str(CACHE / Path(image_path).name))
            res = await _run(MESH_MODEL, {"image_url": image_url, **MESH_ARGS})
            glb = _find_url(res, ".glb")
            if not glb:
                raise RuntimeError(f"kein GLB in der Antwort von {MESH_MODEL}")
            await _download(glb, path)
    return f"/cache/{name}"


async def sky_image(prompt: str) -> str:
    # Die Beschreibung gehört zum Schlüssel: ändert sie sich, werden alte Himmel (z. B. noch mit Fischen) nicht mehr verwendet
    name = f"sky_{_key(IMAGE_MODEL, prompt, SKY_SUFFIX)}.jpg"
    path = CACHE / name
    if not path.exists():
        res = await _run(IMAGE_MODEL, {"prompt": prompt + SKY_SUFFIX, "image_size": {"width": 2048, "height": 1024}, "num_images": 1})
        await _download(res["images"][0]["url"], path)
    return f"/cache/{name}"


async def object_sound(description: str) -> str:
    """Gibt den lokalen Pfad (/cache/...) eines kurzen Geräuschs zurück."""
    name = f"snd_{_key(SOUND_MODEL, description)}.mp3"
    path = CACHE / name
    if not path.exists():
        res = await _run(SOUND_MODEL, {"text": description, "duration_seconds": 5, "prompt_influence": 0.5})
        url = _find_url(res, ".mp3") or res["audio"]["url"]
        await _download(url, path)
    return f"/cache/{name}"
