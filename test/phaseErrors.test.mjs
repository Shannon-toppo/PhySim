// Calls in the wrong phase at build time (Storm Lua Engine 0.6.0's compiler,
// through src/build.ts and src/analyze.ts), the loader warning PhySim drops,
// and src/diagnosticSpan.ts, which widens the compiler's one column into a
// squiggle.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const require = createRequire(import.meta.url);
const { expandDiagnosticSpan } = require("../out/diagnosticSpan.js");
const { runBuild } = require("../out/buildRunner.js");
const { AnalyzerClient } = require("../out/analyzeRunner.js");

const dir = mkdtempSync(path.join(tmpdir(), "physim-phase-"));
let n = 0;
/** A project folder of its own: main.lua plus `extra` (file name → text). */
function make(source, extra = {}) {
  const sub = path.join(dir, `p${n++}`);
  mkdirSync(sub);
  for (const [rel, text] of Object.entries({ "main.lua": source, ...extra })) {
    writeFileSync(path.join(sub, rel), text);
  }
  return { entry: path.join(sub, "main.lua"), roots: [sub] };
}
const build = (source, extra) => runBuild({ ...make(source, extra), minify: true });

test("input.* in onDraw is a build error, reported once at its line", async () => {
  const r = await build([
    "function onTick()",
    "  output.setNumber(1, input.getNumber(1))",
    "end",
    "function onDraw()",
    "  local x = input.getNumber(1)",
    "  screen.drawText(0, 0, tostring(x))",
    "end"
  ].join("\n"));
  assert.equal(r.ok, false);
  const atLine = r.problems.filter(p => p.line === 5 && /input/.test(p.message));
  assert.equal(atLine.length, 1, JSON.stringify(r.problems));
  assert.equal(atLine[0].severity, "error");
});

test("screen.* in onTick, directly or through a helper it calls, is a build error", async () => {
  const direct = await build("function onTick()\n  screen.drawText(0, 0, 'a')\nend\n");
  assert.equal(direct.ok, false);
  assert.ok(direct.problems.some(p => p.severity === "error" && p.line === 2 && /screen/.test(p.message)));

  const helper = await build("function dot() screen.drawRectF(0, 0, 1, 1) end\nfunction onTick() dot() end\n");
  assert.equal(helper.ok, false);
  assert.ok(helper.problems.some(p => p.severity === "error" && /screen/.test(p.message)));
});

test("aliases, bracket indexing and a helper shared by both phases are caught too", async () => {
  for (const src of [
    "local i = input\nfunction onDraw() local x = i.getNumber(1) end\n",
    "function onDraw() local x = input['getNumber'](1) end\n",
    "function h() return input.getNumber(1) end\nfunction onTick() h() end\nfunction onDraw() h() end\n"
  ]) {
    const r = await build(src);
    assert.equal(r.ok, false, src);
    assert.ok(r.problems.some(p => p.severity === "error" && /input/.test(p.message)), src);
  }
});

test("what the game allows builds: helpers reached from the right phase, top-level aliases", async () => {
  for (const src of [
    "function dot() screen.drawRectF(0, 0, 1, 1) end\nfunction onDraw() dot() end\n",
    "function rd() return input.getNumber(1) end\nfunction onTick() output.setNumber(1, rd()) end\n",
    "gN = input.getNumber\nfunction onTick() output.setNumber(1, gN(1)) end\n",
    "local S = screen\nfunction onDraw() S.drawText(0, 0, 'a') end\n"
  ]) {
    const r = await build(src);
    assert.equal(r.ok, true, `${src}\n${JSON.stringify(r.problems)}`);
  }
});

// Stricter than the game, which only fails a call that really happens. Pinned
// so an engine upgrade that changes it is noticed.
test("a screen.* helper nothing calls is a build error unless a ---@section drops it", async () => {
  const lib = { "gauge.lua": "function drawGauge(x, y, w) screen.drawRectF(x, y, w, 3) end\n" };
  const dead = await build("require('gauge')\nfunction onTick() end\n", lib);
  assert.equal(dead.ok, false);
  assert.ok(dead.problems.some(p => p.severity === "error" && /screen/.test(p.message) && /gauge\.lua$/.test(p.file)));

  const sectioned = await build("require('gauge')\nfunction onTick() end\n", {
    "gauge.lua": "---@section drawGauge\nfunction drawGauge(x, y, w) screen.drawRectF(x, y, w, 3) end\n---@endsection\n"
  });
  assert.equal(sectioned.ok, true, JSON.stringify(sectioned.problems));
});

test("the compiler's warning about its own unread require loader is not shown", async t => {
  const plain = await build("function onTick() output.setNumber(1, 1) end\n");
  assert.equal(plain.ok, true);
  assert.deepEqual(plain.problems, []);

  const simOnly = await build([
    "---@section __LB_SIMULATOR_ONLY__",
    "require('PhySim')",
    "---@endsection",
    "function onTick() output.setNumber(1, 1) end"
  ].join("\n"), { "PhySim.lua": "PhySim = {}\n" });
  assert.equal(simOnly.ok, true);
  assert.deepEqual(simOnly.problems, []);

  // An unused local of the user's own is still reported, with its place.
  const own = await build("function onTick() local unused = 1 end\n");
  assert.equal(own.ok, true);
  assert.equal(own.problems.length, 1, JSON.stringify(own.problems));
  assert.equal(own.problems[0].line, 1);

  const analyzer = new AnalyzerClient();
  t.after(() => analyzer.dispose());
  const target = make("function onTick() output.setNumber(1, 1) end\n");
  const analyzed = await analyzer.analyze({ ...target, includeSize: true });
  assert.equal(analyzed.ok, true);
  assert.deepEqual(analyzed.problems, []);
});

test("the live analyzer reports the same phase error from an unsaved buffer", async t => {
  const analyzer = new AnalyzerClient();
  t.after(() => analyzer.dispose());
  const target = make("function onTick() end\n");
  const analyzed = await analyzer.analyze({
    ...target,
    entrySource: "function onTick() end\nfunction onDraw()\n  local x = input.getNumber(1)\nend\n",
    includeSize: true
  });
  assert.equal(analyzed.ok, false);
  assert.ok(analyzed.problems.some(p => p.severity === "error" && p.line === 3 && /input/.test(p.message)));
});

test("expandDiagnosticSpan widens a dot to the dotted name", () => {
  const line = "    local x = input.getNumber(1)";
  const span = expandDiagnosticSpan(line, 20);
  assert.equal(line.slice(span.start, span.end), "input.getNumber");
});

test("expandDiagnosticSpan widens a call's ( to the callee before it", () => {
  // Where the compiler puts a wrong-phase call: at its opening parenthesis.
  const cases = [
    ["  screen.drawText(0, 0, 'a')", "screen.drawText"],
    ["  local x = i.getNumber(1)", "i.getNumber"],
    ["  local x = input['getNumber'](1)", "input['getNumber']"],
    ["  obj:method(1)", "obj:method"]
  ];
  for (const [line, callee] of cases) {
    const col = line.lastIndexOf("(") + 1;
    const span = expandDiagnosticSpan(line, col);
    assert.equal(line.slice(span.start, span.end), callee, line);
  }
  // A bare parenthesis with nothing callable before it keeps the old fallback.
  const bare = "  x = (1 + 2)";
  const span = expandDiagnosticSpan(bare, bare.indexOf("(") + 1);
  assert.equal(span.start, bare.indexOf("("));
});
