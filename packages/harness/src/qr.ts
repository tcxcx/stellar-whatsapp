export interface QrMatrix {
  readonly version: number;
  readonly size: number;
  readonly modules: readonly (readonly boolean[])[];
}

export interface QrSvgOptions {
  readonly sizePx?: number;
  readonly quietZone?: number;
  readonly fg?: string;
  readonly bg?: string;
  readonly label?: string;
}

interface VersionSpec {
  readonly version: number;
  readonly size: number;
  readonly totalDataCodewords: number;
  readonly ecPerBlock: number;
  readonly group1Blocks: number;
  readonly group1DataCodewords: number;
  readonly group2Blocks: number;
  readonly group2DataCodewords: number;
  readonly alignmentCenters: readonly number[];
  readonly maxBytes: number;
}

const VERSION_SPECS: readonly VersionSpec[] = [
  {
    version: 1,
    size: 21,
    totalDataCodewords: 16,
    ecPerBlock: 10,
    group1Blocks: 1,
    group1DataCodewords: 16,
    group2Blocks: 0,
    group2DataCodewords: 0,
    alignmentCenters: [],
    maxBytes: 14,
  },
  {
    version: 2,
    size: 25,
    totalDataCodewords: 28,
    ecPerBlock: 16,
    group1Blocks: 1,
    group1DataCodewords: 28,
    group2Blocks: 0,
    group2DataCodewords: 0,
    alignmentCenters: [6, 18],
    maxBytes: 26,
  },
  {
    version: 3,
    size: 29,
    totalDataCodewords: 44,
    ecPerBlock: 26,
    group1Blocks: 1,
    group1DataCodewords: 44,
    group2Blocks: 0,
    group2DataCodewords: 0,
    alignmentCenters: [6, 22],
    maxBytes: 42,
  },
  {
    version: 4,
    size: 33,
    totalDataCodewords: 64,
    ecPerBlock: 18,
    group1Blocks: 2,
    group1DataCodewords: 32,
    group2Blocks: 0,
    group2DataCodewords: 0,
    alignmentCenters: [6, 26],
    maxBytes: 62,
  },
  {
    version: 5,
    size: 37,
    totalDataCodewords: 86,
    ecPerBlock: 24,
    group1Blocks: 2,
    group1DataCodewords: 43,
    group2Blocks: 0,
    group2DataCodewords: 0,
    alignmentCenters: [6, 30],
    maxBytes: 84,
  },
  {
    version: 6,
    size: 41,
    totalDataCodewords: 108,
    ecPerBlock: 16,
    group1Blocks: 4,
    group1DataCodewords: 27,
    group2Blocks: 0,
    group2DataCodewords: 0,
    alignmentCenters: [6, 34],
    maxBytes: 106,
  },
  {
    version: 7,
    size: 45,
    totalDataCodewords: 124,
    ecPerBlock: 18,
    group1Blocks: 4,
    group1DataCodewords: 31,
    group2Blocks: 0,
    group2DataCodewords: 0,
    alignmentCenters: [6, 22, 38],
    maxBytes: 122,
  },
  {
    version: 8,
    size: 49,
    totalDataCodewords: 154,
    ecPerBlock: 22,
    group1Blocks: 2,
    group1DataCodewords: 38,
    group2Blocks: 2,
    group2DataCodewords: 39,
    alignmentCenters: [6, 24, 42],
    maxBytes: 152,
  },
  {
    version: 9,
    size: 53,
    totalDataCodewords: 182,
    ecPerBlock: 22,
    group1Blocks: 3,
    group1DataCodewords: 36,
    group2Blocks: 2,
    group2DataCodewords: 37,
    alignmentCenters: [6, 26, 46],
    maxBytes: 180,
  },
  {
    version: 10,
    size: 57,
    totalDataCodewords: 216,
    ecPerBlock: 26,
    group1Blocks: 4,
    group1DataCodewords: 43,
    group2Blocks: 1,
    group2DataCodewords: 44,
    alignmentCenters: [6, 28, 50],
    maxBytes: 213,
  },
];

