"""Gemeinsamer Weltzustand: alle Objekte und die Szene, in die jede Äußerung einfließt."""
import math
import os
import random
import re
import time
import uuid

MAX_OBJECTS = 30
# Vergessen: jedes Objekt lebt 5–8 Minuten; wird es wieder erwähnt, lebt es länger
LIFE = (float(os.environ.get("OBJECT_LIFE_MIN", "300")), float(os.environ.get("OBJECT_LIFE_MAX", "480")))
# So lange vor dem Ende beginnt es zu verblassen; wird es in dieser Zeit erwähnt, kommt es zurück
FADE = float(os.environ.get("OBJECT_FADE", "60"))
# Nach so vielen Sekunden Stille beginnt die Welt, in den leeren Traumraum zurückzukehren,
# nach RESET_AFTER ist sie wieder ganz leer (Himmel, Boden, Wetter)
FADE_AFTER = float(os.environ.get("SILENCE_FADE", "120"))
RESET_AFTER = float(os.environ.get("SILENCE_RESET", "300"))

# Traumregeln für die ganze Welt ("alles schwebte", "die Zeit lief langsamer") gelten so viele Sekunden
RULE_TIME = float(os.environ.get("RULE_TIME", "90"))

# Ausgangszustand: leerer, dunkler Traumraum
DEFAULT_SCENE = {
    "sky_prompt": None,
    "sky_url": None,
    "light_color": "#6a5acd",
    "fog": 0.35,
    "ground": "void",
    "weather": "clear",
}
DEFAULT_MOOD = {"emotion": "neutral", "intensity": 0.0, "valence": 0.0, "arousal": 0.3}
scene = dict(DEFAULT_SCENE)
mood = dict(DEFAULT_MOOD)
objects: dict[str, dict] = {}
rule: dict = {"kind": None, "until": 0.0}  # höchstens eine Regel zugleich, eine neue löst die alte ab
last_dream = time.time()
epoch = 0  # zählt Resets


def _mix_hex(a: str, b: str, t: float) -> str:
    ca = [int(a[i : i + 2], 16) for i in (1, 3, 5)]
    cb = [int(b[i : i + 2], 16) for i in (1, 3, 5)]
    return "#" + "".join(f"{round(x + (y - x) * t):02x}" for x, y in zip(ca, cb))


def _valid_hex(c) -> bool:
    return isinstance(c, str) and len(c) == 7 and c.startswith("#") and all(ch in "0123456789abcdefABCDEF" for ch in c[1:])


def apply_scene(new: dict, new_mood: dict) -> bool:
    """Mischt neue Szenenangaben in die bestehende Szene, statt sie zu ersetzen. Gibt zurück, ob sich der Himmel ändern soll."""
    if _valid_hex(new.get("light_color")):
        scene["light_color"] = _mix_hex(scene["light_color"], new["light_color"], 0.7)
    if isinstance(new.get("fog"), (int, float)):
        scene["fog"] = round(scene["fog"] * 0.3 + max(0.0, min(1.0, new["fog"])) * 0.7, 3)
    if new.get("ground"):
        scene["ground"] = new["ground"]
    if new.get("weather"):
        scene["weather"] = new["weather"]

    sky_changed = False
    if new.get("sky_prompt"):
        # Der neue Himmel verbindet den alten Ort mit dem neuen ("Wald" + "unter Wasser" = versunkener Wald)
        old = scene["sky_prompt"]
        scene["sky_prompt"] = f"{new['sky_prompt']}, blended with {old}" if old else new["sky_prompt"]
        sky_changed = True

    # Ein neues Gefühl übernimmt die Welt; Nachsätze ohne Gefühl lassen es langsam abklingen
    emotion = new_mood.get("emotion", "neutral")
    intensity = max(0.0, min(1.0, float(new_mood.get("intensity", 0))))
    if emotion != "neutral":
        same = emotion == mood["emotion"]
        mood["emotion"] = emotion
        mood["intensity"] = round(min(1.0, mood["intensity"] * 0.5 + intensity * 0.7) if same else intensity, 3)
    else:
        mood["intensity"] = round(mood["intensity"] * 0.7, 3)
    mood["valence"] = round(mood["valence"] * 0.5 + new_mood.get("valence", 0) * 0.5, 3)
    mood["arousal"] = round(mood["arousal"] * 0.5 + new_mood.get("arousal", 0) * 0.5, 3)
    return sky_changed


