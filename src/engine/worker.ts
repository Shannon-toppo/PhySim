// The engine worker: one script run, ticked at 60 Hz times the panel's speed.
//
// Lua runs here rather than in the extension host so a heavy script cannot
// stall the host, which every other extension shares. This file is transport
// and timing only — what a tick is lives in runner.ts.

import { parentPort } from "worker_threads";
import { readFileSync, statSync } from "fs";
import { loadEngine } from "./loadEngine";
import { VehicleRunner } from "./runner";
import type { IoSample } from "./runner";
import { sanitizeTimeScale, TICKS_PER_SEC } from "./physState";
import type { PhysState } from "./physState";
import { describeError } from "./scriptError";
import type { FromWorker, ToWorker, Requests, RequestName } from "./protocol";

if (!parentPort) throw new Error("engine/worker must be started as a worker thread");
const port = parentPort;

const TICK_MS = 1000 / TICKS_PER_SEC;
/**
 * Ticks run back to back to catch up after the thread was busy. Beyond this
 * the backlog is dropped: a script too slow for real time should run slow,
 * not fall ever further behind and freeze the monitors.
 */
const MAX_CATCH_UP = 4;

let runner: VehicleRunner | null = null;
/**
 * Messages that arrived while the engine was still loading. The panel does
 * not wait for a run to be ready — the gizmo moves, the speed changes — and
 * dropping those would start the script on stale state. Null once the runner
 * exists (or the start failed) and messages are handled as they come.
 */
let early: ToWorker[] | null = [];
let timeScale = 1;
let timer: NodeJS.Timeout | null = null;
/** Simulated milliseconds owed, and when it was last topped up. */
let owed = 0;
let lastTime = 0;
/** Panel-level pause (distinct from a DAP breakpoint suspend). */
let paused = false;
/** When true, record and post per-tick composite I/O samples to the host. */
let ioStream = false;
/** Latest pose written by Lua during a tick burst (coalesced once per burst). */
let pendingScriptPose: PhysState | null = null;
/** Rolling TPS & tick duration metrics, emitted at ~4 Hz. */
const METRICS_INTERVAL_MS = 250;
let metricsLastTime = 0;
let metricsTicks = 0;
let lastTickMs = 0;
let lastTps = 0;
/** Maximum manual ticks allowed in one stepTicks command. */
const MAX_STEP_TICKS = 600;

function post(msg: FromWorker): void { port.postMessage(msg); }

