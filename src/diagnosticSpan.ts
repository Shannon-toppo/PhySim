// Widening a compiler diagnostic's single column into a span worth underlining.
// Pure, vscode-free, so tests run it in plain Node.
//
// Storm Lua Engine reports a position, not a range, for most diagnostics. For a
// call in the wrong phase (`input-outside-ontick`, `screen-outside-ondraw`, …)
// that position is the call's opening `(`: `screen.drawText(0, 0, "a")` is
// reported at the `(`, `input["getNumber"](1)` at the `(` after `]`. A squiggle
// one character wide on a parenthesis is easy to miss, so the callee to its
// left is underlined instead.

const isWord = (c: string): boolean => /[A-Za-z0-9_.:]/.test(c);

/**
 * Start of the callee that ends just before `end` (exclusive): a dotted name,
 * possibly with bracketed indexes (`input["getNumber"]`). Returns `end` when
 * there is none.
 */
function calleeStart(line: string, end: number): number {
  let i = end;
  for (;;) {
    while (i > 0 && isWord(line[i - 1])) i--;
    if (i > 0 && line[i - 1] === "]") {
      // Skip back over one balanced `[...]`; strings inside it are kept short
      // enough in practice that bracket counting is all this needs.
      let depth = 0;
      let j = i - 1;
      for (; j >= 0; j--) {
        if (line[j] === "]") depth++;
        else if (line[j] === "[" && --depth === 0) break;
      }
      if (j < 0) return i;
      i = j;
      continue;
    }
    return i;
  }
}

/**
 * Expand a single-point diagnostic `(col1Based)` into a readable `[start0, end0)`
 * 0-based column span on `lineText`: the dotted identifier under it, or — when
 * it points at a call's `(` — the callee before it.
 */
export function expandDiagnosticSpan(lineText: string, col1Based: number): { start: number; end: number } {
  const len = lineText.length;
  if (len === 0) return { start: 0, end: 0 };
  const idx = Math.max(0, Math.min(len - 1, col1Based - 1));

  if (lineText[idx] === "(") {
    const start = calleeStart(lineText, idx);
    if (start < idx) return { start, end: idx };
  }
  if (isWord(lineText[idx])) {
    let start = idx;
    let end = idx + 1;
    while (start > 0 && isWord(lineText[start - 1])) start--;
    while (end < len && isWord(lineText[end])) end++;
    return { start, end };
  }
  // Fallback: highlight the non-whitespace run from `idx`, or at least 1 char.
  let end = idx + 1;
  while (end < len && !/\s/.test(lineText[end])) end++;
  return { start: idx, end };
}