def set_rule(kind: str | None) -> bool:
    """Neue Regel aus einem Satz; "normal" beendet die laufende, None ändert nichts. Gibt zurück, ob etwas zu melden ist."""
    if kind is None:
        return False
    before = rule["kind"]
    rule.update(kind=None if kind == "normal" else kind, until=time.time() + RULE_TIME)
    return rule["kind"] != before


def lift(name: str, up: bool, placed: dict[str, dict]) -> dict | None:
    """Lässt ein einzelnes Ding der Welt abheben oder wieder sinken. Gibt es zurück, wenn etwas zu melden ist."""
    o = find(name, placed)
    if not o or (not up and not o["floating"]):
        return None
    o["floating"] = time.time() + RULE_TIME if up else None
    return o


def landed(everything: bool = False) -> list[dict]:
    """Einzeln Schwebendes, dessen Zeit um ist (oder alles), sinkt wieder."""
    out = [o for o in objects.values() if o["floating"] and (everything or o["floating"] < time.time())]
    for o in out:
        o["floating"] = None
    return out


def rule_over() -> bool:
    """Beendet die Regel, wenn ihre Zeit um ist."""
    if rule["kind"] is None or time.time() < rule["until"]:
        return False
    rule["kind"] = None
    return True


# --- Raum ---
# Die Kamera kreist im Abstand 13 um die Weltmitte. "ich" ist die Kamera im Moment des Sprechens;
# der Browser meldet ihre Position laufend. Bezüge zum Betrachter werden in deren Blickrichtung gerechnet.
viewer = {"x": 0.0, "z": 13.0, "fx": None, "fz": None}
# ungefähre halbe Höhe je Größe; der Browser korrigiert Bodenobjekte später auf die echte Modellhöhe
HALF = {"small": 0.45, "medium": 0.8, "large": 1.3, "huge": 2.0}


def set_viewer(x, z, fx=None, fz=None) -> None:
    if isinstance(x, (int, float)) and isinstance(z, (int, float)) and math.hypot(x, z) > 1:
        viewer["x"], viewer["z"] = float(x), float(z)
        # Blickrichtung der Kamera auf dem Boden; sie schaut nicht immer genau zur Mitte
        ok = isinstance(fx, (int, float)) and isinstance(fz, (int, float)) and math.hypot(fx, fz) > 0.1
        viewer["fx"], viewer["fz"] = (float(fx), float(fz)) if ok else (None, None)


# Wo bewegte Objekte gerade sind (meldet der Browser), damit Neues nicht in ihnen entsteht
live: dict[str, tuple[float, float]] = {}
# ungefährer Radius der Grundfläche je Größe
FOOT = {"small": 0.5, "medium": 0.9, "large": 1.4, "huge": 2.2}
GAP = 0.5  # etwas Luft zwischen zwei Objekten, mehr braucht es nicht


def set_live(positions) -> None:
    if not isinstance(positions, dict):
        return
    live.clear()
    for oid, p in positions.items():
        if oid in objects and isinstance(p, list) and len(p) == 2 and all(isinstance(v, (int, float)) for v in p):
            live[oid] = (float(p[0]), float(p[1]))


def _where(o: dict) -> tuple[float, float]:
    """Wo ein Objekt gerade ist: beim Herumlaufen die gemeldete Stelle, sonst die Stelle, an der es entstand."""
    return live.get(o["id"]) or (o["position"][0], o["position"][2])


