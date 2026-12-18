// Unit tests for src/debugConditions.ts (hit conditions, logpoint templates, Lua truthiness).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {
  BUILTIN_GLOBALS,
  isLuaTruthy,
  parseHitCondition,
  parseLogTemplate
} = require("../out/debugConditions.js");

test("isLuaTruthy matches Lua 5.3 semantics (0 and empty string are truthy)", () => {
  assert.equal(isLuaTruthy({ kind: "nil" }), false);
  assert.equal(isLuaTruthy({ kind: "bool", value: false }), false);
  assert.equal(isLuaTruthy({ kind: "bool", value: true }), true);
  assert.equal(isLuaTruthy({ kind: "number", value: 0 }), true);
  assert.equal(isLuaTruthy({ kind: "integer", value: 0n }), true);
  assert.equal(isLuaTruthy({ kind: "bytes", value: new Uint8Array(0) }), true);
  assert.equal(isLuaTruthy({ kind: "opaque", typeName: "function" }), true);
});

test("parseHitCondition parses all comparison operators and modulo", () => {
  assert.equal(parseHitCondition("3")(2), false);
  assert.equal(parseHitCondition("3")(3), true);
  assert.equal(parseHitCondition("== 4")(4), true);
  assert.equal(parseHitCondition("= 4")(3), false);
  assert.equal(parseHitCondition("!= 2")(2), false);
  assert.equal(parseHitCondition("!= 2")(3), true);
  assert.equal(parseHitCondition(">= 5")(4), false);
  assert.equal(parseHitCondition(">= 5")(5), true);
  assert.equal(parseHitCondition("> 5")(5), false);
  assert.equal(parseHitCondition("> 5")(6), true);
  assert.equal(parseHitCondition("<= 2")(2), true);
  assert.equal(parseHitCondition("<= 2")(3), false);
  assert.equal(parseHitCondition("< 2")(1), true);
  assert.equal(parseHitCondition("< 2")(2), false);
  const mod3 = parseHitCondition("% 3");
  assert.equal(mod3(1), false);
  assert.equal(mod3(3), true);
  assert.equal(mod3(6), true);

  assert.equal(parseHitCondition(""), null);
  assert.equal(parseHitCondition("% 0"), null);
  assert.equal(parseHitCondition("invalid"), null);
  assert.equal(parseHitCondition("-5"), null);
});

test("parseLogTemplate splits text, expressions, escapes and nested braces", () => {
  assert.deepEqual(parseLogTemplate("plain text"), [{ kind: "text", value: "plain text" }]);
  assert.deepEqual(parseLogTemplate("n={n}, sum={a + b}"), [
    { kind: "text", value: "n=" },
    { kind: "expr", expression: "n" },
    { kind: "text", value: ", sum=" },
    { kind: "expr", expression: "a + b" }
  ]);
  assert.deepEqual(parseLogTemplate("literal {{x}} and {#{1, 2}}"), [
    { kind: "text", value: "literal {x} and " },
    { kind: "expr", expression: "#{1, 2}" }
  ]);
  assert.deepEqual(parseLogTemplate('str={"a}b"}'), [
    { kind: "text", value: "str=" },
    { kind: "expr", expression: '"a}b"' }
  ]);
});

test("BUILTIN_GLOBALS covers Stormworks and Lua runtime roots", () => {
  for (const name of ["input", "output", "screen", "property", "map", "math", "simulator", "PhySim", "onTick"]) {
    assert.ok(BUILTIN_GLOBALS.has(name), name);
  }
  assert.equal(BUILTIN_GLOBALS.has("myState"), false);
});
