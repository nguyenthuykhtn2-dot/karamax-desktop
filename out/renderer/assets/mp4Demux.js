/**
 * KaraStudio AI — Pure-ESM ISO-BMFF (MP4 / MOV) Moov Demuxer (Phase 6 / Area 4b)
 *
 * ZERO DOM, React, Electron, or Node built-in imports so this module can be
 * imported directly by both Chromium WebCodecs (`vdec.js`) and headless `node --test`.
 *
 * Supports non-fragmented MP4/MOV (`ftyp`/`moov`/`trak`/`mdia`/`minf`/`stbl`/
 * `stsd`/`stts`/`ctts`/`stss`/`stsc`/`stsz`/`stco`/`co64` + `mvhd`/`tkhd`/`edts`/`elst`).
 * Detects fragmented MP4 (`moof` / `mvex`) and reports `{ isFragmented: true, videoTrack: null }`.
 */

function toUint8Array(input) {
  if (!input) return null;
  if (input instanceof Uint8Array) return input;
  if (ArrayBuffer.isView(input)) {
    return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  }
  if (input instanceof ArrayBuffer) {
    return new Uint8Array(input);
  }
  return null;
}

function readU16(bytes, pos) {
  return ((bytes[pos] << 8) | bytes[pos + 1]) >>> 0;
}

function readU32(bytes, pos) {
  return (
    ((bytes[pos] << 24) | (bytes[pos + 1] << 16) | (bytes[pos + 2] << 8) | bytes[pos + 3]) >>> 0
  );
}

function readI32(bytes, pos) {
  return (bytes[pos] << 24) | (bytes[pos + 1] << 16) | (bytes[pos + 2] << 8) | bytes[pos + 3];
}

function readU64(bytes, pos) {
  const hi = readU32(bytes, pos);
  const lo = readU32(bytes, pos + 4);
  return hi * 4294967296 + lo;
}

function readI64(bytes, pos) {
  const hi = readI32(bytes, pos);
  const lo = readU32(bytes, pos + 4);
  return hi * 4294967296 + lo;
}

function readFourCC(bytes, pos) {
  return String.fromCharCode(bytes[pos], bytes[pos + 1], bytes[pos + 2], bytes[pos + 3]);
}

function hex2(n) {
  return (n & 0xff).toString(16).padStart(2, "0");
}

function pad2(n) {
  return String(n).padStart(2, "0");
}

/**
 * Parse a single ISO-BMFF box header at `offset` within `[0, end)`.
 * Returns `{ type, size, headerSize, start, dataStart, end }` or `null`.
 */
export function parseBoxHeader(bytes, offset, end = bytes.length) {
  if (offset < 0 || offset + 8 > end) return null;
  let size = readU32(bytes, offset);
  const type = readFourCC(bytes, offset + 4);
  let headerSize = 8;
  if (size === 1) {
    if (offset + 16 > end) return null;
    size = readU64(bytes, offset + 8);
    headerSize = 16;
  } else if (size === 0) {
    size = end - offset;
  }
  if (size < headerSize || offset + size > end) return null;
  return {
    type,
    size,
    headerSize,
    start: offset,
    dataStart: offset + headerSize,
    end: offset + size
  };
}

/**
 * Iterate direct child boxes inside `[start, end)`.
 */
export function listChildBoxes(bytes, start, end) {
  const boxes = [];
  let pos = start;
  while (pos + 8 <= end) {
    const box = parseBoxHeader(bytes, pos, end);
    if (!box) break;
    boxes.push(box);
    if (box.end <= pos) break;
    pos = box.end;
  }
  return boxes;
}

function findChildBox(bytes, start, end, type) {
  let pos = start;
  while (pos + 8 <= end) {
    const box = parseBoxHeader(bytes, pos, end);
    if (!box) break;
    if (box.type === type) return box;
    if (box.end <= pos) break;
    pos = box.end;
  }
  return null;
}

