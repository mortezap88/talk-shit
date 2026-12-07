import { GoogleGenAI, ThinkingLevel, Type, type Content, type Part } from '@google/genai';
import type {
  ChatAttachment,
  ChatMessage,
  ConceptState,
  GeminiModel,
  MemoryPack,
  ThinkingLevel as TalkThinkingLevel,
  TokenUsageSnapshot,
} from '../src/types/talk.ts';
import {
  sanitizeConsolidatedMemory,
  sanitizeMemoryPackOutput,
  stripHighlightMarkup,
} from '../src/utils/memoryEngine.ts';
import {
  cleanScrapedWebpageFallback,
  decodeHtmlEntities,
  ensureWebpageMarkdownHasTitle,
  extractWebpageMetadataFromHtml,
  isGenericOrEmptyFigureCaption,
  markdownStartsWithArticleTitle,
  normalizeAnalyzedBlocksHeadingHierarchy,
  normalizeMarkdownHeadingHierarchy,
  parseAnalyzedMarkdownWithImageBoxes,
  precleanWebpageMarkdown,
  type WebpageHtmlMetadata,
} from '../src/utils/textbookLayout.ts';

import { GeminiKeyPool } from './geminiKeyPool.ts';
import { assertPublicHttpUrl, fetchPublicHttp } from './urlGuard.ts';

export const GEMINI_CHAT_MODEL: GeminiModel = 'gemini-4-hydrogen';
export const GEMINI_STT_MODEL: GeminiModel = 'gemini-3.5-flash-lite';
export const GEMINI_STT_THINKING_LEVEL = ThinkingLevel.LOW;

const SUPPORTED_RASTER_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/heic',
  'image/heif',
]);

const geminiKeyPool = new GeminiKeyPool();

export function getGeminiKeys(): string[] {
  return geminiKeyPool.getKeys();
}

export function getGeminiKey(): string {
  return geminiKeyPool.getActiveKey();
}

function createGeminiClientForKey(
  apiKey: string,
  apiVersion?: string,
  timeoutMs?: number
): GoogleGenAI {
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured. Check Settings > Secrets.');
  }
  return new GoogleGenAI({
    apiKey,
    ...(apiVersion ? { apiVersion } : {}),
    httpOptions: {
      ...(typeof timeoutMs === 'number' ? { timeout: timeoutMs } : {}),
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

export function toGeminiThinkingLevel(
  level: TalkThinkingLevel,
  model: GeminiModel = GEMINI_CHAT_MODEL
): ThinkingLevel {
  if (level === 'low') return ThinkingLevel.LOW;
  if (level === 'high') return ThinkingLevel.HIGH;
  if (level === 'xhigh') {
    return model === 'gemini-4-hydrogen' ? ThinkingLevel.XHIGH : ThinkingLevel.HIGH;
  }
  return ThinkingLevel.MEDIUM;
}

function parseDataUrl(dataUrl: string): { mimeType: string; base64: string } | null {
  const match = dataUrl.match(/^data:([^;]+);base64,([\s\S]+)$/);
  if (!match) return null;
  return { mimeType: match[1].toLowerCase(), base64: match[2] };
}

function attachmentToParts(att: ChatAttachment): Part[] {
  if (att.kind === 'text' && att.textContent) {
    return [{ text: `[Attached file: ${att.name}]\n${att.textContent}` }];
  }
  if (att.kind === 'image' && att.dataUrl) {
    const parsed = parseDataUrl(att.dataUrl);
    if (!parsed) return [];
    if (SUPPORTED_RASTER_MIMES.has(parsed.mimeType)) {
      const mime = parsed.mimeType === 'image/jpg' ? 'image/jpeg' : parsed.mimeType;
      return [{ inlineData: { mimeType: mime, data: parsed.base64 } }];
    }
    if (parsed.mimeType === 'image/svg+xml') {
      try {
        const svgText = Buffer.from(parsed.base64, 'base64').toString('utf8');
        return [{ text: `[Attached SVG diagram: ${att.name}]\n${svgText.slice(0, 4000)}` }];
      } catch {
        return [{ text: `[Attached diagram: ${att.name}]` }];
      }
    }
  }
  return [];
}

function buildGeminiContents(
  messages: ChatMessage[],
  textbookImages: ChatAttachment[]
): Content[] {
  let latestUserIdx = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === 'user') {
      latestUserIdx = i;
      break;
    }
  }

  const contents: Content[] = [];
  messages.forEach((msg, idx) => {
    const role = msg.role === 'assistant' ? 'model' : 'user';
    const parts: Part[] = [];
    let textBody = msg.content || '';

    const extraTextbook =
      idx === latestUserIdx && Array.isArray(textbookImages)
        ? textbookImages.filter((a) => a.dataUrl)
        : [];

    if (role === 'user' && extraTextbook.length > 0) {
      textBody = `${textBody}\n\n[Authoritative Textbook Pages attached below — treat these images as authoritative textbook reference material.]`.trim();
    }

    if (textBody) {
      parts.push({ text: textBody });
    }

    if (Array.isArray(msg.attachments)) {
      for (const att of msg.attachments) {
        parts.push(...attachmentToParts(att));
      }
    }

    if (role === 'user') {
      extraTextbook.forEach((tbImg) => {
        const imgParts = attachmentToParts(tbImg);
        if (imgParts.length === 0) return;
        const pageNote = tbImg.pageNumber ? ` (Page ${tbImg.pageNumber})` : '';
        const capNote = tbImg.caption ? `: ${tbImg.caption}` : '';
        parts.push({ text: `[Textbook Figure${pageNote}${capNote}]` });
        parts.push(...imgParts);
      });
    }

    if (parts.length > 0) {
      contents.push({ role, parts });
    }
  });

  if (contents.length === 0) {
    contents.push({ role: 'user', parts: [{ text: 'Hello' }] });
  }

  return contents;
}

export function formatGeminiError(err: unknown): string {
  let msg = (err as Error)?.message || String(err);
  // Unwrap nested JSON error envelopes returned by @google/genai
  for (let i = 0; i < 2; i++) {
    try {
      const parsed = JSON.parse(msg);
      if (parsed?.error?.message) {
        msg = String(parsed.error.message);
        continue;
      }
      if (parsed?.message) {
        msg = String(parsed.message);
        continue;
      }
    } catch {
      break;
    }
  }
  if (/API_KEY_INVALID|PERMISSION_DENIED|403|401/i.test(msg)) {
    return 'Gemini API key error. Please verify GEMINI_API_KEYS or GEMINI_API_KEY in Settings > Secrets.';
  }
  if (/RESOURCE_EXHAUSTED|429/i.test(msg)) {
    return 'Gemini rate limit reached (429). Please wait a moment and try again.';
  }
  if (/UNAVAILABLE|503|high demand/i.test(msg)) {
    return 'Gemini is temporarily experiencing high demand (503). Please try again in a few seconds.';
  }
  return msg || 'Gemini API request failed.';
}

function isTransientError(err: unknown): boolean {
  const msg = (err as Error)?.message || String(err);
  return /429|500|502|503|504|RESOURCE_EXHAUSTED|UNAVAILABLE|high demand|ECONNRESET|ETIMEDOUT|EAI_AGAIN|socket hang up|fetch failed|UND_ERR|timed out|timeout/i.test(
    msg
  );
}

async function waitWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export async function streamGeminiChat(params: {
  model?: GeminiModel;
  messages: ChatMessage[];
  systemPrompt: string;
  thinkingLevel: TalkThinkingLevel;
  textbookImages: ChatAttachment[];
  signal: AbortSignal;
  onChunk: (delta: string) => void;
}): Promise<{ fullText: string; usage?: TokenUsageSnapshot }> {
  const model = params.model || GEMINI_CHAT_MODEL;
  const contents = buildGeminiContents(params.messages, params.textbookImages);
  let hasEmittedChunk = false;

  return geminiKeyPool.execute(
    async (apiKey) => {
      const ai = createGeminiClientForKey(apiKey);
      let fullText = '';
      let latestUsage: TokenUsageSnapshot | undefined;

      const streamResponse = await ai.models.generateContentStream({
        model,
        contents,
        config: {
          systemInstruction: params.systemPrompt || undefined,
          thinkingConfig: {
            thinkingLevel: toGeminiThinkingLevel(params.thinkingLevel, model),
          },
          abortSignal: params.signal,
        },
      });

      for await (const chunk of streamResponse) {
        if (params.signal.aborted) break;
        const meta = chunk.usageMetadata;
        if (meta) {
          latestUsage = {
            promptTokens: meta.promptTokenCount ?? 0,
            outputTokens: meta.candidatesTokenCount ?? 0,
            thinkingTokens: meta.thoughtsTokenCount ?? 0,
            totalTokens: meta.totalTokenCount ?? 0,
          };
        }
        const text = chunk.text;
        if (typeof text === 'string' && text.length > 0) {
          hasEmittedChunk = true;
          fullText += text;
          params.onChunk(text);
        }
      }
      return { fullText, usage: latestUsage };
    },
    {
      signal: params.signal,
      shouldFailoverError: () => !hasEmittedChunk,
      sweepRetryDelaysMs: [600, 1400],
      isSweepRetryableError: isTransientError,
      waitFn: waitWithAbort,
    }
  );
}

export async function countGeminiTokens(params: {
  model?: GeminiModel;
  messages: ChatMessage[];
  systemPrompt: string;
  textbookImages: ChatAttachment[];
}): Promise<number> {
  const model = params.model || GEMINI_CHAT_MODEL;

  let msgContents: Content[] = [];
  if (params.messages.length > 0) {
    msgContents = buildGeminiContents(params.messages, params.textbookImages);
  } else if (params.textbookImages.length > 0) {
    msgContents = buildGeminiContents(
      [{ id: '__next_user__', role: 'user', content: '', createdAt: 0 }],
      params.textbookImages
    );
  }

  // Gemini Developer API countTokens rejects config.systemInstruction,
  // so prepend systemPrompt as a Content item for exact full-context token counting.
  const contents: Content[] = params.systemPrompt.trim()
    ? [{ role: 'user', parts: [{ text: params.systemPrompt }] }, ...msgContents]
    : msgContents;

  if (contents.length === 0) {
    return 0;
  }

  return geminiKeyPool.execute(async (apiKey) => {
    const ai = createGeminiClientForKey(apiKey);
    const response = await ai.models.countTokens({
      model,
      contents,
    });
    return response.totalTokens ?? 0;
  });
}

export async function summarizeWithGemini(params: {
  model?: GeminiModel;
  stage?: 1 | 2 | 3;
  inputTokens: number;
  messages?: ChatMessage[];
  packs?: MemoryPack[];
}): Promise<{ summary: string; bullets: string[] }> {
  const model = params.model || GEMINI_CHAT_MODEL;

  const sourceText =
    Array.isArray(params.packs) && params.packs.length > 0
      ? params.packs
          .map((p, idx) => `Pack ${idx + 1}:\n${p.summary}`)
          .join('\n\n')
      : (params.messages || [])
          .map((m) => `[${m.role.toUpperCase()}]: ${m.content}`)
          .join('\n\n');

  return geminiKeyPool.execute(
    async (apiKey) => {
      const ai = createGeminiClientForKey(apiKey);
      const response = await ai.models.generateContent({
        model,
        contents: sourceText,
        config: {
          systemInstruction: `You are a semantic study-memory extractor for aling. Extract the meaningful substance of this conversation segment into one continuous, context-rich memory paragraph for future tutor awareness.

Rules:
1. Pure semantic extraction (no strict reduction percentage): Retain every substantive concept, reasoning step, formula ($...$), conclusion, open question, and study decision—never truncate or compress away important context to satisfy an arbitrary percentage target. Strip only empty filler, greetings, and connection/UI chatter.
2. Strict single-paragraph format: Write "summary" as ONE single continuous straight paragraph, no matter how long it is. NEVER use bullet points, numbered lists, Markdown section headings, or line breaks splitting paragraphs.
3. Explicit transitions: Clearly state how the conversation transitioned from one topic, question, or idea to the next (e.g., how the segment started, why/how the student or tutor shifted to the next subtopic, and where it ended) so chronological flow stays obvious.
4. Direct quotes when helpful: Include short verbatim quotes (in quotation marks) of key phrasing, definitions, student questions, or claims whenever exact wording helps preserve nuance for later context awareness.
5. Clean formatting: Use plain prose, standard inline LaTeX ($...$), and natural quotation marks only. NEVER use inline highlight delimiters (==...==, @@...@@, !!...!!, ++...++, whether raw or in backticks).`,
          thinkingConfig: { thinkingLevel: ThinkingLevel.HIGH },
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              summary: { type: Type.STRING },
            },
            required: ['summary'],
          },
        },
      });

      const parsed = JSON.parse((response.text ?? '{}').trim());
      const cleaned = sanitizeMemoryPackOutput({
        summary: typeof parsed.summary === 'string' ? parsed.summary : '',
        bullets: [],
      });
      if (!cleaned.summary) {
        throw new Error('Stage 1 packing returned an empty summary.');
      }
      return cleaned;
    },
    {
      sweepRetryDelaysMs: [800, 1800],
      isSweepRetryableError: (err) => isTransientError(err) || err instanceof SyntaxError,
      waitFn: waitWithAbort,
    }
  );
}

