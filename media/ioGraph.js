// Time-series history buffer and plotting helpers for Stormworks composite
// outputs (CH1–32 numeric and CH1–32 boolean) — pure module, no DOM imports,
// so test/ioGraph.test.mjs can import it directly in Node.

export const IO_CHANNELS = 32;
export const MIN_HISTORY_CAPACITY = 30;
export const MAX_HISTORY_CAPACITY = 3600;
export const DEFAULT_HISTORY_CAPACITY = 300;

/**
 * Colorblind-friendly palette (Okabe–Ito / Tol inspired) tuned for high
 * contrast on dark VS Code themes.
 *
 * @type {readonly string[]}
 */
export const GRAPH_COLORS = Object.freeze([
  "#56B4E9", // sky blue
  "#E69F00", // amber
  "#00C49A", // mint teal
  "#F0E442", // bright yellow
  "#CC79A7", // reddish purple
  "#FF6B4A", // vermilion
  "#8DA0CB", // periwinkle
  "#A6D854", // lime
  "#E5C494", // warm sand
  "#B3B3B3"  // light gray
]);

/**
 * @typedef {Object} IoSample
 * @property {number} tick
 * @property {Float32Array} numbers  length IO_CHANNELS (32), finite values
 * @property {Uint8Array} booleans   length IO_CHANNELS (32), 0 or 1
 */

/**
 * @typedef {Object} NumericRange
 * @property {number} min
 * @property {number} max
 */

/**
 * @typedef {Object} PlotPoint
 * @property {number} x
 * @property {number} y
 */

/**
 * Clamp a requested history capacity into [MIN_HISTORY_CAPACITY, MAX_HISTORY_CAPACITY].
 *
 * @param {number} capacity
 * @returns {number}
 */
function clampCapacity(capacity) {
  if (typeof capacity !== "number" || Number.isNaN(capacity)) {
    return DEFAULT_HISTORY_CAPACITY;
  }
  if (capacity <= MIN_HISTORY_CAPACITY) return MIN_HISTORY_CAPACITY;
  if (capacity >= MAX_HISTORY_CAPACITY) return MAX_HISTORY_CAPACITY;
  return Math.round(capacity);
}

/**
 * Return a deterministic palette color for a 1-based channel number.
 * Boolean channels are offset by half the palette so numeric CHk and boolean
 * CHk remain visually distinct when plotted together.
 *
 * @param {number} channel 1-based channel number (1..32)
 * @param {boolean} [isBool=false]
 * @returns {string}
 */
export function colorForChannel(channel, isBool = false) {
  const n = GRAPH_COLORS.length;
  const rawIdx = typeof channel === "number" && Number.isFinite(channel)
    ? Math.trunc(channel) - 1
    : 0;
  const offset = isBool ? Math.floor(n / 2) : 0;
  const idx = (((rawIdx + offset) % n) + n) % n;
  return GRAPH_COLORS[idx];
}

/**
 * Fixed-capacity FIFO ring buffer of composite I/O output snapshots.
 */
export class IoHistory {
  /**
   * @param {number} [capacity=DEFAULT_HISTORY_CAPACITY]
   */
  constructor(capacity = DEFAULT_HISTORY_CAPACITY) {
    /** @private @type {number} */
    this._capacity = clampCapacity(capacity);
    /** @private @type {(IoSample | undefined)[]} */
    this._buf = new Array(this._capacity);
    /** @private @type {number} */
    this._head = 0;
    /** @private @type {number} */
    this._count = 0;
    /** @private @type {readonly IoSample[] | null} */
    this._cache = null;
  }

  /** @returns {number} */
  get capacity() {
    return this._capacity;
  }

  /** @returns {number} */
  get length() {
    return this._count;
  }

