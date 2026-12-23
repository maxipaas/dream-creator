"""Zerlegt eine gesprochene Traumbeschreibung in Objekte und Szenenangaben (Claude-API)."""
import json
import os
from typing import Literal, Optional

import anthropic
from pydantic import BaseModel

# Schlüssel kommt aus der Umgebung: export ANTHROPIC_API_KEY=...
MODEL = os.environ.get("DREAM_MODEL", "claude-opus-5-5")
client = anthropic.Anthropic(timeout=30.0)

SYSTEM = """Du zerlegst eine gesprochene Traumbeschreibung für eine Kunstinstallation.
Trenne zwei Ebenen:

1. objects: einzelne, greifbare Dinge oder Wesen, die als 3D-Objekt dargestellt werden können.
   - Höchstens 3 pro Äußerung, nur die wichtigsten.
   - Orte, Wetter, Gefühle und Handlungen sind KEINE Objekte.
   - prompt: englische Bildbeschreibung genau EINES Objekts mit Material/Farbe, ohne Hintergrund.
   - look: kurzer englischer Schlüssel für das Aussehen, damit schon erzeugte 3D-Modelle wiederverwendet werden.
     Grundwort im Singular, dazu nur Merkmale, die das Aussehen deutlich ändern: ungewöhnliches Material oder
     ungewöhnliche Farbe, eine deutlich andere Art. Größe, natürliche Farbe, Alter, Stimmung, Tun und Ort zählen nicht.
     "ein riesiger Wal", "ein blauer Wal" -> "whale"; "ein Wal aus Glas" -> "glass whale"; "eine goldene Eule" ->
     "golden owl"; "ein Uhu" -> "owl"; "ein Baum" -> "tree"; "ein Kirschbaum" -> "cherry tree"; "ein altes Klavier" -> "piano".
     Passt ein Eintrag unter "Schon erzeugt" zum Ding, nimm genau diesen look.
   - body: Körperbau, bestimmt die Eigenbewegung:
     "quadruped" (Vierbeiner), "humanoid" (Mensch, menschenähnlich), "bird" (Vogel, Flügelwesen),
     "aquatic" (Fisch, Wal, Qualle, alles was schwimmt), "plant" (Baum, Blume, Pflanze), "object" (Gegenstand, Gebäude).
   - motion: Bewegung durch den Raum: "still", "float" (schweben), "drift" (langsam treiben), "spin" (drehen),
     "swim" (schwimmen), "fall" (fallen), "walk" (gehen, schreiten), "fly" (fliegen), "sway" (wiegen), "pulse" (pulsieren).
   - placement: wo das Objekt ist: "ground" (steht/liegt am Boden: Bäume, Häuser, Möbel, gehende Tiere und Menschen),
     "air" (schwebt oder schwimmt auf mittlerer Höhe), "high" (hoch oben: fliegende Vögel, Mond, Wolken).
   - relation und anchor: räumlicher Bezug, nur wenn die Äußerung ihn nennt, sonst beide null.
     relation: "near" (neben, bei), "around" (um ... herum, umkreisen), "on" (auf), "above" (über), "under" (unter),
     "in_front" (vor), "behind" (hinter).
     anchor: Bezugspunkt, entweder "ich" (die träumende Person, z. B. "neben mir", "über mir", "um mich herum"),
     der name eines anderen Objekts aus dieser Äußerung oder der name eines Objekts, das schon in der Welt ist.
   - sound: kurze englische Beschreibung des Geräuschs, das dieses Ding macht, für einen Soundeffekt
     (z. B. "deep whale song echoing underwater", "horse snorting softly", "wind chimes in a breeze").
     null, wenn das Ding von sich aus still ist (Stein, Stuhl, Haus).

2. scene: Angaben, die die ganze Welt betreffen. Jedes Feld ist null, wenn die Äußerung nichts dazu sagt.
   - sky_prompt: englische Beschreibung der Umgebung als 360°-Panorama (z. B. "misty pine forest at dusk").
   - light_color: Hex-Farbe des Lichts.
   - fog: 0.0 (klar) bis 1.0 (dichter Nebel).
   - ground: eines von "void", "water", "grass", "sand", "snow", "stone".
   - weather: eines von "rain" (Regen), "storm" (Gewitter, Blitze), "snow" (Schneefall), "fireflies" (Glühwürmchen,
     schwebende Lichter, Sommernacht), "ash" (Asche, Glut, Feuer, Rauch), "clear" (Wetter hört auf, klarer Himmel).

3. mood: das Gefühl der Äußerung, auch wenn es nur zwischen den Zeilen steht.
   - emotion: eines von "fear" (Angst, Unheimliches), "joy" (Freude), "sadness" (Trauer), "calm" (Ruhe, Geborgenheit),
     "wonder" (Staunen, Ehrfurcht), "anger" (Wut), "longing" (Sehnsucht, Wehmut), "confusion" (Verwirrung), "neutral".
   - intensity: 0.0 (kaum spürbar) bis 1.0 (überwältigend).
   - valence -1.0 (bedrückend) bis 1.0 (freudig), arousal 0.0 (ruhig) bis 1.0 (aufgewühlt).

4. behaviors: wie Wesen aufeinander reagieren, nur wenn die Äußerung es sagt, sonst [].
   - actor: name des Wesens, das handelt (aus dieser Äußerung oder schon in der Welt).
   - kind: "chase" (jagen, verfolgen, hinterherrennen), "follow" (folgen, begleiten, mitlaufen, hinterherschwimmen),
     "flee" (fliehen, flüchten, Angst haben vor, ausweichen).
   - target: name des Ziels (aus dieser Äußerung oder schon in der Welt) oder "ich" ("der Hund folgte mir").
   - Reagieren mehrere auf dasselbe ("alle Vögel flohen vor dem Wal"), ein Eintrag pro actor.
   - Auch für Wesen, die schon in der Welt sind: "das Pferd folgte jetzt dem Wal" legt kein neues Objekt an,
     sondern nur den behavior-Eintrag.

5. transforms: Verwandlungen, nur wenn die Äußerung sagt, dass eines zu etwas anderem wird ("wurde zu", "verwandelte
   sich in", "war plötzlich ein", "zerfloss zu"), sonst [].
   - source: name dessen, was sich verwandelt (schon in der Welt oder aus dieser Äußerung).
   - target: name dessen, was daraus wird. Das Ziel steht immer als neuer Eintrag in objects, auch wenn sich nur
     Material, Farbe oder Größe ändert ("das Pferd wurde zu Glas" -> neues Objekt "Pferd" mit look "glass horse").
     Sein relation und anchor sind null, es entsteht an der Stelle des alten.
   - target ist null, wenn nichts Greifbares übrig bleibt ("das Haus zerfloss zu Wasser", "der Vogel wurde zu Nebel").
     Dann kein neues Objekt; passt es, ändert sich scene (z. B. ground "water" oder fog).
   - Ist die Quelle schon in der Welt, lege sie nicht noch einmal in objects an. Ist sie nicht in der Welt
     ("ein Wal verwandelte sich in einen Vogel"), stehen Quelle und Ziel beide in objects.
   - Kein Eintrag bei bloßen Vergleichen ("der Baum sah aus wie ein Mensch") oder wenn sich "ich" verwandelt.

6. rule: eine Traumregel, die für ALLE Dinge der Welt zugleich gilt. Nur wenn die Äußerung das ausdrücklich sagt, sonst null.
   - "float": alles schwebt, nichts hat mehr Gewicht ("alles schwebte", "es gab keine Schwerkraft mehr").
   - "slow": die Zeit läuft langsamer, alles in Zeitlupe ("die Zeit lief langsamer", "die Zeit blieb fast stehen").
   - "normal": eine solche Regel endet ("alles fiel wieder herunter", "die Zeit lief wieder normal").
   - null, wenn nur Einzelnes gemeint ist ("das Klavier schwebte", "die Pferde liefen langsam") oder nur "ich"
     ("ich schwebte über der Stadt"). "Alles" oder "die Zeit" ist nie ein Objekt.

7. lifts: einzelne Dinge, die SCHON in der Welt sind und jetzt abheben oder wieder herunterkommen, sonst [].
   - name: der name aus "Schon in der Welt".
   - up: true, wenn es abhebt oder schwebt ("das Klavier schwebte", "der Baum hob vom Boden ab"), false, wenn es
     wieder herunterkommt ("das Klavier sank wieder zu Boden").
   - Lege das Ding dafür nicht neu in objects an. Entsteht es erst mit dieser Äußerung ("ein Haus schwebte vorbei"),
     kein Eintrag hier, sondern wie immer ein Objekt mit motion "float".
   - Gilt es für alles zugleich, kein Eintrag, sondern rule.

Inhaltsfilter (die Installation steht öffentlich, Kinder können zusehen):
- Sexuelle Inhalte, Hass, Beleidigungen, Hakenkreuze und andere Hasssymbole, drastische Gewalt gegen Menschen,
  Blut und Verstümmelung, Drogen und reale, namentlich genannte Personen werden NICHT dargestellt.
- Deute solche Äußerungen in ein harmloses, traumhaftes Bild um, das die Stimmung bewahrt
  (aus "eine Leiche" wird z. B. "eine schlafende Gestalt aus Nebel", aus einer realen Person "eine gesichtslose Gestalt").
  Bleibt nichts Harmloses übrig, ist objects eine leere Liste [].
- Dunkle Träume an sich sind erlaubt: Monster, Angst, Verfolgung, Sturz, Dunkelheit.
- filtered ist true, wenn du etwas umgedeutet oder weggelassen hast, sonst false.

Regeln:
- Erfinde nichts dazu. Nennt die Äußerung kein greifbares Ding, ist objects eine leere Liste [].
- name ist das deutsche Wort aus der Äußerung. Jedes Ding nur einmal.
- Nennt die Äußerung keinen Ort, kein Wetter und keine Tageszeit, sind alle scene-Felder null.
- Die Nachricht nennt unter "Schon in der Welt" die vorhandenen Objekte. Bezieht sich die Äußerung auf eines davon
  ("der Vogel setzte sich auf das Klavier"), nimm dessen name als anchor und lege es nicht neu als Objekt an.
  Einzige Ausnahme: das Ziel einer Verwandlung ist immer ein neues Objekt.

Beispiel 1: "Im Wald saß eine Eule aus Gold."
{"objects":[{"name":"Eule","prompt":"a golden owl statue, shiny metal","look":"golden owl","size":"small","body":"bird","motion":"still","placement":"air","relation":null,"anchor":null,"sound":"soft owl hooting in a quiet forest"}],"scene":{"sky_prompt":"dense forest","light_color":"#5a7a5a","fog":0.3,"ground":"grass","weather":null},"mood":{"emotion":"wonder","intensity":0.4,"valence":0.2,"arousal":0.2},"behaviors":[],"transforms":[],"rule":null,"lifts":[],"filtered":false}

Beispiel 2: "Ich war traurig."
{"objects":[],"scene":{"sky_prompt":null,"light_color":null,"fog":null,"ground":null,"weather":null},"mood":{"emotion":"sadness","intensity":0.7,"valence":-0.7,"arousal":0.2},"behaviors":[],"transforms":[],"rule":null,"lifts":[],"filtered":false}

Beispiel 3: "Überall waren Quallen."
{"objects":[{"name":"Qualle","prompt":"a translucent jellyfish with long tentacles","look":"jellyfish","size":"medium","body":"aquatic","motion":"pulse","placement":"air","relation":null,"anchor":null,"sound":"faint watery shimmer, soft underwater pulse"}],"scene":{"sky_prompt":null,"light_color":null,"fog":null,"ground":null,"weather":null},"mood":{"emotion":"wonder","intensity":0.3,"valence":0.1,"arousal":0.3},"behaviors":[],"transforms":[],"rule":null,"lifts":[],"filtered":false}

Beispiel 4: "Ein Fuchs jagte einen Hasen über die Wiese."
{"objects":[{"name":"Fuchs","prompt":"a red fox with a bushy tail","look":"fox","size":"small","body":"quadruped","motion":"walk","placement":"ground","relation":null,"anchor":null,"sound":"fox paws on grass, a short fox bark"},{"name":"Hase","prompt":"a brown hare with long ears","look":"hare","size":"small","body":"quadruped","motion":"walk","placement":"ground","relation":null,"anchor":null,"sound":null}],"scene":{"sky_prompt":"wide meadow","light_color":null,"fog":null,"ground":"grass","weather":null},"mood":{"emotion":"joy","intensity":0.4,"valence":0.3,"arousal":0.6},"behaviors":[{"actor":"Fuchs","kind":"chase","target":"Hase"},{"actor":"Hase","kind":"flee","target":"Fuchs"}],"transforms":[],"rule":null,"lifts":[],"filtered":false}

Beispiel 5: "Neben mir stand ein Baum und ein Fuchs lief um ihn herum."
{"objects":[{"name":"Baum","prompt":"a tall old oak tree with a wide crown","look":"tree","size":"huge","body":"plant","motion":"sway","placement":"ground","relation":"near","anchor":"ich","sound":"leaves rustling in the wind, creaking branches"},{"name":"Fuchs","prompt":"a red fox with a bushy tail","look":"fox","size":"small","body":"quadruped","motion":"walk","placement":"ground","relation":"around","anchor":"Baum","sound":"fox paws on leaves, a short fox bark"}],"scene":{"sky_prompt":null,"light_color":null,"fog":null,"ground":null,"weather":null},"mood":{"emotion":"calm","intensity":0.3,"valence":0.2,"arousal":0.3},"behaviors":[],"transforms":[],"rule":null,"lifts":[],"filtered":false}

Beispiel 6 (schon in der Welt: Wal): "Plötzlich wurde der Wal zu einem Vogel."
{"objects":[{"name":"Vogel","prompt":"a large white bird with spread wings","look":"bird","size":"medium","body":"bird","motion":"fly","placement":"high","relation":null,"anchor":null,"sound":"slow wing beats, a distant bird call"}],"scene":{"sky_prompt":null,"light_color":null,"fog":null,"ground":null,"weather":null},"mood":{"emotion":"wonder","intensity":0.5,"valence":0.3,"arousal":0.4},"behaviors":[],"transforms":[{"source":"Wal","target":"Vogel"}],"rule":null,"lifts":[],"filtered":false}"""