export async function consolidateMemoryWithGemini(params: {
  model?: GeminiModel;
  targetStage?: 2 | 3;
  existingArchive?: string;
  priorStagePacks?: MemoryPack[];
  priorStage2Packs?: MemoryPack[];
  packs: MemoryPack[];
}): Promise<{ consolidatedMemory: string }> {
  const model = params.model || GEMINI_CHAT_MODEL;
  const targetStage: 2 | 3 = params.targetStage === 3 ? 3 : 2;
  const sourceStage: 1 | 2 = targetStage === 3 ? 2 : 1;

  const chronologicalPacks = [...(params.packs || [])].sort((a, b) => a.createdAt - b.createdAt);
  const packSections = chronologicalPacks
    .map(
      (p, idx) =>
        `Stage ${sourceStage} Package ${idx + 1} of ${chronologicalPacks.length} (${p.tokenCount} tok):\n${p.summary}`
    )
    .join('\n\n');
  const incomingPackTokens = chronologicalPacks.reduce((sum, p) => sum + (p.tokenCount || 0), 0);

  const priorPacksRaw =
    Array.isArray(params.priorStagePacks) && params.priorStagePacks.length > 0
      ? params.priorStagePacks
      : params.priorStage2Packs || [];
  const priorStagePacks = [...priorPacksRaw].sort((a, b) => a.createdAt - b.createdAt);
  const inputBlocks: string[] = [];

  if (params.existingArchive && params.existingArchive.trim()) {
    inputBlocks.push(
      `Earlier Consolidated Context (read-only background for connection awareness — do NOT copy into output):\n${params.existingArchive.trim()}`
    );
  }
  if (priorStagePacks.length > 0) {
    const priorLines = priorStagePacks
      .map((p, idx) => `Prior Stage ${targetStage} Package #${idx + 1}:\n${p.summary}`)
      .join('\n\n');
    inputBlocks.push(
      `Prior Stage ${targetStage} Packages (read-only background for continuity & cross-idea connections — do NOT repeat or re-output these):\n${priorLines}`
    );
  }
  if (packSections) {
    inputBlocks.push(
      `Stage ${sourceStage} Packages to Re-Analyze Into One Stage ${targetStage} Package (Chronological, oldest to newest — ~${incomingPackTokens} tokens total):\n${packSections}`
    );
  }

  if (inputBlocks.length === 0) {
    return { consolidatedMemory: '' };
  }

  return geminiKeyPool.execute(
    async (apiKey) => {
      const ai = createGeminiClientForKey(apiKey);
      const response = await ai.models.generateContent({
        model,
        contents: inputBlocks.join('\n\n---\n\n'),
        config: {
          systemInstruction: `You are aling's Stage ${targetStage} memory re-analyzer. Stage ${sourceStage} holds 5 packages (P1–P5). When all 5 fill up, you receive those 5 Stage ${sourceStage} packages (chronological, oldest to newest) to process together into ONE Stage ${targetStage} package.

This is RE-ANALYSIS — NOT reduction and NOT over-explanation:
1. Preserve ALL facts, ideas, and connections: Because these Stage ${sourceStage} packages will be cleared after this step, keep every substantive concept, formula ($...$), fact, nuance, decision, and connection across packages (including links to prior Stage ${targetStage} context if provided).
2. Do NOT over-explain or pad: Gathering 5 packages does NOT mean speaking more or lecturing. Avoid filler, throat-clearing, restating obvious background, or wordy elaboration—state ideas, facts, and connections crisply and directly so every sentence carries real substance.
3. Keep balanced density (~${incomingPackTokens} tokens upper bound, never bloated, never stripped of facts): Do NOT reduce ideas to make output artificially tiny, and do NOT inflate token count with unnecessary explanations.
4. Re-process all ${chronologicalPacks.length} packages together with fresh hindsight:
   - Bring hidden confusions, mistakes, or contradictions to the surface clearly and concisely.
   - Surface emergent patterns or cross-package links that only appear when seeing all ${chronologicalPacks.length} packages together.
   - Clean up repeated wording or superseded trial noise while preserving factual depth across any domain (STEM formulas/mechanisms, humanities theses/evidence, or personal/planning patterns).
5. Output ONLY the single new Stage ${targetStage} package representing these ${chronologicalPacks.length} Stage ${sourceStage} packages (do NOT copy read-only Prior Stage ${targetStage} Packages). Write clean prose with standard LaTeX ($...$). NEVER use inline highlight delimiters (==...==, @@...@@, !!...!!, ++...++, ^^...^^, %%...%%, raw or in backticks).`,
          thinkingConfig: { thinkingLevel: ThinkingLevel.HIGH },
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              consolidatedMemory: { type: Type.STRING },
            },
            required: ['consolidatedMemory'],
          },
        },
      });

      const parsed = JSON.parse((response.text ?? '{}').trim());
      const consolidatedMemory = sanitizeConsolidatedMemory(
        typeof parsed.consolidatedMemory === 'string' ? parsed.consolidatedMemory : ''
      );
      if (!consolidatedMemory) {
        throw new Error(`Stage ${targetStage} re-analysis returned an empty package.`);
      }
      return { consolidatedMemory };
    },
    {
      sweepRetryDelaysMs: [800, 1800],
      isSweepRetryableError: (err) => isTransientError(err) || err instanceof SyntaxError,
      waitFn: waitWithAbort,
    }
  );
}

export async function updateLearnerStateWithGemini(params: {
  model?: GeminiModel;
  currentState: ConceptState[];
  messages: ChatMessage[];
}): Promise<ConceptState[]> {
  const model = params.model || GEMINI_CHAT_MODEL;
  const dialogue = params.messages
    .map((m) => `[${m.role.toUpperCase()}]: ${m.content}`)
    .join('\n\n');

  const parsed = await geminiKeyPool.execute(async (apiKey) => {
    const ai = createGeminiClientForKey(apiKey);
    const response = await ai.models.generateContent({
      model,
      contents: `Current state:\n${JSON.stringify(params.currentState)}\n\nNew dialogue:\n${dialogue}`,
      config: {
        systemInstruction: `Maintain the student's Living Learner State (max 24 concepts). Statuses allowed: "misunderstood", "unresolved", "shaky", "understood".

Rules:
1. Track Blindspots ("misunderstood", "unresolved", "shaky") with a 1-line diagnosis of what is confused, incomplete, or still open.
2. Track Understanding Improvements ("understood"): add mastered concepts and promote prior blindspots when the new dialogue shows the student corrected a mistake or reasoned accurately—prefixing the note with "Improved:" when an earlier gap was resolved (e.g., "Improved: correctly distinguished Keq from reaction quotient Q").
3. Carry forward existing unaffected concepts from Current state so prior progress and open blindspots are never lost.
4. Ignore casual greetings, connection checks, and app/UI troubleshooting—never create concepts for UI issues or meta chat.
5. Never use inline highlight delimiters (==, @@, !!, ++) in concept names or notes. Each note must be 1 concise, informative line.`,
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            concepts: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  concept: { type: Type.STRING },
                  status: { type: Type.STRING },
                  note: { type: Type.STRING },
                },
                required: ['concept', 'status', 'note'],
              },
            },
          },
          required: ['concepts'],
        },
      },
    });

    return JSON.parse((response.text ?? '{}').trim()) as {
      concepts?: Array<Record<string, unknown>>;
    };
  });

  const list = Array.isArray(parsed?.concepts) ? parsed.concepts : [];
  const now = Date.now();
  return list
    .filter((item: Record<string, unknown>) => typeof item?.concept === 'string')
    .slice(0, 24)
    .map((item: Record<string, unknown>, idx: number) => ({
      id: `cs_${now}_${idx}`,
      concept: stripHighlightMarkup(String(item.concept)).trim(),
      status: ['misunderstood', 'unresolved', 'shaky', 'understood'].includes(String(item.status))
        ? (item.status as ConceptState['status'])
        : 'unresolved',
      note: stripHighlightMarkup(String(item.note || '')).trim(),
      updatedAt: now,
    }))
    .filter((item: ConceptState) => item.concept.length > 0);
}

export function buildSttGenerateContentRequest(
  audioBuffer: Buffer,
  mimeType: string,
  previousTranscript?: string
) {
  const rawMime = (mimeType || 'audio/webm').split(';')[0].trim().toLowerCase();
  const normalizedMime = rawMime.startsWith('audio/') ? rawMime : 'audio/webm';
  const base64Audio = audioBuffer.toString('base64');
  const contextTail =
    typeof previousTranscript === 'string' ? previousTranscript.trim().slice(-800) : '';
  const promptText = contextTail
    ? [
        'Transcribe ONLY the newly spoken words in this audio accurately. Return only the spoken text, or nothing if there is no speech. Never add explanations, quotes, or prefixes.',
        'Use the prior transcript below only for language, terminology, and sentence continuation—do NOT repeat any words from it.',
        `<prior_transcript>\n${contextTail}\n</prior_transcript>`,
      ].join('\n\n')
    : 'Transcribe this audio accurately. Return only the spoken words, or nothing if there is no speech. Never add explanations, quotes, or prefixes.';

  return {
    model: GEMINI_STT_MODEL,
    contents: {
      parts: [
        {
          inlineData: {
            mimeType: normalizedMime,
            data: base64Audio,
          },
        },
        {
          text: promptText,
        },
      ],
    },
    config: {
      systemInstruction:
        'You are a strict speech-to-text transcriber. Output only the exact spoken words in their original language with no commentary, labels, or surrounding quotes. If there is no intelligible speech, output nothing.',
      thinkingConfig: {
        thinkingLevel: GEMINI_STT_THINKING_LEVEL,
      },
    },
  };
}

export async function transcribeWithGemini(
  audioBuffer: Buffer,
  mimeType: string,
  previousTranscript?: string
): Promise<string> {
  const request = buildSttGenerateContentRequest(audioBuffer, mimeType, previousTranscript);

  return geminiKeyPool.execute(
    async (apiKey) => {
      const client = createGeminiClientForKey(apiKey, undefined, 25000);
      const response = await client.models.generateContent(request);
      const directText = (response.text ?? '').trim();
      if (directText) return directText;

      const parts = response.candidates?.[0]?.content?.parts;
      if (Array.isArray(parts)) {
        const altText = parts
          .map((part) => {
            const rec = part as unknown as {
              thought?: boolean;
              text?: string;
              audioTranscription?: { text?: string };
            };
            if (rec.thought) return '';
            return rec.text ?? rec.audioTranscription?.text ?? '';
          })
          .join('')
          .trim();
        if (altText) return altText;
      }
      return '';
    },
    {
      sweepRetryDelaysMs: [600, 1500],
      isSweepRetryableError: isTransientError,
    }
  );
}

export interface AnalyzedTextbookBlock {
  type: 'text' | 'figure';
  content?: string;
  caption?: string;
  boxId?: string;
  boxVariant?:
    | 'quote'
    | 'key'
    | 'vocab'
    | 'example'
    | 'trap'
    | 'process'
    | 'compare'
    | 'tip'
    | 'goal'
    | 'formula'
    | 'summary'
    | 'activity';
  box_2d?: [number, number, number, number];
  align?: 'left' | 'center' | 'right' | 'full';
  widthPct?: number;
}

