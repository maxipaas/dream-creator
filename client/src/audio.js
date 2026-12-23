// Der Klang des Traums, ganz aus Web Audio erzeugt:
//   Grundrauschen – ein tiefer, weiter Klangteppich aus Bass, Flächenakkord, Glasobertönen und Rauschen,
//                   der in langen Atemzügen anschwillt. Der Akkord wechselt mit dem Gefühl.
//   Wetter        – Regen, Donner, knisternde Glut
//   Ereignisse    – Aufsteigen, Verdichten zum festen Modell, Zerfallen, Vergessen; räumlich an der Stelle des Objekts
//   Stimmen       – optionale KI-Geräusche der Objekte (Walgesang, Schnauben), ebenfalls räumlich
// Räumlich heißt: Der Klang zieht mit seinem Objekt mit. Normal für Stereo-Lautsprecher neben dem Bild gerechnet,
// mit ?kopfhoerer in der Adresse für Kopfhörer (dann hört man auch hinten und oben).
// Browser erlauben Ton erst nach einer Berührung oder Taste; vorher sind alle Aufrufe stumm.

// Gesamtlautstärke (0..1); im Raum lieber am Verstärker nachregeln. Im Testmodus mit den Tasten + und - änderbar.
let VOLUME = 0.3;
// Verhältnis: der Klangteppich (Akkord, Bass, Rauschen, Anschwellen, Regen) bleibt im Hintergrund, die Objekte stehen davor
const BED = 0.5;
const OBJECTS = 1.6;

const midi = (m) => 440 * 2 ** ((m - 69) / 12);

// Akkord je Gefühl: Grundton (MIDI) und Intervalle in Halbtönen
const CHORDS = {
  neutral: { root: 38, notes: [0, 7, 14, 19, 26, 31] }, // offene Quinten, schwebend
  calm: { root: 41, notes: [0, 7, 16, 19, 26, 31] }, // Dur mit None, warm
  joy: { root: 43, notes: [0, 7, 16, 19, 24, 28] }, // helles Dur
  sadness: { root: 38, notes: [0, 7, 15, 19, 22, 27] }, // Moll mit kleiner Septime
  fear: { root: 33, notes: [0, 6, 13, 18, 25, 30] }, // Tritonus und kleine None, unheimlich
  wonder: { root: 40, notes: [0, 7, 16, 18, 23, 26] }, // lydisch mit großer Septime, staunend
  anger: { root: 31, notes: [0, 1, 7, 12, 13, 19] }, // Quinten mit Reibung
  longing: { root: 37, notes: [0, 7, 15, 22, 26, 29] }, // Moll 9, sehnsuchtsvoll
  confusion: { root: 36, notes: [0, 2, 6, 11, 13, 17] }, // Cluster
};

// Langsame Akkordfolge je Gefühl: Verschiebung des Grundtons in Halbtönen, alle 30–45 s ein Schritt.
// So bleibt der Klangteppich in Bewegung, ohne seine Stimmung zu verlassen.
const PROGRESSIONS = {
  neutral: [0, -4, 5, -2],
  calm: [0, 5, -3, 7],
  joy: [0, 5, 7, -3],
  sadness: [0, -4, -7, -2],
  fear: [0, 1, -1, 6],
  wonder: [0, 2, -5, 7],
  anger: [0, 1, 0, -2],
  longing: [0, -4, 3, -2],
  confusion: [0, 3, -3, 6],
};

let ctx = null;
let step = 0, nextStep = 0, nextSwell = 0;
let choir, choirVoices;
let master, comp, reverb, wet, dry, bedDry, bedWet;
let pad, padFilter, padVoices, sub, subGain, glass, glassGain, bedFilter, bedGain, bedDuck, rainGain;
let mood = { emotion: "neutral", intensity: 0, arousal: 0.3, valence: 0 };
let weather = { rain: 0, ash: 0 };
let nextBreath = 0, nextCrackle = 0;
const buffers = new Map();

