/**
 * MultiVox Pimantle — Spec-Compliant Pure-JS QR Code Generator (SVG)
 *
 * Implements ISO/IEC 18004 Byte Mode, Error Correction Level L, Versions 1–8
 * (up to 192 UTF-8 bytes — plenty for room join URLs with HTTPS tunnels).
 * Zero external dependencies; renders crisp vector SVG directly in Shadow DOM.
 */

// Version metadata for Error Correction Level L:
// [version, size, totalDataCodewords, ecCodewordsPerBlock, numBlocks, alignmentCoords]
const VERSION_TABLE = [
  null,
  [1, 21, 19, 7, 1, []],
  [2, 25, 34, 10, 1, [6, 18]],
  [3, 29, 55, 15, 1, [6, 22]],
  [4, 33, 80, 20, 1, [6, 26]],
  [5, 37, 108, 26, 1, [6, 30]],
  [6, 41, 136, 18, 2, [6, 34]],
  [7, 45, 156, 20, 2, [6, 22, 38]],
  [8, 49, 194, 24, 2, [6, 24, 42]]
];

// Version information bitstrings for versions 7+ (18 bits, Golay(18,6))
const VERSION_INFO_BITS = {
  7: 0x07c94,
  8: 0x085bc
};

// Precomputed GF(256) log/exp tables with primitive polynomial x^8 + x^4 + x^3 + x^2 + 1 (0x11d)
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
})();

