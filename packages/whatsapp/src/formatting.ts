const FENCED_CODE_BLOCK_RE = /```[\s\S]*?```/g;
const CODE_BLOCK_SENTINEL_RE = /@@WA_CODE_BLOCK_(\d+)@@/g;
const SLACK_MAILTO_LINK_RE = /<mailto:([^|>]+)(?:\|[^>]*)?>/gi;
const SLACK_LABELED_URL_RE = /<(https?:\/\/[^|>]+)\|([^>]+)>/gi;
const SLACK_BARE_URL_RE = /<(https?:\/\/[^>]+)>/gi;
const MARKDOWN_HTTP_LINK_RE = /\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/gi;
const MARKDOWN_MAILTO_LINK_RE = /\[([^\]]+)\]\(mailto:([^)\s]+)\)/gi;
const MARKDOWN_HEADING_RE = /^[ \t]{0,3}#{1,6}[ \t]+(.+?)[ \t]*#*$/gm;
const MARKDOWN_ASTERISK_BULLET_RE = /^([ \t]*)\*[ \t]+/gm;
const MARKDOWN_BOLD_ITALIC_RE = /\*\*\*([^*\n]+?)\*\*\*/g;
const MARKDOWN_BOLD_RE = /\*\*([^*\n]+?)\*\*/g;
const MARKDOWN_UNDERSCORE_BOLD_RE = /(^|[^\w])__([^_\n]+?)__(?=$|[^\w])/g;
const MARKDOWN_STRIKETHROUGH_RE = /~~([^~\n]+?)~~/g;
const INLINE_BACKTICK_RE = /`([^`\n]+)`/g;
const HORIZONTAL_RULE_RE = /^[ \t]*(?:-{3,}|\*{3,}|_{3,})[ \t]*$/gm;
const EXCESS_NEWLINES_RE = /\n{3,}/g;
const TABLE_SEPARATOR_CELL_RE = /^:?-{2,}:?$/;

export const WHATSAPP_MAX_TEXT_LENGTH = 4096;

function stripOuterAsterisks(value: string): string {
  return value.trim().replace(/^\*+/, '').replace(/\*+$/, '').trim();
}

export function waBold(value: string): string {
  const cleaned = stripOuterAsterisks(value).replace(/\*{2,}/g, '*');
  const bounded = stripOuterAsterisks(cleaned);
  return bounded ? `*${bounded}*` : '';
}

function splitMarkdownTableRow(line: string): string[] | null {
  const trimmed = line.trim();
  if (!trimmed.includes('|')) return null;

  let inner = trimmed;
  if (inner.startsWith('|')) inner = inner.slice(1);
  if (inner.endsWith('|') && !inner.endsWith('\\|')) inner = inner.slice(0, -1);

  const cells: string[] = [];
  let current = '';
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i]!;
    if (ch === '\\' && inner[i + 1] === '|') {
      current += '|';
      i += 1;
      continue;
    }
    if (ch === '|') {
      cells.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());
  return cells.length >= 2 ? cells : null;
}

function convertMarkdownTablesToBullets(text: string): string {
  if (!text.includes('|')) return text;

  const lines = text.split('\n');
  const out: string[] = [];

  for (let i = 0; i < lines.length; i += 1) {
    const headerCells = i + 1 < lines.length ? splitMarkdownTableRow(lines[i]!) : null;
    const sepCells = headerCells ? splitMarkdownTableRow(lines[i + 1]!) : null;
    const isTable =
      headerCells !== null &&
      sepCells !== null &&
      sepCells.length >= 2 &&
      sepCells.every((cell) => TABLE_SEPARATOR_CELL_RE.test(cell));

    if (!isTable) {
      out.push(lines[i]!);
      continue;
    }

    const dataRows: string[][] = [];
    let j = i + 2;
    while (j < lines.length) {
      const parsedRow = splitMarkdownTableRow(lines[j]!);
      if (!parsedRow) break;
      dataRows.push(parsedRow);
      j += 1;
    }

    if (dataRows.length === 0) {
      out.push(lines[i]!);
      continue;
    }

    for (const row of dataRows) {
      const lead = row[0] ?? '';
      if (headerCells.length <= 2 && row.length <= 2) {
        const value = row[1] ?? '';
        if (lead && value) {
          out.push(`- *${stripOuterAsterisks(lead)}*: ${value}`);
        } else if (lead || value) {
          out.push(`- ${lead || value}`);
        }
        continue;
      }

      const details: string[] = [];
      for (let col = 1; col < row.length; col += 1) {
        const cell = row[col] ?? '';
        if (!cell) continue;
        const header = headerCells[col] ? stripOuterAsterisks(headerCells[col]!) : '';
        details.push(header ? `${header}: ${cell}` : cell);
      }

      if (lead && details.length > 0) {
        out.push(`- *${stripOuterAsterisks(lead)}* · ${details.join(' · ')}`);
      } else if (lead) {
        out.push(`- *${stripOuterAsterisks(lead)}*`);
      } else if (details.length > 0) {
        out.push(`- ${details.join(' · ')}`);
      }
    }

    i = j - 1;
  }

  return out.join('\n');
}

export function formatWhatsAppMarkdown(input: string): string {
  if (!input) return input;

  const codeBlocks: string[] = [];
  let text = input.replace(FENCED_CODE_BLOCK_RE, (block) => {
    const idx = codeBlocks.length;
    codeBlocks.push(block);
    return `@@WA_CODE_BLOCK_${idx}@@`;
  });

  text = text.replace(SLACK_MAILTO_LINK_RE, '$1');
  text = text.replace(SLACK_LABELED_URL_RE, (_match, rawUrl: string, rawLabel: string) => {
    const url = rawUrl.trim();
    const label = rawLabel.trim();
    return !label || label === url ? url : `${label}: ${url}`;
  });
  text = text.replace(SLACK_BARE_URL_RE, '$1');

  text = text.replace(MARKDOWN_HTTP_LINK_RE, (_match, rawLabel: string, rawUrl: string) => {
    const url = rawUrl.trim();
    const label = rawLabel.trim();
    return !label || label === url ? url : `${label}: ${url}`;
  });
  text = text.replace(MARKDOWN_MAILTO_LINK_RE, (_match, rawLabel: string, rawEmail: string) => {
    const email = rawEmail.trim();
    const label = rawLabel.trim();
    return !label || label === email ? email : `${label}: ${email}`;
  });

  text = text.replace(MARKDOWN_HEADING_RE, (_match, rawHeading: string) => {
    const cleanHeading = rawHeading
      .trim()
      .replace(/^\*{1,3}(.+?)\*{1,3}$/, '$1')
      .trim();
    return cleanHeading ? `*${cleanHeading}*` : '';
  });

  text = text.replace(MARKDOWN_ASTERISK_BULLET_RE, '$1- ');
  text = text.replace(MARKDOWN_BOLD_ITALIC_RE, '*$1*');
  text = text.replace(MARKDOWN_BOLD_RE, '*$1*');
  text = text.replace(MARKDOWN_UNDERSCORE_BOLD_RE, '$1*$2*');
  text = text.replace(MARKDOWN_STRIKETHROUGH_RE, '~$1~');
  text = text.replace(INLINE_BACKTICK_RE, '$1');
  text = convertMarkdownTablesToBullets(text);

  const hadHorizontalRule = HORIZONTAL_RULE_RE.test(text);
  HORIZONTAL_RULE_RE.lastIndex = 0;
  if (hadHorizontalRule) {
    text = text.replace(HORIZONTAL_RULE_RE, '').replace(EXCESS_NEWLINES_RE, '\n\n').trim();
  }

  if (codeBlocks.length > 0) {
    text = text.replace(
      CODE_BLOCK_SENTINEL_RE,
      (_match, rawIdx: string) => codeBlocks[Number(rawIdx)] ?? ''
    );
  }

  return text.trim();
}

export function stripDuplicateCtaUrlFromText(text: string, ctaUrl: string): string {
  const cleanUrl = ctaUrl.trim();
  if (!text || !cleanUrl) return text.trim();
  const escaped = cleanUrl.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const stripped = text
    .replace(new RegExp(`(?:^|\\s)${escaped}(?=$|\\s|[.,;!?])`, 'g'), ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .replace(/[:：؛\-–—]+\s*$/, '')
    .trim()
    .replace(
      /(?:(?:^|\s)(?:aquí|aqui|here|ici|hier|qui|burada|buradan|tutaj|tu|här|her|täällä|tästä|di\s+sini|sini|tại\s+đây|здесь|тут|هنا|여기에서|여기서|여기|यहाँ|यहां)|(?:こちらから|こちら|点击这里|这里))\s*$/iu,
      ''
    )
    .trim();
  return stripped;
}

export function splitWhatsAppMessage(
  input: string,
  maxChars = WHATSAPP_MAX_TEXT_LENGTH
): readonly string[] {
  const normalized = input.trim();
  if (!normalized) return [];
  if (normalized.length <= maxChars) return [normalized];

  const chunks: string[] = [];
  let remaining = normalized;

  while (remaining.length > maxChars) {
    const window = remaining.slice(0, maxChars);
    let splitAt = window.lastIndexOf('\n\n');
    if (splitAt < Math.floor(maxChars * 0.4)) {
      splitAt = window.lastIndexOf('\n');
    }
    if (splitAt < Math.floor(maxChars * 0.4)) {
      splitAt = window.lastIndexOf(' ');
    }
    if (splitAt <= 0) {
      splitAt = maxChars;
    }

    const head = remaining.slice(0, splitAt).trim();
    if (head) chunks.push(head);
    remaining = remaining.slice(splitAt).trim();
  }

  if (remaining) chunks.push(remaining);
  return chunks;
}
