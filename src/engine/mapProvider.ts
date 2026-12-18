// Stormworks `screen.drawMap` background provider for Storm Lua Engine.
//
// Pure, vscode-free module so both the simulation worker and plain Node tests
// can drive it directly. Matches Stormworks / Storm Lua Engine's `map.screenToMap`
// projection:
//   metersPerPixel = (zoom * 1000) / width
//   worldX = centerX + metersPerPixel * (px - width / 2)
//   worldY = centerY - metersPerPixel * (py - height / 2)   // +Y / north is UP

import type {
  MapProvider, MapRequest, Rgba
} from "@stormcat-works/storm-lua-engine" with { "resolution-mode": "import" };

export const MAP_STYLES = ["ocean", "grid", "islands"] as const;
export type MapStyle = (typeof MAP_STYLES)[number];

type MapColorKey = keyof MapRequest["colors"];

/** Stormworks-like default RGBA map palette (ocean matches runner.ts DEFAULT_OCEAN). */
export const DEFAULT_MAP_COLORS: Readonly<Record<MapColorKey, Rgba>> = {
  ocean: [20, 40, 90, 255],
  shallows: [32, 72, 128, 255],
  land: [78, 96, 62, 255],
  grass: [62, 108, 56, 255],
  sand: [182, 168, 118, 255],
  snow: [228, 234, 240, 255],
  rock: [102, 102, 108, 255],
  gravel: [126, 124, 118, 255]
};

/** Stormworks `screen.drawMap` zoom bounds (km across screen width). */
const MIN_ZOOM = 0.1;
const MAX_ZOOM = 50;
const DEFAULT_ZOOM = 1;

/** Small LRU cache avoids recomputing static maps across ticks and multi-monitor rigs. */
const MAX_CACHE_ENTRIES = 4;

/** World-space adaptive grid spacings in meters. */
const GRID_STEPS = [
  10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10000, 25000, 50000, 100000
] as const;

/** Fixed world offset that places a picturesque island group around (0, 0). */
const ISLAND_SEED_X = 5000;
const ISLAND_SEED_Y = 5750;
const ISLAND_INV_SCALE = 1 / 750;

const IS_LITTLE_ENDIAN = new Uint8Array(Uint32Array.of(1).buffer)[0] === 1;

/** Sanitize an untrusted map style value, defaulting to `"ocean"`. */
export function sanitizeMapStyle(v: unknown): MapStyle {
  if (v === "ocean" || v === "grid" || v === "islands") return v;
  return "ocean";
}

function sanitizeZoom(zoom: number): number {
  if (Number.isNaN(zoom)) return DEFAULT_ZOOM;
  if (zoom < MIN_ZOOM) return MIN_ZOOM;
  if (zoom > MAX_ZOOM) return MAX_ZOOM;
  return zoom;
}

function sanitizeCoord(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return value === 0 ? 0 : value;
}

/** Pack an RGBA tuple into the native Uint32 word order for direct Uint32Array writes. */
function packRgba(c: Rgba): number {
  const r = c[0] & 0xff;
  const g = c[1] & 0xff;
  const b = c[2] & 0xff;
  const a = c[3] & 0xff;
  if (IS_LITTLE_ENDIAN) {
    return ((a << 24) | (b << 16) | (g << 8) | r) >>> 0;
  }
  return ((r << 24) | (g << 16) | (b << 8) | a) >>> 0;
}

function blendRgba(base: Rgba, tr: number, tg: number, tb: number, t: number): Rgba {
  const inv = 1 - t;
  return [
    Math.round(base[0] * inv + tr * t),
    Math.round(base[1] * inv + tg * t),
    Math.round(base[2] * inv + tb * t),
    base[3]
  ];
}

interface GridLine {
  readonly pos: number;
  /** 1 = minor, 2 = major, 3 = world origin axis */
  readonly tier: 1 | 2 | 3;
}

interface GridLayout {
  readonly cols: GridLine[];
  readonly rows: GridLine[];
}

function chooseGridSteps(width: number, metersPerPixel: number): { minorStep: number; majorStep: number } {
  const minPx = Math.min(16, Math.max(4, Math.floor(width / 2)));
  const minMeters = minPx * metersPerPixel;
  let minorStep: number = GRID_STEPS[GRID_STEPS.length - 1];
  for (let i = 0; i < GRID_STEPS.length; i++) {
    if (GRID_STEPS[i] >= minMeters) {
      minorStep = GRID_STEPS[i];
      break;
    }
  }
  let majorStep: number;
  if (minorStep <= 25) majorStep = 100;
  else if (minorStep === 50) majorStep = 500;
  else if (minorStep < 1000) majorStep = 1000;
  else if (minorStep === 1000) majorStep = 5000;
  else if (minorStep === 2500) majorStep = 10000;
  else majorStep = minorStep * 5;
  return { minorStep, majorStep };
}