  /**
   * Append a sample, copying up to IO_CHANNELS numeric and boolean values.
   * Non-finite numbers (including Float32 overflows) are sanitized to 0.
   * Drops the oldest sample when exceeding capacity.
   *
   * @param {number} tick
   * @param {ArrayLike<number> | null | undefined} numbers
   * @param {ArrayLike<boolean | number> | null | undefined} booleans
   */
  push(tick, numbers, booleans) {
    const nums = new Float32Array(IO_CHANNELS);
    const bools = new Uint8Array(IO_CHANNELS);

    if (numbers) {
      const limit = Math.min(IO_CHANNELS, numbers.length);
      for (let i = 0; i < limit; i++) {
        const v = numbers[i];
        if (typeof v === "number" && Number.isFinite(v)) {
          const f = Math.fround(v);
          nums[i] = Number.isFinite(f) ? (f === 0 ? 0 : f) : 0;
        }
      }
    }

    if (booleans) {
      const limit = Math.min(IO_CHANNELS, booleans.length);
      for (let i = 0; i < limit; i++) {
        bools[i] = booleans[i] ? 1 : 0;
      }
    }

    const safeTick = typeof tick === "number" && Number.isFinite(tick) ? tick : 0;
    /** @type {IoSample} */
    const sample = { tick: safeTick, numbers: nums, booleans: bools };

    if (this._count < this._capacity) {
      const idx = (this._head + this._count) % this._capacity;
      this._buf[idx] = sample;
      this._count++;
    } else {
      this._buf[this._head] = sample;
      this._head = (this._head + 1) % this._capacity;
    }
    this._cache = null;
  }

  /**
   * Remove all stored samples.
   */
  clear() {
    this._buf = new Array(this._capacity);
    this._head = 0;
    this._count = 0;
    this._cache = null;
  }

  /**
   * Resize buffer capacity, clamping to [30, 3600] and dropping the oldest
   * samples if the current history exceeds the new capacity.
   *
   * @param {number} capacity
   */
  setCapacity(capacity) {
    const nextCap = clampCapacity(capacity);
    if (nextCap === this._capacity) return;

    const keep = Math.min(this._count, nextCap);
    const skip = this._count - keep;
    /** @type {(IoSample | undefined)[]} */
    const nextBuf = new Array(nextCap);
    for (let i = 0; i < keep; i++) {
      nextBuf[i] = this._buf[(this._head + skip + i) % this._capacity];
    }

    this._buf = nextBuf;
    this._capacity = nextCap;
    this._head = 0;
    this._count = keep;
    this._cache = null;
  }

  /**
   * Return the most recently pushed sample, or null if empty.
   *
   * @returns {IoSample | null}
   */
  latest() {
    if (this._count === 0) return null;
    const idx = (this._head + this._count - 1) % this._capacity;
    return this._buf[idx] ?? null;
  }

  /**
   * Return all stored samples in chronological order (oldest first).
   *
   * @returns {readonly IoSample[]}
   */
  samples() {
    if (this._cache !== null) return this._cache;
    /** @type {IoSample[]} */
    const out = new Array(this._count);
    for (let i = 0; i < this._count; i++) {
      out[i] = /** @type {IoSample} */ (this._buf[(this._head + i) % this._capacity]);
    }
    this._cache = Object.freeze(out);
    return this._cache;
  }

  /**
   * Return sorted 1-based channel numbers that have ever exceeded `eps` in
   * absolute value within the current history.
   *
   * @param {number} [eps=1e-6]
   * @returns {number[]}
   */
  activeNumberChannels(eps = 1e-6) {
    const threshold = typeof eps === "number" && Number.isFinite(eps) && eps >= 0
      ? eps
      : 1e-6;
    /** @type {number[]} */
    const active = [];
    if (this._count === 0) return active;

    for (let ch = 0; ch < IO_CHANNELS; ch++) {
      for (let i = 0; i < this._count; i++) {
        const sample = /** @type {IoSample} */ (this._buf[(this._head + i) % this._capacity]);
        if (Math.abs(sample.numbers[ch]) > threshold) {
          active.push(ch + 1);
          break;
        }
      }
    }
    return active;
  }

  /**
   * Return sorted 1-based channel numbers that have ever been true within
   * the current history.
   *
   * @returns {number[]}
   */
  activeBoolChannels() {
    /** @type {number[]} */
    const active = [];
    if (this._count === 0) return active;

    for (let ch = 0; ch < IO_CHANNELS; ch++) {
      for (let i = 0; i < this._count; i++) {
        const sample = /** @type {IoSample} */ (this._buf[(this._head + i) % this._capacity]);
        if (sample.booleans[ch] !== 0) {
          active.push(ch + 1);
          break;
        }
      }
    }
    return active;
  }
}