def viewer_pose() -> dict:
    """Kamerastandpunkt mit Blickrichtung und Rechts-Richtung, jeweils auf dem Boden."""
    x, z = viewer["x"], viewer["z"]
    if viewer["fx"] is not None:
        fx, fz = viewer["fx"], viewer["fz"]
    else:
        fx, fz = -x, -z  # zur Mitte
    d = math.hypot(fx, fz)
    fx, fz = fx / d, fz / d
    return {"x": x, "z": z, "fwd": (fx, fz), "right": (-fz, fx)}


def _view_point(view: dict, ahead: float, side: float) -> tuple[float, float]:
    """Punkt ahead Meter vor der Kamera und side Meter rechts davon."""
    fx, fz = view["fwd"]
    rx, rz = view["right"]
    return view["x"] + fx * ahead + rx * side, view["z"] + fz * ahead + rz * side


def _half(o: dict) -> float:
    return HALF.get(o.get("size"), 0.8)


def _room(c: tuple[float, float], new: dict | None) -> float:
    """Freier Raum zwischen der Grundfläche an Stelle c und der nächsten anderen (auch einem Tier, das gerade dort läuft)."""
    r_new = FOOT.get((new or {}).get("size"), 0.9)
    return min((math.dist(c, _where(o)) - r_new - FOOT.get(o.get("size"), 0.9) for o in objects.values()), default=99.0)


def _roomiest(candidates: list[tuple[float, float]], new: dict | None = None) -> tuple[float, float]:
    """Die Stelle mit dem meisten Platz."""
    return max(candidates, key=lambda c: _room(c, new))


def _nudge(x: float, z: float, new: dict, view: dict | None = None, min_cam: float = 0.0) -> tuple[float, float]:
    """Ist die gewählte Stelle belegt, ein Stück zur Seite rücken: die nächste Stelle, an der nichts ineinander entsteht.
    Mit view bleibt sie außerdem mindestens min_cam von der Kamera entfernt."""
    if _room((x, z), new) >= GAP:
        return x, z
    rings = [(x + math.cos(a) * r, z + math.sin(a) * r) for r in (0.8, 1.6, 2.4, 3.2, 4.0, 5.0) for a in (i * math.pi / 6 for i in range(12))]
    if view:
        rings = [c for c in rings if math.dist(c, (view["x"], view["z"])) >= min_cam] or rings
    for c in rings:  # von innen nach außen: so wenig wie möglich verschieben
        if _room(c, new) >= GAP:
            return c
    return _roomiest(rings, new)


def _beside(ax: float, az: float, r: float, o: dict, view: dict) -> tuple[float, float]:
    """Stelle im Abstand r rund um einen Bezug: nicht zu nah an der Kamera, sonst dort, wo am meisten Platz ist."""
    cands = [(ax + math.cos(a) * r, az + math.sin(a) * r) for a in (i * math.pi / 6 for i in range(12))]
    min_cam = max(4.5, _clear(o) * 0.8)
    cam = lambda c: math.hypot(c[0] - view["x"], c[1] - view["z"])  # noqa: E731
    ok = [c for c in cands if cam(c) >= min_cam]
    return _roomiest(ok, o) if ok else max(cands, key=cam)


def _free_spot(view: dict, o: dict) -> tuple[float, float]:
    """Freie Stelle gut sichtbar im Blickfeld der Kamera beim Sprechen, damit man den eigenen Traum entstehen sieht.
    Kleines nah, Großes weiter weg, und nicht genau in der Mitte, damit es nicht den Rest der Welt verdeckt.
    Erst danach ziehen bewegte Objekte in den Raum hinaus (im Browser)."""
    near = max(6.5, _clear(o))
    cands = []
    for _ in range(16):
        ahead = random.uniform(near, near + 3.5)
        cands.append(_view_point(view, ahead, random.choice((-1, 1)) * random.uniform(0.1, 0.3) * ahead))
    return _roomiest(cands, o)