function gridTier(k: number, majorRatio: number): 1 | 2 | 3 {
  if (k === 0) return 3;
  return k % majorRatio === 0 ? 2 : 1;
}

function computeGridLayout(
  width: number,
  height: number,
  cx: number,
  cy: number,
  metersPerPixel: number
): GridLayout {
  const { minorStep, majorStep } = chooseGridSteps(width, metersPerPixel);
  const majorRatio = Math.max(1, Math.round(majorStep / minorStep));
  const pixelsPerMeter = 1 / metersPerPixel;
  const halfW = width * 0.5;
  const halfH = height * 0.5;

  const minWx = cx - halfW * metersPerPixel;
  const maxWx = cx + halfW * metersPerPixel;
  const kxStart = Math.floor(minWx / minorStep) - 1;
  const kxEnd = Math.ceil(maxWx / minorStep) + 1;
  const cols: GridLine[] = [];
  for (let k = kxStart; k <= kxEnd; k++) {
    const px = Math.round(halfW + (k * minorStep - cx) * pixelsPerMeter);
    if (px >= 0 && px < width) {
      cols.push({ pos: px, tier: gridTier(k, majorRatio) });
    }
  }

  // Stormworks map Y increases north (upward on screen, decreasing py).
  const minWy = cy - halfH * metersPerPixel;
  const maxWy = cy + halfH * metersPerPixel;
  const kyStart = Math.floor(minWy / minorStep) - 1;
  const kyEnd = Math.ceil(maxWy / minorStep) + 1;
  const rows: GridLine[] = [];
  for (let k = kyStart; k <= kyEnd; k++) {
    const py = Math.round(halfH - (k * minorStep - cy) * pixelsPerMeter);
    if (py >= 0 && py < height) {
      rows.push({ pos: py, tier: gridTier(k, majorRatio) });
    }
  }

  return { cols, rows };
}

function renderOcean(words: Uint32Array, oceanPacked: number): void {
  words.fill(oceanPacked);
}

function renderGrid(
  words: Uint32Array,
  width: number,
  height: number,
  cx: number,
  cy: number,
  zoom: number,
  ocean: Rgba,
  oceanPacked: number
): void {
  words.fill(oceanPacked);

  const luma = 0.299 * ocean[0] + 0.587 * ocean[1] + 0.114 * ocean[2];
  const minorPacked = packRgba(
    luma < 180 ? blendRgba(ocean, 150, 200, 245, 0.15) : blendRgba(ocean, 20, 40, 70, 0.15)
  );
  const majorPacked = packRgba(
    luma < 180 ? blendRgba(ocean, 185, 228, 255, 0.30) : blendRgba(ocean, 10, 25, 50, 0.30)
  );
  const originPacked = packRgba(
    luma < 180 ? blendRgba(ocean, 220, 245, 255, 0.48) : blendRgba(ocean, 0, 15, 40, 0.48)
  );

  const metersPerPixel = (zoom * 1000) / width;
  const { cols, rows } = computeGridLayout(width, height, cx, cy, metersPerPixel);
  const tierColor = (tier: 1 | 2 | 3): number =>
    tier === 3 ? originPacked : tier === 2 ? majorPacked : minorPacked;

  // Draw in ascending tier order so higher-priority lines win at intersections.
  for (let tier = 1 as 1 | 2 | 3; tier <= 3; tier = (tier + 1) as 1 | 2 | 3) {
    const color = tierColor(tier);
    for (let i = 0; i < cols.length; i++) {
      if (cols[i].tier !== tier) continue;
      const px = cols[i].pos;
      for (let py = 0; py < height; py++) {
        words[py * width + px] = color;
      }
    }
    for (let i = 0; i < rows.length; i++) {
      if (rows[i].tier !== tier) continue;
      const rowStart = rows[i].pos * width;
      words.fill(color, rowStart, rowStart + width);
    }
  }
}

/** Deterministic 2D integer hash mapping grid corners to [0, 1). */
function hash2(ix: number, iy: number): number {
  let h = Math.imul(ix, 374761393) + Math.imul(iy, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) * (1 / 4294967296);
}

