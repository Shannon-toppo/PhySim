// What a run's error was and where in the user's files it happened, read from
// the engine's EngineError (its `code` and `detail`) rather than from the text
// of the message.

import { chunkFile } from "./sourceRoots";

/**
 * syntax   the script (or a module it requires) does not compile
 * runtime  a Lua error while running
 * timeout  one entry point ran past the engine's wall-clock limit
 * limit    the instruction budget or the memory limit
 * host     PhySim itself refused (a module `require` could not find, …)
 * other    anything else: not an error from running the script
 */
export type ScriptErrorKind = "syntax" | "runtime" | "timeout" | "limit" | "host" | "other";

export interface ScriptError {
  message: string;
  kind: ScriptErrorKind;
  /** The user's file and line the error points at, when it points at one. */
  file?: string;
  line?: number;
}

/** A line in one of the user's files. */
export interface ErrorPlace { file: string; line: number }

/** Where the error points, if at a user's file. */
export function placeOf(error: ScriptError | undefined): ErrorPlace | undefined {
  return error?.file !== undefined && error.line !== undefined ? { file: error.file, line: error.line } : undefined;
}

// The engine's STATUS codes. The package is ESM-only and this module is
// loaded with require(), so the values are spelled out here.
const STATUS_LUA = 1;
const STATUS_LIMIT = 2;
const STATUS_HOST = 10;

interface Frame { source?: unknown; chunk?: unknown; line?: unknown }

export function describeError(err: unknown): ScriptError {
  const message = err instanceof Error ? err.message : String(err);
  if (!(err instanceof Error)) return { message, kind: "other" };
  const { code, detail } = err as Error & { code?: unknown; detail?: unknown };
  if (typeof code !== "number" || typeof detail !== "object" || detail === null) return { message, kind: "other" };
  const d = detail as { stage?: unknown; location?: Frame | null; stack?: unknown };
  let kind: ScriptErrorKind = "other";
  if (code === STATUS_LUA) kind = d.stage === "syntax" ? "syntax" : d.stage === "timeout" ? "timeout" : "runtime";
  else if (code === STATUS_LIMIT) kind = "limit";
  else if (code === STATUS_HOST) kind = "host";
  return { message, kind, ...userFrame(d.location, d.stack) };
}

/**
 * The nearest frame in one of the user's files. The engine's `location` is the
 * nearest Lua frame, which for an error raised in the prelude (a bad
 * `simulator:setInputNumber`) or by `require` is PhySim's own code; the call
 * stack then leads to the user's line that called it.
 */
function userFrame(location: Frame | null | undefined, stack: unknown): { file?: string; line?: number } {
  const frames: Frame[] = [];
  if (location) frames.push({ source: location.chunk, line: location.line });
  if (Array.isArray(stack)) frames.push(...(stack as Frame[]));
  for (const f of frames) {
    if (typeof f.source !== "string" || typeof f.line !== "number" || f.line < 1) continue;
    const file = chunkFile(f.source);
    if (file) return { file, line: f.line };
  }
  return {};
}