function noiseBuffer(seconds, brown = false) {
  const len = ctx.sampleRate * seconds;
  const buf = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    let last = 0;
    for (let i = 0; i < len; i++) {
      const w = Math.random() * 2 - 1;
      if (brown) {
        last = (last + 0.02 * w) / 1.02;
        d[i] = last * 3.5;
      } else d[i] = w;
    }
  }
  return buf;
}

// Großer, dunkler Hall: abklingendes Rauschen als Raumantwort
function impulse(seconds = 7) {
  const len = ctx.sampleRate * seconds;
  const buf = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    let lp = 0;
    for (let i = 0; i < len; i++) {
      lp = lp * 0.6 + (Math.random() * 2 - 1) * 0.4; // etwas dumpfer
      d[i] = lp * (1 - i / len) ** 3.2;
    }
  }
  return buf;
}

function loopNoise(buf) {
  const src = ctx.createBufferSource();
  src.buffer = buf;
  src.loop = true;
  src.start();
  return src;
}

function lfo(freq, depth, target) {
  const o = ctx.createOscillator();
  const g = ctx.createGain();
  o.frequency.value = freq;
  g.gain.value = depth;
  o.connect(g).connect(target);
  o.start();
  return { o, g };
}

function build() {
  master = ctx.createGain();
  master.gain.value = 0;
  comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -18;
  comp.ratio.value = 3;
  master.connect(comp).connect(ctx.destination);
  master.gain.setTargetAtTime(VOLUME, ctx.currentTime, 4); // Ton blendet langsam ein

  reverb = ctx.createConvolver();
  reverb.buffer = impulse();
  wet = ctx.createGain();
  wet.gain.value = 0.75;
  dry = ctx.createGain();
  dry.gain.value = 0.6;
  reverb.connect(wet).connect(master);
  dry.connect(master);
  // Alles, was zum Klangteppich gehört, läuft hierüber
  bedDry = ctx.createGain();
  bedWet = ctx.createGain();
  bedDry.gain.value = bedWet.gain.value = BED;
  bedDry.connect(dry);
  bedWet.connect(reverb);

  // Flächenakkord: je Stimme zwei leicht verstimmte Sägezähne, gemeinsam weich gefiltert
  padFilter = ctx.createBiquadFilter();
  padFilter.type = "lowpass";
  padFilter.frequency.value = 320;
  padFilter.Q.value = 0.7;
  lfo(0.03, 110, padFilter.frequency); // langsames Öffnen und Schließen
  pad = ctx.createGain();
  pad.gain.value = 0.08;
  padFilter.connect(pad);
  pad.connect(bedDry);
  pad.connect(bedWet);
  const chord = CHORDS.neutral;
  padVoices = chord.notes.map((n, i) => {
    const g = ctx.createGain();
    g.gain.value = 0.5 / (1 + i * 0.25);
    lfo(0.05 + i * 0.013, 0.18 / (1 + i * 0.25), g.gain); // jede Stimme atmet in eigenem Tempo
    const oscs = [-7, 7].map((cents) => {
      const o = ctx.createOscillator();
      o.type = "sawtooth";
      o.frequency.value = midi(chord.root + n);
      o.detune.value = cents;
      o.connect(g);
      o.start();
      return o;
    });
    // jede Stimme wandert langsam durch den Raum
    const pan = ctx.createStereoPanner();
    lfo(0.013 + i * 0.007, 0.7, pan.pan);
    g.connect(pan).connect(padFilter);
    return { oscs, g };
  });

  // Chor: drei Stimmen eine Oktave über dem Akkord, durch Vokalfilter ("aah") – gibt dem Raum Weite und Mitte
  choir = ctx.createGain();
  choir.gain.value = 0.0;
  const formants = [[730, 0.9], [1090, 0.5], [2440, 0.2]].map(([f, g]) => {
    const bp = ctx.createBiquadFilter();
    bp.type = "bandpass";
    bp.frequency.value = f;
    bp.Q.value = 9;
    const gg = ctx.createGain();
    gg.gain.value = g;
    bp.connect(gg).connect(choir);
    return bp;
  });
  choirVoices = [1, 2, 3].map((k, i) => {
    const o = ctx.createOscillator();
    o.type = "sawtooth";
    o.frequency.value = midi(chord.root + chord.notes[k] + 12);
    lfo(4.5 + i * 0.4, 6, o.detune); // Vibrato
    const g = ctx.createGain();
    g.gain.value = 0.3;
    lfo(0.07 + i * 0.03, 0.25, g.gain);
    o.connect(g);
    formants.forEach((f) => g.connect(f));
    o.start();
    return o;
  });
  lfo(0.011, 0.02, choir.gain); // der Chor kommt und geht in sehr langen Wellen
  choir.connect(bedWet);
  const choirDry = ctx.createGain();
  choirDry.gain.value = 0.25;
  choir.connect(choirDry).connect(bedDry);

  // Tiefer Grund: Sinus eine Oktave unter dem Grundton und auf dem Grundton
  subGain = ctx.createGain();
  subGain.gain.value = 0.16;
  lfo(0.021, 0.06, subGain.gain);
  sub = [-12, 0].map((oct) => {
    const o = ctx.createOscillator();
    o.frequency.value = midi(chord.root + oct);
    o.connect(subGain);
    o.start();
    return o;
  });
  subGain.connect(bedDry);

  // Glas: sehr hohe, leise Obertöne mit Flimmern, fast nur im Hall
  glassGain = ctx.createGain();
  glassGain.gain.value = 0.012;
  glass = [24, 31, 36].map((oct, i) => {
    const o = ctx.createOscillator();
    o.type = "sine";
    o.frequency.value = midi(chord.root + chord.notes[i + 1] + oct);
    const g = ctx.createGain();
    g.gain.value = 0.6;
    lfo(0.11 + i * 0.07, 0.5, g.gain);
    o.connect(g).connect(glassGain);
    o.start();
    return o;
  });
  glassGain.connect(bedWet);

  // Rauschen: braunes Rauschen durch einen wandernden Bandpass – Wind, Weite, Grundrauschen des Traums
  bedFilter = ctx.createBiquadFilter();
  bedFilter.type = "bandpass";
  bedFilter.frequency.value = 150;
  bedFilter.Q.value = 0.6;
  lfo(0.017, 70, bedFilter.frequency);
  bedGain = ctx.createGain();
  bedGain.gain.value = 0.26;
  lfo(0.04, 0.08, bedGain.gain);
  // Bei Regen tritt das Grundrauschen zurück, damit sich die beiden Rauschen nicht vermischen
  bedDuck = ctx.createGain();
  loopNoise(noiseBuffer(6, true)).connect(bedFilter).connect(bedGain).connect(bedDuck);
  bedDuck.connect(bedDry);
  bedDuck.connect(bedWet);

  // Regen: weiches, gedämpftes Rauschen wie Regen auf weitem Feld, ohne Hall (der verschmiert es)
  const rainHigh = ctx.createBiquadFilter();
  rainHigh.type = "highpass";
  rainHigh.frequency.value = 450;
  const rainLow = ctx.createBiquadFilter();
  rainLow.type = "lowpass";
  rainLow.frequency.value = 3200;
  rainGain = ctx.createGain();
  rainGain.gain.value = 0;
  loopNoise(noiseBuffer(4)).connect(rainHigh).connect(rainLow).connect(rainGain);
  rainGain.connect(bedDry);

  setMood(mood);
}

