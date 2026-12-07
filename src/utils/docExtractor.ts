import mammothPkg from 'mammoth';

export type SupportedFileKind = 'image' | 'pdf' | 'docx' | 'legacy_doc' | 'text' | 'unsupported';

export const IMAGE_EXT_RE =
  /\.(png|jpe?g|jfif|pjpeg|pjp|webp|gif|apng|bmp|dib|heic|heif|avif|svg|svgz|tiff?|ico|cur|tga|ppm|pgm|pbm|xbm|xpm|dng|cr2|nef|arw|orf|rw2)$/i;

export const PDF_EXT_RE = /\.pdf$/i;
export const DOCX_EXT_RE = /\.docx$/i;
export const LEGACY_DOC_EXT_RE = /\.doc$/i;

export const TEXT_EXT_RE =
  /\.(txt|md|markdown|csv|tsv|json|jsonl|yaml|yml|xml|html?|css|scss|less|js|jsx|mjs|cjs|ts|tsx|py|java|c|cpp|cc|h|hpp|cs|go|rs|rb|php|sh|bash|zsh|sql|log|ini|cfg|conf|toml|env|tex|bib|srt|vtt|rtf)$/i;

export const ACCEPTED_CHAT_FILE_INPUT =
  'image/*,.pdf,.docx,.txt,.md,.markdown,.csv,.tsv,.json,.rtf,.html,.htm,.xml,.yaml,.yml,.tex,.log,text/*';

export const ACCEPTED_TEXTBOOK_FILE_INPUT =
  'image/*,.pdf,.docx,.txt,.md,.markdown,.csv,.tsv,.json,.rtf,.html,.htm,.xml,.yaml,.yml,.tex,.log,text/*';

export const GEMINI_NATIVE_RASTER_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/heic',
  'image/heif',
]);

export function inferImageMimeFromName(fileName?: string): string {
  const name = (fileName || '').toLowerCase();
  if (/\.png$/.test(name)) return 'image/png';
  if (/\.(jpe?g|jfif|pjpeg|pjp)$/.test(name)) return 'image/jpeg';
  if (/\.webp$/.test(name)) return 'image/webp';
  if (/\.gif$/.test(name)) return 'image/gif';
  if (/\.(bmp|dib)$/.test(name)) return 'image/bmp';
  if (/\.avif$/.test(name)) return 'image/avif';
  if (/\.heic$/.test(name)) return 'image/heic';
  if (/\.heif$/.test(name)) return 'image/heif';
  if (/\.svgz?$/.test(name)) return 'image/svg+xml';
  if (/\.tiff?$/.test(name)) return 'image/tiff';
  if (/\.(ico|cur)$/.test(name)) return 'image/x-icon';
  if (/\.apng$/.test(name)) return 'image/apng';
  return 'image/jpeg';
}

export function normalizeImageMimeType(mimeType?: string, fileName?: string): string {
  const raw = (mimeType || '').trim().toLowerCase().split(';')[0];
  if (raw === 'image/jpg' || raw === 'image/pjpeg') return 'image/jpeg';
  if (raw.startsWith('image/')) return raw;
  return inferImageMimeFromName(fileName);
}

export function needsCanvasTranscoding(mimeType: string): boolean {
  const normalized = normalizeImageMimeType(mimeType);
  return !GEMINI_NATIVE_RASTER_MIMES.has(normalized);
}

export function isImageFile(file: Pick<File, 'name' | 'type'>): boolean {
  const type = (file.type || '').toLowerCase();
  if (type.startsWith('image/')) return true;
  return IMAGE_EXT_RE.test(file.name || '');
}

export function isPdfFile(file: Pick<File, 'name' | 'type'>): boolean {
  const type = (file.type || '').toLowerCase();
  if (type === 'application/pdf' || type === 'application/x-pdf') return true;
  return PDF_EXT_RE.test(file.name || '');
}

export function isDocxFile(file: Pick<File, 'name' | 'type'>): boolean {
  const type = (file.type || '').toLowerCase();
  if (type === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') {
    return true;
  }
  return DOCX_EXT_RE.test(file.name || '');
}

