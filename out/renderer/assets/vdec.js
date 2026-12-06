/**
 * KaraStudio AI — Frame-Accurate WebCodecs Video Reader with <video> Fallback (Phase 6 / Area 4b)
 *
 * Uses HTTP Range requests (`4 MB` LRU chunk cache) + `Content-Range` (CORS exposed)
 * + `mp4Demux.js` (`parseMp4Moov`) + WebCodecs `VideoDecoder` (`prefer-hardware` -> `no-preference`).
 *
 * Automatically falls back to a hidden `<video>` element (`seekVideo`) whenever:
 * - `VideoDecoder` is unavailable
 * - Container extension is non-MP4/MOV (`.mkv`, `.avi`, `.ts`, `.webm`, `.wmv`, etc.)
 * - `parseMp4Moov` reports fragmented MP4 (`moof`/`mvex`) or unsupported codec/rotation
 * - Hardware/software `VideoDecoder.isConfigSupported` returns false
 */

import { parseMp4Moov, parseBoxHeader } from "./mp4Demux.js";

const CHUNK_SIZE = 4 * 1024 * 1024; // 4 MB
const MAX_LRU_BLOCKS = 6;
const MAX_MOOV_BYTES = 64 * 1024 * 1024; // Safety cap for malformed headers
const NON_MP4_EXT_RE = /\.(mkv|avi|ts|m2ts|mts|webm|wmv|flv|mpg|mpeg|ogv|vob|3gp)$/i;
const MP4_EXT_RE = /\.(mp4|m4v|mov)$/i;

function extractPathHint(mediaUrl, opts) {
  if (opts?.filePath) return String(opts.filePath);
  try {
    const u = new URL(mediaUrl, typeof location !== "undefined" ? location.href : "http://127.0.0.1");
    const qPath = u.searchParams.get("path");
    if (qPath) return qPath;
    return u.pathname;
  } catch {
    return String(mediaUrl || "");
  }
}

async function fetchRange(url, start, endExclusive, signal) {
  const endInclusive = Math.max(start, endExclusive - 1);
  const res = await fetch(url, {
    headers: { Range: `bytes=${start}-${endInclusive}` },
    signal
  });
  if (res.status !== 206 && res.status !== 200) {
    throw new Error(`HTTP Range fetch failed (${res.status})`);
  }
  const contentRange = res.headers.get("content-range") || "";
  const totalFromRange = Number((contentRange.split("/")[1] || "").trim()) || 0;
  let buf = new Uint8Array(await res.arrayBuffer());
  const total = totalFromRange || (res.status === 200 ? buf.length : 0);
  if (res.status === 200) {
    buf = buf.subarray(start, Math.min(buf.length, endExclusive));
  }
  return { buf, total };
}

class LruRangeReader {
  constructor(url, signal) {
    this.url = url;
    this.signal = signal;
    this.blocks = new Map(); // blockIdx -> Promise<Uint8Array>
  }

  getBlock(blockIdx) {
    let promise = this.blocks.get(blockIdx);
    if (promise) {
      // Refresh LRU position
      this.blocks.delete(blockIdx);
      this.blocks.set(blockIdx, promise);
      return promise;
    }
    const start = blockIdx * CHUNK_SIZE;
    const end = (blockIdx + 1) * CHUNK_SIZE;
    promise = fetchRange(this.url, start, end, this.signal)
      .then((r) => r.buf)
      .catch((err) => {
        this.blocks.delete(blockIdx);
        throw err;
      });
    this.blocks.set(blockIdx, promise);
    while (this.blocks.size > MAX_LRU_BLOCKS) {
      const oldestKey = this.blocks.keys().next().value;
      this.blocks.delete(oldestKey);
    }
    return promise;
  }

  async read(offset, length) {
    if (length <= 0) return new Uint8Array(0);
    const b0 = Math.floor(offset / CHUNK_SIZE);
    const b1 = Math.floor((offset + length - 1) / CHUNK_SIZE);
    if (b0 === b1) {
      const block = await this.getBlock(b0);
      const localOff = offset - b0 * CHUNK_SIZE;
      return block.subarray(localOff, localOff + length);
    }
    const out = new Uint8Array(length);
    let written = 0;
    for (let b = b0; b <= b1; b++) {
      const block = await this.getBlock(b);
      const sliceStart = Math.max(0, offset - b * CHUNK_SIZE);
      const sliceEnd = Math.min(block.length, offset + length - b * CHUNK_SIZE);
      if (sliceEnd > sliceStart) {
        out.set(block.subarray(sliceStart, sliceEnd), written);
        written += sliceEnd - sliceStart;
      }
    }
    return written === length ? out : out.subarray(0, written);
  }

