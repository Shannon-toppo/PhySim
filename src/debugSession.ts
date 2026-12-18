// The debug adapter: VSCode's Debug Adapter Protocol on one side, the engine's
// debugger on the other. Speaks DAP as plain JSON messages and imports no
// vscode, so the tests drive it in Node; extension.ts wraps it in the few
// lines VSCode needs for an inline adapter.
//
// What the engine offers, and so what this offers: line breakpoints (moved to
// the first line that holds code), step into / over / out — carried into the
// next callback when a step runs off the end of one, the next tick's included
// — pause, the call stack, locals and upvalues, table expansion and
// expression evaluation while stopped.
//
// Pause stops at the start of the next tick. Ticks are short (the instruction
// budget ends a runaway one within milliseconds), so that is never far off.
//
// A stopped script holds the whole simulation: ticks, and with them the
// monitors, wait until it continues. The panel stays usable and its changes
// are picked up by the next tick.

import type {
  Breakpoint, DebugHandle, DebugValue, StepMode, Variable
} from "@stormcat-works/storm-lua-engine" with { "resolution-mode": "import" };
import type { RequestName, Requests } from "./engine/protocol";
import type { LogLine, ResolvedBreakpoint, StopReason } from "./engine/runner";
import { chunkFile, chunkName } from "./engine/sourceRoots";
import type { ErrorPlace } from "./engine/scriptError";
import { BUILTIN_GLOBALS, isLuaTruthy, parseHitCondition, parseLogTemplate } from "./debugConditions";

/** The one Lua thread a microcontroller has. */
const THREAD_ID = 1;
/** Table entries fetched per engine request, and the most shown for one table. */
const TABLE_PAGE = 200;
const TABLE_LIMIT = 2000;

export interface LaunchRequest {
  program: string;
  breakpoints: Breakpoint[];
}

/** What the adapter needs from the extension: a way to run, stop and question the script. */
export interface DebugHost {
  /** Start the script. Rejects if it cannot be started at all. */
  launch(request: LaunchRequest): Promise<void>;
  stop(): Promise<void>;
  /** Ask the running script's debugger. Rejects when nothing is running. */
  request<K extends RequestName>(name: K, args: Requests[K]["args"]): Promise<Requests[K]["result"]>;
}

interface DapMessage {
  seq: number;
  type: "request" | "response" | "event";
}
interface DapRequest extends DapMessage {
  type: "request";
  command: string;
  arguments?: Record<string, unknown>;
}

/** A breakpoint as the client set it; the id names it in later `breakpoint` events. */
interface ClientBreakpoint {
  id: number;
  /** The line the client asked for. */
  line: number;
  /** The line the run bound it to (the first line on or after `line` that holds code), once known. */
  bound?: number;
  condition?: string;
  hitCondition?: string;
  hitPredicate?: (hits: number) => boolean;
  logMessage?: string;
  hits: number;
}

/** A resolved breakpoint in DAP's shape. */
function dapBreakpoint(id: number, r: ResolvedBreakpoint): Record<string, unknown> {
  return { id, verified: r.verified, line: r.line, ...(r.message !== undefined ? { message: r.message } : {}) };
}

/** What a `variablesReference` stands for. Valid for one stop only. */
type VariableScope =
  | { kind: "locals"; level: number }
  | { kind: "upvalues"; level: number }
  | { kind: "globals"; level: number }
  | { kind: "table"; handle: DebugHandle };

const decoder = new TextDecoder("utf-8", { fatal: false });

function text(bytes: Uint8Array): string { return decoder.decode(bytes); }

/** A float the way Lua prints it: integral values keep their ".0". */
function formatNumber(n: number): string {
  if (Number.isNaN(n)) return n < 0 ? "-nan" : "nan";
  if (!Number.isFinite(n)) return n > 0 ? "inf" : "-inf";
  if (Number.isInteger(n) && Math.abs(n) < 1e16) return n.toFixed(1);
  // %.14g, Lua's own number format.
  return Number(n.toPrecision(14)).toString();
}

