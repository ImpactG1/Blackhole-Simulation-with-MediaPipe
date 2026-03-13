/**
 * main.js
 * ───────
 * Application entry point — wires together Three.js scene, camera,
 * bloom post-processing, hand tracking, the interactive black-hole
 * effect, and a dense starfield that the black hole devours.
 *
 * Flow:
 *  1. Set up Three.js renderer, camera, scene
 *  2. Create a rich star background (2000+ stars, varied sizes/colours)
 *  3. Add UnrealBloomPass for cinematic glow
 *  4. Create the black-hole system
 *  5. Initialise MediaPipe hand tracking
 *  6. Render loop: hand → black hole → star devouring → bloom render
 */

// ── ES Module imports ───────────────────────────────────────
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { BlackHole } from './blackHole.js';

// HandTracking is loaded as a classic script and lives on window
const HandTracking = window.HandTracking;

// ── DOM references ────────────────────────────────────────
const loadingOverlay = document.getElementById('loading-overlay');
const hudGesture = document.getElementById('hud-gesture');
const hudPortal = document.getElementById('hud-portal');
const hudFps = document.getElementById('hud-fps');

// ══════════════════════════════════════════════════════════════
//  RENDERER + SCENE + CAMERA
// ══════════════════════════════════════════════════════════════
const renderer = new THREE.WebGLRenderer({ antialias: false, alpha: false });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.setClearColor(0x000005, 1);             // near-black deep space
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.80;
document.body.prepend(renderer.domElement);
renderer.domElement.id = 'portal-canvas';

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(
  60, window.innerWidth / window.innerHeight, 0.1, 200
);
camera.position.set(0, 0, 8);
camera.lookAt(0, 0, 0);

// Very faint ambient so the event-horizon sphere isn't lit
scene.add(new THREE.AmbientLight(0x111122, 0.15));

// ══════════════════════════════════════════════════════════════
//  STARFIELD  –  2500 stars with varied size, colour, twinkle
// ══════════════════════════════════════════════════════════════
const STAR_COUNT = 2500;

// Custom star shader with twinkle + colour variation
const starVS = /* glsl */ `
  attribute float aSize;
  attribute float aAlpha;
  attribute vec3  aColor;
  attribute float aPhase;      // twinkle phase offset
  uniform float uTime;
  varying float vAlpha;
  varying vec3  vColor;
  void main() {
    vAlpha = aAlpha * (0.75 + 0.25 * sin(uTime * 1.5 + aPhase * 6.28));
    vColor = aColor;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = aSize * (180.0 / -mv.z);
    gl_Position  = projectionMatrix * mv;
  }
`;
const starFS = /* glsl */ `
  varying float vAlpha;
  varying vec3  vColor;
  void main() {
    float d = length(gl_PointCoord - 0.5) * 2.0;
    if (d > 1.0) discard;
    // Soft glow + sharp core
    float core = exp(-d * d * 8.0);
    float halo = exp(-d * d * 2.0) * 0.35;
    float brightness = core + halo;
    gl_FragColor = vec4(vColor * brightness, vAlpha * brightness);
  }
`;

// Allocate arrays
const starPositions = new Float32Array(STAR_COUNT * 3);
const starOriginals = new Float32Array(STAR_COUNT * 3); // home positions
const starAlphas = new Float32Array(STAR_COUNT);
const starSizes = new Float32Array(STAR_COUNT);
const starColors = new Float32Array(STAR_COUNT * 3);
const starPhases = new Float32Array(STAR_COUNT);

// Background stars: white only — no coloured stars visible
const STAR_PALETTE = [
  [1.0, 1.0, 1.0],    // pure white
  [0.92, 0.95, 1.0],  // cool white (slight blue tint)
  [1.0, 0.97, 0.94],  // warm white (barely perceptible)
  [0.88, 0.92, 1.0],  // faint blue-white
  [0.96, 0.98, 1.0],  // off-white
];

for (let i = 0; i < STAR_COUNT; i++) {
  const i3 = i * 3;
  // Distribute stars in a deep box around the camera
  starPositions[i3] = (Math.random() - 0.5) * 50;
  starPositions[i3 + 1] = (Math.random() - 0.5) * 36;
  starPositions[i3 + 2] = -2 - Math.random() * 40;

  // Copy originals
  starOriginals[i3] = starPositions[i3];
  starOriginals[i3 + 1] = starPositions[i3 + 1];
  starOriginals[i3 + 2] = starPositions[i3 + 2];

  starAlphas[i] = 0.5 + Math.random() * 0.5;
  // Varied sizes: many small, few large (power-law)
  starSizes[i] = 0.03 + Math.pow(Math.random(), 3) * 0.25;
  starPhases[i] = Math.random();

  const c = STAR_PALETTE[Math.floor(Math.random() * STAR_PALETTE.length)];
  starColors[i3] = c[0];
  starColors[i3 + 1] = c[1];
  starColors[i3 + 2] = c[2];
}