export const MAX_QR_UTF8_BYTES = VERSION_SPECS[VERSION_SPECS.length - 1]!.maxBytes;
const FORMAT_BCH_POLY = 0x537;
const FORMAT_XOR_MASK = 0x5412;
const EC_LEVEL_M_INDICATOR = 0;
const VERSION_GOLAY_POLY = 0x1f25;
const FINDER_PENALTY_A = [true, false, true, true, true, false, true, false, false, false, false];
const FINDER_PENALTY_B = [false, false, false, false, true, false, true, true, true, false, true];

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
{
  let value = 1;
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = value;
    GF_LOG[value] = i;
    value <<= 1;
    if ((value & 0x100) !== 0) {
      value ^= 0x11d;
    }
  }
  for (let i = 255; i < 512; i += 1) {
    GF_EXP[i] = GF_EXP[i - 255]!;
  }
}

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a]! + GF_LOG[b]!]!;
}

function rsGeneratorPoly(degree: number): Uint8Array {
  let poly: Uint8Array = new Uint8Array([1]);
  for (let i = 0; i < degree; i += 1) {
    const next = new Uint8Array(poly.length + 1);
    const root = GF_EXP[i]!;
    for (let j = 0; j < poly.length; j += 1) {
      const coeff = poly[j]!;
      next[j] = next[j]! ^ coeff;
      next[j + 1] = next[j + 1]! ^ gfMul(coeff, root);
    }
    poly = next;
  }
  return poly;
}

function rsRemainder(data: Uint8Array, ecCount: number): Uint8Array {
  const generator = rsGeneratorPoly(ecCount);
  const remainder = new Uint8Array(ecCount);
  for (let i = 0; i < data.length; i += 1) {
    const factor = data[i]! ^ remainder[0]!;
    for (let j = 0; j < ecCount - 1; j += 1) {
      remainder[j] = remainder[j + 1]!;
    }
    remainder[ecCount - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecCount; j += 1) {
        remainder[j] = remainder[j]! ^ gfMul(generator[j + 1]!, factor);
      }
    }
  }
  return remainder;
}

function selectVersionSpec(byteLength: number): VersionSpec {
  if (byteLength === 0) {
    throw new Error('QR payload must not be empty');
  }
  for (const spec of VERSION_SPECS) {
    if (byteLength <= spec.maxBytes) {
      return spec;
    }
  }
  throw new Error(
    `QR payload exceeds Version 10 Level M capacity (${byteLength} > ${MAX_QR_UTF8_BYTES} UTF-8 bytes)`
  );
}

function appendBits(target: number[], value: number, bitCount: number): void {
  for (let i = bitCount - 1; i >= 0; i -= 1) {
    target.push((value >>> i) & 1);
  }
}

function encodeDataCodewords(payload: Uint8Array, spec: VersionSpec): Uint8Array {
  const bits: number[] = [];
  const capacityBits = spec.totalDataCodewords * 8;
  appendBits(bits, 0b0100, 4);
  appendBits(bits, payload.length, spec.version >= 10 ? 16 : 8);
  for (let i = 0; i < payload.length; i += 1) {
    appendBits(bits, payload[i]!, 8);
  }
  const terminatorBits = Math.min(4, capacityBits - bits.length);
  for (let i = 0; i < terminatorBits; i += 1) {
    bits.push(0);
  }
  while (bits.length % 8 !== 0) {
    bits.push(0);
  }

  const codewords = new Uint8Array(spec.totalDataCodewords);
  const dataByteCount = bits.length / 8;
  for (let i = 0; i < dataByteCount; i += 1) {
    let byte = 0;
    for (let b = 0; b < 8; b += 1) {
      byte = (byte << 1) | bits[i * 8 + b]!;
    }
    codewords[i] = byte;
  }

  let padToggle = 0;
  for (let i = dataByteCount; i < spec.totalDataCodewords; i += 1) {
    codewords[i] = padToggle === 0 ? 0xec : 0x11;
    padToggle ^= 1;
  }
  return codewords;
}

function buildInterleavedBitStream(dataCodewords: Uint8Array, spec: VersionSpec): boolean[] {
  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  let offset = 0;

  for (let i = 0; i < spec.group1Blocks; i += 1) {
    const block = dataCodewords.subarray(offset, offset + spec.group1DataCodewords);
    offset += spec.group1DataCodewords;
    dataBlocks.push(block);
    ecBlocks.push(rsRemainder(block, spec.ecPerBlock));
  }
  for (let i = 0; i < spec.group2Blocks; i += 1) {
    const block = dataCodewords.subarray(offset, offset + spec.group2DataCodewords);
    offset += spec.group2DataCodewords;
    dataBlocks.push(block);
    ecBlocks.push(rsRemainder(block, spec.ecPerBlock));
  }

  const maxDataLen = Math.max(spec.group1DataCodewords, spec.group2DataCodewords);
  const interleaved: number[] = [];

  for (let i = 0; i < maxDataLen; i += 1) {
    for (const block of dataBlocks) {
      if (i < block.length) {
        interleaved.push(block[i]!);
      }
    }
  }
  for (let i = 0; i < spec.ecPerBlock; i += 1) {
    for (const block of ecBlocks) {
      interleaved.push(block[i]!);
    }
  }

  const bitStream: boolean[] = [];
  for (const codeword of interleaved) {
    for (let bit = 7; bit >= 0; bit -= 1) {
      bitStream.push(((codeword >>> bit) & 1) === 1);
    }
  }
  return bitStream;
}

