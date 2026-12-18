// Built-in deterministic flight/attitude test motions for PhySim's Simulate
// mode — pure module (no DOM / three.js imports), so both the webview and the
// Node test suite import it directly.
//
// Coordinate convention (Stormworks left-handed, matching media/channels.js):
//   +X = East (right), +Y = Up, +Z = North (forward)
//   rotation = intrinsic Euler XYZ [rx, ry, rz] in radians, wrapped to [-π, π)
//     rx < 0 pitches nose up, ry > 0 yaws right (East), rz < 0 rolls right
//   velocity in m/tick, angularVelocity in rad/tick (TICKS_PER_SEC = 60).

import { TICKS_PER_SEC, TWO_PI, normalizeAngle } from "./channels.js";

/**
 * @typedef {"manual" | "cruise" | "turn" | "oscillate" | "figure8"} MotionModeId
 */

/**
 * @typedef {Object} MotionMode
 * @property {MotionModeId} id
 * @property {string} label
 * @property {string} description
 */

/** @type {readonly MotionMode[]} */
export const MOTION_MODES = Object.freeze([
  {
    id: "manual",
    label: "Manual",
    description: "Velocity & acceleration sliders"
  },
  {
    id: "cruise",
    label: "Level Cruise",
    description: "Steady forward flight along +Z at ~20 m/s"
  },
  {
    id: "turn",
    label: "Coordinated Turn",
    description: "Steady banked circular turn (~18 m/s, ~25° bank)"
  },
  {
    id: "oscillate",
    label: "Attitude Oscillation",
    description: "Hovering with smooth sinusoidal roll & pitch sweep"
  },
  {
    id: "figure8",
    label: "Figure-8 Flight",
    description: "Smooth figure-8 path sweeping full compass 0–360° with matching bank & pitch"
  }
]);

/** @type {ReadonlySet<string>} */
const VALID_MODE_IDS = new Set(MOTION_MODES.map(m => m.id));

const DEG_TO_RAD = Math.PI / 180;
const GRAVITY = 9.81;

// --- Cruise parameters -------------------------------------------------------
const CRUISE_SPEED_MPS = 20;
const CRUISE_SPEED_MPT = CRUISE_SPEED_MPS / TICKS_PER_SEC;

// --- Coordinated turn parameters ---------------------------------------------
// Exact level coordinated turn: tan(bank) = v * omega / g, R = v / omega.
const TURN_SPEED_MPS = 18;
const TURN_BANK_RAD = 25 * DEG_TO_RAD;
const TURN_OMEGA_RPS = (GRAVITY * Math.tan(TURN_BANK_RAD)) / TURN_SPEED_MPS;
const TURN_RADIUS_M = TURN_SPEED_MPS / TURN_OMEGA_RPS;

// --- Attitude oscillation parameters -----------------------------------------
// Pitch period = 6 s (360 ticks), roll period = 4 s (240 ticks); LCM = 12 s.
const OSC_PITCH_AMP_RAD = 25 * DEG_TO_RAD;
const OSC_ROLL_AMP_RAD = 35 * DEG_TO_RAD;
const OSC_PITCH_PERIOD_TICKS = 360;
const OSC_ROLL_PERIOD_TICKS = 240;
const OSC_PITCH_OMEGA_RPT = TWO_PI / OSC_PITCH_PERIOD_TICKS;
const OSC_ROLL_OMEGA_RPT = TWO_PI / OSC_ROLL_PERIOD_TICKS;

// --- Figure-8 parameters -----------------------------------------------------
// Smooth C∞ figure-8:
//   x(u) = A * sin³(u),  z(u) = B * sin(2u),  y(u) = Y * sin(2u)
// Because x'(0) = x'(π) = 0, the path crosses the origin heading due North at
// u = 0 and u = π with zero curvature, sweeps a full 360° clockwise on the +X
// lobe and a full 360° counter-clockwise on the -X lobe, and aligns exact 3D
// velocity with intrinsic Euler XYZ using constant rx = -atan2(Y, B).
export const FIGURE8_PERIOD_TICKS = 1800; // 30 s at 60 Hz
const FIG8_A = 60;
const FIG8_B = 33;
const FIG8_Y = 6;
const FIG8_C = Math.hypot(FIG8_B, FIG8_Y);
const FIG8_PITCH_RAD = Math.atan2(FIG8_Y, FIG8_B);
const FIG8_OMEGA_RPT = TWO_PI / FIGURE8_PERIOD_TICKS;
const FIG8_OMEGA_RPS = FIG8_OMEGA_RPT * TICKS_PER_SEC;
const FIG8_DIFF_EPS_U = 1e-4 * FIG8_OMEGA_RPT;

/**
 * Validate a motion mode id, falling back to `"manual"` for any unrecognised
 * or non-string value.
 *
 * @param {unknown} mode
 * @returns {MotionModeId}
 */
export function sanitizeMotionMode(mode) {
  if (typeof mode === "string" && VALID_MODE_IDS.has(mode)) {
    return /** @type {MotionModeId} */ (mode);
  }
  return "manual";
}

/**
 * Evaluate the figure-8 orientation components at phase angle `u`.
 *
 * @param {number} u  phase angle in [0, 2π)
 * @returns {{rx: number, ry: number, rz: number, dyawDu: number}}
 */
