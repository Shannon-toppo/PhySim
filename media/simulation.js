// Simulation mode + recording/playback.
//
// Simulation: position/rotation are advanced from the velocities and the
// velocities from the accelerations, on a fixed Stormworks tick (1/60 s,
// stretched by the time scale — see timeScale.js).
// An accumulator decouples integration from the (variable) rAF cadence, so
// the motion is frame-rate independent and matches the rate the Lua side
// sees.
//
// Recording: each captured frame is the same shape as readState() —
// pos/rot/vel/angVel. The buffer lives in memory only; closing the panel
// discards it. Simulation, recording and playback are mutually exclusive
// where it matters: playback stops simulation/recording, recording can't
// start during playback.

import { TICKS_PER_SEC } from "./channels.js";
import { integrateTick } from "./integrator.js";
import { MOTION_MODES, sanitizeMotionMode, sampleMotion } from "./motions.js";
import { CSV_HEADER, csvRow } from "./csv.js";
import {
  simBtn, recBtn, playBtn, playLoopEl, playScrubEl, recLoadBtn, recExportBtn,
  recCountEl, timeScaleSel, motionModeEl, readNum, writeNum
} from "./dom.js";
import { targetGroup, requestRender } from "./scene.js";
import { syncInputsFromPose } from "./pose.js";
import { readState, sendState } from "./messaging.js";
import { resetTrail, sampleTrail } from "./visuals.js";
import { isLogging, logTick } from "./logging.js";
import { vscode } from "./vscodeApi.js";
import { TIME_SCALES, sanitizeTimeScale, formatTimeScale, getTimeScale, setCurrentTimeScale } from "./timeScale.js";

const TICK_DT_MS = 1000 / TICKS_PER_SEC;
/** Real time per tick at the current speed. */
let tickDtMs = TICK_DT_MS;
const MAX_CATCHUP_MS = 250;          // clamp after a stall so we don't fast-forward
let simulating = false;
let lastSimTime = 0;
let tickAccumulator = 0;

/** @type {import("./channels.js").PhysStateLike[]} */
const recordBuffer = [];
let recording = false;
let playing = false;
let playIndex = 0;
let lastPlayTime = 0;
let playAccumulator = 0;
let motionMode = "manual";
let motionTick = 0;

export function isSimulating() { return simulating; }
export function isPlaying() { return playing; }

export function resetMotionTick() { motionTick = 0; }

/** @param {boolean} on */
export function setSimulating(on) {
  if (simulating === on) return;
  if (on && playing) setPlaying(false);
  simulating = on;
  simBtn.classList.toggle("active", on);
  simBtn.textContent = on ? "⏸ Pause" : "▶ Simulate";
  if (on) { lastSimTime = performance.now(); tickAccumulator = 0; requestRender(); }
}

export function toggleSimulating() { setSimulating(!simulating); }

function integrateOneTick() {
  const scripted = sampleMotion(motionMode, motionTick);
  if (scripted) {
    motionTick++;
    applyFrame(scripted);
  } else {
    // The math is integrator.js's; this only moves it between the gizmo, the
    // number inputs and back. The gizmo's own angles are read unwrapped, which
    // integrateTick's wrap makes harmless.
    const next = integrateTick({
      position: [targetGroup.position.x, targetGroup.position.y, targetGroup.position.z],
      rotation: [targetGroup.rotation.x, targetGroup.rotation.y, targetGroup.rotation.z],
      velocity: [readNum("vx"), readNum("vy"), readNum("vz")],
      angularVelocity: [readNum("ax"), readNum("ay"), readNum("az")]
    }, {
      linear: [readNum("lax"), readNum("lay"), readNum("laz")],
      angular: [readNum("aax"), readNum("aay"), readNum("aaz")]
    });
    writeNum("vx", next.velocity[0]); writeNum("vy", next.velocity[1]); writeNum("vz", next.velocity[2]);
    writeNum("ax", next.angularVelocity[0]); writeNum("ay", next.angularVelocity[1]); writeNum("az", next.angularVelocity[2]);
    targetGroup.position.set(next.position[0], next.position[1], next.position[2]);
    targetGroup.rotation.set(next.rotation[0], next.rotation[1], next.rotation[2]);
  }

  sampleTrail();   // per tick, so a throttled rAF can't coarsen the trail
  // Both consumers want the post-integration state; read it once.
  if (recording || isLogging()) {
    const s = readState();
    if (recording) recordBuffer.push(s);
    logTick(s);
  }
}