// Ton starten (bei der ersten Berührung oder Taste); gibt true zurück, wenn er läuft
export function start() {
  if (!ctx) {
    ctx = new AudioContext({ latencyHint: "playback" });
    build();
  }
  if (ctx.state === "suspended") ctx.resume();
  return ctx.state === "running";
}

export function volume(delta) {
  VOLUME = Math.max(0, Math.min(1, VOLUME + delta));
  if (ctx) master.gain.setTargetAtTime(VOLUME, ctx.currentTime, 0.2);
  return VOLUME;
}

// Für Aufnahmen: der fertige Mix als MediaStream
export function stream() {
  if (!ctx) return null;
  const dest = ctx.createMediaStreamDestination();
  comp.connect(dest);
  return dest.stream;
}

export function running() {
  return !!ctx && ctx.state === "running";
}

export function setMood(m) {
  mood = { ...mood, ...m };
  if (!ctx) return;
  const now = ctx.currentTime;
  const base = CHORDS[mood.emotion] ?? CHORDS.neutral;
  const prog = PROGRESSIONS[mood.emotion] ?? PROGRESSIONS.neutral;
  const ch = { root: base.root + prog[step % prog.length], notes: base.notes };
  const intensity = Math.min(1, mood.intensity ?? 0);
  const arousal = mood.arousal ?? 0.3;
  // Akkordwechsel gleiten über mehrere Sekunden
  padVoices.forEach((v, i) => {
    const f = midi(ch.root + ch.notes[i % ch.notes.length]);
    v.oscs.forEach((o) => o.frequency.setTargetAtTime(f, now, 4));
    // Angst und Verwirrung: Stimmen weiter auseinander, es flirrt
    const spread = mood.emotion === "fear" || mood.emotion === "confusion" ? 22 : 7;
    v.oscs.forEach((o, k) => o.detune.setTargetAtTime(k ? spread : -spread, now, 3));
  });
  sub.forEach((o, i) => o.frequency.setTargetAtTime(midi(ch.root - 12 + i * 12), now, 4));
  choirVoices.forEach((o, i) => o.frequency.setTargetAtTime(midi(ch.root + ch.notes[i + 1] + 12), now, 4));
  choir.gain.setTargetAtTime(0.035 + intensity * 0.03 + (mood.emotion === "wonder" || mood.emotion === "longing" || mood.emotion === "sadness" ? 0.02 : 0), now, 4);
  glass.forEach((o, i) => o.frequency.setTargetAtTime(midi(ch.root + ch.notes[(i + 1) % ch.notes.length] + [24, 31, 36][i]), now, 3));

  padFilter.frequency.setTargetAtTime(330 + intensity * 500 + arousal * 600, now, 3);
  pad.gain.setTargetAtTime(0.075 + intensity * 0.05, now, 3);
  subGain.gain.setTargetAtTime(0.14 + (mood.emotion === "anger" || mood.emotion === "fear" ? 0.08 : 0) + intensity * 0.04, now, 3);
  glassGain.gain.setTargetAtTime(mood.emotion === "wonder" || mood.emotion === "joy" ? 0.03 : 0.012, now, 3);
  bedGain.gain.setTargetAtTime(0.22 + arousal * 0.18, now, 3);
}