def placement_order(objs: list[dict]) -> list[dict]:
    """Objekte so ordnen, dass jedes nach dem Objekt kommt, auf das es sich bezieht (Eule im Baum: erst der Baum)."""
    names = {o["name"].strip().lower(): o for o in objs}
    done: list[dict] = []
    seen: set[int] = set()

    def visit(o: dict, depth: int = 0) -> None:
        if id(o) in seen:
            return
        seen.add(id(o))
        ref = (o.get("anchor") or "").strip().lower()
        if o.get("relation") and ref in names and depth < len(objs):
            visit(names[ref], depth + 1)
        done.append(o)

    for o in objs:
        visit(o)
    return done


def _clear(o: dict) -> float:
    """Abstand zur Kamera, ab dem das Objekt höchstens etwa ein Drittel der Bildhöhe füllt (Sichtfeld 60°)."""
    return 2.6 * 2 * _half(o)


def _find_anchor(name: str | None, placed: dict[str, dict]):
    """Bezugspunkt: "viewer" für ich/mir/mich, sonst ein Objekt dieser Äußerung oder das jüngste gleichnamige der Welt."""
    if not name:
        return None
    key = name.strip().lower()
    if key in ("ich", "mir", "mich", "mein", "viewer"):
        return "viewer"
    if key in placed:
        return placed[key]
    same = [o for o in objects.values() if o["name"].lower() == key]
    return max(same, key=lambda o: o["created"]) if same else None


def _height(o: dict, placement: str) -> float:
    if placement == "ground":
        return _half(o)
    if placement == "high":
        return random.uniform(4.2, 5.4)  # hoch, aber aus der Nähe noch im Bild
    return random.uniform(1.6, 3.4)


def _place(o: dict, placed: dict[str, dict], view: dict) -> tuple[list[float], dict | None, str | None]:
    """Position, optional eine Kreisbahn um einen Mittelpunkt, und die ID des Objekts, auf dem es steht."""
    placement = o.get("placement") or "air"
    relation = o.get("relation")
    anchor = _find_anchor(o.get("anchor"), placed) if relation else None
    h = _half(o)
    y = _height(o, placement)
    orbit, stands_on = None, None

    if anchor == "viewer":
        V = lambda ahead, side: _view_point(view, ahead, side)  # noqa: E731
        if relation == "around":
            cx, cz = V(5.0, 0)
            orbit = {"center": [round(cx, 2), max(y, 1.6), round(cz, 2)], "radius": 3.0}
            x, z = V(5.0, 3.0)
        elif relation == "in_front":
            ahead = max(6.5, _clear(o))
            x, z = V(random.uniform(ahead, ahead + 1.5), random.uniform(-1.5, 1.5))
        elif relation == "above":
            x, z = V(max(7.5, _clear(o) * 0.9), random.uniform(-2, 2))
            if placement != "ground":
                y = random.uniform(4.2, 5.0)  # über dem Betrachter, aber noch im Bild
        elif relation == "under":
            x, z = V(max(5.5, _clear(o) * 0.8), random.uniform(-2, 2))
            y = h
        elif relation == "behind":
            x, z = V(14.0, random.uniform(-2, 2))  # hinter der Kamera wäre unsichtbar: hinten im Blick, jenseits der Mitte
        else:  # near: seitlich, an der Seite mit mehr Platz; Großes weiter weg, damit es nicht das Bild füllt
            ahead = max(4.5, _clear(o) * 0.8)
            x, z = _roomiest([V(random.uniform(ahead, ahead + 2.5), sd * random.uniform(2.4, 4.5) * ahead / 4.5)
                              for sd in (-1, 1) for _ in range(4)], o)
    elif anchor:
        ax, ay, az = anchor["position"]
        ax, az = _where(anchor)  # läuft der Bezug herum, zählt seine jetzige Stelle
        ah = _half(anchor)
        gap = ah + h + 0.5
        a = random.uniform(0, 2 * math.pi)
        if relation == "around":
            orbit = {"center": [ax, round(max(ay, y if placement != "ground" else h), 2), az], "radius": round(gap + 0.6, 2)}
            x, z = ax + math.cos(a) * (gap + 0.6), az + math.sin(a) * (gap + 0.6)
            if placement != "ground":
                y = max(ay, 1.2)
        elif relation == "on":
            x, z, y = ax, az, ay + ah + h
            stands_on = anchor["id"]
        elif relation == "above":
            x, z, y = ax, az, ay + ah + h + 1.4
        elif relation == "under" and ay - ah < 0.6:
            # unter etwas, das am Boden steht (Baum, Tisch, Haus): daneben in seinem Schatten, nicht im Stamm
            x, z = _beside(ax, az, gap * 0.8, o, view)
            if placement != "ground":
                y = max(h, min(y, ay))
        elif relation == "under":
            x, z, y = ax, az, max(h, ay - ah - h - 0.2)
        elif relation in ("in_front", "behind"):
            # vor und hinter, so wie der Träumende es sieht: entlang der Blickrichtung von der Kamera zum Bezug
            dx, dz = ax - view["x"], az - view["z"]
            d = math.hypot(dx, dz) or 1.0
            s = -1 if relation == "in_front" else 1
            jitter = random.uniform(-0.5, 0.5)
            x = ax + s * dx / d * gap - dz / d * jitter
            z = az + s * dz / d * gap + dx / d * jitter
        else:  # near
            x, z = _beside(ax, az, gap, o, view)
    else:
        x, z = _free_spot(view, o)

    stacked = anchor and anchor != "viewer" and (relation in ("on", "above") or (relation == "under" and not ay - ah < 0.6))
    if not orbit and not stacked:
        x, z = _nudge(x, z, o)
    return [round(x, 2), round(y, 2), round(z, 2)], orbit, stands_on


