// Gefühls-Farbwelten: jedes Gefühl hat zwei Farben (Duoton) und eine eigene Art, sich zu bewegen.
//   a, b    – die beiden Leuchtfarben der Partikel
//   deep    – sehr dunkle Variante für Nebel und Hintergrund
//   turb    – wie weit die Partikel ausschlagen (Unruhe)
//   freq    – wie kleinteilig die Bewegung ist (hoch = zittrig)
//   speed   – Tempo der Bewegung
//   sink    – positiv: Partikel sinken ab (Schwere), negativ: steigen auf (Leichtigkeit)
//   loose   – Sekunden als Partikelform [min, max], bevor sich das Objekt verdichtet
//   solid   – Sekunden als festes Modell [min, max]
//   snap    – wie schnell der Übergang geschieht (hoch = abrupt)
// Ruhige, staunende Träume werden lange greifbar; Angst und Verwirrung zerfallen oft und schnell.
import * as THREE from "three";

const DEFS = {
  neutral: { a: "#6a5acd", b: "#b9a8ff", deep: "#0b0816", turb: 0.10, freq: 1.2, speed: 0.6, sink: 0.0, loose: [15, 25], solid: [10, 15], snap: 0.9 },
  fear: { a: "#3a1d8e", b: "#8ff0ff", deep: "#05030d", turb: 0.16, freq: 4.0, speed: 2.4, sink: 0.0, loose: [6, 12], solid: [2, 4], snap: 2.5 },
  joy: { a: "#ff9a3d", b: "#ff5fa2", deep: "#1a0a10", turb: 0.14, freq: 1.6, speed: 1.4, sink: -0.25, loose: [10, 18], solid: [10, 16], snap: 1.2 },
  sadness: { a: "#1d3b8f", b: "#8fa8c8", deep: "#03060f", turb: 0.06, freq: 0.8, speed: 0.35, sink: 0.3, loose: [15, 25], solid: [10, 15], snap: 0.5 },
  calm: { a: "#1f7f88", b: "#c8f2e0", deep: "#030d0e", turb: 0.07, freq: 0.7, speed: 0.4, sink: 0.0, loose: [8, 14], solid: [20, 32], snap: 0.5 },
  wonder: { a: "#2a3bff", b: "#ff4fd8", deep: "#06041a", turb: 0.11, freq: 1.0, speed: 0.7, sink: -0.15, loose: [10, 16], solid: [16, 26], snap: 0.6 },
  anger: { a: "#b0101e", b: "#ff8a3d", deep: "#120203", turb: 0.2, freq: 3.0, speed: 2.8, sink: 0.0, loose: [6, 10], solid: [3, 5], snap: 3.0 },
  longing: { a: "#6b3a9a", b: "#ffb28a", deep: "#0d0614", turb: 0.08, freq: 0.6, speed: 0.4, sink: 0.1, loose: [16, 26], solid: [7, 12], snap: 0.5 },
  confusion: { a: "#20c29f", b: "#d94fff", deep: "#050d0c", turb: 0.15, freq: 2.2, speed: 1.2, sink: 0.0, loose: [5, 10], solid: [2, 5], snap: 2.0 },
};

const cache = {};
export function palette(emotion) {
  const key = DEFS[emotion] ? emotion : "neutral";
  if (!cache[key]) {
    const d = DEFS[key];
    cache[key] = { ...d, a: new THREE.Color(d.a), b: new THREE.Color(d.b), deep: new THREE.Color(d.deep) };
  }
  return cache[key];
}