let rainSet = -1;
export function setWeather(w) {
  weather = { ...weather, ...w };
  if (!ctx || Math.abs(weather.rain - rainSet) < 0.02) return;
  rainSet = weather.rain;
  rainGain.gain.setTargetAtTime(weather.rain * 0.12, ctx.currentTime, 0.5);
  bedDuck.gain.setTargetAtTime(1 - weather.rain * 0.75, ctx.currentTime, 0.5);
}

// Kamera als Zuhörer, damit die Objekte von dort klingen, wo sie sind
export function listen(camera, t) {
  if (!running()) return;
  const now = ctx.currentTime;
  hear(camera.position, camera.getWorldDirection(camera.userData.dir ??= camera.position.clone()));

  // Atemzüge: alle 20–40 s schwillt der Traum an und wieder ab
  if (t > nextBreath) {
    nextBreath = t + 20 + Math.random() * 20;
    const g = pad.gain.value;
    pad.gain.setTargetAtTime(g * 1.9, now, 3);
    pad.gain.setTargetAtTime(g, now + 7, 4);
    padFilter.frequency.setTargetAtTime(padFilter.frequency.value * 1.5, now, 3);
    setTimeout(() => setMood({}), 8000);
  }
  // Die Akkordfolge schreitet langsam weiter
  if (t > nextStep) {
    if (nextStep > 0) step++;
    nextStep = t + 30 + Math.random() * 15;
    setMood({});
  }
  // Ab und zu ein großer Atemzug des ganzen Raums
  if (t > nextSwell) {
    if (nextSwell > 0) swell(0.7);
    nextSwell = t + 50 + Math.random() * 40;
  }

  // Glut knistert
  if (weather.ash > 0.1 && t > nextCrackle) {
    nextCrackle = t + 0.05 + Math.random() * 0.4 / weather.ash;
    crackle(weather.ash);
  }
}

