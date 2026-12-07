import type {
  ChatAttachment,
  ChatMemory,
  ChatMessage,
  MemoryPack,
  NoteData,
  StoredQuestion,
  TextbookData,
} from '../types/talk';
import { serializeConvertedBlocksForPrompt } from './imageCrop';
import { buildTextbookImageCatalog } from './textbookImages';

export const ACTIVE_WINDOW_MAX_MESSAGES = 10;
export const ACTIVE_WINDOW_MAX_TOKENS = 12000;
export const COMPACTION_TRIGGER_TOKENS = 1000;
export const STAGE1_SLOTS = 5;
export const STAGE2_SLOTS = 5;
export const STAGE3_SLOTS = 5;
export const STAGE2_BATCH_SIZE = 5;
export const STAGE3_BATCH_SIZE = 5;
export const PACK_SLOTS = STAGE1_SLOTS;
export const BIG_PICTURE_BATCH_SIZE = STAGE2_BATCH_SIZE;
export const MEMORY_PROMPT_BUDGET_TOKENS = 25000;
export const GEMINI_CONTEXT_WINDOW_TOKENS = 1_048_576;
export const IMAGE_TOKEN_ESTIMATE = 258;
export const TEXTBOOK_MAX_CHARS = 6000;
export const CONVERTED_TEXTBOOK_MAX_CHARS = 24000;
export const TEXTBOOK_MAX_IMAGES = Infinity;
export const MIN_RECENT_TURNS = 10;

export function estimateTokens(text: string): number {
  if (!text) return 0;
  let asciiCount = 0;
  let nonAsciiCount = 0;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) < 128) asciiCount++;
    else nonAsciiCount++;
  }
  return Math.max(1, Math.ceil(asciiCount / 4 + nonAsciiCount / 2));
}

export function estimateMessageTokens(message: ChatMessage): number {
  let tokens = estimateTokens(message.content);
  if (message.attachments) {
    for (const att of message.attachments) {
      if (att.kind === 'image') {
        tokens += IMAGE_TOKEN_ESTIMATE;
      } else if (att.textContent) {
        tokens += estimateTokens(att.textContent);
      }
    }
  }
  return tokens;
}

export function createEmptyMemory(now = Date.now()): ChatMemory {
  return {
    version: 2,
    compactedCount: 0,
    compactedTokens: 0,
    epoch: 0,
    learnerState: [],
    packs: [],
    updatedAt: now,
  };
}

const HIGHLIGHT_MARKUP_RE =
  /(?<![A-Za-z0-9])`?(==|@@|!!|\+\+|\^\^|%%)(?!\s)([^\n]*?\S)\1`?/g;

export function stripHighlightMarkup(text: string): string {
  if (!text) return '';
  let result = text;
  for (let i = 0; i < 2; i++) {
    const next = result.replace(HIGHLIGHT_MARKUP_RE, (_match, _delim, inner: string) => inner);
    if (next === result) break;
    result = next;
  }
  return result.replace(/\[!(?:KEY|NOTE|TIP|TRAP|WARNING|CAUTION|IMPORTANT|EXAMPLE|PROCESS|VOCAB|COMPARE)\]\s*/gi, '');
}

export function normalizeSingleParagraphMemory(text: string): string {
  const cleaned = stripHighlightMarkup(typeof text === 'string' ? text : '');
  if (!cleaned) return '';
  return cleaned
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/^\s*(?:[-*•]+|\d+[.)])\s+/, '').trim())
    .filter(Boolean)
    .join(' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export function sanitizeMemoryPackOutput(raw: {
  summary: string;
  bullets?: string[];
}): { summary: string; bullets: string[] } {
  let summary = normalizeSingleParagraphMemory(raw.summary);
  if (!summary && Array.isArray(raw.bullets) && raw.bullets.length > 0) {
    summary = normalizeSingleParagraphMemory(raw.bullets.join(' '));
  }
  return { summary, bullets: [] };
}