export function isLegacyDocFile(file: Pick<File, 'name' | 'type'>): boolean {
  const type = (file.type || '').toLowerCase();
  if (type === 'application/msword') return true;
  return LEGACY_DOC_EXT_RE.test(file.name || '');
}

export function isPlainTextDocumentFile(file: Pick<File, 'name' | 'type'>): boolean {
  if (isImageFile(file) || isPdfFile(file) || isDocxFile(file) || isLegacyDocFile(file)) {
    return false;
  }
  const type = (file.type || '').toLowerCase();
  if (
    type.startsWith('text/') ||
    type === 'application/json' ||
    type === 'application/ld+json' ||
    type === 'application/xml' ||
    type === 'application/xhtml+xml' ||
    type === 'application/rtf' ||
    type === 'application/x-subrip' ||
    type === 'application/javascript' ||
    type === 'application/typescript'
  ) {
    return true;
  }
  return TEXT_EXT_RE.test(file.name || '');
}

export function classifyFileForIngestion(
  file: Pick<File, 'name' | 'type'>
): SupportedFileKind {
  if (isImageFile(file)) return 'image';
  if (isPdfFile(file)) return 'pdf';
  if (isDocxFile(file)) return 'docx';
  if (isLegacyDocFile(file)) return 'legacy_doc';
  if (isPlainTextDocumentFile(file)) return 'text';
  return 'unsupported';
}

export function decodeHtmlTextEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_m, dec) => {
      const code = Number(dec);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : '';
    })
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : '';
    });
}

export function extractTextFromRtf(rtf: string): string {
  if (!rtf || !rtf.trim()) return '';
  let out = rtf.replace(/\r\n/g, '\n');
  // Strip non-content destination groups
  out = out.replace(
    /\{\\\*\\(?:fonttbl|colortbl|stylesheet|info|pict|object|fldinst|themedata|colorschememapping|latentstyles|datastore)[\s\S]*?\}/gi,
    ''
  );
  out = out.replace(
    /\{\\(?:fonttbl|colortbl|stylesheet|info|pict|object|header[lrf]?|footer[lrf]?)[^{}]*(?:\{[^{}]*\}[^{}]*)*\}/gi,
    ''
  );
  // Decode RTF Unicode escapes \uN?
  out = out.replace(/\\u(-?\d+)\??/g, (_m, rawNum) => {
    let code = Number(rawNum);
    if (code < 0) code += 65536;
    return Number.isFinite(code) && code > 0 ? String.fromCharCode(code) : '';
  });
  // Decode hex escapes \'hh (Windows-1252 / Latin-1 basic fallback)
  out = out.replace(/\\'([0-9a-f]{2})/gi, (_m, hex) =>
    String.fromCharCode(parseInt(hex, 16))
  );
  out = out.replace(/\\(?:par|line)\b\s?/g, '\n');
  out = out.replace(/\\tab\b\s?/g, '\t');
  out = out.replace(/\\emdash\b\s?/g, '—');
  out = out.replace(/\\endash\b\s?/g, '–');
  out = out.replace(/\\bullet\b\s?/g, '• ');
  out = out.replace(/\\([{}\\])/g, '$1');
  // Remove remaining RTF control words
  out = out.replace(/\\[a-z]+-?\d*\s?/gi, '');
  out = out.replace(/[{}]/g, '');
  return out
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export interface DocxEmbeddedImage {
  placeholder: string;
  dataUrl: string;
  alt: string;
}

export interface DocxExtractionResult {
  markdown: string;
  plainText: string;
  images: DocxEmbeddedImage[];
}

function stripTagsToInlineMarkdown(
  html: string,
  images: DocxEmbeddedImage[],
  preserveIndentation = false
): string {
  let s = html;

  // Replace embedded <img> tags with placeholder tokens
  s = s.replace(/<img\b([^>]*)>/gi, (_m, attrs: string) => {
    const srcMatch = attrs.match(/\bsrc=["']([^"']+)["']/i);
    const altMatch = attrs.match(/\balt=["']([^"']*)["']/i);
    const src = srcMatch?.[1]?.trim() || '';
    const alt = decodeHtmlTextEntities((altMatch?.[1] || '').trim());
    if (!src.startsWith('data:image/')) {
      return alt ? `[Image: ${alt}]` : '';
    }
    const idx = images.length;
    const placeholder = `[[DOCX_IMG_${idx}]]`;
    images.push({ placeholder, dataUrl: src, alt });
    return `\n\n${placeholder}\n\n`;
  });

  s = s.replace(/<br\s*\/?>/gi, '\n');

  // Links
  s = s.replace(
    /<a\b[^>]*\bhref=["']([^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi,
    (_m, href: string, inner: string) => {
      const label = stripTagsToInlineMarkdown(inner, images).trim();
      const cleanHref = href.trim();
      if (!label) return '';
      if (!cleanHref || cleanHref.startsWith('#')) return label;
      return `[${label}](${cleanHref})`;
    }
  );

  // Code
  s = s.replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_m, inner: string) => {
    const txt = decodeHtmlTextEntities(inner.replace(/<[^>]+>/g, '')).trim();
    return txt ? `\`${txt}\`` : '';
  });

  // Strong / Bold
  s = s.replace(/<(?:strong|b)\b[^>]*>([\s\S]*?)<\/(?:strong|b)>/gi, (_m, inner: string) => {
    const txt = stripTagsToInlineMarkdown(inner, images).trim();
    return txt ? `**${txt}**` : '';
  });

  // Emphasis / Italic
  s = s.replace(/<(?:em|i)\b[^>]*>([\s\S]*?)<\/(?:em|i)>/gi, (_m, inner: string) => {
    const txt = stripTagsToInlineMarkdown(inner, images).trim();
    return txt ? `*${txt}*` : '';
  });

  // Superscript / subscript clean plain text
  s = s.replace(/<(?:sup|sub)\b[^>]*>([\s\S]*?)<\/(?:sup|sub)>/gi, (_m, inner: string) =>
    stripTagsToInlineMarkdown(inner, images)
  );

  s = s.replace(/<[^>]+>/g, '');
  s = decodeHtmlTextEntities(s);
  return preserveIndentation
    ? s.replace(/([^\n \t])[ \t]{2,}/g, '$1 ')
    : s.replace(/[ \t]{2,}/g, ' ');
}

