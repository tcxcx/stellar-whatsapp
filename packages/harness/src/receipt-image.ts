import { deflateSync } from 'node:zlib';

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
  readonly rgb: readonly [number, number, number];
} {
  switch (status) {
    case 'paid':
      return { label: 'COMPLETADO', bg: '#E6F4EA', fg: '#1E6B38', rgb: [30, 107, 56] };
    case 'processing':
      return { label: 'EN PROCESO', bg: '#FEF3C7', fg: '#92400E', rgb: [146, 64, 14] };
    case 'failed':
      return { label: 'RECHAZADO', bg: '#FEE2E2', fg: '#991B1B', rgb: [153, 27, 27] };
    default:
      return { label: 'PENDIENTE', bg: '#F3F4F6', fg: '#374151', rgb: [55, 65, 81] };
  }
}

export function renderRemittanceReceiptSvg(input: RemittanceReceiptImageInput): string {
  const brand = input.brandName?.trim() || 'Pasillo';
  const st = statusMeta(input.status);
  const referralBanner =
    input.referralBannerText?.trim() ||
    (input.referralCode
      ? `Refiere a tus amigos con codigo ${input.referralCode} y ahorra en comisiones`
      : 'Envia dinero por WhatsApp sin comisiones ocultas');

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
  '.': ['00000', '00000', '00000', '00000', '00000', '01100', '01100'],
  '\u00b7': ['00000', '00000', '00100', '01110', '00100', '00000', '00000'],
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

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) {
    c = (CRC32_TABLE[(c ^ b) & 0xff] ?? 0) ^ (c >>> 8);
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
  const crcInput = chunk.subarray(4, 8 + data.length);
  view.setUint32(8 + data.length, crc32(crcInput), false);
  return chunk;
}

function foldAsciiUpper(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase();
}

export function renderRemittanceReceiptPng(input: RemittanceReceiptImageInput): Uint8Array {
  const width = 720;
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
  const pixels = new Uint8Array(width * height * 3);

  const fillRect = (
    x0: number,
    y0: number,
    w: number,
    h: number,
    rgb: readonly [number, number, number]
  ) => {
    const startX = Math.max(0, Math.floor(x0));
    const startY = Math.max(0, Math.floor(y0));
    const endX = Math.min(width, Math.floor(x0 + w));
    const endY = Math.min(height, Math.floor(y0 + h));
    for (let y = startY; y < endY; y += 1) {
      for (let x = startX; x < endX; x += 1) {
        const idx = (y * width + x) * 3;
        pixels[idx] = rgb[0];
        pixels[idx + 1] = rgb[1];
        pixels[idx + 2] = rgb[2];
      }
    }
  };

  const drawText = (
    raw: string,
    x: number,
    y: number,
    scale: number,
    rgb: readonly [number, number, number],
    align: 'left' | 'center' | 'right' = 'left'
  ) => {
    const text = foldAsciiUpper(raw).slice(0, 46);
    const charAdvance = 6 * scale;
    const totalW = Math.max(0, text.length * charAdvance - scale);
    let cursorX = x;
    if (align === 'center') cursorX = Math.floor(x - totalW / 2);
    if (align === 'right') cursorX = Math.floor(x - totalW);

    for (const ch of text) {
      const glyph = FONT_5X7[ch] ?? FONT_5X7[' ']!;
      for (let gy = 0; gy < 7; gy += 1) {
        const row = glyph[gy] ?? '00000';
        for (let gx = 0; gx < 5; gx += 1) {
          if (row[gx] === '1') {
            fillRect(cursorX + gx * scale, y + gy * scale, scale, scale, rgb);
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
      ? `REFIERE Y GANA · CODIGO ${input.referralCode}`
      : 'ENVIA DINERO POR WHATSAPP CON PASILLO');

  fillRect(0, 0, width, height, [248, 250, 252]);
  fillRect(20, 20, width - 40, height - 40, [255, 255, 255]);
  fillRect(20, 20, width - 40, 86, [15, 23, 42]);
  drawText(brand, 48, 42, 4, [255, 255, 255], 'left');
  drawText('COMPROBANTE OFICIAL', 48, 78, 2, [148, 163, 184], 'left');

  fillRect(496, 44, 176, 36, [230, 244, 234]);
  drawText(st.label, 584, 55, 2, st.rgb, 'center');

  fillRect(48, 124, 624, 88, [241, 245, 249]);
  drawText('NUMERO DE REFERENCIA', 360, 138, 2, [71, 85, 105], 'center');
  drawText(input.referenceCode, 360, 166, 4, [15, 23, 42], 'center');

  rows.forEach(([label, value], index) => {
    const y = 236 + index * 40;
    drawText(label, 48, y, 2, [100, 116, 139], 'left');
    drawText(value, 672, y, 2, [15, 23, 42], 'right');
    fillRect(48, y + 24, 624, 1, [226, 232, 240]);
  });

  const totalY = 248 + rows.length * 40;
  drawText('RECIBE', 48, totalY + 4, 3, [15, 23, 42], 'left');
  drawText(input.receiveDisplay, 672, totalY, 4, [15, 118, 110], 'right');

  const bannerY = totalY + 48;
  fillRect(48, bannerY, 624, 52, [236, 253, 245]);
  drawText(referralBanner, 360, bannerY + 19, 2, [6, 95, 70], 'center');

  const rawScanlines = new Uint8Array(height * (1 + width * 3));
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (1 + width * 3);
    rawScanlines[rowStart] = 0;
    rawScanlines.set(pixels.subarray(y * width * 3, (y + 1) * width * 3), rowStart + 1);
  }
  const compressed = deflateSync(rawScanlines, { level: 6 });

  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, width, false);
  ihdrView.setUint32(4, height, false);
  ihdr[8] = 8;
  ihdr[9] = 2;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const signature = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdrChunk = makePngChunk('IHDR', ihdr);
  const idatChunk = makePngChunk('IDAT', compressed);
  const iendChunk = makePngChunk('IEND', new Uint8Array(0));

  const png = new Uint8Array(
    signature.length + ihdrChunk.length + idatChunk.length + iendChunk.length
  );
  let offset = 0;
  for (const part of [signature, ihdrChunk, idatChunk, iendChunk]) {
    png.set(part, offset);
    offset += part.length;
  }
  return png;
}