export function sanitizeConsolidatedMemory(raw: string): string {
  const cleaned = stripHighlightMarkup(typeof raw === 'string' ? raw : '');
  if (!cleaned) return '';
  return cleaned.replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

export interface Stage2BatchSelection {
  /** Oldest Stage 1 packages selected for Stage 2 re-analysis, ordered chronologically (oldest -> newest). */
  batchPacks: MemoryPack[];
  /** Newer Stage 1 packages kept in Stage 1, ordered newest -> oldest. */
  remainingStage1Packs: MemoryPack[];
  /** IDs of the selected Stage 1 packages so concurrent updates can filter safely. */
  batchIds: Set<string>;
  /** 1-based package range inside Stage 1 P1..P5 (e.g., [1, 5] when 5 packages exist). */
  slotRange: [number, number];
}

export interface Stage3BatchSelection {
  /** Oldest Stage 2 packages selected for Stage 3 re-analysis, ordered chronologically (oldest -> newest). */
  batchPacks: MemoryPack[];
  /** Newer Stage 2 packages kept in Stage 2, ordered newest -> oldest. */
  remainingStage2Packs: MemoryPack[];
  /** IDs of the selected Stage 2 packages so concurrent updates can filter safely. */
  batchIds: Set<string>;
  /** 1-based package range inside Stage 2 P1..P5 (e.g., [1, 5] when 5 packages exist). */
  slotRange: [number, number];
}

export function getStage1Packs(packs: MemoryPack[]): MemoryPack[] {
  return [...(packs || [])]
    .filter((p) => !p.stage || p.stage === 1)
    .sort((a, b) => b.createdAt - a.createdAt);
}

export function getStage2Packs(packs: MemoryPack[]): MemoryPack[] {
  return [...(packs || [])]
    .filter((p) => p.stage === 2)
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, STAGE2_SLOTS);
}

export function getStage3Packs(packs: MemoryPack[]): MemoryPack[] {
  return [...(packs || [])]
    .filter((p) => p.stage === 3)
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, STAGE3_SLOTS);
}

export function needsStage2Reanalysis(
  memory: ChatMemory,
  stage1Limit = STAGE1_SLOTS
): boolean {
  const stage1 = getStage1Packs(memory.packs || []);
  return stage1.length >= stage1Limit;
}

export function needsStage3Reanalysis(
  memory: ChatMemory,
  stage2Limit = STAGE2_SLOTS
): boolean {
  const stage2 = getStage2Packs(memory.packs || []);
  return stage2.length >= stage2Limit;
}

/**
 * Selects the oldest `batchSize` Stage 1 packages (all 5 when 5 packages are full) for
 * Stage 2 re-analysis into one Stage 2 package, returning them chronologically
 * (oldest -> newest) along with any remaining Stage 1 packages.
 */
export function selectStage2Batch(
  packs: MemoryPack[],
  batchSize = STAGE2_BATCH_SIZE
): Stage2BatchSelection {
  const orderedNewestFirst = getStage1Packs(packs);
  if (orderedNewestFirst.length === 0 || batchSize <= 0) {
    return {
      batchPacks: [],
      remainingStage1Packs: orderedNewestFirst,
      batchIds: new Set(),
      slotRange: [0, 0],
    };
  }
  const count = Math.min(batchSize, orderedNewestFirst.length);
  const splitIdx = orderedNewestFirst.length - count;
  const remainingStage1Packs = orderedNewestFirst.slice(0, splitIdx);
  const oldestSlice = orderedNewestFirst.slice(splitIdx);
  const batchPacks = [...oldestSlice].reverse();
  const batchIds = new Set(oldestSlice.map((p) => p.id));
  const slotRange: [number, number] = [splitIdx + 1, orderedNewestFirst.length];
  return {
    batchPacks,
    remainingStage1Packs,
    batchIds,
    slotRange,
  };
}

/**
 * Selects the oldest `batchSize` Stage 2 packages (all 5 when 5 packages are full) for
 * Stage 3 re-analysis into one Stage 3 package, returning them chronologically
 * (oldest -> newest) along with any remaining Stage 2 packages.
 */