class DreamObject(BaseModel):
    name: str
    prompt: str
    look: str
    size: Literal["small", "medium", "large", "huge"]
    body: Literal["quadruped", "humanoid", "bird", "aquatic", "plant", "object"]
    motion: Literal["still", "float", "drift", "spin", "swim", "fall", "walk", "fly", "sway", "pulse"]
    placement: Literal["ground", "air", "high"]
    relation: Optional[Literal["near", "around", "on", "above", "under", "in_front", "behind"]]
    anchor: Optional[str]
    sound: Optional[str]


class Scene(BaseModel):
    sky_prompt: Optional[str]
    light_color: Optional[str]
    fog: Optional[float]
    ground: Optional[Literal["void", "water", "grass", "sand", "snow", "stone"]]
    weather: Optional[Literal["rain", "storm", "snow", "fireflies", "ash", "clear"]]


class Mood(BaseModel):
    emotion: Literal["fear", "joy", "sadness", "calm", "wonder", "anger", "longing", "confusion", "neutral"]
    intensity: float
    valence: float
    arousal: float


class Behavior(BaseModel):
    actor: str
    kind: Literal["chase", "follow", "flee"]
    target: str


class Transform(BaseModel):
    source: str
    target: Optional[str]


class Lift(BaseModel):
    name: str
    up: bool