function convertHtmlTableToMarkdown(tableHtml: string, images: DocxEmbeddedImage[]): string {
  const rowMatches = Array.from(tableHtml.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi));
  if (rowMatches.length === 0) return '';

  const rows: string[][] = rowMatches.map((rowMatch) => {
    const cells = Array.from(rowMatch[1].matchAll(/<t[hd]\b[^>]*>([\s\S]*?)<\/t[hd]>/gi));
    return cells.map((cell) =>
      stripTagsToInlineMarkdown(cell[1], images)
        .replace(/\n+/g, ' ')
        .replace(/\|/g, '\\|')
        .trim()
    );
  });

  const maxCols = rows.reduce((max, r) => Math.max(max, r.length), 0);
  if (maxCols === 0) return '';

  const paddedRows = rows.map((r) => {
    const next = [...r];
    while (next.length < maxCols) next.push('');
    return next;
  });

  const header = `| ${paddedRows[0].join(' | ')} |`;
  const divider = `| ${Array(maxCols).fill('---').join(' | ')} |`;
  const body = paddedRows.slice(1).map((r) => `| ${r.join(' | ')} |`);
  return [header, divider, ...body].join('\n');
}

function findBalancedTagEnd(html: string, tagName: string, searchFrom: number): number {
  const lower = html.toLowerCase();
  const openToken = `<${tagName}`;
  const closeToken = `</${tagName}>`;
  let pos = searchFrom;
  let depth = 1;

  while (pos < lower.length && depth > 0) {
    const nextOpen = lower.indexOf(openToken, pos);
    const nextClose = lower.indexOf(closeToken, pos);
    if (nextClose === -1) return -1;

    if (nextOpen !== -1 && nextOpen < nextClose) {
      const charAfter = lower[nextOpen + openToken.length] || '';
      if (charAfter === '>' || charAfter === ' ' || charAfter === '\t' || charAfter === '\n' || charAfter === '\r' || charAfter === '/') {
        depth++;
      }
      pos = nextOpen + openToken.length;
    } else {
      depth--;
      if (depth === 0) return nextClose;
      pos = nextClose + closeToken.length;
    }
  }
  return -1;
}