  clear() {
    this.blocks.clear();
  }
}

async function locateAndParseMp4Moov(mediaUrl, signal) {
  let pos = 0;
  let totalSize = Infinity;
  let moovSpan = null;
  let hasFtyp = false;

  for (let step = 0; step < 64 && pos < totalSize; step++) {
    const { buf, total } = await fetchRange(mediaUrl, pos, pos + 16, signal);
    if (total > 0) totalSize = total;
    if (buf.length < 8) break;

    const size32 = ((buf[0] << 24) | (buf[1] << 16) | (buf[2] << 8) | buf[3]) >>> 0;
    const type = String.fromCharCode(buf[4], buf[5], buf[6], buf[7]);
    let boxSize = size32;
    if (size32 === 1 && buf.length >= 16) {
      const hi = ((buf[8] << 24) | (buf[9] << 16) | (buf[10] << 8) | buf[11]) >>> 0;
      const lo = ((buf[12] << 24) | (buf[13] << 16) | (buf[14] << 8) | buf[15]) >>> 0;
      boxSize = hi * 4294967296 + lo;
    } else if (size32 === 0 && Number.isFinite(totalSize)) {
      boxSize = totalSize - pos;
    }
    if (boxSize < 8) break;

    if (type === "moof") {
      // Fragmented MP4 detected -> fall back to <video>
      return null;
    }
    if (type === "ftyp") hasFtyp = true;
    if (type === "moov") {
      moovSpan = [pos, boxSize];
      break;
    }
    pos += boxSize;
  }

  if (!moovSpan || moovSpan[1] > MAX_MOOV_BYTES) return null;
  if (!hasFtyp && moovSpan[0] === 0) {
    // Still attempt parse if moov was found cleanly
  }

  const [moovOffset, moovSize] = moovSpan;
  const { buf: moovBuf } = await fetchRange(mediaUrl, moovOffset, moovOffset + moovSize, signal);
  const headerCheck = parseBoxHeader(moovBuf, 0, moovBuf.length);
  if (!headerCheck || headerCheck.type !== "moov") return null;

  const parsed = parseMp4Moov(moovBuf, moovOffset);
  if (!parsed || parsed.isFragmented || !parsed.videoTrack) return null;
  return parsed.videoTrack;
}

class WebCodecsReaderImpl {
  constructor(mediaUrl, videoTrack, decoderConfig, signal) {
    this.url = mediaUrl;
    this.track = videoTrack;
    this.cfg = decoderConfig;
    this.hwAccelerated = decoderConfig.hardwareAcceleration === "prefer-hardware";
    this.reader = new LruRangeReader(mediaUrl, signal);
    this.dec = null;
    this.queue = [];
    this.cur = null;
    this.nextIdx = 0;
    this.lastT = null;
    this.eof = false;
    this.flushing = false;
    this.err = null;
    this.waiter = null;
    this.closed = false;

    this.keys = [];
    for (let i = 0; i < videoTrack.samples.length; i++) {
      if (videoTrack.samples[i].isKey) this.keys.push(i);
    }
    if (!this.keys.length || this.keys[0] !== 0) {
      this.keys.unshift(0);
    }
  }

  dropFrames() {
    for (const f of this.queue) {
      try {
        f.close();
      } catch {
        // ignore
      }
    }
    this.queue = [];
    if (this.cur) {
      try {
        this.cur.close();
      } catch {
        // ignore
      }
      this.cur = null;
    }
  }

  wake() {
    const fn = this.waiter;
    this.waiter = null;
    if (fn) fn();
  }