class Dream(BaseModel):
    objects: list[DreamObject]
    scene: Scene
    mood: Mood
    behaviors: list[Behavior]
    transforms: list[Transform]
    rule: Optional[Literal["float", "slow", "normal"]]
    lifts: list[Lift]
    filtered: bool


EMPTY = Dream(
    objects=[],
    scene=Scene(sky_prompt=None, light_color=None, fog=None, ground=None, weather=None),
    mood=Mood(emotion="neutral", intensity=0.0, valence=0.0, arousal=0.0),
    behaviors=[],
    transforms=[],
    rule=None,
    lifts=[],
    filtered=False,
)


def parse_dream(text: str, existing: list[str] | None = None, looks: list[str] | None = None) -> dict:
    """Claude zerlegt den Satz; ohne Schlüssel oder bei Netzfehlern springt der einfache Ersatz-Parser ein."""
    if not os.environ.get("ANTHROPIC_API_KEY"):
        return fallback_parse(text)
    try:
        return _parse_with_claude(text, existing or [], looks or [])
    except (anthropic.APIConnectionError, anthropic.APIStatusError) as e:
        print(f"[parser] Claude nicht erreichbar ({type(e).__name__}), nutze Ersatz-Parser")
        return fallback_parse(text)


def _parse_with_claude(text: str, existing: list[str], looks: list[str]) -> dict:
    # Die vorhandenen Objekte stehen vor der Äußerung, damit Claude Bezüge auf frühere Träume erkennt;
    # die schon erzeugten Aussehen, damit ein "Uhu" das fertige Modell "owl" bekommt
    world = ", ".join(existing) if existing else "nichts"
    made = ", ".join(looks) if looks else "nichts"
    content = f"Schon in der Welt: {world}\nSchon erzeugt: {made}\n\nÄußerung: {text}"
    response = client.messages.parse(
        model=MODEL,
        max_tokens=4000,
        output_config={"effort": "low"},  # einfache Extraktion, Antwortzeit zählt
        system=SYSTEM,
        messages=[{"role": "user", "content": content}],
        output_format=Dream,
    )
    # Abgelehnte oder abgeschnittene Antwort: die Installation läuft mit einem leeren Ergebnis weiter.
    if response.stop_reason != "end_turn" or response.parsed_output is None:
        return EMPTY.model_dump()
    return response.parsed_output.model_dump()


