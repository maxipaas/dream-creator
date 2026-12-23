// Verbindet die Darstellung mit dem Traumserver und führt jede Änderung der Welt aus.
import * as THREE from "three";
import { createWorld } from "./scene.js";
import { DreamObject, events } from "./objects.js";
import * as audio from "./audio.js";
import { gap, pick } from "./voices.js";
import { createEar } from "./listen.js";
import { setRule, tick } from "./rules.js";

const world = createWorld(document.body, { onFlash: (delay) => audio.thunder(delay) });

// Klang der Objekte: an der Stelle, an der sie gerade sind
function speak(obj) {
  obj.voiced = true;
  audio.voice(obj, obj.soundUrl).catch((e) => console.warn("Geräusch nicht abspielbar", e));
}
events.emit = (name, obj) => {
  if (name === "appear") audio.appear(obj, obj.emotion);
  else if (name === "condense") {
    audio.condense(obj, obj.emotion, obj.size);
  } else if (name === "dissolve") audio.dissolve(obj);
  else if (name === "forget") audio.forget(obj);
};

// Geräusche der Objekte. Neues meldet sich, sobald seine Gestalt im Schwarm zu erkennen ist;
// danach teilen sich alle die Zeit (voices.js), meist im Bild, manchmal neben oder hinter der Kamera.
const FIRST_GAP = 3; // entsteht mehreres zugleich, melden sie sich nacheinander
let nextVoiceAt = 0, lastVoiceAt = -99, lastVoice = null;
const toObj = new THREE.Vector3();
const camDir = new THREE.Vector3();
function voiceTick(t) {
  if (!audio.running()) return;
  const able = [...objects.values()]
    .filter((o) => o.soundUrl && !o.dying && !o.next && o.u.uFade.value < 0.5) // Verblasstes schweigt
    .sort((a, b) => b.created - a.created);
  const say = (o) => {
    speak(o);
    lastVoice = o;
    lastVoiceAt = t;
    nextVoiceAt = t + gap(able.length);
  };
  const first = able.find((o) => !o.voiced && o.fresh && (o.u.uImage.value > 0.35 || t - o.bornAt > 12));
  if (first && t - lastVoiceAt > FIRST_GAP) return say(first);
  if (t < nextVoiceAt) return;
  world.camera.getWorldDirection(camDir);
  const list = able.filter((o) => o.voiced || !o.fresh).map((o) => {
    toObj.subVectors(o.group.position, world.camera.position);
    const d = toObj.length();
    const seen = d < 24 && toObj.dot(camDir) / d > 0.5; // grob im Bild
    return { o, near: seen ? 1 : d < 16 ? 0.4 : 0 };
  });
  const o = pick(list, lastVoice);
  if (o) say(o);
}

// Browser spielen Ton erst nach einer Berührung oder Taste. In der Installation: einmal klicken,
// oder Chrome mit --autoplay-policy=no-user-gesture-required starten, dann läuft er sofort.
const sound = document.getElementById("sound");
function unlock() {
  if (audio.start()) sound.classList.add("on");
  else setTimeout(() => audio.running() && sound.classList.add("on"), 300);
}
window.addEventListener("pointerdown", unlock);
window.addEventListener("keydown", unlock);
unlock();
const objects = new Map();
DreamObject.all = () => objects.values();
const heard = document.getElementById("heard");
const ear = createEar(document.getElementById("ear"));
const status = document.getElementById("status");
const input = document.getElementById("dreamInput");

// Testmodus: ?debug in der Adresse oder Taste T
if (new URLSearchParams(location.search).has("debug")) document.body.classList.add("debug");
window.addEventListener("keydown", (e) => {
  if ((e.key === "+" || e.key === "-") && document.activeElement !== input) {
    console.log("Lautstärke", audio.volume(e.key === "+" ? 0.05 : -0.05).toFixed(2));
  }
  // Testmodus: R setzt die ganze Welt auf den Ausgangspunkt zurück (auf dem Server, also für alle Bildschirme)
  if (e.key.toLowerCase() === "r" && document.activeElement !== input && document.body.classList.contains("debug")) {
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "reset" }));
    heard.classList.remove("show");
    e.preventDefault();
  }
  if (e.key.toLowerCase() === "t" && document.activeElement !== input) {
    document.body.classList.toggle("debug");
    if (document.body.classList.contains("debug")) setTimeout(() => input.focus(), 0);
    e.preventDefault();
  }
});

let ws;
let heardTimer;