  waitOutput() {
    return new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (this.waiter === finish) this.waiter = null;
        resolve();
      };
      const timer = setTimeout(finish, 250);
      this.waiter = finish;
    });
  }

  findKeyIndexBefore(tSec) {
    let best = 0;
    const samples = this.track.samples;
    for (let i = 0; i < this.keys.length; i++) {
      const kIdx = this.keys[i];
      if (samples[kIdx].pts <= tSec + 0.001) {
        best = kIdx;
      } else {
        break;
      }
    }
    return best;
  }

  reset(tSec) {
    this.dropFrames();
    if (this.dec && this.dec.state !== "closed") {
      try {
        this.dec.close();
      } catch {
        // ignore
      }
    }
    this.eof = false;
    this.flushing = false;
    this.err = null;
    this.dec = new VideoDecoder({
      output: (frame) => {
        if (this.closed) {
          try {
            frame.close();
          } catch {
            // ignore
          }
          return;
        }
        this.queue.push(frame);
        this.wake();
      },
      error: (e) => {
        this.err = e instanceof Error ? e : new Error(String(e));
        this.wake();
      }
    });
    this.dec.configure(this.cfg);
    this.nextIdx = this.findKeyIndexBefore(tSec);
  }

  async feed() {
    const samples = this.track.samples;
    while (this.nextIdx < samples.length && this.dec && this.dec.decodeQueueSize < 6) {
      const s = samples[this.nextIdx++];
      const data = await this.reader.read(s.offset, s.size);
      if (this.closed || !this.dec || this.dec.state === "closed") return;
      this.dec.decode(
        new EncodedVideoChunk({
          type: s.isKey ? "key" : "delta",
          timestamp: Math.round(s.pts * 1e6),
          duration: Math.max(1, Math.round(s.duration * 1e6)),
          data
        })
      );
    }
  }

  async getFrameAt(tSec) {
    if (this.closed) return null;
    const target = Math.max(0, Number(tSec) || 0);
    if (!this.dec || (this.lastT !== null && target < this.lastT - 0.0001)) {
      this.reset(target);
    } else if (this.cur && target > this.cur.timestamp / 1e6 + 3.0) {
      const jumpKey = this.findKeyIndexBefore(target);
      if (jumpKey > this.nextIdx) {
        this.reset(target);
      }
    }
    this.lastT = target;

    for (let guard = 0; guard < 20000; guard++) {
      if (this.err) throw this.err;
      if (this.closed) return null;

      if (this.queue.length > 1) {
        this.queue.sort((a, b) => a.timestamp - b.timestamp);
      }
      while (this.queue.length && this.queue[0].timestamp / 1e6 <= target + 0.001) {
        if (this.cur) {
          try {
            this.cur.close();
          } catch {
            // ignore
          }
        }
        this.cur = this.queue.shift();
      }

      if (this.cur && (this.queue.length > 0 || this.eof)) {
        return this.cur;
      }
      if (!this.cur && this.queue.length > 0) {
        this.cur = this.queue.shift();
        return this.cur;
      }
      if (this.eof) {
        return this.cur || null;
      }

      if (this.nextIdx < this.track.samples.length) {
        await this.feed();
        if (this.dec && this.dec.decodeQueueSize > 0) {
          await this.waitOutput();
        }
      } else if (!this.flushing) {
        this.flushing = true;
        await this.dec.flush();
        this.eof = true;
      } else {
        await this.waitOutput();
      }
    }
    return this.cur || null;
  }

  close() {
    this.closed = true;
    this.wake();
    this.dropFrames();
    if (this.dec && this.dec.state !== "closed") {
      try {
        this.dec.close();
      } catch {
        // ignore
      }
    }
    this.dec = null;
    this.reader.clear();
  }
}

/**
 * Seek an HTMLVideoElement accurately to `tSec` and wait for decoded frame readiness.
 */
export function seekVideo(videoEl, tSec, timeoutMs = 4000) {
  if (!videoEl) return Promise.resolve(null);
  const dur = Number.isFinite(videoEl.duration) && videoEl.duration > 0 ? videoEl.duration : Infinity;
  const clamped = Math.max(0, Math.min(tSec, Math.max(0, dur - 0.03)));

  if (Math.abs((videoEl.currentTime || 0) - clamped) < 0.002 && videoEl.readyState >= 2) {
    return Promise.resolve(videoEl);
  }

  return new Promise((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      videoEl.removeEventListener("seeked", onSeeked);
      videoEl.removeEventListener("error", done);
      resolve(videoEl);
    };
    const onSeeked = () => {
      if (typeof videoEl.requestVideoFrameCallback === "function") {
        let cbDone = false;
        const t2 = setTimeout(() => {
          if (!cbDone) {
            cbDone = true;
            done();
          }
        }, 120);
        try {
          videoEl.requestVideoFrameCallback(() => {
            if (!cbDone) {
              cbDone = true;
              clearTimeout(t2);
              done();
            }
          });
        } catch {
          clearTimeout(t2);
          done();
        }
      } else {
        done();
      }
    };
    const timer = setTimeout(done, timeoutMs);
    videoEl.addEventListener("seeked", onSeeked, { once: true });
    videoEl.addEventListener("error", done, { once: true });
    try {
      videoEl.currentTime = clamped;
    } catch {
      done();
    }
  });
}

