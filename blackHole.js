/**
 * blackHole.js  — Cinematic Sci-Fi Edition
 * ─────────────────────────────────────────
 * Realistic black-hole renderer built on Three.js particle systems
 * and custom GLSL shaders.
 *
 * Visual redesign goals:
 *   – Dark, moody palette (deep teals, cold blues, dim purples)
 *   – Low-brightness accretion disk (no blinding orange/yellow/white)
 *   – Razor-thin photon ring, barely visible unless you look
 *   – Subtle lensing arcs   – faint relativistic jets
 *   – Event horizon: pure void with a barely-there chromatic edge
 *
 * Visual components:
 *   1. Event Horizon  – a pure-dark sphere
 *   2. Accretion Disk – orbiting plasma, cool teal→dim cyan palette
 *   3. Photon Ring    – razor-thin ring at Schwarzschild radius
 *   4. Gravitational Lensing Halo – faint arcs above/below
 *   5. Relativistic Jets – very subtle particle streams along spin axis
 *   6. Outer Dust Haze  – dim dusty ring floating at the disk edge
 *
 * Behaviour driven by hand gestures (via HandTracking.state):
 *   open palm  → black hole forms, begins devouring nearby stars
 *   fist       → black hole collapses, Hawking-radiation burst outward
 *   pinch      → grow / shrink the black hole
 *   hand gone  → slowly fade & release stars
 */
import * as THREE from 'three';

// ═══════════════════════════════════════════════════════════════
//  TUNING CONSTANTS
// ═══════════════════════════════════════════════════════════════
const DISK_PARTICLES    = 5000;     // accretion disk
const RING_PARTICLES    = 800;      // photon ring
const JET_PARTICLES     = 350;      // relativistic jets
const LENSING_PARTICLES = 280;      // gravitational lensing arcs
const DUST_PARTICLES    = 600;      // outer dust haze ring

const EVENT_HORIZON_R   = 0.58;     // visual radius of the dark sphere
const DISK_INNER        = 0.72;     // ISCO
const DISK_OUTER        = 3.4;      // outer disk edge
const PHOTON_RING_R     = 0.65;     // photon sphere radius
const JET_HEIGHT        = 4.5;
const JET_SPREAD        = 0.16;

const DISK_SPEED        = 1.1;      // base angular velocity
const INSPIRAL_RATE     = 0.075;
const FADE_SPEED        = 0.4;

const STAR_DEVOUR_RADIUS = 5.5;
const STAR_PULL_STRENGTH = 2.8;
const STAR_RESPAWN_DELAY = 7.0;

// ═══════════════════════════════════════════════════════════════
//  STATE
// ═══════════════════════════════════════════════════════════════
let bhState = 'IDLE';
let bhAlpha = 0;
let bhScale = 0;
let explosionTimer = 0;
let pinchScale = 1;
let targetX = 0, targetY = 0;
let curX = 0, curY = 0;

// ═══════════════════════════════════════════════════════════════
//  THREE OBJECTS
// ═══════════════════════════════════════════════════════════════
let horizonMesh;
let diskGeo, diskMat, diskPts;
let ringGeo, ringMat, ringPts;
let jetGeo,  jetMat,  jetPts;
let lensGeo, lensMat, lensPts;
let dustGeo, dustMat, dustPts;

let dAngles, dRadii, dSpeeds, dHeights;
let rAngles, rSpeeds;
let jVel;
let lAngles, lSpeeds;
let dustAngles, dustRadii, dustSpeeds;

// ═══════════════════════════════════════════════════════════════
//  SHADERS
// ═══════════════════════════════════════════════════════════════