export interface AnalyzedTextbookPageResult {
  pageKind: 'text_only' | 'visual_only' | 'mixed';
  sourceType?: 'book_page' | 'webpage';
  blocks: AnalyzedTextbookBlock[];
}

export interface TextbookPageInput {
  imageDataUrl: string;
  mimeType?: string;
  pageNumber: number;
}

export interface TextbookBatchPagePlan {
  pageIndex: number;
  pageKind: 'text_only' | 'visual_only' | 'mixed';
  sourceType: 'book_page' | 'webpage';
  figureCaptions: string[];
}

export interface TextbookBatchPlan {
  primaryLanguage: string;
  chapterContext: string;
  pages: TextbookBatchPagePlan[];
}

export interface TextbookBatchGuidance {
  primaryLanguage?: string;
  chapterContext?: string;
  expectedPageKind?: 'text_only' | 'visual_only' | 'mixed';
  expectedSourceType?: 'book_page' | 'webpage';
  expectedFigureCaptions?: string[];
}

export { isGenericOrEmptyFigureCaption };

function validateRasterPage(p: TextbookPageInput, idx: number): {
  pageIndex: number;
  pageNumber: number;
  mimeType: string;
  base64: string;
} {
  const parsedUrl = parseDataUrl(p.imageDataUrl);
  if (!parsedUrl) {
    throw new Error(`Invalid image data URL for textbook page #${idx + 1}.`);
  }
  const rawMime = (p.mimeType || parsedUrl.mimeType || 'image/jpeg').toLowerCase();
  const mimeType = rawMime === 'image/jpg' ? 'image/jpeg' : rawMime;
  if (!SUPPORTED_RASTER_MIMES.has(mimeType)) {
    throw new Error(`Unsupported textbook page image type: ${mimeType}`);
  }
  return {
    pageIndex: idx,
    pageNumber: p.pageNumber,
    mimeType,
    base64: parsedUrl.base64,
  };
}

/**
 * Phase 1 (Holistic Batch Planner):
 * Inspects ALL uploaded images together in one lightweight pass to determine:
 * - One consistent primary language across the batch & existing textbook context
 * - Brief chapter/topic continuity context so heading levels stay consistent
 */
export async function planTextbookBatchWithGemini(params: {
  model?: GeminiModel;
  pages: TextbookPageInput[];
  documentContext?: string;
}): Promise<TextbookBatchPlan> {
  if (!Array.isArray(params.pages) || params.pages.length === 0) {
    return { primaryLanguage: '', chapterContext: '', pages: [] };
  }

  const model = params.model || GEMINI_CHAT_MODEL;
  const validatedPages = params.pages.map((p, idx) => validateRasterPage(p, idx));
  const contextHint = (params.documentContext || '').trim().slice(0, 1200);

  const parts: Part[] = [];
  for (const page of validatedPages) {
    parts.push({ text: `Image pageIndex=${page.pageIndex} (sequence #${page.pageNumber}):` });
    parts.push({ inlineData: { mimeType: page.mimeType, data: page.base64 } });
  }
  parts.push({
    text: `Inspect ALL ${validatedPages.length} textbook image(s) TOGETHER as one continuous reading batch.${
      contextHint
        ? `\n\nExisting textbook text context (match this language & heading hierarchy):\n"""\n${contextHint}\n"""`
        : ''
    }\n\nDetermine the single primaryLanguage, a brief 1-sentence chapterContext summarizing the topic and heading hierarchy, and for each pageIndex 0..${validatedPages.length - 1}, whether it contains readable text.`,
  });

  const parsed = await geminiKeyPool.execute(
    async (apiKey) => {
      const ai = createGeminiClientForKey(apiKey);
      const response = await ai.models.generateContent({
        model,
        contents: { parts },
        config: {
          systemInstruction: `You are planning consistent verbatim text extraction across a multi-image upload (textbook pages or website article screenshots).
Your ONLY job in this planning step is to look at ALL images together and produce a compact manifest:
1. "primaryLanguage": The single dominant language of the main study/article content (e.g. "Persian" or "English").
2. "chapterContext": 1 concise sentence summarizing the main chapter/article topic and exact heading hierarchy across these images (# for top Chapter/Unit/Part, ## for Lesson/گفتار/Section directly under it, ### for topic subheadings and printed activity titles) so each image formats cleanly into one unified document.
3. "pages": An array with ONE entry for EVERY pageIndex 0..${validatedPages.length - 1}:
   - "sourceType": "webpage" if the image is a website, news article, blog, wiki, forum, or documentation screenshot (has browser chrome, site mastheads/navbars, ads, sidebars, share/follow buttons, subscription banners, or web layout), or "book_page" if it is a printed/scanned textbook page, PDF page, worksheet, slide, or notes page.
   - "pageKind": "text_only" if the image contains readable main body text outside pictures/diagrams/ads, or "visual_only" if it is only a standalone picture/diagram with no main body text.`,
          ...(model === 'gemini-3.5-flash-lite'
            ? {}
            : { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }),
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              primaryLanguage: { type: Type.STRING },
              chapterContext: { type: Type.STRING },
              pages: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    pageIndex: { type: Type.INTEGER },
                    sourceType: { type: Type.STRING },
                    pageKind: { type: Type.STRING },
                  },
                  required: ['pageIndex', 'sourceType', 'pageKind'],
                },
              },
            },
            required: ['primaryLanguage', 'chapterContext', 'pages'],
          },
        },
      });

      const rawText = (response.text ?? '{}').trim();
      const fenced = rawText.match(/```(?:json)?\s*([\s\S]*?)```/i);
      const jsonCandidate = fenced?.[1] ? fenced[1].trim() : rawText;
      return JSON.parse(jsonCandidate) as Record<string, unknown>;
    },
    {
      sweepRetryDelaysMs: [700, 1500],
      isSweepRetryableError: (err) => isTransientError(err) || err instanceof SyntaxError,
      waitFn: waitWithAbort,
    }
  );

  const primaryLanguage = typeof parsed.primaryLanguage === 'string' ? parsed.primaryLanguage.trim() : '';
  const chapterContext = typeof parsed.chapterContext === 'string' ? parsed.chapterContext.trim() : '';
  const rawPages = Array.isArray(parsed.pages) ? (parsed.pages as Array<Record<string, unknown>>) : [];

  const pages: TextbookBatchPagePlan[] = validatedPages.map((_, idx) => {
    const matched = rawPages.find((p) => Number(p?.pageIndex) === idx) ?? rawPages[idx] ?? null;
    const rawKind = String(matched?.pageKind || 'text_only');
    const pageKind: TextbookBatchPagePlan['pageKind'] =
      rawKind === 'visual_only' ? 'visual_only' : 'text_only';
    const rawSource = String(matched?.sourceType || 'book_page');
    const sourceType: TextbookBatchPagePlan['sourceType'] =
      rawSource === 'webpage' ? 'webpage' : 'book_page';
    return { pageIndex: idx, pageKind, sourceType, figureCaptions: [] };
  });

  return { primaryLanguage, chapterContext, pages };
}

/**
 * Phase 2 (Per-Page Precision Text Extractor):
 * Focuses 100% of vision/OCR attention on ONE page image, extracting ONLY structured,
 * sleek book-page Markdown text while preserving every printed word 100% verbatim.
 */
