/**
 * Tiled & mipmapped Canvas 2D spectrogram underlay cache and viewport renderer.
 *
 * - Precomputes 256-entry RGBA `Uint32Array` colormap LUTs ("magma", "cyan", "viridis").
 * - Lazily rasterizes horizontal 1024-column tiles (level-0 full resolution + level-1 4x
 *   downsampled mipmap used when `pxPerSec < 20`).
 * - Enforces an LRU tile cap of 24 tiles (< 16 MB total canvas memory).
 */

const TILE_COLS = 1024;
const MIP_FACTOR = 4;
const MIP_THRESHOLD_PX_PER_SEC = 20;
const MAX_CACHED_TILES = 24;

const IS_LITTLE_ENDIAN =
  new Uint8Array(new Uint32Array([0x11223344]).buffer)[0] === 0x44;

function packRgba(r, g, b, a) {
  return IS_LITTLE_ENDIAN
    ? (((a & 0xff) << 24) |
        ((b & 0xff) << 16) |
        ((g & 0xff) << 8) |
        (r & 0xff)) >>>
        0
    : (((r & 0xff) << 24) |
        ((g & 0xff) << 16) |
        ((b & 0xff) << 8) |
        (a & 0xff)) >>>
        0;
}

function buildLutFromStops(stops) {
  const lut = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    const t = i / 255;
    let s0 = stops[0];
    let s1 = stops[stops.length - 1];
    for (let k = 0; k < stops.length - 1; k++) {
      if (t >= stops[k][0] && t <= stops[k + 1][0]) {
        s0 = stops[k];
        s1 = stops[k + 1];
        break;
      }
    }
    const span = s1[0] - s0[0];
    const f = span > 0 ? (t - s0[0]) / span : 0;
    const r = Math.round(s0[1] + (s1[1] - s0[1]) * f);
    const g = Math.round(s0[2] + (s1[2] - s0[2]) * f);
    const b = Math.round(s0[3] + (s1[3] - s0[3]) * f);
    const a = Math.round(s0[4] + (s1[4] - s0[4]) * f);
    lut[i] = packRgba(r, g, b, a);
  }
  return lut;
}

const PALETTES = {
  magma: buildLutFromStops([
    [0.0, 10, 12, 24, 255],
    [0.14, 28, 16, 68, 255],
    [0.32, 79, 18, 123, 255],
    [0.5, 129, 37, 129, 255],
    [0.66, 181, 54, 122, 255],
    [0.8, 229, 80, 100, 255],
    [0.91, 251, 135, 97, 255],
    [1.0, 252, 253, 191, 255],
  ]),
  cyan: buildLutFromStops([
    [0.0, 10, 16, 28, 255],
    [0.2, 12, 42, 74, 255],
    [0.45, 14, 104, 148, 255],
    [0.7, 34, 186, 214, 255],
    [0.88, 125, 232, 248, 255],
    [1.0, 236, 254, 255, 255],
  ]),
  viridis: buildLutFromStops([
    [0.0, 12, 16, 36, 255],
    [0.2, 68, 1, 84, 255],
    [0.4, 59, 82, 139, 255],
    [0.6, 33, 145, 140, 255],
    [0.8, 94, 201, 98, 255],
    [1.0, 253, 231, 37, 255],
  ]),
};

export function getPaletteLut(paletteName = "magma") {
  const key = String(paletteName || "magma").toLowerCase();
  return PALETTES[key] || PALETTES.magma;
}

function createTileCanvas(width, height) {
  if (typeof document !== "undefined" && typeof document.createElement === "function") {
    const c = document.createElement("canvas");
    c.width = width;
    c.height = height;
    return c;
  }
  if (typeof OffscreenCanvas !== "undefined") {
    return new OffscreenCanvas(width, height);
  }
  return null;
}

function releaseTile(tile) {
  if (tile && tile.canvas) {
    try {
      tile.canvas.width = 0;
      tile.canvas.height = 0;
    } catch (_) {
      // Ignore cleanup errors
    }
  }
}

/**
 * Create a lazy LRU tile cache for a computed spectrogram object.
 *
 * @param {{ spec: Uint8Array, frames: number, bins: number, fps: number }} specObj
 * @param {string} [paletteName="magma"] `"magma"` | `"cyan"` | `"viridis"`
 */
export function createSpectrogramTileCache(specObj, paletteName = "magma") {
  const spec = specObj && specObj.spec instanceof Uint8Array ? specObj.spec : new Uint8Array(0);
  const bins = Math.max(1, Number(specObj && specObj.bins) || 96);
  const fps = Math.max(1, Number(specObj && specObj.fps) || 60);
  const frames = Math.max(
    0,
    Number(specObj && specObj.frames) || Math.floor(spec.length / bins)
  );
  const normalizedPalette = PALETTES[String(paletteName || "magma").toLowerCase()]
    ? String(paletteName).toLowerCase()
    : "magma";

  return {
    spec,
    frames,
    bins,
    fps,
    paletteName: normalizedPalette,
    lut: getPaletteLut(normalizedPalette),
    tileCols: TILE_COLS,
    mipFactor: MIP_FACTOR,
    maxTiles: MAX_CACHED_TILES,
    tiles: new Map(), // LRU ordered: oldest first, MRU last
  };
}

/**
 * Switch palette on an existing cache and clear cached tile bitmaps.
 */
export function setSpectrogramPalette(cache, paletteName = "magma") {
  if (!cache) return;
  const key = PALETTES[String(paletteName || "magma").toLowerCase()]
    ? String(paletteName).toLowerCase()
    : "magma";
  if (cache.paletteName === key) return;
  disposeSpectrogramTileCache(cache);
  cache.paletteName = key;
  cache.lut = getPaletteLut(key);
}