// ── Accretion disk: cold plasma — deep teal/cyan with dim glow ─
const diskVS = /* glsl */ `
  attribute float aAlpha;
  attribute float aSize;
  attribute float aTemp;
  varying float vAlpha;
  varying float vTemp;
  varying vec3  vPos;
  void main() {
    vAlpha = aAlpha;
    vTemp  = aTemp;
    vPos   = position;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = aSize * (260.0 / -mv.z);
    gl_Position  = projectionMatrix * mv;
  }
`;
const diskFS = /* glsl */ `
  varying float vAlpha;
  varying float vTemp;
  varying vec3  vPos;
  void main() {
    float d = length(gl_PointCoord - 0.5) * 2.0;
    if (d > 1.0) discard;
    float glow = exp(-d * d * 4.5);

    // Sci-fi palette: cool outer (dim dusty purple) → hot inner (deep teal/cyan)
    // Deliberately low brightness — no orange, no yellow, no white
    vec3 outerDust = vec3(0.12, 0.07, 0.22);  // deep indigo/violet dust
    vec3 midTeal   = vec3(0.05, 0.28, 0.38);  // dark teal
    vec3 innerCyan = vec3(0.08, 0.52, 0.60);  // cool cyan (hottest inner edge)
    vec3 col;
    if (vTemp < 0.5) col = mix(outerDust, midTeal, vTemp * 2.0);
    else             col = mix(midTeal, innerCyan, (vTemp - 0.5) * 2.0);

    // Subtle Doppler brightening on approach side (left → bluer, right → dimmer)
    float doppler = clamp(vPos.x * 0.1 + 0.5, 0.0, 1.0);
    col = mix(col * 0.55, col * 1.25, doppler);

    // Overall: multiply by modest 1.2 — NOT the original 2.0
    gl_FragColor = vec4(col * glow * 1.2, vAlpha * glow);
  }
`;

// ── Photon ring: barely-there thin ring, cold white-blue ──────
const ringVS = /* glsl */ `
  attribute float aAlpha;
  varying float vAlpha;
  void main() {
    vAlpha = aAlpha;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = 2.2 * (200.0 / -mv.z);
    gl_Position  = projectionMatrix * mv;
  }
`;
const ringFS = /* glsl */ `
  varying float vAlpha;
  void main() {
    float d = length(gl_PointCoord - 0.5) * 2.0;
    if (d > 1.0) discard;
    float g = exp(-d * d * 7.0);
    // Cold blue-white, dimmed — sci-fi photon ring, not a floodlight
    vec3 col = vec3(0.55, 0.78, 1.0);
    gl_FragColor = vec4(col * 1.4 * g, vAlpha * g * 0.85);
  }
`;

// ── Relativistic jets: faint ice-blue streams ─────────────────
const jetVS = /* glsl */ `
  attribute float aAlpha;
  varying float vAlpha;
  void main() {
    vAlpha = aAlpha;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = 1.8 * (170.0 / -mv.z);
    gl_Position  = projectionMatrix * mv;
  }
`;
const jetFS = /* glsl */ `
  varying float vAlpha;
  void main() {
    float d = length(gl_PointCoord - 0.5) * 2.0;
    if (d > 1.0) discard;
    float g = exp(-d * d * 5.0);
    vec3 col = vec3(0.22, 0.42, 0.75);   // dim steel-blue
    gl_FragColor = vec4(col * 1.3 * g, vAlpha * g * 0.45);
  }
`;

// ── Gravitational lensing arcs: very subtle violet shimmer ────
const lensVS = /* glsl */ `
  attribute float aAlpha;
  varying float vAlpha;
  void main() {
    vAlpha = aAlpha;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = 2.0 * (190.0 / -mv.z);
    gl_Position  = projectionMatrix * mv;
  }
`;
const lensFS = /* glsl */ `
  varying float vAlpha;
  void main() {
    float d = length(gl_PointCoord - 0.5) * 2.0;
    if (d > 1.0) discard;
    float g = exp(-d * d * 4.0);
    vec3 col = vec3(0.30, 0.20, 0.55);   // muted deep violet
    gl_FragColor = vec4(col * 1.0 * g, vAlpha * g * 0.35);
  }
`;

// ── Outer dust haze: very dim dusty particles at disk edge ────
const dustVS = /* glsl */ `
  attribute float aAlpha;
  varying float vAlpha;
  void main() {
    vAlpha = aAlpha;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = 3.5 * (240.0 / -mv.z);
    gl_Position  = projectionMatrix * mv;
  }
`;
const dustFS = /* glsl */ `
  varying float vAlpha;
  void main() {
    float d = length(gl_PointCoord - 0.5) * 2.0;
    if (d > 1.0) discard;
    float g = exp(-d * d * 1.8);
    vec3 col = vec3(0.10, 0.08, 0.18);   // near-black indigo dust
    gl_FragColor = vec4(col * 0.9 * g, vAlpha * g * 0.22);
  }
`;