function createGrid(size: number): boolean[][] {
  return Array.from({ length: size }, () => Array.from({ length: size }, () => false));
}

function setFunctionModule(
  modules: boolean[][],
  isFunction: boolean[][],
  row: number,
  col: number,
  dark: boolean
): void {
  modules[row]![col] = dark;
  isFunction[row]![col] = true;
}

function placeFinderPattern(
  modules: boolean[][],
  isFunction: boolean[][],
  size: number,
  topRow: number,
  leftCol: number
): void {
  for (let dr = -1; dr <= 7; dr += 1) {
    const r = topRow + dr;
    if (r < 0 || r >= size) continue;
    for (let dc = -1; dc <= 7; dc += 1) {
      const c = leftCol + dc;
      if (c < 0 || c >= size) continue;
      const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
      const isBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
      const isCenter = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
      setFunctionModule(modules, isFunction, r, c, inOuter && (isBorder || isCenter));
    }
  }
}

function placeAlignmentPattern(
  modules: boolean[][],
  isFunction: boolean[][],
  centerRow: number,
  centerCol: number
): void {
  for (let dr = -2; dr <= 2; dr += 1) {
    for (let dc = -2; dc <= 2; dc += 1) {
      const dist = Math.max(Math.abs(dr), Math.abs(dc));
      setFunctionModule(modules, isFunction, centerRow + dr, centerCol + dc, dist !== 1);
    }
  }
}

function computeFormatBits(maskPattern: number): number {
  const data = (EC_LEVEL_M_INDICATOR << 3) | (maskPattern & 0x7);
  let rem = data << 10;
  for (let bit = 14; bit >= 10; bit -= 1) {
    if ((rem & (1 << bit)) !== 0) {
      rem ^= FORMAT_BCH_POLY << (bit - 10);
    }
  }
  return ((data << 10) | rem) ^ FORMAT_XOR_MASK;
}

function computeVersionBits(version: number): number {
  let rem = version << 12;
  for (let bit = 17; bit >= 12; bit -= 1) {
    if ((rem & (1 << bit)) !== 0) {
      rem ^= VERSION_GOLAY_POLY << (bit - 12);
    }
  }
  return (version << 12) | rem;
}

function writeFormatInfo(modules: boolean[][], size: number, maskPattern: number): void {
  const formatBits = computeFormatBits(maskPattern);
  const bitAt = (index: number): boolean => ((formatBits >>> index) & 1) === 1;

  for (let i = 0; i <= 5; i += 1) {
    modules[8]![i] = bitAt(14 - i);
  }
  modules[8]![7] = bitAt(8);
  modules[8]![8] = bitAt(7);
  modules[7]![8] = bitAt(6);
  for (let i = 0; i <= 5; i += 1) {
    modules[5 - i]![8] = bitAt(5 - i);
  }

  for (let i = 0; i < 7; i += 1) {
    modules[size - 1 - i]![8] = bitAt(14 - i);
  }
  for (let i = 0; i < 8; i += 1) {
    modules[8]![size - 8 + i] = bitAt(7 - i);
  }
}

