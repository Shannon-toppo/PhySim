// Messages between the extension host and the engine worker. Types only.
//
// Everything here crosses a worker boundary by structured clone, which keeps
// bigint and Uint8Array intact — the debugger's values (Lua integers, byte
// strings, table handles) rely on that and must not be passed through JSON.

import type {
  Breakpoint, StepMode, StackFrame, Variable, DebugValue, DebugHandle, TableEntry
} from "@stormcat-works/storm-lua-engine" with { "resolution-mode": "import" };
import type { PhysState } from "./physState";
import type { IoSample, LogLine, PropertyInput, PropertyRecord, ResolvedBreakpoint, ScreenFrame, StopReason } from "./runner";
import type { ScreenInfo, ScreenRequest, TouchState } from "./screens";
import type { ControlsInfo } from "./controls";
import type { ScriptError } from "./scriptError";
import type { MapStyle } from "./mapProvider";

export interface RunMetrics {
  tick: number;
  tps: number;
  tickMs: number;
  paused: boolean;
}

export interface StartOptions {
  /** Absolute path of the script to run. */
  entry: string;
  /** Directories `require` searches, in precedence order. */
  roots: string[];
  screens: ScreenRequest[];
  timeScale: number;
  phys: PhysState;
  /** Where the panel's sliders stand, as [number, value]. */
  sliders: Array<[number, number]>;
  breakpoints: Breakpoint[];
  /** Initial property values (user overrides and/or discovered defaults). */
  properties?: Record<string, PropertyInput>;
  /** Direct composite input holds set from the panel. */
  heldNumbers?: Array<[number, number]>;
  heldBools?: Array<[number, boolean]>;
  /** Map background rendering style for `screen.drawMap`. */
  mapStyle?: MapStyle;
  /** Stream per-tick composite I/O samples back to the host (panel open). */
  ioStream?: boolean;
}

/** Questions the host asks the worker; each gets exactly one reply. */
export interface Requests {
  /** One answer per point, in order: where it bound, or why it did not. */
  setBreakpoints: { args: { points: Breakpoint[] }; result: ResolvedBreakpoint[] };
  /** Stop at the start of the next tick, in the user's code. A no-op while suspended. */
  pause: { args: Record<string, never>; result: void };
  resume: { args: { mode: StepMode }; result: void };
  stack: { args: Record<string, never>; result: StackFrame[] };
  locals: { args: { level: number }; result: Variable[] };
  upvalues: { args: { level: number }; result: Variable[] };
  evaluate: { args: { expression: string; level: number }; result: DebugValue };
  expand: { args: { handle: DebugHandle; start: number; limit: number }; result: TableEntry[] };
  io: { args: Record<string, never>; result: IoSnapshot };
}

export interface IoSnapshot {
  inputNumbers: number[];
  inputBooleans: boolean[];
  outputNumbers: number[];
  outputBooleans: boolean[];
}

export type RequestName = keyof Requests;

export type ToWorker =
  | { type: "start"; options: StartOptions }
  | { type: "phys"; state: PhysState }
  | { type: "touch"; screen: number; touch: TouchState }
  | { type: "screenSet"; request: ScreenRequest }
  | { type: "screenRemove"; screen: number }
  | { type: "timeScale"; scale: number }
  /** One of the simulator's buttons went down or came up. */
  | { type: "button"; number: number; pressed: boolean }
  | { type: "slider"; number: number; value: number }
  /** Live property editor writes/removals (applied between ticks). */
  | { type: "setProperty"; label: string; value: PropertyInput }
  | { type: "removeProperty"; label: string }
  /** Direct composite input holds (channel 1..32, null releases). */
  | { type: "holdInputNumber"; channel: number; value: number | null }
  | { type: "holdInputBool"; channel: number; value: boolean | null }
  /** Change the `screen.drawMap` background provider style live. */
  | { type: "setMapStyle"; style: MapStyle }
  /** Enable or disable per-tick I/O streaming to the panel. */
  | { type: "setIoStream"; enabled: boolean }
  /** Panel-level pause / resume and manual tick stepping. */
  | { type: "setPaused"; paused: boolean }
  | { type: "stepTicks"; count: number }
  /** Send the monitor layout and every current frame again (a view opened mid-run). */
  | { type: "replay" }
  | { type: "request"; id: number; name: RequestName; args: unknown };

export type FromWorker =
  /** The script's top level ran; ticking has begun. */
  | { type: "started"; files: string[] }
  /** Where the breakpoints the run started with bound (before its top level ran). */
  | { type: "breakpoints"; resolved: ResolvedBreakpoint[] }
  | { type: "screens"; screens: ScreenInfo[] }
  | { type: "frames"; frames: ScreenFrame[] }
  /** The buttons and sliders the script reads (it read one it had not before). */
  | { type: "controls"; controls: ControlsInfo }
  /** Composite I/O samples recorded during ticks (for the outputs view & live graph). */
  | { type: "io"; samples: IoSample[] }
  /** Current property list whenever a property is added, edited or removed. */
  | { type: "properties"; properties: PropertyRecord[] }
  /** Pose pushed back by Lua via `PhySim:setPose` / `setVelocity` (closed-loop). */
  | { type: "scriptPose"; state: PhysState }
  /** Periodic runtime telemetry (tick count, measured TPS, tick duration, pause state). */
  | { type: "metrics"; metrics: RunMetrics }
  | { type: "log"; line: LogLine }
  /** Execution is suspended at a breakpoint or after a step. */
  | { type: "stopped"; reason: StopReason }
  | { type: "continued" }
  /** The run is over: a Lua error, or the script called simulator:exit(). */
  | { type: "ended"; reason: "error" | "exit"; message?: string; error?: ScriptError }
  | { type: "response"; id: number; ok: true; result: unknown }
  | { type: "response"; id: number; ok: false; error: string };
