// Composite Outputs (+ live time-series graph), Live Property Editor, and
// Direct Composite Inputs panel inside the sidebar.
//
// Pure plotting math and ring-buffer state live in media/ioGraph.js (unit
// tested in Node). This file wires DOM controls, canvas painting, and
// postMessage traffic with the extension host.

import { vscode } from "./vscodeApi.js";
import {
  IO_CHANNELS, IoHistory, colorForChannel, computeNumericRange, mapSeriesPoints, formatIoValue
} from "./ioGraph.js";
import {
  ioGraphCanvas, ioGraphWindowEl, ioGraphPauseBtn, ioGraphClearBtn, ioGraphLegendEl,
  ioOutFilterEl, ioOutListEl,
  ioPropsListEl, ioPropLabelEl, ioPropKindEl, ioPropAddBtn,
  ioInKindEl, ioInChannelEl, ioInAddBtn, ioInListEl
} from "./dom.js";

/**
 * @typedef {{ tick: number, inputNumbers: number[], inputBooleans: boolean[], outputNumbers: number[], outputBooleans: boolean[] }} IoSample
 * @typedef {{ label: string, kind: "number" | "bool" | "text", value: number | boolean | string }} PropertyRecord
 * @typedef {{ numbers: Array<[number, number]>, booleans: Array<[number, boolean]> }} HeldInputs
 */

const history = new IoHistory(300);
let graphPaused = false;
/** @type {Set<number>} 1-based numeric output channels explicitly plotted. */
const plottedNumbers = new Set();
/** @type {Set<number>} 1-based boolean output channels explicitly plotted. */
const plottedBools = new Set();
/** True until the user manually clicks a channel; lets us auto-plot active channels at first. */
let autoPlot = true;

let repaintPending = false;
/** @type {CanvasRenderingContext2D | null} */
const graphCtx = ioGraphCanvas.getContext("2d");

/** @param {IoSample[]} samples */
export function applyIoSamples(samples) {
  if (!Array.isArray(samples) || samples.length === 0) return;
  if (!graphPaused) {
    for (const s of samples) {
      if (!s || typeof s !== "object") continue;
      history.push(Number(s.tick) || 0, s.outputNumbers, s.outputBooleans);
    }
    if (autoPlot) {
      for (const ch of history.activeNumberChannels()) {
        if (plottedNumbers.size < 4) plottedNumbers.add(ch);
      }
      for (const ch of history.activeBoolChannels()) {
        if (plottedBools.size < 4) plottedBools.add(ch);
      }
    }
  }
  scheduleIoPaint();
}

export function clearIoHistory() {
  history.clear();
  scheduleIoPaint();
}

function scheduleIoPaint() {
  if (repaintPending) return;
  repaintPending = true;
  requestAnimationFrame(() => {
    repaintPending = false;
    renderOutputsList();
    renderGraph();
  });
}

// --- Outputs list ------------------------------------------------------------

function renderOutputsList() {
  const latest = history.latest();
  const mode = ioOutFilterEl.value;
  ioOutListEl.innerHTML = "";
  if (!latest) {
    const empty = document.createElement("div");
    empty.className = "io-empty";
    empty.textContent = "Run a script (F6) to inspect outputs.";
    ioOutListEl.appendChild(empty);
    return;
  }

  /** @type {number[]} */
  const numChannels = mode === "all"
    ? Array.from({ length: IO_CHANNELS }, (_, i) => i + 1)
    : Array.from(new Set([...history.activeNumberChannels(), ...plottedNumbers])).sort((a, b) => a - b);

  /** @type {number[]} */
  const boolChannels = mode === "all"
    ? Array.from({ length: IO_CHANNELS }, (_, i) => i + 1)
    : Array.from(new Set([...history.activeBoolChannels(), ...plottedBools])).sort((a, b) => a - b);

  if (numChannels.length === 0 && boolChannels.length === 0) {
    const empty = document.createElement("div");
    empty.className = "io-empty";
    empty.textContent = "All outputs are 0 / false. Switch to All 32 to inspect every channel.";
    ioOutListEl.appendChild(empty);
    return;
  }

  for (const ch of numChannels) {
    const val = latest.numbers[ch - 1] ?? 0;
    const plotted = plottedNumbers.has(ch);
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "io-chip" + (plotted ? " plotted" : "");
    chip.title = `Click to ${plotted ? "hide" : "plot"} Number Output CH${ch} on the graph`;
    if (plotted) chip.style.borderColor = colorForChannel(ch, false);

    const swatch = document.createElement("span");
    swatch.className = "io-swatch";
    swatch.style.background = plotted ? colorForChannel(ch, false) : "transparent";

    const label = document.createElement("span");
    label.className = "io-ch";
    label.textContent = `N${ch}`;

    const out = document.createElement("span");
    out.className = "io-val";
    out.textContent = formatIoValue(val);

    chip.append(swatch, label, out);
    chip.addEventListener("click", () => {
      autoPlot = false;
      if (plottedNumbers.has(ch)) plottedNumbers.delete(ch);
      else plottedNumbers.add(ch);
      scheduleIoPaint();
    });
    ioOutListEl.appendChild(chip);
  }

  for (const ch of boolChannels) {
    const on = (latest.booleans[ch - 1] ?? 0) !== 0;
    const plotted = plottedBools.has(ch);
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "io-chip io-chip-bool" + (on ? " on" : "") + (plotted ? " plotted" : "");
    chip.title = `Click to ${plotted ? "hide" : "plot"} Bool Output CH${ch} on the graph`;
    if (plotted) chip.style.borderColor = colorForChannel(ch, true);

    const swatch = document.createElement("span");
    swatch.className = "io-swatch";
    swatch.style.background = plotted ? colorForChannel(ch, true) : "transparent";

    const label = document.createElement("span");
    label.className = "io-ch";
    label.textContent = `B${ch}`;

    const out = document.createElement("span");
    out.className = "io-val";
    out.textContent = on ? "ON" : "OFF";

    chip.append(swatch, label, out);
    chip.addEventListener("click", () => {
      autoPlot = false;
      if (plottedBools.has(ch)) plottedBools.delete(ch);
      else plottedBools.add(ch);
      scheduleIoPaint();
    });
    ioOutListEl.appendChild(chip);
  }
}