function evalFigure8Attitude(u) {
  const su = Math.sin(u);
  const cu = Math.cos(u);
  const s2 = Math.sin(2 * u);
  const c2 = Math.cos(2 * u);

  // Derivatives of (x, z_proj) with respect to u (where z_proj = C * sin(2u)
  // combines z and y so hypot(vx_u, vzProj_u) equals the 3D speed dS/du).
  const vxU = 3 * FIG8_A * su * su * cu;
  const vxUU = 3 * FIG8_A * (2 * su * cu * cu - su * su * su);
  const vzProjU = 2 * FIG8_C * c2;
  const vzProjUU = -4 * FIG8_C * s2;

  const speedUSq = vxU * vxU + vzProjU * vzProjU;
  const speedU = Math.sqrt(speedUSq);

  const rx = -FIG8_PITCH_RAD;
  const ry = Math.atan2(vxU, vzProjU);
  const dyawDu = (vxUU * vzProjU - vxU * vzProjUU) / speedUSq;

  // Coordinated bank angle from instantaneous speed and yaw rate.
  const speedMps = speedU * FIG8_OMEGA_RPS;
  const yawRateRps = dyawDu * FIG8_OMEGA_RPS;
  const bank = Math.atan((speedMps * yawRateRps) / GRAVITY);

  // Compensate for the Rx(rx) * Ry(ry) coupling so the wing-right Y component
  // equals -cos(worldPitch) * sin(bank) and wings stay level at bank = 0.
  const rzOffset = Math.atan2(Math.sin(ry) * Math.sin(rx), Math.cos(rx));
  const rz = -bank - rzOffset;

  return { rx, ry, rz, dyawDu };
}

/**
 * Sample a built-in motion mode at integer tick `t >= 0`.
 *
 * Returns `null` for `"manual"` (or any invalid mode), and an exact finite
 * `PhysStateLike` for all built-in motions with rotations wrapped to [-π, π)
 * and velocities in m/tick, rad/tick matching the trajectory.
 *
 * @param {unknown} mode
 * @param {number} tick
 * @returns {import("./channels.js").PhysStateLike | null}
 */
export function sampleMotion(mode, tick) {
  const id = sanitizeMotionMode(mode);
  if (id === "manual") return null;

  const t = Number.isFinite(tick) && tick >= 0 ? tick : 0;

  if (id === "cruise") {
    return {
      position: [0, 0, CRUISE_SPEED_MPT * t],
      rotation: [0, 0, 0],
      velocity: [0, 0, CRUISE_SPEED_MPT],
      angularVelocity: [0, 0, 0]
    };
  }

  if (id === "turn") {
    const tSec = t / TICKS_PER_SEC;
    const theta = TURN_OMEGA_RPS * tSec;
    const sinT = Math.sin(theta);
    const cosT = Math.cos(theta);
    const speedMpt = TURN_SPEED_MPS / TICKS_PER_SEC;
    return {
      position: [-TURN_RADIUS_M * cosT, 0, TURN_RADIUS_M * sinT],
      rotation: [0, normalizeAngle(theta), normalizeAngle(-TURN_BANK_RAD)],
      velocity: [speedMpt * sinT, 0, speedMpt * cosT],
      angularVelocity: [0, TURN_OMEGA_RPS / TICKS_PER_SEC, 0]
    };
  }

  if (id === "oscillate") {
    const pPhase = ((t % OSC_PITCH_PERIOD_TICKS) / OSC_PITCH_PERIOD_TICKS) * TWO_PI;
    const rPhase = ((t % OSC_ROLL_PERIOD_TICKS) / OSC_ROLL_PERIOD_TICKS) * TWO_PI;
    const rx = -OSC_PITCH_AMP_RAD * Math.sin(pPhase);
    const rz = -OSC_ROLL_AMP_RAD * Math.sin(rPhase);
    const ax = -OSC_PITCH_AMP_RAD * OSC_PITCH_OMEGA_RPT * Math.cos(pPhase);
    const az = -OSC_ROLL_AMP_RAD * OSC_ROLL_OMEGA_RPT * Math.cos(rPhase);
    return {
      position: [0, 0, 0],
      rotation: [normalizeAngle(rx), 0, normalizeAngle(rz)],
      velocity: [0, 0, 0],
      angularVelocity: [ax, 0, az]
    };
  }

  // id === "figure8"
  const u = ((t % FIGURE8_PERIOD_TICKS) / FIGURE8_PERIOD_TICKS) * TWO_PI;
  const su = Math.sin(u);
  const cu = Math.cos(u);
  const s2 = Math.sin(2 * u);
  const c2 = Math.cos(2 * u);

  const px = FIG8_A * su * su * su;
  const py = FIG8_Y * s2;
  const pz = FIG8_B * s2;

  const vx = 3 * FIG8_A * su * su * cu * FIG8_OMEGA_RPT;
  const vy = 2 * FIG8_Y * c2 * FIG8_OMEGA_RPT;
  const vz = 2 * FIG8_B * c2 * FIG8_OMEGA_RPT;

  const att = evalFigure8Attitude(u);
  const attPrev = evalFigure8Attitude(u - FIG8_DIFF_EPS_U);
  const attNext = evalFigure8Attitude(u + FIG8_DIFF_EPS_U);
  const az = normalizeAngle(attNext.rz - attPrev.rz) / (2 * (FIG8_DIFF_EPS_U / FIG8_OMEGA_RPT));

  return {
    position: [px, py, pz],
    rotation: [normalizeAngle(att.rx), normalizeAngle(att.ry), normalizeAngle(att.rz)],
    velocity: [vx, vy, vz],
    angularVelocity: [0, att.dyawDu * FIG8_OMEGA_RPT, az]
  };
}
