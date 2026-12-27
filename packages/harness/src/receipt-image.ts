import { constants as zlibConstants, deflateSync } from 'node:zlib';
import * as nodeZlib from 'node:zlib';

export interface RemittanceReceiptImageInput {
  readonly referenceCode: string;
  readonly status: 'paid' | 'processing' | 'pending' | 'failed';
  readonly recipientName: string;
  readonly destinationLabel: string;
  readonly maskedAccount?: string;
  readonly sendDisplay: string;
  readonly feeDisplay: string;
  readonly fxRateDisplay: string;
  readonly receiveDisplay: string;
  readonly settledAt: string;
  readonly referralCode?: string;
  readonly referralBannerText?: string;
  readonly brandName?: string;
}

const PALETTE = {
  outerBg: 0,
  cardBg: 1,
  inkDark: 2,
  headerMuted: 3,
  softSurface: 4,
  slateMuted: 5,
  labelGray: 6,
  divider: 7,
  brandTeal: 8,
  bannerBg: 9,
  bannerFg: 10,
  paidBg: 11,
  paidFg: 12,
  processingBg: 13,
  processingFg: 14,
  failedBg: 15,
  failedFg: 16,
  pendingFg: 17,
} as const;

const PALETTE_RGB: ReadonlyArray<readonly [number, number, number]> = [
  [248, 250, 252],
  [255, 255, 255],
  [15, 23, 42],
  [148, 163, 184],
  [241, 245, 249],
  [71, 85, 105],
  [100, 116, 139],
  [226, 232, 240],
  [15, 118, 110],
  [236, 253, 245],
  [6, 95, 70],
  [230, 244, 234],
  [30, 107, 56],
  [254, 243, 199],
  [146, 64, 14],
  [254, 226, 226],
  [153, 27, 27],
  [55, 65, 81],
];

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function statusMeta(status: RemittanceReceiptImageInput['status']): {
  readonly label: string;
  readonly bg: string;
  readonly fg: string;
  readonly bgIdx: number;
  readonly fgIdx: number;
} {
  switch (status) {
    case 'paid':
      return {
        label: 'COMPLETADO',
        bg: '#E6F4EA',
        fg: '#1E6B38',
        bgIdx: PALETTE.paidBg,
        fgIdx: PALETTE.paidFg,
      };
    case 'processing':
      return {
        label: 'EN PROCESO',
        bg: '#FEF3C7',
        fg: '#92400E',
        bgIdx: PALETTE.processingBg,
        fgIdx: PALETTE.processingFg,
      };
    case 'failed':
      return {
        label: 'RECHAZADO',
        bg: '#FEE2E2',
        fg: '#991B1B',
        bgIdx: PALETTE.failedBg,
        fgIdx: PALETTE.failedFg,
      };
    default:
      return {
        label: 'PENDIENTE',
        bg: '#F1F5F9',
        fg: '#374151',
        bgIdx: PALETTE.softSurface,
        fgIdx: PALETTE.pendingFg,
      };
  }
}

