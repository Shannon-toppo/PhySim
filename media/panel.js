// PhySim webview entry point. The scene, input sync, simulation and preset
// logic live in sibling ES modules (loaded via relative imports — the CSP
// nonce on this script propagates to the whole module graph):
//
//   vscodeApi.js  — acquireVsCodeApi() singleton
//   channels.js   — CH13–17 derived math (parity-tested against PhySim.lua)
//   dom.js        — element registry, slider⇄number sync, channel table
//   scene.js      — Three.js scene, airplane mesh, orbit/transform controls
//   pose.js       — pose inputs ⇄ gizmo sync
//   messaging.js  — state streaming to the extension host
//   simulation.js — fixed-timestep integration + recording/playback
//   visuals.js    — path trail + velocity arrow (maths in trail.js)
//   presets.js    — preset save/load/delete UI
//   logging.js    — CSV channel logging (rows formatted by csv.js)
//
// This file only wires the modules together: toolbar mode buttons, reset,
// keyboard shortcuts, extension→webview messages, input events, and the
// render loop.

import { vscode } from "./vscodeApi.js";
import {
  modeButtons, spaceToggleBtn, resetBtn, sliders, numInputs, poseInputs, sidebarToggleBtn,
  vizFollowEl, camIsoBtn, camTopBtn, camFrontBtn, camSideBtn,
  runBarEl, runPauseBtn, runStep1Btn, runStep10Btn, runMetricsEl,
  viewport, monitorsSection, monitorsResizer,
  SLIDER_KEYS, POSE_KEYS, syncSliderFromNum, syncNumFromSlider
} from "./dom.js";
import {
  scene, renderer, camera, orbit, transform, targetGroup,
  updateLabels, flushResize, onRenderRequest, requestRender,
  setFollowCamera, updateFollowCamera, setCameraView
} from "./scene.js";
import { syncPoseFromInputs, syncInputsFromPose } from "./pose.js";
import { scheduleSend, sendState } from "./messaging.js";
import { requestScreens } from "./monitorMessaging.js";
import { applyScreenConfig, applyScreenPixels, applyMapStyle } from "./mcScreen.js";
import { applyControlsConfig } from "./controls.js";
import {
  isSimulating, isPlaying, setSimulating, toggleSimulating, step,
  loadScenarioFrames, resetMotionTick
} from "./simulation.js";
import { renderPresetList, applyPresetState } from "./presets.js";
import { updateVisuals, resetTrail } from "./visuals.js";
import { applyCsvState, applyCsvDialog } from "./logging.js";
import { applyIoSamples, applyProperties, applyHeldInputs, clearIoHistory } from "./ioPanel.js";

// --- Mode buttons / reset ----------------------------------------------------
/** @param {string} mode */
function setMode(mode) {
  transform.setMode(/** @type {"translate" | "rotate" | "scale"} */ (mode));
  modeButtons.forEach(b => b.classList.toggle("active", b.dataset.mode === mode));
  requestRender();
}
modeButtons.forEach(b => b.addEventListener("click", () => setMode(b.dataset.mode ?? "translate")));

/** @type {"world" | "local"} */
let gizmoSpace = "world";
function toggleGizmoSpace() {
  gizmoSpace = gizmoSpace === "world" ? "local" : "world";
  transform.setSpace(gizmoSpace);
  spaceToggleBtn.textContent = gizmoSpace === "local" ? "Local" : "World";
  spaceToggleBtn.classList.toggle("active", gizmoSpace === "local");
  requestRender();
}
spaceToggleBtn.addEventListener("click", toggleGizmoSpace);

vizFollowEl.addEventListener("change", () => setFollowCamera(vizFollowEl.checked));
camIsoBtn.addEventListener("click", () => setCameraView("iso"));
camTopBtn.addEventListener("click", () => setCameraView("top"));
camFrontBtn.addEventListener("click", () => setCameraView("front"));
camSideBtn.addEventListener("click", () => setCameraView("side"));

// --- Script run pause / step / metrics ----------------------------------------
let runPaused = false;
/** @param {{ tick: number, tps: number, tickMs: number, paused: boolean } | null} m */
function applyMetrics(m) {
  if (!m) {
    runPaused = false;
    runBarEl.classList.add("hidden");
    runMetricsEl.textContent = "";
    return;
  }
  runBarEl.classList.remove("hidden");
  runPaused = m.paused === true;
  runPauseBtn.textContent = runPaused ? "▶" : "⏸";
  runPauseBtn.classList.toggle("active", runPaused);
  runPauseBtn.title = runPaused ? "Resume microcontroller ticks" : "Pause microcontroller ticks";
  const tpsText = runPaused ? "PAUSED" : `${m.tps.toFixed(1)} TPS`;
  runMetricsEl.textContent = `T${m.tick} · ${tpsText} · ${m.tickMs.toFixed(2)}ms`;
}
runPauseBtn.addEventListener("click", () => {
  vscode.postMessage({ type: "runSetPaused", paused: !runPaused });
});
runStep1Btn.addEventListener("click", () => {
  vscode.postMessage({ type: "runStepTicks", count: 1 });
});
runStep10Btn.addEventListener("click", () => {
  vscode.postMessage({ type: "runStepTicks", count: 10 });
});

