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
import library
import world

SEEN = 12  # so viele Sekunden ist etwas fertig zu sehen, bevor es sich im selben Traumsatz verwandelt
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


async def handle_utterance(text: str, voice: dict | None = None) -> None:
    """voice: wie es gesagt wurde (laut, geflüstert, schnell, lebhaft), nur bei Mikrofon-Eingabe; siehe voice.py."""
    text = text.strip()
    if not text:
        return
    log(f"gehört: {text}")
    world.mark_dream()
    epoch = world.epoch
    view = world.viewer_pose()  # "ich" ist dort, wo die Kamera beim Sprechen war, auch wenn sie weiterfährt
    await broadcast({"type": "heard", "text": text})

    t = time.time()
    dream = await asyncio.to_thread(dream_parser.parse_dream, text, world.names(), library.looks())
    log(f"zerlegt in {time.time() - t:.1f}s: {[(o['name'], o.get('look'), o.get('placement'), o.get('relation'), o.get('anchor')) for o in dream['objects']]}, Szene {dream['scene']}")
    if world.epoch != epoch:
        log("verworfen: die Welt wurde inzwischen zurückgesetzt")
        return
    if dream.get("filtered"):
        log("Inhaltsfilter: Äußerung wurde umgedeutet oder gekürzt")

    sky_changed = world.apply_scene(dream["scene"], dream["mood"])
    await broadcast({"type": "scene", "scene": world.scene, "mood": world.mood})
    if sky_changed and generator.enabled():
        asyncio.create_task(make_sky(world.scene["sky_prompt"]))
    if world.set_rule(dream.get("rule")):
        await tell_rule()
    if dream.get("rule") == "normal":
        await tell_floating(world.landed(everything=True))

    if voice:
        for obj in dream["objects"]:
            obj["voice"] = {k: voice[k] for k in ("loud", "whisper", "tempo", "lively")}
    placed: dict[str, dict] = {}
    behaviors = dream.get("behaviors") or []

    # Verwandlungen: was schon in der Welt ist, verwandelt sich sofort. Nennt der Satz auch die Quelle neu
    # ("ein Wal verwandelte sich in einen Vogel"), muss man sie erst einmal gesehen haben.
    now, later, fresh = split_transforms(dream)
    for source, target in now:
        await transform(source, target, dream, placed, view)

    # Bezugsobjekte zuerst, damit "die Eule saß im Baum" den Baum schon vorfindet
    for obj in world.placement_order(fresh):
        entry, removed = world.add_object(obj, dream["mood"], placed, view)
        for oid in removed:
            await broadcast({"type": "remove", "id": oid, "forgotten": True})
        await broadcast({"type": "object", "object": entry})
        generate(entry, dream)

    await behave(behaviors, placed)
    await tell_floating([o for f in dream.get("lifts") or [] if (o := world.lift(f["name"], f["up"], placed))])
    world.mention(text, {o["name"].strip().lower() for o in dream["objects"]})
    await tell_fading()  # was gerade verblasste und wieder erwähnt wurde, kommt sofort zurück
    if later:
        asyncio.create_task(transform_later(later, dream, placed, epoch))


def split_transforms(dream: dict) -> tuple[list, list, list]:
    """Teilt die Verwandlungen in sofortige (Quelle, Ziel) und spätere (Name der Quelle, Ziel) und gibt dazu die
    Objekte zurück, die ganz normal neu entstehen. Ziel ist None, wenn sich etwas ohne Rest auflöst."""
    fresh = list(dream["objects"])
    now, later, used = [], [], set()
    for tr in dream.get("transforms") or []:
        key = lambda n: (n or "").strip().lower()  # noqa: E731
        target = next((o for o in reversed(fresh) if key(o["name"]) == key(tr["target"])), None) if tr["target"] else None
        if tr["target"] and not target:
            continue  # Ziel fehlt (z. B. herausgefiltert): alles bleibt, wie es ist
        told = any(o is not target and key(o["name"]) == key(tr["source"]) for o in dream["objects"])
        source = None if told else world.find(tr["source"])
        if source and source["id"] in used:
            continue
        if told:
            later.append((tr["source"], target))
        elif source:
            used.add(source["id"])
            now.append((source, target))
        else:
            continue  # Quelle gibt es nicht (mehr): das Ziel entsteht einfach neu
        if target:
            fresh = [o for o in fresh if o is not target]
    return now, later, fresh


async def transform(source: dict, target: dict | None, dream: dict, placed: dict, view: dict) -> None:
    if target is None:
        world.objects.pop(source["id"], None)
        log(f"Verwandlung: {source['name']} löst sich auf")
        await broadcast({"type": "remove", "id": source["id"]})
        return
    entry, shift = world.transform(source, target, dream["mood"], view)
    placed[target["name"].strip().lower()] = entry
    log(f"Verwandlung: {source['name']} → {entry['name']} ({entry['look']})")
    await broadcast({"type": "morph", "from": source["id"], "object": entry, "shift": shift})
    generate(entry, dream)