/**
 * Compute padded vertical range `{ min, max }` across the given chronological
 * samples and selected 1-based numeric channels.
 *
 * - Empty samples/channels -> `{ min: -1, max: 1 }`
 * - All values equal `v`   -> `{ min: v - 1, max: v + 1 }`
 * - Otherwise              -> pads 5% of span above and below so curves do
 *                             not clip the plot border.
 *
 * @param {readonly IoSample[]} samples
 * @param {readonly number[]} channels 1-based channel numbers (1..32)
 * @returns {NumericRange}
 */
export function computeNumericRange(samples, channels) {
  let rawMin = Infinity;
  let rawMax = -Infinity;

  if (samples && samples.length > 0 && channels && channels.length > 0) {
    /** @type {number[]} */
    const validIndices = [];
    for (let c = 0; c < channels.length; c++) {
      const ch = channels[c];
      if (Number.isInteger(ch) && ch >= 1 && ch <= IO_CHANNELS) {
        validIndices.push(ch - 1);
      }
    }

    if (validIndices.length > 0) {
      for (let i = 0; i < samples.length; i++) {
        const nums = samples[i].numbers;
        for (let c = 0; c < validIndices.length; c++) {
          const v = nums[validIndices[c]];
          if (!Number.isFinite(v)) continue;
          if (v < rawMin) rawMin = v;
          if (v > rawMax) rawMax = v;
        }
      }
    }
  }

  if (!Number.isFinite(rawMin) || !Number.isFinite(rawMax)) {
    return { min: -1, max: 1 };
  }

  if (rawMin === rawMax) {
    return { min: rawMin - 1, max: rawMax + 1 };
  }

  const pad = (rawMax - rawMin) * 0.05;
  return { min: rawMin - pad, max: rawMax + pad };
}

/**
 * Map chronological samples for one 1-based numeric channel into pixel
 * coordinates in `[0, width] x [0, height]` (y = 0 at top, y = height at
 * bottom). Safe when `samples.length <= 1` or `max === min`.
 *
 * @param {readonly IoSample[]} samples
 * @param {number} channel 1-based channel number (1..32)
 * @param {number} width plot width in pixels
 * @param {number} height plot height in pixels
 * @param {number} min y-axis minimum value (maps to y = height)
 * @param {number} max y-axis maximum value (maps to y = 0)
 * @returns {PlotPoint[]}
 */
export function mapSeriesPoints(samples, channel, width, height, min, max) {
  if (!samples || samples.length === 0) return [];
  if (!Number.isInteger(channel) || channel < 1 || channel > IO_CHANNELS) {
    return [];
  }

  const w = typeof width === "number" && Number.isFinite(width) && width > 0 ? width : 0;
  const h = typeof height === "number" && Number.isFinite(height) && height > 0 ? height : 0;
  const chIdx = channel - 1;
  const n = samples.length;
  const span = max - min;
  const validSpan = Number.isFinite(span) && span > 0;

  /** @type {PlotPoint[]} */
  const points = new Array(n);
  for (let i = 0; i < n; i++) {
    const x = n === 1 ? w / 2 : (i / (n - 1)) * w;
    let y;
    if (!validSpan) {
      y = h / 2;
    } else {
      const raw = samples[i].numbers[chIdx];
      const v = Number.isFinite(raw) ? raw : 0;
      const t = (v - min) / span;
      const clamped = t < 0 ? 0 : (t > 1 ? 1 : t);
      y = (1 - clamped) * h;
    }
    points[i] = { x: x === 0 ? 0 : x, y: y === 0 ? 0 : y };
  }
  return points;
}

/**
 * Format a numeric I/O value into a compact readable string
 * (e.g. `0`, `1.234`, `1.23e+5`, `-0.0012`).
 *
 * @param {number} v
 * @returns {string}
 */
export function formatIoValue(v) {
  if (typeof v !== "number" || !Number.isFinite(v)) {
    return String(v);
  }
  if (v === 0) return "0";

  const abs = Math.abs(v);
  if (abs >= 1e5 || abs < 1e-3) {
    return v
      .toExponential(2)
      .replace(/(\.\d*?[1-9])0+(e)/, "$1$2")
      .replace(/\.0+(e)/, "$1");
  }

  const decimals = abs >= 1000 ? 1 : (abs >= 100 ? 2 : (abs >= 1 ? 3 : 4));
  const formatted = v
    .toFixed(decimals)
    .replace(/(\.\d*?[1-9])0+$/, "$1")
    .replace(/\.0+$/, "");
  return formatted === "-0" ? "0" : formatted;
}