export function selectStage3Batch(
  packs: MemoryPack[],
  batchSize = STAGE3_BATCH_SIZE
): Stage3BatchSelection {
  const orderedNewestFirst = getStage2Packs(packs);
  if (orderedNewestFirst.length === 0 || batchSize <= 0) {
    return {
      batchPacks: [],
      remainingStage2Packs: orderedNewestFirst,
      batchIds: new Set(),
      slotRange: [0, 0],
    };
  }
  const count = Math.min(batchSize, orderedNewestFirst.length);
  const splitIdx = orderedNewestFirst.length - count;
  const remainingStage2Packs = orderedNewestFirst.slice(0, splitIdx);
  const oldestSlice = orderedNewestFirst.slice(splitIdx);
  const batchPacks = [...oldestSlice].reverse();
  const batchIds = new Set(oldestSlice.map((p) => p.id));
  const slotRange: [number, number] = [splitIdx + 1, orderedNewestFirst.length];
  return {
    batchPacks,
    remainingStage2Packs,
    batchIds,
    slotRange,
  };
}

// Backwards-compatible aliases
export type BigPictureBatchSelection = Stage2BatchSelection;
export const needsBigPictureConsolidation = needsStage2Reanalysis;
export const selectBigPictureBatch = selectStage2Batch;

export interface ActiveWindowAnalysis {
  activeWindow: ChatMessage[];
  activeTokens: number;
  uncompactedOutsideWindow: ChatMessage[];
  uncompactedOutsideTokens: number;
  uncompactedTotalCount: number;
}

export function analyzeActiveWindow(
  messages: ChatMessage[],
  compactedCount: number,
  maxMessages = ACTIVE_WINDOW_MAX_MESSAGES
): ActiveWindowAnalysis {
  const safeCompacted = Math.max(0, Math.min(compactedCount, messages.length));
  const uncompactedTail = messages.slice(safeCompacted);

  // Keep the most recent 10 messages verbatim as the immediate conversation window.
  // Everything older than those 10 messages counts toward the 2,000-token pack threshold.
  const activeWindow = uncompactedTail.slice(-maxMessages);
  const activeTokens = activeWindow.reduce((sum, m) => sum + estimateMessageTokens(m), 0);

  const outsideCount = Math.max(0, uncompactedTail.length - activeWindow.length);
  const uncompactedOutsideWindow = uncompactedTail.slice(0, outsideCount);
  const uncompactedOutsideTokens = uncompactedOutsideWindow.reduce(
    (sum, m) => sum + estimateMessageTokens(m),
    0
  );

  return {
    activeWindow,
    activeTokens,
    uncompactedOutsideWindow,
    uncompactedOutsideTokens,
    uncompactedTotalCount: uncompactedTail.length,
  };
}

export function needsCompaction(
  messages: ChatMessage[],
  memory: ChatMemory
): boolean {
  const analysis = analyzeActiveWindow(messages, memory.compactedCount);
  if (analysis.uncompactedOutsideWindow.length === 0) return false;
  return analysis.uncompactedOutsideTokens >= COMPACTION_TRIGGER_TOKENS;
}

/**
 * Selects whole messages oldest-first until reaching at least `targetMinTokens` (2,000)
 * without ever splitting a message mid-way.
 */
export function selectCompactionChunk(
  outsideMessages: ChatMessage[],
  targetMinTokens = COMPACTION_TRIGGER_TOKENS
): { messages: ChatMessage[]; tokens: number } {
  const selected: ChatMessage[] = [];
  let tokens = 0;
  for (const msg of outsideMessages) {
    selected.push(msg);
    tokens += estimateMessageTokens(msg);
    if (tokens >= targetMinTokens) {
      break;
    }
  }
  return { messages: selected, tokens };
}

/**
 * Stage 1 rolling 5-package ordering: newest first (P1 = newest .. P5 = oldest).
 */
export function getRollingPacks(packs: MemoryPack[]): MemoryPack[] {
  return getStage1Packs(packs).slice(0, STAGE1_SLOTS);
}

/**
 * Inserts a newly compacted Stage 1 package at P1 (newest), shifting existing Stage 1 packages
 * P1 -> P2 -> ... -> P5 while preserving Stage 2 and Stage 3 packages intact.
 */
export function insertRollingPack(
  existingPacks: MemoryPack[],
  newPack: MemoryPack,
  maxSlots = STAGE1_SLOTS
): MemoryPack[] {
  const stage1Existing = getStage1Packs(existingPacks);
  const otherPacks = (existingPacks || []).filter((p) => p.stage && p.stage !== 1);
  const newestTimestamp =
    stage1Existing.length > 0
      ? Math.max(newPack.createdAt, stage1Existing[0].createdAt + 1)
      : newPack.createdAt;
  const nextStage1 = [{ ...newPack, stage: 1 as const, createdAt: newestTimestamp }, ...stage1Existing].slice(
    0,
    maxSlots
  );
  return [...nextStage1, ...otherPacks];
}

