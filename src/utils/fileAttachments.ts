import { talkApi } from '../api/talkClient';
import type { ChatAttachment, GeminiModel } from '../types/talk';
import {
  chunkMarkdownForFormatFix,
  classifyFileForIngestion,
  extractDocxContent,
  normalizeImageMimeType,
  readPlainTextDocument,
} from './docExtractor';
import { createId } from './formatters';
import { preparePageImageDataUrl } from './imageCrop';
import { renderPdfToPageImages } from './pdfRenderer';

const MAX_CHAT_ATTACHMENTS = 10;
const MAX_TEXT_ATTACHMENT_CHARS = 120_000;

export interface ProcessedFilesResult {
  attachments: ChatAttachment[];
  errors: string[];
}

export interface ProcessSelectedFilesOptions {
  existingAttachmentCount?: number;
  geminiModel?: GeminiModel;
  onStatus?: (status: string | null) => void;
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => resolve('');
    reader.readAsDataURL(file);
  });
}

function clampAttachmentText(text: string): string {
  const trimmed = text.trim();
  if (trimmed.length <= MAX_TEXT_ATTACHMENT_CHARS) return trimmed;
  return `${trimmed.slice(0, MAX_TEXT_ATTACHMENT_CHARS)}\n\n[Truncated after ${MAX_TEXT_ATTACHMENT_CHARS.toLocaleString()} characters]`;
}

async function scanPdfPagesToMarkdown(
  pages: Array<{ pageNumber: number; totalPages: number; dataUrl: string; mimeType: string }>,
  fileName: string,
  geminiModel?: GeminiModel,
  onStatus?: (status: string | null) => void
): Promise<string> {
  const guidanceByIdx = new Map<
    number,
    {
      primaryLanguage?: string;
      chapterContext?: string;
      expectedPageKind?: 'text_only' | 'visual_only' | 'mixed';
      expectedSourceType?: 'book_page' | 'webpage';
    }
  >();

  if (pages.length > 1) {
    const PLAN_CHUNK = 8;
    for (let start = 0; start < pages.length; start += PLAN_CHUNK) {
      const slice = pages.slice(start, start + PLAN_CHUNK);
      try {
        const plan = await talkApi.planTextbookBatch({
          pages: slice.map((p) => ({
            imageDataUrl: p.dataUrl,
            mimeType: p.mimeType,
            pageNumber: p.pageNumber,
          })),
          model: geminiModel,
        });
        slice.forEach((p, localIdx) => {
          const pagePlan = plan.pages.find((x) => x.pageIndex === localIdx) ?? plan.pages[localIdx];
          guidanceByIdx.set(p.pageNumber, {
            primaryLanguage: plan.primaryLanguage,
            chapterContext: plan.chapterContext,
            expectedPageKind: pagePlan?.pageKind,
            expectedSourceType: pagePlan?.sourceType,
          });
        });
      } catch {
        // Non-fatal: continue per-page extraction
      }
    }
  }

  let runningContext = '';
  const pageMarkdownSections: string[] = [];

  for (let i = 0; i < pages.length; i++) {
    const page = pages[i];
    onStatus?.(`Scanning ${fileName} (${i + 1}/${pages.length})…`);
    const result = await talkApi.analyzeTextbookPage({
      imageDataUrl: page.dataUrl,
      mimeType: page.mimeType,
      pageNumber: page.pageNumber,
      documentContext: runningContext || undefined,
      model: geminiModel,
      batchGuidance: guidanceByIdx.get(page.pageNumber),
    });

    const parts: string[] = [];
    for (const block of result.blocks || []) {
      if (block.type === 'figure') {
        const cap = (block.caption || '').trim();
        parts.push(cap ? `[Figure (p.${page.pageNumber}): ${cap}]` : `[Figure (p.${page.pageNumber})]`);
      } else if (block.type === 'text' && block.content?.trim()) {
        parts.push(block.content.trim());
      }
    }
    const pageText = parts.join('\n\n').trim();
    if (pageText) {
      pageMarkdownSections.push(pageText);
      runningContext = `${runningContext}\n\n${pageText}`.trim().slice(-1200);
    }
  }

  const rawMarkdown = pageMarkdownSections.join('\n\n').trim();
  if (!rawMarkdown) return '';

  onStatus?.(`Fixing format for ${fileName}…`);
  const chunks = chunkMarkdownForFormatFix(rawMarkdown, 42000);
  const fixedChunks: string[] = [];
  let prevContext = '';
  for (const chunk of chunks) {
    try {
      const fixed = await talkApi.fixTextbookFormat({
        markdown: chunk,
        precedingContext: prevContext || undefined,
        model: geminiModel,
      });
      const text = (fixed.markdown || chunk).trim();
      fixedChunks.push(text);
      prevContext = text.slice(-1000);
    } catch {
      fixedChunks.push(chunk);
      prevContext = chunk.slice(-1000);
    }
  }

  return fixedChunks.join('\n\n').trim();
}

