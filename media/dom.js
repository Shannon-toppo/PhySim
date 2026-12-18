// DOM element registry and input-sync helpers for the PhySim webview.
// All getElementById lookups live here so the other modules import typed
// references instead of re-querying. Also owns the single re-entry guard
// shared by every sync helper (see syncGuard).

import { deriveChannels } from "./channels.js";

/**
 * @param {string} id
 * @returns {HTMLElement}
 */
function mustGet(id) {
  const el = document.getElementById(id);
  if (!el) throw new Error("PhySim panel: missing element #" + id);
  return el;
}

/**
 * @param {string} id
 * @returns {HTMLInputElement}
 */
function mustGetInput(id) {
  return /** @type {HTMLInputElement} */ (mustGet(id));
}

export const viewport = mustGet("viewport");
export const modeButtons = /** @type {HTMLButtonElement[]} */ (Array.from(document.querySelectorAll("#toolbar button.mode")));
export const spaceToggleBtn = /** @type {HTMLButtonElement} */ (mustGet("space-toggle"));
export const resetBtn = mustGet("reset");
export const simBtn = mustGet("simulate");
export const motionModeEl = /** @type {HTMLSelectElement} */ (mustGet("motion-mode"));
export const recBtn = mustGet("record");
export const playBtn = /** @type {HTMLButtonElement} */ (mustGet("play"));
export const playLoopEl = /** @type {HTMLInputElement} */ (mustGet("play-loop"));
export const playScrubEl = /** @type {HTMLInputElement} */ (mustGet("play-scrub"));
export const recLoadBtn = /** @type {HTMLButtonElement} */ (mustGet("rec-load"));
export const recExportBtn = /** @type {HTMLButtonElement} */ (mustGet("rec-export"));
export const recCountEl = mustGet("rec-count");
export const timeScaleSel = /** @type {HTMLSelectElement} */ (mustGet("time-scale"));

// Script execution controls & live metrics (pause / +1t / +10t / TPS).
export const runBarEl = mustGet("run-bar");
export const runPauseBtn = /** @type {HTMLButtonElement} */ (mustGet("run-pause"));
export const runStep1Btn = /** @type {HTMLButtonElement} */ (mustGet("run-step1"));
export const runStep10Btn = /** @type {HTMLButtonElement} */ (mustGet("run-step10"));
export const runMetricsEl = mustGet("run-metrics");

// CSV channel logging (media/logging.js owns the behaviour; the file is
// written on the extension side).
export const csvBtn = /** @type {HTMLButtonElement} */ (mustGet("csv-log"));
export const csvCountEl = mustGet("csv-count");

// Sidebar visibility toggle — hides the sliders/number inputs so the viewport
// and the monitor section get the full panel width (panel.js owns the state).
export const sidebarToggleBtn = /** @type {HTMLButtonElement} */ (mustGet("sidebar-toggle"));

// The microcontroller's monitors (pictures rasterised by the engine). The
// section's own elements live in monitorDom.js, which the stand-alone monitor
// window loads without this file.
export { monitorsSection } from "./monitorDom.js";
// Drag handle between the viewport and the monitor section (panel.js owns the
// drag; mcScreen.js hides it via body.no-monitors when there is nothing to show).
export const monitorsResizer = mustGet("monitors-resizer");

// vx-vz: linear velocity, ax-az: angular velocity (CH7-12, sent to the host).
// lax-laz / aax-aaz: linear / angular acceleration — webview-only, they drive
// the velocities during simulation but are never sent as channels.
export const VEL_KEYS   = ["vx", "vy", "vz", "ax", "ay", "az"];
export const ACCEL_KEYS = ["lax", "lay", "laz", "aax", "aay", "aaz"];
export const SLIDER_KEYS = [...VEL_KEYS, ...ACCEL_KEYS];

/** @type {Record<string, HTMLInputElement>} */
export const sliders = {};
/** @type {Record<string, HTMLInputElement>} */
export const numInputs = {};
for (const k of SLIDER_KEYS) {
  sliders[k]   = mustGetInput(k);
  numInputs[k] = mustGetInput(k + "-num");
}

export const POSE_KEYS = ["px", "py", "pz", "rx", "ry", "rz"];
/** @type {Record<string, HTMLInputElement>} */
export const poseInputs = {};
for (const k of POSE_KEYS) poseInputs[k] = mustGetInput(k + "-num");

/** @type {Record<number, HTMLElement>} */
export const channelOut = {};
for (let i = 1; i <= 17; i++) channelOut[i] = mustGet("c" + i);

// Motion visualisation toggles (media/visuals.js owns their behaviour).
export const vizTrailEl      = /** @type {HTMLInputElement} */ (mustGet("viz-trail"));
export const vizTrailLenEl   = /** @type {HTMLSelectElement} */ (mustGet("viz-trail-len"));
export const vizTrailClearBtn = mustGet("viz-trail-clear");
export const vizVelEl        = /** @type {HTMLInputElement} */ (mustGet("viz-vel"));
export const vizFollowEl     = /** @type {HTMLInputElement} */ (mustGet("viz-follow"));
export const camIsoBtn       = /** @type {HTMLButtonElement} */ (mustGet("cam-iso"));
export const camTopBtn       = /** @type {HTMLButtonElement} */ (mustGet("cam-top"));
export const camFrontBtn     = /** @type {HTMLButtonElement} */ (mustGet("cam-front"));
export const camSideBtn      = /** @type {HTMLButtonElement} */ (mustGet("cam-side"));