function reserveFunctionPatterns(
  modules: boolean[][],
  isFunction: boolean[][],
  spec: VersionSpec
): void {
  const { size, version, alignmentCenters } = spec;

  placeFinderPattern(modules, isFunction, size, 0, 0);
  placeFinderPattern(modules, isFunction, size, 0, size - 7);
  placeFinderPattern(modules, isFunction, size, size - 7, 0);

  for (const row of alignmentCenters) {
    for (const col of alignmentCenters) {
      const overlapsTopLeft = row === 6 && col === 6;
      const overlapsTopRight = row === 6 && col === size - 7;
      const overlapsBottomLeft = row === size - 7 && col === 6;
      if (overlapsTopLeft || overlapsTopRight || overlapsBottomLeft) {
        continue;
      }
      placeAlignmentPattern(modules, isFunction, row, col);
    }
  }

  for (let i = 8; i < size - 8; i += 1) {
    setFunctionModule(modules, isFunction, 6, i, i % 2 === 0);
    setFunctionModule(modules, isFunction, i, 6, i % 2 === 0);
  }

  setFunctionModule(modules, isFunction, size - 8, 8, true);

  for (let i = 0; i <= 8; i += 1) {
    if (i !== 6) {
      setFunctionModule(modules, isFunction, 8, i, false);
      setFunctionModule(modules, isFunction, i, 8, false);
    }
  }
  for (let i = 0; i < 7; i += 1) {
    setFunctionModule(modules, isFunction, size - 1 - i, 8, false);
  }
  for (let i = 0; i < 8; i += 1) {
    setFunctionModule(modules, isFunction, 8, size - 8 + i, false);
  }

  if (version >= 7) {
    const versionBits = computeVersionBits(version);
    for (let i = 0; i < 18; i += 1) {
      const dark = ((versionBits >>> i) & 1) === 1;
      const a = Math.floor(i / 3);
      const b = size - 11 + (i % 3);
      setFunctionModule(modules, isFunction, a, b, dark);
      setFunctionModule(modules, isFunction, b, a, dark);
    }
  }
}

function placeDataBits(
  modules: boolean[][],
  isFunction: boolean[][],
  bitStream: readonly boolean[]
): void {
  const size = modules.length;
  let bitIndex = 0;
  let upward = true;

  for (let col = size - 1; col > 0; col -= 2) {
    if (col === 6) {
      col -= 1;
    }
    for (let step = 0; step < size; step += 1) {
      const row = upward ? size - 1 - step : step;
      for (let dx = 0; dx < 2; dx += 1) {
        const c = col - dx;
        if (!isFunction[row]![c]) {
          modules[row]![c] = bitIndex < bitStream.length ? bitStream[bitIndex]! : false;
          bitIndex += 1;
        }
      }
    }
    upward = !upward;
  }
}

function shouldFlipMask(maskPattern: number, row: number, col: number): boolean {
  switch (maskPattern) {
    case 0:
      return (row + col) % 2 === 0;
    case 1:
      return row % 2 === 0;
    case 2:
      return col % 3 === 0;
    case 3:
      return (row + col) % 3 === 0;
    case 4:
      return (Math.floor(row / 2) + Math.floor(col / 3)) % 2 === 0;
    case 5:
      return ((row * col) % 2) + ((row * col) % 3) === 0;
    case 6:
      return (((row * col) % 2) + ((row * col) % 3)) % 2 === 0;
    case 7:
      return (((row + col) % 2) + ((row * col) % 3)) % 2 === 0;
    default:
      return false;
  }
}

function matchesFinderLikePattern(
  line: readonly boolean[],
  start: number,
  pattern: readonly boolean[]
): boolean {
  for (let i = 0; i < pattern.length; i += 1) {
    if (line[start + i] !== pattern[i]) {
      return false;
    }
  }
  return true;
}

function evaluatePenalty(modules: readonly (readonly boolean[])[]): number {
  const size = modules.length;
  let penalty = 0;

  for (let r = 0; r < size; r += 1) {
    const row = modules[r]!;
    let runColor = row[0]!;
    let runLen = 1;
    for (let c = 1; c < size; c += 1) {
      if (row[c] === runColor) {
        runLen += 1;
      } else {
        if (runLen >= 5) penalty += 3 + (runLen - 5);
        runColor = row[c]!;
        runLen = 1;
      }
    }
    if (runLen >= 5) penalty += 3 + (runLen - 5);

    for (let c = 0; c <= size - 11; c += 1) {
      if (
        matchesFinderLikePattern(row, c, FINDER_PENALTY_A) ||
        matchesFinderLikePattern(row, c, FINDER_PENALTY_B)
      ) {
        penalty += 40;
      }
    }
  }

  const colBuf: boolean[] = Array.from({ length: size }, () => false);
  for (let c = 0; c < size; c += 1) {
    for (let r = 0; r < size; r += 1) {
      colBuf[r] = modules[r]![c]!;
    }
    let runColor = colBuf[0]!;
    let runLen = 1;
    for (let r = 1; r < size; r += 1) {
      if (colBuf[r] === runColor) {
        runLen += 1;
      } else {
        if (runLen >= 5) penalty += 3 + (runLen - 5);
        runColor = colBuf[r]!;
        runLen = 1;
      }
    }
    if (runLen >= 5) penalty += 3 + (runLen - 5);

    for (let r = 0; r <= size - 11; r += 1) {
      if (
        matchesFinderLikePattern(colBuf, r, FINDER_PENALTY_A) ||
        matchesFinderLikePattern(colBuf, r, FINDER_PENALTY_B)
      ) {
        penalty += 40;
      }
    }
  }

  for (let r = 0; r < size - 1; r += 1) {
    const rowA = modules[r]!;
    const rowB = modules[r + 1]!;
    for (let c = 0; c < size - 1; c += 1) {
      const color = rowA[c]!;
      if (rowA[c + 1] === color && rowB[c] === color && rowB[c + 1] === color) {
        penalty += 3;
      }
    }
  }

  let darkCount = 0;
  for (let r = 0; r < size; r += 1) {
    const row = modules[r]!;
    for (let c = 0; c < size; c += 1) {
      if (row[c]) darkCount += 1;
    }
  }
  const darkPercent = (darkCount * 100) / (size * size);
  penalty += Math.floor(Math.abs(darkPercent - 50) / 5) * 10;

  return penalty;
}