const starGeo = new THREE.BufferGeometry();
starGeo.setAttribute('position', new THREE.BufferAttribute(starPositions, 3));
starGeo.setAttribute('aAlpha', new THREE.BufferAttribute(starAlphas, 1));
starGeo.setAttribute('aSize', new THREE.BufferAttribute(starSizes, 1));
starGeo.setAttribute('aColor', new THREE.BufferAttribute(starColors, 3));
starGeo.setAttribute('aPhase', new THREE.BufferAttribute(starPhases, 1));

const starMat = new THREE.ShaderMaterial({
  vertexShader: starVS,
  fragmentShader: starFS,
  transparent: true,
  depthWrite: false,
  blending: THREE.AdditiveBlending,
  uniforms: { uTime: { value: 0 } },
});
const starMesh = new THREE.Points(starGeo, starMat);
starMesh.frustumCulled = false;
scene.add(starMesh);

// Object passed to BlackHole so it can devour stars
const starData = {
  positions: starPositions,
  alphas: starAlphas,
  originals: starOriginals,
  count: STAR_COUNT,
};

// ══════════════════════════════════════════════════════════════
//  FAINT NEBULA DUST  (adds depth to the void)
// ══════════════════════════════════════════════════════════════
(function createNebula() {
  const N = 500;
  const pos = new Float32Array(N * 3);
  const cols = new Float32Array(N * 3);
  for (let i = 0; i < N; i++) {
    const i3 = i * 3;
    pos[i3] = (Math.random() - 0.5) * 60;
    pos[i3 + 1] = (Math.random() - 0.5) * 40;
    pos[i3 + 2] = -15 - Math.random() * 30;
    // Deep purples and blues
    cols[i3] = 0.15 + Math.random() * 0.15;
    cols[i3 + 1] = 0.05 + Math.random() * 0.12;
    cols[i3 + 2] = 0.25 + Math.random() * 0.2;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.BufferAttribute(cols, 3));
  const m = new THREE.PointsMaterial({
    size: 0.6,
    vertexColors: true,
    transparent: true,
    opacity: 0.12,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  scene.add(new THREE.Points(g, m));
})();

// ══════════════════════════════════════════════════════════════
//  POST-PROCESSING: BLOOM
// ══════════════════════════════════════════════════════════════
const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, camera));
const bloomPass = new UnrealBloomPass(
  new THREE.Vector2(window.innerWidth, window.innerHeight),
  0.70,   // strength  — toned down for a moody sci-fi look
  0.40,   // radius    — tighter so glow doesn't bleed everywhere
  0.22    // threshold — only brighter elements bloom
);
composer.addPass(bloomPass);

// ── Resize ──────────────────────────────────────────────────
window.addEventListener('resize', () => {
  const w = window.innerWidth, h = window.innerHeight;
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  renderer.setSize(w, h);
  composer.setSize(w, h);
});

// ══════════════════════════════════════════════════════════════
//  BLACK HOLE
// ══════════════════════════════════════════════════════════════
BlackHole.create(scene);

// ══════════════════════════════════════════════════════════════
//  HAND TRACKING
// ══════════════════════════════════════════════════════════════
HandTracking.init().catch(err => {
  console.error('Hand tracking init failed:', err);
  loadingOverlay.innerHTML =
    `<span style="color:#f87171;">Camera access denied or MediaPipe failed to load.<br>
     Please allow camera access and reload.</span>`;
});

HandTracking.onReady(() => {
  loadingOverlay.classList.add('hidden');
  setTimeout(() => loadingOverlay.remove(), 700);
});

// ══════════════════════════════════════════════════════════════
//  ANIMATION LOOP
// ══════════════════════════════════════════════════════════════
let frameCount = 0, fpsAccum = 0, displayFps = 0;
let prevTime = performance.now();
let elapsed = 0;

function animate(now) {
  requestAnimationFrame(animate);
  const dt = Math.min((now - prevTime) / 1000, 0.1);
  prevTime = now;
  elapsed += dt;

  // FPS
  frameCount++;
  fpsAccum += dt;
  if (fpsAccum >= 0.5) {
    displayFps = Math.round(frameCount / fpsAccum);
    frameCount = 0;
    fpsAccum = 0;
  }

  // Star twinkle time uniform
  starMat.uniforms.uTime.value = elapsed;

  // Hand → black hole → star devouring
  const hand = HandTracking.state;
  BlackHole.update(dt, hand, starData);

  // Push star position/alpha changes to GPU
  starGeo.getAttribute('position').needsUpdate = true;
  starGeo.getAttribute('aAlpha').needsUpdate = true;

  // Render
  composer.render();

  if (frameCount % 4 === 0) updateHUD(hand);
}

function updateHUD(hand) {
  hudGesture.textContent = hand.detected ? hand.gesture : 'no hand';
  hudPortal.textContent = BlackHole.state.toLowerCase();
  hudFps.textContent = displayFps;
}

requestAnimationFrame(animate);
