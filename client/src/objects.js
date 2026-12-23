// Ein Traumobjekt ist ein einziger Partikelschwarm, der seine Gestalt in Stufen findet:
//   swarm – sofort: Partikel steigen vom Boden auf und sammeln sich als Schwarm in den Farben des Gefühls
//   image – nach wenigen Sekunden: der Schwarm ordnet sich zur Silhouette des generierten Bildes, mit dessen Farben
//   mesh  – danach: die Partikel legen sich auf die Oberfläche des 3D-Modells
// Hin und wieder verdichtet sich die Partikelform kurz zum festen, texturierten Modell und zerfällt wieder.
// Je nach Körperart bewegt sich die Form selbst: atmen, Flügelschlag, Schwimmwelle, Wiegen, Pulsieren.
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { MeshSurfaceSampler } from "three/addons/math/MeshSurfaceSampler.js";
import { palette } from "./palette.js";
import { VOICE } from "./listen.js";
import { TAKES, soft, weightless } from "./rules.js";

const COUNT = 14000;
const SIZES = { small: 0.9, medium: 1.6, large: 2.6, huge: 4.0 };
// Körperart -> Verformung im Shader (0 keine, 1 Vierbeiner, 2 Vogel, 3 Schwimmer, 4 Pflanze, 5 pulsieren, 6 Mensch)
const DEFORM = { object: 0, quadruped: 1, humanoid: 6, bird: 2, aquatic: 3, plant: 4 };
// Meeressäuger schlagen mit der Schwanzflosse auf und ab, Fische seitlich
const FLUKE = /whale|dolphin|orca|porpoise|seal|otter|manatee|narwhal|beluga|walrus/;
// Was geht, bekommt Beine, auch ein Klavier, ein Baum oder ein Fisch: das unterste Stück pendelt im Schritt
function deformFor(body, motion) {
  if (motion === "pulse") return 5;
  if (motion === "walk" && body !== "humanoid") return 1;
  return DEFORM[body] ?? 0;
}
const gltf = new GLTFLoader();
// Freies Wandern nach dem Entstehen: Tempo in m/s (für mittelgroße Objekte), Wendigkeit, und ob sich der Körper
// in Bewegungsrichtung dreht. Alles andere (schweben, pulsieren, stehen …) bleibt an seinem Platz.
// turn: wie schnell sich die Laufrichtung höchstens dreht (rad/s), wie bei einem echten Tier
const WANDER = {
  walk: { speed: 0.42, agility: 0.5, heading: true, pause: 0.2, turn: 0.45 },
  swim: { speed: 0.5, agility: 0.45, heading: true, pause: 0.12, turn: 0.4 },
  fly: { speed: 0.75, agility: 0.6, heading: true, pause: 0, turn: 0.6 },
  drift: { speed: 0.14, agility: 0.3, heading: false, pause: 0 },
};
const wrapAngle = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const ROAM = 8.5; // Radius um die Weltmitte, in dem gewandert wird; die Kamera kreist im Abstand 13
const CAM_CLEAR = 4.5; // so viel Abstand halten Wandernde zur Kamera (plus ihre halbe Größe)

// Gemeinsamer GLSL-Baustein, damit Partikel und festes Modell sich exakt gleich bewegen.
// Ohne Skelett: die Verformung richtet sich nach Lage im Körper (vorn/hinten, oben/unten, links/rechts)
// und nach der echten Bewegung (Tempo, Kurve, Schrittphase), die der Browser pro Bild mitgibt.
const DEFORM_GLSL = /* glsl */ `
uniform float uTime;
uniform float uSeed;
uniform int uDeform;
uniform vec3 uHalf;
uniform vec2 uFwd;      // Kopfrichtung im Modell (x, z)
uniform float uMove;    // 0 steht still .. 1 volles Tempo
uniform float uTurn;    // Kurve: -1 .. 1 (positiv: Drehung zu wachsendem Winkel)
uniform float uGait;    // Schritt-/Schlagphase, läuft mit dem zurückgelegten Weg
uniform float uFlap;    // Flügelstellung -1 (unten) .. 1 (oben)
uniform float uFluke;   // 1: Schwanzflosse auf und ab, 0: seitlich
uniform float uTremble; // Zittern bei Angst
uniform float uLive;    // 1 bewegt sich .. 0 hält still (kurz bevor es sich verwandelt)

vec3 deform(vec3 p) {
  vec3 rest = p;
  float t = uTime + uSeed;
  vec3 h = max(uHalf, vec3(0.001));
  float yn = clamp((p.y + h.y) / (2.0 * h.y), 0.0, 1.0);          // 0 unten, 1 oben
  vec2 fwd = normalize(uFwd);
  vec2 side = vec2(-fwd.y, fwd.x);
  float lenA = max(dot(abs(fwd), h.xz), 0.001);
  float lenS = max(dot(abs(side), h.xz), 0.001);
  float along = clamp(dot(p.xz, fwd) / lenA, -1.0, 1.0);           // +1 Kopf, -1 Schwanz
  float across = clamp(dot(p.xz, side) / lenS, -1.0, 1.0);         // quer dazu
  float mv = clamp(uMove, 0.0, 1.0);
  bool animal = uDeform == 1 || uDeform == 2 || uDeform == 3 || uDeform == 6;

  if (animal) {
    // Atmen: Brustkorb weitet sich, in Ruhe deutlicher als in Bewegung
    float br = sin(t * 1.3) * 0.025 * (1.0 - 0.6 * mv) * (1.0 - abs(yn - 0.55) * 1.4);
    p.xz *= 1.0 + br;
    // In Kurven biegt sich der Körper: Kopf und Schwanz zur Kurveninnenseite
    p.xz -= side * uTurn * 0.10 * lenA * along * along * mv;
  }

  if (uDeform == 1 || uDeform == 6) {
    // Gehen: der untere Körperteil (Beine) pendelt, Rumpf wippt, Kopf nickt im Takt
    float leg = 1.0 - smoothstep(0.12, 0.42, yn);
    float left = smoothstep(-0.25, 0.25, across);
    float ph;
    if (uDeform == 1) {
      // Vierbeiner im Kreuzgang: vorn links mit hinten rechts
      float front = smoothstep(-0.2, 0.2, along);
      ph = uGait + 3.1416 * (front + left - 2.0 * front * left);
    } else {
      ph = uGait + 3.1416 * left;
      // Arme schwingen gegengleich zu den Beinen
      float arm = smoothstep(0.45, 0.8, abs(across)) * smoothstep(0.4, 0.55, yn) * (1.0 - smoothstep(0.7, 0.85, yn));
      p.xz -= fwd * sin(ph) * 0.10 * lenA * arm * mv;
    }
    p.xz += fwd * sin(ph) * 0.13 * lenA * leg * mv;
    p.y += max(0.0, cos(ph)) * 0.05 * h.y * leg * mv;
    p.y += sin(uGait * 2.0) * 0.015 * h.y * mv * (1.0 - leg);
    float head = smoothstep(0.35, 0.9, along) * smoothstep(0.55, 0.9, yn);
    p.y += sin(uGait * 2.0 + 0.6) * 0.04 * h.y * head * mv;
    // im Stehen hebt und senkt sich der Kopf ab und zu
    p.y += sin(t * 0.55) * 0.05 * h.y * head * (1.0 - mv);
  } else if (uDeform == 2) {
    // Flügel: Gelenk ein Stück neben der Körpermitte, außen schlägt es am stärksten; der Körper bleibt ruhig
    float wing = max(abs(across) - 0.22, 0.0) / 0.78;
    p.y += uFlap * 0.55 * lenS * wing * wing;
    p.xz -= side * sign(across) * abs(uFlap) * 0.08 * lenS * wing;  // Flügel werden beim Schlag etwas kürzer
    p.y += -uFlap * 0.03 * h.y * (1.0 - wing);                          // Körper hebt sich gegen den Schlag
  } else if (uDeform == 3) {
    // Schwimmen: eine Welle läuft vom Kopf zum Schwanz, nur hinten kräftig; Kopf bleibt ruhig
    float tail = 1.0 - smoothstep(-1.0, 0.3, along);
    tail = 0.08 + 0.92 * tail * tail;
    float wave = sin(along * 2.6 + uGait) * (0.35 + 0.65 * mv);
    if (uFluke > 0.5) p.y += wave * 0.12 * lenA * tail;
    else p.xz += side * wave * 0.10 * lenA * tail;
  } else if (uDeform == 4) {
    // Wiegen im Wind: Biegung wächst nach oben
    float b = yn * yn;
    p.x += sin(t * 0.8) * 0.12 * h.y * b;
    p.z += cos(t * 0.63) * 0.08 * h.y * b;
  } else if (uDeform == 5) {
    // Pulsieren wie eine Qualle
    float pu = sin(t * 1.8);
    p.xz *= 1.0 + pu * 0.13 * (1.0 - yn * 0.4);
    p.y += pu * 0.05 * h.y;
  }

  // Angst: feines Zittern
  p += vec3(sin(t * 41.0 + p.y * 9.0), sin(t * 37.0 + p.x * 7.0), sin(t * 43.0 + p.z * 8.0)) * uTremble * 0.006 * h.y;
  return mix(rest, p, uLive);
}
`;