function quote(s: string): string {
  return '"' + s.replace(/[\\"\n\r\t\0]/g, c =>
    ({ "\\": "\\\\", '"': '\\"', "\n": "\\n", "\r": "\\r", "\t": "\\t", "\0": "\\0" } as Record<string, string>)[c]) + '"';
}

/** How a value reads in the Variables view. */
export function formatValue(v: DebugValue): { value: string; type: string } {
  switch (v.kind) {
    case "nil": return { value: "nil", type: "nil" };
    case "bool": return { value: String(v.value), type: "boolean" };
    case "integer": return { value: v.value.toString(), type: "integer" };
    case "number": return { value: formatNumber(v.value), type: "number" };
    case "bytes": return { value: quote(text(v.value)), type: "string" };
    case "table": return { value: "table", type: "table" };
    case "opaque": return { value: v.typeName, type: v.typeName };
  }
}

/** A table key as it would be written in an index expression: `name` or `[1]`. */
function formatKey(key: DebugValue): string {
  if (key.kind === "bytes") {
    const s = text(key.value);
    return /^[A-Za-z_][A-Za-z0-9_]*$/.test(s) ? s : `[${quote(s)}]`;
  }
  return `[${formatValue(key).value}]`;
}

export class PhysimDebugSession {
  private seq = 1;
  private program: string | undefined;
  private noDebug = false;
  private launched = false;
  private ended = false;
  /** Breakpoints as last set by the client, per source file. */
  private breakpoints = new Map<string, ClientBreakpoint[]>();
  private nextBreakpointId = 1;
  /** The ids of the breakpoints sent with the launch, in order, until the run says where they bound. */
  private launchIds: number[] | null = null;
  private scopes = new Map<number, VariableScope>();
  private nextScope = 1;
  /** Suppresses the next `continued` event emitted by an internal conditional/logpoint auto-continue. */
  private silentContinue = false;

  constructor(private readonly host: DebugHost, private readonly emit: (message: unknown) => void) {}

  // --- Events from the running script ----------------------------------------

  scriptStopped(reason: StopReason): void {
    this.scopes.clear();
    if (reason === "breakpoint" && this.hasFilteredBreakpoints()) {
      void this.handleConditionalStop();
      return;
    }
    this.event("stopped", { reason, threadId: THREAD_ID, allThreadsStopped: true });
  }

  /** Where the breakpoints sent with the launch bound. */
  breakpointsResolved(resolved: ResolvedBreakpoint[]): void {
    const ids = this.launchIds;
    this.launchIds = null;
    if (!ids) return;
    this.noteBound(ids, resolved);
    resolved.forEach((r, i) => {
      if (ids[i] !== undefined) this.event("breakpoint", { reason: "changed", breakpoint: dapBreakpoint(ids[i], r) });
    });
  }

  scriptContinued(): void {
    this.scopes.clear();
    if (this.silentContinue) {
      this.silentContinue = false;
      return;
    }
    this.event("continued", { threadId: THREAD_ID, allThreadsContinued: true });
  }

  scriptLog(line: LogLine): void {
    const file = line.chunk ? chunkFile(line.chunk) : null;
    this.event("output", {
      category: "stdout",
      output: line.text + "\n",
      ...(file ? { source: { path: file }, line: line.line } : {})
    });
  }

  /** The run is over, by an error or by the script's own choice. */
  scriptEnded(reason: "error" | "exit" | "crash", message?: string, where?: ErrorPlace): void {
    if (this.ended) return;
    this.ended = true;
    if (reason !== "exit") {
      const what = reason === "crash" ? "The engine stopped unexpectedly" : "Lua error";
      this.event("output", {
        category: "stderr",
        output: `${what}: ${message ?? "(no message)"}\n`,
        // The Debug Console shows the place as a link to the line.
        ...(where ? { source: { path: where.file }, line: where.line } : {})
      });
    }
    this.event("terminated", {});
  }

  // --- Requests from VSCode ----------------------------------------------------

  handleMessage(message: unknown): void {
    const m = message as DapRequest;
    if (!m || m.type !== "request" || typeof m.command !== "string") return;
    this.dispatch(m).then(
      body => {
        this.respond(m, true, body);
        // Sent strictly after the response: a queueMicrotask inside async dispatch()
        // runs BEFORE the .then() response callback, which emitted `initialized`
        // ahead of the `initialize` response.
        if (m.command === "initialize") this.event("initialized", {});
        else if (m.command === "terminate") this.event("terminated", {});
      },
      err => this.respond(m, false, undefined, err instanceof Error ? err.message : String(err))
    );
  }

  private async dispatch(request: DapRequest): Promise<unknown> {
    const args = request.arguments ?? {};
    switch (request.command) {
      case "initialize":
        return {
          supportsConfigurationDoneRequest: true,
          supportsEvaluateForHovers: true,
          supportsConditionalBreakpoints: true,
          supportsHitConditionalBreakpoints: true,
          supportsLogPoints: true,
          supportTerminateDebuggee: true
        };

      case "launch":
        if (typeof args.program !== "string" || args.program === "") {
          throw new Error("the launch configuration has no \"program\" (the Lua file to run)");
        }
        this.program = args.program;
        this.noDebug = args.noDebug === true;
        return undefined;

      case "setBreakpoints":
        return this.setBreakpoints(args);

      case "setExceptionBreakpoints":
        return undefined;

      case "configurationDone":
        if (!this.program) throw new Error("launch must come before configurationDone");
        this.launched = true;
        {
          const { ids, points } = this.allBreakpoints();
          this.launchIds = ids;
          await this.host.launch({ program: this.program, breakpoints: points });
        }
        return undefined;

      case "threads":
        return { threads: [{ id: THREAD_ID, name: "Microcontroller" }] };

      case "stackTrace":
        return this.stackTrace();

      case "scopes": {
        const level = Number(args.frameId);
        return {
          scopes: [
            { name: "Locals", presentationHint: "locals", variablesReference: this.scope({ kind: "locals", level }), expensive: false },
            { name: "Upvalues", variablesReference: this.scope({ kind: "upvalues", level }), expensive: false },
            { name: "Globals", variablesReference: this.scope({ kind: "globals", level }), expensive: true }
          ]
        };
      }

      case "variables":
        return { variables: await this.variables(Number(args.variablesReference)) };

      case "evaluate": {
        const value = await this.host.request("evaluate", {
          expression: String(args.expression ?? ""),
          level: typeof args.frameId === "number" ? args.frameId : 0
        });
        const shown = formatValue(value);
        return { result: shown.value, type: shown.type, variablesReference: this.reference(value) };
      }

      case "continue":
        await this.resume("continue");
        return { allThreadsContinued: true };
      case "next":
        await this.resume("over");
        return undefined;
      case "stepIn":
        await this.resume("into");
        return undefined;
      case "stepOut":
        await this.resume("out");
        return undefined;

      case "pause":
        // Answered at once; the stop arrives as a `stopped` event. Already
        // suspended, it does nothing.
        await this.host.request("pause", {});
        return undefined;

      case "terminate":
      case "disconnect":
        this.ended = true;
        if (this.launched) await this.host.stop();
        return undefined;

      default:
        throw new Error(`unsupported request: ${request.command}`);
    }
  }

  private async setBreakpoints(args: Record<string, unknown>): Promise<unknown> {
    const source = args.source as { path?: unknown } | undefined;
    const file = typeof source?.path === "string" ? source.path : undefined;
    const wanted = Array.isArray(args.breakpoints)
      ? args.breakpoints as Array<{ line?: unknown; condition?: unknown; hitCondition?: unknown; logMessage?: unknown }>
      : [];
    const trimmed = (v: unknown): string | undefined =>
      typeof v === "string" && v.trim() !== "" ? v.trim() : undefined;
    // One entry per requested breakpoint, in order; a line that is no line is never sent.
    const asked = wanted.map(b => {
      const line = Math.round(Number(b.line));
      const hitCondition = trimmed(b.hitCondition);
      const hitPredicate = hitCondition !== undefined ? parseHitCondition(hitCondition) : undefined;
      return {
        id: this.nextBreakpointId++,
        line: Number.isFinite(line) && line > 0 ? line : null,
        condition: trimmed(b.condition),
        hitCondition,
        hitPredicate,
        // A hit condition that does not parse keeps the breakpoint out of the run.
        invalid: hitCondition !== undefined && !hitPredicate
          ? `Invalid hit condition: "${hitCondition}"`
          : undefined,
        logMessage: typeof b.logMessage === "string" && b.logMessage !== "" ? b.logMessage : undefined,
        hits: 0
      };
    });
    const unbound = (b: { id: number; line: number | null }, message: string) =>
      ({ id: b.id, verified: false, ...(b.line !== null ? { line: b.line } : {}), message });
    if (!file) return { breakpoints: asked.map(b => unbound(b, "The source has no file path.")) };
    const kept: ClientBreakpoint[] = [];
    for (const b of asked) {
      if (b.line === null || b.invalid !== undefined) continue;
      kept.push({
        id: b.id,
        line: b.line,
        condition: b.condition,
        hitCondition: b.hitCondition,
        hitPredicate: b.hitPredicate ?? undefined,
        logMessage: b.logMessage,
        hits: 0
      });
    }
    this.breakpoints.set(file, kept);
    // Before launch they travel with the launch and are confirmed by `breakpoint`
    // events once the run has looked at the file; after it, the run answers now.
    const where = new Map<number, ResolvedBreakpoint>();
    if (this.launched && !this.ended && !this.noDebug) {
      this.launchIds = null;
      const { ids, points } = this.allBreakpoints();
      const resolved = await this.host.request("setBreakpoints", { points });
      this.noteBound(ids, resolved);
      ids.forEach((id, i) => { if (resolved[i]) where.set(id, resolved[i]); });
      // Other files' breakpoints were answered too; those still waiting for
      // the launch's answer (which this one replaces) hear it as events.
      const here = new Set(asked.map(b => b.id));
      for (const [id, r] of where) if (!here.has(id)) this.event("breakpoint", { reason: "changed", breakpoint: dapBreakpoint(id, r) });
    }
    return {
      breakpoints: asked.map(b => {
        const r = where.get(b.id);
        if (r) return dapBreakpoint(b.id, r);
        if (b.line === null) return unbound(b, "Not a line number.");
        if (b.invalid !== undefined) return unbound(b, b.invalid);
        return unbound(b, this.noDebug ? "Breakpoints are ignored when running without debugging." : "Bound when the script runs.");
      })
    };
  }

  /** Every breakpoint, in a fixed order, with the ids that name them to the client. */
  private allBreakpoints(): { ids: number[]; points: Breakpoint[] } {
    const ids: number[] = [];
    const points: Breakpoint[] = [];
    if (this.noDebug) return { ids, points };
    for (const [file, list] of this.breakpoints) {
      for (const b of list) { ids.push(b.id); points.push({ source: chunkName(file), line: b.line }); }
    }
    return { ids, points };
  }

  private hasFilteredBreakpoints(): boolean {
    for (const list of this.breakpoints.values()) {
      for (const m of list) {
        if (m.condition !== undefined || m.hitPredicate !== undefined || m.logMessage !== undefined) return true;
      }
    }
    return false;
  }

  /** The breakpoint a stop at `line` of chunk `source` came from: where it bound, or (not yet told) where it was asked for. */
  private findBreakpoint(source: string, line: number): ClientBreakpoint | undefined {
    for (const [file, list] of this.breakpoints) {
      if (chunkName(file) !== source) continue;
      for (const b of list) {
        if ((b.bound ?? b.line) === line) return b;
      }
    }
    return undefined;
  }

  /** Remember where the run bound the breakpoints named by `ids`. */
  private noteBound(ids: readonly number[], resolved: readonly ResolvedBreakpoint[]): void {
    const byId = new Map<number, ClientBreakpoint>();
    for (const list of this.breakpoints.values()) for (const b of list) byId.set(b.id, b);
    ids.forEach((id, i) => {
      const b = byId.get(id);
      const r = resolved[i];
      if (b && r) b.bound = r.verified ? r.line : undefined;
    });
  }

  private async handleConditionalStop(): Promise<void> {
    if (this.ended) return;
    let frames;
    try {
      frames = await this.host.request("stack", {});
    } catch {
      if (!this.ended) {
        this.event("stopped", { reason: "breakpoint", threadId: THREAD_ID, allThreadsStopped: true });
      }
      return;
    }
    const top = frames[0];
    const meta = top ? this.findBreakpoint(top.source, top.line) : undefined;
    if (!meta || (meta.condition === undefined && meta.hitPredicate === undefined && meta.logMessage === undefined)) {
      this.event("stopped", { reason: "breakpoint", threadId: THREAD_ID, allThreadsStopped: true });
      return;
    }

    meta.hits++;
    if (meta.hitPredicate && !meta.hitPredicate(meta.hits)) {
      await this.continueSilently();
      return;
    }

    if (meta.condition !== undefined) {
      try {
        const value = await this.host.request("evaluate", { expression: meta.condition, level: 0 });
        if (!isLuaTruthy(value)) {
          await this.continueSilently();
          return;
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const file = chunkFile(top.source);
        this.event("output", {
          category: "stderr",
          output: `Breakpoint condition error (${meta.condition}): ${msg}\n`,
          ...(file ? { source: { path: file }, line: top.line } : {})
        });
        this.event("stopped", { reason: "breakpoint", threadId: THREAD_ID, allThreadsStopped: true });
        return;
      }
    }

    if (meta.logMessage !== undefined) {
      const segments = parseLogTemplate(meta.logMessage);
      const parts: string[] = [];
      for (const seg of segments) {
        if (seg.kind === "text") {
          parts.push(seg.value);
        } else {
          try {
            const val = await this.host.request("evaluate", { expression: seg.expression, level: 0 });
            parts.push(val.kind === "bytes" ? text(val.value) : formatValue(val).value);
          } catch (err) {
            parts.push(`<error: ${err instanceof Error ? err.message : String(err)}>`);
          }
        }
      }
      const file = chunkFile(top.source);
      this.event("output", {
        category: "stdout",
        output: parts.join("") + "\n",
        ...(file ? { source: { path: file }, line: top.line } : {})
      });
      await this.continueSilently();
      return;
    }

    this.event("stopped", { reason: "breakpoint", threadId: THREAD_ID, allThreadsStopped: true });
  }

  private async continueSilently(): Promise<void> {
    if (this.ended) return;
    this.silentContinue = true;
    try {
      await this.host.request("resume", { mode: "continue" });
    } catch {
      this.silentContinue = false;
    }
  }

  private async resume(mode: StepMode): Promise<void> {
    this.scopes.clear();
    await this.host.request("resume", { mode });
  }

  private async stackTrace(): Promise<unknown> {
    const frames = await this.host.request("stack", {});
    return {
      totalFrames: frames.length,
      stackFrames: frames.map(f => {
        const file = chunkFile(f.source);
        return {
          // The engine addresses a frame by its level; that is the id scopes() gets back.
          id: f.level,
          name: f.functionName ?? "(unnamed)",
          line: f.line,
          column: 1,
          ...(file
            ? { source: { name: file.replace(/^.*[\\/]/, ""), path: file } }
            // PhySim's own prelude: shown, but not something to step through.
            : { source: { name: f.source.replace(/^@/, ""), presentationHint: "deemphasize" }, presentationHint: "subtle" })
        };
      })
    };
  }

  private scope(scope: VariableScope): number {
    const id = this.nextScope++;
    this.scopes.set(id, scope);
    return id;
  }

  /** 0 for a value with nothing inside it; otherwise a reference that expands it. */
  private reference(value: DebugValue): number {
    return value.kind === "table" ? this.scope({ kind: "table", handle: value.handle }) : 0;
  }

  private async variables(reference: number): Promise<unknown[]> {
    const scope = this.scopes.get(reference);
    // A reference from before the last continue: the values it named are gone.
    if (!scope) return [];
    if (scope.kind === "table") return this.tableEntries(scope.handle);
    if (scope.kind === "globals") return this.globalVariables(scope.level);
    const list: Variable[] = await this.host.request(scope.kind, { level: scope.level });
    return list
      // The engine reports compiler temporaries as "(temporary)" and the like.
      .filter(v => !text(v.name).startsWith("("))
      .map(v => this.variable(text(v.name), v.value));
  }

  private async globalVariables(level: number): Promise<unknown[]> {
    const findEnv = async (frameLevel: number): Promise<DebugHandle | null> => {
      const ups = await this.host.request("upvalues", { level: frameLevel });
      const env = ups.find(u => text(u.name) === "_ENV");
      return env && env.value.kind === "table" ? env.value.handle : null;
    };

    let handle = await findEnv(level);
    if (!handle) {
      const frames = await this.host.request("stack", {});
      for (const f of frames) {
        if (f.level === level) continue;
        handle = await findEnv(f.level);
        if (handle) break;
      }
    }
    if (!handle) return [];

    const out: Array<{ name: string; value: string; type: string; variablesReference: number }> = [];
    for (let start = 0; start < TABLE_LIMIT; start += TABLE_PAGE) {
      const page = await this.host.request("expand", { handle, start, limit: TABLE_PAGE });
      for (const e of page) {
        if (e.key.kind !== "bytes") continue;
        const name = text(e.key.value);
        if (BUILTIN_GLOBALS.has(name) || name.startsWith("__physim")) continue;
        out.push(this.variable(name, e.value) as { name: string; value: string; type: string; variablesReference: number });
      }
      if (page.length < TABLE_PAGE) break;
    }
    out.sort((a, b) => a.name.localeCompare(b.name));
    return out;
  }

  private async tableEntries(handle: DebugHandle): Promise<unknown[]> {
    const out: unknown[] = [];
    for (let start = 0; start < TABLE_LIMIT; start += TABLE_PAGE) {
      const page = await this.host.request("expand", { handle, start, limit: TABLE_PAGE });
      for (const e of page) out.push(this.variable(formatKey(e.key), e.value));
      if (page.length < TABLE_PAGE) return out;
    }
    out.push({ name: "…", value: `only the first ${TABLE_LIMIT} entries are shown`, variablesReference: 0 });
    return out;
  }

  private variable(name: string, value: DebugValue): unknown {
    const shown = formatValue(value);
    return { name, value: shown.value, type: shown.type, variablesReference: this.reference(value) };
  }

  // --- Wire ----------------------------------------------------------------------

  private event(event: string, body: unknown): void {
    this.emit({ seq: this.seq++, type: "event", event, body });
  }

  private respond(request: DapRequest, success: boolean, body?: unknown, message?: string): void {
    this.emit({
      seq: this.seq++, type: "response", request_seq: request.seq, command: request.command, success,
      ...(body !== undefined ? { body } : {}),
      ...(message !== undefined ? { message, body: { error: { id: 1, format: message, showUser: true } } } : {})
    });
  }
}
