// Unit tests for the composite I/O time-series history buffer and plotting
// helpers in media/ioGraph.js.
import test from "node:test";
import assert from "node:assert/strict";
import {
  IO_CHANNELS,
  MIN_HISTORY_CAPACITY,
  MAX_HISTORY_CAPACITY,
  DEFAULT_HISTORY_CAPACITY,
  GRAPH_COLORS,
  colorForChannel,
  IoHistory,
  computeNumericRange,
  mapSeriesPoints,
  formatIoValue
} from "../media/ioGraph.js";

function makeNumbers(entries = {}) {
  const arr = new Array(IO_CHANNELS).fill(0);
  for (const [ch, val] of Object.entries(entries)) {
    arr[Number(ch) - 1] = val;
  }
  return arr;
}

function makeBools(trueChannels = []) {
  const arr = new Array(IO_CHANNELS).fill(false);
  for (const ch of trueChannels) {
    arr[ch - 1] = true;
  }
  return arr;
}

function close(a, b, tol = 1e-6) {
  assert.ok(Math.abs(a - b) <= tol, `${a} !~ ${b} (tol ${tol})`);
}

test("constants and palette", () => {
  assert.equal(IO_CHANNELS, 32);
  assert.equal(DEFAULT_HISTORY_CAPACITY, 300);
  assert.equal(MIN_HISTORY_CAPACITY, 30);
  assert.equal(MAX_HISTORY_CAPACITY, 3600);
  assert.ok(GRAPH_COLORS.length >= 8, "palette has at least 8 colors");
  assert.equal(new Set(GRAPH_COLORS).size, GRAPH_COLORS.length, "all palette colors are distinct");
  for (const c of GRAPH_COLORS) {
    assert.match(c, /^#[0-9A-Fa-f]{6}$/);
  }
});

test("colorForChannel is deterministic and separates bool from numeric", () => {
  for (let ch = 1; ch <= IO_CHANNELS; ch++) {
    const numColor = colorForChannel(ch, false);
    const boolColor = colorForChannel(ch, true);
    assert.ok(GRAPH_COLORS.includes(numColor));
    assert.ok(GRAPH_COLORS.includes(boolColor));
    assert.equal(numColor, colorForChannel(ch));
    assert.equal(boolColor, colorForChannel(ch, true));
    assert.notEqual(numColor, boolColor, `CH${ch} numeric and bool should differ`);
  }
  // Safe on out-of-range / non-finite channel inputs
  assert.ok(GRAPH_COLORS.includes(colorForChannel(0)));
  assert.ok(GRAPH_COLORS.includes(colorForChannel(-5, true)));
  assert.ok(GRAPH_COLORS.includes(colorForChannel(NaN)));
});

test("IoHistory push, FIFO trimming, defensive copy, latest(), and clear()", () => {
  const h = new IoHistory(30);
  assert.equal(h.capacity, 30);
  assert.equal(h.length, 0);
  assert.equal(h.latest(), null);
  assert.deepEqual(h.samples(), []);

  // Push 35 samples into capacity 30 -> oldest 5 dropped, ticks 5..34 remain
  const srcNums = makeNumbers({ 1: 10 });
  const srcBools = makeBools([2]);
  for (let t = 0; t < 35; t++) {
    srcNums[0] = t * 2;
    srcBools[1] = t % 2 === 1;
    h.push(t, srcNums, srcBools);
  }

  // Mutating caller arrays afterwards must not mutate stored samples
  srcNums[0] = 9999;
  srcBools[1] = false;

  assert.equal(h.length, 30);
  const samples = h.samples();
  assert.equal(samples.length, 30);
  assert.equal(samples[0].tick, 5);
  assert.equal(samples[29].tick, 34);
  assert.equal(samples[0].numbers[0], 10);
  assert.equal(samples[29].numbers[0], 68);
  assert.equal(samples[0].booleans[1], 1);
  assert.equal(samples[29].booleans[1], 0);
  assert.ok(samples[0].numbers instanceof Float32Array);
  assert.ok(samples[0].booleans instanceof Uint8Array);
  assert.equal(samples[0].numbers.length, IO_CHANNELS);
  assert.equal(samples[0].booleans.length, IO_CHANNELS);

  // latest() matches last chronological sample
  const last = h.latest();
  assert.ok(last !== null);
  assert.equal(last.tick, 34);
  assert.equal(last.numbers[0], 68);
  assert.equal(last, samples[samples.length - 1]);

  // samples() returns cached readonly array until mutated
  assert.equal(h.samples(), samples);
  assert.ok(Object.isFrozen(samples));

  h.clear();
  assert.equal(h.length, 0);
  assert.equal(h.latest(), null);
  assert.deepEqual(h.samples(), []);
});

test("IoHistory capacity clamping and resizing trims oldest samples", () => {
  const low = new IoHistory(5);
  assert.equal(low.capacity, 30);

  const high = new IoHistory(99999);
  assert.equal(high.capacity, 3600);

  const def = new IoHistory();
  assert.equal(def.capacity, DEFAULT_HISTORY_CAPACITY);

  const h = new IoHistory(50);
  for (let t = 0; t < 50; t++) {
    h.push(t, makeNumbers({ 1: t }), makeBools(t === 10 ? [3] : []));
  }
  assert.equal(h.length, 50);

  // Shrink below current count -> keeps newest 30 (ticks 20..49)
  h.setCapacity(10); // clamps to 30
  assert.equal(h.capacity, 30);
  assert.equal(h.length, 30);
  assert.equal(h.samples()[0].tick, 20);
  assert.equal(h.samples()[29].tick, 49);
  assert.equal(h.latest()?.tick, 49);

  // Grow above current count -> preserves existing samples and accepts more
  h.setCapacity(100);
  assert.equal(h.capacity, 100);
  assert.equal(h.length, 30);
  h.push(50, makeNumbers({ 1: 50 }), makeBools());
  assert.equal(h.length, 31);
  assert.equal(h.samples()[0].tick, 20);
  assert.equal(h.samples()[30].tick, 50);

  // Upper clamp and NaN fallback
  h.setCapacity(10000);
  assert.equal(h.capacity, 3600);
  h.setCapacity(NaN);
  assert.equal(h.capacity, DEFAULT_HISTORY_CAPACITY);
});

test("IoHistory sanitizes non-finite numbers, Float32 overflow, and short/missing arrays", () => {
  const h = new IoHistory(30);
  h.push(
    1,
    [NaN, Infinity, -Infinity, 1e300, -0, 3.5],
    [1, 0, true, false]
  );
  const s1 = h.latest();
  assert.ok(s1 !== null);
  assert.equal(s1.numbers[0], 0);
  assert.equal(s1.numbers[1], 0);
  assert.equal(s1.numbers[2], 0);
  assert.equal(s1.numbers[3], 0); // Float32 overflow becomes 0, never Infinity
  assert.ok(Object.is(s1.numbers[4], 0));
  assert.equal(s1.numbers[5], 3.5);
  assert.equal(s1.numbers[31], 0);
  assert.equal(s1.booleans[0], 1);
  assert.equal(s1.booleans[1], 0);
  assert.equal(s1.booleans[2], 1);
  assert.equal(s1.booleans[3], 0);
  assert.equal(s1.booleans[31], 0);

  h.push(NaN, null, undefined);
  const s2 = h.latest();
  assert.ok(s2 !== null);
  assert.equal(s2.tick, 0);
  assert.equal(s2.numbers.every((v) => v === 0), true);
  assert.equal(s2.booleans.every((v) => v === 0), true);
});

test("activeNumberChannels and activeBoolChannels reflect current history only", () => {
  const h = new IoHistory(30);
  assert.deepEqual(h.activeNumberChannels(), []);
  assert.deepEqual(h.activeBoolChannels(), []);

  // Tick 0: CH32 numeric and CH16 bool active — will later be evicted
  h.push(0, makeNumbers({ 32: 5 }), makeBools([16]));
  // Tick 1: tiny value below default eps (1e-6) on CH2, larger on CH10 and CH3
  h.push(1, makeNumbers({ 2: 1e-7, 10: -0.25, 3: 0.01 }), makeBools([12, 4]));

  assert.deepEqual(h.activeNumberChannels(), [3, 10, 32]);
  assert.deepEqual(h.activeNumberChannels(0), [2, 3, 10, 32]);
  assert.deepEqual(h.activeNumberChannels(0.05), [10, 32]);
  assert.deepEqual(h.activeBoolChannels(), [4, 12, 16]);

  // Push 29 quiet ticks so tick 0 (CH32, bool CH16) is evicted while tick 1 remains
  for (let t = 2; t <= 30; t++) {
    h.push(t, makeNumbers(), makeBools());
  }
  assert.deepEqual(h.activeNumberChannels(), [3, 10]);
  assert.deepEqual(h.activeBoolChannels(), [4, 12]);
});

test("computeNumericRange handles empty, constant, and multi-channel padded series", () => {
  const h = new IoHistory(30);
  assert.deepEqual(computeNumericRange(h.samples(), [1]), { min: -1, max: 1 });

  // Constant series -> [v - 1, v + 1]
  h.push(0, makeNumbers({ 1: 5, 2: 5 }), makeBools());
  h.push(1, makeNumbers({ 1: 5, 2: 5 }), makeBools());
  assert.deepEqual(computeNumericRange(h.samples(), [1]), { min: 4, max: 6 });
  assert.deepEqual(computeNumericRange(h.samples(), [1, 2]), { min: 4, max: 6 });

  // Empty channels or invalid channel indices -> [-1, 1]
  assert.deepEqual(computeNumericRange(h.samples(), []), { min: -1, max: 1 });
  assert.deepEqual(computeNumericRange(h.samples(), [0, 33, 1.5]), { min: -1, max: 1 });

  // Varying series across multiple channels -> 5% padding on each side
  h.push(2, makeNumbers({ 1: 15, 2: -5 }), makeBools());
  // CH1 spans [5, 15] -> span 10, pad 0.5 -> [4.5, 15.5]
  const r1 = computeNumericRange(h.samples(), [1]);
  close(r1.min, 4.5);
  close(r1.max, 15.5);

  // CH1 + CH2 spans [-5, 15] -> span 20, pad 1 -> [-6, 16]
  const r12 = computeNumericRange(h.samples(), [1, 2]);
  close(r12.min, -6);
  close(r12.max, 16);
});

test("mapSeriesPoints geometry and edge cases", () => {
  const h = new IoHistory(30);
  assert.deepEqual(mapSeriesPoints(h.samples(), 1, 200, 100, 0, 10), []);

  // Single sample -> safe x (midpoint), correct y
  h.push(0, makeNumbers({ 1: 10 }), makeBools());
  assert.deepEqual(mapSeriesPoints(h.samples(), 1, 200, 100, 0, 10), [{ x: 100, y: 0 }]);
  assert.deepEqual(mapSeriesPoints(h.samples(), 1, 200, 100, 10, 10), [{ x: 100, y: 50 }]);

  // Multiple samples: y=0 at max (top), y=height at min (bottom), clamped to [0, height]
  h.push(1, makeNumbers({ 1: 5 }), makeBools());
  h.push(2, makeNumbers({ 1: 0 }), makeBools());
  h.push(3, makeNumbers({ 1: 20 }), makeBools());   // above max -> clamped to y=0
  h.push(4, makeNumbers({ 1: -10 }), makeBools());  // below min -> clamped to y=height

  const pts = mapSeriesPoints(h.samples(), 1, 400, 100, 0, 10);
  assert.equal(pts.length, 5);
  assert.deepEqual(pts[0], { x: 0, y: 0 });
  assert.deepEqual(pts[1], { x: 100, y: 50 });
  assert.deepEqual(pts[2], { x: 200, y: 100 });
  assert.deepEqual(pts[3], { x: 300, y: 0 });
  assert.deepEqual(pts[4], { x: 400, y: 100 });

  // Degenerate min === max places all points at vertical center
  const flatPts = mapSeriesPoints(h.samples(), 1, 400, 100, 5, 5);
  assert.equal(flatPts.length, 5);
  for (let i = 0; i < flatPts.length; i++) {
    assert.equal(flatPts[i].x, i * 100);
    assert.equal(flatPts[i].y, 50);
  }

  // Invalid channel returns empty
  assert.deepEqual(mapSeriesPoints(h.samples(), 0, 200, 100, 0, 10), []);
  assert.deepEqual(mapSeriesPoints(h.samples(), 33, 200, 100, 0, 10), []);
});

test("formatIoValue produces compact readable strings", () => {
  assert.equal(formatIoValue(0), "0");
  assert.equal(formatIoValue(-0), "0");
  assert.equal(formatIoValue(1), "1");
  assert.equal(formatIoValue(-42), "-42");
  assert.equal(formatIoValue(1.234), "1.234");
  assert.equal(formatIoValue(1.2346), "1.235");
  assert.equal(formatIoValue(12.5), "12.5");
  assert.equal(formatIoValue(123.456), "123.46");
  assert.equal(formatIoValue(1234.56), "1234.6");
  assert.equal(formatIoValue(1000), "1000");
  assert.equal(formatIoValue(-0.0012), "-0.0012");
  assert.equal(formatIoValue(0.5), "0.5");
  assert.equal(formatIoValue(123000), "1.23e+5");
  assert.equal(formatIoValue(100000), "1e+5");
  assert.equal(formatIoValue(-1.234e6), "-1.23e+6");
  assert.equal(formatIoValue(0.000123), "1.23e-4");
  assert.equal(formatIoValue(-5e-5), "-5e-5");
  assert.equal(formatIoValue(NaN), "NaN");
  assert.equal(formatIoValue(Infinity), "Infinity");
  assert.equal(formatIoValue(-Infinity), "-Infinity");
});