// --- Bausteine für Ereignisse ---

const HEADPHONES = new URLSearchParams(location.search).has("kopfhoerer");
const ear = { x: 0, y: 2, z: 13, fx: 0, fz: -1 }; // wo die Kamera ist und wohin sie schaut (auf dem Boden)
const spots = new Set(); // gerade klingende Stellen, sie ziehen mit ihrem Objekt mit

function hear(p, f) {
  const h = Math.hypot(f.x, f.z) || 1;
  ear.x = p.x; ear.y = p.y; ear.z = p.z;
  ear.fx = f.x / h; ear.fz = f.z / h;
  if (HEADPHONES) {
    const L = ctx.listener;
    if (L.positionX) {
      [L.positionX.value, L.positionY.value, L.positionZ.value] = [p.x, p.y, p.z];
      [L.forwardX.value, L.forwardY.value, L.forwardZ.value] = [f.x, f.y, f.z];
      [L.upX.value, L.upY.value, L.upZ.value] = [0, 1, 0];
    } else {
      L.setPosition(p.x, p.y, p.z);
      L.setOrientation(f.x, f.y, f.z, 0, 1, 0);
    }
  }
  for (const s of spots) {
    if (ctx.currentTime < s.until) aim(s);
    else {
      spots.delete(s);
      s.nodes.forEach((n) => n.disconnect());
    }
  }
}

// Eine klingende Stelle ausrichten: Seite, Entfernung und Dämpfung. first: ohne Übergang setzen
function aim(s, first = false) {
  const p = s.src.group?.position ?? s.src;
  const dx = p.x - ear.x, dy = p.y - ear.y, dz = p.z - ear.z;
  const flat = Math.hypot(dx, dz) || 0.001, d = Math.hypot(flat, dy);
  const front = (dx * ear.fx + dz * ear.fz) / flat, side = (dz * ear.fx - dx * ear.fz) / flat; // side: +1 rechts
  const set = (param, v) => (first ? (param.value = v) : param.setTargetAtTime(v, ctx.currentTime, 0.08));
  // Nahes klingt deutlich lauter und klarer; Fernes leiser, dumpfer und mehr im Hall. Hinter der Kamera dumpfer.
  set(s.near.gain, 6 / (5 + 1.6 * Math.max(0, d - 5)));
  set(s.send.gain, 0.35 * Math.min(1.2, (9 / Math.max(d, 1)) ** 0.3));
  set(s.air.frequency, Math.min(18000, 18000 * Math.exp(-(d - 5) / 9)) * (front < 0 ? 1 + 0.55 * front : 1));
  if (HEADPHONES) {
    set(s.pan.positionX, p.x);
    set(s.pan.positionY, p.y);
    set(s.pan.positionZ, p.z);
  } else set(s.pan.pan, Math.max(-0.95, Math.min(0.95, side * 1.3))); // am Bildrand kommt es ganz aus dieser Box
}