function applyMask(
  baseModules: readonly (readonly boolean[])[],
  isFunction: readonly (readonly boolean[])[],
  maskPattern: number
): boolean[][] {
  const size = baseModules.length;
  const masked = createGrid(size);
  for (let r = 0; r < size; r += 1) {
    for (let c = 0; c < size; c += 1) {
      const bit = baseModules[r]![c]!;
      masked[r]![c] = !isFunction[r]![c] && shouldFlipMask(maskPattern, r, c) ? !bit : bit;
    }
  }
  writeFormatInfo(masked, size, maskPattern);
  return masked;
}

export function encodeQrMatrix(text: string): QrMatrix {
  const payload = new TextEncoder().encode(text);
  const spec = selectVersionSpec(payload.length);
  const dataCodewords = encodeDataCodewords(payload, spec);
  const bitStream = buildInterleavedBitStream(dataCodewords, spec);

  const baseModules = createGrid(spec.size);
  const isFunction = createGrid(spec.size);
  reserveFunctionPatterns(baseModules, isFunction, spec);
  placeDataBits(baseModules, isFunction, bitStream);

  let bestModules = applyMask(baseModules, isFunction, 0);
  let bestScore = evaluatePenalty(bestModules);

  for (let mask = 1; mask < 8; mask += 1) {
    const candidate = applyMask(baseModules, isFunction, mask);
    const score = evaluatePenalty(candidate);
    if (score < bestScore) {
      bestScore = score;
      bestModules = candidate;
    }
  }

  return {
    version: spec.version,
    size: spec.size,
    modules: bestModules,
  };
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function renderQrSvg(text: string, options: QrSvgOptions = {}): string {
  const sizePx = options.sizePx ?? 256;
  const quietZone = options.quietZone ?? 4;
  const fg = options.fg ?? '#000000';
  const bg = options.bg ?? '#FFFFFF';

  if (!Number.isFinite(sizePx) || sizePx <= 0) {
    throw new Error('QR SVG sizePx must be a positive finite number');
  }
  if (!Number.isInteger(quietZone) || quietZone < 0) {
    throw new Error('QR SVG quietZone must be a non-negative integer');
  }

  const matrix = encodeQrMatrix(text);
  const totalModules = matrix.size + quietZone * 2;

  const segments: string[] = [];
  for (let r = 0; r < matrix.size; r += 1) {
    const row = matrix.modules[r]!;
    let c = 0;
    while (c < matrix.size) {
      if (!row[c]) {
        c += 1;
        continue;
      }
      const start = c;
      while (c < matrix.size && row[c]) {
        c += 1;
      }
      const run = c - start;
      segments.push(`M${start + quietZone},${r + quietZone}h${run}v1h-${run}z`);
    }
  }

  const trimmedLabel = options.label?.trim();
  const ariaAttr = trimmedLabel ? ` aria-label="${escapeXml(trimmedLabel)}"` : '';
  const titleTag = trimmedLabel ? `<title>${escapeXml(trimmedLabel)}</title>` : '';

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${totalModules} ${totalModules}" width="${sizePx}" height="${sizePx}" role="img"${ariaAttr} shape-rendering="crispEdges">${titleTag}<rect width="${totalModules}" height="${totalModules}" fill="${escapeXml(bg)}"/><path d="${segments.join('')}" fill="${escapeXml(fg)}"/></svg>`;
}
