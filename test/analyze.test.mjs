// Tests for src/analyze.ts and src/analyzeRunner.ts (static analysis, property discovery, fast size).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const require = createRequire(import.meta.url);
const { AnalyzerClient } = require("../out/analyzeRunner.js");

function makeWorkspace(files) {
  const dir = mkdtempSync(path.join(tmpdir(), "physim-analyze-"));
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(dir, rel);
    writeFileSync(full, content);
  }
  return dir;
}

test("AnalyzerClient discovers properties across modules, reports diagnostics, and estimates minified size", async t => {
  const dir = makeWorkspace({
    "helper.lua": `
      function getGain()
        return property.getNumber("Kp")
      end
    `,
    "main.lua": `
      require("helper")
      local flag = property.getBool("AutoLevel")
      local label = property.getText("Title")
      function onTick()
        local g = getGain()
        output.setNumber(1, flag and g or 0)
      end
      function onDraw()
        screen.drawText(1, 1, label)
      end
    `
  });

  const client = new AnalyzerClient();
  t.after(() => client.dispose());

  const res = await client.analyze({
    entry: path.join(dir, "main.lua"),
    roots: [dir],
    includeSize: true
  });

  assert.equal(res.ok, true);
  assert.equal(typeof res.minifiedSize, "number");
  assert.ok(res.minifiedSize > 0 && res.minifiedSize < 8192);
  assert.deepEqual(
    res.properties.map(p => `${p.kind}:${p.label}`).sort(),
    ["bool:AutoLevel", "number:Kp", "text:Title"]
  );

  // Unsaved editor buffer override detects wrong-phase calls before saving.
  const bad = await client.analyze({
    entry: path.join(dir, "main.lua"),
    roots: [dir],
    entrySource: `function onDraw()\n  local x = input.getNumber(1)\nend\n`,
    includeSize: true
  });
  assert.ok(bad.problems.length > 0, "expected a diagnostic for input.* in onDraw");

  // scanOnly discovers properties quickly without running buildLifeboat.
  const scan = await client.analyze({
    entry: path.join(dir, "main.lua"),
    roots: [dir],
    scanOnly: true
  });
  assert.equal(scan.ok, true);
  assert.equal(scan.minifiedSize, undefined);
  assert.deepEqual(
    scan.properties.map(p => `${p.kind}:${p.label}`).sort(),
    ["bool:AutoLevel", "number:Kp", "text:Title"]
  );
});
