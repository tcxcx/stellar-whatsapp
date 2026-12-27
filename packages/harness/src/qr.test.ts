import { describe, expect, test } from 'bun:test';
import { encodeQrMatrix, type QrMatrix, renderQrSvg } from './qr';

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
{
  let value = 1;
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = value;
    GF_LOG[value] = i;
    value <<= 1;
    if ((value & 0x100) !== 0) value ^= 0x11d;
  }
  for (let i = 255; i < 512; i += 1) {
    GF_EXP[i] = GF_EXP[i - 255]!;
  }
}

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a]! + GF_LOG[b]!]!;
}

const DECODER_SPECS: Record<
  number,
  {
    readonly ecPerBlock: number;
    readonly g1Blocks: number;
    readonly g1Data: number;
    readonly g2Blocks: number;
    readonly g2Data: number;
    readonly align: readonly number[];
  }
> = {
  1: { ecPerBlock: 10, g1Blocks: 1, g1Data: 16, g2Blocks: 0, g2Data: 0, align: [] },
  2: { ecPerBlock: 16, g1Blocks: 1, g1Data: 28, g2Blocks: 0, g2Data: 0, align: [6, 18] },
  3: { ecPerBlock: 26, g1Blocks: 1, g1Data: 44, g2Blocks: 0, g2Data: 0, align: [6, 22] },
  4: { ecPerBlock: 18, g1Blocks: 2, g1Data: 32, g2Blocks: 0, g2Data: 0, align: [6, 26] },
  5: { ecPerBlock: 24, g1Blocks: 2, g1Data: 43, g2Blocks: 0, g2Data: 0, align: [6, 30] },
  6: { ecPerBlock: 16, g1Blocks: 4, g1Data: 27, g2Blocks: 0, g2Data: 0, align: [6, 34] },
  7: { ecPerBlock: 18, g1Blocks: 4, g1Data: 31, g2Blocks: 0, g2Data: 0, align: [6, 22, 38] },
  8: { ecPerBlock: 22, g1Blocks: 2, g1Data: 38, g2Blocks: 2, g2Data: 39, align: [6, 24, 42] },
  9: { ecPerBlock: 22, g1Blocks: 3, g1Data: 36, g2Blocks: 2, g2Data: 37, align: [6, 26, 46] },
  10: { ecPerBlock: 26, g1Blocks: 4, g1Data: 43, g2Blocks: 1, g2Data: 44, align: [6, 28, 50] },
};

function readFormatCopies(matrix: QrMatrix): { copy1: number; copy2: number } {
  const { modules, size } = matrix;
  let copy1 = 0;
  for (let i = 0; i <= 5; i += 1) copy1 = (copy1 << 1) | (modules[8]![i] ? 1 : 0);
  copy1 = (copy1 << 1) | (modules[8]![7] ? 1 : 0);
  copy1 = (copy1 << 1) | (modules[8]![8] ? 1 : 0);
  copy1 = (copy1 << 1) | (modules[7]![8] ? 1 : 0);
  for (let i = 5; i >= 0; i -= 1) copy1 = (copy1 << 1) | (modules[i]![8] ? 1 : 0);

  let copy2 = 0;
  for (let i = 0; i < 7; i += 1) copy2 = (copy2 << 1) | (modules[size - 1 - i]![8] ? 1 : 0);
  for (let i = 0; i < 8; i += 1) copy2 = (copy2 << 1) | (modules[8]![size - 8 + i] ? 1 : 0);

  return { copy1, copy2 };
}

function formatBchSyndrome(unmaskedFormat: number): number {
  let rem = unmaskedFormat;
  for (let bit = 14; bit >= 10; bit -= 1) {
    if ((rem & (1 << bit)) !== 0) rem ^= 0x537 << (bit - 10);
  }
  return rem;
}

function versionGolaySyndrome(versionBits: number): number {
  let rem = versionBits;
  for (let bit = 17; bit >= 12; bit -= 1) {
    if ((rem & (1 << bit)) !== 0) rem ^= 0x1f25 << (bit - 12);
  }
  return rem;
}