def remember(o: dict) -> None:
    """Wieder erwähnt: lebt noch mindestens LIFE[0] Sekunden."""
    o["expires"] = max(o["expires"], time.time() + LIFE[0])


def mention(text: str, new: set[str] = frozenset()) -> None:
    """Alles, was der Satz beim Namen nennt, wird wieder erinnert ("das Pferd", "die Pferde", "des Pferdes").
    new: Namen, die der Satz gerade neu entstehen lässt; damit ist nicht das Alte gemeint."""
    for o in objects.values():
        name = o["name"].strip().lower()
        if name not in new and re.search(rf"\b{re.escape(name)}(e|n|s|en|es|er|ern)?\b", text.lower()):
            remember(o)


def _fading(o: dict, now: float) -> dict | None:
    """Wie weit etwas schon verblasst ist (at, 0..1) und wie viele Sekunden ihm bleiben."""
    left = o["expires"] - now
    return {"at": round(1 - max(0.0, left) / FADE, 3), "left": round(max(0.0, left), 1)} if left < FADE else None


def fade_changes() -> list[dict]:
    """Objekte, die seit dem letzten Aufruf zu verblassen begonnen haben oder wieder erinnert wurden."""
    now, out = time.time(), []
    for o in objects.values():
        f = _fading(o, now)
        if bool(f) != bool(o["fading"]):
            o["fading"] = f
            out.append(o)
    return out


def set_behavior(b: dict, placed: dict[str, dict]) -> dict | None:
    """Jagen, folgen, fliehen: verknüpft zwei Objekte (oder ein Objekt mit "ich"). Gibt das handelnde Objekt zurück."""
    actor = _find_anchor(b.get("actor"), placed)
    target = _find_anchor(b.get("target"), placed)
    if not isinstance(actor, dict) or not target or target is actor:
        return None
    actor["behavior"] = {"kind": b["kind"], "target_id": "viewer" if target == "viewer" else target["id"]}
    remember(actor)  # wer gerade handelt, bleibt noch eine Weile
    if target != "viewer":
        remember(target)
    return actor


def names() -> list[str]:
    """Namen der Objekte in der Welt, für Bezüge in späteren Äußerungen."""
    return sorted({o["name"] for o in objects.values()})


