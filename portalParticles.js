/**
 * portalParticles.js
 * ──────────────────
 * Creates and manages the swirling vortex portal particle system using
 * Three.js BufferGeometry + Points with custom shaders.
 *
 * Portal States:
 *   IDLE      – no portal visible, particles dormant
 *   OPENING   – portal materialising (open palm detected)
 *   ACTIVE    – fully open swirling vortex
 *   COLLAPSING – fist detected → particles explode outward
 *   FADING    – hand disappeared → gentle fade out
 *
 * Public API (PortalParticles):
 *   .create(scene)       – build particle system & add to scene
 *   .update(dt, state)   – per-frame update (dt in seconds)
 *   .dispose()           – clean up GPU resources
 *   .mesh                – the THREE.Points object
 *   .portalState         – current state string
 *   .sparks              – secondary spark emitter group
 */
import * as THREE from 'three';

// ── Constants ──────────────────────────────────────────────
const PARTICLE_COUNT      = 4000;
const SPARK_COUNT         = 300;
const BASE_RADIUS         = 2.5;       // base vortex radius in world units
const DEPTH_AMPLITUDE     = 1.8;       // z-oscillation for 3D spiral
const SWIRL_SPEED         = 1.6;       // base angular velocity (rad/s)
const INWARD_PULL         = 0.35;      // radial pull toward centre
const EXPLOSION_FORCE     = 8.0;       // outward speed on fist
const FADE_SPEED          = 0.6;       // opacity decay per second when fading

// ── Portal state machine ──────────────────────────────────
let portalState = 'IDLE';              // IDLE | OPENING | ACTIVE | COLLAPSING | FADING
let portalAlpha = 0;                   // overall portal opacity 0-1
let portalScale = 0;                   // animated scale multiplier
let explosionTimer = 0;                // seconds since explosion began
let targetX = 0, targetY = 0;         // world-space target for portal centre
let currentX = 0, currentY = 0;       // smoothed world-space centre
let pinchScale = 1;                   // extra scale from pinch gesture

// ── Particle data arrays ──────────────────────────────────
let positions, velocities, angles, radii, speeds, lifetimes;
let sparkPositions, sparkVelocities, sparkLifetimes, sparkAlphas;

// ── Three.js objects ──────────────────────────────────────
let geometry, material, points;
let sparkGeo, sparkMat, sparkPoints;

// ────────────────────────────────────────────────────────────
//  Vertex & fragment shaders for the main vortex particles
// ────────────────────────────────────────────────────────────

const vertexShader = /* glsl */ `
    attribute float aAlpha;
    attribute float aSize;
    varying float vAlpha;
    varying vec3  vColor;

    void main() {
      vAlpha = aAlpha;

      // Colour gradient: inner particles → bright cyan, outer → deep purple
      float t = clamp(length(position.xy) / 3.5, 0.0, 1.0);
      vec3 inner = vec3(0.4, 0.8, 1.0);   // cyan
      vec3 outer = vec3(0.55, 0.2, 0.9);   // purple
      vColor = mix(inner, outer, t);

      vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
      // Perspective size attenuation
      gl_PointSize = aSize * (300.0 / -mvPosition.z);
      gl_Position = projectionMatrix * mvPosition;
    }
`;

const fragmentShader = /* glsl */ `
    varying float vAlpha;
    varying vec3  vColor;

    void main() {
      // Soft circle with glow falloff
      float d = length(gl_PointCoord - 0.5) * 2.0;
      if (d > 1.0) discard;
      float glow = exp(-d * d * 3.0);       // gaussian glow
      float core = smoothstep(1.0, 0.1, d); // hard-ish core

      float brightness = mix(glow, core, 0.4);
      gl_FragColor = vec4(vColor * brightness * 1.6, vAlpha * brightness);
    }
`;

// Spark shaders (simpler / brighter)
const sparkVS = /* glsl */ `
    attribute float aAlpha;
    varying float vAlpha;
    void main() {
      vAlpha = aAlpha;
      vec4 mv = modelViewMatrix * vec4(position, 1.0);
      gl_PointSize = 2.5 * (200.0 / -mv.z);
      gl_Position = projectionMatrix * mv;
    }
`;
const sparkFS = /* glsl */ `
    varying float vAlpha;
    void main() {
      float d = length(gl_PointCoord - 0.5) * 2.0;
      if (d > 1.0) discard;
      float g = exp(-d * d * 4.0);
      vec3 col = vec3(0.7, 0.5, 1.0);
      gl_FragColor = vec4(col * 2.0 * g, vAlpha * g);
    }
`;