/**
 * Free all cached tile canvases immediately.
 */
export function disposeSpectrogramTileCache(cache) {
  if (!cache || !(cache.tiles instanceof Map)) return;
  for (const tile of cache.tiles.values()) {
    releaseTile(tile);
  }
  cache.tiles.clear();
}

function getOrBuildTile(cache, mipLevel, tileIdx) {
  const key = `${mipLevel}:${tileIdx}`;
  const existing = cache.tiles.get(key);
  if (existing) {
    // Refresh LRU recency
    cache.tiles.delete(key);
    cache.tiles.set(key, existing);
    return existing;
  }

  const stride = mipLevel === 1 ? cache.mipFactor : 1;
  const framesPerTile = cache.tileCols * stride;
  const startFrame = tileIdx * framesPerTile;
  const frameSpan = Math.min(framesPerTile, cache.frames - startFrame);
  if (frameSpan <= 0) return null;

  const tileW = Math.max(1, Math.ceil(frameSpan / stride));
  const bins = cache.bins;
  const canvas = createTileCanvas(tileW, bins);
  if (!canvas) return null;

  const tctx = canvas.getContext("2d");
  if (!tctx) return null;

  const imgData = tctx.createImageData(tileW, bins);
  const pixels32 = new Uint32Array(imgData.data.buffer);
  const spec = cache.spec;
  const lut = cache.lut;
  const totalFrames = cache.frames;

  if (stride === 1) {
    for (let x = 0; x < tileW; x++) {
      const frameOff = (startFrame + x) * bins;
      for (let b = 0; b < bins; b++) {
        const y = bins - 1 - b;
        pixels32[y * tileW + x] = lut[spec[frameOff + b]];
      }
    }
  } else {
    // 4x downsampled mipmap using max-pooling to preserve transient vocal/percussive energy
    for (let x = 0; x < tileW; x++) {
      const f0 = startFrame + x * stride;
      const fEnd = Math.min(totalFrames, f0 + stride);
      for (let b = 0; b < bins; b++) {
        let maxVal = 0;
        for (let f = f0; f < fEnd; f++) {
          const v = spec[f * bins + b];
          if (v > maxVal) maxVal = v;
        }
        const y = bins - 1 - b;
        pixels32[y * tileW + x] = lut[maxVal];
      }
    }
  }

  tctx.putImageData(imgData, 0, 0);

  const tile = {
    canvas,
    mipLevel,
    tileIdx,
    startFrame,
    frameSpan,
    width: tileW,
    height: bins,
  };

  cache.tiles.set(key, tile);
  while (cache.tiles.size > cache.maxTiles) {
    const oldestKey = cache.tiles.keys().next().value;
    const oldestTile = cache.tiles.get(oldestKey);
    releaseTile(oldestTile);
    cache.tiles.delete(oldestKey);
  }

  return tile;
}

/**
 * Render the visible timeline spectrogram slice `[scrollLeft, scrollLeft + viewportWidth]`
 * onto a Canvas 2D context.
 *
 * @param {CanvasRenderingContext2D} ctx
 * @param {ReturnType<typeof createSpectrogramTileCache>} cache
 * @param {number} scrollLeft Horizontal scroll offset in CSS pixels
 * @param {number} viewportWidth Visible canvas width in CSS pixels
 * @param {number} height Visible canvas height in CSS pixels
 * @param {number} pxPerSec Timeline zoom scale (pixels per second)
 * @param {number} [opacity=0.85] Spectrogram layer alpha in `[0, 1]`
 */
export function drawSpectrogramViewport(
  ctx,
  cache,
  scrollLeft,
  viewportWidth,
  height,
  pxPerSec,
  opacity = 0.85
) {
  if (
    !ctx ||
    !cache ||
    cache.frames <= 0 ||
    viewportWidth <= 0 ||
    height <= 0 ||
    !(pxPerSec > 0)
  ) {
    return;
  }

  const mipLevel = pxPerSec < MIP_THRESHOLD_PX_PER_SEC ? 1 : 0;
  const stride = mipLevel === 1 ? cache.mipFactor : 1;
  const framesPerTile = cache.tileCols * stride;

  const startSec = Math.max(0, scrollLeft / pxPerSec);
  const endSec = (scrollLeft + viewportWidth) / pxPerSec;
  const startFrame = Math.max(0, Math.floor(startSec * cache.fps));
  const endFrame = Math.min(cache.frames, Math.ceil(endSec * cache.fps));
  if (endFrame <= startFrame) return;

  const firstTile = Math.floor(startFrame / framesPerTile);
  const lastTile = Math.floor((endFrame - 1) / framesPerTile);

  ctx.save();
  ctx.globalAlpha = Math.max(0, Math.min(1, Number.isFinite(opacity) ? opacity : 0.85));
  ctx.imageSmoothingEnabled = true;

  for (let tileIdx = firstTile; tileIdx <= lastTile; tileIdx++) {
    const tile = getOrBuildTile(cache, mipLevel, tileIdx);
    if (!tile) continue;

    const tileEndFrame = tile.startFrame + tile.frameSpan;
    const visStartF = Math.max(tile.startFrame, startFrame);
    const visEndF = Math.min(tileEndFrame, endFrame);
    if (visEndF <= visStartF) continue;

    const sx = (visStartF - tile.startFrame) / stride;
    const sw = (visEndF - visStartF) / stride;
    const dx = (visStartF / cache.fps) * pxPerSec - scrollLeft;
    const dw = ((visEndF - visStartF) / cache.fps) * pxPerSec;

    if (sw > 0 && dw > 0) {
      ctx.drawImage(tile.canvas, sx, 0, sw, cache.bins, dx, 0, dw, height);
    }
  }

  ctx.restore();
}
