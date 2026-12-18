// Unit tests for built-in Simulate motion presets in media/motions.js.
import test from "node:test";
import assert from "node:assert/strict";
import {
  MOTION_MODES,
  FIGURE8_PERIOD_TICKS,
  sanitizeMotionMode,
  sampleMotion
} from "../media/motions.js";
import { TICKS_PER_SEC, TWO_PI, normalizeAngle, deriveChannels } from "../media/channels.js";

const PI = Math.PI;
const BUILTIN_MODES = ["cruise", "turn", "oscillate", "figure8"];

test("MOTION_MODES exports all expected modes with metadata", () => {
  assert.deepEqual(
    MOTION_MODES.map(m => m.id),
    ["manual", "cruise", "turn", "oscillate", "figure8"]
  );
  for (const m of MOTION_MODES) {
    assert.equal(typeof m.id, "string");
    assert.equal(typeof m.label, "string");
    assert.equal(typeof m.description, "string");
    assert.ok(m.label.length > 0, `${m.id} label should be non-empty`);
    assert.ok(m.description.length > 0, `${m.id} description should be non-empty`);
  }
});

test("sanitizeMotionMode handles valid and invalid values", () => {
  for (const id of ["manual", ...BUILTIN_MODES]) {
    assert.equal(sanitizeMotionMode(id), id);
  }
  const invalid = [
    "",
    "CRUISE",
    "cruise ",
    "unknown",
    null,
    undefined,
    0,
    42,
    NaN,
    true,
    {},
    ["cruise"]
  ];
  for (const bad of invalid) {
    assert.equal(sanitizeMotionMode(bad), "manual", `expected "manual" for ${String(bad)}`);
  }
});

test("sampleMotion returns null for manual and invalid modes", () => {
  assert.equal(sampleMotion("manual", 0), null);
  assert.equal(sampleMotion("manual", 120), null);
  assert.equal(sampleMotion("nonexistent", 10), null);
  assert.equal(sampleMotion(undefined, 10), null);
});

test("every non-manual mode produces finite values across 600 ticks with rotations in [-π, π)", () => {
  for (const mode of BUILTIN_MODES) {
    for (let t = 0; t < 600; t++) {
      const s = sampleMotion(mode, t);
      assert.ok(s !== null, `${mode} tick ${t} returned null`);
      for (const field of /** @type {const} */ (["position", "rotation", "velocity", "angularVelocity"])) {
        assert.equal(s[field].length, 3, `${mode} tick ${t} ${field} length`);
        for (let i = 0; i < 3; i++) {
          assert.ok(Number.isFinite(s[field][i]), `${mode} tick ${t} ${field}[${i}] not finite: ${s[field][i]}`);
        }
      }
      for (let i = 0; i < 3; i++) {
        const r = s.rotation[i];
        assert.ok(r >= -PI && r < PI, `${mode} tick ${t} rotation[${i}] out of [-π, π): ${r}`);
      }
    }
  }
});

test("cruise moves linearly along +Z at ~20 m/s with zero rotation", () => {
  const s0 = sampleMotion("cruise", 0);
  const s60 = sampleMotion("cruise", 60);
  const s600 = sampleMotion("cruise", 600);
  assert.ok(s0 && s60 && s600);

  assert.deepEqual(s0.position, [0, 0, 0]);
  assert.deepEqual(s0.rotation, [0, 0, 0]);
  assert.deepEqual(s0.angularVelocity, [0, 0, 0]);

  // 20 m/s → 20 m after 60 ticks, 200 m after 600 ticks
  assert.equal(s60.position[0], 0);
  assert.equal(s60.position[1], 0);
  assert.ok(Math.abs(s60.position[2] - 20) < 1e-12, `z(60) = ${s60.position[2]}`);

  assert.equal(s600.position[0], 0);
  assert.equal(s600.position[1], 0);
  assert.ok(Math.abs(s600.position[2] - 200) < 1e-12, `z(600) = ${s600.position[2]}`);

  for (let t = 0; t < 600; t++) {
    const s = sampleMotion("cruise", t);
    assert.ok(s);
    assert.equal(s.position[0], 0);
    assert.equal(s.position[1], 0);
    assert.deepEqual(s.rotation, [0, 0, 0]);
    assert.deepEqual(s.angularVelocity, [0, 0, 0]);
    assert.equal(s.velocity[0], 0);
    assert.equal(s.velocity[1], 0);
    assert.ok(Math.abs(s.velocity[2] * TICKS_PER_SEC - 20) < 1e-12);
  }

  const ch = deriveChannels(s60);
  assert.ok(Math.abs(ch.linAbs - 20) < 1e-12);
  assert.equal(ch.angAbs, 0);
  assert.equal(Math.abs(ch.tiltZ), 0);
  assert.equal(Math.abs(ch.tiltX), 0);
  assert.equal(Math.abs(ch.compass), 0);
});