export async function analyzeTextbookPageWithGemini(params: {
  model?: GeminiModel;
  imageDataUrl: string;
  mimeType?: string;
  pageNumber: number;
  documentContext?: string;
  batchGuidance?: TextbookBatchGuidance;
}): Promise<AnalyzedTextbookPageResult> {
  const model = params.model || GEMINI_CHAT_MODEL;
  const validated = validateRasterPage(
    {
      imageDataUrl: params.imageDataUrl,
      mimeType: params.mimeType,
      pageNumber: params.pageNumber,
    },
    0
  );

  const contextHint = (params.documentContext || '').trim().slice(0, 1200);
  const guidance = params.batchGuidance;

  const guidanceNotes: string[] = [];
  if (guidance?.expectedSourceType) {
    guidanceNotes.push(`Batch source type: ${guidance.expectedSourceType}`);
  }
  if (guidance?.primaryLanguage) {
    guidanceNotes.push(`Batch primary language: ${guidance.primaryLanguage}`);
  }
  if (guidance?.chapterContext) {
    guidanceNotes.push(`Chapter/article topic: ${guidance.chapterContext}`);
  }

  const promptText = [
    `Classify this image ("webpage" vs "book_page") and extract ONLY the main readable content verbatim (sequence #${params.pageNumber}) into clean structured Markdown.`,
    guidanceNotes.length > 0 ? `BATCH CONTEXT:\n${guidanceNotes.join('\n')}` : '',
    contextHint
      ? `PRECEDING CONTEXT (continue seamlessly in the same language & heading hierarchy):\n"""\n${contextHint}\n"""`
      : '',
  ]
    .filter(Boolean)
    .join('\n\n');

  const parsed = await geminiKeyPool.execute(
    async (apiKey) => {
      const ai = createGeminiClientForKey(apiKey);
      const response = await ai.models.generateContent({
        model,
        contents: {
          parts: [
            { inlineData: { mimeType: validated.mimeType, data: validated.base64 } },
            { text: promptText },
          ],
        },
        config: {
          systemInstruction: `You are a precision document & webpage reader-mode OCR extractor. First classify whether the image is a website screenshot ("webpage") or a book/study document ("book_page"), then extract ONLY the primary readable content verbatim into sleek Markdown—WITHOUT transcribing text inside photos/diagrams, WITHOUT changing a single word, and placing [[IMAGE_BOX: subtitle]] placeholders only for genuine main-content figures.

STEP 1 — CLASSIFY "sourceType" BEFORE WRITING MARKDOWN:
- "webpage": screenshots of websites, news articles, blogs, wikis, online docs, or forums (identifiable by browser chrome, site logos/mastheads, navigation bars, donation/subscription banners, advertisements, left/right sidebars, Share/Follow buttons, cookie notices, or web UI).
- "book_page": printed or scanned textbook pages, PDF pages, worksheets, lecture slides, or handwritten/typed notes.

STEP 2A — SPECIAL WEBSITE READER-MODE RULES (APPLY STRICTLY WHENEVER "sourceType" IS "webpage"):
When extracting from a website screenshot, isolate ONLY the primary central article / post / documentation column and COMPLETELY IGNORE surrounding webpage clutter:
- STRICTLY EXCLUDE ALL WEBPAGE CHROME, ADS, SIDEBARS, & UI NOISE:
  - Browser bars, tabs, address bars, bookmarks, scrollbars, OS taskbars.
  - Site mastheads/logos (e.g. "The Guardian"), top navbars, breadcrumbs, and category/section tags or badges (e.g. "Film", "News", "Opinion", "Home > Science").
  - Paywall, donation, subscription, or account banners (e.g. "Support the Guardian", "Fund independent journalism...", "Claim discount", "Print subscriptions", "My account", "Subscribe", "Sign in", currency/edition selectors like "Eur").
  - Advertisements & promotional cards (e.g. "Advertisement", "Sponsored", "WPS Compress PDF", "DOWNLOAD", AdChoices icons).
  - Left/right sidebars, separate metadata rails, social/action widgets, & sharing buttons (e.g. "Share", "Prefer the Guardian on Google", "Follow", "Bookmark", "Print", "Listen", "Comments", newsletter signups, cookie banners, and standalone sidebar byline/timestamp widgets like "Andrew Pulver" / "Thu 26 Nov 2026 15.52 CET" when sitting in a separate left/right chrome column outside the main article body).
  - "Related stories", "Most viewed", "More on this story", "Recommended", comment sections, and page footers.
- WHAT TO EXTRACT FROM A WEBPAGE:
  - Only the primary article's main headline (# Title), its editorial standfirst/subtitle directly under the headline (## Subtitle or lead paragraph), section subheadings (## / ###), body paragraphs, inline lists, blockquotes, tables, code blocks, and formulas—100% verbatim in reading order.
- WEBSITE IMAGES ([[IMAGE_BOX: ...]]):
  - Emit [[IMAGE_BOX: <subtitle>]] ONLY for genuine, substantially visible editorial photos, charts, or diagrams inside the **main article body** (putting the printed photo caption verbatim inside the tag, e.g. [[IMAGE_BOX: 'It was the Twilight Zone' ... Amanda Seyfried. Photograph: Evan Agostini/AP]], without repeating that caption as text).
  - NEVER emit [[IMAGE_BOX: ...]] for advertisements, download/promo banners, site mastheads/logos, author avatars, social/UI icons, related-story thumbnails, OR **partially cut-off / peeking image slivers at the top or bottom border of the screenshot** (e.g., an image edge cut off at the bottom of the viewport with no visible caption).

STEP 2B — TEXTBOOK / DOCUMENT RULES (WHEN "sourceType" IS "book_page"):
1. EXTRACT ONLY WRITTEN BOOK TEXT — NEVER TRANSCRIBE TEXT INSIDE PICTURES OR DIAGRAMS:
   - Read every written section of the page from top to bottom: colored chapter/unit banners, titles, subtitles, body paragraphs above/below/beside illustrations, lists, tables, equations, and book callout/sidebar boxes (e.g. واژه‌شناسی, فعالیت, بیشتر بدانید, گفت‌وگو کنید).
   - **STRICTLY DO NOT TRANSCRIBE** any labels, callout words, pointer names, arrows, axis numbers, or annotations printed **inside or pointing onto pictures, illustrations, anatomical/scientific diagrams, photographs, or charts**. Never convert diagram labels into bullet lists or prose.
   - **STRICTLY SKIP ALL PAGE NUMBERS & CHROME**: Never transcribe standalone page numbers printed in top/bottom corners, margins, headers, or footers (e.g. "۴۷", "۴۸", "48", "صفحه ۴۸", "Page 48"), repetitive running chapter headers/footers, or QR codes.
   - Even if an illustration or photograph occupies most of the page, extract ALL written body paragraphs, headings, and boxes around it verbatim, AND mark each illustration with an image placeholder box (Rule 4).

SHARED RULES FOR BOTH MODES:
2. 100% VERBATIM WORDINGS & PUNCTUATION — ZERO PARAPHRASING, ADDITIONS, OR REMOVALS:
   - Transcribe every extracted word, sentence, number, heading, subheading, list item, footnote, table cell, equation, and box text 100% VERBATIM in its original language (Persian/Farsi, English, Arabic, or mixed).
   - NEVER paraphrase, summarize, simplify, translate, reword, delete, invent, or insert ANY word or punctuation mark (including never adding extra colons \`:\` that were not printed).
   - Double-check script accuracy carefully—especially Persian/Farsi letters, word spaces, diacritics, and ZWNJ (NEVER mix Latin letters into Persian words, and preserve proper word spacing such as "آموختید که", "ساختار", "یاخته‌ای", "رگ‌های").
3. CLEAN HIERARCHICAL BOOK & DOCUMENT FORMATTING (100% VERBATIM — DO NOT ALTER WORDS):
   - Universal Heading Hierarchy (apply consistently across ANY book, format, or language — Persian, Arabic, English, etc. — using ONLY exact printed text):
     - \`#\` (Level 1 — Top Division / Chapter / Unit / Part / Book Opener or Main Webpage Headline ONLY): Use \`#\` strictly for top-level divisions (e.g., \`فصل ...\`, \`بخش ...\`, \`باب ...\`, \`Chapter ...\`, \`Unit ...\`, \`Part ...\`, \`Module ...\`) or the main article headline. Whenever a chapter/unit badge or number and its title appear separately (e.g., \`فصل ۴\` above \`گردش مواد در بدن\`, or \`Chapter 4\` above \`Circulation\`), ALWAYS combine them into ONE unified \`#\` heading: \`# فصل ۴ — گردش مواد در بدن\` or \`# Chapter 4 — Circulation\`. NEVER split the label and title into two separate headings!
     - \`##\` (Level 2 — Lesson / Lecture / Major Section directly under a Chapter): Use \`##\` (NEVER \`#\`!) for subordinate lessons, lectures, or dotted numbered sections (e.g., \`گفتار ۱\`, \`گفتار ۲\`, \`درس ۱\`, \`3.3 ...\`, \`۳.۳ ...\`, \`۴.۱ ...\`, \`Lesson 1\`, \`Lecture 2\`, \`Section 4.1\`), or webpage section headings. Always use **dots** (\`3.3\`, \`۳.۳\`, \`۴.۱\`) for numbered sections — NEVER hyphens (\`3-3\`, \`۳-۳\`, \`۴-۱\`). Whenever the lesson/section badge and its title appear separately (e.g., \`گفتار ۱\` next to \`قلب\`), ALWAYS combine them into ONE unified \`##\` heading: \`## گفتار ۱ — قلب\` or \`## گفتار ۲ — رگ‌ها\` or \`## Lesson 1 — The Heart\`.
     - \`###\` (Level 3 — Topic Subheadings Inside a Lesson, Recurring Layer/Stage Titles & Printed Activity Titles): Use \`###\` for topic headings inside a lesson (e.g., \`### سرخرگ‌ها\`), ALL recurring parallel structural labels (\`### لایه ۱: ...\`, \`### لایه ۲: ...\`, \`### لایه ۳: ...\`, \`### مرحله ۱: ...\`), and titled box/activity headers (\`### فعالیت ۵ — اندازه‌گیری فشار خون\`). Be 100% consistent across parallel items! NEVER promote parenthetical remarks like \`(مفهوم جفت‌سازی قطعات)\` or sentence fragments to headings!
     - \`####\` (Level 4 — Minor Subheadings): Use \`####\` for finer subdivisions beneath \`###\`.
   - Paragraphs & Sentence Integrity (CRITICAL): Separate distinct paragraphs with blank lines (\n\n). ALWAYS keep every sentence and every parenthetical phrase \`(...)\` intact on a single line—NEVER split a sentence mid-clause or mid-parenthesis onto a new line, and NEVER split an inline comma-separated phrase (\`A، B، C\`) into fake separate bullet lines ending with commas!
   - Clean Typography — ZERO Automatic Word Highlighting:
     - NEVER invent or inject inline highlight/chip delimiters (\`==...==\`, \`@@...@@\`, \`++...++\`, \`!!...!!\`, \`^^...^^\`, or \`%%...%%\`) around words or sentences! Keep body text and list items clean, uniform, and unhighlighted. Never emit backslash escapes like \`\\!\`.
     - Use \`**bold**\` and \`*italic*\` ONLY where the printed text itself is bold/italicized (e.g., key bolded terms like \`**بنداره مویرگی**\`, \`**دریچه دولختی**\`, or bold lead-ins like \`**فشار خون:**\`), keeping asterisks cleanly paired in bidirectional RTL/LTR text and never mid-word.
   - Lists, Sub-text, الف/ب Sub-numbering & Tables: Structure multi-level hierarchy cleanly using standard Markdown lists (\`-\` or \`1.\`) with 4-space indentation (\`    \`) for ALL child sub-bullets, child sub-letters, bridging colon lead-ins, AND explanatory paragraphs underneath a parent numbered item (including the final numbered item!). NEVER break inline comma enumerations inside prose into bullets—only format actual printed list items as lists. Use Persian letter numbering (\`الف.\`, \`ب.\`, \`ج.\`) ONLY as indented sub-items inside a numbered item when elements are counted starting from \`الف.\` inside that exact number — NEVER emit orphan \`ب.\`, \`ج.\`, etc. when there is no \`الف.\` right above it in the same list! Output valid GFM Markdown tables (\`| Col1 | Col2 |\n| :--- | :--- |\n| Val1 | Val2 |\` on consecutive single lines with concise \`| :--- |\` separators—NEVER insert blank lines between table rows) ONLY when part of the main prose/article—never from diagram labels or website nav/share buttons.
   - Consistent Framed Boxes & Callout Cards (wrap existing printed boxes/sidebars/quotes cleanly WITHOUT inventing extra prose; NEVER split a box/tip/goal header from any of its paragraphs into half-in/half-out sections — ALWAYS keep ALL paragraphs belonging to a goal or box inside ONE single \`>\` box by starting every line, including empty divider lines, with \`>\`; choose the matching tag so each box type looks visually distinct):
     - Start EVERY textbook activity, experiment, enrichment, tip, or terminology card with ONE unified \`> ### <label> — <title>\` header line (or \`> ### <label>\` if untitled) — NEVER use \`##\` inside \`>\`, and NEVER split a box label like \`بیشتر بدانید\` or \`نکته طلایی تعمیرکار:\` from its explanatory paragraph below it into two separate \`>\` cards! Correct single-box form:
       > [!TIP] نکته طلایی تعمیرکار
       >
       > تمام تراشه‌ها و قطعات هوشمند موبایل...
     - \`> [!GOAL]\` for chapter/lesson goal & learning objective callouts (\`هدف این فصل\`, \`اهداف یادگیری\`, \`Learning Objectives\`). Keep ALL sentences and ALL paragraphs of \`هدف این فصل\` inside that ONE \`> [!GOAL]\` box—never leave the second paragraph outside the box!
     - \`> [!FORMULA]\` for key laws, equations, and formula highlights (\`$$...$$\`, \`فرمول\`, \`قانون اہم\`).
     - \`> [!SUMMARY]\` for summary / takeaway boxes (\`جمع‌بندی\`, \`خلاصه فصل\`, \`Key Takeaway\`).
     - \`> [!VOCAB]\` for terminology/word-origin boxes (even if no explicit heading was printed, e.g. \`تاجی (Coronary / کرونر)\` word breakdowns). For Persian/RTL content, ALWAYS format its header as \`> ### واژه‌شناسی — <term>\` (or \`> ### واژه‌شناسی\`) — NEVER write \`ترمینولوژی\` and NEVER write English \`Terminology\` on Persian boxes. For English/LTR content, use \`> ### Terminology — <term>\` (or \`> ### Terminology\`). NEVER duplicate both labels.
     - \`> [!KEY]\` for enrichment/reference sidebars and key rules (e.g., \`> ### بیشتر بدانید — <title>\`, \`> ### نکته — <title>\`, key principles).
     - \`> [!TIP]\` for practical tips/tricks/advice sidebars (e.g., \`> [!TIP] **نکته طلایی تعمیرکار:**\` + \`> body...\` inside the SAME \`>\` box).
     - \`> [!EXAMPLE]\` for worked examples or case studies.
     - \`> [!TRAP]\` for explicit warnings/caution boxes (\`تذکر\`, \`هشدار\`, \`توجه\`).
     - \`> [!PROCESS]\` for explicit multi-step sequence boxes and \`> [!COMPARE]\` for direct comparisons.
     - \`> [!ACTIVITY]\` (or \`>\` with \`### فعالیت ...\`) for printed activity/experiment/discussion boxes (\`فعالیت\`, \`آزمایش\`, \`فکر کنید\`, \`گفت‌وگو کنید\`, \`خود را بیازمایید\`, \`کار در کلاس\`). Use plain \`>\` for literary pull-quotes.
   - Bilingual Headings & Numbered Items: Preserve natural document language order (e.g., \`1. رساناها (Conductors):\`) without converting Persian numbered items into English-first order.
   - Math & Formulas: Inline $...$ and display $$...$$.
   - Reading Order: For multi-column book prose, read each column completely in natural reading order (RTL for Persian/Arabic, LTR for English). For webpages, ignore UI/ad sidebars completely and read only the main article column.
4. IMAGE PLACEHOLDER BOXES WITH SUBTITLES ([[IMAGE_BOX: subtitle]]):
   - Place each [[IMAGE_BOX: <subtitle>]] at the exact pedagogical reading position right after the sentence or numbered step that introduces/explains that visual (not blindly at the top or bottom of a section).
   - FIGURES INSIDE BOXES (CRITICAL): Whenever a diagram/photo belongs to an activity, experiment, enrichment, or other boxed section (e.g. inside \`فعالیت\`, \`آزمایش\`, \`بیشتر بدانید\`, \`کار در کلاس\`), place \`> [[IMAGE_BOX: <subtitle>]]\` **INSIDE** that same continuous \`>\` box (never outside it!) so the box stays unbroken before and after the figure.
   - If the figure has a printed caption/subtitle (e.g. "شکل ۴ـ دریچه‌های قلب" or "'It was the Twilight Zone' ... Photograph: Evan Agostini/AP"), put that EXACT printed caption verbatim inside [[IMAGE_BOX: ...]] and NEVER repeat that caption as a separate text line above or below the box.
   - On a "book_page", if an uncaptioned full textbook illustration appears (e.g. a chapter opener illustration), write a brief clear descriptive subtitle in the textbook's primary language. On a "webpage", NEVER invent placeholder boxes for cut-off edge slivers, ads, logos, avatars, or decorative UI.
   - NEVER emit [[IMAGE_BOX: ...]] for QR codes, margin page-number icons, tiny decorative ornaments, or page borders.
   - NEVER emit [[IMG-N]] tags.`,
          ...(model === 'gemini-3.5-flash-lite'
            ? {}
            : { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }),
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              sourceType: {
                type: Type.STRING,
                description: 'Either "webpage" (website/news/blog/docs screenshot with UI chrome, ads, or sidebars) or "book_page" (textbook/PDF/handout/slide).',
              },
              markdown: {
                type: Type.STRING,
                description:
                  'Complete verbatim structured main-content Markdown/LaTeX extracted from the image (with all webpage chrome, ads, sidebars, and UI noise excluded when sourceType is webpage), including [[IMAGE_BOX: subtitle]] lines where main figures belong.',
              },
            },
            required: ['sourceType', 'markdown'],
          },
        },
      });

      const rawText = (response.text ?? '{}').trim();
      const fenced = rawText.match(/```(?:json)?\s*([\s\S]*?)```/i);
      const jsonCandidate = fenced?.[1] ? fenced[1].trim() : rawText;
      return JSON.parse(jsonCandidate) as Record<string, unknown>;
    },
    {
      sweepRetryDelaysMs: [800, 1800],
      isSweepRetryableError: (err) => isTransientError(err) || err instanceof SyntaxError,
      waitFn: waitWithAbort,
    }
  );

  let blocks: AnalyzedTextbookBlock[] = [];
  const markdown = typeof parsed.markdown === 'string' ? parsed.markdown.trim() : '';

  if (markdown) {
    blocks = parseAnalyzedMarkdownWithImageBoxes(markdown);
  } else if (Array.isArray(parsed.blocks)) {
    for (const raw of parsed.blocks as Array<Record<string, unknown>>) {
      if (raw?.type === 'figure') {
        blocks.push({
          type: 'figure',
          caption: typeof raw.caption === 'string' ? raw.caption.trim() : '',
        });
      } else if (typeof raw?.content === 'string' && raw.content.trim()) {
        blocks.push(...parseAnalyzedMarkdownWithImageBoxes(raw.content));
      }
    }
  }

  blocks = normalizeAnalyzedBlocksHeadingHierarchy(blocks);

  const sourceType: AnalyzedTextbookPageResult['sourceType'] =
    parsed.sourceType === 'webpage'
      ? 'webpage'
      : parsed.sourceType === 'book_page'
        ? 'book_page'
        : guidance?.expectedSourceType;

  const hasText = blocks.some((b) => b.type === 'text' && Boolean(b.content?.trim()));
  const hasFigure = blocks.some((b) => b.type === 'figure');
  const pageKind: AnalyzedTextbookPageResult['pageKind'] =
    hasText && hasFigure ? 'mixed' : hasFigure ? 'visual_only' : 'text_only';

  return { pageKind, sourceType, blocks };
}

