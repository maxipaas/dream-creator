"""Erzeugt zu einem Objekt erst ein Bild, dann ein 3D-Modell (fal.ai). Ergebnisse landen im Cache und werden wiederverwendet."""
import asyncio
import hashlib
import os
from pathlib import Path

import httpx

CACHE = Path(__file__).parent / "cache"
CACHE.mkdir(exist_ok=True)

IMAGE_MODEL = os.environ.get("IMAGE_MODEL", "fal-ai/flux/schnell")
MESH_MODEL = os.environ.get("MESH_MODEL", "fal-ai/trellis-2")
# TRELLIS.2 liefert sonst ca. 470.000 Dreiecke und 17 MB pro Objekt – viel zu schwer für 30 Objekte im Browser.
# Für die Partikeldarstellung reichen ca. 40.000 Punkte und eine 1024er-Textur.
MESH_ARGS = {
    "fal-ai/trellis-2": {
        "resolution": int(os.environ.get("MESH_RESOLUTION", "512")),
        "decimation_target": int(os.environ.get("MESH_VERTICES", "40000")),
        "texture_size": 1024,
    },
}.get(MESH_MODEL, {})
OBJECT_SUFFIX = ", single object, centered, full view, plain white background, studio lighting, photorealistic"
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


async def object_mesh(prompt: str, image_path: str) -> str:
    """Gibt den lokalen Pfad (/cache/...) des 3D-Modells zurück."""
    name = f"{_key(MESH_MODEL, prompt)}.glb"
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
