// Tests for starter script templates (src/scriptTemplate.ts) and bundled LuaLS
// type definitions (lua/types/stormworks.lua, lua/types/physim.lua).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtempSync, writeFileSync, readFileSync, statSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import path from "node:path";

const require = createRequire(import.meta.url);
const { createMicrocontrollerScript } = require("../out/scriptTemplate.js");
const { buildScript, GAME_SCRIPT_LIMIT } = require("../out/build.js");
const { loadEngine } = require("../out/engine/loadEngine.js");
const { VehicleRunner } = require("../out/engine/runner.js");

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BUNDLED_LUA = path.join(REPO_ROOT, "lua");
const TYPES_DIR = path.join(BUNDLED_LUA, "types");

const engine = await loadEngine();
const { loadCompiler } = await import("@stormcat-works/storm-lua-engine/compiler");
const compilerWasm = require.resolve("@stormcat-works/storm-lua-engine/compiler-wasm/compiler_bg.wasm");
const compiler = await loadCompiler({ wasmBinary: readFileSync(compilerWasm) });

const files = {
  isFile: f => { try { return statSync(f).isFile(); } catch { return false; } },
  read: f => readFileSync(f)
};

function writeTempScript(t, source) {
  const dir = mkdtempSync(path.join(tmpdir(), "physim-template-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const entry = path.join(dir, "main.lua");
  writeFileSync(entry, source, "utf8");
  return { dir, entry, roots: [dir, BUNDLED_LUA] };
}

function countNonBlackPixels(rgba) {
  let count = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    if (rgba[i] !== 0 || rgba[i + 1] !== 0 || rgba[i + 2] !== 0) count++;
  }
  return count;
}

function countDistinctRgbColors(rgba) {
  const colors = new Set();
  for (let i = 0; i < rgba.length; i += 4) {
    colors.add((rgba[i] << 16) | (rgba[i + 1] << 8) | rgba[i + 2]);
  }
  return colors.size;
}

test("createMicrocontrollerScript defaults to physics-hud and produces clean ASCII Lua", () => {
  const defaultSrc = createMicrocontrollerScript();
  const hudSrc = createMicrocontrollerScript("physics-hud");
  const minSrc = createMicrocontrollerScript("minimal");

  assert.equal(defaultSrc, hudSrc);
  for (const [name, src] of [["physics-hud", hudSrc], ["minimal", minSrc]]) {
    assert.match(src, /^[\t\n\r -~]+$/, `${name} must be ASCII-only`);
    assert.match(src, /---@section __LB_SIMULATOR_ONLY__/);
    assert.match(src, /---@endsection/);
    assert.match(src, /require\("PhySim"\)/);
    assert.match(src, /function onLBSimulatorTick\(/);
    assert.match(src, /function onTick\(/);
    assert.match(src, /function onDraw\(/);
  }
});

for (const kind of ["physics-hud", "minimal"]) {
  test(`template "${kind}" runs cleanly on VehicleRunner + Storm Lua Engine`, t => {
    const src = createMicrocontrollerScript(kind);
    const { entry, roots } = writeTempScript(t, src);
    const runner = new VehicleRunner(engine, { entry, roots, files });
    t.after(() => runner.dispose());

    assert.equal(runner.start(), "completed");
    assert.equal(runner.tick(), "completed");
    assert.equal(runner.state, "ready");

    const screens = runner.screenList();
    assert.equal(screens.length, 1);
    assert.deepEqual([screens[0].size, screens[0].width, screens[0].height], ["3x3", 96, 96]);

    const frames = runner.takeFrames();
    assert.equal(frames.length, 1);
    assert.equal(frames[0].pixels.length, 96 * 96 * 4);

    if (kind === "physics-hud") {
      assert.ok(countNonBlackPixels(frames[0].pixels) > 0, "physics-hud must draw non-blank pixels");
      assert.ok(countDistinctRgbColors(frames[0].pixels) >= 4, "physics-hud must draw visible HUD elements over background");

      // Changing the physics pose updates the live telemetry readout on the monitor.
      runner.setPhysState({
        position: [10, 42.5, -20],
        rotation: [0.15, -Math.PI / 2, 0.2],
        velocity: [0.25, 0, 0],
        angularVelocity: [0, 0, 0]
      });
      assert.equal(runner.tick(), "completed");
      const updated = runner.takeFrames();
      assert.equal(updated.length, 1, "physics-hud frame should update when physics pose changes");
    }
  });

  test(`template "${kind}" builds cleanly via buildScript (minify: true) under 8192 chars`, t => {
    const src = createMicrocontrollerScript(kind);
    const { entry, roots } = writeTempScript(t, src);

    const outcome = buildScript(compiler, { entry, roots, minify: true }, files);
    const errors = outcome.problems.filter(p => p.severity === "error");
    assert.equal(outcome.ok, true, JSON.stringify(outcome.problems));
    assert.deepEqual(errors, []);
    assert.ok(typeof outcome.code === "string" && outcome.code.length > 0);
    assert.ok(outcome.size < GAME_SCRIPT_LIMIT, `built size ${outcome.size} must be < ${GAME_SCRIPT_LIMIT}`);
    assert.ok(!/PhySim|simulator|onLBSimulatorTick/.test(outcome.code), "simulator-only code must be stripped");

    // Verify the minified game script runs in a bare Stormworks vehicle VM without simulator globals.
    const vm = engine.createVehicle();
    try {
      vm.load(outcome.code, `@built-${kind}.lua`);
      vm.io.inputNumbers[1] = 123.4;
      vm.io.inputNumbers[12] = 15.2;
      vm.io.inputNumbers[16] = -0.25;
      vm.tick();
      vm.draw(96, 96);
      const frame = vm.frame();
      assert.equal(frame.width, 96);
      assert.equal(frame.height, 96);
      assert.ok(countNonBlackPixels(frame.pixels) > 0);
    } finally {
      vm.dispose();
    }
  });
}

for (const filename of ["stormworks.lua", "physim.lua"]) {
  test(`lua/types/${filename} exists, starts with ---@meta, and is valid Lua syntax`, () => {
    const filePath = path.join(TYPES_DIR, filename);
    assert.equal(files.isFile(filePath), true, `${filePath} must exist`);

    const content = readFileSync(filePath, "utf8");
    assert.ok(content.startsWith("---@meta\n") || content.startsWith("---@meta\r\n"), `${filename} must start with ---@meta`);

    const inspection = compiler.inspectSource(content);
    assert.equal(inspection.ok, true, `inspectSource failed for ${filename}: ${inspection.error}`);

    const moduleKey = filename.replace(/\.lua$/, "");
    const analysis = compiler.analyze({ entry: moduleKey, modules: { [moduleKey]: content } });
    assert.equal(analysis.ok, true);
    const syntaxErrors = analysis.diagnostics.filter(d => d.severity === "error");
    assert.deepEqual(syntaxErrors, [], `unexpected error diagnostics in ${filename}: ${JSON.stringify(syntaxErrors)}`);
  });
}

test("lua/types/stormworks.lua and lua/types/physim.lua declare expected symbols", () => {
  const sw = readFileSync(path.join(TYPES_DIR, "stormworks.lua"), "utf8");
  for (const sym of [
    "function input.getNumber(",
    "function input.getBool(",
    "function output.setNumber(",
    "function output.setBool(",
    "function property.getNumber(",
    "function property.getBool(",
    "function property.getText(",
    "function screen.setColor(",
    "function screen.drawClear(",
    "function screen.drawLine(",
    "function screen.drawCircle(",
    "function screen.drawCircleF(",
    "function screen.drawRect(",
    "function screen.drawRectF(",
    "function screen.drawTriangle(",
    "function screen.drawTriangleF(",
    "function screen.drawText(",
    "function screen.drawTextBox(",
    "function screen.drawMap(",
    "function screen.setMapColorOcean(",
    "function screen.setMapColorShallows(",
    "function screen.setMapColorLand(",
    "function screen.setMapColorGrass(",
    "function screen.setMapColorSand(",
    "function screen.setMapColorSnow(",
    "function screen.setMapColorRock(",
    "function screen.setMapColorGravel(",
    "function screen.getWidth(",
    "function screen.getHeight(",
    "function map.screenToMap(",
    "function map.mapToScreen(",
    "function async.httpGet(",
    "---@class SimulatorTouchScreen",
    "function simulator:setScreen(",
    "function simulator:setInputNumber(",
    "function simulator:setInputBool(",
    "function simulator:setProperty(",
    "function simulator:getTouchScreen(",
    "function simulator:getIsClicked(",
    "function simulator:getIsToggled(",
    "function simulator:getSlider(",
    "function simulator:setFrameRate(",
    "function simulator:exit(",
    "function onTick(",
    "function onDraw(",
    "function onLBSimulatorTick(",
    "function httpReply("
  ]) {
    assert.ok(sw.includes(sym), `stormworks.lua missing declaration: ${sym}`);
  }

  const ps = readFileSync(path.join(TYPES_DIR, "physim.lua"), "utf8");
  for (const sym of [
    "---@field isAlive boolean",
    "function PhySim:new(",
    "function PhySim:update(",
    "function PhySim:tickRate(",
    "function PhySim:position(",
    "function PhySim:rotation(",
    "function PhySim:velocity(",
    "function PhySim:angularVelocity(",
    "function PhySim:injectAsInputs(",
    "function PhySim:close(",
    "function PhySim:setPose(",
    "function PhySim:setPosition(",
    "function PhySim:setRotation(",
    "function PhySim:setVelocity(",
    "function PhySim:addVelocity(",
    "function PhySim:addAngularVelocity("
  ]) {
    assert.ok(ps.includes(sym), `physim.lua missing declaration: ${sym}`);
  }
});