export async function analyzeTextbookPagesWithGemini(params: {
  model?: GeminiModel;
  pages: TextbookPageInput[];
  documentContext?: string;
}): Promise<AnalyzedTextbookPageResult[]> {
  if (!Array.isArray(params.pages) || params.pages.length === 0) {
    return [];
  }

  let plan: TextbookBatchPlan | null = null;
  if (params.pages.length > 1) {
    try {
      plan = await planTextbookBatchWithGemini(params);
    } catch {
      plan = null;
    }
  }

  let runningContext = (params.documentContext || '').trim();
  const results: AnalyzedTextbookPageResult[] = [];

  for (let i = 0; i < params.pages.length; i++) {
    const pagePlan = plan?.pages[i];
    const pageResult = await analyzeTextbookPageWithGemini({
      model: params.model,
      imageDataUrl: params.pages[i].imageDataUrl,
      mimeType: params.pages[i].mimeType,
      pageNumber: params.pages[i].pageNumber,
      documentContext: runningContext || undefined,
      batchGuidance: plan
        ? {
            primaryLanguage: plan.primaryLanguage,
            chapterContext: plan.chapterContext,
            expectedPageKind: pagePlan?.pageKind,
            expectedSourceType: pagePlan?.sourceType,
            expectedFigureCaptions: pagePlan?.figureCaptions,
          }
        : undefined,
    });
    results.push(pageResult);

    const addedText = pageResult.blocks
      .filter((b) => b.type === 'text' && b.content)
      .map((b) => b.content!.trim())
      .join('\n\n');
    if (addedText) {
      runningContext = `${runningContext}\n\n${addedText}`.trim().slice(-1200);
    }
  }

  return results;
}

export interface ScrapedTextbookWebpageResult {
  url: string;
  title: string;
  pageKind: 'text_only' | 'visual_only' | 'mixed';
  sourceType: 'webpage';
  blocks: AnalyzedTextbookBlock[];
}

interface TavilyExtractResultItem {
  url: string;
  raw_content: string;
  images?: string[];
  title?: string;
}

interface TavilyExtractFailedItem {
  url: string;
  error: string;
}

async function callTavilyExtract(
  tavilyKey: string,
  urls: string[],
  extractDepth: 'advanced' | 'basic'
): Promise<{
  results: TavilyExtractResultItem[];
  failedResults: TavilyExtractFailedItem[];
}> {
  const upstream = await fetch('https://api.tavily.com/extract', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      api_key: tavilyKey,
      urls,
      extract_depth: extractDepth,
      format: 'markdown',
      include_images: true,
    }),
  });

  if (!upstream.ok) {
    const txt = await upstream.text().catch(() => '');
    throw new Error(
      `Tavily extract error (${upstream.status}): ${txt.slice(0, 200) || upstream.statusText}`
    );
  }

  const data = (await upstream.json()) as {
    results?: Array<Record<string, unknown>>;
    failed_results?: Array<Record<string, unknown>>;
  };

  const results: TavilyExtractResultItem[] = Array.isArray(data?.results)
    ? data.results
        .map((r) => ({
          url: String(r?.url || ''),
          raw_content: String(r?.raw_content || ''),
          images: Array.isArray(r?.images) ? r.images.map((img) => String(img)) : [],
          title: typeof r?.title === 'string' && r.title.trim() ? r.title.trim() : undefined,
        }))
        .filter((r) => Boolean(r.url && r.raw_content.trim()))
    : [];

  const failedResults: TavilyExtractFailedItem[] = Array.isArray(data?.failed_results)
    ? data.failed_results.map((f) => ({
        url: String(f?.url || ''),
        error: String(f?.error || 'Could not extract page content.'),
      }))
    : [];

  return { results, failedResults };
}

function inferTitleFromMarkdownOrUrl(markdown: string, url: string): string {
  const headingMatch = markdown.match(/^#{1,2}\s+(.+)$/m);
  if (headingMatch?.[1]) {
    return headingMatch[1].replace(/\s+/g, ' ').trim();
  }
  try {
    return new URL(url).hostname.replace(/^www\./i, '');
  } catch {
    return url;
  }
}

async function fetchWebpageHtmlMetadata(url: string): Promise<WebpageHtmlMetadata> {
  const delays = [350];
  for (let attempt = 0; attempt <= delays.length; attempt++) {
    try {
      const res = await fetchPublicHttp(
        url,
        {
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
            Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            'Accept-Language': 'en-US,en;q=0.9',
          },
        },
        { timeoutMs: 5000, maxBytes: 512 * 1024 }
      );
      if (!res.ok) {
        if ((res.status === 502 || res.status === 503 || res.status === 504) && attempt < delays.length) {
          await waitWithAbort(delays[attempt]);
          continue;
        }
        return {};
      }
      const ct = (res.headers.get('content-type') || '').toLowerCase();
      if (ct && !ct.includes('html') && !ct.includes('xml')) {
        return {};
      }
      return extractWebpageMetadataFromHtml(res.text.slice(0, 260000), res.url || url);
    } catch {
      if (attempt < delays.length) {
        await waitWithAbort(delays[attempt]);
        continue;
      }
      return {};
    }
  }
  return {};
}