function fail(err: unknown): void {
  const error = describeError(err);
  stopTimer();
  postFrames();
  post({ type: "ended", reason: "error", message: error.message, error });
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function stopTimer(): void {
  if (timer) clearTimeout(timer);
  timer = null;
}

function schedule(delayMs: number): void {
  stopTimer();
  timer = setTimeout(loop, Math.max(0, delayMs));
}

function resumeTicking(): void {
  if (paused) return;
  owed = 0;
  lastTime = performance.now();
  metricsLastTime = lastTime;
  metricsTicks = 0;
  schedule(TICK_MS / timeScale);
}

function postMetrics(force = false): void {
  if (!runner) return;
  const now = performance.now();
  const elapsed = now - metricsLastTime;
  if (!force && elapsed < METRICS_INTERVAL_MS) return;
  if (elapsed >= 50) {
    lastTps = (metricsTicks * 1000) / elapsed;
    metricsTicks = 0;
    metricsLastTime = now;
  } else if (paused) {
    lastTps = 0;
  }
  post({
    type: "metrics",
    metrics: {
      tick: runner.tickCount,
      tps: paused ? 0 : Math.round(lastTps * 10) / 10,
      tickMs: Math.round(lastTickMs * 100) / 100,
      paused
    }
  });
}

function flushScriptPose(): void {
  if (!pendingScriptPose) return;
  post({ type: "scriptPose", state: pendingScriptPose });
  pendingScriptPose = null;
}

function exited(): void {
  stopTimer();
  postFrames();
  post({ type: "ended", reason: "exit" });
}

function postFrames(): void {
  const frames = runner?.takeFrames() ?? [];
  if (frames.length > 0) post({ type: "frames", frames });
}

/**
 * What to do after start/tick/resume returned. True when ticking may go on.
 * When `flushFrames` is false (inside a catch-up burst), the caller posts the
 * latest changed frames once after the burst instead of shipping intermediate
 * ones that would be overwritten immediately.
 */
function settle(outcome: "completed" | "suspended", reason: "breakpoint" | "step", flushFrames = true): boolean {
  if (!runner) return false;
  if (outcome === "suspended") {
    postFrames();
    stopTimer();
    post({ type: "stopped", reason });
    return false;
  }
  if (runner.state === "exited") {
    exited();
    return false;
  }
  if (flushFrames) postFrames();
  return true;
}

function runTickBurst(count: number): boolean {
  if (!runner || runner.state !== "ready") return false;
  const ioBatch: IoSample[] = [];
  let ran = false;
  try {
    for (let i = 0; i < count; i++) {
      const t0 = performance.now();
      const outcome = runner.tick();
      lastTickMs = performance.now() - t0;
      metricsTicks++;
      ran = true;
      if (ioStream) ioBatch.push(runner.readIoSample());
      if (!settle(outcome, "breakpoint", false)) {
        if (ioBatch.length > 0) post({ type: "io", samples: ioBatch });
        flushScriptPose();
        postMetrics(true);
        return false;
      }
    }
  } catch (err) {
    if (ioBatch.length > 0) post({ type: "io", samples: ioBatch });
    flushScriptPose();
    fail(err);
    return false;
  }
  if (ran) {
    postFrames();
    if (ioBatch.length > 0) post({ type: "io", samples: ioBatch });
    flushScriptPose();
    postMetrics(false);
  }
  return true;
}

function loop(): void {
  timer = null;
  if (paused || !runner || runner.state !== "ready") return;
  const now = performance.now();
  owed += (now - lastTime) * timeScale;
  lastTime = now;
  let steps = 0;
  while (owed >= TICK_MS && steps < MAX_CATCH_UP) {
    owed -= TICK_MS;
    steps++;
  }
  if (steps > 0 && !runTickBurst(steps)) return;
  if (owed >= TICK_MS) owed = 0;
  schedule((TICK_MS - owed) / timeScale);
}

async function start(msg: Extract<ToWorker, { type: "start" }>): Promise<void> {
  const { options } = msg;
  try {
    const engine = await loadEngine();
    timeScale = sanitizeTimeScale(options.timeScale);
    ioStream = options.ioStream === true;
    paused = false;
    pendingScriptPose = null;
    runner = new VehicleRunner(engine, {
      entry: options.entry,
      roots: options.roots,
      screens: options.screens,
      properties: options.properties,
      mapStyle: options.mapStyle,
      files: {
        isFile: f => { try { return statSync(f).isFile(); } catch { return false; } },
        read: f => readFileSync(f)
      },
      onLog: line => post({ type: "log", line }),
      onScreens: screens => post({ type: "screens", screens }),
      sliders: options.sliders,
      onControls: controls => post({ type: "controls", controls }),
      onProperties: properties => post({ type: "properties", properties }),
      onScriptPose: state => { pendingScriptPose = state; }
    });
    for (const [ch, val] of options.heldNumbers ?? []) runner.holdInputNumber(ch, val);
    for (const [ch, val] of options.heldBools ?? []) runner.holdInputBool(ch, val);
    runner.setPhysState(options.phys);
    runner.setTickRate(TICKS_PER_SEC * timeScale);
    runner.setBreakpoints(options.breakpoints);
    // Before the script's top level runs, so its first tick sees them.
    const queued = early ?? [];
    early = null;
    for (const m of queued) handle(m);
    post({ type: "screens", screens: runner.screenList() });
    const outcome = runner.start();
    post({ type: "started", files: runner.loadedFiles() });
    if (runner.state === "ready" || runner.state === "exited") {
      post({ type: "properties", properties: runner.propertyRecords() });
    }
    flushScriptPose();
    postMetrics(true);
    if (settle(outcome, "breakpoint")) resumeTicking();
  } catch (err) {
    early = null;
    fail(err);
  }
}

const handlers: { [K in RequestName]: (r: VehicleRunner, args: Requests[K]["args"]) => Requests[K]["result"] } = {
  setBreakpoints: (r, a) => r.setBreakpoints(a.points),
  resume: (r, a) => {
    post({ type: "continued" });
    // Reply first: the stop this resume may run into is an event, not this
    // request's answer. A Lua error raised while resuming ends the run instead.
    queueMicrotask(() => {
      try {
        const reason = a.mode === "continue" ? "breakpoint" : "step";
        if (settle(r.resume(a.mode), reason)) resumeTicking();
      } catch (err) {
        fail(err);
      }
    });
  },
  stack: r => r.stack(),
  locals: (r, a) => r.locals(a.level),
  upvalues: (r, a) => r.upvalues(a.level),
  evaluate: (r, a) => r.evaluateWatch(a.expression, a.level),
  expand: (r, a) => r.expandTable(a.handle, a.start, a.limit),
  io: r => r.readIo()
};

port.on("message", (msg: ToWorker) => {
  if (msg.type === "start") {
    void start(msg);
    return;
  }
  if (early) early.push(msg); else handle(msg);
});

function handle(msg: ToWorker): void {
  switch (msg.type) {
    case "start":
      return;
    case "phys":
      runner?.setPhysState(msg.state);
      return;
    case "touch":
      runner?.setTouch(msg.screen, msg.touch);
      return;
    case "screenSet":
      runner?.configureScreen(msg.request);
      return;
    case "screenRemove":
      runner?.removeScreen(msg.screen);
      return;
    case "timeScale": {
      const next = sanitizeTimeScale(msg.scale);
      if (next === timeScale) return;
      if (timer !== null && runner?.state === "ready") {
        const now = performance.now();
        owed += (now - lastTime) * timeScale;
        lastTime = now;
        timeScale = next;
        runner.setTickRate(TICKS_PER_SEC * timeScale);
        schedule((TICK_MS - owed) / timeScale);
      } else {
        timeScale = next;
        runner?.setTickRate(TICKS_PER_SEC * timeScale);
      }
      return;
    }
    case "button":
      runner?.pressButton(msg.number, msg.pressed);
      return;
    case "slider":
      runner?.setSlider(msg.number, msg.value);
      return;
    case "setProperty":
      if (runner && runner.state === "ready") {
        try { runner.setProperty(msg.label, msg.value); } catch { /* ignore invalid or busy */ }
      }
      return;
    case "removeProperty":
      if (runner && runner.state === "ready") {
        try { runner.removeProperty(msg.label); } catch { /* ignore */ }
      }
      return;
    case "holdInputNumber":
      try { runner?.holdInputNumber(msg.channel, msg.value); } catch { /* ignore invalid channel */ }
      return;
    case "holdInputBool":
      try { runner?.holdInputBool(msg.channel, msg.value); } catch { /* ignore invalid channel */ }
      return;
    case "setMapStyle":
      runner?.setMapStyle(msg.style);
      return;
    case "setIoStream":
      ioStream = msg.enabled;
      if (ioStream && runner && (runner.state === "ready" || runner.state === "exited")) {
        post({ type: "io", samples: [runner.readIoSample()] });
      }
      return;
    case "setPaused":
      if (paused === msg.paused) return;
      paused = msg.paused;
      if (paused) {
        stopTimer();
        postMetrics(true);
      } else if (runner && runner.state === "ready") {
        resumeTicking();
        postMetrics(true);
      }
      return;
    case "stepTicks": {
      if (!runner || runner.state !== "ready") return;
      const count = Math.max(1, Math.min(MAX_STEP_TICKS, Math.round(Number(msg.count) || 1)));
      if (!paused) {
        paused = true;
        stopTimer();
      }
      runTickBurst(count);
      postMetrics(true);
      return;
    }
    case "replay":
      if (!runner) return;
      post({ type: "screens", screens: runner.screenList() });
      post({ type: "controls", controls: runner.controlsInfo() });
      post({ type: "frames", frames: runner.currentFrames() });
      if (runner.state === "ready" || runner.state === "exited") {
        post({ type: "properties", properties: runner.propertyRecords() });
        post({ type: "io", samples: [runner.readIoSample()] });
      }
      postMetrics(true);
      return;
    case "request": {
      if (!runner) {
        post({ type: "response", id: msg.id, ok: false, error: "no script is running" });
        return;
      }
      try {
        const handler = handlers[msg.name] as (r: VehicleRunner, args: unknown) => unknown;
        post({ type: "response", id: msg.id, ok: true, result: handler(runner, msg.args) });
      } catch (err) {
        post({ type: "response", id: msg.id, ok: false, error: errorText(err) });
      }
      return;
    }
  }
}