// Eingang für einen Klang an der Stelle von src (Objekt oder feste Position); life: so lange klingt er höchstens
function spot(src, gain = 1, life = 14) {
  const g = ctx.createGain();
  g.gain.value = gain * OBJECTS;
  g.channelCount = 1; // Stereo-Aufnahmen zusammenlegen, sonst ist die Richtung nicht zu hören
  g.channelCountMode = "explicit";
  const near = ctx.createGain(), send = ctx.createGain(), air = ctx.createBiquadFilter();
  air.type = "lowpass";
  air.Q.value = 0.5;
  let pan;
  if (HEADPHONES) {
    pan = ctx.createPanner();
    pan.panningModel = "HRTF";
    pan.rolloffFactor = 0; // die Entfernung rechnet aim()
  } else pan = ctx.createStereoPanner();
  g.connect(air);
  air.connect(pan);
  pan.connect(near).connect(dry);
  pan.connect(send).connect(reverb); // auch der Hall kommt von dieser Seite
  const s = { src, near, send, air, pan, nodes: [g, air, near, send, pan], until: ctx.currentTime + life };
  aim(s, true);
  spots.add(s);
  return g;
}

function env(param, peak, attack, release, at = ctx.currentTime) {
  param.setValueAtTime(0.0001, at);
  param.exponentialRampToValueAtTime(peak, at + attack);
  param.exponentialRampToValueAtTime(0.0001, at + attack + release);
}

function tone(freq, type, peak, attack, release, out, at = ctx.currentTime) {
  const o = ctx.createOscillator();
  o.type = type;
  o.frequency.value = freq;
  const g = ctx.createGain();
  env(g.gain, peak, attack, release, at);
  o.connect(g).connect(out);
  o.start(at);
  o.stop(at + attack + release + 0.1);
  return o;
}

let whiteBuf = null;
function noise(out, filterType, f0, f1, q, peak, attack, release, at = ctx.currentTime) {
  whiteBuf ??= noiseBuffer(3);
  const src = ctx.createBufferSource();
  src.buffer = whiteBuf;
  src.loop = true;
  const f = ctx.createBiquadFilter();
  f.type = filterType;
  f.Q.value = q;
  f.frequency.setValueAtTime(f0, at);
  f.frequency.exponentialRampToValueAtTime(f1, at + attack + release);
  const g = ctx.createGain();
  env(g.gain, peak, attack, release, at);
  src.connect(f).connect(g).connect(out);
  src.start(at, Math.random() * 2);
  src.stop(at + attack + release + 0.1);
}

function chordOf(emotion) {
  const ch = CHORDS[emotion] ?? CHORDS[mood.emotion] ?? CHORDS.neutral;
  return ch.notes.map((n) => ch.root + n);
}

// Ein neues Objekt steigt aus dem Boden auf: aufsteigendes Rauschen und ein Ton, der nach oben gleitet
export function appear(src, emotion) {
  if (!running()) return;
  const out = spot(src, 0.8);
  noise(out, "bandpass", 250, 3200, 2.5, 0.25, 2.5, 2.5);
  const notes = chordOf(emotion);
  const o = tone(midi(notes[1] + 12), "sine", 0.06, 2, 3, out);
  o.frequency.exponentialRampToValueAtTime(midi(notes[2] + 24), ctx.currentTime + 4);
}

// Verdichten zum festen Modell: tiefer Schlag und ein glockenartiger Akkord im Gefühl
export function condense(src, emotion, size = 1.6) {
  if (!running()) return;
  const out = spot(src, 1);
  const now = ctx.currentTime;
  const boom = tone(70 / Math.sqrt(size / 1.6), "sine", 0.5, 0.4, 4, out);
  boom.frequency.exponentialRampToValueAtTime(38, now + 4);
  noise(out, "lowpass", 900, 120, 0.7, 0.12, 0.6, 3);
  chordOf(emotion).slice(0, 5).forEach((n, i) => {
    const f = midi(n + 24);
    tone(f, "sine", 0.05 / (1 + i * 0.3), 1.2 + i * 0.25, 7, out, now + i * 0.12);
    tone(f * 2.76, "sine", 0.012, 0.05, 3, out, now + 0.6 + i * 0.12); // Glockenoberton
  });
}

// Das feste Modell zerfällt wieder zu Partikeln: fallendes Glitzern
export function dissolve(src) {
  if (!running()) return;
  noise(spot(src, 0.5), "highpass", 5000, 900, 1, 0.08, 0.3, 3.5);
}

