// src/engine/mapProvider.ts — Stormworks screen.drawMap background rendering.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MAP_STYLES,
  DEFAULT_MAP_COLORS,
  sanitizeMapStyle,
  createMapProvider
} from "../out/engine/mapProvider.js";

function pixelAt(pixels, width, x, y) {
  const i = (y * width + x) * 4;
  return [pixels[i], pixels[i + 1], pixels[i + 2], pixels[i + 3]];
}

function rgbaKey(rgba) {
  return `${rgba[0]},${rgba[1]},${rgba[2]},${rgba[3]}`;
}

function countPixelsByColor(pixels) {
  const counts = new Map();
  for (let i = 0; i < pixels.length; i += 4) {
    const key = `${pixels[i]},${pixels[i + 1]},${pixels[i + 2]},${pixels[i + 3]}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

function makeRequest(overrides = {}) {
  return {
    width: 96,
    height: 96,
    center: [0, 0],
    zoom: 1,
    colors: {},
    ...overrides
  };
}

test("MAP_STYLES and DEFAULT_MAP_COLORS expose the expected Stormworks defaults", () => {
  assert.deepEqual(MAP_STYLES, ["ocean", "grid", "islands"]);
  assert.deepEqual(DEFAULT_MAP_COLORS.ocean, [20, 40, 90, 255]);
  for (const key of ["ocean", "shallows", "land", "grass", "sand", "snow", "rock", "gravel"]) {
    const c = DEFAULT_MAP_COLORS[key];
    assert.ok(Array.isArray(c) && c.length === 4, `missing RGBA tuple for ${key}`);
    for (const ch of c) {
      assert.ok(Number.isInteger(ch) && ch >= 0 && ch <= 255, `invalid channel in ${key}`);
    }
  }
});

test("sanitizeMapStyle accepts valid styles and defaults invalid input to ocean", () => {
  assert.equal(sanitizeMapStyle("ocean"), "ocean");
  assert.equal(sanitizeMapStyle("grid"), "grid");
  assert.equal(sanitizeMapStyle("islands"), "islands");

  for (const bad of [undefined, null, "", "OCEAN", "Grid", "terrain", 0, 1, true, {}, []]) {
    assert.equal(sanitizeMapStyle(bad), "ocean", `expected ocean for ${String(bad)}`);
  }
});

test("ocean style fills with default or custom ocean colour and caches the buffer", () => {
  const provider = createMapProvider(() => "ocean");
  const req1 = makeRequest({ width: 64, height: 32 });
  const buf1 = provider(req1);

  assert.equal(buf1.length, 64 * 32 * 4);
  const counts1 = countPixelsByColor(buf1);
  assert.equal(counts1.size, 1);
  assert.equal(counts1.get(rgbaKey(DEFAULT_MAP_COLORS.ocean)), 64 * 32);

  // Cache hit returns the exact same buffer reference (even if center/zoom move in ocean mode).
  const buf1Again = provider(makeRequest({ width: 64, height: 32, center: [500, -250], zoom: 4 }));
  assert.strictEqual(buf1Again, buf1);

  // Custom setMapColorOcean overrides the fill and invalidates the cache entry.
  const customOcean = [12, 180, 99, 255];
  const buf2 = provider(makeRequest({ width: 64, height: 32, colors: { ocean: customOcean } }));
  assert.notStrictEqual(buf2, buf1);
  const counts2 = countPixelsByColor(buf2);
  assert.equal(counts2.size, 1);
  assert.equal(counts2.get(rgbaKey(customOcean)), 64 * 32);
  assert.strictEqual(
    provider(makeRequest({ width: 64, height: 32, colors: { ocean: customOcean } })),
    buf2
  );
});

test("grid style draws distinct grid lines and origin axes over ocean", () => {
  const provider = createMapProvider(() => "grid");
  const req = makeRequest({ width: 96, height: 96, center: [0, 0], zoom: 1 });
  const buf = provider(req);

  assert.equal(buf.length, 96 * 96 * 4);
  const counts = countPixelsByColor(buf);
  const oceanKey = rgbaKey(DEFAULT_MAP_COLORS.ocean);

  // Ocean dominates the background, and grid lines introduce distinct line colours.
  assert.ok((counts.get(oceanKey) ?? 0) > 96 * 96 * 0.7);
  assert.ok(counts.size >= 3, `expected ocean + minor + origin colours, got ${counts.size}`);

  // At center (0, 0) on 96x96, the origin axes (wx=0, wy=0) sit on column 48 and row 48.
  const originPixel = pixelAt(buf, 96, 48, 48);
  const bgPixel = pixelAt(buf, 96, 1, 1);
  assert.deepEqual(bgPixel, DEFAULT_MAP_COLORS.ocean);
  assert.notDeepEqual(originPixel, DEFAULT_MAP_COLORS.ocean);

  // Minor grid line at wx = 250m (zoom=1 -> 1000m/96px -> 250m = 24px east of center -> px=72).
  const minorPixel = pixelAt(buf, 96, 72, 1);
  assert.notDeepEqual(minorPixel, DEFAULT_MAP_COLORS.ocean);
  assert.notDeepEqual(minorPixel, originPixel);

  // Cache hit returns the same buffer for identical requests.
  assert.strictEqual(provider(makeRequest({ width: 96, height: 96, center: [0, 0], zoom: 1 })), buf);
});

test("grid style follows Stormworks north-up projection when panning and scales with zoom", () => {
  const provider = createMapProvider(() => "grid");

  // Centered at (0, 0), zoom = 1 on 96x96: 1000m across -> mpp = 1000/96.
  // Pan east by +125m -> world x=0 shifts left by 12px (from px=48 to px=36).
  // Pan north by +125m -> world y=0 shifts DOWN by 12px (from py=48 to py=60), matching map.mapToScreen.
  const panned = provider(makeRequest({ width: 96, height: 96, center: [125, 125], zoom: 1 }));
  const originAtZero = pixelAt(
    provider(makeRequest({ width: 96, height: 96, center: [0, 0], zoom: 1 })),
    96,
    48,
    48
  );

  assert.deepEqual(pixelAt(panned, 96, 36, 60), originAtZero);
  assert.deepEqual(pixelAt(panned, 96, 48, 48), DEFAULT_MAP_COLORS.ocean);

  // Zooming out from zoom=1 to zoom=4 changes major/minor line layout (1000m major lines now visible).
  const zoomedOut = provider(makeRequest({ width: 96, height: 96, center: [0, 0], zoom: 4 }));
  assert.equal(Buffer.compare(panned, zoomedOut) !== 0, true);
  // At zoom=4 (4000m across 96px -> 24px per 1000m), wx=1000m is at px=48+24=72 (major line).
  const majorAt1000 = pixelAt(zoomedOut, 96, 72, 1);
  assert.notDeepEqual(majorAt1000, DEFAULT_MAP_COLORS.ocean);
  assert.notDeepEqual(majorAt1000, originAtZero);
});

test("grid style clamps edge zoom values safely and contrasts with bright ocean colours", () => {
  const provider = createMapProvider(() => "grid");

  for (const zoom of [0, -1, -100, Number.NaN, Number.NEGATIVE_INFINITY, Number.POSITIVE_INFINITY, 1000]) {
    const buf = provider(makeRequest({ width: 64, height: 64, center: [0, 0], zoom }));
    assert.equal(buf.length, 64 * 64 * 4, `wrong buffer size for zoom=${zoom}`);
    const counts = countPixelsByColor(buf);
    assert.ok(counts.size >= 2, `expected grid lines even for edge zoom=${zoom}`);
  }

  // Zero and negative zooms both clamp to MIN_ZOOM (0.1) and hit the same cached frame.
  const zZero = provider(makeRequest({ width: 64, height: 64, center: [0, 0], zoom: 0 }));
  const zNeg = provider(makeRequest({ width: 64, height: 64, center: [0, 0], zoom: -5 }));
  assert.strictEqual(zNeg, zZero);

  // Bright custom ocean still yields contrasting grid lines.
  const brightOcean = [240, 240, 240, 255];
  const brightBuf = provider(makeRequest({ width: 64, height: 64, colors: { ocean: brightOcean } }));
  const brightOrigin = pixelAt(brightBuf, 64, 32, 32);
  assert.ok(brightOrigin[0] < brightOcean[0], "grid lines on bright ocean should darken for contrast");
});

test("islands style renders multiple terrain bands, is deterministic, and responds to pan/zoom", () => {
  const providerA = createMapProvider(() => "islands");
  const providerB = createMapProvider(() => "islands");

  const req = makeRequest({ width: 96, height: 96, center: [0, 0], zoom: 1 });
  const bufA = providerA(req);
  const bufB = providerB(req);

  assert.equal(bufA.length, 96 * 96 * 4);
  assert.equal(Buffer.compare(bufA, bufB), 0, "islands rendering must be deterministic across providers");
  assert.strictEqual(providerA(makeRequest({ width: 96, height: 96, center: [0, 0], zoom: 1 })), bufA);

  const counts = countPixelsByColor(bufA);
  for (const band of ["ocean", "shallows", "sand", "grass", "land", "gravel", "rock", "snow"]) {
    assert.ok(
      (counts.get(rgbaKey(DEFAULT_MAP_COLORS[band])) ?? 0) > 100,
      `expected band "${band}" to appear at (0, 0) zoom=1`
    );
  }

  // Panning and zooming produce distinct terrain views.
  const panned = providerA(makeRequest({ width: 96, height: 96, center: [400, -300], zoom: 1 }));
  const zoomed = providerA(makeRequest({ width: 96, height: 96, center: [0, 0], zoom: 3 }));
  assert.notEqual(Buffer.compare(bufA, panned), 0);
  assert.notEqual(Buffer.compare(bufA, zoomed), 0);
});

test("islands style respects custom colour overrides and invalidates cache on palette changes", () => {
  const provider = createMapProvider(() => "islands");
  const baseBuf = provider(makeRequest({ width: 96, height: 96, center: [0, 0], zoom: 1 }));

  const customColors = {
    ocean: [10, 20, 30, 255],
    shallows: [40, 50, 60, 255],
    sand: [210, 190, 100, 255],
    grass: [30, 160, 40, 255],
    land: [90, 110, 50, 255],
    gravel: [140, 130, 120, 255],
    rock: [80, 80, 90, 255],
    snow: [250, 250, 255, 255]
  };
  const customBuf = provider(makeRequest({
    width: 96,
    height: 96,
    center: [0, 0],
    zoom: 1,
    colors: customColors
  }));

  assert.notStrictEqual(customBuf, baseBuf);
  const counts = countPixelsByColor(customBuf);
  for (const [band, rgba] of Object.entries(customColors)) {
    assert.ok(
      (counts.get(rgbaKey(rgba)) ?? 0) > 100,
      `expected custom colour for "${band}" in rendered islands`
    );
  }
  assert.equal(counts.get(rgbaKey(DEFAULT_MAP_COLORS.ocean)) ?? 0, 0);
});

test("createMapProvider reacts to dynamic style switches and handles empty sizes", () => {
  let style = "ocean";
  const provider = createMapProvider(() => style);

  const oceanBuf = provider(makeRequest({ width: 48, height: 48 }));
  style = "grid";
  const gridBuf = provider(makeRequest({ width: 48, height: 48 }));
  style = "islands";
  const islandsBuf = provider(makeRequest({ width: 48, height: 48 }));

  assert.notEqual(Buffer.compare(oceanBuf, gridBuf), 0);
  assert.notEqual(Buffer.compare(gridBuf, islandsBuf), 0);
  assert.notEqual(Buffer.compare(oceanBuf, islandsBuf), 0);

  // Switching back hits the small LRU cache without recomputing.
  style = "ocean";
  assert.strictEqual(provider(makeRequest({ width: 48, height: 48 })), oceanBuf);

  assert.equal(provider(makeRequest({ width: 0, height: 48 })).length, 0);
  assert.equal(provider(makeRequest({ width: 48, height: 0 })).length, 0);
});