test("turn stays at constant radius and altitude with steady ~18 m/s, ~25° bank, and smooth heading change", () => {
  const s0 = sampleMotion("turn", 0);
  assert.ok(s0);
  const r0 = Math.hypot(s0.position[0], s0.position[2]);
  const alt0 = s0.position[1];
  assert.ok(r0 > 10, `expected realistic turn radius, got ${r0}`);

  const expectedBankRad = (25 * PI) / 180;
  let totalYawChange = 0;
  let prevYaw = s0.rotation[1];

  // Sweep across a full circle (~1500 ticks)
  for (let t = 0; t <= 1600; t++) {
    const s = sampleMotion("turn", t);
    assert.ok(s);
    const r = Math.hypot(s.position[0], s.position[2]);
    assert.ok(Math.abs(r - r0) < 1e-9, `tick ${t}: radius drifted from ${r0} to ${r}`);
    assert.equal(s.position[1], alt0, `tick ${t}: altitude changed`);

    const ch = deriveChannels(s);
    assert.ok(Math.abs(ch.linAbs - 18) < 1e-9, `tick ${t}: speed ${ch.linAbs} != 18`);
    assert.ok(Math.abs(s.rotation[0]) < 1e-12, `tick ${t}: non-zero pitch`);
    assert.ok(Math.abs(Math.abs(s.rotation[2]) - expectedBankRad) < 1e-12, `tick ${t}: bank ${s.rotation[2]}`);
    // Right bank (rz < 0) gives positive tiltX = +25/360
    assert.ok(Math.abs(ch.tiltX - 25 / 360) < 1e-12, `tick ${t}: tiltX ${ch.tiltX}`);

    if (t > 0) {
      const dyaw = normalizeAngle(s.rotation[1] - prevYaw);
      assert.ok(dyaw > 0 && dyaw < 0.05, `tick ${t}: unexpected yaw step ${dyaw}`);
      totalYawChange += dyaw;
      prevYaw = s.rotation[1];
    }
  }

  // Should complete more than a full 360° turn over 1600 ticks
  assert.ok(totalYawChange > TWO_PI, `expected > 2π heading change, got ${totalYawChange}`);
});

test("oscillate varies pitch and roll symmetrically around 0 with zero translation", () => {
  // LCM of pitch period (360) and roll period (240) is 720 ticks
  const PERIOD = 720;
  let minRx = Infinity, maxRx = -Infinity, sumRx = 0;
  let minRz = Infinity, maxRz = -Infinity, sumRz = 0;

  for (let t = 0; t < PERIOD; t++) {
    const s = sampleMotion("oscillate", t);
    assert.ok(s);
    assert.deepEqual(s.position, [0, 0, 0], `tick ${t}: non-zero position`);
    assert.deepEqual(s.velocity, [0, 0, 0], `tick ${t}: non-zero velocity`);
    assert.equal(s.rotation[1], 0, `tick ${t}: non-zero yaw`);
    assert.equal(s.angularVelocity[1], 0, `tick ${t}: non-zero yaw rate`);

    const [rx, , rz] = s.rotation;
    if (rx < minRx) minRx = rx;
    if (rx > maxRx) maxRx = rx;
    if (rz < minRz) minRz = rz;
    if (rz > maxRz) maxRz = rz;
    sumRx += rx;
    sumRz += rz;
  }

  // Non-trivial symmetric range around 0
  assert.ok(maxRx > 0.3 && minRx < -0.3, `pitch range too small: [${minRx}, ${maxRx}]`);
  assert.ok(maxRz > 0.5 && minRz < -0.5, `roll range too small: [${minRz}, ${maxRz}]`);
  assert.ok(Math.abs(maxRx + minRx) < 1e-12, `asymmetric pitch: [${minRx}, ${maxRx}]`);
  assert.ok(Math.abs(maxRz + minRz) < 1e-12, `asymmetric roll: [${minRz}, ${maxRz}]`);
  assert.ok(Math.abs(sumRx / PERIOD) < 1e-12, `non-zero pitch mean: ${sumRx / PERIOD}`);
  assert.ok(Math.abs(sumRz / PERIOD) < 1e-12, `non-zero roll mean: ${sumRz / PERIOD}`);
});