/** Smooth 2D Hermite-interpolated value noise in [0, 1). */
function valueNoise2D(x: number, y: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const a = hash2(ix, iy);
  const b = hash2(ix + 1, iy);
  const c = hash2(ix, iy + 1);
  const d = hash2(ix + 1, iy + 1);
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}

/**
 * 4-octave rotated fractional Brownian motion elevation field over world (wx, wy).
 * Each octave applies an exact 2x-scaled 3-4-5 rotation matrix to eliminate grid artifacts.
 */
function sampleElevation(wx: number, wy: number): number {
  let x = (wx + ISLAND_SEED_X) * ISLAND_INV_SCALE;
  let y = (wy + ISLAND_SEED_Y) * ISLAND_INV_SCALE;
  let v = valueNoise2D(x, y) * 0.50;

  let nx = 1.6 * x - 1.2 * y;
  y = 1.2 * x + 1.6 * y;
  x = nx;
  v += valueNoise2D(x, y) * 0.25;

  nx = 1.6 * x - 1.2 * y;
  y = 1.2 * x + 1.6 * y;
  x = nx;
  v += valueNoise2D(x, y) * 0.15;

  nx = 1.6 * x - 1.2 * y;
  y = 1.2 * x + 1.6 * y;
  x = nx;
  v += valueNoise2D(x, y) * 0.10;

  return (v - 0.22) * (1 / 0.56);
}

function blendPixelAt(pixels: Uint8Array, offset: number, strength: number): void {
  const r = pixels[offset];
  const g = pixels[offset + 1];
  const b = pixels[offset + 2];
  const luma = 0.299 * r + 0.587 * g + 0.114 * b;
  const target = luma < 175 ? 245 : 25;
  const inv = 1 - strength;
  pixels[offset] = Math.round(r * inv + target * strength);
  pixels[offset + 1] = Math.round(g * inv + target * strength);
  pixels[offset + 2] = Math.round(b * inv + target * strength);
}

function overlayFaintGrid(
  pixels: Uint8Array,
  width: number,
  height: number,
  cx: number,
  cy: number,
  metersPerPixel: number
): void {
  const { cols, rows } = computeGridLayout(width, height, cx, cy, metersPerPixel);
  if (cols.length === 0 && rows.length === 0) return;

  const colTier = new Uint8Array(width);
  const rowTier = new Uint8Array(height);
  for (let i = 0; i < cols.length; i++) colTier[cols[i].pos] = cols[i].tier;
  for (let i = 0; i < rows.length; i++) rowTier[rows[i].pos] = rows[i].tier;

  const strengthOf = (tier: number): number =>
    tier === 3 ? 0.26 : tier === 2 ? 0.16 : 0.09;

  for (let i = 0; i < cols.length; i++) {
    const px = cols[i].pos;
    const strength = strengthOf(cols[i].tier);
    for (let py = 0; py < height; py++) {
      if (rowTier[py] !== 0) continue;
      blendPixelAt(pixels, (py * width + px) << 2, strength);
    }
  }

  for (let i = 0; i < rows.length; i++) {
    const py = rows[i].pos;
    const strength = strengthOf(rows[i].tier);
    const rowBase = py * width;
    for (let px = 0; px < width; px++) {
      if (colTier[px] !== 0) continue;
      blendPixelAt(pixels, (rowBase + px) << 2, strength);
    }
  }

  for (let i = 0; i < cols.length; i++) {
    const px = cols[i].pos;
    const ct = cols[i].tier;
    for (let j = 0; j < rows.length; j++) {
      const py = rows[j].pos;
      const tier = ct >= rows[j].tier ? ct : rows[j].tier;
      blendPixelAt(pixels, (py * width + px) << 2, strengthOf(tier));
    }
  }
}

interface PackedPalette {
  readonly ocean: number;
  readonly shallows: number;
  readonly land: number;
  readonly grass: number;
  readonly sand: number;
  readonly snow: number;
  readonly rock: number;
  readonly gravel: number;
}

