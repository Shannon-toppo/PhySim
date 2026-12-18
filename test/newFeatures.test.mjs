// End-to-end integration tests for the 2.x feature additions:
//   - Composite I/O streaming (outputNumbers / outputBooleans)
//   - Live property seeding, editing, removal, and Lua setProperty notifications
//   - Direct composite input holds (without onLBSimulatorTick) + survival across restarts
//   - Closed-loop Lua pose write-back (PhySim:setPose / setVelocity / addVelocity)
//   - Panel-level pause, tick stepping (+1t / +10t), and runtime metrics
//   - Live map style switching (ocean / grid / islands)
//   - Extended build options (mode: "smallest", targetSize)

import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { Simulation } = require("../out/simulation.js");
const { runBuild } = require("../out/buildRunner.js");

// fileURLToPath, not URL.pathname: on Windows the latter is "/D:/…", which no require root can be.
const BUNDLED_LUA = fileURLToPath(new URL("../lua", import.meta.url));

function writeScript(source) {
  const dir = mkdtempSync(path.join(tmpdir(), "physim-feat-"));
  const file = path.join(dir, "main.lua");
  writeFileSync(file, source);
  return { dir, file };
}

function waitFor(predicate, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const timer = setInterval(() => {
      const result = predicate();
      if (result) {
        clearInterval(timer);
        resolve(result);
      } else if (Date.now() - start > timeoutMs) {
        clearInterval(timer);
        reject(new Error("timed out waiting for condition"));
      }
    }, 15);
  });
}

test("ioStream delivers per-tick outputs, and live properties + direct inputs work without onLBSimulatorTick", async t => {
  const { dir, file } = writeScript(`
    function onTick()
      local gain = property.getNumber("Kp")
      local active = property.getBool("Enabled")
      local val = input.getNumber(18)
      local flag = input.getBool(18)
      output.setNumber(1, active and (val * gain) or -1)
      output.setBool(1, active and flag)
    end
  `);

  const sim = new Simulation();
  t.after(() => sim.dispose());

  let latestIo = null;
  let latestProps = [];
  sim.onIo = samples => { latestIo = samples[samples.length - 1]; };
  sim.onProperties = props => { latestProps = props; };

  sim.setIoStream(true);
  sim.holdInputNumber(18, 10);
  sim.holdInputBool(18, true);

  await sim.start({
    entry: file,
    roots: [dir, BUNDLED_LUA],
    discoveredProperties: { Kp: 2, Enabled: true }
  });

  await waitFor(() => latestIo && Math.abs(latestIo.outputNumbers[0] - 20) < 1e-3 && latestIo.outputBooleans[0] === true);
  assert.ok(latestProps.some(p => p.label === "Kp" && p.value === 2));

  // Edit property live mid-run and observe output change immediately.
  sim.setProperty("Kp", 5);
  await waitFor(() => latestIo && Math.abs(latestIo.outputNumbers[0] - 50) < 1e-3);

  // Flip held boolean and edit property bool live.
  sim.setProperty("Enabled", false);
  await waitFor(() => latestIo && Math.abs(latestIo.outputNumbers[0] - (-1)) < 1e-3 && latestIo.outputBooleans[0] === false);

  // Restart: user-edited properties and direct input holds survive!
  sim.setProperty("Enabled", true);
  sim.holdInputNumber(18, -3);
  latestIo = null;
  await sim.start({
    entry: file,
    roots: [dir, BUNDLED_LUA],
    discoveredProperties: { Kp: 2, Enabled: false }
  });
  await waitFor(() => latestIo && Math.abs(latestIo.outputNumbers[0] - (-15)) < 1e-3);

  // Release direct input and remove property.
  sim.holdInputNumber(18, null);
  sim.removeProperty("Kp");
  assert.deepEqual(sim.getHeldInputs().numbers, []);
});

test("closed-loop PhySim:setPose / setVelocity / addVelocity updates same-tick channels and streams scriptPose", async t => {
  const { dir, file } = writeScript(`
    require("PhySim")
    local phys = PhySim:new()
    function onLBSimulatorTick(sim, ticks)
      phys:update()
      if ticks == 1 then
        phys:setPose(10, 20, 30, 0, math.pi * 1.5, 0)
        phys:setVelocity(1, 0, 2, 0, 0.1, 0)
      else
        phys:addVelocity(0.5, 0, 0)
        phys:addAngularVelocity(0, 0, 0.05)
        local px, py, pz = phys:position()
        local vx, vy, vz = phys:velocity()
        phys:setPosition(px + vx, py + vy, pz + vz)
      end
      phys:injectAsInputs(sim, 1)
    end
    function onTick()
      output.setNumber(1, input.getNumber(1))
      output.setNumber(2, input.getNumber(5))
      output.setNumber(3, input.getNumber(7))
    end
  `);

  const sim = new Simulation();
  t.after(() => sim.dispose());

  let scriptPose = null;
  let latestIo = null;
  sim.onScriptPose = state => { scriptPose = state; };
  sim.onIo = samples => { latestIo = samples[samples.length - 1]; };
  sim.setIoStream(true);

  await sim.start({ entry: file, roots: [dir, BUNDLED_LUA] });
  await waitFor(() => scriptPose && latestIo && latestIo.tick >= 3);

  // Rotation 1.5*pi wrapped into [-pi, pi) => -pi/2
  assert.ok(Math.abs(scriptPose.rotation[1] - (-Math.PI / 2)) < 1e-5);
  // X position advanced by lua closed-loop physics
  assert.ok(scriptPose.position[0] > 10, `expected x > 10, got ${scriptPose.position[0]}`);
  assert.ok(scriptPose.velocity[0] >= 1.5);
  assert.ok(Math.abs(latestIo.outputNumbers[0] - scriptPose.position[0]) < 1e-2);
});