function maskBit(mask: number, r: number, c: number): boolean {
  switch (mask) {
    case 0:
      return (r + c) % 2 === 0;
    case 1:
      return r % 2 === 0;
    case 2:
      return c % 3 === 0;
    case 3:
      return (r + c) % 3 === 0;
    case 4:
      return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5:
      return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6:
      return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    case 7:
      return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
    default:
      throw new Error(`Unexpected mask ${mask}`);
  }
}

function decodeQrMatrixForTest(matrix: QrMatrix): {
  readonly ecIndicator: number;
  readonly maskPattern: number;
  readonly text: string;
} {
  const { version, size, modules } = matrix;
  const spec = DECODER_SPECS[version];
  expect(spec).toBeDefined();

  const { copy1, copy2 } = readFormatCopies(matrix);
  expect(copy1).toBe(copy2);
  const unmaskedFormat = copy1 ^ 0x5412;
  expect(formatBchSyndrome(unmaskedFormat)).toBe(0);
  const ecIndicator = (unmaskedFormat >>> 13) & 0x3;
  const maskPattern = (unmaskedFormat >>> 10) & 0x7;

  if (version >= 7) {
    let verTopRight = 0;
    let verBottomLeft = 0;
    for (let i = 0; i < 18; i += 1) {
      const a = Math.floor(i / 3);
      const b = size - 11 + (i % 3);
      if (modules[a]![b]) verTopRight |= 1 << i;
      if (modules[b]![a]) verBottomLeft |= 1 << i;
    }
    expect(verTopRight).toBe(verBottomLeft);
    expect(versionGolaySyndrome(verTopRight)).toBe(0);
    expect(verTopRight >>> 12).toBe(version);
  }

  const isFunc = Array.from({ length: size }, () => Array.from({ length: size }, () => false));
  const markRect = (r0: number, c0: number, r1: number, c1: number) => {
    for (let r = Math.max(0, r0); r <= Math.min(size - 1, r1); r += 1) {
      for (let c = Math.max(0, c0); c <= Math.min(size - 1, c1); c += 1) {
        isFunc[r]![c] = true;
      }
    }
  };
  markRect(0, 0, 8, 8);
  markRect(0, size - 8, 8, size - 1);
  markRect(size - 8, 0, size - 1, 8);
  for (let i = 0; i < size; i += 1) {
    isFunc[6]![i] = true;
    isFunc[i]![6] = true;
  }
  for (const ar of spec!.align) {
    for (const ac of spec!.align) {
      if (
        (ar === 6 && ac === 6) ||
        (ar === 6 && ac === size - 7) ||
        (ar === size - 7 && ac === 6)
      ) {
        continue;
      }
      markRect(ar - 2, ac - 2, ar + 2, ac + 2);
    }
  }
  if (version >= 7) {
    markRect(0, size - 11, 5, size - 9);
    markRect(size - 11, 0, size - 9, 5);
  }

  const rawBits: number[] = [];
  let upward = true;
  for (let col = size - 1; col > 0; col -= 2) {
    if (col === 6) col -= 1;
    for (let step = 0; step < size; step += 1) {
      const row = upward ? size - 1 - step : step;
      for (let dx = 0; dx < 2; dx += 1) {
        const c = col - dx;
        if (!isFunc[row]![c]) {
          const bit = modules[row]![c]! !== maskBit(maskPattern, row, c);
          rawBits.push(bit ? 1 : 0);
        }
      }
    }
    upward = !upward;
  }

  const totalBlocks = spec!.g1Blocks + spec!.g2Blocks;
  const totalData = spec!.g1Blocks * spec!.g1Data + spec!.g2Blocks * spec!.g2Data;
  const totalCodewords = totalData + totalBlocks * spec!.ecPerBlock;
  const codewords = new Uint8Array(totalCodewords);
  for (let i = 0; i < totalCodewords; i += 1) {
    let byte = 0;
    for (let b = 0; b < 8; b += 1) {
      byte = (byte << 1) | rawBits[i * 8 + b]!;
    }
    codewords[i] = byte;
  }

  const blocksData: number[][] = Array.from({ length: totalBlocks }, () => []);
  const blocksEc: number[][] = Array.from({ length: totalBlocks }, () => []);
  let cursor = 0;
  const maxData = Math.max(spec!.g1Data, spec!.g2Data);
  for (let i = 0; i < maxData; i += 1) {
    for (let b = 0; b < totalBlocks; b += 1) {
      const blockLen = b < spec!.g1Blocks ? spec!.g1Data : spec!.g2Data;
      if (i < blockLen) {
        blocksData[b]!.push(codewords[cursor]!);
        cursor += 1;
      }
    }
  }
  for (let i = 0; i < spec!.ecPerBlock; i += 1) {
    for (let b = 0; b < totalBlocks; b += 1) {
      blocksEc[b]!.push(codewords[cursor]!);
      cursor += 1;
    }
  }

  for (let b = 0; b < totalBlocks; b += 1) {
    const fullBlock = [...blocksData[b]!, ...blocksEc[b]!];
    for (let rootIdx = 0; rootIdx < spec!.ecPerBlock; rootIdx += 1) {
      const alpha = GF_EXP[rootIdx]!;
      let evalResult = 0;
      for (const coeff of fullBlock) {
        evalResult = gfMul(evalResult, alpha) ^ coeff;
      }
      expect(evalResult).toBe(0);
    }
  }

  const dataStreamBits: number[] = [];
  for (const block of blocksData) {
    for (const byte of block) {
      for (let bit = 7; bit >= 0; bit -= 1) {
        dataStreamBits.push((byte >>> bit) & 1);
      }
    }
  }
  let bitPos = 0;
  const readBits = (count: number): number => {
    let out = 0;
    for (let i = 0; i < count; i += 1) {
      out = (out << 1) | dataStreamBits[bitPos]!;
      bitPos += 1;
    }
    return out;
  };

  expect(readBits(4)).toBe(0b0100);
  const byteLen = readBits(version >= 10 ? 16 : 8);
  const decodedBytes = new Uint8Array(byteLen);
  for (let i = 0; i < byteLen; i += 1) {
    decodedBytes[i] = readBits(8);
  }
  return {
    ecIndicator,
    maskPattern,
    text: new TextDecoder().decode(decodedBytes),
  };
}

