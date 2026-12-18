// Static analysis, property discovery and fast minified-size estimation for a
// Stormworks microcontroller script. Pure module (no vscode, no worker) so
// tests run it in plain Node.

import type {
  Compiler, Diagnostic
} from "@stormcat-works/storm-lua-engine/compiler" with { "resolution-mode": "import" };
import {
  BuildFiles, BuildProblem, CollectedProject, GAME_SCRIPT_LIMIT, collectProject, isLoaderNoise
} from "./build";

export type ScannedPropertyKind = "number" | "bool" | "text";

export interface ScannedProperty {
  label: string;
  kind: ScannedPropertyKind;
}

export interface AnalyzeRequest {
  /** Absolute path of the entry Lua file. */
  entry: string;
  /** Directories `require` searches, in precedence order. */
  roots: readonly string[];
  /** Optional unsaved editor contents for `entry`; falls back to disk when omitted. */
  entrySource?: string;
  /** When true, also run a fast minified build to estimate game character count. */
  includeSize?: boolean;
  /** When true, only scan static `property.get*` calls without invoking `buildLifeboat`. */
  scanOnly?: boolean;
}

export interface AnalyzeOutcome {
  ok: boolean;
  problems: BuildProblem[];
  properties: ScannedProperty[];
  minifiedSize?: number;
  originalSize?: number;
  usedFiles: string[];
}

function toProblem(d: Diagnostic, project: CollectedProject): BuildProblem {
  return {
    severity: d.severity,
    message: d.message,
    file: d.module !== undefined ? project.files[d.module] : undefined,
    line: d.range?.line,
    column: d.range?.col,
    endLine: d.range?.endLine,
    endColumn: d.range?.endCol
  };
}

function problemKey(p: BuildProblem): string {
  return `${p.severity}|${p.file ?? ""}|${p.line ?? ""}|${p.column ?? ""}|${p.message}`;
}

/**
 * Scan every module in a collected project for statically-named `property.get*`
 * calls, preserving discovery order and deduplicating by `(label, kind)`.
 */
export function scanProjectProperties(compiler: Compiler, project: CollectedProject): ScannedProperty[] {
  const seen = new Set<string>();
  const out: ScannedProperty[] = [];
  const add = (label: string, kind: ScannedPropertyKind): void => {
    if (!label) return;
    const key = `${kind}\0${label}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ label, kind });
  };

  for (const source of Object.values(project.modules)) {
    let scan;
    try {
      scan = compiler.scanProperties(source);
    } catch {
      continue;
    }
    if (!scan.ok) continue;
    for (const label of scan.numbers) add(label, "number");
    for (const label of scan.bools) add(label, "bool");
    for (const label of scan.texts) add(label, "text");
  }
  return out;
}

/**
 * Run static analysis, property discovery, and (optionally) a fast minified
 * character-count build against the game environment.
 */
export function analyzeProject(compiler: Compiler, request: AnalyzeRequest, files: BuildFiles): AnalyzeOutcome {
  let project: CollectedProject;
  try {
    project = collectProject(request.entry, request.roots, files, request.entrySource);
  } catch (err) {
    return {
      ok: false,
      problems: [{ severity: "error", message: err instanceof Error ? err.message : String(err), file: request.entry }],
      properties: [],
      usedFiles: []
    };
  }

  const properties = scanProjectProperties(compiler, project);
  if (request.scanOnly) {
    return {
      ok: true,
      problems: [],
      properties,
      usedFiles: Object.values(project.files)
    };
  }
  // buildLifeboat strips `---@section __LB_SIMULATOR_ONLY__` before analyzing
  // against the `game` environment, avoiding false positives on `PhySim` /
  // `print` inside simulator-only blocks while returning exact line/column
  // diagnostics and (when minify is enabled) a fast character-count estimate.
  let built;
  try {
    built = compiler.buildLifeboat(
      { entry: project.entryKey, modules: project.modules },
      { environment: "game", minify: request.includeSize === true, searchMode: "fast" }
    );
  } catch (err) {
    return {
      ok: false,
      problems: [{ severity: "error", file: request.entry, message: err instanceof Error ? err.message : String(err) }],
      properties,
      usedFiles: [request.entry]
    };
  }

  const problems: BuildProblem[] = [];
  const seen = new Set<string>();
  const pushProblem = (p: BuildProblem): void => {
    const key = problemKey(p);
    if (seen.has(key)) return;
    seen.add(key);
    problems.push(p);
  };

  for (const d of built.diagnostics ?? []) {
    if (isLoaderNoise(d)) continue;
    pushProblem(toProblem(d, project));
  }
  if (!built.ok && !problems.some(p => p.severity === "error")) {
    pushProblem({
      severity: "error",
      file: request.entry,
      message: built.error ?? "analysis failed"
    });
  }

  let minifiedSize: number | undefined;
  let originalSize: number | undefined;
  let usedFiles: string[] = [request.entry];

  if (built.ok && built.code !== undefined) {
    if (request.includeSize) {
      minifiedSize = Array.from(built.code).length;
      if (minifiedSize > GAME_SCRIPT_LIMIT) {
        pushProblem({
          severity: "warning",
          file: request.entry,
          message: `the built script is ${minifiedSize} characters; Stormworks accepts at most ${GAME_SCRIPT_LIMIT}`
        });
      }
    }
    originalSize = built.original;
    usedFiles = (built.usedModules ?? [])
      .map(k => project.files[k])
      .filter((f): f is string => f !== undefined);
  }

  return {
    ok: built.ok && !problems.some(p => p.severity === "error"),
    problems,
    properties,
    minifiedSize,
    originalSize,
    usedFiles
  };
}