// Vergessen: das Objekt bröckelt zu Staub, Körner werden seltener, darunter ein tiefes Seufzen
export function forget(src) {
  if (!running()) return;
  const out = spot(src, 0.9);
  const now = ctx.currentTime;
  for (let i = 0; i < 26; i++) {
    const at = now + (i / 26) ** 1.6 * 5;
    noise(out, "bandpass", 1500 + Math.random() * 3000, 600, 4, 0.12 * (1 - i / 30), 0.005, 0.08 + Math.random() * 0.1, at);
  }
  const sigh = tone(midi(chordOf()[0] + 12), "triangle", 0.05, 1.5, 4, out);
  sigh.frequency.exponentialRampToValueAtTime(midi(chordOf()[0]), now + 5.5);
}

export function thunder(delay = 1) {
  if (!running()) return;
  const at = ctx.currentTime + delay;
  noise(dry, "highpass", 3000, 1200, 0.5, 0.25, 0.01, 0.4, at); // Krachen
  noise(master, "lowpass", 400, 50, 0.9, 0.9, 0.15, 5 + Math.random() * 2, at + 0.05); // Grollen
  noise(reverb, "lowpass", 250, 60, 0.7, 0.5, 0.4, 6, at + 0.3);
}

function crackle(amount) {
  const pan = (Math.random() - 0.5) * 20;
  noise(spot({ x: pan, y: 0.5, z: (Math.random() - 0.5) * 20 }, 0.6 * amount, 2), "bandpass", 2500 + Math.random() * 3000, 1200, 3, 0.3, 0.002, 0.03);
}

// Großes, filmisches Anschwellen: tiefe Bläserfläche öffnet sich über Sekunden, darunter ein aufsteigendes Rauschen.
// Kommt von selbst alle 50–90 s und immer, wenn jemand einen Traum erzählt hat.
export function swell(strength = 1) {
  if (!running()) return;
  const now = ctx.currentTime;
  const base = CHORDS[mood.emotion] ?? CHORDS.neutral;
  const prog = PROGRESSIONS[mood.emotion] ?? PROGRESSIONS.neutral;
  const root = base.root + prog[step % prog.length];
  const f = ctx.createBiquadFilter();
  f.type = "lowpass";
  f.Q.value = 1.2;
  f.frequency.setValueAtTime(90, now);
  f.frequency.exponentialRampToValueAtTime(1600, now + 6);
  f.frequency.exponentialRampToValueAtTime(120, now + 14);
  const g = ctx.createGain();
  env(g.gain, 0.16 * strength, 6, 8);
  f.connect(g);
  g.connect(bedDry);
  g.connect(bedWet);
  [-12, 0, 7, 12, base.notes[2]].forEach((n, i) => {
    [-9, 9].forEach((c) => {
      const o = ctx.createOscillator();
      o.type = "sawtooth";
      o.frequency.value = midi(root + n);
      o.detune.value = c + (Math.random() - 0.5) * 6;
      o.connect(f);
      o.start(now + i * 0.05);
      o.stop(now + 15);
    });
  });
  noise(bedWet, "bandpass", 200, 2400, 1.2, 0.08 * strength, 5.5, 3);
}

// KI-Geräusch eines Objekts abspielen (wird beim ersten Mal geladen)
export async function voice(from, url, gain = 1.6) {
  if (!running() || !url) return;
  let buf = buffers.get(url);
  if (!buf) {
    const res = await fetch(url);
    buf = await ctx.decodeAudioData(await res.arrayBuffer());
    buffers.set(url, buf);
  }
  const src = ctx.createBufferSource();
  src.buffer = buf;
  src.playbackRate.value = 0.92 + Math.random() * 0.1; // jedes Mal ein wenig anders, leicht traumhaft verlangsamt
  const g = spot(from, gain, buf.duration / 0.9 + 1);
  src.connect(g);
  src.start();
}