async def transform_later(todo: list, dream: dict, placed: dict, epoch: int) -> None:
    """Die Quelle entsteht gerade erst: warten, bis ihre Gestalt fertig ist und man sie eine Weile gesehen hat."""
    for name, target in todo:
        source = placed.get(name.strip().lower())
        waited = 0
        while source and source["id"] in world.objects and source["stage"] != "mesh" and waited < 45:
            await asyncio.sleep(1)
            waited += 1
        await asyncio.sleep(SEEN)
        if world.epoch != epoch:
            return
        if not source or source["id"] not in world.objects:
            continue
        try:
            await transform(source, target, dream, placed, world.viewer_pose())
            if target:
                new = target["name"].strip().lower()
                await behave([b for b in dream.get("behaviors") or [] if new in (b["actor"].strip().lower(), b["target"].strip().lower())], placed)
        except Exception as e:
            log(f"Verwandlung fehlgeschlagen: {e}")


def generate(entry: dict, dream: dict) -> None:
    """Bild, Modell und Geräusch für ein neues Objekt anstoßen."""
    if not generator.enabled() or dream.get("unchecked"):
        return  # Ersatz-Parser ohne Inhaltsfilter: nur Schwarm, keine Bilder oder Modelle
    asyncio.create_task(materialize(entry["id"], entry["prompt"], entry.get("look")))
    if entry.get("sound") and generator.SOUND:
        asyncio.create_task(make_sound(entry["id"], entry["sound"], entry.get("look")))


async def behave(behaviors: list[dict], placed: dict) -> None:
    """Wer jagt, folgt oder flieht vor wem; auch zwischen Wesen, die schon vorher in der Welt waren."""
    for b in behaviors:
        actor = world.set_behavior(b, placed)
        if actor:
            log(f"Verhalten: {actor['name']} {b['kind']} {b['target']}")
            await broadcast({"type": "update", "id": actor["id"], "behavior": actor["behavior"]})


async def materialize(oid: str, prompt: str, look: str | None = None) -> None:
    """Stufe 2 (Bild) und Stufe 3 (3D-Modell) für ein Objekt. Schon einmal erzeugte Dinge kommen aus der Bibliothek."""
    # Im Demo-Modus zählt jedes vorhandene Modell, sonst nur eines in der heutigen Qualität
    known = library.find_model(look, any_quality=generator.DEMO)
    if known:
        await show_known(oid, *known)
        log(f"Bibliothek: '{library.norm(look)}' ohne neue Erzeugung")
        return
    if generator.DEMO:
        await materialize_demo(oid, prompt)
        return
    try:
        t = time.time()
        image = await generator.object_image(prompt)
        log(f"Bild für '{prompt}' nach {time.time() - t:.1f}s")
        shown = await show_cutout(image)
        if world.update_object(oid, stage="image", image_url=shown):
            await broadcast({"type": "update", "id": oid, "stage": "image", "image_url": shown})

        mesh = await generator.object_mesh(prompt, shown)  # freigestellt: sauberere Form
        log(f"3D für '{prompt}' nach {time.time() - t:.1f}s")
        library.add_model(look, prompt, image, mesh)  # beim nächsten Mal sofort da
        if world.update_object(oid, stage="mesh", mesh_url=mesh):
            await broadcast({"type": "update", "id": oid, "stage": "mesh", "mesh_url": mesh})
    except Exception as e:  # ein gescheitertes Objekt bleibt einfach auf der letzten Stufe stehen
        log(f"Generierung für '{prompt}' fehlgeschlagen: {e}")


async def show_cutout(image: str) -> str:
    """Freigestelltes Bild für die Partikel-Silhouette; bei Problemen das Original (dann greift im Browser der Weiß-Filter).
    Auch TRELLIS bekommt das freigestellte Bild: im Test deutlich sauberere Modelle."""
    try:
        return await generator.cutout(image)
    except Exception as e:
        log(f"Freistellen: {e}")
        return image


async def materialize_demo(oid: str, prompt: str) -> None:
    """Demo: vorhandenes Modell aus dem Cache, mit gespielten Wartezeiten, damit die Stufen sichtbar bleiben."""
    found = generator.from_library(prompt, generator.LIBRARY)
    if not found:
        log(f"Demo: kein Modell für '{prompt}' im Cache, bleibt ein Partikelschwarm")
        return
    await show_known(oid, *found)
    log(f"Demo: '{prompt}' aus dem Cache")


