// Verbindet die Darstellung mit dem Traumserver und führt jede Änderung der Welt aus.
import * as THREE from "three";
import { createWorld } from "./scene.js";
import { DreamObject, events } from "./objects.js";
import * as audio from "./audio.js";
import { createEar } from "./listen.js";

const world = createWorld(document.body, { onFlash: (delay) => audio.thunder(delay) });

// Klang der Objekte: an der Stelle, an der sie gerade sind
function speak(obj) {
  obj.voiced = true;
  obj.lastVoice = performance.now() / 1000;
  audio.voice(obj.group.position, obj.soundUrl).catch((e) => console.warn("Geräusch nicht abspielbar", e));
}
events.emit = (name, obj) => {
  const pos = obj.group.position;
  if (name === "appear") audio.appear(pos, obj.emotion);
  else if (name === "condense") {
    audio.condense(pos, obj.emotion, obj.size);
    // Das erste Festwerden ist der Moment, in dem jemand seinen Traum sieht: dann immer das eigene Geräusch
    if (obj.soundUrl && !obj.voiced) speak(obj);
  } else if (name === "dissolve") audio.dissolve(pos);
  else if (name === "forget") audio.forget(pos);
};

// Gelegentliche Geräusche: immer nur eines, mit 10–15 s Ruhe dazwischen, jedes Objekt höchstens alle 45–75 s,
// und nur von den
// VOICES jüngsten Objekten mit Geräusch, die gerade im Bild und nicht zu weit weg sind.
const VOICES = 8;
let nextVoiceAt = 20;
const toObj = new THREE.Vector3();
const camDir = new THREE.Vector3();
function voiceTick(t) {
  if (t < nextVoiceAt) return;
  nextVoiceAt = t + 10 + Math.random() * 5;
  const voiced = [...objects.values()]
    .filter((o) => o.soundUrl && !o.dying && o.u.uFade.value < 0.5) // Verblasstes schweigt
    .sort((a, b) => b.created - a.created)
    .slice(0, VOICES)
    // Neue Objekte melden sich zuerst beim Festwerden; nur wenn nach 40 s noch kein Modell kam, auch ohne
    .filter((o) => o.voiced || Date.now() / 1000 - o.created > 40)
    // jedes einzelne Objekt höchstens alle 45–75 s, damit sich nichts ständig wiederholt
    .filter((o) => !o.lastVoice || performance.now() / 1000 - o.lastVoice > (o.voiceGap ??= 45 + Math.random() * 30));
  world.camera.getWorldDirection(camDir);
  const seen = voiced.filter((o) => {
    toObj.subVectors(o.group.position, world.camera.position);
    const d = toObj.length();
    return d < 24 && toObj.dot(camDir) / d > 0.5; // grob im Bild
  });
  if (!seen.length) return;
  // Wer noch nie zu hören war (z. B. weil sein 3D-Modell fehlt), kommt zuerst; sonst eher die Jüngeren
  const fresh = seen.find((o) => !o.voiced);
  speak(fresh ?? seen[Math.floor(Math.random() ** 2 * seen.length)]);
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
  const fog = world.fogDensity();
  const shadows = [];
  let fresh = 0;
  focus.set(0, 0, 0);
  for (let [id, obj] of objects) {
    if (obj.ready()) objects.set(id, (obj = create(obj.next, false, obj)));
    if (!obj.update(dt, t, fog)) objects.delete(id);
    else {
      shadows.push(obj.shadow());
      if (obj.fresh) {
        focus.add(obj.group.position);
        fresh++;
      }
    }
  }
  // Die Kamera schaut auf das, was gerade frisch geträumt wird
  world.update(dt, t, shadows, fresh ? focus.divideScalar(fresh) : null);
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