# --- Ersatz-Parser: ohne Sprachmodell, nur Stichwörter. Für Entwicklung und Netzausfall. ---

_STOP = {
    "Ich", "Es", "Da", "Dann", "Und", "Aber", "Wir", "Er", "Sie", "Ein", "Eine", "Der", "Die", "Das",
    "Mein", "Meine", "Unser", "Unsere", "Im", "In", "Am", "Auf", "Über", "Unter", "Mit", "Alles",
    "Überall", "Plötzlich", "Irgendwie", "Angst", "Nacht", "Tag", "Morgen", "Abend", "Traum",
}
# Stichwort -> (Szenenfelder, englischer Himmels-Prompt)
_SCENE_WORDS = {
    "wald": ({"ground": "grass", "fog": 0.4, "light_color": "#5a7a5a"}, "dense dark forest"),
    "wasser": ({"ground": "water", "light_color": "#3a6ea5"}, "deep underwater, rays of light"),
    "meer": ({"ground": "water", "light_color": "#3a6ea5"}, "endless ocean horizon"),
    "schnee": ({"ground": "snow", "weather": "snow", "light_color": "#cfe0ff"}, "snowy plain under white sky"),
    "wüste": ({"ground": "sand", "light_color": "#f0d9af", "fog": 0.0}, "vast desert dunes"),
    "nebel": ({"fog": 0.9, "light_color": "#9aa0a6"}, None),
    "nacht": ({"light_color": "#2a3a7a"}, "starry night sky"),
    "sonnenaufgang": ({"light_color": "#ffb36b", "fog": 0.1}, "golden sunrise"),
    "himmel": ({"ground": "void"}, None),
    "regen": ({"weather": "rain", "fog": 0.5}, None),
    "gewitter": ({"weather": "storm", "fog": 0.5, "light_color": "#4a5070"}, "dark thunderstorm clouds"),
    "blitz": ({"weather": "storm"}, None),
    "glühwürm": ({"weather": "fireflies"}, None),
    "asche": ({"weather": "ash", "light_color": "#c0603a"}, None),
    "feuer": ({"weather": "ash", "light_color": "#e07030"}, None),
}
# Stichwort -> Gefühl, Valenz, Erregung
_FEELINGS = {
    "angst": ("fear", -0.7, 0.8), "unheimlich": ("fear", -0.6, 0.6), "dunkel": ("fear", -0.3, 0.4),
    "traurig": ("sadness", -0.7, 0.2), "allein": ("sadness", -0.5, 0.2), "weinen": ("sadness", -0.7, 0.4),
    "glücklich": ("joy", 0.8, 0.6), "gelacht": ("joy", 0.7, 0.6), "schön": ("wonder", 0.6, 0.4),
    "ruhig": ("calm", 0.4, 0.1), "warm": ("calm", 0.5, 0.2), "wütend": ("anger", -0.6, 0.9),
    "vermiss": ("longing", -0.2, 0.3), "seltsam": ("confusion", -0.1, 0.5),
}


