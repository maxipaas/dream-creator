// Die Kulisse der Traumwelt: getönter Himmel, Licht, Nebel, ein Boden aus Partikeln, schwebender Staub
// und die langsam kreisende Kamera. Neue Szenenwerte und Gefühle werden über einige Sekunden angesteuert.
import * as THREE from "three";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { ShaderPass } from "three/addons/postprocessing/ShaderPass.js";
import { palette } from "./palette.js";
import { pointScale, dof } from "./objects.js";
import { Weather } from "./weather.js";
import { VOICE } from "./listen.js";

const MAX_SHADOWS = 24;

// Letzter Bildschritt: leichte Randunschärfe, Farbsäume, Vignette und Filmkorn
const DREAM_PASS = {
  uniforms: {
    tDiffuse: { value: null },
    uTime: { value: 0 },
    uGrain: { value: 0.05 },
    uVignette: { value: 0.55 },
    uAberration: { value: 0.012 },
    uAspect: { value: 1.6 },
    uFlash: { value: 0 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uTime, uGrain, uVignette, uAberration, uAspect, uFlash;
    varying vec2 vUv;

    float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }

    void main() {
      vec2 uv = vUv;
      vec2 dc = uv - 0.5;

      // Farbsäume zum Rand hin, wie bei einem alten Objektiv
      vec2 off = dc * uAberration * dot(dc, dc) * 4.0;
      vec3 col = vec3(texture2D(tDiffuse, uv + off).r, texture2D(tDiffuse, uv).g, texture2D(tDiffuse, uv - off).b);

      // oben und unten leicht unscharf: der Blick ruht auf der Mitte
      float e = smoothstep(0.28, 0.5, abs(dc.y));
      if (e > 0.01) {
        vec3 b = vec3(0.0);
        for (int i = 0; i < 8; i++) {
          float a = float(i) * 0.785398;
          b += texture2D(tDiffuse, uv + vec2(cos(a) / uAspect, sin(a)) * 0.006 * e).rgb;
        }
        col = mix(col, b / 8.0, e * 0.85);
      }

      // Blitz
      col += vec3(0.75, 0.8, 1.0) * uFlash * 0.35;

      // Vignette
      col *= 1.0 - uVignette * smoothstep(0.35, 0.9, length(dc * vec2(uAspect * 0.8, 1.0)));

      // Filmkorn, in dunklen Bildteilen stärker
      float g = hash(uv * vec2(1931.0, 1087.0) + fract(uTime * 7.13) * 91.0) - 0.5;
      col += g * uGrain * (1.2 - dot(col, vec3(0.333)));

      gl_FragColor = vec4(max(col, 0.0), 1.0);
    }
  `,
};

// Reihenfolge der Bodentypen im Shader: uW0 = (void, water, grass), uW1 = (sand, snow, stone)
const GROUND_TYPES = ["void", "water", "grass", "sand", "snow", "stone"];

// Runder, weicher Lichtpunkt für den Staub
const dot = (() => {
  const c = document.createElement("canvas");
  c.width = c.height = 64;
  const g = c.getContext("2d");
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, "rgba(255,255,255,1)");
  grad.addColorStop(0.35, "rgba(255,255,255,0.5)");
  grad.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(c);
})();

const GROUND_VERT = /* glsl */ `
uniform float uTime, uScale, uFogDensity, uRadius, uVoice;
uniform vec3 uW0, uW1, uLight, uEmo;
uniform vec2 uDof;
uniform vec4 uShadows[${MAX_SHADOWS}];
uniform int uShadowCount;
attribute vec4 aRand;
varying vec3 vColor;
varying float vAlpha;

void main() {
  vec3 p = position;
  float t = uTime;

  // Leere: vereinzelter Sternenstaub
  float hV = sin(t * 0.2 + aRand.x * 6.28) * 0.05;
  vec3 cV = uEmo * 0.9;
  float aV = step(0.9, aRand.y);

  // Wasser: überlagerte Wellen, Kämme leuchten
  float hW = 0.22 * sin(p.x * 0.35 + t * 0.9) + 0.16 * sin(p.z * 0.5 - t * 1.1 + p.x * 0.2) + 0.06 * sin((p.x + p.z) * 1.3 + t * 2.0) - 0.15;
  float crest = smoothstep(0.05, 0.3, hW + 0.15);
  vec3 cW = mix(vec3(0.02, 0.07, 0.2), vec3(0.55, 0.85, 1.0), crest);
  float aW = 0.45 + 0.55 * crest;

  // Gras: Halme unterschiedlicher Höhe wiegen im Wind
  float blade = aRand.z;
  float hG = blade * 0.5;
  vec2 sway = vec2(sin(t * 1.1 + p.x * 0.25 + p.z * 0.1), cos(t * 0.9 + p.z * 0.3)) * 0.15 * blade;
  vec3 cG = mix(vec3(0.02, 0.07, 0.02), vec3(0.3, 0.6, 0.18), blade);
  float aG = 0.75;

  // Sand: weite Dünen, feine Rippel wandern
  float hS = 0.55 * sin(p.x * 0.12 + p.z * 0.05) + 0.3 * sin(p.z * 0.17 - p.x * 0.08) + 0.03 * sin(p.x * 3.0 + p.z + t * 0.4) - 0.3;
  vec3 cS = mix(vec3(0.3, 0.18, 0.08), vec3(0.95, 0.72, 0.42), smoothstep(-0.7, 0.5, hS));
  float aS = 0.6;

  // Schnee: flach, einzelne Kristalle glitzern auf
  float hN = 0.06 * sin(p.x * 0.6) * sin(p.z * 0.5);
  vec3 cN = vec3(0.8, 0.88, 1.0);
  float aN = 0.35 + 0.65 * step(0.96, fract(aRand.w + t * 0.07 * (0.5 + aRand.x)));

  // Stein: grobe Platten
  float cell = fract(sin(dot(floor(p.xz * 0.6), vec2(12.9898, 78.233))) * 43758.5453);
  float hT = cell * 0.25;
  vec3 cT = vec3(0.26, 0.26, 0.3) * (0.6 + cell * 0.6);
  float aT = step(0.35, aRand.y) * 0.7;

  float sum = uW0.x + uW0.y + uW0.z + uW1.x + uW1.y + uW1.z + 1e-4;
  float h = (uW0.x * hV + uW0.y * hW + uW0.z * hG + uW1.x * hS + uW1.y * hN + uW1.z * hT) / sum;
  vec3 col = (uW0.x * cV + uW0.y * cW + uW0.z * cG + uW1.x * cS + uW1.y * cN + uW1.z * cT) / sum;
  float a = (uW0.x * aV + uW0.y * aW + uW0.z * aG + uW1.x * aS + uW1.y * aN + uW1.z * aT) / sum;

  p.y = h;
  p.xz += sway * uW0.z / sum;
  // jemand spricht: der Boden zittert leicht mit
  p += vec3(sin(t * 29.0 + aRand.x * 40.0) * 0.6, sin(t * 33.0 + aRand.y * 40.0), sin(t * 31.0 + aRand.z * 40.0) * 0.6) * uVoice * 0.02;

  // Licht der Szene und Gefühl färben den Boden
  col *= 0.45 + uLight * 1.1;
  col = mix(col, uEmo, 0.22);

  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  float dist = -mv.z;
  float edge = smoothstep(uRadius, uRadius * 0.4, length(position.xz));
  // weiche Schatten der Objekte: Bodenpartikel darunter leuchten schwächer
  float shade = 1.0;
  for (int i = 0; i < ${MAX_SHADOWS}; i++) {
    if (i >= uShadowCount) break;
    vec4 s = uShadows[i];
    shade *= 1.0 - s.w * smoothstep(s.z, s.z * 0.1, length(position.xz - s.xy));
  }

  float coc = clamp(abs(dist - uDof.x) / uDof.x, 0.0, 1.5) * uDof.y;
  float blur = 1.0 + coc * 2.0;
  vColor = col;
  vAlpha = a * edge * shade * exp(-uFogDensity * uFogDensity * dist * dist * 0.6) / pow(blur, 1.6);
  gl_PointSize = 0.05 * (0.6 + aRand.x * 0.8) * blur * uScale / max(dist, 0.1);
  gl_Position = projectionMatrix * mv;
}
`;

const GROUND_FRAG = /* glsl */ `
varying vec3 vColor;
varying float vAlpha;
void main() {
  float d = length(gl_PointCoord - 0.5);
  float a = smoothstep(0.5, 0.05, d);
  gl_FragColor = vec4(vColor * a * vAlpha, 1.0);
}
`;

// Generierte Panoramen sind keine echten Rundumbilder: linker und rechter Rand passen nicht zusammen.
// Beide Ränder werden über ein breites Stück ineinander überblendet und das Bild weichgezeichnet,
// damit der Himmel als Stimmung im Hintergrund bleibt und keine Kante zeigt.
function seamlessSky(img, blendShare = 0.18, blurPx = 5) {
  // Weichzeichnen zieht sonst schwarzen Rand von außerhalb des Bildes hinein – genau das war die dunkle senkrechte Linie.
  // Deshalb erst links und rechts ein Stück des Bildes von der Gegenseite anlegen, dann weichzeichnen, dann zuschneiden.
  const pad = blurPx * 4;
  const wide = document.createElement("canvas");
  wide.width = img.width + pad * 2;
  wide.height = img.height + pad * 2;
  const wg = wide.getContext("2d");
  for (const dx of [-img.width, 0, img.width]) {
    wg.drawImage(img, pad + dx, pad);
    // oben und unten den Bildrand strecken statt Schwarz
    wg.drawImage(img, 0, 0, img.width, 1, pad + dx, 0, img.width, pad);
    wg.drawImage(img, 0, img.height - 1, img.width, 1, pad + dx, pad + img.height, img.width, pad);
  }
  const blurred = document.createElement("canvas");
  blurred.width = wide.width;
  blurred.height = wide.height;
  const bg = blurred.getContext("2d");
  bg.filter = `blur(${blurPx}px)`;
  bg.drawImage(wide, 0, 0);
  const c = document.createElement("canvas");
  c.width = img.width;
  c.height = img.height;
  const g = c.getContext("2d", { willReadFrequently: true });
  g.drawImage(blurred, pad, pad, img.width, img.height, 0, 0, img.width, img.height);
  const W = c.width, H = c.height, B = Math.floor(W * blendShare);
  const d = g.getImageData(0, 0, W, H);
  const px = d.data;
  for (let y = 0; y < H; y++) {
    const row = y * W * 4;
    for (let x = 0; x < B; x++) {
      const w = 0.5 * (1 - x / B) ** 1.5; // am Rand 50:50, nach innen auslaufend
      const l = row + x * 4, r = row + (W - 1 - x) * 4;
      for (let ch = 0; ch < 3; ch++) {
        const a = px[l + ch], b = px[r + ch];
        px[l + ch] = a + (b - a) * w;
        px[r + ch] = b + (a - b) * w;
      }
    }
  }
  g.putImageData(d, 0, 0);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

// hooks.onFlash(delay): ein Blitz ist gefallen, der Donner folgt nach delay Sekunden
export function createWorld(container, hooks = {}) {
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.1;
  container.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(60, window.innerWidth / window.innerHeight, 0.1, 400);

  // --- Licht (wirkt auf die festen Modelle beim Verdichten) ---
  const hemi = new THREE.HemisphereLight("#6a5acd", "#050308", 1.2);
  const sun = new THREE.DirectionalLight("#6a5acd", 1.6);
  sun.position.set(6, 12, 4);
  scene.add(hemi, sun, new THREE.AmbientLight("#ffffff", 0.25));

  // --- Nebel und Hintergrund ---
  scene.fog = new THREE.FogExp2("#0b0816", 0.04);
  scene.background = new THREE.Color("#0b0816");

  // --- Himmel: zwei Kugeln zum Überblenden, gedimmt und in Licht und Gefühl getönt ---
  const skies = [0, 1].map(() => {
    const mesh = new THREE.Mesh(
      new THREE.SphereGeometry(150, 64, 32),
      new THREE.MeshBasicMaterial({ side: THREE.BackSide, transparent: true, opacity: 0, fog: false, depthWrite: false }),
    );
    mesh.renderOrder = -1;
    // Die Bildnaht liegt bei der Kugel auf der -x-Seite; gedreht liegt sie hinter dem Publikum (+z)
    mesh.rotation.y = Math.PI / 2;
    scene.add(mesh);
    return mesh;
  });
  let activeSky = 0;
  let skyUrl = null;
  const texLoader = new THREE.TextureLoader();

  // --- Boden aus Partikeln ---
  const GRID = 230, SPAN = 70;
  const gPos = new Float32Array(GRID * GRID * 3);
  const gRand = new Float32Array(GRID * GRID * 4);
  for (let i = 0; i < GRID * GRID; i++) {
    const gx = i % GRID, gz = Math.floor(i / GRID);
    gPos[i * 3] = ((gx + Math.random()) / GRID - 0.5) * SPAN;
    gPos[i * 3 + 2] = ((gz + Math.random()) / GRID - 0.5) * SPAN;
    gRand.set([Math.random(), Math.random(), Math.random(), Math.random()], i * 4);
  }
  const gGeo = new THREE.BufferGeometry();
  gGeo.setAttribute("position", new THREE.BufferAttribute(gPos, 3));
  gGeo.setAttribute("aRand", new THREE.BufferAttribute(gRand, 4));
  gGeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), SPAN);
  const gU = {
    uTime: { value: 0 },
    uVoice: VOICE,
    uScale: pointScale,
    uFogDensity: { value: 0.04 },
    uRadius: { value: SPAN / 2 },
    uW0: { value: new THREE.Vector3(1, 0, 0) },
    uW1: { value: new THREE.Vector3(0, 0, 0) },
    uLight: { value: new THREE.Color("#6a5acd") },
    uEmo: { value: new THREE.Color("#b9a8ff") },
    uDof: dof,
    uShadows: { value: Array.from({ length: MAX_SHADOWS }, () => new THREE.Vector4()) },
    uShadowCount: { value: 0 },
  };
  const ground = new THREE.Points(
    gGeo,
    new THREE.ShaderMaterial({
      uniforms: gU, vertexShader: GROUND_VERT, fragmentShader: GROUND_FRAG,
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    }),
  );
  scene.add(ground);
  const groundW = new Float32Array(6);
  groundW[0] = 1;

  // --- Wetter ---
  const weather = new Weather(scene, (delay) => hooks.onFlash?.(delay));

  // --- Schwebender Staub ---
  const dustCount = 2200;
  const dustPos = new Float32Array(dustCount * 3);
  for (let i = 0; i < dustCount; i++) {
    dustPos[i * 3] = (Math.random() - 0.5) * 40;
    dustPos[i * 3 + 1] = Math.random() * 14;
    dustPos[i * 3 + 2] = (Math.random() - 0.5) * 40;
  }
  const dustGeo = new THREE.BufferGeometry();
  dustGeo.setAttribute("position", new THREE.BufferAttribute(dustPos, 3));
  const dust = new THREE.Points(
    dustGeo,
    new THREE.PointsMaterial({ size: 0.08, map: dot, color: "#b9a8ff", transparent: true, opacity: 0.55, depthWrite: false, blending: THREE.AdditiveBlending }),
  );
  scene.add(dust);

  // --- Nachbearbeitung: Leuchten ---
  const composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  const bloom = new UnrealBloomPass(new THREE.Vector2(window.innerWidth, window.innerHeight), 0.8, 0.5, 0.45);
  composer.addPass(bloom);
  composer.addPass(new OutputPass());
  const dream = new ShaderPass(DREAM_PASS);
  composer.addPass(dream);

  // --- Zielwerte, die pro Bild angesteuert werden ---
  const target = {
    light: new THREE.Color("#6a5acd"),
    fogDensity: 0.04,
    ground: "void",
    arousal: 0.3,
    valence: 0,
    emotion: "neutral",
    intensity: 0,
  };
  const emoA = new THREE.Color("#6a5acd");
  const emoB = new THREE.Color("#b9a8ff");
  const deep = new THREE.Color("#0b0816");

  function setScene(s, mood) {
    target.light.set(s.light_color || "#6a5acd");
    target.fogDensity = 0.012 + (s.fog ?? 0.35) * 0.08;
    target.ground = GROUND_TYPES.includes(s.ground) ? s.ground : "void";
    weather.set(s.weather);
    // Kein Himmel mehr (die Welt kehrt in den leeren Raum zurück): beide Kugeln blenden aus
    if (!s.sky_url && skyUrl) {
      skyUrl = null;
      activeSky = 1 - activeSky;
      skies[activeSky].material.map?.dispose();
      skies[activeSky].material.map = null;
      skies[activeSky].material.needsUpdate = true;
    }
    if (mood) {
      target.arousal = mood.arousal ?? 0.3;
      target.valence = mood.valence ?? 0;
      target.emotion = mood.emotion || "neutral";
      target.intensity = mood.intensity ?? 0;
    }
    if (s.sky_url && s.sky_url !== skyUrl) {
      skyUrl = s.sky_url;
      texLoader.load(skyUrl, (raw) => {
        const tex = seamlessSky(raw.image);
        raw.dispose();
        activeSky = 1 - activeSky;
        const m = skies[activeSky].material;
        m.map?.dispose();
        m.map = tex;
        m.needsUpdate = true;
      });
    }
  }

  window.addEventListener("resize", () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
    composer.setSize(window.innerWidth, window.innerHeight);
    dream.uniforms.uAspect.value = camera.aspect;
  });
  dream.uniforms.uAspect.value = camera.aspect;

  let orbit = Math.PI / 2;
  // Blickpunkt der Kamera: die Weltmitte, oder ein Stück zu dem hin, was gerade frisch geträumt wird
  const CENTER = new THREE.Vector3(0, 2.2, 0);
  const look = new THREE.Vector3();
  const focusAt = CENTER.clone();
  let focusW = 0;
  const tmp = new THREE.Color();
  const lit = new THREE.Color();

  // shadows: Liste [x, z, Radius, Stärke] der Objekte; focus: Stelle des frisch Geträumten oder null
  // dream: Traumzeit (rules.js), in Zeitlupe läuft sie langsamer; die Kamera behält ihr Tempo
  function update(dt, t, shadows = [], focus = null, dreamTime = { dt, t }) {
    const k = 1 - Math.exp(-dt * 0.6); // weiches Annähern, ca. 5 s bis zum Ziel
    const pal = palette(target.emotion);
    const strength = Math.min(1, target.intensity);

    // Gefühlsfarben gleiten zur neuen Palette
    emoA.lerp(pal.a, k * 0.7);
    emoB.lerp(pal.b, k * 0.7);
    deep.lerp(tmp.copy(palette("neutral").deep).lerp(pal.deep, 0.3 + 0.7 * strength), k * 0.7);

    // Licht: Szenenfarbe, je nach Stärke des Gefühls in dessen Farbe gezogen
    lit.copy(target.light).lerp(emoA, strength * 0.45);
    const brightness = 1.0 + target.valence * 0.35;
    hemi.color.lerp(lit, k);
    sun.color.lerp(lit, k);
    hemi.intensity += (1.2 * brightness - hemi.intensity) * k;
    sun.intensity += (1.6 * brightness - sun.intensity) * k;

    // Nebel und Hintergrund: die dunkle Farbe des Gefühls, leicht mit dem Licht gemischt
    tmp.copy(deep).lerp(lit, 0.08 + Math.max(0, target.valence) * 0.05);
    scene.fog.color.lerp(tmp, k);
    scene.background.copy(scene.fog.color);
    scene.fog.density += (target.fogDensity - scene.fog.density) * k;

    // Boden: Gewichte der Typen blenden über, Licht und Gefühl färben
    GROUND_TYPES.forEach((g, i) => {
      groundW[i] += ((g === target.ground ? 1 : 0) - groundW[i]) * (1 - Math.exp(-dt * 0.4));
    });
    gU.uW0.value.set(groundW[0], groundW[1], groundW[2]);
    gU.uW1.value.set(groundW[3], groundW[4], groundW[5]);
    gU.uLight.value.copy(hemi.color);
    gU.uEmo.value.copy(emoB);
    gU.uTime.value = dreamTime.t;
    gU.uFogDensity.value = scene.fog.density;

    // Himmel: gedimmt und getönt; der Nebel legt sich wie ein Schleier davor
    tmp.set("#ffffff").lerp(lit, 0.5).lerp(emoA, strength * 0.25).multiplyScalar(0.42);
    skies.forEach((sky, i) => {
      sky.material.color.copy(tmp);
      const want = i === activeSky && sky.material.map ? Math.min(0.7, 1 - scene.fog.density * 5) : 0;
      sky.material.opacity += (Math.max(0, want) - sky.material.opacity) * (1 - Math.exp(-dt * 0.3));
      sky.rotation.y = Math.PI / 2 + Math.sin(t * 0.01) * 0.25; // leichtes Treiben
    });

    // Staub treibt, schneller bei aufgewühlter Stimmung
    dust.material.color.lerp(tmp.copy(emoB).lerp(hemi.color, 0.3), k);
    dust.rotation.y += dreamTime.dt * (0.01 + target.arousal * 0.04);

    // Schatten
    const n = Math.min(MAX_SHADOWS, shadows.length);
    for (let i = 0; i < n; i++) gU.uShadows.value[i].set(...shadows[i]);
    gU.uShadowCount.value = n;

    // Wetter und Blitz: der Blitz hellt Licht, Hintergrund und Leuchten kurz auf
    const flash = weather.update(dt, t, scene.fog.density, dreamTime.t);
    hemi.intensity += flash * 5;
    dream.uniforms.uFlash.value = flash;

    // Kamera kreist langsam um die Welt; schneller bei aufgewühlter Stimmung. Start vorn (+z).
    // Entsteht gerade ein Traum, fährt sie langsamer und wendet sich ihm zu, danach weiter zur Mitte.
    if (focus) {
      if (focusW < 0.02) focusAt.copy(focus);
      else focusAt.lerp(focus, 1 - Math.exp(-dt * 0.8));
    }
    focusW += ((focus ? 1 : 0) - focusW) * (1 - Math.exp(-dt * (focus ? 0.5 : 0.2)));
    orbit += dt * (0.025 + target.arousal * 0.04) * (1 - 0.8 * focusW);
    camera.position.set(Math.cos(orbit) * 13, 3.2 + Math.sin(t * 0.07) * 0.8, Math.sin(orbit) * 13);
    camera.lookAt(look.copy(CENTER).lerp(focusAt, 0.6 * focusW));

    dream.uniforms.uTime.value = t;
    dream.uniforms.uGrain.value = 0.045 + target.arousal * 0.03;

    bloom.strength = 0.5 + target.arousal * 0.35 + strength * 0.25 + flash * 0.8;
    composer.render();
    hemi.intensity -= flash * 5;
  }

  return {
    scene, camera, setScene, update,
    fogDensity: () => scene.fog.density,
    weatherAmount: (kind) => weather.amount(kind),
    weather,
  };
}