// ────────────────────────────────────────────────────────────
//  Initialise a single particle at index i (vortex formation)
// ────────────────────────────────────────────────────────────
function resetParticle(i) {
    const angle = Math.random() * Math.PI * 2;
    const r = Math.random() * BASE_RADIUS * 1.2 + 0.1;
    angles[i] = angle;
    radii[i] = r;
    speeds[i] = (0.5 + Math.random() * 1.0) * SWIRL_SPEED;
    lifetimes[i] = Math.random();                    // phase offset

    const i3 = i * 3;
    positions[i3]     = Math.cos(angle) * r;
    positions[i3 + 1] = Math.sin(angle) * r;
    positions[i3 + 2] = (Math.random() - 0.5) * DEPTH_AMPLITUDE;

    velocities[i3]     = 0;
    velocities[i3 + 1] = 0;
    velocities[i3 + 2] = 0;
}

// ────────────────────────────────────────────────────────────
//  create() – build geometry, material, mesh
// ────────────────────────────────────────────────────────────
function create(scene) {
    // ── Allocate typed arrays ──
    positions  = new Float32Array(PARTICLE_COUNT * 3);
    velocities = new Float32Array(PARTICLE_COUNT * 3);
    angles     = new Float32Array(PARTICLE_COUNT);
    radii      = new Float32Array(PARTICLE_COUNT);
    speeds     = new Float32Array(PARTICLE_COUNT);
    lifetimes  = new Float32Array(PARTICLE_COUNT);
    const alphas = new Float32Array(PARTICLE_COUNT);
    const sizes  = new Float32Array(PARTICLE_COUNT);

    for (let i = 0; i < PARTICLE_COUNT; i++) {
      resetParticle(i);
      alphas[i] = 0;
      sizes[i]  = 0.04 + Math.random() * 0.08;
    }

    geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('aAlpha',   new THREE.BufferAttribute(alphas, 1));
    geometry.setAttribute('aSize',    new THREE.BufferAttribute(sizes, 1));

    material = new THREE.ShaderMaterial({
      vertexShader,
      fragmentShader,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });

    points = new THREE.Points(geometry, material);
    points.frustumCulled = false;
    scene.add(points);

    // ── Sparks emitter ──
    sparkPositions  = new Float32Array(SPARK_COUNT * 3);
    sparkVelocities = new Float32Array(SPARK_COUNT * 3);
    sparkLifetimes  = new Float32Array(SPARK_COUNT);
    sparkAlphas     = new Float32Array(SPARK_COUNT);
    for (let i = 0; i < SPARK_COUNT; i++) respawnSpark(i);

    sparkGeo = new THREE.BufferGeometry();
    sparkGeo.setAttribute('position', new THREE.BufferAttribute(sparkPositions, 3));
    sparkGeo.setAttribute('aAlpha',   new THREE.BufferAttribute(sparkAlphas, 1));

    sparkMat = new THREE.ShaderMaterial({
      vertexShader: sparkVS,
      fragmentShader: sparkFS,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });

    sparkPoints = new THREE.Points(sparkGeo, sparkMat);
    sparkPoints.frustumCulled = false;
    scene.add(sparkPoints);
}

// ────────────────────────────────────────────────────────────
//  Spark helpers
// ────────────────────────────────────────────────────────────
function respawnSpark(i) {
    const angle = Math.random() * Math.PI * 2;
    const r = BASE_RADIUS * (0.8 + Math.random() * 0.5);
    const i3 = i * 3;
    sparkPositions[i3]     = Math.cos(angle) * r;
    sparkPositions[i3 + 1] = Math.sin(angle) * r;
    sparkPositions[i3 + 2] = (Math.random() - 0.5) * 0.5;

    // Tangential velocity + slight outward drift
    const speed = 1.5 + Math.random() * 2;
    sparkVelocities[i3]     = -Math.sin(angle) * speed + (Math.random() - 0.5) * 0.5;
    sparkVelocities[i3 + 1] =  Math.cos(angle) * speed + (Math.random() - 0.5) * 0.5;
    sparkVelocities[i3 + 2] = (Math.random() - 0.5) * 1.0;

    sparkLifetimes[i] = 0.5 + Math.random() * 0.8;
    sparkAlphas[i] = 0.8 + Math.random() * 0.2;
}