const VERT = /* glsl */ `
${DEFORM_GLSL}
uniform float uAppear, uImage, uMesh, uCondense, uDie;
uniform float uFade, uRise, uSoft; // Vergessen: 0 klar .. 1 fast vergessen; 1 = Staub weht nach oben; Unschärfe in Metern
uniform float uMorph, uFlow, uFromSize; // Verwandlung: Anteil 0..1, Schwung unterwegs, bisherige Partikelgröße
uniform vec3 uColA, uColB;
uniform float uTint, uTurb, uFreq, uSpeed, uSink, uFloorY;
uniform float uSize, uScale, uOpacity, uFogDensity;
uniform float uVoice; // jemand spricht gerade: die Partikel zittern leicht mit
uniform vec2 uDof;
attribute vec3 aImage, aMesh, aColImg, aColMesh, aFrom, aColFrom;
attribute vec4 aRand;
varying vec3 vColor;
varying float vAlpha;

float stagger(float u, float r) { return smoothstep(0.0, 1.0, clamp((u - r * 0.45) / 0.55, 0.0, 1.0)); }

void main() {
  float ph = aRand.w * 6.2832;
  float tt = uTime * uSpeed;
  vec3 wob = vec3(
    sin(tt * 1.3 + ph + position.y * uFreq),
    sin(tt * 1.1 + ph * 1.7 + position.x * uFreq),
    cos(tt * 1.2 + ph * 0.7 + position.z * uFreq)
  ) * uLive;

  // Schwarm mit Gefühlsbewegung; sinkt bei Schwere ab, steigt bei Leichtigkeit
  vec3 swarm = position + wob * uTurb * 4.0;
  swarm.y -= uLive * uSink * (0.5 + 0.5 * sin(tt * 0.4 + ph)) * 0.6;

  // Aufsteigen vom Boden
  float ap = stagger(uAppear, aRand.x);
  vec3 floorP = vec3(position.x * 3.0, uFloorY, position.z * 3.0);
  vec3 p = mix(floorP, swarm, ap);

  // Verwandlung: die Partikel kommen aus der Gestalt, die eben noch hier war
  float mo = stagger(uMorph, aRand.x);
  p = mix(aFrom + wob * uTurb, p, mo);

  float mi = stagger(uImage, aRand.y);
  p = mix(p, aImage + wob * uTurb * 0.5, mi);

  float mm = stagger(uMesh, aRand.z);
  vec3 onMesh = deform(aMesh) + wob * uTurb * 0.35 * (1.0 - uCondense);
  p = mix(p, onMesh, mm);
  // unterwegs von der alten in die neue Gestalt treiben sie in Bögen statt auf geraden Linien
  p += wob * uFlow * 4.0 * max(mo * (1.0 - mo), mi * (1.0 - mi)) * (1.0 - mm);

  // Vergehen: Partikel lösen sich und sinken zu Boden
  float die = mix(uDie, stagger(uDie, aRand.x), uRise);
  vec3 sinking = vec3(wob.x * 0.8, -1.2 - aRand.y * 2.5, wob.z * 0.8) * (0.4 + aRand.x);
  // Vergessen: ein Partikel nach dem anderen löst sich und weht als Staub nach oben
  vec3 rising = vec3(wob.x * 0.7, 1.0 + aRand.y * 2.6, wob.z * 0.7) * (0.6 + aRand.z * 0.6);
  p += mix(sinking * die, rising * die * die, uRise);
  // davor werden die Ränder unscharf
  p += wob * uSoft * smoothstep(0.35, 1.0, uFade);

  // Zittern mit der Stimme: fein und schnell, jedes Partikel in eigenem Takt
  p += vec3(sin(uTime * 31.0 + ph * 9.0), sin(uTime * 27.0 + ph * 5.0), sin(uTime * 35.0 + ph * 7.0)) * uVoice * 0.012;

  vec3 emo = mix(uColA, uColB, aRand.z);
  vec3 real = mix(aColImg, aColMesh, mm);
  float realW = max(mi, mm);
  // Dunkle Objekte (braunes Pferd, schwarzes Klavier) würden als Lichtpunkte fast verschwinden: aufhellen
  float lum = dot(real, vec3(0.299, 0.587, 0.114));
  float dark = 1.0 - smoothstep(0.02, 0.3, lum);
  real = real * (1.0 + 3.0 * dark) + emo * 0.12 * dark;
  vColor = mix(emo, mix(real, real * 0.55 + emo * 0.55, uTint), realW);
  // Dicht gepackte Partikel addieren sich; auf Bild und Modell gedämpft, damit helle Objekte nicht ausbrennen
  vColor *= mix(0.9, 0.3, realW);
  vColor = mix(aColFrom, vColor, max(mo, realW));

  // Vergessen beginnt mit der Farbe: sie bleicht zu mattem Grau aus
  vColor = mix(vColor, vec3(dot(vColor, vec3(0.299, 0.587, 0.114))) * vec3(0.92, 0.95, 1.05), smoothstep(0.0, 0.6, uFade));

  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  float dist = -mv.z;
  float fog = exp(-uFogDensity * uFogDensity * dist * dist);
  float twinkle = 0.7 + 0.3 * sin(uTime * (1.5 + aRand.y * 2.0) + ph * 3.0);
  // Tiefenunschärfe: Partikel außerhalb der Schärfeebene werden größer und blasser, wie Bokeh
  float coc = clamp(abs(dist - uDof.x) / uDof.x, 0.0, 1.5) * uDof.y;
  float blur = 1.0 + coc * 3.0;
  vAlpha = uOpacity * (1.0 - 0.45 * smoothstep(0.2, 1.0, uFade)) * ap * (1.0 - die * mix(1.0, die * die, uRise)) * (1.0 - uCondense * 0.85) * twinkle * fog / pow(blur, 1.6);
  gl_PointSize = mix(uFromSize, uSize, mo) * (0.55 + aRand.y * 0.9) * blur * uScale / max(dist, 0.1);
  gl_Position = projectionMatrix * mv;
}
`;

const FRAG = /* glsl */ `
varying vec3 vColor;
varying float vAlpha;
void main() {
  float d = length(gl_PointCoord - 0.5);
  float a = smoothstep(0.5, 0.0, d);
  a *= a;
  gl_FragColor = vec4(vColor * a * vAlpha, 1.0);
}
`;

// Bildschirmgröße -> Punktgröße in Pixeln (gilt für alle Objekte)
export const pointScale = { value: 1 };
// Tiefenschärfe für alle Partikel: (Abstand der Schärfeebene, Stärke)
export const dof = { value: new THREE.Vector2(13, 0.55) };
// Klang und andere Beobachter hängen sich hier ein: events.emit(name, objekt)
export const events = { emit: () => {} };
function updateScale() {
  pointScale.value = (window.innerHeight * Math.min(window.devicePixelRatio, 2)) / (2 * Math.tan(THREE.MathUtils.degToRad(30)));
}
updateScale();
window.addEventListener("resize", updateScale);

// --- Abtasten von Bildern und Texturen ---

function pixels(img, maxSide = 256) {
  const s = Math.min(1, maxSide / Math.max(img.width, img.height));
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(img.width * s));
  c.height = Math.max(1, Math.round(img.height * s));
  const g = c.getContext("2d", { willReadFrequently: true });
  g.drawImage(img, 0, 0, c.width, c.height);
  return { w: c.width, h: c.height, data: g.getImageData(0, 0, c.width, c.height).data };
}

const tmpColor = new THREE.Color();
function srgbToLinear(r, g, b, out, i) {
  tmpColor.setRGB(r / 255, g / 255, b / 255, THREE.SRGBColorSpace);
  out[i] = tmpColor.r;
  out[i + 1] = tmpColor.g;
  out[i + 2] = tmpColor.b;
}

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = url;
  });
}

export class DreamObject {
  // Alle Objekte der Welt (setzt main.js), damit Wandernde einander ausweichen
  static all = () => [];

  // lookup(id) liefert ein anderes Traumobjekt, z. B. das, auf dem dieses steht
  // from: das Objekt, das sich in dieses verwandelt; es wird dabei abgelöst
  constructor(data, parent, camera, lookup = () => null, quiet = false, from = null) {
    this.id = data.id;
    // Wie es gesagt wurde (nur bei Mikrofon-Eingabe): laut = größer und unruhiger, geflüstert = zart und
    // durchscheinend, schnell gesprochen = schnellere Bewegung, lebhafte Sprachmelodie = bewegtere Partikel
    const v = data.voice || {};
    this.voice = { loud: v.loud ?? 0, whisper: v.whisper ?? 0, tempo: v.tempo ?? 0, lively: v.lively ?? 0 };
    const vo = this.voice;
    this.size = (SIZES[data.size] ?? 1.6) * Math.min(1.3, Math.max(0.7, 1 + 0.22 * vo.loud - 0.15 * vo.whisper));
    this.pace = 1 + 0.3 * vo.tempo;
    this.motion = data.motion;
    this.body = data.body || "object";
    this.kind = (data.look || data.prompt || "").toLowerCase();
    this.pal = palette(data.emotion);
    this.intensity = data.intensity ?? 0.3;
    this.home = new THREE.Vector3(...data.position);
    this.camera = camera;
    this.parent = parent;
    this.lookup = lookup;
    this.placement = data.placement || "air";
    this.orbit = data.orbit ? { center: new THREE.Vector3(...data.orbit.center), radius: data.orbit.radius } : null;
    this.standsOn = data.stands_on || null;
    // Bezug auf ein anderes Objekt: das ist inzwischen vielleicht weitergewandert, also an seiner jetzigen Stelle ansetzen
    const anchor = data.anchor_id && lookup(data.anchor_id);
    if (anchor && !anchor.dying && data.offset) {
      this.home.copy(anchor.group.position).add(new THREE.Vector3(...data.offset));
      this.home.y -= anchor.raised();
      if (this.orbit) this.orbit.center.set(anchor.group.position.x, this.orbit.center.y, anchor.group.position.z);
    }
    this.orbitAnchor = data.relation === "around" ? data.anchor_id || null : null;
    // Frisch Geträumtes: die Kamera schaut hin, bis es sich zum ersten Mal verdichtet hat
    this.fresh = !quiet;
    this.freshUntil = Infinity;
    this.bornAt = null;
    this.roam = null;
    this.forward = new THREE.Vector2(0, 1); // Blickrichtung des Modells (x, z), wird am Modell bestimmt
    this.meshTime = null;
    this.yaw = 0;
    this.seed = Math.random() * 100;
    this.late = Math.random(); // wann es abhebt, wenn alles schwebt
    this.floating = false; // schwebt einzeln ("das Klavier schwebte")
    this.aloft = from?.aloft ?? 0; // wie weit es dafür schon abgehoben hat, 0..1
    this.lift = 0; // so weit hebt die Schwerelosigkeit es gerade an
    this.lean = 0;
    this.now = 0;
    this.dying = false;
    this.emotion = data.emotion;
    this.soundUrl = null;
    this.created = data.created ?? Date.now() / 1000;
    this.voiced = false; // hat sich schon einmal mit seinem Geräusch gemeldet
    // Jagen, folgen, fliehen (vom Parser, wenn der Traum es sagt): { kind, target_id }
    this.behavior = data.behavior || null;

    // Zielwerte der Stufen, die pro Bild weich angesteuert werden
    this.want = { appear: 1, image: 0, mesh: 0, condense: 0, die: 0, morph: 1 };
    this.nextCondense = this.#span(this.pal.loose);
    this.condenseUntil = 0;
    this.meshReadyAt = 0;

    this.group = new THREE.Group();
    this.group.position.copy(this.home);
    if (from) {
      // an der jetzigen Stelle des alten weitermachen und mit dessen Schwung sanft ausrollen
      const at = from.group.position, v = from.velXZ ?? { x: 0, z: 0 }, [sx, sz] = data.shift ?? [0, 0];
      this.group.position.copy(at);
      this.home.x = at.x + sx + v.x / 0.6;
      this.home.z = at.z + sz + v.z / 0.6;
      this.yaw = from.yaw;
    }
    parent.add(this.group);

    this.#buildParticles();
    if (from) {
      this.#flowFrom(from);
      from.dispose();
    }
    this.solid = null;
    this.apply(data);
    if (!quiet) events.emit("appear", this);
  }