function assertFinderPatternAt(matrix: QrMatrix, topRow: number, leftCol: number): void {
  for (let dr = 0; dr < 7; dr += 1) {
    for (let dc = 0; dc < 7; dc += 1) {
      const isBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
      const isCenter = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
      expect(matrix.modules[topRow + dr]![leftCol + dc]).toBe(isBorder || isCenter);
    }
  }
}

describe('@stellar-whatsapp/harness ISO/IEC 18004 QR encoder', () => {
  test('encodes finder patterns at all 3 corners, timing patterns, dark module, and valid BCH format info', () => {
    const matrix = encodeQrMatrix('https://pasillo.app/pay/mchg_123456');
    expect(matrix.version).toBe(3);
    expect(matrix.size).toBe(29);

    assertFinderPatternAt(matrix, 0, 0);
    assertFinderPatternAt(matrix, 0, matrix.size - 7);
    assertFinderPatternAt(matrix, matrix.size - 7, 0);

    for (let i = 8; i < matrix.size - 8; i += 1) {
      expect(matrix.modules[6]![i]).toBe(i % 2 === 0);
      expect(matrix.modules[i]![6]).toBe(i % 2 === 0);
    }

    expect(matrix.modules[matrix.size - 8]![8]).toBe(true);

    const decoded = decodeQrMatrixForTest(matrix);
    expect(decoded.ecIndicator).toBe(0);
    expect(decoded.maskPattern).toBeGreaterThanOrEqual(0);
    expect(decoded.maskPattern).toBeLessThanOrEqual(7);
    expect(decoded.text).toBe('https://pasillo.app/pay/mchg_123456');
  });

  test('round-trips byte-mode payloads and verifies Reed-Solomon syndromes across all versions 1..10', () => {
    const samples: ReadonlyArray<{ readonly expectedVersion: number; readonly payload: string }> = [
      { expectedVersion: 1, payload: 'DEUNA-123456' },
      { expectedVersion: 2, payload: 'https://pay.ec/c/987654' },
      { expectedVersion: 3, payload: 'https://stellar-wa.example/pay/mchg_v3' },
      {
        expectedVersion: 4,
        payload: 'https://stellar-wa.example/pay/mchg_0004?branch=uio&caja=01',
      },
      {
        expectedVersion: 5,
        payload:
          'web+stellar:pay?destination=GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7',
      },
      {
        expectedVersion: 6,
        payload:
          'web+stellar:pay?destination=GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7&amount=25.50',
      },
      {
        expectedVersion: 7,
        payload:
          'web+stellar:pay?destination=GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7&amount=25.50&memo=CAFÉ-QUITO',
      },
      {
        expectedVersion: 8,
        payload:
          'web+stellar:pay?destination=GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7&amount=149.99&asset_code=USDC&memo=mchg_version8_check',
      },
      {
        expectedVersion: 9,
        payload:
          'web+stellar:pay?destination=GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7&amount=9&asset_code=USDC&asset_issuer=GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN',
      },
      {
        expectedVersion: 10,
        payload:
          'web+stellar:pay?destination=GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7&amount=149.99&asset_code=USDC&asset_issuer=GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN&memo=POS-01',
      },
    ];

    for (const sample of samples) {
      const matrix = encodeQrMatrix(sample.payload);
      expect(matrix.version).toBe(sample.expectedVersion);
      expect(matrix.size).toBe(4 * sample.expectedVersion + 17);
      const decoded = decodeQrMatrixForTest(matrix);
      expect(decoded.text).toBe(sample.payload);
    }

    const maxPayload = 'A'.repeat(213);
    const maxMatrix = encodeQrMatrix(maxPayload);
    expect(maxMatrix.version).toBe(10);
    expect(decodeQrMatrixForTest(maxMatrix).text).toBe(maxPayload);
  });

  test('renders deterministic valid SVG XML with escaped label and custom styling', () => {
    const uri =
      'web+stellar:pay?destination=GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7';
    const svgA = renderQrSvg(uri, {
      sizePx: 320,
      quietZone: 4,
      fg: '#111827',
      bg: '#F8FAFC',
      label: 'Cobro <Caja #1> & "Sucursal" \'Norte\'',
    });
    const svgB = renderQrSvg(uri, {
      sizePx: 320,
      quietZone: 4,
      fg: '#111827',
      bg: '#F8FAFC',
      label: 'Cobro <Caja #1> & "Sucursal" \'Norte\'',
    });

    expect(svgA).toBe(svgB);
    expect(svgA.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true);
    expect(svgA.endsWith('</svg>')).toBe(true);
    expect(svgA).toContain('width="320" height="320"');
    expect(svgA).toContain('viewBox="0 0 45 45"');
    expect(svgA).toContain('fill="#F8FAFC"');
    expect(svgA).toContain('fill="#111827"');
    expect(svgA).toContain(
      'aria-label="Cobro &lt;Caja #1&gt; &amp; &quot;Sucursal&quot; &#39;Norte&#39;"'
    );
    expect(svgA).toContain(
      '<title>Cobro &lt;Caja #1&gt; &amp; &quot;Sucursal&quot; &#39;Norte&#39;</title>'
    );
    expect(svgA).toContain('<path d="M4,4h7v1h-7z');
  });

  test('rejects empty strings, oversized UTF-8 payloads, and invalid SVG options', () => {
    expect(() => encodeQrMatrix('')).toThrow(/empty/i);
    expect(() => encodeQrMatrix('X'.repeat(214))).toThrow(/capacity/i);
    expect(() => encodeQrMatrix('é'.repeat(107))).toThrow(/capacity/i);
    expect(() => renderQrSvg('ok', { sizePx: 0 })).toThrow(/sizePx/i);
    expect(() => renderQrSvg('ok', { quietZone: -1 })).toThrow(/quietZone/i);
  });
});