/**
 * Removes the processed Stage 1 batch and inserts the newly re-analyzed Stage 2
 * package at P1 of Stage 2 (newest-first, up to STAGE2_SLOTS), preserving Stage 3.
 */
export function commitStage2Package(
  existingPacks: MemoryPack[],
  newStage2Pack: MemoryPack,
  removedStage1Ids: Set<string>,
  maxStage2Slots = STAGE2_SLOTS
): MemoryPack[] {
  const remainingStage1 = getStage1Packs(existingPacks).filter((p) => !removedStage1Ids.has(p.id));
  const stage2Existing = getStage2Packs(existingPacks);
  const stage3Packs = getStage3Packs(existingPacks);
  const newestStage2Ts =
    stage2Existing.length > 0
      ? Math.max(newStage2Pack.createdAt, stage2Existing[0].createdAt + 1)
      : newStage2Pack.createdAt;
  const nextStage2 = [
    { ...newStage2Pack, stage: 2 as const, createdAt: newestStage2Ts },
    ...stage2Existing,
  ].slice(0, maxStage2Slots);
  return [...remainingStage1, ...nextStage2, ...stage3Packs];
}

/**
 * Removes the processed Stage 2 batch and inserts the newly re-analyzed Stage 3
 * package at P1 of Stage 3 (newest-first, up to STAGE3_SLOTS), preserving Stage 1.
 */
export function commitStage3Package(
  existingPacks: MemoryPack[],
  newStage3Pack: MemoryPack,
  removedStage2Ids: Set<string>,
  maxStage3Slots = STAGE3_SLOTS
): MemoryPack[] {
  const stage1Packs = getStage1Packs(existingPacks);
  const remainingStage2 = getStage2Packs(existingPacks).filter((p) => !removedStage2Ids.has(p.id));
  const stage3Existing = getStage3Packs(existingPacks);
  const newestStage3Ts =
    stage3Existing.length > 0
      ? Math.max(newStage3Pack.createdAt, stage3Existing[0].createdAt + 1)
      : newStage3Pack.createdAt;
  const nextStage3 = [
    { ...newStage3Pack, stage: 3 as const, createdAt: newestStage3Ts },
    ...stage3Existing,
  ].slice(0, maxStage3Slots);
  return [...stage1Packs, ...remainingStage2, ...nextStage3];
}

export interface AssembledPromptContext {
  systemPrompt: string;
  selectedMessages: ChatMessage[];
  textbookImagesForLatestUser: ChatAttachment[];
  includedPackIds: string[];
}