async def show_known(oid: str, image: str, mesh: str) -> None:
    """Vorhandenes Bild und Modell, mit kurzen gespielten Wartezeiten, damit die Stufen sichtbar bleiben."""
    await asyncio.sleep(2.5)
    image = await show_cutout(image)
    if world.update_object(oid, stage="image", image_url=image):
        await broadcast({"type": "update", "id": oid, "stage": "image", "image_url": image})
    await asyncio.sleep(6)
    if world.update_object(oid, stage="mesh", mesh_url=mesh):
        await broadcast({"type": "update", "id": oid, "stage": "mesh", "mesh_url": mesh})


async def make_sound(oid: str, description: str, look: str | None = None) -> None:
    """Optional: ein kurzes KI-Geräusch für das Objekt (Walgesang, Schnauben); läuft parallel zu Bild und Modell."""
    known = library.find_sound(look)
    if known:
        if world.update_object(oid, sound_url=known):
            await broadcast({"type": "update", "id": oid, "sound_url": known})
        return
    if generator.DEMO:
        found = generator.from_library(description, generator.SOUND_LIBRARY)
        if found and world.update_object(oid, sound_url=found[0]):
            await broadcast({"type": "update", "id": oid, "sound_url": found[0]})
        return
    try:
        url = await generator.object_sound(description)
        library.add(look, sound=url.rsplit("/", 1)[-1])
        if world.update_object(oid, sound_url=url):
            await broadcast({"type": "update", "id": oid, "sound_url": url})
    except Exception as e:
        log(f"Geräusch für '{description}' fehlgeschlagen: {e}")


async def tell_fading() -> None:
    for o in world.fade_changes():
        log(f"{o['name']} verblasst" if o["fading"] else f"{o['name']} wird wieder erinnert")
        await broadcast({"type": "update", "id": o["id"], "fading": o["fading"]})


async def tell_rule() -> None:
    log(f"Traumregel: {world.rule['kind'] or 'keine'}")
    await broadcast({"type": "rule", "kind": world.rule["kind"]})


async def tell_floating(changed: list[dict]) -> None:
    for o in changed:
        log(f"{o['name']} {'schwebt' if o['floating'] else 'sinkt wieder'}")
        await broadcast({"type": "update", "id": o["id"], "floating": o["floating"]})


async def caretaker() -> None:
    """Vergessen und Heimkehr: alte Objekte zerfallen, nach längerer Stille wird die Welt wieder still und leer."""
    while True:
        await asyncio.sleep(5)
        try:
            await tell_fading()
            if world.rule_over():
                await tell_rule()
            await tell_floating(world.landed())
            for oid in world.forget():
                await broadcast({"type": "remove", "id": oid, "forgotten": True})
            # die Szene nur alle 10 s ein Stück zurückführen; der Browser blendet weich über
            if int(time.time()) % 10 < 5 and world.drift_home():
                await broadcast({"type": "scene", "scene": world.scene, "mood": world.mood})
        except Exception as e:
            log(f"Pflege fehlgeschlagen: {e}")


async def make_sky(prompt: str) -> None:
    if generator.DEMO:
        found = generator.from_library(prompt, generator.SKY_LIBRARY)
        if found and world.scene["sky_prompt"] == prompt:  # sonst bleibt der bisherige Himmel
            world.scene["sky_url"] = found[0]
            await broadcast({"type": "scene", "scene": world.scene, "mood": world.mood})
        return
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


def on_level(v: float) -> None:
    if loop:
        asyncio.run_coroutine_threadsafe(broadcast({"type": "level", "v": v}), loop)


def on_transcript(text: str, voice: dict | None = None) -> None:
    if loop:
        asyncio.run_coroutine_threadsafe(handle_utterance(text, voice), loop)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    global loop
    loop = asyncio.get_running_loop()
    asyncio.create_task(caretaker())
    if generator.DEMO:
        log("Demo-Modus: nur Modelle aus dem Cache, keine fal-Aufrufe")
    log(f"Parser: {'Claude ' + dream_parser.MODEL if os.environ.get('ANTHROPIC_API_KEY') else 'Ersatz-Parser (kein ANTHROPIC_API_KEY)'}")
    log(f"Generierung: {'fal.ai' if generator.enabled() else 'aus (kein FAL_KEY), Objekte bleiben Platzhalter'}")
    if os.environ.get("MIC") == "1":
        import audio

        audio.start(on_listening, on_transcript, on_level)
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
            if msg.get("type") == "dream":  # Texteingabe zum Testen ohne Mikrofon (optional mit gespielter Stimme)
                asyncio.create_task(handle_utterance(msg.get("text", ""), msg.get("voice")))
            elif msg.get("type") == "reset":  # Taste R im Testmodus
                world.reset()
                log("Welt zurückgesetzt")
                await broadcast(world.snapshot())
            elif msg.get("type") == "camera":
                world.set_viewer(msg.get("x"), msg.get("z"), msg.get("fx"), msg.get("fz"))
                world.set_live(msg.get("live"))
    except WebSocketDisconnect:
        clients.discard(ws)