function renderIslands(
  pixels: Uint8Array,
  words: Uint32Array,
  width: number,
  height: number,
  cx: number,
  cy: number,
  zoom: number,
  p: PackedPalette
): void {
  const metersPerPixel = (zoom * 1000) / width;
  const halfW = width * 0.5;
  const halfH = height * 0.5;

  let idx = 0;
  for (let py = 0; py < height; py++) {
    const wy = cy - metersPerPixel * (py + 0.5 - halfH);
    for (let px = 0; px < width; px++) {
      const wx = cx + metersPerPixel * (px + 0.5 - halfW);
      const e = sampleElevation(wx, wy);
      let color: number;
      if (e < 0.46) color = p.ocean;
      else if (e < 0.53) color = p.shallows;
      else if (e < 0.58) color = p.sand;
      else if (e < 0.67) color = p.grass;
      else if (e < 0.75) color = p.land;
      else if (e < 0.81) color = p.gravel;
      else if (e < 0.88) color = p.rock;
      else color = p.snow;
      words[idx++] = color;
    }
  }

  overlayFaintGrid(pixels, width, height, cx, cy, metersPerPixel);
}

interface CacheEntry {
  readonly style: MapStyle;
  readonly width: number;
  readonly height: number;
  readonly cx: number;
  readonly cy: number;
  readonly zoom: number;
  readonly ocean: number;
  readonly shallows: number;
  readonly land: number;
  readonly grass: number;
  readonly sand: number;
  readonly snow: number;
  readonly rock: number;
  readonly gravel: number;
  readonly pixels: Uint8Array;
}

/**
 * Build a cached Storm Lua Engine `MapProvider` whose visual style is read dynamically
 * via `getStyle()` on each `screen.drawMap` call.
 */
export function createMapProvider(getStyle: () => MapStyle): MapProvider {
  const cache: CacheEntry[] = [];

  return (request: MapRequest): Uint8Array => {
    const width = Number.isFinite(request.width) ? Math.max(0, Math.floor(request.width)) : 0;
    const height = Number.isFinite(request.height) ? Math.max(0, Math.floor(request.height)) : 0;
    if (width === 0 || height === 0) return new Uint8Array(0);

    const style = sanitizeMapStyle(getStyle());
    const cx = sanitizeCoord(request.center[0]);
    const cy = sanitizeCoord(request.center[1]);
    const zoom = sanitizeZoom(request.zoom);

    const colors = request.colors;
    const oceanRgba = colors.ocean ?? DEFAULT_MAP_COLORS.ocean;
    const ocean = packRgba(oceanRgba);

    let shallows = 0;
    let land = 0;
    let grass = 0;
    let sand = 0;
    let snow = 0;
    let rock = 0;
    let gravel = 0;

    if (style === "islands") {
      shallows = packRgba(colors.shallows ?? DEFAULT_MAP_COLORS.shallows);
      land = packRgba(colors.land ?? DEFAULT_MAP_COLORS.land);
      grass = packRgba(colors.grass ?? DEFAULT_MAP_COLORS.grass);
      sand = packRgba(colors.sand ?? DEFAULT_MAP_COLORS.sand);
      snow = packRgba(colors.snow ?? DEFAULT_MAP_COLORS.snow);
      rock = packRgba(colors.rock ?? DEFAULT_MAP_COLORS.rock);
      gravel = packRgba(colors.gravel ?? DEFAULT_MAP_COLORS.gravel);
    }

    for (let i = 0; i < cache.length; i++) {
      const entry = cache[i];
      if (
        entry.style === style
        && entry.width === width
        && entry.height === height
        && entry.ocean === ocean
        && (style === "ocean" || (
          entry.cx === cx
          && entry.cy === cy
          && entry.zoom === zoom
          && (style === "grid" || (
            entry.shallows === shallows
            && entry.land === land
            && entry.grass === grass
            && entry.sand === sand
            && entry.snow === snow
            && entry.rock === rock
            && entry.gravel === gravel
          ))
        ))
      ) {
        if (i > 0) {
          cache.splice(i, 1);
          cache.unshift(entry);
        }
        return entry.pixels;
      }
    }

    const pixels = new Uint8Array(width * height * 4);
    const words = new Uint32Array(pixels.buffer, pixels.byteOffset, width * height);

    if (style === "ocean") {
      renderOcean(words, ocean);
    } else if (style === "grid") {
      renderGrid(words, width, height, cx, cy, zoom, oceanRgba, ocean);
    } else {
      renderIslands(pixels, words, width, height, cx, cy, zoom, {
        ocean,
        shallows,
        land,
        grass,
        sand,
        snow,
        rock,
        gravel
      });
    }

    cache.unshift({
      style,
      width,
      height,
      cx,
      cy,
      zoom,
      ocean,
      shallows,
      land,
      grass,
      sand,
      snow,
      rock,
      gravel,
      pixels
    });
    if (cache.length > MAX_CACHE_ENTRIES) cache.pop();

    return pixels;
  };
}