export async function processSelectedFiles(
  files: FileList | File[],
  options?: ProcessSelectedFilesOptions
): Promise<ProcessedFilesResult> {
  const attachments: ChatAttachment[] = [];
  const errors: string[] = [];
  let remainingSlots = Math.max(
    0,
    MAX_CHAT_ATTACHMENTS - (options?.existingAttachmentCount ?? 0)
  );

  try {
    for (const file of Array.from(files)) {
      const kind = classifyFileForIngestion(file);

      if (kind === 'image') {
        if (remainingSlots <= 0) {
          errors.push(`Maximum ${MAX_CHAT_ATTACHMENTS} attachments per message reached.`);
          continue;
        }
        options?.onStatus?.(`Processing ${file.name || 'image'}…`);
        const rawDataUrl = await readFileAsDataUrl(file);
        if (!rawDataUrl) {
          errors.push(`Could not read image "${file.name || 'image'}".`);
          continue;
        }
        const mimeType = normalizeImageMimeType(file.type, file.name);
        try {
          const prepared = await preparePageImageDataUrl(rawDataUrl, mimeType, 2200);
          attachments.push({
            id: createId('att'),
            kind: 'image',
            name: file.name || 'image.png',
            mimeType: prepared.mimeType,
            dataUrl: prepared.dataUrl,
          });
          remainingSlots--;
        } catch (err) {
          errors.push(
            err instanceof Error
              ? err.message
              : `Could not decode image "${file.name || 'image'}".`
          );
        }
        continue;
      }

      if (kind === 'text') {
        if (remainingSlots <= 0) {
          errors.push(`Maximum ${MAX_CHAT_ATTACHMENTS} attachments per message reached.`);
          continue;
        }
        options?.onStatus?.(`Reading ${file.name}…`);
        try {
          const text = await readPlainTextDocument(file);
          if (!text) {
            errors.push(`"${file.name}" is empty.`);
            continue;
          }
          attachments.push({
            id: createId('att'),
            kind: 'text',
            name: file.name || 'document.txt',
            mimeType: file.type || 'text/plain',
            textContent: clampAttachmentText(text),
          });
          remainingSlots--;
        } catch {
          errors.push(`Could not read text from "${file.name}".`);
        }
        continue;
      }

      if (kind === 'docx') {
        if (remainingSlots <= 0) {
          errors.push(`Maximum ${MAX_CHAT_ATTACHMENTS} attachments per message reached.`);
          continue;
        }
        options?.onStatus?.(`Reading Word document ${file.name}…`);
        try {
          const extracted = await extractDocxContent(file);
          const cleanMarkdown = extracted.markdown
            .replace(/\[\[DOCX_IMG_(\d+)\]\]/g, (_m, idxStr) => {
              const img = extracted.images[Number(idxStr)];
              return img?.alt ? `[Image: ${img.alt}]` : '[Embedded Image]';
            })
            .trim();

          if (!cleanMarkdown && extracted.images.length === 0) {
            errors.push(`No readable content was found in "${file.name}".`);
            continue;
          }

          if (cleanMarkdown) {
            attachments.push({
              id: createId('att'),
              kind: 'text',
              name: file.name || 'document.docx',
              mimeType:
                file.type ||
                'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
              textContent: clampAttachmentText(cleanMarkdown),
            });
            remainingSlots--;
          }

          // Also attach embedded images from the .docx if slots remain
          for (let idx = 0; idx < extracted.images.length && remainingSlots > 0; idx++) {
            const img = extracted.images[idx];
            try {
              const parsedMime = img.dataUrl.match(/^data:([^;]+)/i)?.[1] || 'image/png';
              const prepared = await preparePageImageDataUrl(img.dataUrl, parsedMime, 1800);
              attachments.push({
                id: createId('att'),
                kind: 'image',
                name: `${file.name} · image ${idx + 1}`,
                mimeType: prepared.mimeType,
                dataUrl: prepared.dataUrl,
                ...(img.alt ? { caption: img.alt } : {}),
              });
              remainingSlots--;
            } catch {
              // Skip undecodable embedded image
            }
          }
        } catch (err) {
          errors.push(
            err instanceof Error
              ? `Could not read "${file.name}": ${err.message}`
              : `Could not read Word document "${file.name}".`
          );
        }
        continue;
      }

      if (kind === 'pdf') {
        if (remainingSlots <= 0) {
          errors.push(`Maximum ${MAX_CHAT_ATTACHMENTS} attachments per message reached.`);
          continue;
        }
        try {
          const pages = await renderPdfToPageImages(file, {
            maxEdge: 1900,
            onPageProgress: (cur, total) => {
              options?.onStatus?.(`Rendering ${file.name} (${cur}/${total})…`);
            },
          });

          if (pages.length === 0) {
            errors.push(`"${file.name}" has no readable pages.`);
            continue;
          }

          if (pages.length <= remainingSlots) {
            for (const page of pages) {
              attachments.push({
                id: createId('att'),
                kind: 'image',
                name: `${file.name} (p.${page.pageNumber}/${page.totalPages})`,
                mimeType: page.mimeType,
                dataUrl: page.dataUrl,
                pageNumber: page.pageNumber,
              });
              remainingSlots--;
            }
          } else {
            // Larger PDFs (> remaining slots): scan every page via the textbook pipeline into a single structured text attachment
            try {
              const scannedMarkdown = await scanPdfPagesToMarkdown(
                pages,
                file.name,
                options?.geminiModel,
                options?.onStatus
              );
              if (scannedMarkdown) {
                attachments.push({
                  id: createId('att'),
                  kind: 'text',
                  name: `${file.name} (${pages.length} pages)`,
                  mimeType: 'application/pdf',
                  textContent: clampAttachmentText(scannedMarkdown),
                });
                remainingSlots--;
              } else {
                errors.push(`No readable content was extracted from "${file.name}".`);
              }
            } catch {
              // Fallback: attach as many rendered page images as fit in remaining slots
              const attachCount = Math.min(pages.length, remainingSlots);
              for (let i = 0; i < attachCount; i++) {
                const page = pages[i];
                attachments.push({
                  id: createId('att'),
                  kind: 'image',
                  name: `${file.name} (p.${page.pageNumber}/${page.totalPages})`,
                  mimeType: page.mimeType,
                  dataUrl: page.dataUrl,
                  pageNumber: page.pageNumber,
                });
                remainingSlots--;
              }
              if (attachCount < pages.length) {
                errors.push(
                  `"${file.name}" has ${pages.length} pages; attached first ${attachCount} pages. Drop into Textbook to scan all pages.`
                );
              }
            }
          }
        } catch (err) {
          errors.push(
            err instanceof Error
              ? `Could not read PDF "${file.name}": ${err.message}`
              : `Could not read PDF "${file.name}".`
          );
        }
        continue;
      }

      if (kind === 'legacy_doc') {
        // Check if it is secretly RTF or plain text saved with .doc extension
        try {
          const raw = await file.text();
          if (raw.trimStart().startsWith('{\\rtf')) {
            const text = await readPlainTextDocument(file);
            if (text && remainingSlots > 0) {
              attachments.push({
                id: createId('att'),
                kind: 'text',
                name: file.name,
                mimeType: 'application/rtf',
                textContent: clampAttachmentText(text),
              });
              remainingSlots--;
              continue;
            }
          }
        } catch {
          // ignore
        }
        errors.push(
          `Legacy binary .doc ("${file.name}") is not supported — please save as .docx or .pdf.`
        );
        continue;
      }

      errors.push(
        `Unsupported file "${file.name}". Supported formats: all images, .pdf, .docx, .txt, .md, and text/code files.`
      );
    }
  } finally {
    options?.onStatus?.(null);
  }

  return { attachments, errors };
}
