// Wetter als Partikel, ganz auf der Grafikkarte bewegt: Regen, Schnee, Glühwürmchen, Asche mit Glut.
// Gewitter ist Regen mit Blitzen. Jede Art blendet weich ein und aus.
import * as THREE from "three";
import { pointScale, dof } from "./objects.js";

const R = 22; // Radius des Wettergebiets um die Weltmitte
const H = 16; // Höhe

// mode: 0 Regen, 1 Schnee, 2 Glühwürmchen, 3 Asche
const VERT = /* glsl */ `
uniform float uTime, uAmount, uScale, uFogDensity;
uniform vec2 uDof;
uniform int uMode;
attribute vec4 aRand;
varying vec3 vColor;
varying float vAlpha;
varying float vStreak;

void main() {
  vec3 p = position;
  float t = uTime;
  float r = aRand.x;
  float size = 0.06;
  vec3 col = vec3(0.7, 0.78, 0.9);
  float a = 0.5;
  vStreak = 0.0;

  if (uMode == 0) {
    // Regen: schnell, leicht schräg im Wind, als Strich gezeichnet
    p.y = mod(p.y - t * (11.0 + r * 5.0), ${H.toFixed(1)});
    p.x += p.y * 0.12;
    size = 0.24;
    col = vec3(0.6, 0.7, 0.85);
    a = 0.2 + 0.2 * aRand.y;
    vStreak = 1.0;
  } else if (uMode == 1) {
    // Schnee: langsam taumelnd
    p.y = mod(p.y - t * (0.5 + r * 0.6), ${H.toFixed(1)});
    p.x += sin(t * 0.6 + aRand.y * 20.0) * 0.6;
    p.z += cos(t * 0.5 + aRand.z * 20.0) * 0.6;
    size = 0.07 + aRand.z * 0.05;
    col = vec3(0.9, 0.94, 1.0);
    a = 0.75;
  } else if (uMode == 2) {
    // Glühwürmchen: schweben in Schleifen dicht über dem Boden und blinken
    p.y = 0.3 + aRand.y * 3.5;
    p += vec3(sin(t * 0.21 * (0.5 + r) + aRand.z * 30.0), sin(t * 0.33 + r * 40.0) * 0.4, cos(t * 0.17 * (0.5 + aRand.w) + r * 30.0)) * 1.8;
    float blink = pow(max(0.0, sin(t * (0.6 + r * 0.9) + aRand.w * 40.0)), 5.0);
    size = 0.09;
    col = mix(vec3(1.0, 0.85, 0.35), vec3(0.75, 1.0, 0.45), aRand.z) * 2.5;
    a = 0.08 + blink;
  } else {
    // Asche fällt langsam und treibt; jedes siebte Teilchen ist Glut und steigt glühend auf
    bool ember = aRand.w > 0.86;
    if (ember) {
      p.y = mod(p.y + t * (0.6 + r * 0.8), ${H.toFixed(1)});
      p.x += sin(t * 0.9 + r * 30.0) * 0.5;
      size = 0.05;
      col = vec3(1.0, 0.45, 0.12) * (1.5 + sin(t * 9.0 + r * 50.0));
      a = 0.9 * (1.0 - p.y / ${H.toFixed(1)});
    } else {
      p.y = mod(p.y - t * (0.25 + r * 0.3), ${H.toFixed(1)});
      p.x += sin(t * 0.3 + aRand.y * 20.0) * 1.2;
      p.z += sin(t * 0.25 + aRand.z * 20.0) * 1.2;
      size = 0.06 + aRand.z * 0.05;
      col = vec3(0.55, 0.52, 0.5);
      a = 0.5;
    }
  }

  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  float dist = -mv.z;
  // Regenstriche nah an der Kamera nur wenig unscharf, sonst werden sie zu breiten Balken
  float coc = clamp(abs(dist - uDof.x) / uDof.x, 0.0, 1.5) * uDof.y * (vStreak > 0.5 ? 0.35 : 1.0);
  float edge = smoothstep(${R.toFixed(1)}, ${(R * 0.6).toFixed(1)}, length(p.xz));
  vColor = col;
  // ganz nah an der Kamera ausblenden
  vAlpha = smoothstep(1.5, 4.0, dist) * a * uAmount * edge * exp(-uFogDensity * uFogDensity * dist * dist * 0.5) / pow(1.0 + coc * 2.0, 1.6);
  gl_PointSize = size * (1.0 + coc * 2.0) * uScale / max(dist, 0.1);
  gl_Position = projectionMatrix * mv;
}
`;