function resetGizmo() {
  setSimulating(false);
  resetMotionTick();
  targetGroup.position.set(0, 0, 0);
  targetGroup.rotation.set(0, 0, 0);
  for (const k of SLIDER_KEYS) {
    sliders[k].value   = "0";
    numInputs[k].value = "0";
  }
  for (const k of POSE_KEYS) poseInputs[k].value = "0";
  resetTrail();          // the old path no longer belongs to where we are now
  scheduleSend();
  requestRender();
}
resetBtn.addEventListener("click", resetGizmo);

// --- Sidebar visibility --------------------------------------------------------
// Collapsing the right column is a pure CSS class on <body>; the viewport and
// the monitor list each observe their own size, so the renderer and the monitor
// fit scale re-layout without being told.
let sidebarVisible = true;
/** @param {boolean} visible */
function setSidebarVisible(visible) {
  sidebarVisible = visible;
  document.body.classList.toggle("sidebar-hidden", !visible);
  sidebarToggleBtn.classList.toggle("active", visible);
  sidebarToggleBtn.setAttribute("aria-pressed", String(visible));
}
sidebarToggleBtn.addEventListener("click", () => setSidebarVisible(!sidebarVisible));
setSidebarVisible(true);

// --- Viewport / monitor splitter -----------------------------------------------
// Dragging the handle sets --monitors-h, which panel.css uses as the monitor
// row's track size (it is "auto" — size to the contents — until then). Both
// rows observe their own size, so the renderer and the monitor fit scale follow.
const MIN_MONITORS_H = 72;   // the Monitors header plus a sliver of canvas
const MIN_VIEWPORT_H = 120;  // enough 3D view left to still aim the gizmo

/**
 * Apply a monitor-row height, clamped to what the panel can actually give it.
 * @param {number} h desired height in px
 */
function setMonitorsHeight(h) {
  const top = viewport.getBoundingClientRect().top;   // below the toolbar
  const room = document.body.clientHeight - top - monitorsResizer.offsetHeight;
  const max = Math.max(MIN_MONITORS_H, room - MIN_VIEWPORT_H);
  const clamped = Math.min(Math.max(h, MIN_MONITORS_H), max);
  document.body.classList.add("monitors-sized");
  document.body.style.setProperty("--monitors-h", clamped + "px");
}

/** Back to sizing the row to its contents (capped at 50vh by the stylesheet). */
function resetMonitorsHeight() {
  document.body.classList.remove("monitors-sized");
  document.body.style.removeProperty("--monitors-h");
}

monitorsResizer.addEventListener("pointerdown", e => {
  if (e.button !== 0) return;
  monitorsResizer.setPointerCapture(e.pointerId);    // keep the drag while the
  document.body.classList.add("resizing-monitors");  // pointer outruns the handle
  // No preventDefault here: it would also suppress the compatibility mouse
  // events, and with them the double-click that resets the height. The
  // body class kills text selection for the duration instead.
});
monitorsResizer.addEventListener("pointermove", e => {
  if (!monitorsResizer.hasPointerCapture(e.pointerId)) return;
  // Grab the handle by its middle, so it stays under the cursor.
  setMonitorsHeight(document.body.clientHeight - e.clientY - monitorsResizer.offsetHeight / 2);
});
/** @param {PointerEvent} e */
function endMonitorDrag(e) {
  if (monitorsResizer.hasPointerCapture(e.pointerId)) monitorsResizer.releasePointerCapture(e.pointerId);
  document.body.classList.remove("resizing-monitors");
}
monitorsResizer.addEventListener("pointerup", endMonitorDrag);
monitorsResizer.addEventListener("pointercancel", endMonitorDrag);
monitorsResizer.addEventListener("dblclick", resetMonitorsHeight);
monitorsResizer.addEventListener("keydown", e => {
  const step = e.shiftKey ? 48 : 16;
  const now = monitorsSection.getBoundingClientRect().height;
  if (e.key === "ArrowUp") setMonitorsHeight(now + step);
  else if (e.key === "ArrowDown") setMonitorsHeight(now - step);
  else if (e.key === "Home" || e.key === "End") resetMonitorsHeight();
  else return;
  e.preventDefault();
});
// A shrinking panel can leave the dragged height over its own limit.
window.addEventListener("resize", () => {
  if (document.body.classList.contains("monitors-sized")) {
    setMonitorsHeight(monitorsSection.getBoundingClientRect().height);
  }
});

