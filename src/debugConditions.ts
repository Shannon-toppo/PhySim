// Pure helpers for DAP conditional breakpoints, hit counts, logpoints and the
// Globals scope. No vscode or worker import, so tests run it directly in Node.

import type { DebugValue } from "@stormcat-works/storm-lua-engine" with { "resolution-mode": "import" };

/**
 * Built-in Stormworks, Lua 5.3 and PhySim globals excluded from the debugger's
 * "Globals" scope so user-defined state variables stand out immediately.
 */
export const BUILTIN_GLOBALS: ReadonlySet<string> = new Set([
  "_ENV", "_G", "_VERSION",
  "assert", "error", "ipairs", "next", "pairs", "pcall", "print", "require",
  "select", "tonumber", "tostring", "type", "unpack", "xpcall",
  "math", "string", "table", "debug",
  "input", "output", "screen", "property", "map", "async",
  "simulator", "PhySim",
  "__physim", "__physim_host", "__physim_tick",
  "onTick", "onDraw", "onLBSimulatorTick", "httpReply"
]);

/** Exact Lua truthiness: only `nil` and `false` are falsy (0 and "" are truthy). */
export function isLuaTruthy(v: DebugValue): boolean {
  if (v.kind === "nil") return false;
  if (v.kind === "bool") return v.value;
  return true;
}

/**
 * Parse a DAP `hitCondition` string into a predicate over the 1-based hit count.
 * Supported forms: `N`, `== N`, `= N`, `!= N`, `>= N`, `> N`, `<= N`, `< N`, `% N`.
 * Returns `null` when the syntax is not recognized.
 */
export function parseHitCondition(raw: string): ((hits: number) => boolean) | null {
  const s = raw.trim();
  if (!s) return null;
  const m = /^(==|=|!=|>=|>|<=|<|%)?\s*(\d+)$/.exec(s);
  if (!m) return null;
  const op = m[1] ?? "==";
  const target = Number(m[2]);
  if (!Number.isSafeInteger(target)) return null;
  switch (op) {
    case "=":
    case "==": return hits => hits === target;
    case "!=": return hits => hits !== target;
    case ">=": return hits => hits >= target;
    case ">": return hits => hits > target;
    case "<=": return hits => hits <= target;
    case "<": return hits => hits < target;
    case "%": return target > 0 ? (hits => hits > 0 && hits % target === 0) : null;
    default: return null;
  }
}

export type LogSegment =
  | { kind: "text"; value: string }
  | { kind: "expr"; expression: string };

/**
 * Parse a DAP `logMessage` template (`"tick={n}, x={t.x}"`). `{{` and `}}`
 * produce literal braces; nested braces inside an expression (e.g. `{#{1,2}}`)
 * are balanced before closing.
 */
export function parseLogTemplate(template: string): LogSegment[] {
  const out: LogSegment[] = [];
  let text = "";
  let i = 0;
  const flushText = (): void => {
    if (text.length > 0) {
      out.push({ kind: "text", value: text });
      text = "";
    }
  };

  while (i < template.length) {
    const ch = template[i];
    if (ch === "{" && template[i + 1] === "{") {
      text += "{";
      i += 2;
      continue;
    }
    if (ch === "}" && template[i + 1] === "}") {
      text += "}";
      i += 2;
      continue;
    }
    if (ch === "{") {
      let depth = 1;
      let j = i + 1;
      let quote: string | null = null;
      while (j < template.length && depth > 0) {
        const c = template[j];
        if (quote) {
          if (c === "\\" && j + 1 < template.length) { j += 2; continue; }
          if (c === quote) quote = null;
        } else {
          if (c === '"' || c === "'") quote = c;
          else if (c === "{") depth++;
          else if (c === "}") depth--;
        }
        j++;
      }
      if (depth === 0) {
        const expr = template.slice(i + 1, j - 1).trim();
        if (expr.length > 0) {
          flushText();
          out.push({ kind: "expr", expression: expr });
        } else {
          text += "{}";
        }
        i = j;
        continue;
      }
    }
    text += ch;
    i++;
  }
  flushText();
  return out;
}
