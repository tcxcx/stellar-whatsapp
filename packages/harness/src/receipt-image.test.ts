import { describe, expect, test } from 'bun:test';
import { crc32, inflateSync } from 'node:zlib';
import {
  renderRemittanceReceiptPng,
  renderRemittanceReceiptSvg,
  type RemittanceReceiptImageInput,
} from './receipt-image';

interface DecodedIndexedPng {
  readonly width: number;
  readonly height: number;
  readonly bitDepth: number;
  readonly colorType: number;
  readonly palette: readonly (readonly [number, number, number])[];
  readonly scanlines: Uint8Array;
  readonly chunks: readonly string[];
}

function decodeIndexedPng(bytes: Uint8Array): DecodedIndexedPng {
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  for (let i = 0; i < 8; i += 1) {
    expect(bytes[i]).toBe(sig[i]);
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const palette: Array<readonly [number, number, number]> = [];
  const idatParts: Uint8Array[] = [];
  const chunks: string[] = [];

  while (offset < bytes.length) {
    const length = view.getUint32(offset, false);
    const type = String.fromCharCode(
      bytes[offset + 4]!,
      bytes[offset + 5]!,
      bytes[offset + 6]!,
      bytes[offset + 7]!
    );
    const data = bytes.subarray(offset + 8, offset + 8 + length);
    const storedCrc = view.getUint32(offset + 8 + length, false);
    const computedCrc = crc32(bytes.subarray(offset + 4, offset + 8 + length)) >>> 0;
    expect(storedCrc).toBe(computedCrc);
    chunks.push(type);

    if (type === 'IHDR') {
      const ihdrView = new DataView(data.buffer, data.byteOffset, data.byteLength);
      width = ihdrView.getUint32(0, false);
      height = ihdrView.getUint32(4, false);
      bitDepth = data[8]!;
      colorType = data[9]!;
    } else if (type === 'PLTE') {
      for (let i = 0; i < data.length; i += 3) {
        palette.push([data[i]!, data[i + 1]!, data[i + 2]!]);
      }
    } else if (type === 'IDAT') {
      idatParts.push(data);
    }

    offset += 12 + length;
  }

  const totalIdat = idatParts.reduce((sum, p) => sum + p.length, 0);
  const combinedIdat = new Uint8Array(totalIdat);
  let cursor = 0;
  for (const part of idatParts) {
    combinedIdat.set(part, cursor);
    cursor += part.length;
  }

  const scanlines = new Uint8Array(inflateSync(combinedIdat));
  return { width, height, bitDepth, colorType, palette, scanlines, chunks };
}

function getPixelRgb(
  img: DecodedIndexedPng,
  x: number,
  y: number
): readonly [number, number, number] {
  const stride = 1 + img.width;
  const paletteIndex = img.scanlines[y * stride + 1 + x]!;
  return img.palette[paletteIndex]!;
}

const BASE_INPUT: RemittanceReceiptImageInput = {
  referenceCode: 'PSL-2026-849201',
  status: 'paid',
  recipientName: 'Maria Fernanda Lopez',
  destinationLabel: 'Banco Pichincha · Quito, EC',
  maskedAccount: '**** 4821',
  sendDisplay: '€200.00 EUR',
  feeDisplay: '€1.50 EUR',
  fxRateDisplay: '1 EUR = 1.08 USD',
  receiveDisplay: '€198.50 EUR',
  settledAt: '2026-12-25T15:30:00Z',
  referralCode: 'MAMA_50',
};

describe('receipt-image indexed PNG and INV-23 layout guards', () => {
  test('encodes valid 8-bit indexed palette PNG (colorType=3 + PLTE) with zero-filter scanlines', () => {
    const png = renderRemittanceReceiptPng(BASE_INPUT);
    const decoded = decodeIndexedPng(png);

    expect(decoded.width).toBe(720);
    expect(decoded.height).toBe(380 + 7 * 40);
    expect(decoded.bitDepth).toBe(8);
    expect(decoded.colorType).toBe(3);
    expect(decoded.chunks).toEqual(['IHDR', 'PLTE', 'IDAT', 'IEND']);
    expect(decoded.scanlines.length).toBe(decoded.height * (1 + decoded.width));

    const stride = 1 + decoded.width;
    for (let y = 0; y < decoded.height; y += 1) {
      expect(decoded.scanlines[y * stride]).toBe(0);
    }
  });

  test('INV-23 renders status-matched pill backgrounds for paid, processing, pending, and failed', () => {
    const expectedBg: Record<
      RemittanceReceiptImageInput['status'],
      readonly [number, number, number]
    > = {
      paid: [230, 244, 234],
      processing: [254, 243, 199],
      pending: [241, 245, 249],
      failed: [254, 226, 226],
    };

    for (const [status, rgb] of Object.entries(expectedBg) as Array<
      [RemittanceReceiptImageInput['status'], readonly [number, number, number]]
    >) {
      const decoded = decodeIndexedPng(renderRemittanceReceiptPng({ ...BASE_INPUT, status }));
      expect(getPixelRgb(decoded, 500, 48)).toEqual(rgb);

      const svg = renderRemittanceReceiptSvg({ ...BASE_INPUT, status });
      expect(svg).toContain('<svg');
    }
  });

  test('INV-23 bounds text dynamically by availableWidthPx so long strings never overflow or collide with labels', () => {
    const longInput: RemittanceReceiptImageInput = {
      ...BASE_INPUT,
      brandName: 'SUPERLONGPASILLOBRANDNAMEEXCEEDINGHEADERBOX1234567890',
      referenceCode: 'REF-1234567890-ABCDEFGHIJKLMNOPQRSTUVWXYZ-9999999999',
      recipientName: 'ALEJANDRO MAXIMILIANO DE LA CRUZ VILLAVICENCIO MONTERO QUITO ECUADOR',
      receiveDisplay: '$999,999,999,999,999.99 USD',
    };
    const decoded = decodeIndexedPng(renderRemittanceReceiptPng(longInput));

    expect(getPixelRgb(decoded, 500, 48)).toEqual([230, 244, 234]);

    for (let x = 0; x < 20; x += 1) {
      expect(getPixelRgb(decoded, x, 170)).toEqual([248, 250, 252]);
      expect(getPixelRgb(decoded, 700 + x, 170)).toEqual([248, 250, 252]);
    }

    const rowY = 236;
    for (let x = 195; x <= 204; x += 1) {
      for (let y = rowY; y < rowY + 14; y += 1) {
        expect(getPixelRgb(decoded, x, y)).toEqual([255, 255, 255]);
      }
    }

    const totalY = 248 + 7 * 40;
    for (let x = 160; x <= 190; x += 1) {
      for (let y = totalY; y < totalY + 28; y += 1) {
        expect(getPixelRgb(decoded, x, y)).toEqual([255, 255, 255]);
      }
    }
  });

  test('INV-23 renders euro, underscore, and middot glyphs as non-blank pixels', () => {
    const withGlyphs = decodeIndexedPng(
      renderRemittanceReceiptPng({
        ...BASE_INPUT,
        referenceCode: '€_·',
      })
    );
    const blankRef = decodeIndexedPng(
      renderRemittanceReceiptPng({
        ...BASE_INPUT,
        referenceCode: '   ',
      })
    );

    let diffPixels = 0;
    const stride = 1 + withGlyphs.width;
    for (let y = 160; y < 200; y += 1) {
      for (let x = 280; x < 440; x += 1) {
        if (withGlyphs.scanlines[y * stride + 1 + x] !== blankRef.scanlines[y * stride + 1 + x]) {
          diffPixels += 1;
        }
      }
    }
    expect(diffPixels).toBeGreaterThan(200);
  });
});