function replaceTopLevelLists(
  html: string,
  images: DocxEmbeddedImage[],
  depth = 0
): { html: string; extracted: string[] } {
  const lower = html.toLowerCase();
  let out = '';
  const extracted: string[] = [];
  let cursor = 0;

  while (cursor < html.length) {
    const ulIdx = lower.indexOf('<ul', cursor);
    const olIdx = lower.indexOf('<ol', cursor);
    let openIdx = -1;
    let tag: 'ul' | 'ol' = 'ul';

    if (ulIdx !== -1 && (olIdx === -1 || ulIdx < olIdx)) {
      openIdx = ulIdx;
      tag = 'ul';
    } else if (olIdx !== -1) {
      openIdx = olIdx;
      tag = 'ol';
    }

    if (openIdx === -1) {
      out += html.slice(cursor);
      break;
    }

    const charAfter = lower[openIdx + 3] || '';
    if (charAfter !== '>' && charAfter !== ' ' && charAfter !== '\t' && charAfter !== '\n' && charAfter !== '\r') {
      out += html.slice(cursor, openIdx + 3);
      cursor = openIdx + 3;
      continue;
    }

    const tagEnd = html.indexOf('>', openIdx);
    if (tagEnd === -1) {
      out += html.slice(cursor);
      break;
    }

    const closeIdx = findBalancedTagEnd(html, tag, tagEnd + 1);
    if (closeIdx === -1) {
      out += html.slice(cursor);
      break;
    }

    out += html.slice(cursor, openIdx);
    const inner = html.slice(tagEnd + 1, closeIdx);
    const rendered = convertHtmlListToMarkdown(inner, tag === 'ol', images, depth);
    if (depth === 0) {
      out += rendered ? `\n\n${rendered}\n\n` : '\n\n';
    } else if (rendered) {
      extracted.push(rendered);
    }
    cursor = closeIdx + tag.length + 3; // </ul|ol>
  }

  return { html: out, extracted };
}

function convertHtmlListToMarkdown(
  listHtml: string,
  ordered: boolean,
  images: DocxEmbeddedImage[],
  depth = 0
): string {
  const indent = '    '.repeat(depth);
  const items: string[] = [];
  let cursor = 0;
  let index = 1;

  while (cursor < listHtml.length) {
    const openIdx = listHtml.toLowerCase().indexOf('<li', cursor);
    if (openIdx === -1) break;
    const tagEnd = listHtml.indexOf('>', openIdx);
    if (tagEnd === -1) break;

    const closeIdx = findBalancedTagEnd(listHtml, 'li', tagEnd + 1);
    if (closeIdx === -1) break;

    const rawItemInner = listHtml.slice(tagEnd + 1, closeIdx);
    const { html: itemWithoutSubLists, extracted: subLists } = replaceTopLevelLists(
      rawItemInner,
      images,
      depth + 1
    );

    const text = stripTagsToInlineMarkdown(itemWithoutSubLists, images).replace(/\n+/g, ' ').trim();
    const bullet = ordered ? `${index++}. ` : '- ';
    if (text || subLists.length > 0) {
      items.push(`${indent}${bullet}${text}`.trimEnd());
      for (const sub of subLists) {
        items.push(sub);
      }
    }
    cursor = closeIdx + 5;
  }

  return items.join('\n');
}