def _entry(obj: dict, obj_mood: dict | None, position: list[float], **links) -> dict:
    now = time.time()
    return {
        "id": uuid.uuid4().hex[:8],
        "name": obj["name"],
        "prompt": obj["prompt"],
        "look": obj.get("look"),
        "voice": obj.get("voice"),
        "size": obj["size"],
        "motion": obj["motion"],
        "body": obj.get("body", "object"),
        "placement": obj.get("placement") or "air",
        "relation": obj.get("relation"),
        "orbit": None,
        "stands_on": None,
        "anchor_id": None,
        "offset": None,
        # Das Gefühl der Äußerung färbt den Partikelschwarm, aus dem das Objekt entsteht
        "emotion": (obj_mood or mood).get("emotion", "neutral"),
        "intensity": (obj_mood or mood).get("intensity", 0.0),
        "position": position,
        "stage": "swarm",
        "image_url": None,
        "mesh_url": None,
        "created": now,
        "expires": now + random.uniform(*LIFE),
        "sound": obj.get("sound"),
        "sound_url": None,
        "behavior": None,
        "fading": None,
        "floating": None,  # schwebt einzeln ("das Klavier schwebte") bis zu diesem Zeitpunkt
        **links,
    }


def transform(old: dict, obj: dict, obj_mood: dict | None = None, view: dict | None = None) -> tuple[dict, list[float]]:
    """old wird zu obj: das Neue übernimmt Stelle, Kreisbahn, Unterlage und Verhalten, und alles, was sich auf das Alte
    bezog, bezieht sich danach auf das Neue. Gibt das neue Objekt zurück und wie weit es dafür zur Seite rücken muss."""
    view = view or viewer_pose()
    objects.pop(old["id"], None)
    ox, oz = _where(old)
    x, z, y = ox, oz, _height(obj, obj.get("placement") or "air")
    motion = obj["motion"]
    links: dict = {}
    base = objects.get(old["stands_on"]) if old["stands_on"] else None
    if old["orbit"] and motion in ("walk", "swim", "fly", "float", "drift", "pulse", "spin"):
        wider = max(0.0, _half(obj) - _half(old))
        links = {"orbit": {**old["orbit"], "radius": round(old["orbit"]["radius"] + wider, 2)},
                 "relation": old["relation"], "anchor_id": old["anchor_id"]}
    elif base and motion not in ("walk", "swim", "fly", "drift", "fall"):
        links = {"stands_on": base["id"], "relation": old["relation"]}
        y = base["position"][1] + _half(base) + _half(obj)
    else:
        # Wird Kleines groß, rückt es etwas von der Kamera ab und nicht in seine Nachbarn hinein
        dx, dz = x - view["x"], z - view["z"]
        d, need = math.hypot(dx, dz) or 1.0, _clear(obj) * 0.8
        if d < need:
            x, z = view["x"] + dx / d * need, view["z"] + dz / d * need
        if _half(obj) > _half(old):
            x, z = _nudge(x, z, obj, view, need - 0.1)
    links["floating"] = old["floating"]
    if old["behavior"] and obj.get("body") in ("quadruped", "humanoid", "bird", "aquatic"):
        links["behavior"] = old["behavior"]
    entry = _entry(obj, obj_mood, [round(x, 2), round(y, 2), round(z, 2)], **links)
    for o in objects.values():
        for key in ("stands_on", "anchor_id"):
            if o[key] == old["id"]:
                o[key] = entry["id"]
        if o["behavior"] and o["behavior"]["target_id"] == old["id"]:
            o["behavior"] = {**o["behavior"], "target_id": entry["id"]}
    objects[entry["id"]] = entry
    return entry, [round(x - ox, 2), round(z - oz, 2)]


def find(name: str | None, placed: dict[str, dict] | None = None) -> dict | None:
    """Ein Objekt der Welt nach seinem Namen (nicht "ich"); bei mehreren gleichnamigen das jüngste."""
    o = _find_anchor(name, placed or {})
    return o if isinstance(o, dict) and o["id"] in objects else None