function parseMvhd(bytes, box) {
  const p = box.dataStart;
  if (p + 20 > box.end) return { timescale: 1000, duration: 0 };
  const version = bytes[p];
  if (version === 1) {
    if (p + 32 > box.end) return { timescale: 1000, duration: 0 };
    return {
      timescale: readU32(bytes, p + 20) || 1000,
      duration: readU64(bytes, p + 24)
    };
  }
  return {
    timescale: readU32(bytes, p + 12) || 1000,
    duration: readU32(bytes, p + 16)
  };
}

function parseTkhd(bytes, box) {
  const p = box.dataStart;
  if (p + 84 > box.end) return null;
  const version = bytes[p];
  const matrixOff = version === 1 ? p + 52 : p + 40;
  if (matrixOff + 44 > box.end) return null;
  const matrix = [];
  for (let i = 0; i < 9; i++) {
    matrix.push(readI32(bytes, matrixOff + i * 4));
  }
  const width = readU32(bytes, matrixOff + 36) / 65536;
  const height = readU32(bytes, matrixOff + 40) / 65536;
  const isIdentityMatrix =
    matrix[0] === 0x10000 &&
    matrix[1] === 0 &&
    matrix[3] === 0 &&
    matrix[4] === 0x10000;
  return { matrix, isIdentityMatrix, width, height };
}

function parseElst(bytes, box, movieTimescale) {
  const p = box.dataStart;
  if (p + 8 > box.end) return { mediaTimeOffset: 0, emptyEditSec: 0 };
  const version = bytes[p];
  const entryCount = readU32(bytes, p + 4);
  let pos = p + 8;
  let mediaTimeOffset = 0;
  let emptyEditSec = 0;
  const mTs = movieTimescale || 1000;

  for (let i = 0; i < entryCount; i++) {
    let segDur;
    let mediaTime;
    if (version === 1) {
      if (pos + 20 > box.end) break;
      segDur = readU64(bytes, pos);
      mediaTime = readI64(bytes, pos + 8);
      pos += 20;
    } else {
      if (pos + 12 > box.end) break;
      segDur = readU32(bytes, pos);
      mediaTime = readI32(bytes, pos + 4);
      pos += 12;
    }
    if (mediaTime === -1) {
      emptyEditSec += segDur / mTs;
    } else {
      mediaTimeOffset = mediaTime;
      break;
    }
  }
  return { mediaTimeOffset, emptyEditSec };
}

function parseMdhd(bytes, box) {
  const p = box.dataStart;
  if (p + 20 > box.end) return null;
  const version = bytes[p];
  if (version === 1) {
    if (p + 32 > box.end) return null;
    return {
      timescale: readU32(bytes, p + 20),
      duration: readU64(bytes, p + 24)
    };
  }
  return {
    timescale: readU32(bytes, p + 12),
    duration: readU32(bytes, p + 16)
  };
}

function parseHdlr(bytes, box) {
  const p = box.dataStart;
  if (p + 12 > box.end) return "";
  return readFourCC(bytes, p + 8);
}

function reverseBits32(v) {
  let out = 0;
  for (let i = 0; i < 32; i++) {
    out = (out << 1) | ((v >>> i) & 1);
  }
  return out >>> 0;
}

function buildHevcCodecString(sampleType, hvccBytes) {
  if (!hvccBytes || hvccBytes.length < 13) return `${sampleType}.1.6.L93.B0`;
  const b1 = hvccBytes[1];
  const profileSpace = (b1 >> 6) & 0x3;
  const tierFlag = (b1 >> 5) & 0x1;
  const profileIdc = b1 & 0x1f;
  const compatRaw = readU32(hvccBytes, 2);
  const compatHex = reverseBits32(compatRaw).toString(16).toUpperCase();
  const levelIdc = hvccBytes[12];
  const spacePrefix = ["", "A", "B", "C"][profileSpace] || "";
  const tierChar = tierFlag ? "H" : "L";

  const constraints = [];
  for (let i = 6; i < 12; i++) constraints.push(hvccBytes[i]);
  let lastNonZero = constraints.length - 1;
  while (lastNonZero > 0 && constraints[lastNonZero] === 0) lastNonZero--;
  const constraintStr = constraints
    .slice(0, lastNonZero + 1)
    .map((b) => b.toString(16).toUpperCase())
    .join(".");

  return `${sampleType}.${spacePrefix}${profileIdc}.${compatHex}.${tierChar}${levelIdc}.${constraintStr}`;
}