// ────────────────────────────────────────────────────────────
//  update() – called every frame
//  dt     : delta time in seconds
//  hand   : HandTracking.state
// ────────────────────────────────────────────────────────────
function update(dt, hand) {
    if (!geometry) return;

    // ── State transitions based on hand gesture ──
    switch (portalState) {
      case 'IDLE':
        if (hand.detected && (hand.gesture === 'open' || hand.gesture === 'pinch')) {
          portalState = 'OPENING';
        }
        break;

      case 'OPENING':
        portalAlpha = Math.min(portalAlpha + dt * 1.5, 1);
        portalScale = Math.min(portalScale + dt * 2.0, 1);
        if (portalAlpha >= 1) portalState = 'ACTIVE';
        if (!hand.detected) { portalState = 'FADING'; }
        if (hand.gesture === 'fist') { portalState = 'COLLAPSING'; explosionTimer = 0; }
        break;

      case 'ACTIVE':
        portalAlpha = 1;
        if (!hand.detected) { portalState = 'FADING'; }
        if (hand.gesture === 'fist') { portalState = 'COLLAPSING'; explosionTimer = 0; }
        break;

      case 'COLLAPSING':
        explosionTimer += dt;
        portalAlpha = Math.max(portalAlpha - dt * 0.8, 0);
        if (portalAlpha <= 0) {
          portalState = 'IDLE';
          portalScale = 0;
        }
        // If hand opens again during collapse, reopen
        if (hand.detected && hand.gesture === 'open' && explosionTimer > 0.5) {
          portalState = 'OPENING';
        }
        break;

      case 'FADING':
        portalAlpha = Math.max(portalAlpha - dt * FADE_SPEED, 0);
        portalScale = Math.max(portalScale - dt * 0.5, 0);
        if (portalAlpha <= 0) {
          portalState = 'IDLE';
          portalScale = 0;
        }
        if (hand.detected && (hand.gesture === 'open' || hand.gesture === 'pinch')) {
          portalState = 'OPENING';
        }
        break;
    }

    // ── Pinch → portal size modulation ──
    if (hand.gesture === 'pinch') {
      // Smaller pinch distance → larger portal
      const p = 1.0 - Math.min(hand.pinchDist / 0.15, 1);
      pinchScale = 1.0 + p * 1.5;   // up to 2.5× size
    } else {
      pinchScale += (1 - pinchScale) * dt * 3; // ease back to 1
    }

    // ── Map hand screen coords → world position ──
    if (hand.detected) {
      // MediaPipe gives 0-1 normalised; convert to Three.js NDC (-1..1)
      // Mirror X because webcam is mirrored
      targetX = -(hand.smoothX - 0.5) * 10;
      targetY = -(hand.smoothY - 0.5) * 7;
    }
    // Smooth world position
    currentX += (targetX - currentX) * Math.min(dt * 6, 1);
    currentY += (targetY - currentY) * Math.min(dt * 6, 1);

    // ── Update each particle ──
    const posAttr   = geometry.getAttribute('position');
    const alphaAttr = geometry.getAttribute('aAlpha');
    const isCollapsing = portalState === 'COLLAPSING';
    const effectiveScale = portalScale * pinchScale;

    for (let i = 0; i < PARTICLE_COUNT; i++) {
      const i3 = i * 3;

      if (isCollapsing) {
        // ── Explosion: push particles outward ──
        if (explosionTimer < 0.05) {
          // Set initial explosion velocity (radial outward)
          const px = positions[i3], py = positions[i3 + 1];
          const len = Math.sqrt(px * px + py * py) || 1;
          const force = EXPLOSION_FORCE * (0.5 + Math.random());
          velocities[i3]     = (px / len) * force;
          velocities[i3 + 1] = (py / len) * force;
          velocities[i3 + 2] = (Math.random() - 0.5) * force * 0.5;
        }
        // Apply velocity with drag
        positions[i3]     += velocities[i3] * dt;
        positions[i3 + 1] += velocities[i3 + 1] * dt;
        positions[i3 + 2] += velocities[i3 + 2] * dt;
        velocities[i3]     *= 0.96;
        velocities[i3 + 1] *= 0.96;
        velocities[i3 + 2] *= 0.96;
      } else {
        // ── Vortex swirl logic ──
        angles[i] += speeds[i] * dt;

        // Radial: slowly pull inward, then reset when too close
        radii[i] -= INWARD_PULL * dt * (1 + Math.random() * 0.3);
        if (radii[i] < 0.05) {
          radii[i] = BASE_RADIUS * (0.7 + Math.random() * 0.5);
          angles[i] = Math.random() * Math.PI * 2;
        }

        const r = radii[i] * effectiveScale;
        const a = angles[i];
        lifetimes[i] += dt * 0.8;

        // Spiral position
        positions[i3]     = Math.cos(a) * r;
        positions[i3 + 1] = Math.sin(a) * r;
        // 3D depth oscillation – particles corkscrew along Z
        positions[i3 + 2] = Math.sin(a * 0.5 + lifetimes[i] * 2) * DEPTH_AMPLITUDE * 0.4
                          + Math.cos(lifetimes[i] * 1.3 + i) * 0.3;
      }

      // ── Per-particle opacity ──
      const distFromCentre = Math.sqrt(positions[i3] ** 2 + positions[i3 + 1] ** 2);
      const edgeFade = Math.min(distFromCentre / (BASE_RADIUS * effectiveScale + 0.01), 1);
      alphaAttr.array[i] = portalAlpha * (0.3 + edgeFade * 0.7);

      // Offset by portal world position
      posAttr.array[i3]     = positions[i3] + currentX;
      posAttr.array[i3 + 1] = positions[i3 + 1] + currentY;
      posAttr.array[i3 + 2] = positions[i3 + 2];
    }

    posAttr.needsUpdate = true;
    alphaAttr.needsUpdate = true;

    // ── Update sparks ──
    updateSparks(dt, effectiveScale);
}

