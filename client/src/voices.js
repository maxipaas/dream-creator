// Wer meldet sich wann? Immer nur ein Objektgeräusch auf einmal.
// Ein einzelnes Objekt ist etwa alle 13–17 s zu hören. Kommen weitere dazu, wird es insgesamt etwas dichter,
// aber jedes einzelne seltener. Das neueste ist dabei immer am häufigsten dran.

// Ruhe bis zum nächsten Geräusch in Sekunden, bei n Objekten mit Geräusch
export const gap = (n) => 13 - Math.min(5, (n - 1) * 1.25) + Math.random() * 4;

// list: [{ o, near }] vom neuesten zum ältesten; near 0..1: wie gut es gerade zu hören und zu sehen ist (0: gar nicht).
// last: wer zuletzt dran war; der kommt seltener gleich noch einmal
export function pick(list, last) {
  const able = list.map(({ o, near }, i) => ({ o, w: (near / (i + 1) ** 1.3) * (o === last ? 0.5 : 1) })).filter((c) => c.w > 0);
  let r = Math.random() * able.reduce((a, c) => a + c.w, 0);
  for (const c of able) if ((r -= c.w) <= 0) return c.o;
  return able[0]?.o ?? null;
}