function buildVp9CodecString(vpccBytes) {
  if (!vpccBytes || vpccBytes.length < 7) return "vp09.00.10.08";
  // FullBox: 4 bytes version/flags then profile(1), level(1), bitDepth(4 bits)
  const off = vpccBytes.length >= 12 ? 4 : 0;
  const profile = vpccBytes[off] ?? 0;
  const level = vpccBytes[off + 1] ?? 10;
  const bitDepth = ((vpccBytes[off + 2] ?? 0x80) >> 4) & 0x0f;
  return `vp09.${pad2(profile)}.${pad2(level)}.${pad2(bitDepth || 8)}`;
}

function buildAv1CodecString(av1cBytes) {
  if (!av1cBytes || av1cBytes.length < 4) return "av01.0.04M.08";
  const seqProfile = (av1cBytes[1] >> 5) & 0x07;
  const seqLevelIdx0 = av1cBytes[1] & 0x1f;
  const seqTier0 = (av1cBytes[2] >> 7) & 0x01;
  const highBitdepth = (av1cBytes[2] >> 6) & 0x01;
  const twelveBit = (av1cBytes[2] >> 5) & 0x01;
  const bitDepth = highBitdepth ? (twelveBit ? 12 : 10) : 8;
  return `av01.${seqProfile}.${pad2(seqLevelIdx0)}${seqTier0 ? "H" : "M"}.${pad2(bitDepth)}`;
}

function parseStsdVideo(bytes, box) {
  const p = box.dataStart;
  if (p + 8 > box.end) return null;
  const entryCount = readU32(bytes, p + 4);
  let pos = p + 8;

  for (let i = 0; i < entryCount; i++) {
    const entry = parseBoxHeader(bytes, pos, box.end);
    if (!entry) break;
    pos = entry.end;

    const sampleType = entry.type;
    // VisualSampleEntry fixed header is 78 bytes after box header
    if (entry.dataStart + 78 > entry.end) continue;
    const codedWidth = readU16(bytes, entry.dataStart + 24);
    const codedHeight = readU16(bytes, entry.dataStart + 26);

    const subBoxes = listChildBoxes(bytes, entry.dataStart + 78, entry.end);
    for (const sub of subBoxes) {
      if (sub.type === "avcC" && (sampleType === "avc1" || sampleType === "avc3")) {
        const desc = bytes.slice(sub.dataStart, sub.end);
        const codec =
          desc.length >= 4
            ? `avc1.${hex2(desc[1])}${hex2(desc[2])}${hex2(desc[3])}`
            : "avc1.64002a";
        return { codec, codedWidth, codedHeight, description: desc };
      }
      if (sub.type === "hvcC" && (sampleType === "hvc1" || sampleType === "hev1")) {
        const desc = bytes.slice(sub.dataStart, sub.end);
        return {
          codec: buildHevcCodecString(sampleType, desc),
          codedWidth,
          codedHeight,
          description: desc
        };
      }
      if (sub.type === "vpcC" && (sampleType === "vp09" || sampleType === "vp08")) {
        const desc = bytes.slice(sub.dataStart, sub.end);
        return {
          codec: sampleType === "vp08" ? "vp8" : buildVp9CodecString(desc),
          codedWidth,
          codedHeight,
          description: desc
        };
      }
      if (sub.type === "av1C" && sampleType === "av01") {
        const desc = bytes.slice(sub.dataStart, sub.end);
        return {
          codec: buildAv1CodecString(desc),
          codedWidth,
          codedHeight,
          description: desc
        };
      }
    }
  }
  return null;
}