// ── Event horizon: pure void, barely-there chromatic rim ──────
const horizonVS = /* glsl */ `
  varying vec3 vNormal;
  varying vec3 vViewDir;
  void main() {
    vNormal  = normalize(normalMatrix * normal);
    vec4 mv  = modelViewMatrix * vec4(position, 1.0);
    vViewDir = normalize(-mv.xyz);
    gl_Position = projectionMatrix * mv;
  }
`;
const horizonFS = /* glsl */ `
  uniform float uAlpha;
  varying vec3 vNormal;
  varying vec3 vViewDir;
  void main() {
    float rim = 1.0 - max(dot(vNormal, vViewDir), 0.0);
    // Very thin chromatic aberration rim (no bright floodlight)
    float edge = pow(rim, 9.0) * 0.9;
    // Cool blue-violet iridescent edge — sci-fi singularity
    vec3 edgeCol = vec3(0.18, 0.35, 0.72);
    vec3 col = edgeCol * edge;
    gl_FragColor = vec4(col * uAlpha, uAlpha);
  }
`;

// ═══════════════════════════════════════════════════════════════
//  HELPER: create particle system
// ═══════════════════════════════════════════════════════════════
function makeParticleSystem(count, vs, fs, extraAttribs) {
  const pos = new Float32Array(count * 3);
  const alp = new Float32Array(count);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('aAlpha',   new THREE.BufferAttribute(alp, 1));
  if (extraAttribs) {
    for (const [name, itemSize] of Object.entries(extraAttribs)) {
      geo.setAttribute(name, new THREE.BufferAttribute(new Float32Array(count * itemSize), itemSize));
    }
  }
  const mat = new THREE.ShaderMaterial({
    vertexShader: vs, fragmentShader: fs,
    transparent: true, depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const pts = new THREE.Points(geo, mat);
  pts.frustumCulled = false;
  return { geo, mat, pts };
}

// ═══════════════════════════════════════════════════════════════
//  CREATE
// ═══════════════════════════════════════════════════════════════
function create(scene) {
  // ── Event Horizon (dark sphere) ────────────────────────────
  const horizonGeo = new THREE.SphereGeometry(EVENT_HORIZON_R, 64, 64);
  const horizonMat = new THREE.ShaderMaterial({
    vertexShader: horizonVS,
    fragmentShader: horizonFS,
    uniforms: { uAlpha: { value: 0 } },
    transparent: true,
    depthWrite: true,
    side: THREE.FrontSide,
  });
  horizonMesh = new THREE.Mesh(horizonGeo, horizonMat);
  horizonMesh.renderOrder = 10;
  scene.add(horizonMesh);

  // ── Accretion Disk ─────────────────────────────────────────
  const disk = makeParticleSystem(DISK_PARTICLES, diskVS, diskFS, { aSize: 1, aTemp: 1 });
  diskGeo = disk.geo; diskMat = disk.mat; diskPts = disk.pts;
  scene.add(diskPts);

  dAngles  = new Float32Array(DISK_PARTICLES);
  dRadii   = new Float32Array(DISK_PARTICLES);
  dSpeeds  = new Float32Array(DISK_PARTICLES);
  dHeights = new Float32Array(DISK_PARTICLES);
  const dSizes = diskGeo.getAttribute('aSize');
  const dTemps = diskGeo.getAttribute('aTemp');

  for (let i = 0; i < DISK_PARTICLES; i++) {
    dAngles[i]  = Math.random() * Math.PI * 2;
    const u = Math.random();
    dRadii[i]   = DISK_INNER + (DISK_OUTER - DISK_INNER) * (u * u);
    dSpeeds[i]  = DISK_SPEED * Math.pow(DISK_INNER / dRadii[i], 1.5) * (0.8 + Math.random() * 0.4);
    dHeights[i] = (Math.random() - 0.5) * 0.1;
    dSizes.array[i] = 0.018 + Math.random() * 0.045;  // smaller particles
    dTemps.array[i] = 1.0 - (dRadii[i] - DISK_INNER) / (DISK_OUTER - DISK_INNER);
  }
  dSizes.needsUpdate = true;
  dTemps.needsUpdate = true;

  // ── Photon Ring ────────────────────────────────────────────
  const ring = makeParticleSystem(RING_PARTICLES, ringVS, ringFS);
  ringGeo = ring.geo; ringMat = ring.mat; ringPts = ring.pts;
  scene.add(ringPts);

  rAngles = new Float32Array(RING_PARTICLES);
  rSpeeds = new Float32Array(RING_PARTICLES);
  for (let i = 0; i < RING_PARTICLES; i++) {
    rAngles[i] = Math.random() * Math.PI * 2;
    rSpeeds[i] = 2.8 + Math.random() * 1.2;
  }

  // ── Relativistic Jets ──────────────────────────────────────
  const jet = makeParticleSystem(JET_PARTICLES, jetVS, jetFS);
  jetGeo = jet.geo; jetMat = jet.mat; jetPts = jet.pts;
  scene.add(jetPts);

  jVel = new Float32Array(JET_PARTICLES * 3);
  for (let i = 0; i < JET_PARTICLES; i++) resetJetParticle(i);

  // ── Gravitational Lensing Arcs ─────────────────────────────
  const lens = makeParticleSystem(LENSING_PARTICLES, lensVS, lensFS);
  lensGeo = lens.geo; lensMat = lens.mat; lensPts = lens.pts;
  scene.add(lensPts);

  lAngles = new Float32Array(LENSING_PARTICLES);
  lSpeeds = new Float32Array(LENSING_PARTICLES);
  for (let i = 0; i < LENSING_PARTICLES; i++) {
    lAngles[i] = Math.random() * Math.PI * 2;
    lSpeeds[i] = 0.5 + Math.random() * 0.35;
  }

  // ── Outer Dust Haze ────────────────────────────────────────
  const dust = makeParticleSystem(DUST_PARTICLES, dustVS, dustFS);
  dustGeo = dust.geo; dustMat = dust.mat; dustPts = dust.pts;
  scene.add(dustPts);

  dustAngles = new Float32Array(DUST_PARTICLES);
  dustRadii  = new Float32Array(DUST_PARTICLES);
  dustSpeeds = new Float32Array(DUST_PARTICLES);
  for (let i = 0; i < DUST_PARTICLES; i++) {
    dustAngles[i] = Math.random() * Math.PI * 2;
    // Spread beyond the disk outer edge
    dustRadii[i]  = DISK_OUTER * (0.85 + Math.random() * 0.7);
    dustSpeeds[i] = 0.18 + Math.random() * 0.12;
  }
}

// ── Reset helpers ────────────────────────────────────────────
function resetJetParticle(i) {
  const i3 = i * 3;
  const dir = i < JET_PARTICLES / 2 ? 1 : -1;
  const a   = Math.random() * Math.PI * 2;
  const r   = Math.random() * JET_SPREAD;
  const pos = jetGeo.getAttribute('position');
  pos.array[i3]     = Math.cos(a) * r;
  pos.array[i3 + 1] = dir * Math.random() * 0.25;
  pos.array[i3 + 2] = Math.sin(a) * r;

  const speed = 1.8 + Math.random() * 2.5;
  jVel[i3]     = Math.cos(a) * r * 0.25;
  jVel[i3 + 1] = dir * speed;
  jVel[i3 + 2] = Math.sin(a) * r * 0.25;
}

// ═══════════════════════════════════════════════════════════════
//  UPDATE  (called every frame)
// ═══════════════════════════════════════════════════════════════
function update(dt, hand, stars) {
  if (!diskGeo) return;

  // ── State machine ──────────────────────────────────────────
  switch (bhState) {
    case 'IDLE':
      if (hand.detected && (hand.gesture === 'open' || hand.gesture === 'pinch'))
        bhState = 'OPENING';
      break;
    case 'OPENING':
      bhAlpha = Math.min(bhAlpha + dt * 1.2, 1);
      bhScale = Math.min(bhScale + dt * 1.6, 1);
      if (bhAlpha >= 1) bhState = 'ACTIVE';
      if (!hand.detected) bhState = 'FADING';
      if (hand.gesture === 'fist') { bhState = 'COLLAPSING'; explosionTimer = 0; }
      break;
    case 'ACTIVE':
      bhAlpha = 1;
      if (!hand.detected) bhState = 'FADING';
      if (hand.gesture === 'fist') { bhState = 'COLLAPSING'; explosionTimer = 0; }
      break;
    case 'COLLAPSING':
      explosionTimer += dt;
      bhAlpha = Math.max(bhAlpha - dt * 0.7, 0);
      if (bhAlpha <= 0) { bhState = 'IDLE'; bhScale = 0; }
      if (hand.detected && hand.gesture === 'open' && explosionTimer > 0.5)
        bhState = 'OPENING';
      break;
    case 'FADING':
      bhAlpha = Math.max(bhAlpha - dt * FADE_SPEED, 0);
      bhScale = Math.max(bhScale - dt * 0.4, 0);
      if (bhAlpha <= 0) { bhState = 'IDLE'; bhScale = 0; }
      if (hand.detected && (hand.gesture === 'open' || hand.gesture === 'pinch'))
        bhState = 'OPENING';
      break;
  }

  // ── Pinch scaling ──────────────────────────────────────────
  if (hand.gesture === 'pinch') {
    const p = 1.0 - Math.min(hand.pinchDist / 0.15, 1);
    pinchScale = 1.0 + p * 1.8;
  } else {
    pinchScale += (1 - pinchScale) * dt * 3;
  }

  // ── Hand → world position ─────────────────────────────────
  if (hand.detected) {
    targetX = -(hand.smoothX - 0.5) * 10;
    targetY = -(hand.smoothY - 0.5) * 7;
  }
  curX += (targetX - curX) * Math.min(dt * 6, 1);
  curY += (targetY - curY) * Math.min(dt * 6, 1);

  const S = bhScale * pinchScale;

  // ── Event Horizon sphere ───────────────────────────────────
  horizonMesh.position.set(curX, curY, 0);
  horizonMesh.scale.setScalar(S);
  horizonMesh.material.uniforms.uAlpha.value = bhAlpha;

  // ── Sub-systems ────────────────────────────────────────────
  updateDisk(dt, S);
  updateRing(dt, S);
  updateJets(dt, S);
  updateLensing(dt, S);
  updateDust(dt, S);

  if (stars) updateStars(dt, stars, S);
}

// ─────────────────────────────────────────────────────────────
function updateDisk(dt, S) {
  const pos  = diskGeo.getAttribute('position');
  const alp  = diskGeo.getAttribute('aAlpha');
  const temp = diskGeo.getAttribute('aTemp');
  const isCollapsing = bhState === 'COLLAPSING';

  for (let i = 0; i < DISK_PARTICLES; i++) {
    const i3 = i * 3;

    if (isCollapsing && explosionTimer < 0.05) {
      const px = pos.array[i3] - curX, py = pos.array[i3 + 1] - curY;
      const len = Math.sqrt(px * px + py * py) || 1;
      const f = 5.0 * (0.5 + Math.random());
      dSpeeds[i] = 0;
      pos.array[i3]     += (px / len) * f * dt * 60;
      pos.array[i3 + 1] += (py / len) * f * dt * 60;
      pos.array[i3 + 2] += (Math.random() - 0.5) * f * dt * 25;
    }

    if (!isCollapsing) {
      dAngles[i] += dSpeeds[i] * dt;
      dRadii[i] -= INSPIRAL_RATE * dt * (0.5 + Math.random() * 0.5);
      if (dRadii[i] < DISK_INNER * 0.4) {
        dRadii[i] = DISK_INNER + (DISK_OUTER - DISK_INNER) * (0.6 + Math.random() * 0.4);
        dAngles[i] = Math.random() * Math.PI * 2;
        dSpeeds[i] = DISK_SPEED * Math.pow(DISK_INNER / dRadii[i], 1.5) * (0.8 + Math.random() * 0.4);
      }
      const r  = dRadii[i] * S;
      const a  = dAngles[i];
      const tilt = 0.20;
      pos.array[i3]     = Math.cos(a) * r + curX;
      pos.array[i3 + 1] = Math.sin(a) * r * Math.cos(tilt) + dHeights[i] * S + curY;
      pos.array[i3 + 2] = Math.sin(a) * r * Math.sin(tilt);

      temp.array[i] = 1.0 - (dRadii[i] - DISK_INNER) / (DISK_OUTER - DISK_INNER);
    }

    // Dimmer overall alpha — 0.35 base instead of 0.5
    alp.array[i] = bhAlpha * (0.35 + temp.array[i] * 0.45);
  }
  pos.needsUpdate  = true;
  alp.needsUpdate  = true;
  temp.needsUpdate = true;
}

// ─────────────────────────────────────────────────────────────
function updateRing(dt, S) {
  const pos = ringGeo.getAttribute('position');
  const alp = ringGeo.getAttribute('aAlpha');
  const r0  = PHOTON_RING_R * S;

  for (let i = 0; i < RING_PARTICLES; i++) {
    rAngles[i] += rSpeeds[i] * dt;
    const a  = rAngles[i];
    const tilt = 0.20;
    const wobble = Math.sin(a * 3 + rSpeeds[i]) * 0.012 * S;
    const r  = r0 + wobble;
    const i3 = i * 3;
    pos.array[i3]     = Math.cos(a) * r + curX;
    pos.array[i3 + 1] = Math.sin(a) * r * Math.cos(tilt) + curY;
    pos.array[i3 + 2] = Math.sin(a) * r * Math.sin(tilt);
    // Subtle flicker — much dimmer than original
    alp.array[i] = bhAlpha * (0.38 + Math.sin(a * 5) * 0.15);
  }
  pos.needsUpdate = true;
  alp.needsUpdate = true;
}

// ─────────────────────────────────────────────────────────────
function updateJets(dt, S) {
  const pos = jetGeo.getAttribute('position');
  const alp = jetGeo.getAttribute('aAlpha');

  for (let i = 0; i < JET_PARTICLES; i++) {
    const i3 = i * 3;
    pos.array[i3]     += jVel[i3] * dt * S;
    pos.array[i3 + 1] += jVel[i3 + 1] * dt * S;
    pos.array[i3 + 2] += jVel[i3 + 2] * dt * S;

    const dy = pos.array[i3 + 1] - curY;
    const distY = Math.abs(dy);
    alp.array[i] = bhAlpha * Math.max(0, 1 - distY / (JET_HEIGHT * S + 0.01)) * 0.35;

    if (distY > JET_HEIGHT * S || bhAlpha < 0.05) {
      resetJetParticle(i);
      pos.array[i3]     += curX;
      pos.array[i3 + 1] += curY;
    }
  }
  pos.needsUpdate = true;
  alp.needsUpdate = true;
}

// ─────────────────────────────────────────────────────────────
function updateLensing(dt, S) {
  const pos = lensGeo.getAttribute('position');
  const alp = lensGeo.getAttribute('aAlpha');
  const lR  = (DISK_OUTER * 0.55 + EVENT_HORIZON_R) * S;

  for (let i = 0; i < LENSING_PARTICLES; i++) {
    lAngles[i] += lSpeeds[i] * dt;
    const a  = lAngles[i];
    const i3 = i * 3;
    const hSign = i < LENSING_PARTICLES / 2 ? 1 : -1;
    const arcR = lR * (1.0 + 0.12 * Math.sin(a * 2));
    pos.array[i3]     = Math.cos(a) * arcR + curX;
    pos.array[i3 + 1] = hSign * Math.abs(Math.sin(a)) * arcR * 0.40 + curY;
    pos.array[i3 + 2] = Math.sin(a) * arcR * 0.12;
    alp.array[i] = bhAlpha * 0.22 * (0.4 + 0.6 * Math.sin(a * 3));
  }
  pos.needsUpdate = true;
  alp.needsUpdate = true;
}

// ─────────────────────────────────────────────────────────────
function updateDust(dt, S) {
  const pos = dustGeo.getAttribute('position');
  const alp = dustGeo.getAttribute('aAlpha');

  for (let i = 0; i < DUST_PARTICLES; i++) {
    dustAngles[i] += dustSpeeds[i] * dt;
    const a  = dustAngles[i];
    const r  = dustRadii[i] * S;
    const i3 = i * 3;
    const tilt = 0.18;
    pos.array[i3]     = Math.cos(a) * r + curX;
    pos.array[i3 + 1] = Math.sin(a) * r * Math.cos(tilt) + curY;
    pos.array[i3 + 2] = Math.sin(a) * r * Math.sin(tilt);
    alp.array[i] = bhAlpha * 0.55;
  }
  pos.needsUpdate = true;
  alp.needsUpdate = true;
}

// ═══════════════════════════════════════════════════════════════
//  STAR DEVOURING
// ═══════════════════════════════════════════════════════════════
let starTimers   = null;
let starDevoured = null;
let starFadeIn   = null;

function updateStars(dt, stars, S) {
  const { positions, alphas, originals, count } = stars;
  if (!starTimers) {
    starTimers   = new Float32Array(count);
    starDevoured = new Uint8Array(count);
    starFadeIn   = new Float32Array(count).fill(1);
  }

  const bhActive = bhAlpha > 0.15;
  const pullR    = STAR_DEVOUR_RADIUS * S;
  const eatR     = EVENT_HORIZON_R * S * 1.3;

  for (let i = 0; i < count; i++) {
    const i3 = i * 3;

    if (starDevoured[i]) {
      starTimers[i] -= dt;
      if (starTimers[i] <= 0) {
        starDevoured[i] = 0;
        starFadeIn[i] = 0;
        positions[i3]     = originals[i3];
        positions[i3 + 1] = originals[i3 + 1];
        positions[i3 + 2] = originals[i3 + 2];
      } else {
        alphas[i] = 0;
        continue;
      }
    }

    if (starFadeIn[i] < 1) {
      starFadeIn[i] = Math.min(starFadeIn[i] + dt * 0.5, 1);
    }

    if (bhActive) {
      const dx = positions[i3]     - curX;
      const dy = positions[i3 + 1] - curY;
      const dz = positions[i3 + 2];
      const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);

      if (dist < pullR) {
        const strength = STAR_PULL_STRENGTH * bhAlpha * S * dt / (dist * dist + 0.3);
        positions[i3]     -= dx * strength;
        positions[i3 + 1] -= dy * strength;
        positions[i3 + 2] -= dz * strength * 0.3;
        positions[i3]     -= dy * strength * 0.3;
        positions[i3 + 1] += dx * strength * 0.3;

        const dimFactor = Math.max(0, (dist - eatR) / (pullR - eatR));
        alphas[i] = dimFactor * starFadeIn[i];

        if (dist < eatR) {
          starDevoured[i] = 1;
          starTimers[i] = STAR_RESPAWN_DELAY;
          alphas[i] = 0;
        }
      } else {
        alphas[i] = starFadeIn[i];
      }
    } else {
      positions[i3]     += (originals[i3]     - positions[i3])     * dt * 0.4;
      positions[i3 + 1] += (originals[i3 + 1] - positions[i3 + 1]) * dt * 0.4;
      positions[i3 + 2] += (originals[i3 + 2] - positions[i3 + 2]) * dt * 0.4;
      alphas[i] = starFadeIn[i];
    }
  }
}

// ═══════════════════════════════════════════════════════════════
//  DISPOSE
// ═══════════════════════════════════════════════════════════════
function dispose() {
  [diskGeo, ringGeo, jetGeo, lensGeo, dustGeo].forEach(g => g && g.dispose());
  [diskMat, ringMat, jetMat, lensMat, dustMat].forEach(m => m && m.dispose());
  if (horizonMesh) {
    horizonMesh.geometry.dispose();
    horizonMesh.material.dispose();
  }
}

// ═══════════════════════════════════════════════════════════════
//  PUBLIC API
// ═══════════════════════════════════════════════════════════════
export const BlackHole = {
  create,
  update,
  dispose,
  get state() { return bhState; },
  get alpha() { return bhAlpha; },
};
window.BlackHole = BlackHole;
