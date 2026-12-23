// Traumregeln, die für alle Dinge zugleich gelten: "alles schwebte", "die Zeit lief langsamer".
// Die Kamera, das Licht, der Klang und das Entstehen neuer Dinge bleiben davon unberührt.
export const TAKES = 10; // Sekunden für den Übergang, hin wie zurück
const SLOWEST = 0.25; // Tempo der Bewegungen in Zeitlupe
const on = { float: 0, slow: 0 };
let kind = null;

export const soft = (x) => ((x = Math.max(0, Math.min(1, x))), x * x * (3 - 2 * x));
export const setRule = (k) => (kind = k ?? null);

// Traumzeit: läuft in Zeitlupe langsamer; danach richtet sich jede Bewegung in der Welt
export const dream = { t: 0, dt: 0 };
export function tick(dt) {
  for (const k in on) on[k] = Math.max(0, Math.min(1, on[k] + (kind === k ? dt : -dt) / TAKES));
  dream.dt = dt * (1 - (1 - SLOWEST) * soft(on.slow));
  dream.t += dream.dt;
  return dream;
}

// Schwerelosigkeit 0..1 für ein Ding; late 0..1: nicht alles hebt im selben Augenblick ab
export function weightless(late = 0) {
  return soft(on.float * 1.5 - late * 0.5);
}
