// Zuhör-Zeichen: ein kleiner Lichtring unten in der Mitte.
// Ruhig und matt, solange niemand spricht; beim Sprechen schlägt er mit der Stimme aus,
// danach atmet er kurz, während das Gesagte verstanden wird, und leuchtet grün auf, wenn der Satz angekommen ist.
// Die Lautstärke geht als gemeinsamer Wert auch an die Partikel, die dabei leicht zittern.

export const VOICE = { value: 0 }; // 0..1, geglättet; als Uniform in den Partikel-Shadern

const SIZE = 150; // Zeichenfläche in eigenen Einheiten; die Größe auf dem Schirm steht in index.html (#ear)
const IDLE = [200, 190, 255];
const SPEAK = [235, 228, 255];
const GREEN = [160, 240, 205]; // weiches Mint

export function createEar(canvas) {
  const ctx = canvas.getContext("2d");
  let unit = 1; // Pixel je Einheit
  function resize() {
    const px = Math.round(canvas.clientWidth * Math.min(2, window.devicePixelRatio || 1)) || SIZE;
    canvas.width = canvas.height = px;
    unit = px / SIZE;
  }
  resize();
  window.addEventListener("resize", resize);

  // Weich gewellter Kreis: nur zwei langsame, flache Wellen, damit er rund bleibt und keine Ecken bekommt
  function ring(r0, amp, t, phase) {
    ctx.beginPath();
    for (let i = 0; i < 120; i++) {
      const a = (i / 120) * Math.PI * 2;
      const r = r0 + amp * (0.6 * Math.sin(2 * a + t * 2.6 + phase) + 0.4 * Math.sin(3 * a - t * 3.4 + phase * 1.7));
      const x = Math.cos(a) * r, y = Math.sin(a) * r;
      i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
    }
    ctx.closePath();
    ctx.stroke();
  }

  let target = 0; // zuletzt gemeldete Lautstärke
  let level = 0; // geglättet
  let active = false; // jemand spricht
  let thinking = 0; // nach dem Sprechen: wird gerade verstanden (läuft ab)
  let ok = 0; // grünes Aufleuchten nach "angenommen" (läuft ab)
  let presence = 0; // weicher Übergang zwischen matt und wach
  let last = performance.now();

  function frame(now) {
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    const t = now / 1000;
    if (!active) target = 0;
    // schnell hoch, langsam zurück: so folgt der Ring den Silben, ohne zu flackern
    level += (target - level) * Math.min(1, dt * (target > level ? 18 : 5));
    VOICE.value = level;
    presence += ((active || thinking > 0 || ok > 0 ? 1 : 0) - presence) * Math.min(1, dt * 4);
    thinking = Math.max(0, thinking - dt);
    ok = Math.max(0, ok - dt / 2.8);

    // Farbe: matt → hell beim Sprechen → grün beim Annehmen
    const g = ok * ok * (3 - 2 * ok); // klingt langsam und weich aus
    const base = IDLE.map((c, i) => c + (SPEAK[i] - c) * presence);
    const col = base.map((c, i) => Math.round(c + (GREEN[i] - c) * g));
    const alpha = 0.28 + 0.6 * presence + 0.12 * g;

    // Form: ein Kreis, der beim Sprechen weich ausschlägt wie eine Schallwelle
    const R = 7 + 5 * presence + 6 * level + 4 * g;
    const breathe = thinking > 0 && !active ? Math.sin(t * 4) * 1.2 * Math.min(1, thinking) : 0;
    ctx.setTransform(unit, 0, 0, unit, 0, 0);
    ctx.clearRect(0, 0, SIZE, SIZE);
    ctx.save();
    ctx.translate(SIZE / 2, SIZE / 2);
    const rgb = col.join(",");
    // shadowBlur rechnet in Pixeln, nicht in Einheiten
    ctx.shadowColor = `rgba(${rgb},${0.45 + 0.35 * presence})`;
    ctx.shadowBlur = (6 + 7 * presence + 5 * g) * unit;
    ctx.lineWidth = 1.1 + 0.4 * presence;
    ctx.strokeStyle = `rgba(${rgb},${alpha})`;
    ring(R + breathe, level * 2.6, t, 0);
    // zweiter, zarter Ring: schwingt beim Sprechen versetzt nach außen mit
    if (level > 0.02) {
      ctx.lineWidth = 0.7;
      ctx.strokeStyle = `rgba(${rgb},${0.4 * Math.min(1, level * 1.5)})`;
      ring(R + 2 + 6 * level, level * 3.4, t, 2.1);
    }
    // leiser Kern in der Mitte, damit das Zeichen auch matt als Punkt lesbar bleibt
    ctx.shadowBlur = 0;
    ctx.fillStyle = `rgba(${rgb},${0.12 + 0.25 * presence + 0.3 * g})`;
    ctx.beginPath();
    ctx.arc(0, 0, 2 + 1.5 * presence + 2 * level, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);

  return {
    listening(on) {
      if (active && !on) thinking = 6; // Satz zu Ende: kurz atmen, bis er verstanden ist (höchstens 6 s)
      active = on;
    },
    level(v) {
      target = Math.max(0, Math.min(1, v));
    },
    accepted() {
      thinking = 0;
      ok = 1;
    },
  };
}
