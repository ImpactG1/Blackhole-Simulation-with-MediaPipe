/**
 * handTracking.js
 * ───────────────
 * Sets up MediaPipe Hands for real-time hand tracking through the webcam
 * and exposes gesture state (open palm, fist, pinch, hand position) to
 * the rest of the application.
 *
 * Public API (all on window.HandTracking):
 *   .init()              – start webcam + MediaPipe
 *   .state               – reactive object with current gesture data
 *   .onReady(callback)   – fires once when the first frame is processed
 */
;(function () {
  'use strict';

  // ────────────────────────────────────────────────────────────
  //  Smoothing helper – exponential moving average for positions
  // ────────────────────────────────────────────────────────────
  function lerp(a, b, t) { return a + (b - a) * t; }

  // ────────────────────────────────────────────────────────────
  //  State object shared with main.js / portalParticles.js
  // ────────────────────────────────────────────────────────────
  const state = {
    detected: false,        // is a hand currently visible?
    gesture: 'none',        // 'open' | 'fist' | 'pinch' | 'none'
    // Hand centre in normalised screen coords (0-1, top-left origin)
    rawX: 0.5,
    rawY: 0.5,
    // Smoothed position (used for rendering – avoids jitter)
    smoothX: 0.5,
    smoothY: 0.5,
    // Pinch distance (thumb-tip ↔ index-tip) normalised 0-1
    pinchDist: 1,
    // Confidence that a hand is present (0-1)
    confidence: 0,
    // Palm openness ratio – used for portal size modulation
    openness: 0,
  };

  const SMOOTH_FACTOR = 0.25;   // lower = smoother but more lag
  let readyCallbacks = [];
  let firstFrame = true;

  // ────────────────────────────────────────────────────────────
  //  Gesture recognition helpers
  // ────────────────────────────────────────────────────────────

  /**
   * Compute the Euclidean distance between two landmark objects.
   * Each landmark has { x, y, z } in normalised [0,1] coords.
   */
  function dist(a, b) {
    return Math.sqrt((a.x - b.x) ** 2 + (a.y - b.y) ** 2 + (a.z - b.z) ** 2);
  }

  /**
   * Determine whether a finger is "extended" by comparing the
   * distance from its tip to the wrist vs. the distance from its
   * PIP (proximal interphalangeal) joint to the wrist.
   *
   * Landmarks indices (per MediaPipe):
   *   Wrist: 0
   *   Thumb:  1-4   (tip = 4)
   *   Index:  5-8   (tip = 8,  PIP = 6)
   *   Middle: 9-12  (tip = 12, PIP = 10)
   *   Ring:  13-16  (tip = 16, PIP = 14)
   *   Pinky: 17-20  (tip = 20, PIP = 18)
   */
  function isFingerExtended(lm, tipIdx, pipIdx) {
    const wrist = lm[0];
    return dist(lm[tipIdx], wrist) > dist(lm[pipIdx], wrist) * 1.05;
  }

  /**
   * Classify the current hand pose into one of:
   *   'open'  – all five fingers extended  → open the portal
   *   'fist'  – no fingers extended        → collapse / explode
   *   'pinch' – thumb and index close      → resize portal
   *   'none'  – fallback
   */
  function classifyGesture(landmarks) {
    const thumb  = isFingerExtended(landmarks, 4, 2);
    const index  = isFingerExtended(landmarks, 8, 6);
    const middle = isFingerExtended(landmarks, 12, 10);
    const ring   = isFingerExtended(landmarks, 16, 14);
    const pinky  = isFingerExtended(landmarks, 20, 18);

    const extendedCount = [thumb, index, middle, ring, pinky].filter(Boolean).length;

    // Pinch: thumb tip close to index tip (regardless of other fingers)
    const pinchDistance = dist(landmarks[4], landmarks[8]);
    state.pinchDist = pinchDistance;

    // Openness metric: average tip-to-wrist distances normalised
    const wrist = landmarks[0];
    const avgTipDist = (
      dist(landmarks[4], wrist) +
      dist(landmarks[8], wrist) +
      dist(landmarks[12], wrist) +
      dist(landmarks[16], wrist) +
      dist(landmarks[20], wrist)
    ) / 5;
    state.openness = Math.min(avgTipDist * 3, 1); // roughly 0-1

    if (pinchDistance < 0.07 && extendedCount >= 2) return 'pinch';
    if (extendedCount >= 4) return 'open';
    if (extendedCount <= 1) return 'fist';
    return 'open'; // default to open for partial extension
  }

  // ────────────────────────────────────────────────────────────
  //  MediaPipe results callback
  // ────────────────────────────────────────────────────────────
  function onResults(results) {
    if (firstFrame) {
      firstFrame = false;
      readyCallbacks.forEach(cb => cb());
      readyCallbacks = [];
    }

    if (results.multiHandLandmarks && results.multiHandLandmarks.length > 0) {
      const lm = results.multiHandLandmarks[0];
      state.detected = true;
      state.confidence = 1;

      // Compute the hand centre (average of wrist, MCP of each finger)
      const cx = (lm[0].x + lm[5].x + lm[9].x + lm[13].x + lm[17].x) / 5;
      const cy = (lm[0].y + lm[5].y + lm[9].y + lm[13].y + lm[17].y) / 5;

      state.rawX = cx;
      state.rawY = cy;

      // Smooth the position with exponential moving average
      state.smoothX = lerp(state.smoothX, cx, SMOOTH_FACTOR);
      state.smoothY = lerp(state.smoothY, cy, SMOOTH_FACTOR);

      // Gesture classification
      state.gesture = classifyGesture(lm);
    } else {
      state.detected = false;
      state.gesture = 'none';
      state.confidence *= 0.92; // decay confidence gradually
    }
  }

  // ────────────────────────────────────────────────────────────
  //  Initialisation – create Hands instance + start camera
  // ────────────────────────────────────────────────────────────
  async function init() {
    const videoEl = document.getElementById('webcam');

    // Create MediaPipe Hands instance
    const hands = new Hands({
      locateFile: (file) =>
        `https://cdn.jsdelivr.net/npm/@mediapipe/hands@0.4.1675469240/${file}`,
    });

    hands.setOptions({
      maxNumHands: 1,
      modelComplexity: 1,       // 0 = lite, 1 = full
      minDetectionConfidence: 0.7,
      minTrackingConfidence: 0.6,
    });

    hands.onResults(onResults);

    // Use the Camera utility to send frames to Hands
    const camera = new Camera(videoEl, {
      onFrame: async () => {
        await hands.send({ image: videoEl });
      },
      width: 640,
      height: 480,
    });
    await camera.start();
  }

  // ────────────────────────────────────────────────────────────
  //  Public API
  // ────────────────────────────────────────────────────────────
  window.HandTracking = {
    init,
    state,
    onReady(cb) {
      if (!firstFrame) cb();      // already ready
      else readyCallbacks.push(cb);
    },
  };
})();