// ────────────────────────────────────────────────────────────
//  Spark particle update
// ────────────────────────────────────────────────────────────
function updateSparks(dt, scale) {
    if (!sparkGeo) return;
    const pos = sparkGeo.getAttribute('position');
    const alp = sparkGeo.getAttribute('aAlpha');

    for (let i = 0; i < SPARK_COUNT; i++) {
      const i3 = i * 3;
      sparkLifetimes[i] -= dt;

      if (sparkLifetimes[i] <= 0 && portalAlpha > 0.3) {
        respawnSpark(i);
      }

      // Move spark
      sparkPositions[i3]     += sparkVelocities[i3] * dt;
      sparkPositions[i3 + 1] += sparkVelocities[i3 + 1] * dt;
      sparkPositions[i3 + 2] += sparkVelocities[i3 + 2] * dt;

      // Fade based on remaining lifetime
      sparkAlphas[i] = Math.max(0, sparkLifetimes[i]) * portalAlpha;

      // Write with offset
      pos.array[i3]     = sparkPositions[i3] * scale + currentX;
      pos.array[i3 + 1] = sparkPositions[i3 + 1] * scale + currentY;
      pos.array[i3 + 2] = sparkPositions[i3 + 2];

      alp.array[i] = sparkAlphas[i];
    }
    pos.needsUpdate = true;
    alp.needsUpdate = true;
}

// ────────────────────────────────────────────────────────────
//  dispose() – release GPU resources
// ────────────────────────────────────────────────────────────
function dispose() {
  if (geometry) geometry.dispose();
  if (material) material.dispose();
  if (sparkGeo) sparkGeo.dispose();
  if (sparkMat) sparkMat.dispose();
}

// ────────────────────────────────────────────────────────────
//  Public API – exported as ES module & set on window for main.js
// ────────────────────────────────────────────────────────────
export const PortalParticles = {
  create,
  update,
  dispose,
  get mesh()        { return points; },
  get sparks()      { return sparkPoints; },
  get portalState() { return portalState; },
  get portalAlpha() { return portalAlpha; },
  PARTICLE_COUNT,
};
window.PortalParticles = PortalParticles;