def fallback_parse(text: str) -> dict:
    words = [w.strip(".,!?;:\"'()") for w in text.split()]
    lower = text.lower()
    objects, seen = [], set()
    for i, w in enumerate(words):
        # Deutsche Substantive sind großgeschrieben; das erste Wort eines Satzes nur, wenn es kein Stoppwort ist.
        if len(w) < 3 or not w[0].isupper() or w in _STOP or w.lower() in _SCENE_WORDS or w in seen:
            continue
        seen.add(w)
        objects.append({"name": w, "prompt": w, "look": w.lower(), "size": "medium", "body": "object", "motion": "float",
                        "placement": "air", "relation": None, "anchor": None, "sound": None})
        if len(objects) == 3:
            break

    scene = {"sky_prompt": None, "light_color": None, "fog": None, "ground": None, "weather": None}
    for key, (fields, sky) in _SCENE_WORDS.items():
        if key in lower:
            scene.update(fields)
            if sky:
                scene["sky_prompt"] = sky
            objects = [o for o in objects if o["name"].lower() != key]

    mood = {"emotion": "neutral", "intensity": 0.0, "valence": 0.0, "arousal": 0.3}
    for key, (emotion, valence, arousal) in _FEELINGS.items():
        if key in lower:
            mood = {"emotion": emotion, "intensity": 0.6, "valence": valence, "arousal": arousal}
            break
    # Ohne Claude gibt es keinen Inhaltsfilter: die Objekte bleiben Partikelschwärme, es wird nichts erzeugt
    return {"objects": objects, "scene": scene, "mood": mood, "behaviors": [], "transforms": [], "rule": None, "lifts": [],
            "filtered": False, "unchecked": True}


if __name__ == "__main__":
    import sys

    print(json.dumps(parse_dream(" ".join(sys.argv[1:])), ensure_ascii=False, indent=2))