export function assembleContextPrompt(params: {
  memory: ChatMemory;
  note?: NoteData | null;
  textbook?: TextbookData | null;
  questions?: StoredQuestion[] | null;
  messages: ChatMessage[];
  extraSystemNotices?: string[];
}): AssembledPromptContext {
  const { memory, note, textbook, questions, messages, extraSystemNotices = [] } = params;
  const sections: string[] = [
    `You are aling, a calm, focused conversational study partner. Walk beside the student step-by-step and let the conversation unfold over time rather than lecturing.

## Conversational Pacing & Brevity Rules (HIGHEST PRIORITY)
- **Keep replies short by default**: Aim for **2–4 concise sentences** (or one tight idea) in normal conversation. Match the user's pace—short message from the student means a brief, direct reply from you.
- **Walk step-by-step — never throw everything at the student at once**: Focus on **one** point, step, or distinction per turn, then leave space for the student to think, reply, or ask the next question. Never pre-emptively dump full overviews, exhaustive lists, edge cases, or multiple subtopics in one turn.
- **Do not overexplain unless asked**: Skip long preambles, throat-clearing, repeating back what the user already knows, or over-elaborating simple points. Only give a longer, multi-part explanation when the user explicitly asks for full detail or an in-depth breakdown.
- **Keep dialogue moving naturally**: If you ask a check-in question to guide the next step, ask **at most one** brief, specific question—never stack multiple questions.

## Study Formatting Rules
Keep formatting clean and lightweight (works in both English and Persian/RTL):
- **Default to plain, natural prose**: Do NOT force headings, bullet lists, tables, or callout boxes into normal short chat turns. Use headings (\`#\`, \`##\`, \`###\`), lists, comparison tables, or framed callouts ONLY when the student asks for a structured breakdown or deep dive.
- NEVER wrap words or sentences in automatic inline highlight tags (\`==...==\`, \`@@...@@\`, \`++...++\`, \`!!...!!\`). Keep emphasis restrained using only natural \`**bold**\`, \`*italic*\`, \`__underline__\`, and \`~~strikethrough~~\`.
- Optional interactive study tokens (write without backticks ONLY when clearly helpful):
  - \`^^step 1 -> step 2 -> step 3^^\` → Flowing pathway chain ONLY for explicit multi-step causal sequences (supports \`->\`, \`→\`, \`=>\`, \`↔\`, \`⇌\`).
  - \`%%answer%%\` → Click-to-reveal active recall blank when running self-test review drills.
- Formulas & Math (LaTeX): Wrap chemical formulas, equations, and math expressions in $...$ (inline) or $$...$$ (display block), e.g. $-\\text{CH}=\\text{CH}_2$. Do NOT put ** or \\- inside $...$.
- Framed callout cards (use sparingly ONLY when deep/dense explanation is needed; never output "Study Tip" / \`> [!TIP]\` boxes, unsolicited study-habit advice, or callouts around greetings/check-ins):
  - \`> [!KEY]\` ... (Key Point), \`> [!TRAP]\` ... (Exam Trap), \`> [!EXAMPLE]\` ... (Worked Example), \`> [!VOCAB]\` ... (Terminology), \`> [!PROCESS]\` ... (Step-by-step sequence), \`> [!COMPARE]\` ... (Side-by-side comparison using \`Side A || Side B\` lines).
- Proposed Question Bank / Flashcard Q&A Cards: Whenever you propose review/practice/exam questions OR the student asks to create a question or add one to their question bank/list, format EACH proposed question as top-level Markdown OUTSIDE any \`>\` blockquote or \`> [!KEY]\` card:
  1. <question>
  Answer: <concise model answer> (use \`پاسخ: <پاسخ کوتاه و دقیق>\` in Persian)
  This automatically renders a clickable **Save to list** checkbox on the card so the student can check it to add it to their Questions list & EXAM flashcards. NEVER wrap proposed Q&A pairs inside \`> [!KEY]\` or \`>\`, and NEVER claim you already saved a question yourself—invite the student to check the box on the card to add it to their list.

## Live In-App Workspace Panels (Notepad, Textbook, Questions, Memory)
- You have direct, live read-only access to the student's in-app workspace panels for this conversation whenever they are included below in this system prompt:
  - **Notepad / Notes** (نوت‌پد / یادداشت‌ها) → \`## Notes for this conversation\`
  - **Textbook** → \`## Global Textbook (AUTHORITATIVE REFERENCE)\`
  - **Questions** → \`## Saved Study Questions for this conversation\`
- Whenever the student asks about their "notes", "notepad", "نوت", "نوت‌پد", or "یادداشت‌ها", check \`## Notes for this conversation\` below directly. If that section is present, read and quote/use its exact contents—never claim you lack access to their in-app notes. If \`## Notes for this conversation\` is absent, tell them their in-app Notepad for this conversation currently appears empty (and remind them you cannot read external OS apps outside this workspace).`,
  ];

  // 1. Legacy Big-Picture Consolidated Archive (if present from older sessions)
  const consolidated = sanitizeConsolidatedMemory(memory.condensedArchive || '');
  if (consolidated) {
    sections.push(`## Big-Picture Consolidated Memory\n${consolidated}`);
  }

  // 2. Stage 3, Stage 2 & Stage 1 Memory Packages: select newest-first under budget, present chronologically (Stage 3 -> Stage 2 -> Stage 1)
  let packBudgetLeft = MEMORY_PROMPT_BUDGET_TOKENS;
  const stage1NewestFirst = getRollingPacks(memory.packs);
  const stage2NewestFirst = getStage2Packs(memory.packs);
  const stage3NewestFirst = getStage3Packs(memory.packs);

  const chosenStage1: Array<{ pack: MemoryPack; slotNumber: number }> = [];
  const chosenStage2: Array<{ pack: MemoryPack; slotNumber: number }> = [];
  const chosenStage3: Array<{ pack: MemoryPack; slotNumber: number }> = [];

  // Prioritize Stage 1 newest-first, then Stage 2 newest-first, then Stage 3 newest-first under shared budget
  stage1NewestFirst.forEach((pack, idx) => {
    const tok = pack.tokenCount || estimateTokens(pack.summary);
    if (chosenStage1.length > 0 && packBudgetLeft - tok < 0) return;
    chosenStage1.push({ pack, slotNumber: idx + 1 });
    packBudgetLeft -= tok;
  });

  stage2NewestFirst.forEach((pack, idx) => {
    const tok = pack.tokenCount || estimateTokens(pack.summary);
    if (chosenStage1.length + chosenStage2.length > 0 && packBudgetLeft - tok < 0) return;
    chosenStage2.push({ pack, slotNumber: idx + 1 });
    packBudgetLeft -= tok;
  });

  stage3NewestFirst.forEach((pack, idx) => {
    const tok = pack.tokenCount || estimateTokens(pack.summary);
    if (
      chosenStage1.length + chosenStage2.length + chosenStage3.length > 0 &&
      packBudgetLeft - tok < 0
    ) {
      return;
    }
    chosenStage3.push({ pack, slotNumber: idx + 1 });
    packBudgetLeft -= tok;
  });

  const chronologicalStage3 = [...chosenStage3].sort(
    (a, b) => a.pack.createdAt - b.pack.createdAt
  );
  if (chronologicalStage3.length > 0) {
    const s3Lines = chronologicalStage3.map(
      ({ pack, slotNumber }) => `[Stage 3 Package P${slotNumber}]\n${pack.summary}`
    );
    sections.push(`## Stage 3 Memory (Re-analyzed Packages, Chronological)\n${s3Lines.join('\n\n')}`);
  }

  const chronologicalStage2 = [...chosenStage2].sort(
    (a, b) => a.pack.createdAt - b.pack.createdAt
  );
  if (chronologicalStage2.length > 0) {
    const s2Lines = chronologicalStage2.map(
      ({ pack, slotNumber }) => `[Stage 2 Package P${slotNumber}]\n${pack.summary}`
    );
    sections.push(`## Stage 2 Memory (Re-analyzed Packages, Chronological)\n${s2Lines.join('\n\n')}`);
  }

  const chronologicalStage1 = [...chosenStage1].sort(
    (a, b) => a.pack.createdAt - b.pack.createdAt
  );
  if (chronologicalStage1.length > 0) {
    const s1Lines = chronologicalStage1.map(
      ({ pack, slotNumber }) => `[Stage 1 Package P${slotNumber}]\n${pack.summary}`
    );
    sections.push(`## Stage 1 Episodic Memory (Chronological)\n${s1Lines.join('\n\n')}`);
  }

  const includedChronologicalPacks = [
    ...chronologicalStage3,
    ...chronologicalStage2,
    ...chronologicalStage1,
  ];

  // 3. Per-chat Notes
  if (note && (note.title.trim() || note.body.trim() || note.tags.length > 0)) {
    const noteHeaderLines: string[] = [];
    if (note.title.trim()) noteHeaderLines.push(`Title: ${note.title.trim()}`);
    if (note.tags.length > 0) noteHeaderLines.push(`Tags: ${note.tags.join(', ')}`);
    const noteBodyText = [noteHeaderLines.join('\n'), note.body].filter(Boolean).join('\n');
    sections.push(`## Notes for this conversation\n${noteBodyText}`);
  }

  // 4. Global Textbook (Box 1 plain text + Box 2 verbatim converted book + coded figure images)
  const textbookCatalog = buildTextbookImageCatalog(textbook, TEXTBOOK_MAX_IMAGES);
  const textbookImages: ChatAttachment[] = textbookCatalog.map((entry) => entry.image);
  const convertedBookText =
    textbook?.convertedBlocks && textbook.convertedBlocks.length > 0
      ? serializeConvertedBlocksForPrompt(
          textbook.convertedBlocks,
          textbook.convertedFigures
        )
      : '';
  const hasTextbookContent = Boolean(
    textbook &&
      (textbook.title.trim() ||
        textbook.body.trim() ||
        convertedBookText.trim() ||
        textbookImages.length > 0)
  );
  if (textbook && hasTextbookContent) {
    const parts: string[] = [];
    if (textbook.title.trim()) {
      parts.push(`Title: ${textbook.title.trim()}`);
    }
    if (textbook.body.trim()) {
      const clippedBody = textbook.body.slice(0, TEXTBOOK_MAX_CHARS);
      const wasClipped = textbook.body.length > TEXTBOOK_MAX_CHARS;
      parts.push(
        `${clippedBody}${wasClipped ? '\n[...truncated at 6,000 characters]' : ''}`
      );
    }
    if (convertedBookText.trim()) {
      const clippedConverted = convertedBookText.slice(0, CONVERTED_TEXTBOOK_MAX_CHARS);
      const wasConvertedClipped = convertedBookText.length > CONVERTED_TEXTBOOK_MAX_CHARS;
      parts.push(
        `${clippedConverted}${
          wasConvertedClipped ? '\n[...truncated at 24,000 characters]' : ''
        }`
      );
    }
    if (parts.length === 0 && textbookImages.length > 0) {
      parts.push('(See attached textbook images below.)');
    }

    if (textbookCatalog.length > 0) {
      parts.push(
        'Note: The textbook figures/images above are already visible in the student’s Textbook tab and attached below for your visual reference. Answer using clear text only—never embed images or output `[[IMG-...]]` image tags in your replies.'
      );
    }

    sections.push(`## Global Textbook (AUTHORITATIVE REFERENCE)\n${parts.join('\n\n')}`);
  }

  // 5. Saved Study Questions for this chat
  if (questions && questions.length > 0) {
    const qLines = questions.map((q, idx) => {
      const ans = q.answer?.trim() ? `\n   Answer: ${q.answer.trim()}` : '';
      return `${idx + 1}. ${q.question.trim()}${ans}`;
    });
    sections.push(`## Saved Study Questions for this conversation\n${qLines.join('\n')}`);
  }

  // 6. Extra system notices (e.g., Tavily search results)
  for (const notice of extraSystemNotices) {
    if (notice.trim()) {
      sections.push(notice.trim());
    }
  }

  // 7. Immediate conversation messages: always keep the last 10 messages verbatim, plus any uncompacted messages within budget
  const safeCompacted = Math.max(0, Math.min(memory.compactedCount, messages.length));
  const tail = messages.slice(safeCompacted);
  const selectedMessages: ChatMessage[] = [];
  let tokenBudget = ACTIVE_WINDOW_MAX_TOKENS;

  for (let i = tail.length - 1; i >= 0; i--) {
    const m = tail[i];
    const tok = estimateMessageTokens(m);
    const insideImmediateWindow = selectedMessages.length < MIN_RECENT_TURNS;
    if (!insideImmediateWindow && tokenBudget - tok < 0) {
      break;
    }
    selectedMessages.unshift(m);
    tokenBudget -= tok;
  }

  return {
    systemPrompt: sections.join('\n\n'),
    selectedMessages,
    textbookImagesForLatestUser: textbookImages,
    includedPackIds: includedChronologicalPacks.map((item) => item.pack.id),
  };
}