  #buildParticles() {
    const n = COUNT;
    const swarm = new Float32Array(n * 3);
    const rand = new Float32Array(n * 4);
    const r = this.size * 0.5;
    const v = new THREE.Vector3();
    for (let i = 0; i < n; i++) {
      // dichter in der Mitte, leicht gestreckt in die Höhe
      v.randomDirection().multiplyScalar(r * Math.pow(Math.random(), 0.6));
      v.y *= 1.15;
      swarm.set([v.x, v.y, v.z], i * 3);
      rand.set([Math.random(), Math.random(), Math.random(), Math.random()], i * 4);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(swarm, 3));
    // Bis Bild und Modell da sind, zeigen deren Ziele auf den Schwarm selbst
    geo.setAttribute("aImage", new THREE.BufferAttribute(swarm.slice(), 3));
    geo.setAttribute("aMesh", new THREE.BufferAttribute(swarm.slice(), 3));
    geo.setAttribute("aColImg", new THREE.BufferAttribute(new Float32Array(n * 3).fill(1), 3));
    geo.setAttribute("aColMesh", new THREE.BufferAttribute(new Float32Array(n * 3).fill(1), 3));
    geo.setAttribute("aRand", new THREE.BufferAttribute(rand, 4));
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), this.size * 3);

    const p = this.pal;
    this.u = {
      uTime: { value: 0 },
      uSeed: { value: this.seed },
      uDeform: { value: deformFor(this.body, this.motion) },
      uHalf: { value: new THREE.Vector3(r, r, r) },
      uAxis: { value: new THREE.Vector2(0, 1) },
      uFwd: { value: new THREE.Vector2(0, 1) },
      uMove: { value: 0 },
      uTurn: { value: 0 },
      uGait: { value: 0 },
      uFlap: { value: 0 },
      uFluke: { value: FLUKE.test(this.kind) ? 1 : 0 },
      // Angst zittert, Wut und Verwirrung ein wenig
      uVoice: VOICE,
      uLive: { value: 1 },
      uFade: { value: 0 },
      uRise: { value: 0 },
      uSoft: { value: 0.032 * this.size },
      uMorph: { value: 1 },
      uFlow: { value: 0 },
      uFromSize: { value: 0 },
      uTremble: { value: ({ fear: 1, anger: 0.5, confusion: 0.4 }[this.emotion] ?? 0) * (0.4 + 0.6 * this.intensity) + 0.35 * Math.max(0, this.voice.loud) },
      uAppear: { value: 0 },
      uImage: { value: 0 },
      uMesh: { value: 0 },
      uCondense: { value: 0 },
      uDie: { value: 0 },
      uColA: { value: p.a.clone() },
      uColB: { value: p.b.clone() },
      uTint: { value: 0.2 + 0.35 * this.intensity },
      uTurb: { value: p.turb * this.size * (0.6 + this.intensity * 0.8) * 0.25 * (1 + 0.5 * Math.max(0, this.voice.loud) + 0.35 * this.voice.lively) * (1 - 0.5 * this.voice.whisper) },
      uFreq: { value: p.freq },
      uSpeed: { value: p.speed * (1 + 0.3 * this.voice.tempo + 0.2 * Math.max(0, this.voice.loud)) },
      uSink: { value: p.sink * this.size },
      uFloorY: { value: -this.home.y },
      uSize: { value: 0.022 * Math.sqrt(this.size) },
      uScale: pointScale,
      uOpacity: { value: 1 - 0.45 * this.voice.whisper },
      uFogDensity: { value: 0.04 },
      uDof: dof,
    };
    this.points = new THREE.Points(
      geo,
      new THREE.ShaderMaterial({
        uniforms: this.u,
        vertexShader: VERT,
        fragmentShader: FRAG,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    );
    this.group.add(this.points);
  }

  // --- Verwandlung ---

  // Gleich wird daraus etwas anderes: erst hält es inne, dann übernimmt ready() -> neues DreamObject(..., from)
  loosen(data) {
    this.next = data;
    this.id = data.id;
    this.want.condense = 0;
  }

  ready() {
    return !!this.next && !this.dying && this.u.uLive.value < 0.03 && this.u.uCondense.value < 0.03 && this.u.uFade.value < 0.05;
  }

  // Ein Objekt hat durch eine Verwandlung eine neue ID: Bezüge mitnehmen (die Eule sitzt weiter auf dem Neuen)
  rewire(oldId, newId) {
    if (this.standsOn === oldId) this.standsOn = newId;
    if (this.orbitAnchor === oldId) this.orbitAnchor = newId;
    if (this.behavior?.target_id === oldId) this.behavior = { ...this.behavior, target_id: newId };
    if (this.next) {
      for (const k of ["stands_on", "anchor_id"]) if (this.next[k] === oldId) this.next[k] = newId;
      if (this.next.behavior?.target_id === oldId) this.next.behavior = { ...this.next.behavior, target_id: newId };
    }
  }

  // Wo jedes Partikel gerade ist und welche Farbe es hat: dieselbe Rechnung wie im Shader, für den Moment des Innehaltens
  #capture() {
    const at = (n) => this.points.geometry.attributes[n]?.array, u = this.u;
    const swarm = at("position"), img = at("aImage"), mesh = at("aMesh"), cImg = at("aColImg"), cMesh = at("aColMesh");
    const rand = at("aRand"), from = at("aFrom"), cFrom = at("aColFrom");
    const pos = new Float32Array(COUNT * 3), col = new Float32Array(COUNT * 3);
    const stagger = (x, r) => THREE.MathUtils.smoothstep((x - r * 0.45) / 0.55, 0, 1);
    const mix = (a, b, k) => a + (b - a) * k;
    const A = u.uColA.value.toArray(), B = u.uColB.value.toArray(), tint = u.uTint.value;
    const roll = this.group.rotation.z, cr = Math.cos(roll), sr = Math.sin(roll);
    const real = [0, 0, 0], emo = [0, 0, 0];
    for (let i = 0; i < COUNT; i++) {
      const j = i * 3, [rx, ry, rz] = [rand[i * 4], rand[i * 4 + 1], rand[i * 4 + 2]];
      const ap = stagger(u.uAppear.value, rx), mo = from ? stagger(u.uMorph.value, rx) : 1;
      const mi = stagger(u.uImage.value, ry), mm = stagger(u.uMesh.value, rz), w = Math.max(mi, mm);
      for (let k = 0; k < 3; k++) {
        const floor = k === 1 ? u.uFloorY.value : swarm[j + k] * 3;
        let p = mix(floor, swarm[j + k], ap);
        if (from) p = mix(from[j + k], p, mo);
        pos[j + k] = mix(mix(p, img[j + k], mi), mesh[j + k], mm);
        emo[k] = mix(A[k], B[k], rz);
        real[k] = mix(cImg[j + k], cMesh[j + k], mm);
      }
      const dark = 1 - THREE.MathUtils.smoothstep(real[0] * 0.299 + real[1] * 0.587 + real[2] * 0.114, 0.02, 0.3);
      for (let k = 0; k < 3; k++) {
        const r = real[k] * (1 + 3 * dark) + emo[k] * 0.12 * dark;
        const c = mix(emo[k], mix(r, r * 0.55 + emo[k] * 0.55, tint), w) * mix(0.9, 0.3, w);
        col[j + k] = from ? mix(cFrom[j + k], c, Math.max(mo, w)) : c;
      }
      const x = pos[j], y = pos[j + 1]; // Kurvenlage des Alten übernehmen
      pos[j] = x * cr - y * sr;
      pos[j + 1] = x * sr + y * cr;
    }
    return { pos, col, rand };
  }

  #flowFrom(old) {
    const { pos, col, rand } = old.#capture();
    const geo = this.points.geometry, u = this.u;
    geo.setAttribute("aFrom", new THREE.BufferAttribute(pos, 3));
    geo.setAttribute("aColFrom", new THREE.BufferAttribute(col, 3));
    geo.attributes.aRand.array.set(rand); // jedes Partikel bleibt dasselbe und funkelt im selben Takt weiter
    geo.boundingSphere.radius = Math.max(this.size, old.size) * 3;
    u.uAppear.value = 1;
    u.uLive.value = 0;
    u.uMorph.value = 0;
    u.uFlow.value = 0.12 * Math.max(this.size, old.size);
    u.uFromSize.value = old.u.uSize.value;
    this.want.morph = 0.5;
    this.oldShadow = old.shadow();
  }

  dispose() {
    const g = this.group;
    this.parent.remove(g);
    g.traverse((o) => {
      o.geometry?.dispose();
      const mats = Array.isArray(o.material) ? o.material : o.material ? [o.material] : [];
      mats.forEach((m) => {
        m.map?.dispose();
        m.dispose();
      });
    });
  }

  apply(data) {
    if (this.next) {
      Object.assign(this.next, data); // gehört schon dem, was daraus wird
      return;
    }
    if ("behavior" in data) {
      this.behavior = data.behavior;
      // Wer jagt, folgt oder flieht, verlässt seine Kreisbahn oder seinen Platz (die Eule fliegt vom Klavier)
      if (this.behavior && this.#bodyMotion()) {
        if (!WANDER[this.motion]) this.motion = this.#bodyMotion(); // die sitzende Eule fliegt los
        this.orbit = null;
        this.orbitAnchor = null;
        this.standsOn = null;
      }
    }
    if ("floating" in data) this.floating = !!data.floating;
    if ("fading" in data) {
      this.fading = data.fading; // { at, left }: verblasst über die nächsten left Sekunden; null: wieder erinnert
      if (this.fading) this.u.uFade.value = Math.max(this.u.uFade.value, this.fading.at);
    }
    if (data.image_url && !this.imageUrl) {
      this.imageUrl = data.image_url;
      this.#takeImage(data.image_url).catch((e) => console.warn("Bild nicht lesbar", e));
    }
    if (data.sound_url && !this.soundUrl) this.soundUrl = data.sound_url;
    if (data.mesh_url && !this.meshUrl) {
      this.meshUrl = data.mesh_url;
      this.#takeMesh(data.mesh_url);
    }
  }

  // Silhouette: beim freigestellten Bild (PNG mit Transparenz) genau die Form des Motivs,
  // sonst alle Pixel, die nicht zum weißen Hintergrund gehören (dann fehlen helle Stellen des Motivs)
  async #takeImage(url) {
    const { w, h, data } = pixels(await loadImage(url), 192);
    let clear = 0;
    for (let i = 3; i < data.length; i += 4) if (data[i] < 128) clear++;
    const cut = clear > (w * h) / 20;
    const fg = [];
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        const r = data[i], g = data[i + 1], b = data[i + 2];
        const max = Math.max(r, g, b), min = Math.min(r, g, b);
        // Auch im freigestellten Bild fällt reines Weiß weg: zwischen feinen Fäden (Quallententakel, Zweige)
        // nimmt die Maske den Hintergrund mit. Helle Motive verlieren dabei nur ihre reinweißen Glanzlichter.
        const background = cut ? min > 244 && max - min < 10 : min > 225 && max - min < 30;
        if (!background && data[i + 3] > 128) fg.push(i);
      }
    }
    if (fg.length < 100) for (let i = 0; i < w * h; i++) fg.push(i * 4);

    const geo = this.points.geometry;
    const pos = geo.attributes.aImage.array;
    const col = geo.attributes.aColImg.array;
    const s = this.size;
    for (let k = 0; k < COUNT; k++) {
      const i = fg[(Math.random() * fg.length) | 0];
      const px = (i / 4) % w, py = Math.floor(i / 4 / w);
      pos[k * 3] = ((px + Math.random()) / w - 0.5) * s;
      pos[k * 3 + 1] = (0.5 - (py + Math.random()) / h) * s;
      pos[k * 3 + 2] = (Math.random() - 0.5) * s * 0.06;
      srgbToLinear(data[i], data[i + 1], data[i + 2], col, k * 3);
    }
    geo.attributes.aImage.needsUpdate = true;
    geo.attributes.aColImg.needsUpdate = true;
    this.want.image = 1;
  }

  #takeMesh(url) {
    gltf.load(url, ({ scene: model }) => {
      // Auf Zielgröße bringen, mittig ausrichten und die Transformation fest in die Geometrie übernehmen,
      // damit Partikel, Verformung und festes Modell im selben Koordinatensystem liegen
      model.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(model);
      const dims = box.getSize(new THREE.Vector3());
      const scale = this.size / Math.max(dims.x, dims.y, dims.z, 0.001);
      const fit = new THREE.Matrix4()
        .makeScale(scale, scale, scale)
        .multiply(new THREE.Matrix4().makeTranslation(box.getCenter(new THREE.Vector3()).negate()));
      const meshes = [];
      model.traverse((o) => o.isMesh && meshes.push(o));
      const solid = new THREE.Group();
      for (const m of meshes) {
        m.geometry = m.geometry.clone();
        m.geometry.applyMatrix4(new THREE.Matrix4().multiplyMatrices(fit, m.matrixWorld));
        m.position.set(0, 0, 0);
        m.rotation.set(0, 0, 0);
        m.scale.set(1, 1, 1);
        m.updateMatrix();
        solid.add(m);
      }

      const half = dims.clone().multiplyScalar(scale / 2);
      this.u.uHalf.value.copy(half);
      this.u.uAxis.value.set(half.x >= half.z ? 1 : 0, half.x >= half.z ? 0 : 1);

      this.#sampleSurface(meshes);
      this.#findForward();
      this.#prepareSolid(solid, meshes);
      this.want.mesh = 1;
      this.meshTime = this.u.uTime.value;
      this.meshReadyAt = this.now + 6; // erst die Partikel auf der Oberfläche ankommen lassen
    }, undefined, (e) => console.warn("Modell nicht ladbar", e));
  }

  #sampleSurface(meshes) {
    const tris = meshes.map((m) => (m.geometry.index ? m.geometry.index.count : m.geometry.attributes.position.count) / 3);
    const total = tris.reduce((a, b) => a + b, 0) || 1;
    const geo = this.points.geometry;
    const pos = geo.attributes.aMesh.array;
    const col = geo.attributes.aColMesh.array;
    const p = new THREE.Vector3(), nrm = new THREE.Vector3(), uv = new THREE.Vector2(), c = new THREE.Color();
    let k = 0;
    meshes.forEach((m, mi) => {
      const share = mi === meshes.length - 1 ? COUNT - k : Math.round((COUNT * tris[mi]) / total);
      const sampler = new MeshSurfaceSampler(m).build();
      const mat = Array.isArray(m.material) ? m.material[0] : m.material;
      const tex = mat?.map?.image ? pixels(mat.map.image, 512) : null;
      const base = mat?.color ?? new THREE.Color(1, 1, 1);
      for (let j = 0; j < share && k < COUNT; j++, k++) {
        sampler.sample(p, nrm, c, uv);
        pos.set([p.x, p.y, p.z], k * 3);
        if (tex) {
          // glTF-Texturen: uv (0,0) ist oben links
          const x = Math.min(tex.w - 1, Math.max(0, Math.floor((uv.x % 1) * tex.w)));
          const y = Math.min(tex.h - 1, Math.max(0, Math.floor((uv.y % 1) * tex.h)));
          const i = (y * tex.w + x) * 4;
          srgbToLinear(tex.data[i], tex.data[i + 1], tex.data[i + 2], col, k * 3);
          col[k * 3] *= base.r;
          col[k * 3 + 1] *= base.g;
          col[k * 3 + 2] *= base.b;
        } else {
          col.set([base.r, base.g, base.b], k * 3);
        }
      }
    });
    geo.attributes.aMesh.needsUpdate = true;
    geo.attributes.aColMesh.needsUpdate = true;
  }

  // Wo ist vorn? Ausgangspunkt ist die längere waagrechte Achse des Modells.
  // - Vierbeiner: das Ende, an dem der höchste Teil sitzt (Kopf und Hals, Geweih).
  // - Schwimmer: das dickere Ende (Kopf); Schwanzflossen sind in einer Richtung flach.
  // - Menschen und Vögel mit ausgebreiteten Flügeln: die lange Achse sind Schultern bzw. Flügel,
  //   vorn ist quer dazu, zur Bildseite hin (das Bildmodell zeigt die Vorderseite nach +z).
  // Bei Gegenständen spielt die Richtung keine Rolle.
  #findForward() {
    const pos = this.points.geometry.attributes.aMesh.array;
    const axis = this.u.uAxis.value;
    const half = this.u.uHalf.value;
    const lenA = Math.max(axis.x ? half.x : half.z, 1e-3);
    const along = (i) => pos[i * 3] * axis.x + pos[i * 3 + 2] * axis.y;
    const acrossOf = (i) => -pos[i * 3] * axis.y + pos[i * 3 + 2] * axis.x;
    let sum = 0, n = 0;
    for (let i = 0; i < COUNT; i++) {
      if (pos[i * 3 + 1] > half.y * 0.4) {
        sum += along(i);
        n++;
      }
    }
    let sign = n && sum / n < 0 ? -1 : 1;
    const symmetric = n > 0 && Math.abs(sum / n) / lenA < 0.12; // beide Enden gleich hoch: Flügel oder Arme
    if (this.body === "humanoid" || (this.body === "bird" && symmetric)) {
      // quer zur langen Achse, zur Vorderseite des Bildes (+z, sonst +x)
      if (axis.x) this.forward.set(0, 1);
      else this.forward.set(1, 0);
    } else {
      if (this.body === "aquatic") sign = this.#thickerEnd(along, acrossOf, lenA);
      this.forward.set(axis.x * sign, axis.y * sign);
    }
    this.u.uFwd.value.copy(this.forward);
  }

  // Welches Ende der Längsachse ist dicker? Dicke = kleinere der beiden Streuungen (quer und senkrecht):
  // ein Kopf ist in beide Richtungen dick, eine Schwanzflosse in einer Richtung flach.
  #thickerEnd(along, acrossOf, lenA) {
    const pos = this.points.geometry.attributes.aMesh.array;
    const st = [[0, 0, 0, 0, 0], [0, 0, 0, 0, 0]]; // je Ende: n, Σquer, Σquer², Σy, Σy²
    for (let i = 0; i < COUNT; i++) {
      const a = along(i) / lenA;
      if (Math.abs(a) < 0.55) continue;
      const e = st[a > 0 ? 0 : 1], c = acrossOf(i), y = pos[i * 3 + 1];
      e[0]++; e[1] += c; e[2] += c * c; e[3] += y; e[4] += y * y;
    }
    const thick = ([k, c, cc, y, yy]) => {
      if (k < 20) return 0;
      const sc = Math.sqrt(Math.max(0, cc / k - (c / k) ** 2)), sy = Math.sqrt(Math.max(0, yy / k - (y / k) ** 2));
      return Math.min(sc, sy);
    };
    return thick(st[0]) >= thick(st[1]) ? 1 : -1;
  }

  // Festes Modell für die Momente des Verdichtens: nutzt dieselbe Verformung wie die Partikel
  #prepareSolid(solid, meshes) {
    this.rim = {
      uRim: { value: this.pal.b.clone().lerp(this.pal.a, 0.3) },
      uRimStr: { value: 0.9 + this.intensity * 0.8 },
      uFill: { value: 0.14 },
      uFade: this.u.uFade,
    };
    const shared = {
      uTime: this.u.uTime, uSeed: this.u.uSeed, uDeform: this.u.uDeform, uHalf: this.u.uHalf,
      uFwd: this.u.uFwd, uMove: this.u.uMove, uTurn: this.u.uTurn, uGait: this.u.uGait,
      uFlap: this.u.uFlap, uFluke: this.u.uFluke, uTremble: this.u.uTremble, uLive: this.u.uLive,
    };
    for (const m of meshes) {
      const mats = (Array.isArray(m.material) ? m.material : [m.material]).map((orig) => {
        const mat = orig.clone();
        mat.transparent = true;
        mat.opacity = 0;
        mat.onBeforeCompile = (shader) => {
          Object.assign(shader.uniforms, shared, this.rim);
          shader.vertexShader = DEFORM_GLSL + shader.vertexShader.replace(
            "#include <begin_vertex>",
            "vec3 transformed = deform(vec3(position));",
          );
          // Randlicht in der Gefühlsfarbe und ein wenig Eigenleuchten der Textur:
          // so bleiben auch dunkle Modelle in nächtlichen Szenen als Gestalt lesbar
          if (shader.fragmentShader.includes("vViewPosition") && shader.fragmentShader.includes("#include <opaque_fragment>")) {
            shader.fragmentShader = "uniform vec3 uRim;\nuniform float uRimStr, uFill, uFade;\n" + shader.fragmentShader.replace(
              "#include <opaque_fragment>",
              `{
                float fr = pow(1.0 - abs(dot(normalize(normal), normalize(vViewPosition))), 2.5);
                outgoingLight += uRim * fr * uRimStr + diffuseColor.rgb * uFill;
                outgoingLight = mix(outgoingLight, vec3(dot(outgoingLight, vec3(0.299, 0.587, 0.114))), smoothstep(0.0, 0.6, uFade));
              }
              #include <opaque_fragment>`,
            );
          }
        };
        return mat;
      });
      m.material = Array.isArray(m.material) ? mats : mats[0];
    }
    solid.visible = false;
    this.solid = solid;
    this.solidMats = meshes.flatMap((m) => (Array.isArray(m.material) ? m.material : [m.material]));
    this.group.add(solid);
  }

  // Zufällige Dauer aus [min, max] der Gefühlspalette
  #span([min, max]) {
    return min + Math.random() * (max - min);
  }

  // quiet: ohne Klang (z. B. beim Neuaufbau der Welt nach einem Verbindungsabbruch)
  // forgotten: vergessen, der Staub weht nach oben; sonst sinken die Partikel zu Boden
  remove(quiet = false, forgotten = false) {
    if (!this.dying && !quiet) events.emit("forget", this);
    this.dying = true;
    this.want.die = 1;
    if (forgotten) this.u.uRise.value = 1;
    this.want.condense = 0;
  }

  // Vergessen in Zeitlupe: Farbe, dann Schärfe, am Ende Staub. Wird es wieder erwähnt, kehrt alles in Sekunden zurück.
  #forgetting(dt, ease) {
    const f = this.u.uFade;
    if (this.dying) {
      if (this.u.uRise.value) f.value = ease(f.value, 1, 0.8);
    } else if (this.fading && !this.next) {
      f.value += (1 - f.value) * Math.min(1, dt / Math.max(this.fading.left, dt));
      this.fading.left -= dt;
      if (f.value > 0.35) this.want.condense = 0; // so fest wird die Erinnerung nicht mehr
    } else f.value = ease(f.value, 0, this.next ? 2.2 : 0.7);
  }

  // Gibt false zurück, sobald das Objekt vollständig verschwunden ist
  // dream: Traumzeit für alle Bewegungen; dt und t bleiben die echte Zeit für Entstehen, Festwerden und Vergessen
  update(dt, t, fogDensity, dream = { dt, t }) {
    const u = this.u;
    const ease = (cur, want, speed) => cur + (want - cur) * (1 - Math.exp(-dt * speed));
    this.now = t;
    u.uTime.value = dream.t;
    u.uFogDensity.value = fogDensity;

    // Gelegentliches Verdichten zum festen Modell, sobald die Partikel auf der Oberfläche liegen
    if (this.solid && !this.dying && !this.next) {
      if (this.want.condense === 0 && u.uFade.value < 0.3 && t > this.meshReadyAt + this.nextCondense) {
        this.want.condense = 1;
        this.condenseUntil = t + this.#span(this.pal.solid);
        if (this.fresh) this.freshUntil = Math.min(this.freshUntil, t + 8);
        events.emit("condense", this);
      } else if (this.want.condense === 1 && t > this.condenseUntil) {
        this.want.condense = 0;
        events.emit("dissolve", this);
        this.meshReadyAt = t;
        this.nextCondense = this.#span(this.pal.loose);
      }
    }

    this.bornAt ??= t;
    if (this.fresh && (t > this.freshUntil || t - this.bornAt > 75 || this.dying)) this.fresh = false;

    u.uAppear.value = ease(u.uAppear.value, this.want.appear, 0.45);
    u.uImage.value = ease(u.uImage.value, this.want.image, 0.5);
    u.uMesh.value = ease(u.uMesh.value, this.want.mesh, 0.35);
    u.uCondense.value = ease(u.uCondense.value, this.want.condense, this.next ? 3 : this.pal.snap);
    u.uLive.value = ease(u.uLive.value, this.next ? 0 : 1, this.next ? 2.2 : 0.8);
    // Bis das neue Bild da ist, löst sich die alte Gestalt nur halb auf; dann fließt alles in die neue
    if (this.want.image || this.want.mesh || t - this.bornAt > 12) this.want.morph = 1;
    u.uMorph.value = ease(u.uMorph.value, this.want.morph, 0.5);
    u.uDie.value = ease(u.uDie.value, this.want.die, u.uRise.value ? 0.25 : 0.35);
    this.#forgetting(dt, ease);

    if (this.solid) {
      const o = u.uCondense.value * (1 - u.uDie.value);
      this.solid.visible = o > 0.01;
      for (const m of this.solidMats) {
        m.opacity = o * (1 - 0.45 * this.voice.whisper); // Geflüstertes bleibt auch fest durchscheinend
        m.depthWrite = m.opacity > 0.6;
      }
    }

    this.aloft = Math.max(0, Math.min(1, this.aloft + (this.floating ? dt : -dt) / TAKES));
    this.#place(dream.dt, dream.t);

    if (this.dying && u.uDie.value > 0.98) {
      this.dispose();
      return false;
    }
    return true;
  }

  // Weicher Schatten auf dem Boden: [x, z, Radius, Stärke]. Je höher das Objekt schwebt, desto größer und blasser.
  shadow() {
    const u = this.u, p = this.group.position, half = u.uHalf.value;
    const lift = Math.max(0, p.y - half.y);
    const body = 0.25 + 0.35 * u.uMesh.value + 0.4 * u.uCondense.value;
    const s = body * u.uAppear.value * (1 - u.uDie.value) * (1 - 0.6 * u.uFade.value) * Math.exp(-lift * 0.35);
    const r = Math.max(half.x, half.z) * 1.3 + lift * 0.15;
    if (!this.oldShadow) return [p.x, p.z, r, s];
    const k = u.uMorph.value, old = this.oldShadow; // Verwandlung: der Schatten geht weich über
    return [p.x, p.z, old[2] + (r - old[2]) * k, old[3] + (s - old[3]) * k];
  }

  // Halbe Höhe des Objekts: vor dem Modell geschätzt, danach exakt
  #halfY() {
    return this.u.uHalf.value.y;
  }

  // Grundhöhe: auf dem Boden, auf einem anderen Objekt oder an der vom Server gewählten Höhe
  #baseY(p) {
    const under = this.standsOn && this.lookup(this.standsOn);
    if (under && !under.dying) {
      const up = under.group.position;
      p.x = up.x;
      p.z = up.z;
      return up.y + under.#halfY() + this.#halfY();
    }
    return this.placement === "ground" ? this.#halfY() : this.home.y;
  }

  // Bahn durch den Raum zu einer Zeit; Bewegungen mit Richtung liefern auch eine Laufrichtung
  #path(time, out) {
    const h = this.home, s = this.seed;
    const ground = this.placement === "ground";
    if (this.orbit && ["walk", "swim", "fly", "float", "drift", "pulse", "spin"].includes(this.motion)) {
      // um einen Bezugspunkt herum, mit einer Geschwindigkeit, die zur Bewegungsart passt
      const speed = { walk: 0.7, swim: 0.9, fly: 1.4 }[this.motion] ?? 0.6;
      const c = this.orbit.center, r = this.orbit.radius;
      const a0 = this.orbitAnchor && this.lookup(this.orbitAnchor);
      if (a0 && !a0.dying) c.set(a0.group.position.x, c.y, a0.group.position.z); // kreist um die jetzige Stelle
      const a = (time * speed) / r + s;
      out.set(c.x + Math.cos(a) * r, ground ? 0 : c.y + Math.sin(time * 0.5 + s) * 0.3, c.z + Math.sin(a) * r);
      return true;
    }
    switch (this.motion) {
      case "walk":
        // schreitet in weiten Schleifen über den Boden, ca. ein halber Meter pro Sekunde
        out.set(h.x + Math.sin(time * 0.17 + s) * 3.2, 0, h.z + Math.sin(time * 0.23 + s * 1.3) * 2.2);
        return true;
      case "swim":
        out.set(h.x + Math.sin(time * 0.15 + s) * 3.0, h.y + Math.sin(time * 0.5 + s) * 0.4, h.z + Math.sin(time * 0.21 + s * 1.7) * 2.2);
        return true;
      case "fly": {
        const a = time * 0.25 + s;
        out.set(h.x + Math.cos(a) * 4.5, h.y + Math.sin(time * 0.4 + s) * 0.8, h.z + Math.sin(a) * 3.0);
        return true;
      }
      case "float":
        out.set(h.x, h.y + Math.sin(time * 0.6 + s) * 0.25, h.z);
        return false;
      case "drift":
        out.set(h.x + Math.sin(time * 0.07 + s) * 2.0, h.y + Math.sin(time * 0.3 + s) * 0.3, h.z + Math.cos(time * 0.05 + s) * 2.0);
        return false;
      case "pulse":
        out.set(h.x, h.y + Math.sin(time * 0.25 + s) * 0.6, h.z);
        return false;
      default:
        out.copy(h);
        return false;
    }
  }

  // Um so viel steht es gerade höher als sonst, auch durch das, worauf es steht
  raised() {
    const under = this.standsOn && this.lookup(this.standsOn);
    return this.lift + (under && !under.dying ? under.raised() : 0);
  }

  // Wie schwerelos es gerade ist, 0..1: weil alles schwebt oder nur es selbst
  #weightless() {
    return Math.max(soft(this.aloft), this.standsOn ? 0 : weightless(this.late));
  }

  // "Alles schwebte": hebt ab, treibt ein wenig und neigt sich langsam. Was auf etwas steht, wird mitgetragen.
  #float(dt, t, target) {
    const w = this.#weightless() * this.u.uAppear.value ** 2;
    this.lift = w * (1.2 + (this.placement === "ground" ? 0.7 * this.late : 0) + 0.25 * Math.sin(t * 0.3 + this.seed));
    target.y += this.lift;
    const carries = [...DreamObject.all()].some((o) => o.standsOn === this.id);
    const lean = this.standsOn || carries ? 0 : w * 0.16 * Math.sin(t * 0.17 + this.seed * 1.7);
    this.lean += (lean - this.lean) * (1 - Math.exp(-dt * 0.8));
    if (this.roam || this.orbit || this.standsOn || this.motion === "spin") return;
    target.x += w * 0.3 * Math.sin(t * 0.13 + this.seed);
    target.z += w * 0.3 * Math.sin(t * 0.11 + this.seed * 2.3);
    if (this.meshTime !== null) this.yaw += dt * w * (this.late < 0.5 ? 0.06 : -0.06);
  }

  // Bewegung durch den Raum. Vor dem 3D-Modell steht die Erscheinung an ihrem Platz und schaut zum Publikum;
  // danach geht sie über einige Sekunden weich in ihre Bahn über, ohne Sprung und ohne plötzliches Drehen.
  #place(dt, t) {
    const g = this.group, p = g.position;
    const target = (this._tgt ??= new THREE.Vector3());
    const ahead = (this._ahead ??= new THREE.Vector3());
    const ramp = this.meshTime === null ? 0 : Math.min(1, (this.u.uTime.value - this.meshTime) / 6);
    let yawWant;

    if (this.meshTime === null || this.motion === "fall") {
      target.copy(this.home);
      target.y = this.home.y + Math.sin(t * 0.5 + this.seed) * 0.15;
      yawWant = Math.atan2(this.camera.position.x - p.x, this.camera.position.z - p.z);
      if (this.meshTime !== null) {
        // fallen: sinkt durch den Raum und taucht oben wieder auf
        this.home.y -= dt * 0.25 * (1 - this.#weightless()); // schwebt alles, fällt auch nichts mehr
        if (this.home.y < -1) this.home.y = 9;
        target.y = this.home.y;
      }
    } else if (this.#roams()) {
      yawWant = this.#wander(dt, t, target);
    } else {
      const directed = this.#path(t, target);
      if (directed) {
        this.#path(t + 0.25, ahead);
        const vx = ahead.x - target.x, vz = ahead.z - target.z;
        if (vx * vx + vz * vz > 1e-6) yawWant = Math.atan2(vx, vz) - Math.atan2(this.forward.x, this.forward.y);
        // Kreisbahnen und andere Wege weichen der Kamera aus, statt durch sie hindurchzuziehen
        if (!this.standsOn) {
          const cam = this.camera.position, cx = target.x - cam.x, cz = target.z - cam.z, cd = Math.hypot(cx, cz);
          const clear = CAM_CLEAR + this.size * 0.5;
          if (cd > 0.001 && cd < clear) { target.x = cam.x + (cx / cd) * clear; target.z = cam.z + (cz / cd) * clear; }
        }
        if (this.orbit) this.#dodge(dt, target);
      }
      if (this.motion === "spin") yawWant = this.yaw + dt * 0.5;
    }

    const groundish = (this.placement === "ground" && this.motion !== "fly") || this.standsOn;
    if (groundish) {
      target.y = this.#baseY(target);
    }
    this.#float(dt, t, target);

    // hält es vor einer Verwandlung inne, bleibt auch der Körper stehen, nicht nur die Beine
    const k = (1 - Math.exp(-dt * (0.6 + ramp * 3.5))) * (this.next ? this.u.uLive.value : 1);
    const y0 = p.y;
    p.lerp(target, this.standsOn ? 1 : k);
    if (this.standsOn) p.y = y0 + (target.y - y0) * k; // ändert das Darunter seine Höhe, sinkt oder steigt es weich mit

    if (yawWant !== undefined) {
      let d = yawWant - this.yaw;
      d = Math.atan2(Math.sin(d), Math.cos(d)); // kürzester Weg
      let step = d * (1 - Math.exp(-dt * (0.5 + ramp * 1.5)));
      // Wandernde drehen gemächlich, wie ein großes Tier, nicht wie eine Wetterfahne
      if (this.roam) step = Math.max(-0.7 * dt, Math.min(0.7 * dt, step));
      this.yaw += step;
    }
    g.rotation.y = this.yaw;
    if (this.motion !== "fly" || ramp === 0) g.rotation.z = 0;
    else if (this.roam) g.rotation.z = this.roam.bank * ramp; // in die Kurve legen
    else g.rotation.z = Math.sin(t * 0.4 + this.seed) * 0.15 * ramp;
    g.rotation.z += this.lean;
    this.#body(dt);
  }

  // Liegen sich zwei Körper im Weg (gleiche Höhe, zu nah)? Gibt die Überlappung 0..1 zurück
  #overlap(o, away, padStill, padMove) {
    if (o === this || o.dying || !o.group) return 0;
    const still = !o.roam && !o.orbit;
    const dy = o.group.position.y - this.group.position.y;
    if (Math.abs(dy) > this.#halfY() + o.#halfY() + 0.4) return 0; // drüber oder drunter: kein Hindernis
    const d = away.length();
    const min = (this.size + o.size) * (still ? 0.6 : 0.5) + (still ? padStill : padMove);
    return d > 0.001 && d < min ? 1 - d / min : 0;
  }

  // Kreisbahn: anderen sanft ausweichen, ohne die Bahn zu verlassen. Am Boden nach außen oder innen,
  // in der Luft zusätzlich etwas nach oben oder unten; die Ausweichbewegung baut sich weich auf und ab.
  #dodge(dt, target) {
    const want = (this._dodgeWant ??= new THREE.Vector3()).set(0, 0, 0);
    const dodge = (this._dodge ??= new THREE.Vector3());
    const away = (this._away ??= new THREE.Vector3());
    const ground = this.placement === "ground";
    for (const o of DreamObject.all()) {
      if (o.id === this.orbitAnchor) continue; // um den Anker herum ist die Bahn schon richtig
      away.subVectors(target, o.group?.position ?? target).setY(0);
      const k = this.#overlap(o, away, 1.0, 0.6);
      if (!k) continue;
      const d = away.length(), push = (this.size + o.size) * 0.5 * k;
      want.x += (away.x / d) * push;
      want.z += (away.z / d) * push;
      if (!ground) want.y += (this.group.position.y >= o.group.position.y ? 1 : -1) * push * 0.6;
    }
    dodge.lerp(want, 1 - Math.exp(-dt * 1.5));
    target.add(dodge);
    if (!ground) target.y = Math.max(this.#halfY() + 0.3, target.y);
  }

  // Die echte Bewegung für den Shader: Tempo, Kurve, Schritt- und Flügelphase
  #body(dt) {
    if (dt <= 0) return;
    const u = this.u, p = this.group.position;
    const last = (this._lastPos ??= p.clone());
    const v = Math.hypot(p.x - last.x, p.z - last.z) / dt;
    (this.velXZ ??= { x: 0, z: 0 });
    this.velXZ.x += ((p.x - last.x) / dt - this.velXZ.x) * Math.min(1, dt * 3);
    this.velXZ.z += ((p.z - last.z) / dt - this.velXZ.z) * Math.min(1, dt * 3);
    // Spur der letzten Meter: Herdentiere laufen darin hinterher
    const tr = (this.trail ??= []), tl = tr[tr.length - 1];
    if (!tl || Math.hypot(p.x - tl.x, p.z - tl.z) > 0.25) {
      tr.push({ x: p.x, z: p.z });
      if (tr.length > 80) tr.shift();
    }
    last.copy(p);
    const lastYaw = this._lastYaw ?? this.yaw;
    const turnRate = (this.yaw - lastYaw) / dt;
    this._lastYaw = this.yaw;

    const ref = (WANDER[this.motion]?.speed ?? 0.5) * Math.min(1.25, Math.sqrt(this.size / 1.6)) * this.pace;
    const k = 1 - Math.exp(-dt * 2.5);
    u.uMove.value += (Math.min(1, v / ref) - u.uMove.value) * k;
    u.uTurn.value += (Math.max(-1, Math.min(1, turnRate / 0.5)) - u.uTurn.value) * k;

    // Schritte/Schwanzschläge passen zum Weg: große Körper machen längere, langsamere Schritte.
    // Schwimmer schlagen auch im Stehen leicht weiter.
    const tempo = Math.min(1.3, Math.max(0.8, this.pal.speed));
    const idle = this.body === "aquatic" ? 0.25 : 0;
    const cycles = (v / (0.55 * this.size) + idle) * tempo;
    u.uGait.value = (u.uGait.value + dt * 2 * Math.PI * cycles) % (2 * Math.PI * 1000);

    // Flügel: zwei, drei Schläge, dann ein Stück gleiten (Flügel leicht oben); im Sitzen angelegt
    if (this.body === "bird") {
      const f = (this._flap ??= { ph: 0, glideUntil: 0, beats: 0, t: 0 });
      f.t += dt;
      const flying = this.motion === "fly" && this.meshTime !== null;
      let want = 0;
      if (flying) {
        if (f.t < f.glideUntil) want = 0.25;
        else {
          const before = f.ph;
          f.ph += dt * 2 * Math.PI * (2.4 / Math.sqrt(this.size)) * tempo;
          if (Math.floor(f.ph / (2 * Math.PI)) > Math.floor(before / (2 * Math.PI)) && ++f.beats >= 2 + Math.floor(Math.random() * 2)) {
            f.beats = 0;
            f.glideUntil = f.t + 1.2 + Math.random() * 1.5;
          }
          want = Math.sin(f.ph);
        }
      }
      u.uFlap.value += (want - u.uFlap.value) * (1 - Math.exp(-dt * 12));
    }
  }

  // Frei im Raum unterwegs: alles, was läuft, schwimmt, fliegt oder treibt, solange es nicht kreist oder auf etwas steht
  #roams() {
    return (WANDER[this.motion] || (this.behavior && this.#bodyMotion())) && !this.orbit && !this.standsOn;
  }

  // Wie sich dieses Wesen fortbewegt, wenn es handeln soll, aber bisher stillstand
  #bodyMotion() {
    return { quadruped: "walk", humanoid: "walk", bird: "fly", aquatic: "swim" }[this.body] ?? null;
  }

  // Ruhiges Wandern von Ziel zu Ziel mit weichen Kurven. Weicht anderen Objekten aus und bleibt im Raum.
  // Läufer und Schwimmer halten an Zielen manchmal inne und wenden sich dem Publikum zu.
  // Schreibt die Stelle in out und gibt die gewünschte Drehung zurück (oder undefined: Drehung bleibt).
  #wander(dt, t, out) {
    const m = WANDER[this.motion] ?? WANDER[this.#bodyMotion()];
    const base = m.speed * Math.min(1.25, Math.sqrt(this.size / 1.6)) * this.pace * (1 - 0.5 * this.u.uFade.value) * (1 - 0.5 * this.#weightless()); // Große etwas schneller, aber nie hastig
    let speed = base;
    const w = (this.roam ??= {
      pos: this.group.position.clone().setY(this.group.position.y - this.lift), vel: new THREE.Vector3(), goal: new THREE.Vector3(),
      want: new THREE.Vector3(), away: new THREE.Vector3(), pauseUntil: 0, look: 0, heading: null, bank: 0,
      stopHere: false, stuck: 0,
    });
    if (w.goal.lengthSq() === 0) this.#pickGoal(w, m);

    const pos = w.pos, want = w.want.set(0, 0, 0);
    // Reaktionen auf andere (jagen, folgen, fliehen, Schwarm, Neugier): ein Leitpunkt ersetzt das eigene Ziel,
    // Fliehen schiebt zusätzlich weg, und in Aufregung wird es schneller und wendiger
    const soc = this.#social(w, t, base, pos);
    w.soc = soc; // zum Nachsehen im Debug
    speed = base * soc.boost;
    if (soc.calm === false) w.pauseUntil = Math.min(w.pauseUntil, t); // wer flieht oder jagt, posiert nicht
    if (soc.look !== null && t >= w.pauseUntil) { w.pauseUntil = t + 2.5; w.look = soc.look; } // Neugier: kurz hinschauen
    const pausing = t < w.pauseUntil;
    if (soc.lead && !pausing) {
      const dx = soc.lead.x - pos.x, dz = soc.lead.z - pos.z, dist = Math.hypot(dx, dz);
      if (soc.align !== null && dist < 3) {
        // in der Formation angekommen: mitlaufen wie das Vorbild, nur leicht zur eigenen Lücke korrigieren,
        // statt um den Punkt zu kreisen
        const s2 = soc.alignSpeed;
        want.set(Math.sin(soc.align) * s2 + dx * 0.12, 0, Math.cos(soc.align) * s2 + dz * 0.12);
      } else {
        // am Leitpunkt sanft ankommen, sonst mit dem gewünschten Tempo hin
        const v = speed * Math.min(1, dist / (soc.arrive ?? 2.5));
        if (dist > 0.05) want.set((dx / dist) * v, 0, (dz / dist) * v);
      }
      w.goal.x = soc.lead.x; w.goal.z = soc.lead.z;
      w.best = Infinity;
    } else if (!pausing) {
      const dx = w.goal.x - pos.x, dz = w.goal.z - pos.z, dist = Math.hypot(dx, dz);
      // Kommt es dem Ziel nicht mehr näher (umkreist es, weil der Wendekreis zu groß ist)? Dann ein neues Ziel
      if (dist < (w.best ?? Infinity) - 0.5) { w.best = dist; w.bestAt = t; }
      else if (t - (w.bestAt ?? t) > 8) { w.best = Infinity; w.bestAt = t; w.stopHere = false; this.#pickGoal(w, m, true); }
      if (w.stopHere && dist < 1.8) {
        // Innehalten und zum Publikum schauen (Dreiviertelansicht), aber nur, wenn die Kamera ungefähr vorn liegt:
        // ein Tier dreht sich nicht um 180°, nur um zu posieren. Danach nicht der fahrenden Kamera nachdrehen.
        const c = this.camera.position, camDir = Math.atan2(c.x - pos.x, c.z - pos.z);
        const off = wrapAngle(camDir - (w.dir ?? camDir));
        if (Math.abs(off) < 1.9) {
          w.pauseUntil = t + 4 + Math.random() * 3;
          w.look = camDir - Math.sign(off || 1) * 0.45; // zur Seite, auf der es schon fast hinschaut
        }
        this.#pickGoal(w, m);
      } else if (!w.stopHere && dist < 2.5) {
        this.#pickGoal(w, m); // ohne Halt schon vorher das nächste Ziel: fließende Bahn statt Wenden auf der Stelle
      } else {
        const v = w.stopHere ? speed * Math.min(1, dist / 2.5) : speed; // nur vor einem Halt langsamer werden
        want.set((dx / dist) * v, 0, (dz / dist) * v);
      }
    }

    if (soc.push) want.add(soc.push);

    // anderen ausweichen
    for (const o of DreamObject.all()) {
      if (o === this || o.dying) continue;
      const away = w.away.subVectors(pos, o.group.position).setY(0);
      // Stehendes (Baum, Haus) großzügig umgehen; anderen Bewegten reicht etwas Platz.
      // Was deutlich höher oder tiefer ist (die Eule über dem Pferd), ist kein Hindernis.
      const still = !o.roam && !o.orbit;
      const k = this.#overlap(o, away, 1.4, 0.9);
      if (k) want.addScaledVector(away, (speed * (still ? 2.5 : 1.6) * k) / away.length());
    }
    // im Raum bleiben, weg von der Kamerabahn
    const radial = Math.hypot(pos.x, pos.z), limit = ROAM - this.size * 0.5;
    if (radial > limit) {
      want.x -= (pos.x / radial) * speed * (radial - limit);
      want.z -= (pos.z / radial) * speed * (radial - limit);
    }
    // der Kamera nicht vor die Nase laufen
    const cam = this.camera.position, cx = pos.x - cam.x, cz = pos.z - cam.z, cd = Math.hypot(cx, cz);
    const clear = CAM_CLEAR + this.size * 0.5;
    if (cd > 0.001 && cd < clear) want.add(w.away.set(cx, 0, cz).multiplyScalar((speed * 2 * (1 - cd / clear)) / cd));

    const fwd = Math.atan2(this.forward.x, this.forward.y);
    if (m.heading) {
      // Wie ein Tier: Die Blickrichtung dreht sich nur mit begrenzter Geschwindigkeit, gelaufen wird immer nach vorn.
      // So entstehen Bögen statt Seitwärtsrutschen oder Hin-und-her-Pendeln. Vor einer scharfen Wende wird es langsamer.
      w.dir ??= this.yaw + fwd;
      w.spd ??= 0;
      const wl = Math.hypot(want.x, want.z);
      const goalDir = pausing ? w.look : wl > speed * 0.05 ? Math.atan2(want.x, want.z) : w.dir;
      const diff = wrapAngle(goalDir - w.dir);
      const turnMax = m.turn * soc.agile * dt;
      const turn = Math.max(-turnMax, Math.min(turnMax, diff));
      w.dir = wrapAngle(w.dir + turn);
      w.bank += (Math.max(-0.35, Math.min(0.35, (-turn / Math.max(dt, 1e-3)) * 0.9)) - w.bank) * Math.min(1, dt * 1.5);
      const desired = pausing ? 0 : Math.min(wl, speed * 1.3) * (0.25 + 0.75 * Math.max(0, Math.cos(diff)));
      w.spd += (desired - w.spd) * Math.min(1, dt * m.agility * 1.5);
      w.vel.x = Math.sin(w.dir) * w.spd;
      w.vel.z = Math.cos(w.dir) * w.spd;
    } else {
      // Treibendes: Geschwindigkeit ändert sich nur langsam, dadurch weiche Bögen
      const steer = want.sub(w.vel).setY(0);
      const maxStep = speed * m.agility * dt;
      if (steer.length() > maxStep) steer.setLength(maxStep);
      w.vel.add(steer);
    }
    w.vel.y += ((w.goal.y - pos.y) * 0.15 - w.vel.y) * Math.min(1, dt * 0.8);
    pos.addScaledVector(w.vel, dt);
    // Festgefahren zwischen Ausweichen und Ziel? Nach ein paar Sekunden ein anderes Ziel suchen
    if (!pausing && Math.hypot(w.vel.x, w.vel.z) < speed * 0.2) {
      if ((w.stuck += dt) > 3) { w.stuck = 0; w.stopHere = false; this.#pickGoal(w, m, true); }
    } else w.stuck = 0;
    out.copy(pos);
    out.y += Math.sin(t * 0.5 + this.seed) * (this.motion === "walk" ? 0 : 0.12);

    if (!m.heading) return pausing ? w.look - fwd : undefined;
    return w.dir - fwd;
  }

  // Wie reagiert dieses Wesen gerade auf andere? Ausdrücklich (der Traum sagt "jagte", "folgte", "floh")
  // oder von selbst: kleine Tiere weichen großen, bewegten Dingen aus, Gleiche ziehen gemeinsam,
  // und Neues in der Nähe wird kurz angeschaut. Alles traumhaft langsam: Jäger holen nie ein.
  // Ergebnis: lead (Leitpunkt statt eigenem Ziel), push (zusätzlich weg), boost (Tempo), agile (Wendigkeit),
  // look (kurz hinschauen), calm (false: nicht innehalten).
  #social(w, t, speed, pos) {
    const r = { lead: null, push: null, boost: 1, agile: 1, look: null, calm: true, arrive: 2.5, align: null, alignSpeed: 0 };
    const animal = this.body !== "object" && this.body !== "plant";
    const cam = this.camera.position;
    const alive = (o) => o && !o.dying && o.group;
    const posOf = (id) => {
      if (id === "viewer") return { x: cam.x, z: cam.z, vx: 0, vz: 0, size: 1.6, viewer: true };
      const o = this.lookup(id);
      if (!alive(o)) return null;
      return { x: o.group.position.x, z: o.group.position.z, vx: o.velXZ?.x ?? 0, vz: o.velXZ?.z ?? 0, size: o.size };
    };

    // 1. Was der Traum ausdrücklich sagt
    const b = this.behavior;
    const tg = b && posOf(b.target_id);
    if (b && !tg) this.behavior = null; // Ziel ist vergangen
    if (tg) {
      const dx = tg.x - pos.x, dz = tg.z - pos.z, d = Math.hypot(dx, dz) || 0.001;
      const gap = (this.size + tg.size) * 0.5 + 1.0;
      if (b.kind === "follow") {
        // dicht hinter dem Ziel her; bei "mir" an der Seite der Kamera, ein Stück in die Welt hinein
        let fx, fz;
        if (tg.viewer) {
          const cd = Math.hypot(cam.x, cam.z) || 1, ix = -cam.x / cd, iz = -cam.z / cd;
          fx = cam.x + ix * (CAM_CLEAR + 3) - iz * 2.5;
          fz = cam.z + iz * (CAM_CLEAR + 3) + ix * 2.5;
        } else {
          const ts = Math.hypot(tg.vx, tg.vz);
          const hx = ts > 0.05 ? tg.vx / ts : -dx / d, hz = ts > 0.05 ? tg.vz / ts : -dz / d;
          fx = tg.x - hx * gap; fz = tg.z - hz * gap;
          if (ts > 0.05) { r.align = Math.atan2(hx, hz); r.alignSpeed = ts; }
        }
        r.lead = { x: fx, z: fz };
        r.boost = Math.min(1.6, Math.max(0.8, Math.hypot(fx - pos.x, fz - pos.z) / 3));
        r.arrive = 2;
        r.calm = false;
      } else if (b.kind === "chase") {
        // in Schüben: ein paar Sekunden hinterher, dann verschnaufen; kommt nie ganz heran
        const c = (w.chase ??= { on: true, until: t + 8 + Math.random() * 3 });
        if (t > c.until) { c.on = !c.on; c.until = t + (c.on ? 7 + Math.random() * 4 : 4 + Math.random() * 3); }
        if (c.on) {
          const lead = 1.2;
          r.lead = { x: tg.x + tg.vx * lead, z: tg.z + tg.vz * lead };
          r.boost = d > gap + 1 ? 1.55 : 1.0;
          r.arrive = gap;
          r.agile = 1.5;
          r.calm = false;
          if (d < gap) { c.on = false; c.until = t + 4 + Math.random() * 2; } // gerade nicht erwischt
        }
      } else if (b.kind === "flee") {
        const range = (tg.viewer ? CAM_CLEAR + 5 : 5) + (this.size + tg.size) * 0.5;
        if (d < range) {
          const k = 1 - d / range;
          r.push = new THREE.Vector3((-dx / d) * speed * 2.2 * k, 0, (-dz / d) * speed * 2.2 * k);
          r.boost = 1 + 0.6 * k;
          r.agile = 1.6;
          r.calm = false;
          w.stopHere = false;
        }
      }
      if (r.lead || r.push) return r;
    }
    if (!animal) return r;

    // 2. Von selbst: großen, bewegten Dingen ausweichen (Vögel dem Wal, der Fisch dem Pferd)
    for (const o of DreamObject.all()) {
      if (o === this || !alive(o) || o.meshTime === null || o.size < this.size * 2) continue; // nur deutlich Größeren
      const moving = o.roam || o.orbit || Math.hypot(o.velXZ?.x ?? 0, o.velXZ?.z ?? 0) > 0.1;
      if (!moving) continue;
      const dx = o.group.position.x - pos.x, dz = o.group.position.z - pos.z, d = Math.hypot(dx, dz) || 0.001;
      const dy = o.group.position.y - this.group.position.y; // ein Wal hoch über der Wiese stört die Pferde nicht
      const range = 2.5 + (this.size + o.size) * 0.6;
      if (Math.abs(dy) > (this.size + o.size) * 0.5 + 1) continue;
      if (d < range) {
        const k = 1 - d / range;
        (r.push ??= new THREE.Vector3()).add(new THREE.Vector3((-dx / d) * speed * 2 * k, 0, (-dz / d) * speed * 2 * k));
        r.boost = Math.max(r.boost, 1 + 0.35 * k);
        r.agile = 1.3;
        if (k > 0.3) { r.calm = false; w.stopHere = false; }
      }
    }

    // 3. Von selbst: Gleiche ziehen zusammen; das älteste führt, die anderen folgen versetzt dahinter
    // (Ausweichen wirkt dabei weiter, die Herde bleibt trotzdem beisammen)
    {
      const kin = [...DreamObject.all()].filter((o) => alive(o) && o.roam && o.kind === this.kind && o.motion === this.motion && !o.behavior);
      if (kin.length > 1) {
        kin.sort((a, b2) => a.created - b2.created || (a.id < b2.id ? -1 : 1));
        const i = kin.indexOf(this);
        if (i > 0) {
          const lead = kin[0], lp = lead.group.position, ls = Math.hypot(lead.velXZ?.x ?? 0, lead.velXZ?.z ?? 0);
          const hd = lead.roam?.dir ?? Math.atan2(lead.velXZ?.x ?? 0, lead.velXZ?.z ?? 1);
          const back = (this.size + lead.size) * 0.5 + 0.8 + Math.floor((i - 1) / 2) * (this.size + 0.8);
          const side = (i % 2 ? 1 : -1) * (this.size * 0.6 + 0.6);
          // den Platz in der Spur des Leittiers suchen, "back" Meter den Weg zurück; dort auch dessen Richtung
          const trail = lead.trail ?? [];
          let px = lp.x, pz = lp.z, hx = Math.sin(hd), hz = Math.cos(hd), need = back;
          for (let j = trail.length - 1; j >= 0 && need > 0; j--) {
            const sx = px - trail[j].x, sz = pz - trail[j].z, seg = Math.hypot(sx, sz);
            if (seg < 0.01) continue;
            hx = sx / seg; hz = sz / seg;
            const step = Math.min(seg, need);
            px -= hx * step; pz -= hz * step; need -= step;
          }
          if (need > 0) { px -= hx * need; pz -= hz * need; } // Spur noch zu kurz: gerade nach hinten
          r.lead = { x: px - hz * side, z: pz + hx * side };
          r.boost = Math.min(1.4, Math.max(0.7, Math.hypot(r.lead.x - pos.x, r.lead.z - pos.z) / 3 + ls * 0.5));
          r.arrive = 2;
          r.align = Math.atan2(hx, hz);
          r.alignSpeed = ls;
          r.calm = false;
          // hält die Führung inne, bleiben alle stehen, wo sie sind (statt eigene Wege zu gehen)
          if (lead.roam && t < lead.roam.pauseUntil) { r.lead = { x: pos.x, z: pos.z }; r.align = null; }
        }
      }
    }

    // 4. Neugier: entsteht etwas Neues in der Nähe, kurz hinschauen (jedes Neue nur einmal)
    if (r.calm && !r.lead) {
      for (const o of DreamObject.all()) {
        if (o === this || !o.fresh || !alive(o)) continue;
        if ((w.seen ??= new Set()).has(o.id)) continue;
        const dx = o.group.position.x - pos.x, dz = o.group.position.z - pos.z;
        if (Math.hypot(dx, dz) > 9) continue;
        w.seen.add(o.id);
        if (Math.random() < 0.7) r.look = Math.atan2(dx, dz);
        break;
      }
    }
    return r;
  }

  // Nächstes Ziel: einige Meter entfernt, wo noch Platz ist, und möglichst in Laufrichtung,
  // damit Tiere in Bögen weiterziehen statt ständig umzukehren. anyDir: festgefahren, jede Richtung ist recht.
  #pickGoal(w, m = WANDER[this.motion] ?? WANDER[this.#bodyMotion()], anyDir = false) {
    const limit = ROAM - this.size * 0.5;
    const others = DreamObject.all();
    const cam = this.camera.position;
    const hx = w.dir !== undefined ? Math.sin(w.dir) : w.vel.x, hz = w.dir !== undefined ? Math.cos(w.dir) : w.vel.z;
    const hs = Math.hypot(hx, hz);
    let best = null, bestScore = -Infinity;
    const c = new THREE.Vector3();
    for (let i = 0; i < 16; i++) {
      const a = Math.random() * Math.PI * 2, r = Math.sqrt(Math.random()) * limit;
      c.set(Math.cos(a) * r, 0, Math.sin(a) * r);
      const dx = c.x - w.pos.x, dz = c.z - w.pos.z, d = Math.hypot(dx, dz);
      let room = 99, blocked = 0;
      for (const o of others) {
        if (o === this || o.dying) continue;
        const op = o.group.position, need = (this.size + o.size) * 0.55;
        room = Math.min(room, Math.hypot(c.x - op.x, c.z - op.z));
        if (Math.hypot(c.x - op.x, c.z - op.z) < need) blocked += 6; // Ziel in einem anderen Objekt
        // Weg führt mitten durch etwas Stehendes (Baum, Haus, Klavier)?
        if (!o.roam && d > 0.01) {
          const u = Math.max(0, Math.min(1, ((op.x - w.pos.x) * dx + (op.z - w.pos.z) * dz) / (d * d)));
          if (Math.hypot(w.pos.x + dx * u - op.x, w.pos.z + dz * u - op.z) < need) blocked += 3;
        }
      }
      const camGap = Math.hypot(c.x - cam.x, c.z - cam.z);
      // Richtung: 1 geradeaus, -1 zurück
      const ahead = hs > 0.05 && d > 0.01 ? (dx * hx + dz * hz) / (d * hs) : 0;
      const score = Math.min(room, 6) - (d < 4 ? 4 : 0) - Math.max(0, d - 10)
        + (anyDir ? 0 : 5 * ahead) - (camGap < CAM_CLEAR + 2 ? 4 : 0) - blocked;
      if (score > bestScore) { bestScore = score; best = c.clone(); }
    }
    w.stopHere = Math.random() < (m?.pause ?? 0);
    w.best = Infinity;
    const h = this.home.y, rnd = Math.random();
    if (this.motion === "fly") best.y = 2.8 + rnd * 2.4;
    else if (this.motion === "swim") best.y = Math.min(4.5, Math.max(1.2 + this.#halfY(), h + (rnd - 0.5) * 1.6));
    else best.y = h + (rnd - 0.5) * 0.8;
    w.goal.copy(best);
  }
}