function parseStts(bytes, box) {
  const p = box.dataStart;
  if (p + 8 > box.end) return [];
  const count = readU32(bytes, p + 4);
  const out = [];
  let pos = p + 8;
  for (let i = 0; i < count && pos + 8 <= box.end; i++, pos += 8) {
    out.push({
      sampleCount: readU32(bytes, pos),
      sampleDelta: readU32(bytes, pos + 4)
    });
  }
  return out;
}

function parseCtts(bytes, box) {
  const p = box.dataStart;
  if (p + 8 > box.end) return [];
  const version = bytes[p];
  const count = readU32(bytes, p + 4);
  const out = [];
  let pos = p + 8;
  for (let i = 0; i < count && pos + 8 <= box.end; i++, pos += 8) {
    out.push({
      sampleCount: readU32(bytes, pos),
      sampleOffset: version === 1 ? readI32(bytes, pos + 4) : readU32(bytes, pos + 4)
    });
  }
  return out;
}

function parseStss(bytes, box) {
  const p = box.dataStart;
  if (p + 8 > box.end) return null;
  const count = readU32(bytes, p + 4);
  const syncSet = new Set();
  let pos = p + 8;
  for (let i = 0; i < count && pos + 4 <= box.end; i++, pos += 4) {
    syncSet.add(readU32(bytes, pos)); // 1-based sample index
  }
  return syncSet;
}

function parseStsc(bytes, box) {
  const p = box.dataStart;
  if (p + 8 > box.end) return [];
  const count = readU32(bytes, p + 4);
  const out = [];
  let pos = p + 8;
  for (let i = 0; i < count && pos + 12 <= box.end; i++, pos += 12) {
    out.push({
      firstChunk: readU32(bytes, pos),
      samplesPerChunk: readU32(bytes, pos + 4),
      sampleDescIdx: readU32(bytes, pos + 8)
    });
  }
  return out;
}

function parseStsz(bytes, box) {
  const p = box.dataStart;
  if (p + 12 > box.end) return null;
  const uniformSize = readU32(bytes, p + 4);
  const sampleCount = readU32(bytes, p + 8);
  if (uniformSize > 0) {
    return { uniformSize, sampleCount, sizes: null };
  }
  const sizes = new Uint32Array(sampleCount);
  let pos = p + 12;
  for (let i = 0; i < sampleCount && pos + 4 <= box.end; i++, pos += 4) {
    sizes[i] = readU32(bytes, pos);
  }
  return { uniformSize: 0, sampleCount, sizes };
}

function parseStco(bytes, box, is64) {
  const p = box.dataStart;
  if (p + 8 > box.end) return [];
  const count = readU32(bytes, p + 4);
  const offsets = new Array(count);
  let pos = p + 8;
  const step = is64 ? 8 : 4;
  for (let i = 0; i < count && pos + step <= box.end; i++, pos += step) {
    offsets[i] = is64 ? readU64(bytes, pos) : readU32(bytes, pos);
  }
  return offsets;
}