function stepSimulation() {
  const now = performance.now();
  let elapsed = now - lastSimTime;
  lastSimTime = now;
  if (elapsed > MAX_CATCHUP_MS) elapsed = MAX_CATCHUP_MS;
  tickAccumulator += elapsed;
  let ticks = 0;
  while (tickAccumulator >= tickDtMs) {
    tickAccumulator -= tickDtMs;
    integrateOneTick();
    ticks++;
  }
  if (ticks > 0) {
    syncInputsFromPose();
    sendState();
    if (recording) { updateRecCount(); updatePlayBtn(); }
  }
}

function updateRecCount() {
  const n = recordBuffer.length;
  playScrubEl.max = String(Math.max(0, n - 1));
  playScrubEl.value = String(Math.min(playIndex, Math.max(0, n - 1)));
  playScrubEl.disabled = n === 0;
  recExportBtn.disabled = n === 0;
  if (n === 0) { recCountEl.textContent = ""; return; }
  const secs = (n / TICKS_PER_SEC).toFixed(2);
  recCountEl.textContent = playing
    ? `${playIndex}/${n} (${secs}s)`
    : `${n} frames (${secs}s)`;
}

function updatePlayBtn() {
  playBtn.disabled = recordBuffer.length === 0 && !playing;
  recExportBtn.disabled = recordBuffer.length === 0;
  playScrubEl.disabled = recordBuffer.length === 0;
}

/**
 * Replace the playback buffer with frames parsed from a PhySim CSV scenario
 * by the extension host, snap to frame 0, and get ready to play.
 * @param {import("./channels.js").PhysStateLike[]} frames
 */
export function loadScenarioFrames(frames) {
  if (!Array.isArray(frames) || frames.length === 0) return;
  if (recording) setRecording(false);
  if (simulating) setSimulating(false);
  if (playing) setPlaying(false);
  recordBuffer.length = 0;
  for (const f of frames) recordBuffer.push(f);
  playIndex = 0;
  resetTrail();
  applyFrame(recordBuffer[0]);
  syncInputsFromPose();
  sendState();
  updateRecCount();
  updatePlayBtn();
  requestRender();
}

/** @param {boolean} on */
export function setRecording(on) {
  if (recording === on) return;
  if (on && playing) return;
  recording = on;
  if (on) { recordBuffer.length = 0; playIndex = 0; }
  recBtn.classList.toggle("recording", on);
  recBtn.textContent = on ? "■ Stop Rec" : "● Rec";
  updateRecCount();
  updatePlayBtn();
}

/** @param {import("./channels.js").PhysStateLike} f */
function applyFrame(f) {
  targetGroup.position.set(f.position[0], f.position[1], f.position[2]);
  targetGroup.rotation.set(f.rotation[0], f.rotation[1], f.rotation[2]);
  writeNum("vx", f.velocity[0]);
  writeNum("vy", f.velocity[1]);
  writeNum("vz", f.velocity[2]);
  writeNum("ax", f.angularVelocity[0]);
  writeNum("ay", f.angularVelocity[1]);
  writeNum("az", f.angularVelocity[2]);
}

/** @param {boolean} on */
export function setPlaying(on) {
  if (playing === on) return;
  if (on) {
    if (recordBuffer.length === 0) return;
    if (recording) setRecording(false);
    if (simulating) setSimulating(false);
    playIndex = 0;
    resetTrail();   // rewinding to frame 0 teleports; start the path fresh
    lastPlayTime = performance.now();
    playAccumulator = 0;
  }
  playing = on;
  playBtn.classList.toggle("active", on);
  playBtn.textContent = on ? "■ Stop" : "▶ Play";
  updateRecCount();
  if (on) requestRender();
}