const FRAG = /* glsl */ `
varying vec3 vColor;
varying float vAlpha;
varying float vStreak;
void main() {
  vec2 c = gl_PointCoord - 0.5;
  float a;
  if (vStreak > 0.5) a = smoothstep(0.06, 0.0, abs(c.x)) * smoothstep(0.5, 0.1, abs(c.y));
  else { a = smoothstep(0.5, 0.0, length(c)); a *= a; }
  gl_FragColor = vec4(vColor * a * vAlpha, 1.0);
}
`;

const KINDS = { rain: [0, 7000], snow: [1, 4500], fireflies: [2, 260], ash: [3, 3500] };

function makeLayer(mode, count) {
  const pos = new Float32Array(count * 3);
  const rand = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) {
    const a = Math.random() * Math.PI * 2, d = Math.sqrt(Math.random()) * R;
    pos.set([Math.cos(a) * d, Math.random() * H, Math.sin(a) * d], i * 3);
    rand.set([Math.random(), Math.random(), Math.random(), Math.random()], i * 4);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  geo.setAttribute("aRand", new THREE.BufferAttribute(rand, 4));
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, H / 2, 0), R + H);
  const u = {
    uTime: { value: 0 },
    uAmount: { value: 0 },
    uScale: pointScale,
    uFogDensity: { value: 0.04 },
    uDof: dof,
    uMode: { value: mode },
  };
  const pts = new THREE.Points(
    geo,
    new THREE.ShaderMaterial({ uniforms: u, vertexShader: VERT, fragmentShader: FRAG, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }),
  );
  pts.visible = false;
  return { pts, u };
}

export class Weather {
  constructor(scene, onFlash = () => {}) {
    this.layers = {};
    for (const [kind, [mode, count]] of Object.entries(KINDS)) {
      this.layers[kind] = makeLayer(mode, count);
      scene.add(this.layers[kind].pts);
    }
    this.kind = "clear";
    this.flash = 0;
    this.nextFlash = 0;
    this.onFlash = onFlash;
  }

  set(kind) {
    this.kind = kind || "clear";
  }

  // Stärke einer Art (0..1), z. B. für Regengeräusch
  amount(kind) {
    return this.layers[kind]?.u.uAmount.value ?? 0;
  }

  update(dt, t, fogDensity, dreamT = t) {
    const want = { rain: 0, snow: 0, fireflies: 0, ash: 0 };
    if (this.kind === "storm") want.rain = 1;
    else if (want[this.kind] !== undefined) want[this.kind] = 1;
    for (const [kind, { pts, u }] of Object.entries(this.layers)) {
      u.uAmount.value += (want[kind] - u.uAmount.value) * (1 - Math.exp(-dt * 0.35));
      u.uTime.value = dreamT;
      u.uFogDensity.value = fogDensity;
      pts.visible = u.uAmount.value > 0.01;
    }

    // Blitze: plötzlich hell, flackernd abklingend; der Donner folgt mit Verzögerung
    if (this.kind === "storm" && this.amount("rain") > 0.5 && t > this.nextFlash) {
      this.nextFlash = t + 5 + Math.random() * 10;
      this.flash = 1;
      this.onFlash(0.4 + Math.random() * 2);
    }
    this.flash *= Math.exp(-dt * 5);
    // zweites, kürzeres Aufzucken
    if (this.flash > 0.3 && this.flash < 0.35 && Math.random() < 0.5) this.flash = 0.8;
    return this.flash;
  }
}