function parseVideoTrack(bytes, trakBox, movieTimescale) {
  const tkhdBox = findChildBox(bytes, trakBox.dataStart, trakBox.end, "tkhd");
  const tkhd = tkhdBox ? parseTkhd(bytes, tkhdBox) : null;
  if (tkhd && !tkhd.isIdentityMatrix) {
    // Rotated/flipped display matrix -> let caller fall back to <video> so orientation is respected
    return null;
  }

  const mdiaBox = findChildBox(bytes, trakBox.dataStart, trakBox.end, "mdia");
  if (!mdiaBox) return null;
  const hdlrBox = findChildBox(bytes, mdiaBox.dataStart, mdiaBox.end, "hdlr");
  if (!hdlrBox || parseHdlr(bytes, hdlrBox) !== "vide") return null;

  const mdhdBox = findChildBox(bytes, mdiaBox.dataStart, mdiaBox.end, "mdhd");
  const mdhd = mdhdBox ? parseMdhd(bytes, mdhdBox) : null;
  const timescale = mdhd?.timescale || 0;
  if (!timescale) return null;

  const minfBox = findChildBox(bytes, mdiaBox.dataStart, mdiaBox.end, "minf");
  if (!minfBox) return null;
  const stblBox = findChildBox(bytes, minfBox.dataStart, minfBox.end, "stbl");
  if (!stblBox) return null;

  const stsdBox = findChildBox(bytes, stblBox.dataStart, stblBox.end, "stsd");
  const stsd = stsdBox ? parseStsdVideo(bytes, stsdBox) : null;
  if (!stsd) return null;

  const sttsBox = findChildBox(bytes, stblBox.dataStart, stblBox.end, "stts");
  const stscBox = findChildBox(bytes, stblBox.dataStart, stblBox.end, "stsc");
  const stszBox = findChildBox(bytes, stblBox.dataStart, stblBox.end, "stsz");
  const stcoBox = findChildBox(bytes, stblBox.dataStart, stblBox.end, "stco");
  const co64Box = stcoBox ? null : findChildBox(bytes, stblBox.dataStart, stblBox.end, "co64");
  if (!sttsBox || !stscBox || !stszBox || (!stcoBox && !co64Box)) return null;

  const stts = parseStts(bytes, sttsBox);
  const stsc = parseStsc(bytes, stscBox);
  const stsz = parseStsz(bytes, stszBox);
  const chunkOffsets = stcoBox ? parseStco(bytes, stcoBox, false) : parseStco(bytes, co64Box, true);
  if (!stsz || stsz.sampleCount === 0 || !chunkOffsets.length || !stsc.length) return null;

  const cttsBox = findChildBox(bytes, stblBox.dataStart, stblBox.end, "ctts");
  const ctts = cttsBox ? parseCtts(bytes, cttsBox) : null;
  const stssBox = findChildBox(bytes, stblBox.dataStart, stblBox.end, "stss");
  const syncSet = stssBox ? parseStss(bytes, stssBox) : null;

  const edtsBox = findChildBox(bytes, trakBox.dataStart, trakBox.end, "edts");
  const elstBox = edtsBox ? findChildBox(bytes, edtsBox.dataStart, edtsBox.end, "elst") : null;
  const elst = elstBox ? parseElst(bytes, elstBox, movieTimescale) : { mediaTimeOffset: 0, emptyEditSec: 0 };

  const sampleCount = stsz.sampleCount;
  const dtsArr = new Float64Array(sampleCount);
  const durArr = new Float64Array(sampleCount);
  let sIdx = 0;
  let curDts = 0;
  for (let i = 0; i < stts.length && sIdx < sampleCount; i++) {
    const cnt = stts[i].sampleCount;
    const delta = stts[i].sampleDelta;
    for (let k = 0; k < cnt && sIdx < sampleCount; k++) {
      dtsArr[sIdx] = curDts;
      durArr[sIdx] = delta;
      curDts += delta;
      sIdx++;
    }
  }

  const ctoArr = new Float64Array(sampleCount);
  if (ctts && ctts.length > 0) {
    let cIdx = 0;
    for (let i = 0; i < ctts.length && cIdx < sampleCount; i++) {
      const cnt = ctts[i].sampleCount;
      const off = ctts[i].sampleOffset;
      for (let k = 0; k < cnt && cIdx < sampleCount; k++) {
        ctoArr[cIdx++] = off;
      }
    }
  }

  // Expand chunk offsets via stsc
  const offsets = new Float64Array(sampleCount);
  const sizes = new Uint32Array(sampleCount);
  let curSample = 0;
  const totalChunks = chunkOffsets.length;
  for (let scIdx = 0; scIdx < stsc.length && curSample < sampleCount; scIdx++) {
    const firstChunk = Math.max(1, stsc[scIdx].firstChunk);
    const nextFirstChunk = scIdx + 1 < stsc.length ? stsc[scIdx + 1].firstChunk : totalChunks + 1;
    const spc = stsc[scIdx].samplesPerChunk;
    for (let chunkOneBased = firstChunk; chunkOneBased < nextFirstChunk && chunkOneBased <= totalChunks && curSample < sampleCount; chunkOneBased++) {
      let byteOff = chunkOffsets[chunkOneBased - 1];
      for (let j = 0; j < spc && curSample < sampleCount; j++) {
        const sz = stsz.uniformSize > 0 ? stsz.uniformSize : stsz.sizes[curSample];
        offsets[curSample] = byteOff;
        sizes[curSample] = sz;
        byteOff += sz;
        curSample++;
      }
    }
  }

  if (curSample === 0) return null;
  const finalCount = Math.min(sampleCount, curSample);
  const samples = new Array(finalCount);
  let maxEndSec = 0;

  for (let i = 0; i < finalCount; i++) {
    const dtsSec = dtsArr[i] / timescale;
    const ptsTicks = dtsArr[i] + ctoArr[i] - elst.mediaTimeOffset;
    const ptsSec = ptsTicks / timescale + elst.emptyEditSec;
    const durSec = durArr[i] / timescale;
    if (ptsSec + durSec > maxEndSec) maxEndSec = ptsSec + durSec;
    samples[i] = {
      offset: offsets[i],
      size: sizes[i],
      pts: ptsSec,
      dts: dtsSec,
      duration: durSec,
      isKey: syncSet ? syncSet.has(i + 1) : true
    };
  }

  const durationSec = mdhd.duration > 0 ? mdhd.duration / timescale : maxEndSec;
  return {
    codec: stsd.codec,
    codedWidth: stsd.codedWidth || Math.round(tkhd?.width || 0),
    codedHeight: stsd.codedHeight || Math.round(tkhd?.height || 0),
    description: stsd.description,
    timescale,
    durationSec,
    samples
  };
}