function stepPlayback() {
  const now = performance.now();
  let elapsed = now - lastPlayTime;
  lastPlayTime = now;
  if (elapsed > MAX_CATCHUP_MS) elapsed = MAX_CATCHUP_MS;
  playAccumulator += elapsed;
  let advanced = false;
  while (playAccumulator >= tickDtMs) {
    playAccumulator -= tickDtMs;
    if (playIndex >= recordBuffer.length) {
      if (playLoopEl.checked) {
        playIndex = 0;
        resetTrail();
      } else {
        setPlaying(false);
        break;
      }
    }
    applyFrame(recordBuffer[playIndex]);
    sampleTrail();
    logTick(recordBuffer[playIndex]);   // replaying writes rows too
    playIndex++;
    advanced = true;
  }
  if (advanced) {
    syncInputsFromPose();
    sendState();
    updateRecCount();
  }
}

/** Advance whichever of simulation/playback is active. Called once per rAF. */
export function step() {
  if (simulating) stepSimulation();
  else if (playing) stepPlayback();
}

/**
 * Change the simulation speed. The accumulators carry over, so switching
 * mid-run only changes how long the next tick takes to come due.
 * @param {unknown} scale one of TIME_SCALES (anything else means ×1)
 * @param {boolean} notify tell the host, which slows the Lua tick loop to match
 */
function setTimeScale(scale, notify) {
  setCurrentTimeScale(scale);
  const s = getTimeScale();
  tickDtMs = TICK_DT_MS / s;
  timeScaleSel.value = String(s);
  timeScaleSel.classList.toggle("slowed", s !== 1);
  if (notify) vscode.postMessage({ type: "timeScale", scale: s });
}

for (const s of TIME_SCALES) {
  const opt = document.createElement("option");
  opt.value = String(s);
  opt.textContent = formatTimeScale(s);
  timeScaleSel.append(opt);
}
// The host already runs Lua at the saved speed (it set it when opening the
// panel), so adopting it here needs no message back.
setTimeScale(sanitizeTimeScale(timeScaleSel.dataset.initial), false);
timeScaleSel.addEventListener("change", () => setTimeScale(timeScaleSel.value, true));

for (const m of MOTION_MODES) {
  const opt = document.createElement("option");
  opt.value = m.id;
  opt.textContent = m.label;
  opt.title = m.description;
  motionModeEl.append(opt);
}
motionModeEl.addEventListener("change", () => {
  motionMode = sanitizeMotionMode(motionModeEl.value);
  motionTick = 0;
  if (motionMode !== "manual") {
    const first = sampleMotion(motionMode, 0);
    if (first) {
      resetTrail();
      applyFrame(first);
      syncInputsFromPose();
      sendState();
      requestRender();
    }
  }
});

// toolbar buttons owned by this module
simBtn.addEventListener("click", () => setSimulating(!simulating));
recBtn.addEventListener("click", () => setRecording(!recording));
playBtn.addEventListener("click", () => setPlaying(!playing));
recLoadBtn.addEventListener("click", () => vscode.postMessage({ type: "scenarioLoadRequest" }));
recExportBtn.addEventListener("click", () => {
  if (recordBuffer.length === 0) return;
  const scale = getTimeScale();
  const rows = [CSV_HEADER];
  for (let i = 0; i < recordBuffer.length; i++) {
    const t = i / TICKS_PER_SEC;
    rows.push(csvRow(i, t, t, scale, recordBuffer[i]));
  }
  vscode.postMessage({ type: "recExport", rows });
});
playScrubEl.addEventListener("input", () => {
  if (recordBuffer.length === 0) return;
  const idx = Math.max(0, Math.min(recordBuffer.length - 1, Math.round(Number(playScrubEl.value) || 0)));
  playIndex = idx;
  resetTrail();
  applyFrame(recordBuffer[idx]);
  syncInputsFromPose();
  sendState();
  updateRecCount();
  requestRender();
});