async function structureScrapedWebpageWithGemini(params: {
  model?: GeminiModel;
  url: string;
  rawContent: string;
  suggestedTitle?: string;
  authorHint?: string;
  publishedDateHint?: string;
  heroImageAlt?: string;
  heroImageUrl?: string;
  images?: string[];
  documentContext?: string;
}): Promise<{ title: string; markdown: string }> {
  const model = params.model || GEMINI_CHAT_MODEL;
  const contextHint = (params.documentContext || '').trim().slice(0, 1000);
  const precleaned = precleanWebpageMarkdown(params.rawContent);
  const clippedContent = (precleaned || params.rawContent.trim()).slice(0, 110000);
  const imageCountNote =
    Array.isArray(params.images) && params.images.length > 0
      ? `\nExtracted article image URLs (${params.images.length}): ${params.images.slice(0, 3).join(', ')}`
      : '';
  const bylineLine = [params.authorHint, params.publishedDateHint].filter(Boolean).join(' · ');

  const promptText = [
    `Source URL: ${params.url}${imageCountNote}`,
    params.suggestedTitle ? `REQUIRED Top-Level Article Headline (MUST open with # heading): ${params.suggestedTitle}` : '',
    bylineLine ? `Article Header Byline / Date (if omitted from scraped body): ${bylineLine}` : '',
    params.heroImageUrl
      ? `Editorial Hero Photo Present at Top (${params.heroImageUrl})${params.heroImageAlt ? ` — Caption/Alt: ${params.heroImageAlt}` : ' — include concise [[IMAGE_BOX: ...]] right under the header if not already in body'}`
      : '',
    contextHint
      ? `PRECEDING TEXTBOOK CONTEXT (keep heading hierarchy aligned if relevant):\n"""\n${contextHint}\n"""`
      : '',
    `RAW SCRAPED WEBPAGE MARKDOWN:\n"""\n${clippedContent}\n"""`,
  ]
    .filter(Boolean)
    .join('\n\n');

  const responseText = await geminiKeyPool.execute(
    async (apiKey) => {
      const ai = createGeminiClientForKey(apiKey);
      const response = await ai.models.generateContent({
        model,
        contents: promptText,
        config: {
          systemInstruction: `You are a precision website reader-mode extractor. You receive raw Markdown scraped from a webpage and optional verified page-header metadata, and must output ONLY the clean primary article, essay, post, or documentation—keeping EVERY article word 100% VERBATIM while removing webpage chrome and structuring headings, callout boxes, lists, and tables cleanly.

RULES:
1. MANDATORY TITLE, BYLINE & OUTPUT FORMAT:
   - Output ONLY the formatted Markdown directly. Do NOT wrap output in \`\`\`markdown fences, JSON, or commentary.
   - ALWAYS start line 1 with \`# <exact primary article headline>\`! Use the provided Article Headline whenever the raw scraped body skipped it. NEVER skip the main article title.
   - If a standfirst/subheadline or verified Byline/Date header is present at the top (e.g. \`*Ryan Daws · 26th November 2026*\`), include it cleanly right beneath \`# Title\`, and use \`## <exact section heading>\` / \`### <subsection>\` for sections.
2. STRICTLY STRIP ALL WEBPAGE CHROME, PROMOS, & UI NOISE:
   - Remove accessibility skip links, carousel controls ("Close dialogue 1/3", "Next image", "Previous image"), site mastheads/logos, navbars, breadcrumbs, category pills, cookie/privacy notices, and copyright footers.
   - Remove ALL donation, fundraiser, membership, paywall, & subscription widgets ("Support the Guardian", "Collapse banner", "Subscribe", "Sign in", etc.).
   - Remove advertisements, social share bars, author-bio sidebars sitting outside the article prose, comments, and "Related stories" / "More on this story" link lists.
   - Convert inline Markdown links \`[anchor text](https://...)\` in prose to plain readable text \`anchor text\`—NEVER output raw URLs or tracking links.
3. 100% VERBATIM WORDING — ZERO PARAPHRASING OR INVENTED PROSE:
   - Keep EVERY kept article word, headline, subtitle, quote, paragraph, list item, table cell, code block, and mathematical expression 100% VERBATIM in exact reading order and original language.
   - Fix obvious HTML drop-cap splits if the first word of a paragraph is broken by one letter + space (e.g. \`M ike Leigh\` -> \`Mike Leigh\`).
   - NEVER paraphrase, summarize, translate, reorder, or add explanatory sentences/labels that are not part of the article!
4. CLEAN HIERARCHICAL FORMATTING (NO AUTOMATIC WORD HIGHLIGHTING):
   - NEVER insert inline highlight/chip delimiters (\`==...==\`, \`@@...@@\`, \`++...++\`, \`!!...!!\`, \`^^...^^\`, or \`%%...%%\`) around words or phrases. Keep article prose clean and readable.
   - Use \`**bold**\` and \`*italic*\` only where the article itself emphasizes a term or structural anchor.
   - Callout Cards (use ONLY for genuinely distinct sidebars/boxes or key summary/definition callouts verbatim, prefixing every line inside multi-paragraph callouts with \`>\`, including blank divider lines):
     - \`> [!GOAL]\`, \`> [!KEY]\`, \`> [!TIP]\`, \`> [!FORMULA]\`, \`> [!SUMMARY]\`, \`> [!EXAMPLE]\`, \`> [!TRAP]\`, \`> [!PROCESS]\`, \`> [!VOCAB]\`, \`> [!COMPARE]\`
     - Standard \`>\` blockquotes for direct verbatim quotes from people or reports.
   - Use clean nested Markdown lists (\`-\` or \`1.\`) with 4-space indentation (\`    \`) for child sub-points/explanations, valid contiguous GFM Markdown comparison tables (header, \`| :--- | :--- |\` separator, and rows on consecutive single lines with ZERO blank lines between rows) when structured comparisons exist, and KaTeX \`$...$\` / \`$$...$$\` + fenced code blocks where appropriate.
5. EDITORIAL ARTICLE IMAGE BOXES (\`[[IMAGE_BOX: ...]]\`):
   - Emit standalone \`[[IMAGE_BOX: <caption or concise subject description>]]\` at the exact position of genuine editorial photos, charts, or diagrams in the main article (including the main hero photo right under the headline/byline if an editorial hero photo was detected).
   - Strip generic prefixes like \`Image 1:\`; if a printed caption follows an image, put it inside \`[[IMAGE_BOX: ...]]\` without duplicating it beneath.
   - NEVER emit \`[[IMAGE_BOX: ...]]\` for logos, author avatars, social icons, ads, or related-story thumbnails.
   - NEVER output raw \`![...](...)\` or \`[[IMG-N]]\`.`,
          ...(model === 'gemini-3.5-flash-lite'
            ? {}
            : { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }),
        },
      });
      return response.text ?? '';
    },
    {
      sweepRetryDelaysMs: [800, 1800],
      isSweepRetryableError: isTransientError,
      waitFn: waitWithAbort,
    }
  );

  const cleanedMd = responseText
    .trim()
    .replace(/^```(?:markdown|md)?\s*\n([\s\S]*?)\n```\s*$/i, '$1')
    .trim();
  const title =
    (params.suggestedTitle || '').trim() ||
    inferTitleFromMarkdownOrUrl(cleanedMd, params.url);
  const markdown = ensureWebpageMarkdownHasTitle(cleanedMd, params.suggestedTitle);
  return { title, markdown };
}

function parseJinaReaderMarkdown(raw: string): { title: string; body: string } {
  const normalized = raw.replace(/\r\n/g, '\n').trim();
  const titleMatch = normalized.match(/^Title:\s*(.+)$/m);
  const title = titleMatch?.[1]?.trim() || '';
  const markerIdx = normalized.indexOf('Markdown Content:');
  let body =
    markerIdx !== -1
      ? normalized.slice(markerIdx + 'Markdown Content:'.length).trim()
      : normalized.replace(/^(?:Title|URL Source|Published Time|Warning):[^\n]*\n?/gm, '').trim();

  // Rejoin drop-cap single-letter splits at start of paragraphs (excluding real words "I" and "A")
  body = body.replace(/(^|\n\n)([B-HJ-Z])\s+([a-z]{2,})/g, '$1$2$3');
  return { title, body };
}

async function fetchWithJinaReader(
  url: string
): Promise<{ url: string; raw_content: string; images: string[]; title?: string }> {
  const safeTarget = await assertPublicHttpUrl(url);
  const res = await fetch(`https://r.jina.ai/${safeTarget.href}`, {
    signal: AbortSignal.timeout(15000),
    headers: {
      Accept: 'text/markdown',
    },
  });

  if (!res.ok) {
    throw new Error(`Reader fetch failed (${res.status})`);
  }

  const text = await res.text();
  if (!text.trim() || /Warning:\s*Target URL returned error\s*(?:403|404|5\d\d)/i.test(text.slice(0, 600))) {
    throw new Error('Website blocked automated reader access.');
  }

  const { title, body } = parseJinaReaderMarkdown(text);
  if (body.length < 100) {
    throw new Error('Reader returned insufficient readable article content.');
  }

  const rawContent =
    title && !/^#\s+/m.test(body.slice(0, 200))
      ? `# ${title}\n\n${body}`
      : body;

  return {
    url,
    raw_content: rawContent,
    images: [],
    title,
  };
}