/**
 * Parse an ISO-BMFF buffer containing `moov` (or `ftyp` + `moov`, or a full MP4 file).
 *
 * @param {ArrayBuffer | ArrayBufferView} buffer
 * @param {number} [fileOffset=0]
 * @returns {{ isFragmented: boolean, videoTrack: object | null } | null}
 */
export function parseMp4Moov(buffer, fileOffset = 0) {
  const bytes = toUint8Array(buffer);
  if (!bytes || bytes.length < 8) return null;

  const topBoxes = listChildBoxes(bytes, 0, bytes.length);
  if (!topBoxes.length) return null;

  let moovBox = null;
  for (const box of topBoxes) {
    if (box.type === "moof") {
      return { isFragmented: true, videoTrack: null };
    }
    if (box.type === "moov") {
      moovBox = box;
    }
  }

  if (!moovBox) return null;

  const moovChildren = listChildBoxes(bytes, moovBox.dataStart, moovBox.end);
  for (const child of moovChildren) {
    if (child.type === "mvex") {
      return { isFragmented: true, videoTrack: null };
    }
  }

  const mvhdBox = moovChildren.find((b) => b.type === "mvhd");
  const mvhd = mvhdBox ? parseMvhd(bytes, mvhdBox) : { timescale: 1000, duration: 0 };

  let videoTrack = null;
  for (const child of moovChildren) {
    if (child.type !== "trak") continue;
    const track = parseVideoTrack(bytes, child, mvhd.timescale);
    if (track && track.samples.length > 0) {
      videoTrack = track;
      break;
    }
  }

  if (!videoTrack) return null;

  // Preserve `fileOffset` metadata if caller inspected a standalone slice
  if (fileOffset > 0 && videoTrack.samples.length > 0) {
    // MP4 stco/co64 offsets are already absolute file byte offsets; no adjustment needed.
  }

  return {
    isFragmented: false,
    videoTrack
  };
}