// --- Keyboard shortcuts inside the panel --------------------------------------
window.addEventListener("keydown", e => {
  if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
  if (e.key === "w" || e.key === "W") setMode("translate");
  else if (e.key === "e" || e.key === "E") setMode("rotate");
  else if (e.key === "q" || e.key === "Q") toggleGizmoSpace();
  else if (e.key === "r" || e.key === "R") resetGizmo();
  else if (e.key === "h" || e.key === "H") setSidebarVisible(!sidebarVisible);
  else if (e.key === " ") { e.preventDefault(); toggleSimulating(); }
});

// --- extension -> webview ------------------------------------------------------
window.addEventListener("message", e => {
  const msg = e.data;
  if (!msg) return;
  if (msg.type === "reset") resetGizmo();
  else if (msg.type === "presetList") renderPresetList(Array.isArray(msg.names) ? msg.names : []);
  else if (msg.type === "presetLoaded") applyPresetState(msg.state);
  // An AI agent's run, mirrored by the host: its pose replaces whatever the
  // panel was doing — a running Simulate would only fight it.
  else if (msg.type === "mirrorPose") { setSimulating(false); applyPresetState(msg.state, true); }
  // Closed-loop pose written by Lua (`PhySim:setPose` / `setVelocity`): apply
  // to gizmo and trail without echoing back an infinite state loop.
  else if (msg.type === "scriptPose") {
    setSimulating(false);
    applyPresetState(msg.state, true, false);
  }
  else if (msg.type === "scenarioLoaded") loadScenarioFrames(Array.isArray(msg.frames) ? msg.frames : []);
  else if (msg.type === "csvState") applyCsvState(msg);
  else if (msg.type === "csvDialog") applyCsvDialog();
  // The microcontroller's monitors, rasterised by the engine in the host.
  else if (msg.type === "screenConfig") applyScreenConfig(Array.isArray(msg.screens) ? msg.screens : []);
  else if (msg.type === "screenPixels") applyScreenPixels(Array.isArray(msg.frames) ? msg.frames : []);
  else if (msg.type === "controlsConfig") applyControlsConfig(msg.controls, msg.readOnly === true);
  else if (msg.type === "mapStyle") applyMapStyle(msg.style);
  // Composite outputs, live properties, direct inputs & runtime metrics.
  else if (msg.type === "ioSamples") applyIoSamples(Array.isArray(msg.samples) ? msg.samples : []);
  else if (msg.type === "ioReset") clearIoHistory();
  else if (msg.type === "propertiesConfig") applyProperties(Array.isArray(msg.properties) ? msg.properties : []);
  else if (msg.type === "heldInputsConfig") applyHeldInputs(msg.held);
  else if (msg.type === "runMetrics") applyMetrics(msg.metrics ?? null);
});

// --- Input events --------------------------------------------------------------
for (const k of SLIDER_KEYS) {
  sliders[k].addEventListener("input", () => { syncNumFromSlider(k); scheduleSend(); requestRender(); });
  numInputs[k].addEventListener("input", () => { syncSliderFromNum(k); scheduleSend(); requestRender(); });
}
for (const k of POSE_KEYS) {
  poseInputs[k].addEventListener("input", () => { syncPoseFromInputs(); scheduleSend(); requestRender(); });
}

// Per-field reset buttons (the small ↺ next to each number box). Zero a single
// value without touching the others.
/** @param {string} k */
function resetField(k) {
  if (POSE_KEYS.includes(k)) {
    poseInputs[k].value = "0";
    syncPoseFromInputs();
  } else if (SLIDER_KEYS.includes(k)) {
    numInputs[k].value = "0";
    sliders[k].value = "0";
  } else {
    return;
  }
  scheduleSend();
  requestRender();
}
for (const btn of /** @type {NodeListOf<HTMLButtonElement>} */ (document.querySelectorAll(".rst"))) {
  btn.addEventListener("click", () => resetField(btn.dataset.reset ?? ""));
}

// transform changes also schedule a send, and mirror the new gizmo state back
// into the position/rotation number inputs so typed and dragged input stay
// visibly in sync.
transform.addEventListener("change", scheduleSend);
transform.addEventListener("objectChange", () => { syncInputsFromPose(); scheduleSend(); requestRender(); });

// --- Render loop ----------------------------------------------------------------
// Runs on demand when idle and continuously only while Simulate or Playback is
// advancing the target.
let renderScheduled = false;
function scheduleRender() {
  if (renderScheduled) return;
  renderScheduled = true;
  requestAnimationFrame(loop);
}
onRenderRequest(scheduleRender);

function loop() {
  renderScheduled = false;
  flushResize();        // apply a pending resize before drawing, never after
  step();               // simulation or playback, whichever is active
  updateVisuals();      // trail sample + velocity arrow
  updateFollowCamera(); // track moving target when Follow camera is on
  orbit.update();
  updateLabels();
  renderer.render(scene, camera);
  if (isSimulating() || isPlaying()) scheduleRender();
}
scheduleRender();

// initial send (sets the table to all zeros and hands the host the pose a run starts from)
sendState();
// repaint monitors if the simulator was already running when this panel opened
requestScreens();