function htmlToRoughMarkdown(html: string, url: string): { title: string; markdown: string } {
  const meta = extractWebpageMetadataFromHtml(html, url);
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const fallbackTitle = titleMatch?.[1]
    ? decodeHtmlEntities(titleMatch[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim())
    : '';
  const title = meta.title || fallbackTitle;

  const articleMatch = html.match(/<article\b[\s\S]*?<\/article>/i);
  const mainMatch = html.match(/<main\b[\s\S]*?<\/main>/i);
  const bodyMatch = html.match(/<body\b[\s\S]*?<\/body>/i);
  let scope = articleMatch?.[0] || mainMatch?.[0] || bodyMatch?.[0] || html;

  scope = scope
    .replace(/<(script|style|noscript|svg|nav|header|footer|aside|form|iframe)[^>]*>[\s\S]*?<\/\1>/gi, '\n')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<img\b[^>]*>/gi, (tag) => {
      const altMatch = tag.match(/\balt\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
      const srcMatch = tag.match(/\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
      const alt = decodeHtmlEntities((altMatch?.[1] || altMatch?.[2] || '').trim());
      const src = (srcMatch?.[1] || srcMatch?.[2] || '').trim();
      if (!alt && !src) return '';
      return `\n\n![${alt || 'Image'}](${src || 'image'})\n\n`;
    })
    .replace(/<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi, (_m, level, inner) => {
      const text = decodeHtmlEntities(inner.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
      return text ? `\n\n${'#'.repeat(Number(level))} ${text}\n\n` : '';
    })
    .replace(/<blockquote[^>]*>([\s\S]*?)<\/blockquote>/gi, (_m, inner) => {
      const text = decodeHtmlEntities(inner.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
      return text ? `\n\n> ${text}\n\n` : '';
    })
    .replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, (_m, inner) => {
      const text = decodeHtmlEntities(inner.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
      return text ? `\n- ${text}` : '';
    })
    .replace(/<(?:p|div|section|br|tr)[^>]*>/gi, '\n\n')
    .replace(/<\/(?:p|div|section|ul|ol|table)>/gi, '\n\n')
    .replace(/<[^>]+>/g, ' ');

  const lines = decodeHtmlEntities(scope)
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim());
  const markdown = ensureWebpageMarkdownHasTitle(
    lines.join('\n').replace(/\n{3,}/g, '\n\n').trim(),
    title
  );
  return { title, markdown };
}

async function fetchDirectHtmlAsMarkdown(
  url: string
): Promise<{ url: string; raw_content: string; images: string[]; title?: string }> {
  const res = await fetchPublicHttp(
    url,
    {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9',
      },
    },
    { timeoutMs: 12000, maxBytes: 2 * 1024 * 1024 }
  );

  if (!res.ok) {
    throw new Error(`HTTP ${res.status} (${res.statusText || 'Blocked'})`);
  }

  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  if (contentType && !contentType.includes('text/') && !contentType.includes('html') && !contentType.includes('xml')) {
    throw new Error(`Unsupported content type: ${contentType}`);
  }

  const body = res.text;
  if (!body.trim() || /just a moment\.\.\.|cf-browser-verification|access denied/i.test(body.slice(0, 1500))) {
    throw new Error('Website blocked automated access.');
  }

  if (contentType.includes('text/plain') || contentType.includes('text/markdown')) {
    return { url: res.url || url, raw_content: body.trim(), images: [] };
  }

  const { title, markdown } = htmlToRoughMarkdown(body, res.url || url);
  if (markdown.length < 120) {
    throw new Error('Could not extract readable article body from HTML.');
  }

  return {
    url: res.url || url,
    raw_content: markdown,
    images: [],
    title,
  };
}

async function extractWebpageWithGeminiUrlContext(params: {
  url: string;
  model?: GeminiModel;
  documentContext?: string;
}): Promise<{ title: string; markdown: string } | null> {
  const safeTarget = await assertPublicHttpUrl(params.url);
  const model = params.model || GEMINI_CHAT_MODEL;
  const contextHint = (params.documentContext || '').trim().slice(0, 600);

  return geminiKeyPool.execute(async (apiKey) => {
    const ai = createGeminiClientForKey(apiKey);
    const response = await ai.models.generateContent({
      model,
      contents: [
        `Fetch and transcribe the FULL main article from this exact URL verbatim: ${safeTarget.href}`,
        contextHint ? `Preceding textbook context:\n${contextHint}` : '',
        [
          'Output ONLY clean Markdown for the primary article:',
          '- Remove all site navbars, accessibility skip links, lightbox/carousel controls, donation/subscription/fundraiser/cookie banners, advertisements, social share bars, related stories, and footers.',
          '- Convert inline links to plain readable anchor text (never output raw URLs or `[text](url)` tracking syntax).',
          '- ALWAYS start with `# <exact article headline>`, optional `*<author · date>*`, and `## <section headings>` / `### <subsections>` as printed, keeping every word of the main article VERBATIM (do NOT summarize or paraphrase).',
          '- Keep prose clean without automatic inline word highlights: NEVER add `@@...@@`, `==...==`, `++...++`, `!!...!!`, or `^^...^^` around words/sentences. Use only `**bold**` / `*italic*` where printed, clean lists/tables, and verbatim callout cards `> [!KEY]` / `> [!VOCAB]` / `> [!EXAMPLE]` / `> [!TRAP]` / `> [!PROCESS]` (with `>` on blank lines inside multi-paragraph callouts).',
          '- For genuine editorial photos/diagrams inside the main article body, insert a standalone line `[[IMAGE_BOX: <exact printed caption or concise photo description>]]` at that position.',
          '- If the page cannot be accessed or fetched (e.g. blocked or 403/404), reply ONLY with `[[UNAVAILABLE]]`.',
        ].join('\n'),
      ]
        .filter(Boolean)
        .join('\n\n'),
      config: {
        tools: [{ urlContext: {} }],
        ...(model === 'gemini-3.5-flash-lite'
          ? {}
          : { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }),
      },
    });

    const candidate = response.candidates?.[0] as
      | { urlContextMetadata?: { urlMetadata?: Array<Record<string, unknown>> } }
      | undefined;
    const metaList = candidate?.urlContextMetadata?.urlMetadata;
    if (Array.isArray(metaList) && metaList.length > 0) {
      const anySuccess = metaList.some((m) =>
        String(m?.urlRetrievalStatus || '').toUpperCase().includes('SUCCESS')
      );
      if (!anySuccess) {
        return null;
      }
    }

    const text = (response.text ?? '').trim();
    if (
      !text ||
      text.includes('[[UNAVAILABLE]]') ||
      text.length < 150 ||
      /cannot access|unable to (?:fetch|access|retrieve)|403|forbidden/i.test(text.slice(0, 300))
    ) {
      return null;
    }

    const title = inferTitleFromMarkdownOrUrl(text, params.url);
    return { title, markdown: text };
  });
}

export async function scrapeTextbookUrlsWithTavily(params: {
  urls: string[];
  documentContext?: string;
  model?: GeminiModel;
}): Promise<{
  pages: ScrapedTextbookWebpageResult[];
  failed: Array<{ url: string; error: string }>;
}> {
  const tavilyKey = (process.env.TAVILY_API_KEY || '').trim();
  if (!tavilyKey) {
    throw new Error(
      'TAVILY_API_KEY is not configured on the server. Add TAVILY_API_KEY in Secrets to scrape website URLs.'
    );
  }

  const rawUrls = params.urls.map((u) => u.trim()).filter(Boolean).slice(0, 5);
  if (rawUrls.length === 0) {
    throw new Error('At least one valid website URL is required.');
  }

  const urls: string[] = [];
  let firstValidationError = '';
  for (const rawUrl of rawUrls) {
    try {
      const checked = await assertPublicHttpUrl(rawUrl);
      urls.push(checked.href);
    } catch (err) {
      if (!firstValidationError) {
        firstValidationError = err instanceof Error ? err.message : 'Invalid website URL.';
      }
    }
  }
  if (urls.length === 0) {
    throw new Error(firstValidationError || 'At least one valid public website URL is required.');
  }

  let extracted = await callTavilyExtract(tavilyKey, urls, 'advanced');

  // Retry any URLs that failed advanced extraction using basic extraction once
  if (extracted.failedResults.length > 0) {
    const retryUrls = extracted.failedResults.map((f) => f.url).filter(Boolean);
    if (retryUrls.length > 0) {
      try {
        const fallback = await callTavilyExtract(tavilyKey, retryUrls, 'basic');
        const recoveredUrls = new Set(fallback.results.map((r) => r.url));
        extracted = {
          results: [...extracted.results, ...fallback.results],
          failedResults: [
            ...extracted.failedResults.filter((f) => !recoveredUrls.has(f.url) && !retryUrls.includes(f.url)),
            ...fallback.failedResults,
          ],
        };
      } catch {
        // Keep original advanced failedResults
      }
    }
  }

  const hasGemini = Boolean(getGeminiKey());
  const urlContextPages = new Map<string, { title: string; markdown: string }>();
  const discoveredTitles = new Map<string, string>();

  // Fallback for sites whose CDN blocks Tavily's crawler (e.g. The Guardian HTTP 403):
  // 1) Jina Reader markdown fetch, 2) direct browser-header HTML fetch, 3) Gemini urlContext tool.
  if (extracted.failedResults.length > 0) {
    const remainingFailed: TavilyExtractFailedItem[] = [];
    for (const failItem of extracted.failedResults) {
      let recovered = false;
      let fallbackReason = failItem.error || 'Failed to fetch url';

      try {
        const reader = await fetchWithJinaReader(failItem.url);
        if (precleanWebpageMarkdown(reader.raw_content).length < 200) {
          throw new Error('Reader returned mostly page chrome.');
        }
        if (reader.title) discoveredTitles.set(failItem.url, reader.title);
        extracted.results.push({
          url: failItem.url,
          raw_content: reader.raw_content,
          images: reader.images,
        });
        recovered = true;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        fallbackReason = `${fallbackReason} (reader: ${msg})`;
      }

      if (!recovered) {
        try {
          const direct = await fetchDirectHtmlAsMarkdown(failItem.url);
          if (direct.title) discoveredTitles.set(failItem.url, direct.title);
          extracted.results.push({
            url: failItem.url,
            raw_content: direct.raw_content,
            images: direct.images,
          });
          recovered = true;
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          fallbackReason = `${fallbackReason} (direct fetch: ${msg})`;
        }
      }

      if (!recovered && hasGemini) {
        try {
          const fromUrlCtx = await extractWebpageWithGeminiUrlContext({
            url: failItem.url,
            model: params.model,
            documentContext: params.documentContext,
          });
          if (fromUrlCtx) {
            urlContextPages.set(failItem.url, fromUrlCtx);
            extracted.results.push({
              url: failItem.url,
              raw_content: fromUrlCtx.markdown,
              images: [],
            });
            recovered = true;
          }
        } catch {
          // Keep combined fallbackReason
        }
      }

      if (!recovered) {
        const blockedHint = /403|blocked|forbidden/i.test(fallbackReason)
          ? 'This website blocks automated scrapers. Try pasting the article text or screenshots instead.'
          : fallbackReason;
        remainingFailed.push({ url: failItem.url, error: blockedHint });
      }
    }
    extracted.failedResults = remainingFailed;
  }

  if (extracted.results.length === 0) {
    const reason =
      extracted.failedResults[0]?.error ||
      'Could not extract readable content from the pasted URL.';
    throw new Error(reason);
  }

  // Preserve original pasted URL ordering
  const orderMap = new Map(urls.map((u, idx) => [u, idx]));
  extracted.results.sort(
    (a, b) => (orderMap.get(a.url) ?? 999) - (orderMap.get(b.url) ?? 999)
  );

  let runningContext = (params.documentContext || '').trim();
  const pages: ScrapedTextbookWebpageResult[] = [];

  for (const item of extracted.results) {
    let structuredMarkdown = '';
    let title = (item.title || discoveredTitles.get(item.url) || '').trim();
    const needsHtmlMeta =
      !title || !markdownStartsWithArticleTitle(precleanWebpageMarkdown(item.raw_content));
    const htmlMeta = needsHtmlMeta ? await fetchWebpageHtmlMetadata(item.url) : {};
    if (!title && htmlMeta.title) {
      title = htmlMeta.title;
    }

    const preExtracted = urlContextPages.get(item.url);
    if (preExtracted) {
      structuredMarkdown = ensureWebpageMarkdownHasTitle(
        preExtracted.markdown,
        title || preExtracted.title
      );
      title = title || preExtracted.title;
    } else if (hasGemini) {
      try {
        const cleaned = await structureScrapedWebpageWithGemini({
          model: params.model,
          url: item.url,
          rawContent: item.raw_content,
          suggestedTitle: title || undefined,
          authorHint: htmlMeta.author,
          publishedDateHint: htmlMeta.publishedDate,
          heroImageAlt: htmlMeta.heroImageAlt,
          heroImageUrl: htmlMeta.heroImageUrl || item.images?.[0],
          images: item.images,
          documentContext: runningContext || undefined,
        });
        structuredMarkdown = cleaned.markdown;
        title = title || cleaned.title;
      } catch {
        structuredMarkdown = '';
      }
    }

    if (!structuredMarkdown.trim()) {
      structuredMarkdown = cleanScrapedWebpageFallback(item.raw_content);
    }

    structuredMarkdown = ensureWebpageMarkdownHasTitle(structuredMarkdown, title);

    const blocks = parseAnalyzedMarkdownWithImageBoxes(structuredMarkdown);
    const hasText = blocks.some((b) => b.type === 'text' && Boolean(b.content?.trim()));
    const hasFigure = blocks.some((b) => b.type === 'figure');
    const pageKind: ScrapedTextbookWebpageResult['pageKind'] =
      hasText && hasFigure ? 'mixed' : hasFigure ? 'visual_only' : 'text_only';

    pages.push({
      url: item.url,
      title: title || inferTitleFromMarkdownOrUrl(structuredMarkdown, item.url),
      pageKind,
      sourceType: 'webpage',
      blocks,
    });

    const addedText = blocks
      .filter((b) => b.type === 'text' && b.content)
      .map((b) => b.content!.trim())
      .join('\n\n');
    if (addedText) {
      runningContext = `${runningContext}\n\n${addedText}`.trim().slice(-1200);
    }
  }

  return { pages, failed: extracted.failedResults };
}

/**
 * Final Holistic Package Pass ("fixing the format"):
 * Reprocesses the entire scanned package Markdown once so cross-page headings,
 * callout boxes, lists, and broken sentences across page boundaries are completely
 * consistent while keeping 100% of original wording and `[[TB_FIG_N]]` markers intact.
 */
export async function fixTextbookPackageFormatWithGemini(params: {
  model?: GeminiModel;
  markdown: string;
  precedingContext?: string;
}): Promise<{ markdown: string }> {
  const rawMarkdown = (params.markdown || '').replace(/\r\n/g, '\n').trim();
  if (!rawMarkdown) {
    return { markdown: '' };
  }

  const model = params.model || GEMINI_CHAT_MODEL;
  const contextHint = (params.precedingContext || '').trim().slice(0, 1200);

  const expectedFigures = new Set(
    Array.from(rawMarkdown.matchAll(/\[\[\s*(TB_FIG_\d+)\s*\]\]/g)).map((m) => m[1])
  );

  const promptText = [
    contextHint
      ? `PRECEDING DOCUMENT CONTEXT (maintain consistent heading depth & language with this):\n"""\n${contextHint}\n"""`
      : '',
    `ENTIRE SCANNED PACKAGE MARKDOWN TO FORMAT-FIX HOLISTICALLY (keep every word verbatim and every [[TB_FIG_N]] token unchanged):\n"""\n${rawMarkdown}\n"""`,
  ]
    .filter(Boolean)
    .join('\n\n');

  const parsedMarkdown = await geminiKeyPool.execute(
    async (apiKey) => {
      const ai = createGeminiClientForKey(apiKey);
      const response = await ai.models.generateContent({
        model,
        contents: promptText,
        config: {
          systemInstruction: `You are performing the final holistic formatting pass on a complete study package (uploaded Word .docx / text document, scanned textbook pages, PDF, or article batch).
Your ONLY job is to unify structure, hierarchy, diagrams, math, callout boxes, and textbook formatting across the entire package WITHOUT altering, paraphrasing, translating, summarizing, or dropping ANY printed/written word.

STRICT INVARIANTS:
1. 100% VERBATIM WORDINGS & PUNCTUATION (CRITICAL): Preserve EVERY word, sentence, term, number, equation, footnote, table cell, punctuation mark, and list item word-for-word in its original language (Persian/Farsi, English, Arabic, etc.). NEVER change, add, delete, paraphrase, or insert any word or punctuation mark (including colons \`:\`), and NEVER invent extra titles or labels.
2. PRESERVE EVERY [[TB_FIG_N]] MARKER 1:1 (NO DUPLICATE CAPTIONS):
   - Every [[TB_FIG_N]] token (e.g. [[TB_FIG_0]], [[TB_FIG_1]]) MUST remain verbatim on its own line (either standalone \`[[TB_FIG_N]]\` in prose, or \`> [[TB_FIG_N]]\` when embedded inside a \`>\` activity/experiment/callout box)—never rename, omit, duplicate, or wrap it inside headings/lists.
   - Keep/place each \`[[TB_FIG_N]]\` at the exact pedagogical spot where the text discusses it; if it belongs inside a \`فعالیت\`, \`آزمایش\`, \`بیشتر بدانید\`, or \`کار در کلاس\` box, place \`> [[TB_FIG_N]]\` **INSIDE** that single continuous \`>\` box without breaking the box into two separate cards!
   - If a plain text caption line right above or below \`[[TB_FIG_N]]\` duplicates the figure's own caption (e.g. standalone \`شکل ۴ـ دریچه‌های قلب\`), remove that redundant duplicate caption line outside the box.
3. UNIVERSAL HEADING & INDENTED HIERARCHY STRUCTURE (CRITICAL FOR HIERARCHY GUIDE RAILS):
   - Use strict logical heading depth so vertical hierarchy guide lines (rendered on the right for Persian/RTL and on the left for English/LTR) trace the exact outline:
     - \`#\`: Top division / Chapter / Unit / Part / Book Opener or Main Article Headline ONLY (e.g., \`فصل ۱\`, \`فصل ۴\`, \`بخش ۲\`, \`Chapter 4\`, \`Unit 1\`). Promote standalone chapter lines without \`#\` to \`#\`. Combine separated labels and titles into ONE line: \`# فصل ۴ — گردش مواد در بدن\`, \`# Chapter 4 — Circulation\`.
     - \`##\`: Subordinate Lesson / Lecture / Dotted Section directly under a Chapter (e.g., \`گفتار ۱\`, \`درس ۲\`, \`۱.۱. ...\`, \`3.3 ...\`, \`۳.۳ ...\`, \`4.1 ...\`, \`Lesson 1\`, \`Lecture 2\`, \`جمع‌بندی طلایی\`, \`ایستگاه گفتگو و خودآزمایی\`), ALWAYS promoting standalone section lines to \`##\` and combining label + title: \`## گفتار ۱ — قلب\`, \`## ۳.۳ — پروتکل عیب‌یابی\`. ALWAYS use dotted section numbers (\`3.3\`, \`۳.۳\`, \`۴.۱\`)—NEVER hyphenated forms like \`3-3\` or \`۳-۳\`. Never leave \`گفتار\` or \`Lesson\` at \`#\`!
     - \`###\`: Topic subheadings inside a section (\`### سرخرگ‌ها\`, \`### ۱. ولتاژ (Voltage - V)\`), ALL parallel recurring labels (\`### لایه ۱: ...\`, \`### لایه ۲: ...\`, \`### لایه ۳: ...\` — format ALL parallel layer/stage items uniformly at \`###\`, never only the first one!), and printed activity/box headers (\`### فعالیت ۵ — اندازه‌گیری فشار خون\`). NEVER promote parenthetical notes (\`(مفهوم جفت‌سازی قطعات)\`) or broken sentence fragments to headings! Do NOT collapse distinct sub-topics into flat paragraphs.
     - \`####\`: Minor subdivisions or fine sub-cases directly beneath a \`###\` topic.
   - NESTED LISTS, SUB-NUMBERING & CHILD SUB-TEXT: Whenever numbered items (\`1.\`, \`2.\`, ..., including the LAST numbered item) have sub-bullets (\`-\`), lettered sub-items (\`الف.\`, \`ب.\`), bridging colon lines, OR explanatory paragraphs beneath them before the next numbered item, indent ALL of those child lines with 4 leading spaces (\`    \`) beneath their parent item so the hierarchy guide rail connects parent -> child cleanly. NEVER split an inline comma-separated sentence (\`A، B، C\`) into fake separate bullet lines ending with commas! Keep list items only where the source is a genuine list. Use Persian letter numbering (\`الف.\`, \`ب.\`, \`ج.\`) ONLY inside a parent numbered item starting from \`الف.\` when sub-elements are counted inside that number; NEVER emit orphan \`ب.\`, \`ج.\`, etc. when there is no \`الف.\` starting that sub-list (if \`الف.\` was a heading or absent, format it as a matching heading or \`-\` bullet, never orphan \`ب.\`)!
4. CROSS-PAGE CONTINUITY, SENTENCE INTEGRITY, DIAGRAMS, MATH & CLEAN TABLES:
   - Carefully inspect transitions across sections/pages! Merge all steps, figures (\`> [[TB_FIG_N]]\`), questions, and paragraphs belonging to a continued \`هدف این فصل\` / \`آزمایش\` / \`فعالیت\` / callout box seamlessly into ONE single unified \`>\` card (prefixing every line inside the card, including empty divider lines, with \`>\`).
   - ALWAYS keep every sentence and every parenthetical \`(...)\` intact on one line—NEVER split a sentence mid-clause or mid-parenthesis across lines, while keeping distinct paragraphs separated by blank lines (\n\n).
   - TABLES / CHARTS (CRITICAL): Output every Markdown table cleanly as ONE contiguous GFM table (header row, concise \`| :--- | :--- |\` separator row, and ALL data rows on consecutive single newlines \`\n\`—NEVER put blank lines \`\n\n\` between table rows!). Keep every table cell 100% verbatim on its row.
   - DIAGRAMS & FLOWCHARTS: Never collapse or alter ASCII/Unicode box-drawing diagrams (\`┌─┐│└─┘\`, \`+---+\`, \`|...|\`), circuit sketches, or hierarchy trees (\`├──\`, \`└──\`). Wrap multi-line ASCII/Unicode diagrams cleanly inside fenced \`\`\`diagram ... \`\`\` blocks with exact alignment intact. Keep arrow flowchains (\`A -> B -> C\`) intact.
   - MATH & ESCAPES: Wrap unambiguous mathematical equations or formulas (like \`I = \\frac{V}{R}\` or \`P = V \\times I\`) cleanly in inline \`$...$\` or display \`$$...$$\`. Clean stray backslash-escaped punctuation like \`\\!\` to \`!\`.
   - Remove any stray lone page-number lines (e.g. standalone \`۴۸\` or \`Page 48\`).
5. VARIED SEMANTIC CALLOUT CARDS & CLEAN TYPOGRAPHY (CRITICAL — NEVER SPLIT HEADER FROM BODY OR PART OF A GOAL BOX):
   - Differentiate callout cards cleanly by purpose (never lump goals, tips, formulas, warnings, summaries, and terminology into identical generic blue cards!) and keep header + ALL explanatory paragraphs inside ONE continuous \`>\` box (prefixing every line, including blank divider lines, with \`>\`):
     - \`> [!GOAL]\`: Chapter goals / learning objectives (\`هدف این فصل\`, \`اهداف یادگیری\`, \`Chapter Goal\`). Keep ALL sentences and ALL paragraphs of \`هدف این فصل\` inside ONE \`> [!GOAL]\` card—never put paragraph 1 in a box and leave paragraph 2 outside!
     - \`> [!TIP]\`: Practical pro tips, repairman tricks, intuition (\`نکته طلایی تعمیرکار\`, \`یک نکته کاربردی\`, \`Pro Tip\`).
     - \`> [!KEY]\`: Key scientific rules, enrichments, definitions (\`بیشتر بدانید\`, \`نکته کلیدی\`, \`Key Point\`).
     - \`> [!FORMULA]\`: Core equations / laws (\`$$I = \\frac{V}{R}$$\`, \`قانون اہم\`, \`Key Formula\`).
     - \`> [!TRAP]\`: Warnings, cautions, common pitfalls (\`تذکر\`, \`هشدار\`, \`توجه\`, \`Warning\`).
     - \`> [!EXAMPLE]\`: Worked examples & analogies (\`مثال\`, \`Worked Example\`).
     - \`> [!VOCAB]\`: Word origins / terminology (\`واژه‌شناسی\`, \`Terminology\`).
     - \`> [!PROCESS]\` / \`> [!COMPARE]\`: Multi-step sequences & side-by-side comparisons.
     - \`> [!SUMMARY]\`: Key takeaways / summaries (\`جمع‌بندی\`, \`Summary\`).
     - \`> [!ACTIVITY]\` (or \`>\` with \`### فعالیت ...\`): Activities, experiments, discussions (\`فعالیت\`, \`آزمایش\`, \`فکر کنید\`, \`گفت‌وگو کنید\`, \`خود را بیازمایید\`, \`کار در کلاس\`).
   - NEVER emit a bare blank line without \`>\` between a tip/callout title and its explanation (that splits one box into two separate boxes!).
   - Example of REQUIRED unified format:
     > [!TIP] نکته طلایی تعمیرکار
     >
     > تمام تراشه‌ها، پردازنده‌ها و قطعات هوشمند موبایل از «نیمه‌رساناها» ساخته شده‌اند...
   - Use \`> ### <label> — <title>\` for labeled sections/activities — NEVER use \`##\` inside \`>\`, and NEVER split a label from its topic title.
   - TERMINOLOGY / WORD-ORIGIN BOXES: Detect terminology boxes even if no heading was printed (e.g., \`تاجی (Coronary / کرونر)\` word breakdowns). For Persian/RTL content, ALWAYS format its header as \`> ### واژه‌شناسی — <term>\` (or \`> ### واژه‌شناسی\`)—NEVER write \`ترمینولوژی\` or English \`Terminology\` on Persian boxes. For English/LTR content, use \`> ### Terminology — <term>\` (or \`> ### Terminology\`).
   - Always prefix blank lines inside multi-paragraph boxes with \`>\`.
   - ZERO AUTOMATIC WORD HIGHLIGHTS: Never emit \`==...==\`, \`@@...@@\`, \`++...++\`, \`!!...!!\`, \`^^...^^\`, or \`%%...%%\`; strip any leftover inline highlight delimiters while preserving real \`**bold**\`, \`*italic*\`, math \`$...$\`, and \`C++\`.`,
          ...(model === 'gemini-3.5-flash-lite'
            ? { maxOutputTokens: 65536 }
            : { maxOutputTokens: 65536, thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }),
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              markdown: {
                type: Type.STRING,
                description:
                  'The complete, cleanly formatted Markdown of the entire package with 100% verbatim wording and every [[TB_FIG_N]] marker preserved on its own line.',
              },
            },
            required: ['markdown'],
          },
        },
      });

      const rawText = (response.text ?? '{}').trim();
      const fenced = rawText.match(/```(?:json)?\s*([\s\S]*?)```/i);
      const jsonCandidate = fenced?.[1] ? fenced[1].trim() : rawText;
      const parsed = JSON.parse(jsonCandidate) as Record<string, unknown>;
      return typeof parsed.markdown === 'string' ? parsed.markdown.trim() : '';
    },
    {
      sweepRetryDelaysMs: [700, 1500],
      isSweepRetryableError: (err) => isTransientError(err) || err instanceof SyntaxError,
      waitFn: waitWithAbort,
    }
  );

  if (!parsedMarkdown) {
    return { markdown: normalizeMarkdownHeadingHierarchy(rawMarkdown) };
  }

  // Verify every figure token appears exactly once before returning formatted output
  const returnedMatches = Array.from(parsedMarkdown.matchAll(/\[\[\s*(TB_FIG_\d+)\s*\]\]/g)).map(
    (m) => m[1]
  );
  const returnedSet = new Set(returnedMatches);
  const figuresIntact =
    returnedMatches.length === expectedFigures.size &&
    returnedSet.size === expectedFigures.size &&
    Array.from(expectedFigures).every((k) => returnedSet.has(k));

  const stripForLen = (s: string) =>
    s
      .replace(/\[\[\s*TB_FIG_\d+\s*\]\]/g, '')
      .replace(/\[!(?:KEY|NOTE|TIP|TRAP|WARNING|CAUTION|IMPORTANT|EXAMPLE|PROCESS|STEPS|FLOW|VOCAB|TERM|ETYMOLOGY|WORDS|COMPARE|VS|CONTRAST|GOAL|OBJECTIVE|OBJECTIVES|FOCUS|FORMULA|LAW|EQUATION|SUMMARY|TAKEAWAY|ACTIVITY|EXERCISE|DISCUSSION|EXPERIMENT)\]/gi, '')
      .replace(/^\s*```(?:diagram|mermaid|ascii|flowchart)?\s*$/gm, '')
      .replace(/^\s*\|?(?:\s*:?-{3,}:?\s*\|)+\s*(?::?-{3,}:?\s*\|?)?\s*$/gm, '')
      .replace(/(?:==|@@|\+\+|!!|\^\^|%%|\*\*|__|~~|`|\$)/g, '')
      .replace(/^\s*(?:>+\s*|#{1,6}\s+|[-*•▪◦‣●]\s+|\d+[.)]\s+)/gm, '')
      .replace(/\s+/g, '');

  const origLen = stripForLen(rawMarkdown).length;
  const outLen = stripForLen(parsedMarkdown).length;
  const ratioOk = origLen <= 40 || (outLen / origLen >= 0.78 && outLen / origLen <= 1.35);

  if (!figuresIntact || !ratioOk) {
    return {
      markdown: normalizeMarkdownHeadingHierarchy(stripHighlightMarkup(rawMarkdown)),
    };
  }

  return {
    markdown: normalizeMarkdownHeadingHierarchy(stripHighlightMarkup(parsedMarkdown)),
  };
}