// --- Live time-series graph --------------------------------------------------

function renderGraph() {
  if (!graphCtx) return;
  const dpr = window.devicePixelRatio || 1;
  const cssW = Math.max(180, ioGraphCanvas.clientWidth || 216);
  const cssH = Math.max(88, ioGraphCanvas.clientHeight || 110);
  const targetW = Math.round(cssW * dpr);
  const targetH = Math.round(cssH * dpr);
  if (ioGraphCanvas.width !== targetW || ioGraphCanvas.height !== targetH) {
    ioGraphCanvas.width = targetW;
    ioGraphCanvas.height = targetH;
  }

  const ctx = graphCtx;
  ctx.save();
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, cssW, cssH);

  // Dark graph backdrop.
  ctx.fillStyle = "rgba(0, 0, 0, 0.28)";
  ctx.fillRect(0, 0, cssW, cssH);

  const samples = history.samples();
  const numList = Array.from(plottedNumbers).sort((a, b) => a - b);
  const boolList = Array.from(plottedBools).sort((a, b) => a - b);

  // Reserve a compact bottom band for boolean logic traces when any are plotted.
  const boolBandH = boolList.length > 0 ? Math.min(36, 6 + boolList.length * 10) : 0;
  const plotTop = 6;
  const plotBottom = Math.max(plotTop + 24, cssH - boolBandH - 6);
  const plotH = plotBottom - plotTop;
  const plotLeft = 4;
  const plotRight = cssW - 4;
  const plotW = Math.max(10, plotRight - plotLeft);

  // Subtle horizontal grid lines.
  ctx.strokeStyle = "rgba(255, 255, 255, 0.08)";
  ctx.lineWidth = 1;
  for (let i = 0; i <= 4; i++) {
    const y = Math.round(plotTop + (plotH * i) / 4) + 0.5;
    ctx.beginPath();
    ctx.moveTo(plotLeft, y);
    ctx.lineTo(plotRight, y);
    ctx.stroke();
  }

  if (samples.length === 0 || (numList.length === 0 && boolList.length === 0)) {
    ctx.fillStyle = "rgba(200, 200, 200, 0.45)";
    ctx.font = "10px sans-serif";
    ctx.fillText(samples.length === 0 ? "Waiting for output ticks…" : "Click a channel chip below to plot", 8, plotTop + plotH / 2 + 3);
    ctx.restore();
    renderLegend(numList, boolList);
    return;
  }

  if (numList.length > 0) {
    const { min, max } = computeNumericRange(samples, numList);
    // Zero reference line when 0 sits inside the visible range.
    if (min < 0 && max > 0) {
      const zeroY = plotTop + (1 - (0 - min) / (max - min)) * plotH;
      ctx.strokeStyle = "rgba(255, 255, 255, 0.22)";
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(plotLeft, zeroY);
      ctx.lineTo(plotRight, zeroY);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    ctx.lineWidth = 1.5;
    for (const ch of numList) {
      const pts = mapSeriesPoints(samples, ch, plotW, plotH, min, max);
      if (pts.length === 0) continue;
      ctx.strokeStyle = colorForChannel(ch, false);
      ctx.beginPath();
      ctx.moveTo(plotLeft + pts[0].x, plotTop + pts[0].y);
      for (let i = 1; i < pts.length; i++) {
        ctx.lineTo(plotLeft + pts[i].x, plotTop + pts[i].y);
      }
      ctx.stroke();
    }

    // Min / Max labels on the left edge.
    ctx.fillStyle = "rgba(220, 220, 220, 0.65)";
    ctx.font = "9px monospace";
    ctx.fillText(formatIoValue(max), plotLeft + 2, plotTop + 8);
    ctx.fillText(formatIoValue(min), plotLeft + 2, plotBottom - 2);
  }

  if (boolList.length > 0) {
    const rowH = Math.max(6, Math.floor((boolBandH - 4) / boolList.length));
    const denom = Math.max(1, samples.length - 1);
    ctx.lineWidth = 1.4;
    for (let r = 0; r < boolList.length; r++) {
      const ch = boolList[r];
      const baseY = plotBottom + 4 + (r + 1) * rowH - 1;
      const highY = baseY - Math.max(3, rowH - 3);
      ctx.strokeStyle = colorForChannel(ch, true);
      ctx.beginPath();
      for (let i = 0; i < samples.length; i++) {
        const x = plotLeft + (i / denom) * plotW;
        const y = (samples[i].booleans[ch - 1] ?? 0) !== 0 ? highY : baseY;
        if (i === 0) {
          ctx.moveTo(x, y);
        } else {
          const prevY = (samples[i - 1].booleans[ch - 1] ?? 0) !== 0 ? highY : baseY;
          if (prevY !== y) ctx.lineTo(x, prevY);
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
    }
  }

  ctx.restore();
  renderLegend(numList, boolList);
}

/**
 * @param {number[]} numList
 * @param {number[]} boolList
 */
function renderLegend(numList, boolList) {
  ioGraphLegendEl.innerHTML = "";
  const latest = history.latest();
  for (const ch of numList) {
    const item = document.createElement("span");
    item.className = "io-legend-item";
    const val = latest ? formatIoValue(latest.numbers[ch - 1] ?? 0) : "—";
    item.innerHTML = `<i style="background:${colorForChannel(ch, false)}"></i>N${ch}=${val}`;
    ioGraphLegendEl.appendChild(item);
  }
  for (const ch of boolList) {
    const item = document.createElement("span");
    item.className = "io-legend-item";
    const val = latest ? ((latest.booleans[ch - 1] ?? 0) !== 0 ? "1" : "0") : "—";
    item.innerHTML = `<i style="background:${colorForChannel(ch, true)}"></i>B${ch}=${val}`;
    ioGraphLegendEl.appendChild(item);
  }
}

ioGraphWindowEl.addEventListener("change", () => {
  const cap = parseInt(ioGraphWindowEl.value, 10);
  if (Number.isFinite(cap)) history.setCapacity(cap);
  scheduleIoPaint();
});

ioGraphPauseBtn.addEventListener("click", () => {
  graphPaused = !graphPaused;
  ioGraphPauseBtn.classList.toggle("active", graphPaused);
  ioGraphPauseBtn.textContent = graphPaused ? "▶" : "⏸";
  ioGraphPauseBtn.title = graphPaused ? "Resume graph updates" : "Pause graph updates";
});

ioGraphClearBtn.addEventListener("click", () => {
  clearIoHistory();
});

ioOutFilterEl.addEventListener("change", () => scheduleIoPaint());

if (typeof ResizeObserver !== "undefined") {
  new ResizeObserver(() => scheduleIoPaint()).observe(ioGraphCanvas);
}

// --- Live Properties Editor --------------------------------------------------

/** @param {PropertyRecord[]} properties */
export function applyProperties(properties) {
  ioPropsListEl.innerHTML = "";
  if (!Array.isArray(properties) || properties.length === 0) {
    const empty = document.createElement("div");
    empty.className = "io-empty";
    empty.textContent = "No properties detected yet. Add one below or read property.get*() in Lua.";
    ioPropsListEl.appendChild(empty);
    return;
  }

  for (const prop of properties) {
    if (!prop || typeof prop.label !== "string") continue;
    const row = document.createElement("div");
    row.className = "io-prop-row";

    const name = document.createElement("span");
    name.className = "io-prop-label";
    name.textContent = prop.label;
    name.title = `${prop.label} (${prop.kind})`;

    if (prop.kind === "bool") {
      const chk = document.createElement("input");
      chk.type = "checkbox";
      chk.checked = Boolean(prop.value);
      chk.addEventListener("change", () => {
        vscode.postMessage({ type: "propertySet", label: prop.label, value: chk.checked });
      });
      row.append(name, chk);
    } else if (prop.kind === "number") {
      const inp = document.createElement("input");
      inp.type = "number";
      inp.step = "any";
      inp.value = String(typeof prop.value === "number" ? prop.value : 0);
      inp.addEventListener("change", () => {
        const v = Number(inp.value);
        if (Number.isFinite(v)) {
          vscode.postMessage({ type: "propertySet", label: prop.label, value: v });
        }
      });
      row.append(name, inp);
    } else {
      const inp = document.createElement("input");
      inp.type = "text";
      inp.value = String(prop.value ?? "");
      inp.addEventListener("change", () => {
        vscode.postMessage({ type: "propertySet", label: prop.label, value: inp.value });
      });
      row.append(name, inp);
    }

    const del = document.createElement("button");
    del.type = "button";
    del.className = "rst";
    del.textContent = "×";
    del.title = `Remove property "${prop.label}"`;
    del.addEventListener("click", () => {
      vscode.postMessage({ type: "propertyRemove", label: prop.label });
    });

    row.appendChild(del);
    ioPropsListEl.appendChild(row);
  }
}

ioPropAddBtn.addEventListener("click", () => {
  const label = ioPropLabelEl.value.trim();
  if (!label) return;
  const kind = ioPropKindEl.value;
  const initial = kind === "bool" ? false : (kind === "text" ? "" : 0);
  vscode.postMessage({ type: "propertySet", label, value: initial });
  ioPropLabelEl.value = "";
});

ioPropLabelEl.addEventListener("keydown", e => {
  if (e.key === "Enter") ioPropAddBtn.click();
});

// --- Direct Composite Inputs -------------------------------------------------

/** @param {HeldInputs} held */
export function applyHeldInputs(held) {
  ioInListEl.innerHTML = "";
  const nums = Array.isArray(held?.numbers) ? held.numbers : [];
  const bools = Array.isArray(held?.booleans) ? held.booleans : [];
  if (nums.length === 0 && bools.length === 0) {
    const empty = document.createElement("div");
    empty.className = "io-empty";
    empty.textContent = "No direct input overrides. Script values (PhySim / simulator:setInput*) win.";
    ioInListEl.appendChild(empty);
    return;
  }

  for (const [ch, val] of nums) {
    const row = document.createElement("div");
    row.className = "io-prop-row";

    const name = document.createElement("span");
    name.className = "io-prop-label";
    name.textContent = `Num CH${ch}`;

    const inp = document.createElement("input");
    inp.type = "number";
    inp.step = "any";
    inp.value = String(val);
    inp.addEventListener("change", () => {
      const v = Number(inp.value);
      if (Number.isFinite(v)) {
        vscode.postMessage({ type: "holdInputNumber", channel: ch, value: v });
      }
    });

    const del = document.createElement("button");
    del.type = "button";
    del.className = "rst";
    del.textContent = "×";
    del.title = `Release Number CH${ch}`;
    del.addEventListener("click", () => {
      vscode.postMessage({ type: "holdInputNumber", channel: ch, value: null });
    });

    row.append(name, inp, del);
    ioInListEl.appendChild(row);
  }

  for (const [ch, val] of bools) {
    const row = document.createElement("div");
    row.className = "io-prop-row";

    const name = document.createElement("span");
    name.className = "io-prop-label";
    name.textContent = `Bool CH${ch}`;

    const chk = document.createElement("input");
    chk.type = "checkbox";
    chk.checked = Boolean(val);
    chk.addEventListener("change", () => {
      vscode.postMessage({ type: "holdInputBool", channel: ch, value: chk.checked });
    });

    const del = document.createElement("button");
    del.type = "button";
    del.className = "rst";
    del.textContent = "×";
    del.title = `Release Bool CH${ch}`;
    del.addEventListener("click", () => {
      vscode.postMessage({ type: "holdInputBool", channel: ch, value: null });
    });

    row.append(name, chk, del);
    ioInListEl.appendChild(row);
  }
}

ioInAddBtn.addEventListener("click", () => {
  const ch = Math.round(Number(ioInChannelEl.value));
  if (!Number.isInteger(ch) || ch < 1 || ch > IO_CHANNELS) return;
  if (ioInKindEl.value === "bool") {
    vscode.postMessage({ type: "holdInputBool", channel: ch, value: true });
  } else {
    vscode.postMessage({ type: "holdInputNumber", channel: ch, value: 0 });
  }
});

// Initial empty render + request current state from host.
scheduleIoPaint();
vscode.postMessage({ type: "ioPanelReady" });