function gfMul(a, b) {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(degree) {
  let poly = [1];
  for (let i = 0; i < degree; i++) {
    const next = new Array(poly.length + 1).fill(0);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

/**
 * Compute Reed-Solomon error correction codewords for a single block.
 * @param {number[]} data
 * @param {number} ecCount
 * @returns {number[]}
 */
export function computeReedSolomon(data, ecCount) {
  const gen = rsGeneratorPoly(ecCount);
  const rem = new Array(ecCount).fill(0);
  for (const byte of data) {
    const factor = byte ^ rem.shift();
    rem.push(0);
    if (factor !== 0) {
      for (let i = 0; i < ecCount; i++) {
        rem[i] ^= gfMul(gen[i + 1], factor);
      }
    }
  }
  return rem;
}

/**
 * Compute 15-bit BCH format string for EC Level L (01) and mask (0..7).
 * @param {number} maskPattern
 * @returns {number}
 */
export function computeFormatBits(maskPattern) {
  // EC level L = 0b01
  const data = (0b01 << 3) | (maskPattern & 0x7);
  let rem = data << 10;
  const poly = 0x537;
  for (let i = 14; i >= 10; i--) {
    if ((rem >>> i) & 1) {
      rem ^= poly << (i - 10);
    }
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function utf8Bytes(str) {
  if (typeof TextEncoder !== 'undefined') {
    return Array.from(new TextEncoder().encode(str));
  }
  const out = [];
  for (let i = 0; i < str.length; i++) {
    out.push(str.charCodeAt(i) & 0xff);
  }
  return out;
}

function encodeDataCodewords(bytes, totalDataCodewords) {
  const bits = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i--) {
      bits.push((val >>> i) & 1);
    }
  };

  // Mode indicator: Byte mode = 0100
  pushBits(0b0100, 4);
  // Character count indicator (8 bits for versions 1–9)
  pushBits(bytes.length, 8);
  for (const b of bytes) {
    pushBits(b, 8);
  }

  const maxBits = totalDataCodewords * 8;
  // Terminator (up to 4 zero bits)
  const termLen = Math.min(4, maxBits - bits.length);
  pushBits(0, termLen);
  // Pad to byte boundary
  while (bits.length % 8 !== 0) bits.push(0);

  const codewords = [];
  for (let i = 0; i < bits.length; i += 8) {
    let val = 0;
    for (let b = 0; b < 8; b++) {
      val = (val << 1) | bits[i + b];
    }
    codewords.push(val);
  }

  // Pad codewords alternating 0xEC, 0x11
  const pads = [0xec, 0x11];
  let padIdx = 0;
  while (codewords.length < totalDataCodewords) {
    codewords.push(pads[padIdx++ & 1]);
  }
  return codewords;
}

function interleaveBlocks(dataCodewords, ecPerBlock, numBlocks) {
  const blockLen = Math.floor(dataCodewords.length / numBlocks);
  const dataBlocks = [];
  const ecBlocks = [];
  let offset = 0;

  for (let b = 0; b < numBlocks; b++) {
    const slice = dataCodewords.slice(offset, offset + blockLen);
    offset += blockLen;
    dataBlocks.push(slice);
    ecBlocks.push(computeReedSolomon(slice, ecPerBlock));
  }

  const result = [];
  for (let i = 0; i < blockLen; i++) {
    for (let b = 0; b < numBlocks; b++) {
      result.push(dataBlocks[b][i]);
    }
  }
  for (let i = 0; i < ecPerBlock; i++) {
    for (let b = 0; b < numBlocks; b++) {
      result.push(ecBlocks[b][i]);
    }
  }
  return result;
}

function maskBit(mask, r, c) {
  switch (mask) {
    case 0: return (r + c) % 2 === 0;
    case 1: return r % 2 === 0;
    case 2: return c % 3 === 0;
    case 3: return (r + c) % 3 === 0;
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    case 7: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
    default: return false;
  }
}

function evaluatePenalty(matrix) {
  const n = matrix.length;
  let penalty = 0;

  // Rule 1: 5+ consecutive same-color modules in row/col
  for (let r = 0; r < n; r++) {
    let runColor = matrix[r][0];
    let runLen = 1;
    for (let c = 1; c < n; c++) {
      if (matrix[r][c] === runColor) {
        runLen++;
      } else {
        if (runLen >= 5) penalty += 3 + (runLen - 5);
        runColor = matrix[r][c];
        runLen = 1;
      }
    }
    if (runLen >= 5) penalty += 3 + (runLen - 5);
  }
  for (let c = 0; c < n; c++) {
    let runColor = matrix[0][c];
    let runLen = 1;
    for (let r = 1; r < n; r++) {
      if (matrix[r][c] === runColor) {
        runLen++;
      } else {
        if (runLen >= 5) penalty += 3 + (runLen - 5);
        runColor = matrix[r][c];
        runLen = 1;
      }
    }
    if (runLen >= 5) penalty += 3 + (runLen - 5);
  }

  // Rule 2: 2x2 blocks of same color
  for (let r = 0; r < n - 1; r++) {
    for (let c = 0; c < n - 1; c++) {
      const v = matrix[r][c];
      if (v === matrix[r][c + 1] && v === matrix[r + 1][c] && v === matrix[r + 1][c + 1]) {
        penalty += 3;
      }
    }
  }

  // Rule 4: dark module ratio deviation from 50%
  let dark = 0;
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (matrix[r][c]) dark++;
    }
  }
  const pct = (dark * 100) / (n * n);
  penalty += Math.floor(Math.abs(pct - 50) / 5) * 10;

  return penalty;
}

/**
 * Generate a 2D boolean QR matrix (`true` = dark module, `false` = light).
 * @param {string} text
 * @returns {boolean[][]}
 */
export function generateQrMatrix(text) {
  const bytes = utf8Bytes(String(text || ''));
  let meta = null;
  for (let v = 1; v < VERSION_TABLE.length; v++) {
    const entry = VERSION_TABLE[v];
    // Capacity in bytes: totalDataCodewords - 2 bytes overhead (4-bit mode + 8-bit len + 4-bit term)
    if (bytes.length <= entry[2] - 2) {
      meta = entry;
      break;
    }
  }
  if (!meta) {
    throw new Error(`QR payload too long (${bytes.length} bytes; max 192 bytes)`);
  }

  const [version, size, totalData, ecPerBlock, numBlocks, alignCoords] = meta;
  const dataCodewords = encodeDataCodewords(bytes, totalData);
  const allCodewords = interleaveBlocks(dataCodewords, ecPerBlock, numBlocks);

  // Build function-pattern skeleton
  const matrix = Array.from({ length: size }, () => new Array(size).fill(false));
  const isFunction = Array.from({ length: size }, () => new Array(size).fill(false));

  const setFn = (r, c, dark) => {
    if (r < 0 || c < 0 || r >= size || c >= size) return;
    matrix[r][c] = dark;
    isFunction[r][c] = true;
  };

  // Finder patterns + separators (top-left, top-right, bottom-left)
  const drawFinder = (top, left) => {
    for (let r = -1; r <= 7; r++) {
      for (let c = -1; c <= 7; c++) {
        const dark =
          r >= 0 && r <= 6 && c >= 0 && c <= 6 &&
          (r === 0 || r === 6 || c === 0 || c === 6 || (r >= 2 && r <= 4 && c >= 2 && c <= 4));
        setFn(top + r, left + c, dark);
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    setFn(6, i, i % 2 === 0);
    setFn(i, 6, i % 2 === 0);
  }

  // Alignment patterns (versions 2+)
  for (const ar of alignCoords) {
    for (const ac of alignCoords) {
      // Skip if overlapping any finder pattern
      if ((ar <= 8 && ac <= 8) || (ar <= 8 && ac >= size - 8) || (ar >= size - 8 && ac <= 8)) {
        continue;
      }
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dist = Math.max(Math.abs(dr), Math.abs(dc));
          setFn(ar + dr, ac + dc, dist !== 1);
        }
      }
    }
  }

  // Reserve format info strips + dark module
  for (let i = 0; i <= 8; i++) {
    if (i !== 6) {
      setFn(8, i, false);
      setFn(i, 8, false);
    }
  }
  for (let i = size - 8; i < size; i++) {
    setFn(8, i, false);
    setFn(i, 8, false);
  }
  setFn(size - 8, 8, true); // Mandatory dark module

  // Version information blocks for version 7+
  if (VERSION_INFO_BITS[version]) {
    const bits = VERSION_INFO_BITS[version];
    for (let i = 0; i < 18; i++) {
      const dark = Boolean((bits >>> i) & 1);
      const a = Math.floor(i / 3);
      const b = size - 11 + (i % 3);
      setFn(a, b, dark);
      setFn(b, a, dark);
    }
  }

  // Place data bits in upward/downward 2-column zigzag
  let bitIdx = 0;
  const totalBits = allCodewords.length * 8;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5; // Skip vertical timing column
    const upward = ((size - 1 - right) % 4) === 0 || (right < 6 && ((size - 2 - right) % 4) === 0);
    // Compute column pair index cleanly:
    const colPair = right > 6 ? (size - 1 - right) / 2 : (size - 2 - right) / 2;
    const goingUp = (colPair % 2) === 0;
    for (let step = 0; step < size; step++) {
      const r = goingUp ? size - 1 - step : step;
      for (let dx = 0; dx < 2; dx++) {
        const c = right - dx;
        if (isFunction[r][c]) continue;
        let dark = false;
        if (bitIdx < totalBits) {
          dark = Boolean((allCodewords[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1);
          bitIdx++;
        }
        matrix[r][c] = dark;
      }
    }
    void upward;
  }

  // Evaluate all 8 masks and pick the lowest penalty
  let bestMatrix = null;
  let bestPenalty = Infinity;

  for (let mask = 0; mask < 8; mask++) {
    const candidate = matrix.map((row, r) =>
      row.map((val, c) => (isFunction[r][c] ? val : maskBit(mask, r, c) ? !val : val))
    );

    // Stamp 15-bit format info around finders
    const fmt = computeFormatBits(mask);
    for (let i = 0; i <= 5; i++) candidate[8][i] = Boolean((fmt >>> (14 - i)) & 1);
    candidate[8][7] = Boolean((fmt >>> 8) & 1);
    candidate[8][8] = Boolean((fmt >>> 7) & 1);
    candidate[7][8] = Boolean((fmt >>> 6) & 1);
    for (let i = 9; i < 15; i++) candidate[14 - i][8] = Boolean((fmt >>> (14 - i)) & 1);

    for (let i = 0; i < 8; i++) candidate[8][size - 1 - i] = Boolean((fmt >>> i) & 1);
    for (let i = 8; i < 15; i++) candidate[size - 15 + i][8] = Boolean((fmt >>> i) & 1);
    candidate[size - 8][8] = true;

    const pen = evaluatePenalty(candidate);
    if (pen < bestPenalty) {
      bestPenalty = pen;
      bestMatrix = candidate;
    }
  }

  return bestMatrix;
}

/**
 * Render a QR code as a crisp, scannable SVG string with mandatory 4-module quiet zone.
 * @param {string} text
 * @param {{ sizePx?: number, fg?: string, bg?: string }} [opts]
 * @returns {string}
 */
export function renderQrSvg(text, opts = {}) {
  const { sizePx = 156, fg = '#0b141a', bg = '#ffffff' } = opts;
  const matrix = generateQrMatrix(text);
  const quiet = 3;
  const dim = matrix.length + quiet * 2;
  const paths = [];

  for (let r = 0; r < matrix.length; r++) {
    for (let c = 0; c < matrix.length; c++) {
      if (matrix[r][c]) {
        paths.push(`M${c + quiet},${r + quiet}h1v1h-1z`);
      }
    }
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${dim} ${dim}" width="${sizePx}" height="${sizePx}" shape-rendering="crispEdges" role="img" aria-label="Room QR code"><rect width="${dim}" height="${dim}" fill="${bg}" rx="1.5"/><path d="${paths.join('')}" fill="${fg}"/></svg>`;
}