async function openVideoElementFallback(mediaUrl, timeoutMs = 15000) {
  if (typeof document === "undefined") {
    throw new Error("Video element fallback requires a browser DOM environment");
  }
  const el = document.createElement("video");
  el.muted = true;
  el.playsInline = true;
  el.preload = "auto";
  el.crossOrigin = "anonymous";
  el.src = mediaUrl;

  await new Promise((resolve, reject) => {
    let done = false;
    const finish = (err) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      el.removeEventListener("loadedmetadata", onMeta);
      el.removeEventListener("error", onErr);
      if (err) reject(err);
      else resolve();
    };
    const onMeta = () => finish();
    const onErr = () => finish(new Error(`Failed to load fallback <video>: ${mediaUrl}`));
    const timer = setTimeout(() => finish(new Error("Timed out loading fallback <video> metadata")), timeoutMs);
    el.addEventListener("loadedmetadata", onMeta, { once: true });
    el.addEventListener("error", onErr, { once: true });
    try {
      el.load();
    } catch (e) {
      finish(e);
    }
  });

  // Prime first frame
  await seekVideo(el, 0);

  let closed = false;
  return {
    ready: true,
    width: el.videoWidth || 1920,
    height: el.videoHeight || 1080,
    duration: Number.isFinite(el.duration) ? el.duration : 0,
    mode: "video-element",
    hwAccelerated: false,
    async getFrameAt(tSec) {
      if (closed) return null;
      await seekVideo(el, Math.max(0, Number(tSec) || 0));
      return el;
    },
    close() {
      if (closed) return;
      closed = true;
      try {
        el.pause();
        el.removeAttribute("src");
        el.load();
      } catch {
        // ignore
      }
    }
  };
}

/**
 * Create a frame-accurate video frame reader for export.
 * Tries WebCodecs `VideoDecoder` + Range-based ISO-BMFF demux first for non-fragmented MP4/MOV,
 * transparently falling back to a hidden `<video>` element otherwise.
 *
 * @param {string} mediaUrl
 * @param {object} [opts]
 * @returns {Promise<{ ready: boolean, width: number, height: number, duration: number, mode: "webcodecs" | "video-element", hwAccelerated: boolean, getFrameAt: (tSec: number) => Promise<any>, close: () => void }>}
 */
export async function createVideoFrameReader(mediaUrl, opts = {}) {
  const pathHint = extractPathHint(mediaUrl, opts);
  const canTryWebCodecs =
    opts.forceVideoElement !== true &&
    typeof VideoDecoder !== "undefined" &&
    typeof EncodedVideoChunk !== "undefined" &&
    !NON_MP4_EXT_RE.test(pathHint) &&
    (MP4_EXT_RE.test(pathHint) || !/\.[a-z0-9]{2,5}$/i.test(pathHint));

  if (canTryWebCodecs) {
    try {
      const track = await locateAndParseMp4Moov(mediaUrl, opts.signal);
      if (track && track.samples.length > 0) {
        const baseCfg = {
          codec: track.codec,
          codedWidth: track.codedWidth,
          codedHeight: track.codedHeight
        };
        if (track.description && track.description.byteLength > 0) {
          baseCfg.description = track.description;
        }
        let chosenCfg = null;
        for (const hwMode of ["prefer-hardware", "no-preference"]) {
          const cand = { ...baseCfg, hardwareAcceleration: hwMode };
          try {
            const support = await VideoDecoder.isConfigSupported(cand);
            if (support && support.supported) {
              chosenCfg = cand;
              break;
            }
          } catch {
            // Try next acceleration mode
          }
        }
        if (chosenCfg) {
          const impl = new WebCodecsReaderImpl(mediaUrl, track, chosenCfg, opts.signal);
          let fallbackReader = null;
          return {
            ready: true,
            width: track.codedWidth,
            height: track.codedHeight,
            duration: track.durationSec,
            mode: "webcodecs",
            hwAccelerated: impl.hwAccelerated,
            async getFrameAt(tSec) {
              if (fallbackReader) return fallbackReader.getFrameAt(tSec);
              try {
                return await impl.getFrameAt(tSec);
              } catch {
                // Mid-stream decode error: seamlessly switch to <video> fallback
                impl.close();
                fallbackReader = await openVideoElementFallback(mediaUrl);
                return fallbackReader.getFrameAt(tSec);
              }
            },
            close() {
              impl.close();
              if (fallbackReader) {
                fallbackReader.close();
                fallbackReader = null;
              }
            }
          };
        }
      }
    } catch {
      // Fall through cleanly to <video> fallback
    }
  }

  return openVideoElementFallback(mediaUrl);
}