test("panel pause, +1t / +10t tick stepping, and runtime metrics work cleanly", async t => {
  const { dir, file } = writeScript(`
    local n = 0
    function onTick()
      n = n + 1
      output.setNumber(1, n)
    end
  `);

  const sim = new Simulation();
  t.after(() => sim.dispose());

  let metrics = null;
  let latestIo = null;
  sim.onMetrics = m => { metrics = m; };
  sim.onIo = samples => { latestIo = samples[samples.length - 1]; };
  sim.setIoStream(true);

  await sim.start({ entry: file, roots: [dir, BUNDLED_LUA] });
  await waitFor(() => metrics && metrics.tick >= 1);

  sim.setPaused(true);
  await waitFor(() => metrics && metrics.paused === true);
  const pausedTick = metrics.tick;

  // Stepping by 1 advances exactly 1 tick.
  sim.stepTicks(1);
  await waitFor(() => metrics && metrics.tick === pausedTick + 1 && latestIo && latestIo.outputNumbers[0] === pausedTick + 1);

  // Stepping by 10 advances exactly 10 ticks.
  sim.stepTicks(10);
  await waitFor(() => metrics && metrics.tick === pausedTick + 11 && latestIo && latestIo.outputNumbers[0] === pausedTick + 11);

  // Resuming continues ticking.
  sim.setPaused(false);
  await waitFor(() => metrics && metrics.paused === false && metrics.tick > pausedTick + 15);
});

test("live mapStyle switching changes rendered drawMap frames", async t => {
  const { dir, file } = writeScript(`
    function onDraw()
      screen.drawMap(0, 0, 2)
    end
  `);

  const sim = new Simulation();
  t.after(() => sim.dispose());

  const framesByStyle = new Map();
  let currentStyle = "ocean";
  sim.onFrames = frames => {
    const f = frames.find(x => x.screen === 1);
    if (f) framesByStyle.set(currentStyle, Buffer.from(f.pixels));
  };

  await sim.start({ entry: file, roots: [dir, BUNDLED_LUA] });
  await waitFor(() => framesByStyle.has("ocean"));

  currentStyle = "grid";
  sim.setMapStyle("grid");
  await waitFor(() => framesByStyle.has("grid") && !framesByStyle.get("grid").equals(framesByStyle.get("ocean")));

  currentStyle = "islands";
  sim.setMapStyle("islands");
  await waitFor(() => framesByStyle.has("islands") && !framesByStyle.get("islands").equals(framesByStyle.get("grid")));
});

test("runBuild supports mode: smallest and targetSize", async () => {
  const { dir, file } = writeScript(`
    ---@section __LB_SIMULATOR_ONLY__
    print("sim only")
    ---@endsection
    function onTick()
      local x = input.getNumber(1)
      local y = input.getNumber(2)
      output.setNumber(1, x + y)
    end
  `);

  const outcome = await runBuild({
    entry: file,
    roots: [dir],
    minify: true,
    mode: "smallest",
    targetSize: 8192
  });
  assert.equal(outcome.ok, true);
  assert.ok(typeof outcome.code === "string" && outcome.code.length > 0 && outcome.code.length < 8192);
  assert.ok(!outcome.code.includes("sim only"));
});

test("simulator:setProperty at top level and inside onLBSimulatorTick does not trigger reentrant VM error", async t => {
  const { dir, file } = writeScript(`
    do
      simulator:setScreen(1, "5x3")
      simulator:setProperty("ExampleNumberProperty", 123)
      require("PhySim")
      phys = PhySim:new()
      function onLBSimulatorTick(sim, ticks)
        if ticks == 2 then
          sim:setProperty("DynamicProp", "ok")
        end
        phys:update()
        phys:injectAsInputs(sim, 1)
      end
    end
    function onTick()
      output.setNumber(1, property.getNumber("ExampleNumberProperty"))
      output.setBool(1, property.getText("DynamicProp") == "ok")
    end
    function onDraw()
      screen.setColor(255, 255, 255)
      screen.drawText(0, 0, "ok")
    end
  `);

  const sim = new Simulation();
  t.after(() => sim.dispose());

  let ended = null;
  let latestIo = null;
  let latestProps = [];
  sim.onEnded = (reason, message) => { ended = { reason, message }; };
  sim.onIo = samples => { latestIo = samples[samples.length - 1]; };
  sim.onProperties = props => { latestProps = props; };
  sim.setIoStream(true);

  await sim.start({ entry: file, roots: [dir, BUNDLED_LUA] });
  await waitFor(() =>
    latestIo
    && latestIo.outputNumbers[0] === 123
    && latestIo.outputBooleans[0] === true
    && latestProps.some(p => p.label === "ExampleNumberProperty" && p.value === 123)
    && latestProps.some(p => p.label === "DynamicProp" && p.value === "ok")
  );
  assert.equal(ended, null, `script should not fail: ${JSON.stringify(ended)}`);
});