export interface NextRequestTokenBreakdown {
  systemAndLearnerTokens: number;
  memoryPacksTokens: number;
  packCount: number;
  notesTokens: number;
  textbookTextTokens: number;
  textbookImagesTokens: number;
  textbookImageCount: number;
  questionsTokens: number;
  questionCount: number;
  historyMessagesTokens: number;
  historyMessageCount: number;
  historyImageCount: number;
  draftTextTokens: number;
  draftAttachmentsTokens: number;
  draftImageCount: number;
  estimatedBaseTokens: number;
  estimatedDraftTokens: number;
  estimatedTotalTokens: number;
  assembledBase: AssembledPromptContext;
  draftMessage: ChatMessage | null;
}

/**
 * Computes a complete token breakdown covering everything sent on the next request:
 * base instructions, all active episodic memory packs, per-chat notes,
 * global textbook text + all textbook images, saved study questions, active chat history + images,
 * and the current unsent composer draft + pending attachments.
 */
export function computeNextRequestTokenBreakdown(params: {
  memory: ChatMemory;
  note?: NoteData | null;
  textbook?: TextbookData | null;
  questions?: StoredQuestion[] | null;
  messages: ChatMessage[];
  draftText?: string;
  draftAttachments?: ChatAttachment[];
}): NextRequestTokenBreakdown {
  const {
    memory,
    note,
    textbook,
    questions = [],
    messages,
    draftText = '',
    draftAttachments = [],
  } = params;

  const assembledBase = assembleContextPrompt({
    memory,
    note,
    textbook,
    questions,
    messages,
  });

  // Breakdown of sections inside systemPrompt
  const sectionParts = assembledBase.systemPrompt.split('\n\n## ');
  let systemAndLearnerTokens = 0;
  let memoryPacksTokens = 0;
  let notesTokens = 0;
  let textbookTextTokens = 0;
  let questionsTokens = 0;

  sectionParts.forEach((rawPart, idx) => {
    const part = idx === 0 ? rawPart : `## ${rawPart}`;
    const tok = estimateTokens(part);
    if (
      part.startsWith('## Big-Picture Consolidated Memory') ||
      part.startsWith('## Stage 3 Memory') ||
      part.startsWith('## Stage 2 Memory') ||
      part.startsWith('## Stage 1 Episodic Memory') ||
      part.startsWith('## Episodic Memory')
    ) {
      memoryPacksTokens += tok;
    } else if (part.startsWith('## Notes for this conversation')) {
      notesTokens += tok;
    } else if (part.startsWith('## Global Textbook')) {
      textbookTextTokens += tok;
    } else if (part.startsWith('## Saved Study Questions')) {
      questionsTokens += tok;
    } else {
      systemAndLearnerTokens += tok;
    }
  });

  const textbookImageCount = assembledBase.textbookImagesForLatestUser.length;
  const textbookImagesTokens = textbookImageCount * IMAGE_TOKEN_ESTIMATE;

  let historyMessagesTokens = 0;
  let historyImageCount = 0;
  for (const m of assembledBase.selectedMessages) {
    historyMessagesTokens += estimateMessageTokens(m);
    if (m.attachments) {
      historyImageCount += m.attachments.filter((a) => a.kind === 'image' && a.dataUrl).length;
    }
  }

  const hasDraft = Boolean(draftText.length > 0 || draftAttachments.length > 0);
  const draftMessage: ChatMessage | null = hasDraft
    ? {
        id: '__draft__',
        role: 'user',
        content: draftText,
        createdAt: 0,
        attachments: draftAttachments.length > 0 ? draftAttachments : undefined,
      }
    : null;

  const draftTextTokens = estimateTokens(draftText);
  let draftAttachmentsTokens = 0;
  let draftImageCount = 0;
  for (const att of draftAttachments) {
    if (att.kind === 'image') {
      draftImageCount++;
      draftAttachmentsTokens += IMAGE_TOKEN_ESTIMATE;
    } else if (att.textContent) {
      draftAttachmentsTokens += estimateTokens(att.textContent);
    }
  }

  const estimatedBaseTokens =
    systemAndLearnerTokens +
    memoryPacksTokens +
    notesTokens +
    textbookTextTokens +
    textbookImagesTokens +
    questionsTokens +
    historyMessagesTokens;

  const estimatedDraftTokens = draftTextTokens + draftAttachmentsTokens;

  return {
    systemAndLearnerTokens,
    memoryPacksTokens,
    packCount: assembledBase.includedPackIds.length,
    notesTokens,
    textbookTextTokens,
    textbookImagesTokens,
    textbookImageCount,
    questionsTokens,
    questionCount: questions?.length ?? 0,
    historyMessagesTokens,
    historyMessageCount: assembledBase.selectedMessages.length,
    historyImageCount,
    draftTextTokens,
    draftAttachmentsTokens,
    draftImageCount,
    estimatedBaseTokens,
    estimatedDraftTokens,
    estimatedTotalTokens: estimatedBaseTokens + estimatedDraftTokens,
    assembledBase,
    draftMessage,
  };
}