test("figure8 visits all 4 quadrants, sweeps full compass with matching bank & pitch, and wraps smoothly", () => {
  const quadrants = new Set();
  const compassBins = new Set(); // 12 × 30° sectors covering full 0..360°
  let minTiltZ = Infinity, maxTiltZ = -Infinity;
  let minTiltX = Infinity, maxTiltX = -Infinity;

  for (let t = 0; t < FIGURE8_PERIOD_TICKS; t++) {
    const s = sampleMotion("figure8", t);
    assert.ok(s);
    const [px, , pz] = s.position;
    if (Math.abs(px) > 1 && Math.abs(pz) > 1) {
      quadrants.add(`${px > 0 ? "+" : "-"}${pz > 0 ? "+" : "-"}`);
    }

    const ch = deriveChannels(s);
    // compass is in [-0.5, 0.5]; map to [0, 12)
    const norm = ((ch.compass % 1) + 1) % 1;
    compassBins.add(Math.floor(norm * 12) % 12);

    if (ch.tiltZ < minTiltZ) minTiltZ = ch.tiltZ;
    if (ch.tiltZ > maxTiltZ) maxTiltZ = ch.tiltZ;
    if (ch.tiltX < minTiltX) minTiltX = ch.tiltX;
    if (ch.tiltX > maxTiltX) maxTiltX = ch.tiltX;

    // Velocity vector should align with the aircraft's forward axis
    const [rx, ry] = s.rotation;
    const fwdX = Math.sin(ry);
    const fwdY = -Math.sin(rx) * Math.cos(ry);
    const fwdZ = Math.cos(rx) * Math.cos(ry);
    const speed = Math.hypot(s.velocity[0], s.velocity[1], s.velocity[2]);
    assert.ok(speed > 0, `tick ${t}: zero speed`);
    const dot = (fwdX * s.velocity[0] + fwdY * s.velocity[1] + fwdZ * s.velocity[2]) / speed;
    assert.ok(dot > 1 - 1e-9, `tick ${t}: forward axis misaligned with velocity (dot=${dot})`);
  }

  assert.deepEqual([...quadrants].sort(), ["++", "+-", "-+", "--"], "must visit all 4 XZ quadrants");
  assert.equal(compassBins.size, 12, `expected all 12 compass sectors, saw ${compassBins.size}`);
  assert.ok(maxTiltZ > 0.02 && minTiltZ < -0.02, `expected positive & negative pitch tilt: [${minTiltZ}, ${maxTiltZ}]`);
  assert.ok(maxTiltX > 0.05 && minTiltX < -0.05, `expected left & right bank tilt: [${minTiltX}, ${maxTiltX}]`);

  // Smooth periodic wrap at FIGURE8_PERIOD_TICKS
  const sStart = sampleMotion("figure8", 0);
  const sWrap = sampleMotion("figure8", FIGURE8_PERIOD_TICKS);
  const sPrev = sampleMotion("figure8", FIGURE8_PERIOD_TICKS - 1);
  assert.ok(sStart && sWrap && sPrev);
  assert.deepEqual(sWrap, sStart, "state at period boundary should match tick 0");

  for (let i = 0; i < 3; i++) {
    const dp = sWrap.position[i] - sPrev.position[i];
    assert.ok(
      Math.abs(dp - sPrev.velocity[i]) < 5e-3,
      `wrap seam position step[${i}] = ${dp}, velocity = ${sPrev.velocity[i]}`
    );
    const dr = normalizeAngle(sWrap.rotation[i] - sPrev.rotation[i]);
    assert.ok(
      Math.abs(dr - sPrev.angularVelocity[i]) < 1e-3,
      `wrap seam rotation step[${i}] = ${dr}, angVel = ${sPrev.angularVelocity[i]}`
    );
  }
});

test("velocity and angularVelocity closely match tick-to-tick finite differences", () => {
  for (const mode of BUILTIN_MODES) {
    const ticks = mode === "figure8" ? FIGURE8_PERIOD_TICKS : 600;
    for (let t = 0; t < ticks; t++) {
      const curr = sampleMotion(mode, t);
      const next = sampleMotion(mode, t + 1);
      assert.ok(curr && next);

      for (let i = 0; i < 3; i++) {
        const dp = next.position[i] - curr.position[i];
        // Trapezoidal average of curr and next velocity matches dp to O(dt³);
        // curr.velocity alone matches dp to O(dt²) (< 2e-3 m/tick for all modes).
        assert.ok(
          Math.abs(dp - curr.velocity[i]) < 2e-3,
          `${mode} tick ${t} pos[${i}]: dp=${dp}, v=${curr.velocity[i]}`
        );
        const vAvg = 0.5 * (curr.velocity[i] + next.velocity[i]);
        assert.ok(
          Math.abs(dp - vAvg) < 1e-5,
          `${mode} tick ${t} pos[${i}] midpoint: dp=${dp}, vAvg=${vAvg}`
        );

        const dr = normalizeAngle(next.rotation[i] - curr.rotation[i]);
        assert.ok(
          Math.abs(dr - curr.angularVelocity[i]) < 1e-3,
          `${mode} tick ${t} rot[${i}]: dr=${dr}, w=${curr.angularVelocity[i]}`
        );
        const wAvg = 0.5 * (curr.angularVelocity[i] + next.angularVelocity[i]);
        assert.ok(
          Math.abs(dr - wAvg) < 1e-5,
          `${mode} tick ${t} rot[${i}] midpoint: dr=${dr}, wAvg=${wAvg}`
        );
      }
    }
  }
});
