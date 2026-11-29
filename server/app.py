"""Traumserver: nimmt Äußerungen entgegen (Mikrofon oder Texteingabe), lässt sie zerlegen und generieren
und schickt jede Änderung der Welt per WebSocket an die Darstellung im Browser.

Start:  uv run uvicorn app:app --port 8000
Mit Mikrofon:  MIC=1 uv run uvicorn app:app --port 8000
"""
import asyncio
import os
import time
from contextlib import asynccontextmanager

from dotenv import load_dotenv

load_dotenv()  # Schlüssel aus server/.env

from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.staticfiles import StaticFiles

import dream_parser
import generator
import world

clients: set[WebSocket] = set()
loop: asyncio.AbstractEventLoop | None = None


async def broadcast(msg: dict) -> None:
    for ws in list(clients):
        try:
            await ws.send_json(msg)
        except Exception:
            clients.discard(ws)


def log(msg: str) -> None:
    print(f"[{time.strftime('%H:%M:%S')}] {msg}", flush=True)


async def handle_utterance(text: str) -> None:
    text = text.strip()
    if not text:
        return
    log(f"gehört: {text}")
    world.mark_dream()
    view = world.viewer_pose()  # "ich" ist dort, wo die Kamera beim Sprechen war, auch wenn sie weiterfährt
    await broadcast({"type": "heard", "text": text})

    t = time.time()
    dream = await asyncio.to_thread(dream_parser.parse_dream, text, world.names())
    log(f"zerlegt in {time.time() - t:.1f}s: {[(o['name'], o.get('placement'), o.get('relation'), o.get('anchor')) for o in dream['objects']]}, Szene {dream['scene']}")
    if dream.get("filtered"):
        log("Inhaltsfilter: Äußerung wurde umgedeutet oder gekürzt")

    sky_changed = world.apply_scene(dream["scene"], dream["mood"])
    await broadcast({"type": "scene", "scene": world.scene, "mood": world.mood})
    if sky_changed and generator.enabled():
        asyncio.create_task(make_sky(world.scene["sky_prompt"]))

    # Objekte ohne Bezug zuerst, damit "der Fisch schwimmt um das Klavier" das Klavier schon vorfindet
    placed: dict[str, dict] = {}
    for obj in sorted(dream["objects"], key=lambda o: o.get("relation") is not None):
        entry, removed = world.add_object(obj, dream["mood"], placed, view)
        for oid in removed:
            await broadcast({"type": "remove", "id": oid})
        await broadcast({"type": "object", "object": entry})
        if generator.enabled():
            asyncio.create_task(materialize(entry["id"], entry["prompt"]))
            if entry.get("sound") and generator.SOUND:
                asyncio.create_task(make_sound(entry["id"], entry["sound"]))


async def materialize(oid: str, prompt: str) -> None:
    """Stufe 2 (Bild) und Stufe 3 (3D-Modell) für ein Objekt."""
    try:
        t = time.time()
        image = await generator.object_image(prompt)
        log(f"Bild für '{prompt}' nach {time.time() - t:.1f}s")
        if world.update_object(oid, stage="image", image_url=image):
            await broadcast({"type": "update", "id": oid, "stage": "image", "image_url": image})

        mesh = await generator.object_mesh(prompt, image)
        log(f"3D für '{prompt}' nach {time.time() - t:.1f}s")
        if world.update_object(oid, stage="mesh", mesh_url=mesh):
            await broadcast({"type": "update", "id": oid, "stage": "mesh", "mesh_url": mesh})
    except Exception as e:  # ein gescheitertes Objekt bleibt einfach auf der letzten Stufe stehen
        log(f"Generierung für '{prompt}' fehlgeschlagen: {e}")


async def make_sound(oid: str, description: str) -> None:
    """Optional: ein kurzes KI-Geräusch für das Objekt (Walgesang, Schnauben); läuft parallel zu Bild und Modell."""
    try:
        url = await generator.object_sound(description)
        if world.update_object(oid, sound_url=url):
            await broadcast({"type": "update", "id": oid, "sound_url": url})
    except Exception as e:
        log(f"Geräusch für '{description}' fehlgeschlagen: {e}")


async def caretaker() -> None:
    """Vergessen und Heimkehr: alte Objekte zerfallen, nach längerer Stille wird die Welt wieder still und leer."""
    while True:
        await asyncio.sleep(5)
        try:
            for oid in world.forget():
                await broadcast({"type": "remove", "id": oid})
            # die Szene nur alle 10 s ein Stück zurückführen; der Browser blendet weich über
            if int(time.time()) % 10 < 5 and world.drift_home():
                await broadcast({"type": "scene", "scene": world.scene, "mood": world.mood})
        except Exception as e:
            log(f"Pflege fehlgeschlagen: {e}")


async def make_sky(prompt: str) -> None:
    try:
        url = await generator.sky_image(prompt)
        if world.scene["sky_prompt"] == prompt:  # inzwischen kein neuerer Himmel angefordert
            world.scene["sky_url"] = url
            await broadcast({"type": "scene", "scene": world.scene, "mood": world.mood})
    except Exception as e:
        log(f"Himmel fehlgeschlagen: {e}")


def on_listening(active: bool) -> None:
    if loop:
        asyncio.run_coroutine_threadsafe(broadcast({"type": "listening", "active": active}), loop)


def on_transcript(text: str) -> None:
    if loop:
        asyncio.run_coroutine_threadsafe(handle_utterance(text), loop)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    global loop
    loop = asyncio.get_running_loop()
    asyncio.create_task(caretaker())
    log(f"Parser: {'Claude ' + dream_parser.MODEL if os.environ.get('ANTHROPIC_API_KEY') else 'Ersatz-Parser (kein ANTHROPIC_API_KEY)'}")
    log(f"Generierung: {'fal.ai' if generator.enabled() else 'aus (kein FAL_KEY), Objekte bleiben Platzhalter'}")
    if os.environ.get("MIC") == "1":
        import audio

        audio.start(on_listening, on_transcript)
        log("Mikrofon aktiv")
    yield


app = FastAPI(lifespan=lifespan)
app.mount("/cache", StaticFiles(directory=generator.CACHE), name="cache")


@app.websocket("/ws")
async def ws_endpoint(ws: WebSocket):
    await ws.accept()
    clients.add(ws)
    await ws.send_json(world.snapshot())
    try:
        while True:
            msg = await ws.receive_json()
            if msg.get("type") == "dream":  # Texteingabe zum Testen ohne Mikrofon
                asyncio.create_task(handle_utterance(msg.get("text", "")))
            elif msg.get("type") == "camera":
                world.set_viewer(msg.get("x"), msg.get("z"))
    except WebSocketDisconnect:
        clients.discard(ws)