// preset UI elements
export const presetNameEl    = /** @type {HTMLInputElement} */ (mustGet("preset-name"));
export const presetListEl    = /** @type {HTMLSelectElement} */ (mustGet("preset-list"));
export const presetSaveBtn   = mustGet("preset-save");
export const presetLoadBtn   = mustGet("preset-load");
export const presetDeleteBtn = mustGet("preset-delete");
export const presetExportBtn = /** @type {HTMLButtonElement} */ (mustGet("preset-export"));
export const presetImportBtn = /** @type {HTMLButtonElement} */ (mustGet("preset-import"));

// Composite outputs + live time-series graph, properties editor & direct inputs (media/ioPanel.js).
export const ioGraphCanvas   = /** @type {HTMLCanvasElement} */ (mustGet("io-graph"));
export const ioGraphWindowEl = /** @type {HTMLSelectElement} */ (mustGet("io-graph-window"));
export const ioGraphPauseBtn = /** @type {HTMLButtonElement} */ (mustGet("io-graph-pause"));
export const ioGraphClearBtn = /** @type {HTMLButtonElement} */ (mustGet("io-graph-clear"));
export const ioGraphLegendEl = mustGet("io-graph-legend");
export const ioOutFilterEl   = /** @type {HTMLSelectElement} */ (mustGet("io-out-filter"));
export const ioOutListEl     = mustGet("io-out-list");
export const ioPropsListEl   = mustGet("io-props-list");
export const ioPropLabelEl   = /** @type {HTMLInputElement} */ (mustGet("io-prop-label"));
export const ioPropKindEl    = /** @type {HTMLSelectElement} */ (mustGet("io-prop-kind"));
export const ioPropAddBtn    = /** @type {HTMLButtonElement} */ (mustGet("io-prop-add"));
export const ioInKindEl      = /** @type {HTMLSelectElement} */ (mustGet("io-in-kind"));
export const ioInChannelEl   = /** @type {HTMLInputElement} */ (mustGet("io-in-ch"));
export const ioInAddBtn      = /** @type {HTMLButtonElement} */ (mustGet("io-in-add"));
export const ioInListEl      = mustGet("io-in-list");

// Single re-entry guard shared by ALL sync helpers — slider⇄number below AND
// pose⇄gizmo in pose.js. The original monolith used one flag for both; keep
// it that way, splitting it would subtly change the re-entrancy behaviour.
export const syncGuard = { active: false };

// The range slider clamps to its min/max but the number input accepts
// arbitrary values; on typed input we let the slider clamp visually but keep
// the raw number for transmission. Each pair stays in sync without firing
// recursive events thanks to the guard flag.

/** @param {string} k */
export function syncSliderFromNum(k) {
  if (syncGuard.active) return;
  syncGuard.active = true;
  const n = parseFloat(numInputs[k].value);
  sliders[k].value = Number.isFinite(n) ? String(n) : "0";  // slider auto-clamps
  syncGuard.active = false;
}

/** @param {string} k */
export function syncNumFromSlider(k) {
  if (syncGuard.active) return;
  syncGuard.active = true;
  numInputs[k].value = sliders[k].value;
  syncGuard.active = false;
}

/**
 * The number input holds the source-of-truth value (may exceed slider
 * range); fall back to the slider only if it's empty/invalid.
 * @param {string} k
 * @returns {number}
 */
export function readNum(k) {
  const n = parseFloat(numInputs[k].value);
  return Number.isFinite(n) ? n : (parseFloat(sliders[k].value) || 0);
}

/**
 * String(n) round-trips a JS number exactly, so the input stays the precise
 * source of truth; the slider just tracks it visually (and auto-clamps).
 * @param {string} k
 * @param {number} n
 */
export function writeNum(k, n) {
  numInputs[k].value = String(n);
  sliders[k].value = String(n);
}

/** @param {import("./channels.js").PhysStateLike} s */
export function refreshChannelTable(s) {
  channelOut[1].textContent  = s.position[0].toFixed(3);
  channelOut[2].textContent  = s.position[1].toFixed(3);
  channelOut[3].textContent  = s.position[2].toFixed(3);
  channelOut[4].textContent  = s.rotation[0].toFixed(3);
  channelOut[5].textContent  = s.rotation[1].toFixed(3);
  channelOut[6].textContent  = s.rotation[2].toFixed(3);
  channelOut[7].textContent  = s.velocity[0].toFixed(3);
  channelOut[8].textContent  = s.velocity[1].toFixed(3);
  channelOut[9].textContent  = s.velocity[2].toFixed(3);
  channelOut[10].textContent = s.angularVelocity[0].toFixed(3);
  channelOut[11].textContent = s.angularVelocity[1].toFixed(3);
  channelOut[12].textContent = s.angularVelocity[2].toFixed(3);

  // derived channels (CH13-17) — math lives in channels.js; the Lua twin in
  // PhySim.lua:injectAsInputs is guarded by test/parity.test.mjs
  const d = deriveChannels(s);
  channelOut[13].textContent = d.linAbs.toFixed(3);
  channelOut[14].textContent = d.angAbs.toFixed(3);
  channelOut[15].textContent = d.tiltZ.toFixed(4);
  channelOut[16].textContent = d.tiltX.toFixed(4);
  channelOut[17].textContent = d.compass.toFixed(4);
}