export function convertDocxHtmlToMarkdown(html: string): DocxExtractionResult {
  const images: DocxEmbeddedImage[] = [];
  let work = (html || '').replace(/\r\n/g, '\n');

  // Preformatted code blocks
  work = work.replace(/<pre\b[^>]*>([\s\S]*?)<\/pre>/gi, (_m, inner: string) => {
    const code = decodeHtmlTextEntities(inner.replace(/<[^>]+>/g, '')).trim();
    return code ? `\n\n\`\`\`\n${code}\n\`\`\`\n\n` : '\n\n';
  });

  // Tables
  work = work.replace(/<table\b[^>]*>([\s\S]*?)<\/table>/gi, (m) => {
    const mdTable = convertHtmlTableToMarkdown(m, images);
    return mdTable ? `\n\n${mdTable}\n\n` : '\n\n';
  });

  // Blockquotes
  work = work.replace(/<blockquote\b[^>]*>([\s\S]*?)<\/blockquote>/gi, (_m, inner: string) => {
    const innerResult = convertDocxHtmlToMarkdown(inner);
    const offset = images.length;
    let body = innerResult.markdown;
    innerResult.images.forEach((img, i) => {
      const nextPlaceholder = `[[DOCX_IMG_${offset + i}]]`;
      body = body.replace(img.placeholder, nextPlaceholder);
      images.push({ ...img, placeholder: nextPlaceholder });
    });
    if (!body.trim()) return '\n\n';
    const quoted = body
      .split('\n')
      .map((line) => (line.trim() ? `> ${line}` : '>'))
      .join('\n');
    return `\n\n${quoted}\n\n`;
  });

  // Lists (top-down with balanced nesting)
  work = replaceTopLevelLists(work, images, 0).html;

  // Headings
  work = work.replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_m, lvl: string, inner: string) => {
    const hashes = '#'.repeat(Math.min(6, Math.max(1, Number(lvl))));
    const text = stripTagsToInlineMarkdown(inner, images).replace(/\n+/g, ' ').trim();
    return text ? `\n\n${hashes} ${text}\n\n` : '\n\n';
  });

  // Paragraphs & divs
  work = work.replace(/<(?:p|div)\b[^>]*>([\s\S]*?)<\/(?:p|div)>/gi, (_m, inner: string) => {
    const text = stripTagsToInlineMarkdown(inner, images).trim();
    return text ? `\n\n${text}\n\n` : '\n\n';
  });

  // Any remaining inline tags/text
  const markdown = stripTagsToInlineMarkdown(work, images, true)
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+\n/g, '\n\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  const plainText = markdown
    .replace(/\[\[DOCX_IMG_\d+\]\]/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return { markdown, plainText, images };
}

export async function extractDocxContent(file: File): Promise<DocxExtractionResult> {
  const mammoth =
    (mammothPkg as unknown as { default?: typeof mammothPkg }).default ?? mammothPkg;
  const arrayBuffer = await file.arrayBuffer();
  const result = await mammoth.convertToHtml({ arrayBuffer });
  const converted = convertDocxHtmlToMarkdown(result.value || '');
  if (!converted.markdown && !converted.images.length) {
    const rawResult = await mammoth.extractRawText({ arrayBuffer });
    const rawText = (rawResult.value || '').trim();
    return {
      markdown: rawText,
      plainText: rawText,
      images: [],
    };
  }
  return converted;
}

export async function readPlainTextDocument(file: File): Promise<string> {
  const raw = await file.text();
  if (/\.rtf$/i.test(file.name || '') || raw.trimStart().startsWith('{\\rtf')) {
    return extractTextFromRtf(raw);
  }
  return raw.replace(/\r\n/g, '\n').trim();
}

/**
 * Splits very large package Markdown into manageable chunks at blank-line boundaries
 * so holistic format fixing never hits output token truncation on huge PDFs.
 */
export function chunkMarkdownForFormatFix(markdown: string, maxChars = 42000): string[] {
  const trimmed = (markdown || '').replace(/\r\n/g, '\n').trim();
  if (!trimmed) return [];
  if (trimmed.length <= maxChars) return [trimmed];

  const blocks = trimmed.split(/\n{2,}/);
  const chunks: string[] = [];
  let current: string[] = [];
  let currentLen = 0;

  for (const block of blocks) {
    const blockLen = block.length + 2;
    if (current.length > 0 && currentLen + blockLen > maxChars) {
      chunks.push(current.join('\n\n'));
      current = [block];
      currentLen = block.length;
    } else {
      current.push(block);
      currentLen += blockLen;
    }
  }
  if (current.length > 0) {
    chunks.push(current.join('\n\n'));
  }
  return chunks;
}

export function computePdfRenderScale(
  baseWidth: number,
  baseHeight: number,
  maxEdge = 2000
): number {
  const longest = Math.max(baseWidth, baseHeight, 1);
  // Render small PDFs at ~2x for crisp small text/formulas, capped by maxEdge
  const desired = Math.min(2.25, maxEdge / longest);
  return Math.max(1, desired);
}