function connect() {
  ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`);
  ws.onopen = () => (status.textContent = "verbunden");
  ws.onclose = () => {
    status.textContent = "Server nicht erreichbar, neuer Versuch …";
    setTimeout(connect, 2000);
  };
  ws.onmessage = (e) => handle(JSON.parse(e.data));
}

const create = (data, quiet = false, from = null) =>
  new DreamObject(data, world.scene, world.camera, (id) => objects.get(id), quiet, from);

function addObject(data, quiet = false) {
  if (!objects.has(data.id)) objects.set(data.id, create(data, quiet));
}

// Eines wird zum anderen: das alte Objekt hält inne und wird dann in frame() vom neuen abgelöst
function morphObject(from, data) {
  const old = objects.get(from);
  if (!old || old.dying) return addObject(data);
  objects.delete(from);
  old.loosen(data);
  objects.set(data.id, old);
  objects.forEach((o) => o.rewire(from, data.id));
}

function handle(msg) {
  switch (msg.type) {
    case "snapshot": {
      // Nach einem Verbindungsabbruch bleibt stehen, was der Server noch kennt; nur Vergangenes geht
      const known = new Set(msg.objects.map((o) => o.id));
      objects.forEach((o, id) => known.has(id) || o.remove(true));
      world.setScene(msg.scene, msg.mood);
      audio.setMood(msg.mood);
      setRule(msg.rule);
      msg.objects.forEach((o) => (objects.has(o.id) ? objects.get(o.id).apply(o) : addObject(o, true)));
      break;
    }
    case "heard":
      ear.accepted(); // der Satz ist angekommen: der Ring leuchtet kurz grün
      audio.swell(); // jemand hat geträumt: der Raum holt tief Luft
      heard.textContent = `„${msg.text}“`;
      heard.classList.add("show");
      clearTimeout(heardTimer);
      heardTimer = setTimeout(() => heard.classList.remove("show"), 7000);
      break;
    case "listening":
      ear.listening(msg.active);
      break;
    case "level":
      ear.level(msg.v);
      break;
    case "scene":
      world.setScene(msg.scene, msg.mood);
      audio.setMood(msg.mood);
      break;
    case "rule":
      setRule(msg.kind);
      break;
    case "object":
      addObject(msg.object);
      break;
    case "morph":
      morphObject(msg.from, { ...msg.object, shift: msg.shift });
      break;
    case "update":
      objects.get(msg.id)?.apply(msg);
      break;
    case "remove":
      objects.get(msg.id)?.remove(false, msg.forgotten);
      break;
  }
}

input.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && input.value.trim() && ws?.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type: "dream", ...typedVoice(input.value.trim()) }));
    input.value = "";
  }
});

const timer = new THREE.Timer();
const focus = new THREE.Vector3();
function frame(now) {
  timer.update(now);
  const dt = Math.min(timer.getDelta(), 0.1);
  const t = timer.getElapsed();
  const dream = tick(dt);
  const fog = world.fogDensity();
  const shadows = [];
  let fresh = 0;
  focus.set(0, 0, 0);
  for (let [id, obj] of objects) {
    if (obj.ready()) objects.set(id, (obj = create(obj.next, false, obj)));
    if (!obj.update(dt, t, fog, dream)) objects.delete(id);
    else {
      shadows.push(obj.shadow());
      if (obj.fresh) {
        focus.add(obj.group.position);
        focus.y -= obj.lift; // schwebt es davon, bleibt der Blick ruhig
        fresh++;
      }
    }
  }
  // Die Kamera schaut auf das, was gerade frisch geträumt wird
  world.update(dt, t, shadows, fresh ? focus.divideScalar(fresh) : null, dream);
  audio.setWeather({ rain: world.weatherAmount("rain"), ash: world.weatherAmount("ash") });
  audio.listen(world.camera, t);
  voiceTick(t);
  requestAnimationFrame(frame);
}

// Der Server muss wissen, wo die Kamera gerade ist: "ich" ist der Betrachter, also die Kamera im Moment des Sprechens
setInterval(() => {
  if (ws?.readyState === WebSocket.OPEN) {
    const p = world.camera.position;
    const d = world.camera.getWorldDirection(camDir);
    // dazu, wo die bewegten Objekte gerade sind: Neues soll nicht in einem herumlaufenden Tier entstehen
    const live = {};
    for (const [id, o] of objects) {
      if (!o.dying && (o.roam || o.orbit)) live[id] = [+o.group.position.x.toFixed(1), +o.group.position.z.toFixed(1)];
    }
    ws.send(JSON.stringify({ type: "camera", x: +p.x.toFixed(2), z: +p.z.toFixed(2), fx: +d.x.toFixed(3), fz: +d.z.toFixed(3), live }));
  }
}, 500);

// Für Tests in der Browser-Konsole
window.__traum = { handle, objects, audio, world };

connect();
requestAnimationFrame(frame);

// Testmodus ohne Mikrofon: "[laut]", "[leise]", "[flüstern]", "[schnell]", "[langsam]", "[lebhaft]", "[monoton]"
// am Satzanfang spielen vor, wie es gesagt wurde (kombinierbar: "[laut][schnell] ...")
function typedVoice(raw) {
  const tags = { laut: { loud: 1 }, leise: { loud: -1 }, flüstern: { loud: -1, whisper: 1 }, schnell: { tempo: 1 },
    langsam: { tempo: -1 }, lebhaft: { lively: 1 }, monoton: { lively: -1 } };
  let text = raw, voice = null, m;
  while ((m = text.match(/^\s*\[([a-zäöü]+)\]\s*/i)) && tags[m[1].toLowerCase()]) {
    voice = { loud: 0, whisper: 0, tempo: 0, lively: 0, ...voice, ...tags[m[1].toLowerCase()] };
    text = text.slice(m[0].length);
  }
  return voice ? { text, voice } : { text };
}