export function renderRemittanceReceiptSvg(input: RemittanceReceiptImageInput): string {
  const brand = input.brandName?.trim() || 'Pasillo';
  const st = statusMeta(input.status);
  const referralBanner =
    input.referralBannerText?.trim() ||
    (input.referralCode
      ? `Código de invitación a Pasillo · ${input.referralCode}`
      : 'Pasillo · WhatsApp');

  const rows: ReadonlyArray<readonly [string, string]> = [
    ['Beneficiario', input.recipientName],
    ['Destino', input.destinationLabel],
    ...(input.maskedAccount ? ([['Cuenta / Ref', input.maskedAccount]] as const) : []),
    ['Fecha', input.settledAt],
    ['Enviaste', input.sendDisplay],
    ['Comision', input.feeDisplay],
    ['Tipo de cambio', input.fxRateDisplay],
  ];

  const rowMarkup = rows
    .map(([label, value], index) => {
      const y = 252 + index * 38;
      return `
  <text x="48" y="${y}" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif" font-size="16" fill="#64748B">${escapeXml(label)}</text>
  <text x="672" y="${y}" text-anchor="end" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif" font-size="16" font-weight="600" fill="#0F172A">${escapeXml(value)}</text>
  <line x1="48" y1="${y + 14}" x2="672" y2="${y + 14}" stroke="#E2E8F0" stroke-width="1"/>`;
    })
    .join('');

  const totalY = 252 + rows.length * 38 + 26;
  const referralY = totalY + 46;
  const height = referralY + 96;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="720" height="${height}" viewBox="0 0 720 ${height}">
  <rect width="720" height="${height}" rx="20" fill="#F8FAFC"/>
  <rect x="20" y="20" width="680" height="${height - 40}" rx="16" fill="#FFFFFF" stroke="#E2E8F0" stroke-width="1.5"/>
  <rect x="20" y="20" width="680" height="86" rx="16" fill="#0F172A"/>
  <text x="48" y="64" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif" font-size="26" font-weight="700" fill="#FFFFFF">${escapeXml(brand)}</text>
  <text x="48" y="88" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif" font-size="13" fill="#94A3B8">Comprobante oficial de envio</text>
  <rect x="526" y="45" width="146" height="34" rx="17" fill="${st.bg}"/>
  <text x="599" y="67" text-anchor="middle" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif" font-size="13" font-weight="700" fill="${st.fg}">${st.label}</text>
  <rect x="48" y="128" width="624" height="84" rx="12" fill="#F1F5F9" stroke="#CBD5E1" stroke-width="1"/>
  <text x="360" y="154" text-anchor="middle" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif" font-size="12" font-weight="600" fill="#475569">NUMERO DE REFERENCIA</text>
  <text x="360" y="194" text-anchor="middle" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="30" font-weight="700" letter-spacing="2" fill="#0F172A">${escapeXml(input.referenceCode)}</text>${rowMarkup}
  <text x="48" y="${totalY}" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif" font-size="19" font-weight="700" fill="#0F172A">Beneficiario recibe</text>
  <text x="672" y="${totalY}" text-anchor="end" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif" font-size="24" font-weight="800" fill="#0F766E">${escapeXml(input.receiveDisplay)}</text>
  <rect x="48" y="${referralY}" width="624" height="62" rx="12" fill="#ECFDF5" stroke="#6EE7B7" stroke-width="1"/>
  <text x="360" y="${referralY + 37}" text-anchor="middle" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif" font-size="14" font-weight="600" fill="#065F46">${escapeXml(referralBanner)}</text>
</svg>`;
}

const FONT_5X7: Readonly<Record<string, readonly string[]>> = {
  ' ': ['00000', '00000', '00000', '00000', '00000', '00000', '00000'],
  '-': ['00000', '00000', '00000', '11111', '00000', '00000', '00000'],
  _: ['00000', '00000', '00000', '00000', '00000', '00000', '11111'],
  '.': ['00000', '00000', '00000', '00000', '00000', '01100', '01100'],
  '\u00b7': ['00000', '00000', '00100', '01110', '00100', '00000', '00000'],
  '\u20ac': ['00111', '01000', '11110', '01000', '11110', '01000', '00111'],
  ',': ['00000', '00000', '00000', '00000', '00110', '00100', '01000'],
  ':': ['00000', '01100', '01100', '00000', '01100', '01100', '00000'],
  '/': ['00001', '00010', '00010', '00100', '01000', '01000', '10000'],
  $: ['00100', '01111', '10100', '01110', '00101', '11110', '00100'],
  '%': ['11001', '11010', '00010', '00100', '01000', '01011', '10011'],
  '+': ['00000', '00100', '00100', '11111', '00100', '00100', '00000'],
  '=': ['00000', '00000', '11111', '00000', '11111', '00000', '00000'],
  '*': ['00000', '10101', '01110', '11111', '01110', '10101', '00000'],
  '(': ['00010', '00100', '01000', '01000', '01000', '00100', '00010'],
  ')': ['01000', '00100', '00010', '00010', '00010', '00100', '01000'],
  '0': ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
  '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  '2': ['01110', '10001', '00001', '00010', '00100', '01000', '11111'],
  '3': ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
  '4': ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  '5': ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  '6': ['00110', '01000', '10000', '11110', '10001', '10001', '01110'],
  '7': ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  '8': ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  '9': ['01110', '10001', '10001', '01111', '00001', '00010', '01100'],
  A: ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
  B: ['11110', '10001', '10001', '11110', '10001', '10001', '11110'],
  C: ['01110', '10001', '10000', '10000', '10000', '10001', '01110'],
  D: ['11100', '10010', '10001', '10001', '10001', '10010', '11100'],
  E: ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
  F: ['11111', '10000', '10000', '11110', '10000', '10000', '10000'],
  G: ['01110', '10001', '10000', '10111', '10001', '10001', '01110'],
  H: ['10001', '10001', '10001', '11111', '10001', '10001', '10001'],
  I: ['01110', '00100', '00100', '00100', '00100', '00100', '01110'],
  J: ['00111', '00010', '00010', '00010', '10010', '10010', '01100'],
  K: ['10001', '10010', '10100', '11000', '10100', '10010', '10001'],
  L: ['10000', '10000', '10000', '10000', '10000', '10000', '11111'],
  M: ['10001', '11011', '10101', '10101', '10001', '10001', '10001'],
  N: ['10001', '11001', '10101', '10011', '10001', '10001', '10001'],
  O: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
  P: ['11110', '10001', '10001', '11110', '10000', '10000', '10000'],
  Q: ['01110', '10001', '10001', '10001', '10101', '10010', '01101'],
  R: ['11110', '10001', '10001', '11110', '10100', '10010', '10001'],
  S: ['01111', '10000', '10000', '01110', '00001', '00001', '11110'],
  T: ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
  U: ['10001', '10001', '10001', '10001', '10001', '10001', '01110'],
  V: ['10001', '10001', '10001', '10001', '10001', '01010', '00100'],
  W: ['10001', '10001', '10001', '10101', '10101', '11011', '10001'],
  X: ['10001', '10001', '01010', '00100', '01010', '10001', '10001'],
  Y: ['10001', '10001', '01010', '00100', '00100', '00100', '00100'],
  Z: ['11111', '00001', '00010', '00100', '01000', '10000', '11111'],
};

const COMPILED_FONT: ReadonlyMap<number, Uint8Array> = (() => {
  const map = new Map<number, Uint8Array>();
  for (const [ch, rows] of Object.entries(FONT_5X7)) {
    const bits = new Uint8Array(7);
    for (let gy = 0; gy < 7; gy += 1) {
      const row = rows[gy] ?? '00000';
      let mask = 0;
      for (let gx = 0; gx < 5; gx += 1) {
        if (row.charCodeAt(gx) === 49) {
          mask |= 1 << (4 - gx);
        }
      }
      bits[gy] = mask;
    }
    map.set(ch.charCodeAt(0), bits);
  }
  return map;
})();

const EMPTY_GLYPH = COMPILED_FONT.get(32)!;

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

const NATIVE_CRC32: ((bytes: Uint8Array) => number) | null = (() => {
  const zlibCrc = (nodeZlib as { crc32?: (data: Uint8Array) => number }).crc32;
  if (typeof zlibCrc === 'function') {
    return (bytes: Uint8Array) => zlibCrc(bytes) >>> 0;
  }
  const bunHash = (globalThis as { Bun?: { hash?: { crc32?: (data: Uint8Array) => number } } }).Bun
    ?.hash?.crc32;
  if (typeof bunHash === 'function') {
    return (bytes: Uint8Array) => bunHash(bytes) >>> 0;
  }
  return null;
})();

function crc32(bytes: Uint8Array): number {
  if (NATIVE_CRC32) {
    return NATIVE_CRC32(bytes);
  }
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    c = (CRC32_TABLE[(c ^ bytes[i]!) & 0xff] ?? 0) ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, data: Uint8Array): Uint8Array {
  const chunk = new Uint8Array(12 + data.length);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i += 1) {
    chunk[4 + i] = type.charCodeAt(i);
  }
  chunk.set(data, 8);
  view.setUint32(8 + data.length, crc32(chunk.subarray(4, 8 + data.length)), false);
  return chunk;
}

const PNG_SIGNATURE = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
const PLTE_CHUNK = (() => {
  const plteData = new Uint8Array(PALETTE_RGB.length * 3);
  for (let i = 0; i < PALETTE_RGB.length; i += 1) {
    const rgb = PALETTE_RGB[i]!;
    plteData[i * 3] = rgb[0];
    plteData[i * 3 + 1] = rgb[1];
    plteData[i * 3 + 2] = rgb[2];
  }
  return makePngChunk('PLTE', plteData);
})();
const IEND_CHUNK = makePngChunk('IEND', new Uint8Array(0));

function foldAsciiUpper(raw: string): string {
  for (let i = 0; i < raw.length; i += 1) {
    if (raw.charCodeAt(i) > 127) {
      return raw
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toUpperCase();
    }
  }
  return raw.toUpperCase();
}

let scratchScanlines = new Uint8Array(0);

function acquireScanlines(byteLength: number): Uint8Array {
  if (scratchScanlines.length < byteLength) {
    scratchScanlines = new Uint8Array(byteLength);
  } else {
    scratchScanlines.fill(0, 0, byteLength);
  }
  return scratchScanlines.subarray(0, byteLength);
}

export function renderRemittanceReceiptPng(input: RemittanceReceiptImageInput): Uint8Array {
  const width = 720;
  const stride = 1 + width;
  const rows: ReadonlyArray<readonly [string, string]> = [
    ['BENEFICIARIO', input.recipientName],
    ['DESTINO', input.destinationLabel],
    ...(input.maskedAccount ? ([['CUENTA', input.maskedAccount]] as const) : []),
    ['FECHA', input.settledAt.slice(0, 19).replace('T', ' ')],
    ['ENVIASTE', input.sendDisplay],
    ['COMISION', input.feeDisplay],
    ['CAMBIO', input.fxRateDisplay],
  ];
  const height = 380 + rows.length * 40;
  const scanlines = acquireScanlines(height * stride);

  const fillRect = (x0: number, y0: number, w: number, h: number, colorIdx: number) => {
    const startX = Math.max(0, Math.floor(x0));
    const startY = Math.max(0, Math.floor(y0));
    const endX = Math.min(width, Math.floor(x0 + w));
    const endY = Math.min(height, Math.floor(y0 + h));
    if (startX >= endX || startY >= endY) return;
    const fillStart = 1 + startX;
    const fillEnd = 1 + endX;
    for (let y = startY; y < endY; y += 1) {
      const rowBase = y * stride;
      scanlines.fill(colorIdx, rowBase + fillStart, rowBase + fillEnd);
    }
  };

  const drawText = (
    raw: string,
    x: number,
    y: number,
    scale: number,
    colorIdx: number,
    availableWidthPx: number,
    align: 'left' | 'center' | 'right' = 'left'
  ) => {
    const charAdvance = 6 * scale;
    const maxChars = Math.max(0, Math.floor(availableWidthPx / charAdvance));
    if (maxChars === 0) return;

    const text = foldAsciiUpper(raw).slice(0, maxChars);
    if (text.length === 0) return;

    const totalW = Math.max(0, text.length * charAdvance - scale);
    let cursorX = x;
    if (align === 'center') cursorX = Math.floor(x - totalW / 2);
    if (align === 'right') cursorX = Math.floor(x - totalW);

    for (let i = 0; i < text.length; i += 1) {
      const glyph = COMPILED_FONT.get(text.charCodeAt(i)) ?? EMPTY_GLYPH;
      for (let gy = 0; gy < 7; gy += 1) {
        const mask = glyph[gy]!;
        if (mask === 0) continue;
        const py0 = y + gy * scale;
        const pyEnd = Math.min(height, py0 + scale);
        const pyStart = Math.max(0, py0);
        if (pyStart >= pyEnd) continue;

        let gx = 0;
        while (gx < 5) {
          if ((mask & (1 << (4 - gx))) === 0) {
            gx += 1;
            continue;
          }
          const runStart = gx;
          while (gx < 5 && (mask & (1 << (4 - gx))) !== 0) {
            gx += 1;
          }
          const pxStart = Math.max(0, cursorX + runStart * scale);
          const pxEnd = Math.min(width, cursorX + gx * scale);
          if (pxStart >= pxEnd) continue;
          const fStart = 1 + pxStart;
          const fEnd = 1 + pxEnd;
          for (let py = pyStart; py < pyEnd; py += 1) {
            const rowBase = py * stride;
            for (let px = fStart; px < fEnd; px += 1) {
              scanlines[rowBase + px] = colorIdx;
            }
          }
        }
      }
      cursorX += charAdvance;
    }
  };

  const brand = input.brandName?.trim() || 'PASILLO';
  const st = statusMeta(input.status);
  const referralBanner =
    input.referralBannerText?.trim() ||
    (input.referralCode
      ? `CODIGO DE INVITACION ${input.referralCode}`
      : 'ENVIA DINERO POR WHATSAPP CON PASILLO');

  fillRect(20, 20, width - 40, height - 40, PALETTE.cardBg);
  fillRect(20, 20, width - 40, 86, PALETTE.inkDark);
  drawText(brand, 48, 42, 4, PALETTE.cardBg, 432, 'left');
  drawText('COMPROBANTE OFICIAL', 48, 78, 2, PALETTE.headerMuted, 432, 'left');

  fillRect(496, 44, 176, 36, st.bgIdx);
  drawText(st.label, 584, 55, 2, st.fgIdx, 160, 'center');

  fillRect(48, 124, 624, 88, PALETTE.softSurface);
  drawText('NUMERO DE REFERENCIA', 360, 138, 2, PALETTE.slateMuted, 592, 'center');
  drawText(input.referenceCode, 360, 166, 4, PALETTE.inkDark, 592, 'center');

  for (let index = 0; index < rows.length; index += 1) {
    const [label, value] = rows[index]!;
    const y = 236 + index * 40;
    const labelWidthPx = Math.min(180, label.length * 12);
    const valueAvailablePx = Math.max(0, 672 - (48 + labelWidthPx + 16));
    drawText(label, 48, y, 2, PALETTE.labelGray, 180, 'left');
    drawText(value, 672, y, 2, PALETTE.inkDark, valueAvailablePx, 'right');
    fillRect(48, y + 24, 624, 1, PALETTE.divider);
  }

  const totalY = 248 + rows.length * 40;
  drawText('RECIBE', 48, totalY + 4, 3, PALETTE.inkDark, 144, 'left');
  drawText(input.receiveDisplay, 672, totalY, 4, PALETTE.brandTeal, 464, 'right');

  const bannerY = totalY + 48;
  fillRect(48, bannerY, 624, 52, PALETTE.bannerBg);
  drawText(referralBanner, 360, bannerY + 19, 2, PALETTE.bannerFg, 592, 'center');

  const compressed = deflateSync(scanlines, { level: 1, strategy: zlibConstants.Z_RLE });

  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, width, false);
  ihdrView.setUint32(4, height, false);
  ihdr[8] = 8;
  ihdr[9] = 3;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const ihdrChunk = makePngChunk('IHDR', ihdr);
  const idatChunk = makePngChunk('IDAT', compressed);

  const png = new Uint8Array(
    PNG_SIGNATURE.length +
      ihdrChunk.length +
      PLTE_CHUNK.length +
      idatChunk.length +
      IEND_CHUNK.length
  );
  let offset = 0;
  png.set(PNG_SIGNATURE, offset);
  offset += PNG_SIGNATURE.length;
  png.set(ihdrChunk, offset);
  offset += ihdrChunk.length;
  png.set(PLTE_CHUNK, offset);
  offset += PLTE_CHUNK.length;
  png.set(idatChunk, offset);
  offset += idatChunk.length;
  png.set(IEND_CHUNK, offset);
  return png;
}