def add_object(obj: dict, obj_mood: dict | None = None, placed: dict[str, dict] | None = None, view: dict | None = None) -> tuple[dict, list[str]]:
    """Legt ein neues Objekt an, platziert nach seinem räumlichen Bezug. Gibt das Objekt und die IDs verdrängter alter Objekte zurück.
    placed sammelt die Objekte derselben Äußerung, damit sie sich aufeinander beziehen können."""
    placed = placed if placed is not None else {}
    position, orbit, stands_on = _place(obj, placed, view or viewer_pose())
    # Ein erneut erwähntes Objekt ("die Krähe auf dem Klavier") wird nicht so bald vergessen.
    # Bezugsobjekte wandern im Browser frei herum: dort wird die Lage relativ zu ihrer aktuellen Stelle gesetzt.
    anchor_id, offset = None, None
    if obj.get("anchor"):
        a = _find_anchor(obj["anchor"], placed)
        if isinstance(a, dict):
            remember(a)
            if obj.get("relation") and not stands_on:
                anchor_id = a["id"]
                ax, az = _where(a)  # relativ zur jetzigen Stelle des Bezugs, so wie er beim Platzieren genommen wurde
                offset = [round(position[0] - ax, 2), round(position[1] - a["position"][1], 2), round(position[2] - az, 2)]
    entry = _entry(obj, obj_mood, position, orbit=orbit, stands_on=stands_on, anchor_id=anchor_id, offset=offset)
    objects[entry["id"]] = entry
    placed[obj["name"].strip().lower()] = entry

    removed = []
    while len(objects) > MAX_OBJECTS:
        oldest = min(objects.values(), key=lambda o: o["created"])
        removed.append(oldest["id"])
        del objects[oldest["id"]]
    return entry, removed


def update_object(oid: str, **fields) -> dict | None:
    if oid in objects:
        objects[oid].update(fields)
        return objects[oid]
    return None


def snapshot() -> dict:
    return {"type": "snapshot", "scene": scene, "mood": mood, "rule": rule["kind"], "viewer": viewer, "objects": [{**o, "fading": _fading(o, time.time())} for o in objects.values()]}



def forget() -> list[str]:
    """Entfernt abgelaufene Objekte und gibt ihre IDs zurück."""
    now = time.time()
    gone = [oid for oid, o in objects.items() if o["expires"] < now]
    for oid in gone:
        del objects[oid]
    return gone


def reset() -> None:
    """Zurück zum Ausgangspunkt: leerer Traumraum wie direkt nach dem Start (Taste R im Testmodus)."""
    global last_dream, epoch
    objects.clear()
    live.clear()
    scene.clear()
    scene.update(DEFAULT_SCENE)
    mood.clear()
    mood.update(DEFAULT_MOOD)
    rule["kind"] = None
    last_dream = time.time()
    epoch += 1  # Träume, die gerade noch zerlegt werden, gehören zur alten Welt und werden verworfen


def mark_dream() -> None:
    global last_dream
    last_dream = time.time()


def drift_home() -> bool:
    """Bei längerer Stille gleitet die Szene schrittweise zum leeren Traumraum zurück. Gibt zurück, ob sich etwas änderte."""
    silent = time.time() - last_dream
    if silent < FADE_AFTER:
        return False
    before = (dict(scene), dict(mood))
    scene["light_color"] = _mix_hex(scene["light_color"], DEFAULT_SCENE["light_color"], 0.15)
    scene["fog"] = round(scene["fog"] + (DEFAULT_SCENE["fog"] - scene["fog"]) * 0.15, 3)
    mood["intensity"] = round(mood["intensity"] * 0.85, 3)
    mood["valence"] = round(mood["valence"] * 0.85, 3)
    mood["arousal"] = round(mood["arousal"] + (DEFAULT_MOOD["arousal"] - mood["arousal"]) * 0.15, 3)
    if mood["intensity"] < 0.05:
        mood["emotion"] = "neutral"
    if silent > (FADE_AFTER + RESET_AFTER) / 2:
        scene["weather"] = "clear"
    if silent > RESET_AFTER:
        scene.update(sky_prompt=None, sky_url=None, ground="void")
    return (scene, mood) != before
