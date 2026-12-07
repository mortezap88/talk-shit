import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseQaSuggestions,
  parseChatIntent,
  parseMessageSegments,
  splitAssistantMessageByQa,
} from './qaParser';
import {
  buildTranscriptFromRecording,
  createTestPendingVoiceStore,
  formatVoiceDurationShort,
} from './pendingVoiceStore';
import { checkInternetForRecording } from './networkCheck';
import { transcribeWithRetry } from './voiceRetry';
import {
  clampContextMenuPosition,
  removeChatMessageAttachmentWithMemory,
  removeChatMessageWithMemory,
} from './chatDeletion';
import { ThinkingLevel } from '@google/genai';
import {
  buildSttGenerateContentRequest,
  GEMINI_STT_MODEL,
  GEMINI_STT_THINKING_LEVEL,
} from '../../server/gemini';
import {
  GeminiKeyPool,
  getGeminiKeysFromEnv,
  parseGeminiKeyList,
} from '../../server/geminiKeyPool';
import {
  assertPublicHttpUrl,
  isPrivateOrReservedIp,
} from '../../server/urlGuard';
import {
  computePathwayConnectors,
  detectDocumentDirection,
  detectDominantDirection,
  resolveContextualDirection,
} from './pathwayLayout';
import {
  isBoxDrawingLine,
  isDiagramCodeLanguage,
  matchUnfencedDiagramBlock,
  parseStandaloneFlowchainDiagram,
} from './diagramLayout';
import {
  analyzeActiveWindow,
  assembleContextPrompt,
  commitStage2Package,
  commitStage3Package,
  COMPACTION_TRIGGER_TOKENS,
  computeNextRequestTokenBreakdown,
  createEmptyMemory,
  GEMINI_CONTEXT_WINDOW_TOKENS,
  getStage1Packs,
  getStage2Packs,
  getStage3Packs,
  insertRollingPack,
  needsCompaction,
  needsStage2Reanalysis,
  needsStage3Reanalysis,
  sanitizeConsolidatedMemory,
  sanitizeMemoryPackOutput,
  selectCompactionChunk,
  selectStage2Batch,
  selectStage3Batch,
  STAGE1_SLOTS,
  STAGE2_BATCH_SIZE,
  STAGE2_SLOTS,
  STAGE3_BATCH_SIZE,
  STAGE3_SLOTS,
  stripHighlightMarkup,
  TEXTBOOK_MAX_CHARS,
  TEXTBOOK_MAX_IMAGES,
} from './memoryEngine';
import type { ChatMessage, MemoryPack } from '../types/talk';
import {
  computeComposerLayout,
  dedupeById,
  normalizeThinkingLevelForModel,
  supportsXhighThinking,
} from './formatters';
import {
  mergeContinuousTextbookBlocks,
  normalizeBoxToPixels,
  serializeConvertedBlocksForPrompt,
} from './imageCrop';
import {
  encodeCompressedAudio,
  encodeMonoWav,
  SilenceAudioChunker,
  TARGET_SAMPLE_RATE,
  upsampleMonoPcm,
} from './voiceChunker';
import { buildOpusHead, muxOpusPacketsToWebm } from './webmMuxer';
import {
  buildTextbookImageCatalog,
  collectShownTextbookImageCodes,
  extractTextbookImageCodes,
  getNextTextbookImageCode,
  normalizeTextbookFigureCodes,
} from './textbookImages';
import {
  appendDroppedTextToTextbook,
  applyDraggedFigurePlacement,
  applyHierarchyEnterKey,
  applyHierarchyTabKey,
  applyLineDraggedFigurePlacement,
  buildDragBaseFlow,
  buildHierarchyTree,
  classifyBoxGroupVariant,
  classifyCalloutVariantFromText,
  classifyHeadingVariant,
  classifyTextBlockHeadingMeta,
  cleanConsistentFigureCaption,
  cleanScrapedWebpageFallback,
  coalesceAdjacentTextBlocks,
  computeResizedFigureWidthPct,
  computeTextbookBlockHierarchy,
  convertMarkdownImagesToImageBoxes,
  dedupeAdjacentFigureCaptions,
  ensureWebpageMarkdownHasTitle,
  extractStandaloneUrlsFromPaste,
  extractUrlsFromDropData,
  extractWebpageMetadataFromHtml,
  precleanWebpageMarkdown,
  formatTextbookImageLabel,
  parseAnalyzedMarkdownWithImageBoxes,
  inferFigureBoxLayout,
  inferUniversalHeadingLevel,
  isGenericOrEmptyFigureCaption,
  isMarkdownTableSeparatorLine,
  mergeSplitTableBlocks,
  normalizeBlocksToParagraphs,
  normalizeMarkdownHeadingHierarchy,
  normalizeMarkdownTables,
  normalizeTextbookHeadingHierarchy,
  parseMarkdownTableAlignments,
  splitHeadingLabelAndTitle,
  splitMarkdownIntoParagraphs,
  splitMarkdownTableRow,
  insertTextBlockAdjacent,
  mapRenderedLineStartTokensToRawOffsets,
  mergeTextBlockWithNext,
  moveTextbookBlock,
  moveTextbookBlockToTail,
  reorderTextbookBlock,
  resolveCardHorizontalSnapAlign,
  resolveDraggedFigureInsertIndex,
  resolveHorizontalSnapAlign,
  resolveLineDragTarget,
  resolveSplitTextParts,
  restoreTextbookPackageFromFormatFix,
  serializeTextbookPackageForFormatFix,
  splitTextBlockAtOffset,
  unifySplitMarkdownCallouts,
  unwrapSoftWrappedMarkdownLines,
  updateFigureBlockLayout,
} from './textbookLayout';
import { toGeminiThinkingLevel } from '../../server/gemini';
import { ThinkingLevel as GenAiThinkingLevel } from '@google/genai';
import {
  createUndoHistory,
  isRedoShortcut,
  isUndoShortcut,
  pushUndoSnapshot,
  stepRedo,
  stepUndo,
} from './undoHistory';
import {
  applyDocBackspace,
  applyDocEnter,
  applyDocFormatCommand,
  applyDocTab,
  blocksToDocNodes,
  buildDocVisualTree,
  docNodesToBlocks,
  getCalloutTheme,
  getHierarchyTierTheme,
  insertPastedTextIntoDoc,
  serializeDocRangeToPlainText,
  type TextbookDocLineNode,
} from './textbookDoc';

test('parseQaSuggestions extracts English numbered Q&A pairs', () => {
  const reply = `Here are two practice questions:

1. Why does the Bohr curve shift right during exercise?
Answer: Increased CO2 and lower pH stabilize the T-state of hemoglobin, decreasing oxygen affinity so tissues receive more O2.

2. What is the Haldane effect?
Answer: Deoxygenated hemoglobin binds H+ and CO2 more readily in peripheral capillaries.`;

  const parsed = parseQaSuggestions(reply);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].question, 'Why does the Bohr curve shift right during exercise?');
  assert.match(parsed[0].answer, /T-state of hemoglobin/);
  assert.equal(parsed[1].question, 'What is the Haldane effect?');
});

test('parseQaSuggestions extracts Persian numbered Q&A pairs', () => {
  const reply = `چند سوال تمرینی:

۱. اثر بور چیست؟
پاسخ: کاهش pH و افزایش دی‌اکسید کربن تمایل هموگلوبین به اکسیژن را کاهش می‌دهد.

۲. چرا پیوند پپتیدی مسطح است؟
جواب: به دلیل رزونانس بین جفت الکترون نیتروژن و گروه کربونیل.`;

  const parsed = parseQaSuggestions(reply);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].question, 'اثر بور چیست؟');
  assert.match(parsed[0].answer, /هموگلوبین/);
  assert.equal(parsed[1].question, 'چرا پیوند پپتیدی مسطح است؟');
});

test('splitAssistantMessageByQa isolates Q&A in-place without swallowing trailing prose or breaking normal lists', () => {
  const reply = [
    'حالا برای اینکه مطمئن بشم کاملاً متوجه شدی، به این سؤال جواب بده:',
    '1. خون موجود در سرخرگ ششی تیره است یا روشن؟ و به کدوم سمت می‌ره؟',
    'پاسخ: %%تیره (کم‌اکسیژن/دی‌اکسید کربن بالا) و از بطن راست به سمت شش‌ها می‌رود تا اکسیژن بگیرد.%%',
    'دوست داری مسیر گردش خون عمومی و ششی (شکل ۲) رو هم با همین روش دونه‌دونه جلو بریم؟',
  ].join('\n');

  const segments = splitAssistantMessageByQa(reply);
  assert.equal(segments.length, 3);
  assert.equal(segments[0].type, 'markdown');
  assert.equal(
    segments[0].content,
    'حالا برای اینکه مطمئن بشم کاملاً متوجه شدی، به این سؤال جواب بده:'
  );
  assert.equal(segments[1].type, 'qa');
  assert.equal(segments[1].suggestion.marker, '1');
  assert.equal(
    segments[1].suggestion.answer,
    '%%تیره (کم‌اکسیژن/دی‌اکسید کربن بالا) و از بطن راست به سمت شش‌ها می‌رود تا اکسیژن بگیرد.%%'
  );
  assert.equal(segments[2].type, 'markdown');
  assert.equal(
    segments[2].content,
    'دوست داری مسیر گردش خون عمومی و ششی (شکل ۲) رو هم با همین روش دونه‌دونه جلو بریم؟'
  );

  // Normal numbered list without Answer: stays intact as markdown
  const normalList = splitAssistantMessageByQa('1. First step\n2. Second step');
  assert.deepEqual(normalList, [
    { type: 'markdown', content: '1. First step\n2. Second step' },
  ]);
});

test('parseChatIntent recognizes add, delete, and change intents', () => {
  assert.deepEqual(parseChatIntent('add this question'), { type: 'add_last_question' });
  assert.deepEqual(parseChatIntent('Save this question!'), { type: 'add_last_question' });
  assert.deepEqual(parseChatIntent('delete question 2'), { type: 'delete_question', index: 2 });
  assert.deepEqual(parseChatIntent('delete question ۳'), { type: 'delete_question', index: 3 });
  assert.deepEqual(
    parseChatIntent('change question 1 to Explain Gibbs free energy'),
    { type: 'change_question', index: 1, newQuestion: 'Explain Gibbs free energy' }
  );
  assert.equal(parseChatIntent('Tell me more about thermodynamics'), null);
});

test('parseMessageSegments splits fenced code blocks safely', () => {
  const segments = parseMessageSegments('Intro\n```ts\nconst x = 1;\n```\nOutro');
  assert.equal(segments.length, 3);
  assert.equal(segments[0].type, 'text');
  assert.equal(segments[1].type, 'code');
  assert.equal(segments[1].language, 'ts');
  assert.equal(segments[1].content, 'const x = 1;');
  assert.equal(segments[2].type, 'text');
});

test('active window keeps last 10 messages verbatim and triggers pack at 1000 outside tokens', () => {
  assert.equal(COMPACTION_TRIGGER_TOKENS, 1000);
  const msgsUnder: ChatMessage[] = Array.from({ length: 22 }, (_, idx) => ({
    id: `m_${idx}`,
    role: idx % 2 === 0 ? 'user' : 'assistant',
    content: 'a'.repeat(200), // 50 tokens each -> 12 outside = 600 tokens
    createdAt: idx * 1000,
  }));
  const mem = createEmptyMemory(0);
  const analysisUnder = analyzeActiveWindow(msgsUnder, mem.compactedCount);
  assert.equal(analysisUnder.activeWindow.length, 10);
  assert.equal(analysisUnder.activeWindow[0].id, 'm_12');
  assert.equal(analysisUnder.uncompactedOutsideWindow.length, 12);
  assert.equal(analysisUnder.uncompactedOutsideTokens, 600);
  assert.equal(needsCompaction(msgsUnder, mem), false);

  const msgsOver: ChatMessage[] = Array.from({ length: 22 }, (_, idx) => ({
    id: `mo_${idx}`,
    role: idx % 2 === 0 ? 'user' : 'assistant',
    content: 'a'.repeat(400), // 100 tokens each -> 12 outside = 1200 tokens
    createdAt: idx * 1000,
  }));
  const analysisOver = analyzeActiveWindow(msgsOver, mem.compactedCount);
  assert.equal(analysisOver.activeWindow.length, 10);
  assert.equal(analysisOver.uncompactedOutsideTokens, 1200);
  assert.equal(needsCompaction(msgsOver, mem), true);

  // Chunk selection takes whole messages oldest-first until >= 1,000 tokens without splitting
  const bigMsgs: ChatMessage[] = [
    { id: 'b1', role: 'user', content: 'x'.repeat(1600), createdAt: 1000 }, // 400 tok
    { id: 'b2', role: 'assistant', content: 'x'.repeat(1600), createdAt: 2000 }, // 400 tok (800 total)
    { id: 'b3', role: 'user', content: 'x'.repeat(1200), createdAt: 3000 }, // 300 tok (1100 total -> stops here)
    { id: 'b4', role: 'assistant', content: 'x'.repeat(400), createdAt: 4000 }, // 100 tok (remains for next chunk)
  ];
  const chunk = selectCompactionChunk(bigMsgs, COMPACTION_TRIGGER_TOKENS);
  assert.deepEqual(chunk.messages.map((m) => m.id), ['b1', 'b2', 'b3']);
  assert.equal(chunk.tokens, 1100);
});

test('Stage 1 rolling packages shift P1 -> P5 across 5 packages while preserving Stage 2 and Stage 3', () => {
  assert.equal(STAGE1_SLOTS, 5);
  assert.equal(STAGE2_SLOTS, 5);
  assert.equal(STAGE3_SLOTS, 5);

  let packs: MemoryPack[] = [
    {
      id: 's3_existing',
      stage: 3,
      summary: 'Existing Stage 3 package',
      bullets: [],
      tokenCount: 420,
      createdAt: 300,
    },
    {
      id: 's2_existing',
      stage: 2,
      summary: 'Existing Stage 2 package',
      bullets: [],
      tokenCount: 400,
      createdAt: 500,
    },
  ];
  for (let i = 1; i <= 6; i++) {
    packs = insertRollingPack(packs, {
      id: `p_${i}`,
      stage: 1,
      summary: `Pack ${i}`,
      bullets: [],
      tokenCount: 500,
      createdAt: i * 1000,
    });
  }
  const s1 = getStage1Packs(packs);
  const s2 = getStage2Packs(packs);
  const s3 = getStage3Packs(packs);
  assert.equal(s1.length, 5);
  assert.equal(s2.length, 1);
  assert.equal(s3.length, 1);
  assert.equal(s2[0].id, 's2_existing');
  assert.equal(s3[0].id, 's3_existing');
  // Newest Stage 1 package (#6) sits in P1 (index 0), shifting older packs down and capping at 5
  assert.equal(s1[0].id, 'p_6');
  assert.equal(s1[1].id, 'p_5');
  assert.equal(s1[4].id, 'p_2');
});

test('Stage 1 (5 packages) promotes all 5 into Stage 2, and Stage 2 (5 packages) promotes all 5 into Stage 3 while removing old packages from context', () => {
  assert.equal(STAGE2_BATCH_SIZE, 5);
  assert.equal(STAGE3_BATCH_SIZE, 5);
  assert.equal(STAGE1_SLOTS, 5);
  assert.equal(STAGE2_SLOTS, 5);
  assert.equal(STAGE3_SLOTS, 5);

  const baseNow = 1_700_000_000_000;
  const makePack = (num: number, stage: 1 | 2 | 3 = 1): MemoryPack => ({
    id: `s${stage}_p_${num}`,
    stage,
    summary: `UNIQUE_S${stage}_BODY_${num}`,
    bullets: [],
    tokenCount: 120,
    createdAt: baseNow + num * 1000,
  });

  // 4 Stage 1 packages -> not full yet
  const mem4 = createEmptyMemory(baseNow);
  mem4.packs = Array.from({ length: 4 }, (_, idx) => makePack(idx + 1, 1));
  assert.equal(needsStage2Reanalysis(mem4), false);

  // 5 Stage 1 packages -> full! selects all 5 chronologically
  const mem5 = createEmptyMemory(baseNow);
  mem5.packs = Array.from({ length: 5 }, (_, idx) => makePack(idx + 1, 1));
  assert.equal(needsStage2Reanalysis(mem5), true);
  assert.equal(needsStage2Reanalysis({ ...mem5, packs: [] }), false);

  const s2Batch = selectStage2Batch(mem5.packs, STAGE2_BATCH_SIZE);
  assert.deepEqual(s2Batch.slotRange, [1, 5]);
  assert.deepEqual(
    s2Batch.batchPacks.map((p) => p.id),
    ['s1_p_1', 's1_p_2', 's1_p_3', 's1_p_4', 's1_p_5']
  );
  assert.equal(s2Batch.remainingStage1Packs.length, 0);

  const cleanedS2 = sanitizeConsolidatedMemory(
    '### Organic Foundations\n\nRe-analyzed ==nucleophilic substitution== ($S_N2$) and %%stereoinversion%%, surfacing earlier leaving-group confusion.'
  );
  assert.equal(
    cleanedS2,
    '### Organic Foundations\n\nRe-analyzed nucleophilic substitution ($S_N2$) and stereoinversion, surfacing earlier leaving-group confusion.'
  );

  const afterS2Packs = commitStage2Package(
    mem5.packs,
    {
      id: 's2_1',
      stage: 2,
      summary: cleanedS2,
      bullets: [],
      tokenCount: 580,
      createdAt: baseNow + 20_000,
    },
    s2Batch.batchIds
  );
  // All 5 Stage 1 packages are removed and replaced by 1 Stage 2 package
  assert.equal(getStage1Packs(afterS2Packs).length, 0);
  assert.equal(getStage2Packs(afterS2Packs).length, 1);

  const afterS2Breakdown = computeNextRequestTokenBreakdown({
    memory: { ...mem5, packs: afterS2Packs },
    messages: [{ id: 'm1', role: 'user', content: 'Review next concept', createdAt: baseNow }],
  });
  assert.equal(afterS2Breakdown.packCount, 1);
  assert.equal(afterS2Breakdown.assembledBase.systemPrompt.includes('UNIQUE_S1_BODY_1'), false);
  assert.equal(afterS2Breakdown.assembledBase.systemPrompt.includes('## Stage 2 Memory'), true);

  // Now test 5 Stage 2 packages promoting into 1 Stage 3 package and removing Stage 2 from context
  const memStage2Full = createEmptyMemory(baseNow);
  memStage2Full.packs = [
    ...Array.from({ length: 5 }, (_, idx) => makePack(idx + 1, 2)),
    makePack(99, 1),
  ];
  assert.equal(needsStage3Reanalysis(memStage2Full), true);
  const s3Batch = selectStage3Batch(memStage2Full.packs, STAGE3_BATCH_SIZE);
  assert.deepEqual(s3Batch.slotRange, [1, 5]);
  assert.deepEqual(
    s3Batch.batchPacks.map((p) => p.id),
    ['s2_p_1', 's2_p_2', 's2_p_3', 's2_p_4', 's2_p_5']
  );

  const afterS3Packs = commitStage3Package(
    memStage2Full.packs,
    {
      id: 's3_1',
      stage: 3,
      summary: 'STAGE_3_CONSOLIDATED_CORE',
      bullets: [],
      tokenCount: 640,
      createdAt: baseNow + 30_000,
    },
    s3Batch.batchIds
  );
  assert.equal(getStage2Packs(afterS3Packs).length, 0);
  assert.equal(getStage3Packs(afterS3Packs).length, 1);
  assert.equal(getStage1Packs(afterS3Packs).length, 1);

  const afterS3Breakdown = computeNextRequestTokenBreakdown({
    memory: { ...memStage2Full, packs: afterS3Packs },
    messages: [{ id: 'm1', role: 'user', content: 'Continue', createdAt: baseNow }],
  });
  assert.equal(afterS3Breakdown.packCount, 2);
  assert.equal(afterS3Breakdown.assembledBase.systemPrompt.includes('UNIQUE_S2_BODY_1'), false);
  const stage3Idx = afterS3Breakdown.assembledBase.systemPrompt.indexOf('## Stage 3 Memory');
  const stage1Idx = afterS3Breakdown.assembledBase.systemPrompt.indexOf('## Stage 1 Episodic Memory');
  assert.ok(stage3Idx !== -1 && stage1Idx > stage3Idx);
  assert.ok(afterS3Breakdown.memoryPacksTokens > 0);
});

test('assembleContextPrompt clips textbook at 6000 chars, omits learner state, and orders packs chronologically', () => {
  const mem = createEmptyMemory(100);
  mem.learnerState = [
    { id: 'c1', concept: 'Keq', status: 'misunderstood', note: 'confused with Q', updatedAt: 500 },
  ];
  mem.packs = [
    { id: 'p_new', stage: 1, summary: 'NEWER PACK', bullets: [], tokenCount: 120, createdAt: 2000 },
    { id: 'p_old', stage: 2, summary: 'OLDER PACK', bullets: [], tokenCount: 120, createdAt: 1000 },
  ];
  const longTextbook = 'X'.repeat(TEXTBOOK_MAX_CHARS + 500);
  const assembled = assembleContextPrompt({
    memory: mem,
    note: { title: 'Bio', body: 'Check chapter 4', tags: ['exam'], updatedAt: 100 },
    textbook: {
      title: 'Campbell',
      body: longTextbook,
      images: [{ id: 'img1', kind: 'image', name: 'fig1.png', mimeType: 'image/png', dataUrl: 'data:image/png;base64,AA==' }],
      updatedAt: 100,
    },
    messages: [{ id: 'm1', role: 'user', content: 'Hi', createdAt: 100 }],
  });

  assert.equal(assembled.systemPrompt.includes('Living Learner State'), false);
  assert.equal(assembled.systemPrompt.includes('Blindspots & Open Gaps'), false);
  const episodicIdx = assembled.systemPrompt.indexOf('Episodic Memory');
  const olderIdx = assembled.systemPrompt.indexOf('OLDER PACK');
  const newerIdx = assembled.systemPrompt.indexOf('NEWER PACK');
  assert.ok(episodicIdx !== -1);
  assert.ok(olderIdx !== -1 && newerIdx > olderIdx);
  assert.ok(assembled.systemPrompt.includes('[...truncated at 6,000 characters]'));
  assert.equal(assembled.textbookImagesForLatestUser.length, 1);
});

test('toGeminiThinkingLevel maps all 4 gemini-4-hydrogen options without MINIMAL', () => {
  assert.equal(toGeminiThinkingLevel('low'), GenAiThinkingLevel.LOW);
  assert.equal(toGeminiThinkingLevel('medium'), GenAiThinkingLevel.MEDIUM);
  assert.equal(toGeminiThinkingLevel('high'), GenAiThinkingLevel.HIGH);
  assert.equal(toGeminiThinkingLevel('xhigh'), GenAiThinkingLevel.XHIGH);
});

test('computeComposerLayout grows vertically without scrollbars until maxHeight', () => {
  assert.deepEqual(computeComposerLayout(34, 2, 36, 180), {
    heightPx: 36,
    overflowY: 'hidden',
  });
  assert.deepEqual(computeComposerLayout(78, 2, 36, 180), {
    heightPx: 80,
    overflowY: 'hidden',
  });
  assert.deepEqual(computeComposerLayout(220, 2, 36, 180), {
    heightPx: 180,
    overflowY: 'auto',
  });
});

test('supportsXhighThinking and normalizeThinkingLevelForModel restrict xhigh to gemini-4-hydrogen', () => {
  assert.equal(supportsXhighThinking('gemini-4-hydrogen'), true);
  assert.equal(supportsXhighThinking('gemini-3.8-flash'), false);
  assert.equal(supportsXhighThinking('gemini-3.5-flash-lite'), false);

  assert.equal(normalizeThinkingLevelForModel('xhigh', 'gemini-4-hydrogen'), 'xhigh');
  assert.equal(normalizeThinkingLevelForModel('xhigh', 'gemini-3.8-flash'), 'high');
  assert.equal(normalizeThinkingLevelForModel('xhigh', 'gemini-3.5-flash-lite'), 'high');
  assert.equal(normalizeThinkingLevelForModel('medium', 'gemini-3.8-flash'), 'medium');
});

test('assembleContextPrompt supports more than 20 textbook images without capping and omits empty titles', () => {
  assert.equal(TEXTBOOK_MAX_IMAGES, Infinity);
  const images = Array.from({ length: 24 }, (_, idx) => ({
    id: `img_${idx}`,
    kind: 'image' as const,
    name: `page-${idx + 1}.png`,
    mimeType: 'image/png',
    dataUrl: 'data:image/png;base64,AA==',
  }));
  const assembled = assembleContextPrompt({
    memory: createEmptyMemory(100),
    note: { title: '', body: 'Remember Km decreases with uncompetitive inhibitors.', tags: [], updatedAt: 100 },
    textbook: { title: '', body: 'Enzyme kinetics notes.', images, updatedAt: 100 },
    messages: [{ id: 'm1', role: 'user', content: 'Quiz me', createdAt: 100 }],
  });

  assert.equal(assembled.textbookImagesForLatestUser.length, 24);
  assert.equal(assembled.systemPrompt.includes('Title: Untitled'), false);
  assert.equal(assembled.systemPrompt.includes('Title: Reference Document'), false);
  assert.ok(assembled.systemPrompt.includes('Remember Km decreases'));
});

test('mergeContinuousTextbookBlocks joins broken cross-page sentences verbatim and preserves user sections & pictures', () => {
  const merged = mergeContinuousTextbookBlocks([
    { id: 'u0', type: 'text', pageNumber: 0, content: 'My notes before the chapter' },
    { id: 'pic0', type: 'figure', pageNumber: 0, figureId: 'pic_heart', caption: 'Heart anatomy' },
    { id: 'b1', type: 'text', pageNumber: 1, content: 'Hemoglobin binds oxygen in the' },
    { id: 'b2', type: 'text', pageNumber: 2, content: 'alveolar capillaries.' },
    { id: 'b3', type: 'figure', pageNumber: 2, figureId: 'fig1', caption: 'Figure 42.1' },
    { id: 'b4', type: 'text', pageNumber: 2, content: '## Bohr Shift\nLower pH releases more oxygen.' },
  ]);

  assert.equal(merged.length, 5);
  assert.equal(merged[0].content, 'My notes before the chapter');
  assert.equal(merged[1].type, 'figure');
  assert.equal(merged[2].content, 'Hemoglobin binds oxygen in the alveolar capillaries.');
  assert.equal(merged[3].type, 'figure');
  assert.equal(merged[4].type, 'text');

  const serialized = serializeConvertedBlocksForPrompt(merged);
  assert.ok(serialized.includes('[Picture: Heart anatomy]'));
  assert.ok(!serialized.includes('[Image Code:'));
  assert.ok(serialized.includes('Hemoglobin binds oxygen in the alveolar capillaries.'));
  assert.ok(serialized.includes('[Figure from Page 2: Figure 42.1]'));

  const crop = normalizeBoxToPixels([100, 200, 500, 800], 1000, 2000, 10);
  assert.deepEqual(crop, { sx: 190, sy: 180, sw: 620, sh: 840 });
  assert.equal(normalizeBoxToPixels([100, 100, 105, 105], 1000, 1000), null);
});

test('textbook image catalog assigns stable IMG-N codes and tracks already-shown images once per chat', () => {
  const existingFigs = [
    {
      id: 'f1',
      code: 'IMG-1',
      pageNumber: 2,
      caption: 'Bohr Shift Curve',
      image: { id: 'f1', kind: 'image' as const, name: 'fig1.jpg', mimeType: 'image/jpeg', dataUrl: 'data:image/jpeg;base64,AA==' },
    },
    {
      id: 'f3',
      code: 'IMG-3',
      pageNumber: 5,
      caption: 'Enzyme Kinetics',
      image: { id: 'f3', kind: 'image' as const, name: 'fig3.jpg', mimeType: 'image/jpeg', dataUrl: 'data:image/jpeg;base64,BB==' },
    },
  ];
  assert.equal(getNextTextbookImageCode(existingFigs), 'IMG-4');

  const normalized = normalizeTextbookFigureCodes([
    { ...existingFigs[0], code: undefined },
    existingFigs[1],
  ]);
  assert.equal(normalized[0].code, 'IMG-1');
  assert.equal(normalized[1].code, 'IMG-3');

  const textbook = {
    title: '',
    body: 'See the diagrams.',
    images: [],
    convertedBlocks: [
      { id: 'b1', type: 'figure' as const, pageNumber: 2, figureId: 'f1', caption: 'Bohr Shift Curve' },
      { id: 'b2', type: 'figure' as const, pageNumber: 5, figureId: 'f3', caption: 'Enzyme Kinetics' },
    ],
    convertedFigures: normalized,
    updatedAt: 100,
  };

  const catalog = buildTextbookImageCatalog(textbook);
  assert.deepEqual(catalog.map((c) => c.code), ['IMG-1', 'IMG-3']);

  assert.deepEqual(extractTextbookImageCodes('Check [[IMG-1]], [[img 3]], and [[IMG-1]]'), ['IMG-1', 'IMG-3']);

  const mem = createEmptyMemory(100);
  mem.packs = [
    { id: 'p1', stage: 1, summary: 'Earlier we covered [[IMG-1]] in detail.', bullets: [], tokenCount: 40, createdAt: 100 },
  ];
  const msgs: ChatMessage[] = [
    { id: 'u1', role: 'user', content: 'Show [[IMG-3]]?', createdAt: 200 },
    { id: 'a1', role: 'assistant', content: 'Here is the kinetics plot:\n[[IMG-3]]', createdAt: 300 },
  ];
  assert.deepEqual(collectShownTextbookImageCodes(msgs, mem), ['IMG-1', 'IMG-3']);

  const assembled = assembleContextPrompt({
    memory: mem,
    textbook,
    messages: [{ id: 'u2', role: 'user', content: 'Remind me about the Bohr shift', createdAt: 400 }],
  });

  assert.equal(assembled.textbookImagesForLatestUser[0].textbookCode, 'IMG-1');
  assert.equal(assembled.textbookImagesForLatestUser[1].textbookCode, 'IMG-3');
  assert.ok(!assembled.systemPrompt.includes('Textbook Image Codes & Inline Chat Display Rules'));
  assert.ok(!assembled.systemPrompt.includes('output its exact marker'));
  assert.ok(assembled.systemPrompt.includes('never embed images or output `[[IMG-...]]` image tags'));
});

test('computeNextRequestTokenBreakdown accounts for notes, textbook + images, questions, memory packs, chat, and draft', () => {
  assert.equal(GEMINI_CONTEXT_WINDOW_TOKENS, 1_048_576);

  const mem = createEmptyMemory(100);
  mem.learnerState = [
    { id: 'c_bohr', concept: 'Bohr Effect', status: 'shaky', note: 'Needs review', updatedAt: 100 },
  ];
  mem.packs = [
    { id: 'p1', stage: 1, summary: 'Covered hemoglobin cooperative binding.', bullets: [], tokenCount: 55, createdAt: 100 },
    { id: 'p2', stage: 1, summary: 'Practiced 2,3-BPG shift effects.', bullets: [], tokenCount: 60, createdAt: 200 },
  ];

  const note = {
    title: '',
    body: 'Remember: lower pH shifts curve right (Bohr effect).',
    tags: [],
    updatedAt: 200,
  };

  const textbook = {
    title: '',
    body: 'Hemoglobin binds four O2 molecules cooperatively.',
    images: [
      { id: 'tb_img1', kind: 'image' as const, name: 'curve.png', mimeType: 'image/png', dataUrl: 'data:image/png;base64,AA==' },
    ],
    convertedBlocks: [],
    convertedFigures: [],
    updatedAt: 300,
  };

  const questions = [
    {
      id: 'q1',
      question: 'Why does high CO2 promote O2 unloading?',
      answer: 'CO2 lowers pH and stabilizes the T-state.',
      createdAt: 350,
      updatedAt: 350,
    },
  ];

  const messages: ChatMessage[] = [
    {
      id: 'm1',
      role: 'user',
      content: 'Explain this diagram please.',
      createdAt: 400,
      attachments: [
        { id: 'msg_img1', kind: 'image', name: 'slide.png', mimeType: 'image/png', dataUrl: 'data:image/png;base64,BB==' },
      ],
    },
  ];

  const breakdown = computeNextRequestTokenBreakdown({
    memory: mem,
    note,
    textbook,
    questions,
    messages,
    draftText: 'سلام، آیا افزایش دما هم نمودار را جابجا می‌کند؟',
    draftAttachments: [
      { id: 'draft_img1', kind: 'image', name: 'note.jpg', mimeType: 'image/jpeg', dataUrl: 'data:image/jpeg;base64,CC==' },
    ],
  });

  assert.ok(breakdown.assembledBase.systemPrompt.includes('## Saved Study Questions for this conversation'));
  assert.ok(breakdown.assembledBase.systemPrompt.includes('Why does high CO2 promote O2 unloading?'));

  assert.ok(breakdown.systemAndLearnerTokens > 0);
  assert.equal(breakdown.packCount, 2);
  assert.ok(breakdown.memoryPacksTokens > 0);
  assert.ok(breakdown.notesTokens > 0);
  assert.ok(breakdown.textbookTextTokens > 0);
  assert.equal(breakdown.textbookImageCount, 1);
  assert.equal(breakdown.textbookImagesTokens, 258);
  assert.equal(breakdown.questionCount, 1);
  assert.ok(breakdown.questionsTokens > 0);
  assert.equal(breakdown.historyMessageCount, 1);
  assert.equal(breakdown.historyImageCount, 1);
  assert.ok(breakdown.historyMessagesTokens >= 258);
  assert.ok(breakdown.draftTextTokens > 10);
  assert.equal(breakdown.draftImageCount, 1);
  assert.equal(breakdown.draftAttachmentsTokens, 258);
  assert.equal(
    breakdown.estimatedTotalTokens,
    breakdown.estimatedBaseTokens + breakdown.estimatedDraftTokens
  );
  assert.ok(breakdown.draftMessage !== null);
});

test('SilenceAudioChunker waits at least 20s, refreshes silence timer while speaking, and cuts on 0.3s silence', async () => {
  const emitted: Array<{ blob: Blob; durationMs: number }> = [];
  const chunker = new SilenceAudioChunker({
    sampleRate: TARGET_SAMPLE_RATE,
    silenceCutMs: 300,
    minPatchMs: 20000,
    maxPatchMs: 45000,
    onChunk: (blob, durationMs) => {
      emitted.push({ blob, durationMs });
    },
  });

  const makeFrame = (durationMs: number, amplitude: number) => {
    const len = Math.round((durationMs / 1000) * TARGET_SAMPLE_RATE);
    const buf = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      buf[i] = amplitude * Math.sin((2 * Math.PI * 440 * i) / TARGET_SAMPLE_RATE);
    }
    return buf;
  };

  // Pure silence should not emit anything
  for (let i = 0; i < 6; i++) {
    chunker.push(makeFrame(100, 0.001));
  }
  assert.equal(emitted.length, 0);

  // Even a 0.6s pause at 5s must NOT cut before 20s minimum is reached
  for (let i = 0; i < 50; i++) {
    chunker.push(makeFrame(100, 0.12));
  }
  for (let i = 0; i < 6; i++) {
    chunker.push(makeFrame(100, 0.001));
  }
  assert.equal(emitted.length, 0);

  // Continue speaking up to ~20.2s -> still active, no silence cut yet
  for (let i = 0; i < 146; i++) {
    chunker.push(makeFrame(100, 0.12));
  }
  assert.equal(emitted.length, 0);

  // At ~20.2s, pause 0.2s (< 0.3s) then speak again for 1.5s -> refreshes silence timer!
  chunker.push(makeFrame(100, 0.001));
  chunker.push(makeFrame(100, 0.001));
  assert.equal(emitted.length, 0);
  for (let i = 0; i < 15; i++) {
    chunker.push(makeFrame(100, 0.12));
  }
  assert.equal(emitted.length, 0);

  // Now pause 0.3s (~22.2s total) -> cuts patch #1 cleanly!
  chunker.push(makeFrame(100, 0.001));
  chunker.push(makeFrame(100, 0.001));
  chunker.push(makeFrame(100, 0.001));
  assert.equal(emitted.length, 1);
  assert.ok(emitted[0].durationMs >= 22000);
  assert.equal(emitted[0].blob.type, 'audio/wav');
  const headerBytes = new Uint8Array(await emitted[0].blob.slice(0, 12).arrayBuffer());
  const riff = String.fromCharCode(...headerBytes.slice(0, 4));
  const wave = String.fromCharCode(...headerBytes.slice(8, 12));
  assert.equal(riff, 'RIFF');
  assert.equal(wave, 'WAVE');

  // Next shorter speech patch followed by manual flush() -> emits patch #2
  for (let i = 0; i < 6; i++) {
    chunker.push(makeFrame(100, 0.15));
  }
  chunker.flush();
  assert.equal(emitted.length, 2);

  // Flushing empty/silent tail emits nothing extra
  chunker.flush();
  assert.equal(emitted.length, 2);

  // Soft-spoken mic levels (e.g., amplitude 0.015 -> RMS ~0.01) still flush cleanly on stop
  for (let i = 0; i < 6; i++) {
    chunker.push(makeFrame(100, 0.015));
  }
  chunker.flush();
  assert.equal(emitted.length, 3);

  const wav = encodeMonoWav(makeFrame(50, 0.1), TARGET_SAMPLE_RATE);
  assert.equal(wav.size, 44 + 800 * 2);
});

test('SilenceAudioChunker defaults to 30s minPatchMs with 0.3s silence cut and 45s maxPatchMs micro-pause cut', () => {
  const emitted: Array<{ durationMs: number }> = [];
  const chunker = new SilenceAudioChunker({
    sampleRate: TARGET_SAMPLE_RATE,
    onChunk: (_blob, durationMs) => {
      emitted.push({ durationMs });
    },
  });

  const makeFrame = (durationMs: number, amplitude: number) => {
    const len = Math.round((durationMs / 1000) * TARGET_SAMPLE_RATE);
    const buf = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      buf[i] = amplitude * Math.sin((2 * Math.PI * 440 * i) / TARGET_SAMPLE_RATE);
    }
    return buf;
  };

  // A 0.5s pause at 10s must NOT cut before 30s minimum
  for (let i = 0; i < 100; i++) chunker.push(makeFrame(100, 0.12));
  for (let i = 0; i < 5; i++) chunker.push(makeFrame(100, 0.001));
  assert.equal(emitted.length, 0);

  // Reach >30s, then 0.3s silence -> cuts patch #1
  for (let i = 0; i < 200; i++) chunker.push(makeFrame(100, 0.12));
  for (let i = 0; i < 3; i++) chunker.push(makeFrame(100, 0.001));
  assert.equal(emitted.length, 1);
  assert.ok(emitted[0].durationMs >= 30000);

  // Continuous speech past 45s maxPatchMs cuts on a 100ms micro-pause
  for (let i = 0; i < 452; i++) chunker.push(makeFrame(100, 0.12));
  assert.equal(emitted.length, 1);
  chunker.push(makeFrame(100, 0.001));
  assert.equal(emitted.length, 2);
  assert.ok(emitted[1].durationMs >= 45000);
});

test('inferFigureBoxLayout resolves left/right/center/full defaults from AI metadata or crop coordinates', () => {
  assert.deepEqual(inferFigureBoxLayout([100, 50, 450, 450], 'left', 38), {
    align: 'left',
    widthPct: 38,
  });
  // Left-margin crop without explicit AI align -> auto left wrap
  assert.deepEqual(inferFigureBoxLayout([100, 40, 450, 460]), {
    align: 'left',
    widthPct: 42,
  });
  // Right-margin crop without explicit AI align -> auto right wrap
  assert.deepEqual(inferFigureBoxLayout([100, 550, 450, 960]), {
    align: 'right',
    widthPct: 41,
  });
  // Full-width banner crop
  assert.deepEqual(inferFigureBoxLayout([100, 20, 450, 980]), {
    align: 'full',
    widthPct: 100,
  });
});

test('paper restructuring helpers adjust alignment, width, order, split, merge, and insert cleanly', () => {
  const blocks = [
    { id: 't1', type: 'text' as const, pageNumber: 1, content: 'Paragraph one.\n\nParagraph two.' },
    {
      id: 'f1',
      type: 'figure' as const,
      pageNumber: 1,
      figureId: 'fig_1',
      figureCode: 'IMG-1',
      caption: 'Curve',
      align: 'center' as const,
      widthPct: 80,
    },
  ];

  // Switching centered 80% figure to left/right snaps to wrap-friendly 42% width
  const leftAligned = updateFigureBlockLayout(blocks, 'f1', { align: 'left' });
  assert.equal(leftAligned[1].align, 'left');
  assert.equal(leftAligned[1].widthPct, 42);

  // Move figure above paragraph so prose wraps beside it
  const movedUp = moveTextbookBlock(leftAligned, 'f1', 'up');
  assert.deepEqual(movedUp.map((b) => b.id), ['f1', 't1']);

  // Drag reorder swaps back
  const reordered = reorderTextbookBlock(movedUp, 'f1', 't1');
  assert.deepEqual(reordered.map((b) => b.id), ['t1', 'f1']);

  // Split multi-paragraph text block & merge back
  const split = splitTextBlockAtOffset(reordered, 't1', undefined, 't2');
  assert.equal(split.length, 3);
  assert.equal(split[0].content, 'Paragraph one.');
  assert.equal(split[1].content, 'Paragraph two.');

  const merged = mergeTextBlockWithNext(split, 't1');
  assert.equal(merged.length, 2);
  assert.equal(merged[0].content, 'Paragraph one.\n\nParagraph two.');

  // Insert empty text block immediately after a figure
  const withInserted = insertTextBlockAdjacent(merged, 'f1', 'after', 't3', 'Side note');
  assert.deepEqual(withInserted.map((b) => b.id), ['t1', 'f1', 't3']);
  assert.equal(withInserted[2].content, 'Side note');
});

test('dedupeById removes duplicate IDs from concurrent optimistic and snapshot updates', () => {
  const result = dedupeById([
    { id: 'chat_a4d9c3d2-9e4', title: 'New session' },
    { id: 'chat_bio_bohr', title: 'Biology' },
    { id: 'chat_a4d9c3d2-9e4', title: 'New session' },
  ]);
  assert.deepEqual(result.map((c) => c.id), ['chat_a4d9c3d2-9e4', 'chat_bio_bohr']);
});

test('stripHighlightMarkup and sanitizeMemoryPackOutput enforce one continuous single paragraph while preserving quotes and math', () => {
  const dirty =
    'Covered ==session memory==, @@CIP rule@@, ++right shift++, and `!!pitfall!!` plus C++ and g++ with $E = mc^2$.';
  assert.equal(
    stripHighlightMarkup(dirty),
    'Covered session memory, CIP rule, right shift, and pitfall plus C++ and g++ with $E = mc^2$.'
  );

  const sanitized = sanitizeMemoryPackOutput({
    summary:
      'Started with ==Bohr Effect==.\n\n- Transitioned to "right shift lowers $P_{50}$ affinity".\n- Concluded with !!C++ note!!.',
    bullets: ['- Ignored legacy bullet'],
  });
  assert.equal(
    sanitized.summary,
    'Started with Bohr Effect. Transitioned to "right shift lowers $P_{50}$ affinity". Concluded with C++ note.'
  );
  assert.equal(sanitized.summary.includes('\n'), false);
  assert.deepEqual(sanitized.bullets, []);
});

test('formatTextbookImageLabel, computeResizedFigureWidthPct, and appendDroppedTextToTextbook behave cleanly', () => {
  assert.equal(formatTextbookImageLabel('IMG-1', 1), 'Image 1');
  assert.equal(formatTextbookImageLabel('img_12', 1), 'Image 12');
  assert.equal(formatTextbookImageLabel(undefined, 3), 'Image 3');

  // Left-aligned figure dragged +80px in 800px container (+10%) -> 40% to 50%
  assert.equal(computeResizedFigureWidthPct('left', 40, 80, 800), 50);
  // Right-aligned figure dragged -80px leftward (+10%) -> 40% to 50%
  assert.equal(computeResizedFigureWidthPct('right', 40, -80, 800), 50);
  // Clamped at MAX_FLOAT_WIDTH_PCT (72%) for floated figures
  assert.equal(computeResizedFigureWidthPct('left', 68, 200, 800), 72);
  // Center-aligned figure scales symmetrically (deltaX * 2) up to 100%
  assert.equal(computeResizedFigureWidthPct('center', 50, 80, 800), 70);
  // Dragging left handle of a center-aligned figure leftward (-40px) increases width symmetrically (+10%)
  assert.equal(computeResizedFigureWidthPct('center', 50, -40, 800, 'left'), 60);

  // Dropping text when canvas has no committed blocks appends to tailText
  const onEmpty = appendDroppedTextToTextbook([], 'Intro', 'Cardiac cycle overview.', 'tail_1', 'blk_1');
  assert.equal(onEmpty.committedBlocks.length, 0);
  assert.equal(onEmpty.tailText, 'Intro\n\nCardiac cycle overview.');

  // Dropping text when committed blocks exist flushes tailText and appends a new text block
  const existing = [
    { id: 'f1', type: 'figure' as const, pageNumber: 0, figureId: 'fig1', figureCode: 'IMG-1', align: 'left' as const, widthPct: 42 },
  ];
  const onPopulated = appendDroppedTextToTextbook(existing, 'Side note', 'Ventricles contract during systole.', 'tail_2', 'blk_2');
  assert.equal(onPopulated.tailText, '');
  assert.equal(onPopulated.addedBlockId, 'blk_2');
  assert.deepEqual(onPopulated.committedBlocks.map((b) => b.content), [
    undefined,
    'Side note',
    'Ventricles contract during systole.',
  ]);

  // Moving a figure block to the tail area flushes any tailText above it and places the figure below
  const tailMove = moveTextbookBlockToTail(existing, 'Closing paragraph.', 'tail_3', 'f1');
  assert.equal(tailMove.committedTail, true);
  assert.equal(tailMove.tailText, '');
  assert.deepEqual(tailMove.committedBlocks.map((b) => b.id), ['tail_3', 'f1']);

  // 3-position horizontal snap zones ('left' | 'center' | 'right') with boundary hysteresis
  assert.equal(resolveHorizontalSnapAlign(0.15), 'left');
  assert.equal(resolveHorizontalSnapAlign(0.5), 'center');
  assert.equal(resolveHorizontalSnapAlign(0.85), 'right');
  assert.equal(resolveHorizontalSnapAlign(0.35, 'left'), 'left');
  assert.equal(resolveHorizontalSnapAlign(0.35, 'center'), 'center');
  assert.equal(resolveHorizontalSnapAlign(0.65, 'right'), 'right');
  assert.equal(resolveHorizontalSnapAlign(0.65, 'center'), 'center');

  // applyDraggedFigurePlacement moves figure cleanly before text for Left wrap and below tail text when requested
  const txtBlock = { id: 't1', type: 'text' as const, pageNumber: 0, content: 'Intro paragraph' };
  const figBlock = { id: 'f1', type: 'figure' as const, pageNumber: 0, figureId: 'fig1', figureCode: 'IMG-1', align: 'center' as const, widthPct: 85 };
  const placedBeforeLeft = applyDraggedFigurePlacement([txtBlock, figBlock], '', 'tail_4', 'f1', 0, 'left', false);
  assert.deepEqual(placedBeforeLeft.committedBlocks.map((b) => b.id), ['f1', 't1']);
  assert.equal(placedBeforeLeft.committedBlocks[0].align, 'left');
  assert.equal(placedBeforeLeft.committedBlocks[0].widthPct, 42);

  const moderateFig = { ...figBlock, widthPct: 50 };
  const placedRightPreservingWidth = applyDraggedFigurePlacement([txtBlock, moderateFig], '', 'tail_4b', 'f1', 0, 'right', false);
  assert.equal(placedRightPreservingWidth.committedBlocks[0].align, 'right');
  assert.equal(placedRightPreservingWidth.committedBlocks[0].widthPct, 50);

  const placedBelowTail = applyDraggedFigurePlacement([figBlock, txtBlock], 'Ending note', 'tail_5', 'f1', 1, 'right', true);
  assert.equal(placedBelowTail.committedTail, true);
  assert.equal(placedBelowTail.tailText, '');
  assert.deepEqual(placedBelowTail.committedBlocks.map((b) => b.id), ['t1', 'tail_5', 'f1']);
  assert.equal(placedBelowTail.committedBlocks[2].align, 'right');

  // Card visual center snapping works intuitively even for ~56%-wide cards
  // Flow 400px wide (left=100), Card 224px wide:
  // Center card (left=188, center=300 => 50%) -> 'center'
  assert.equal(resolveCardHorizontalSnapAlign(188, 224, 100, 400, 'center'), 'center');
  // Shifted left 55px (left=133, center=245 => 36.25%) -> snaps cleanly to 'left'
  assert.equal(resolveCardHorizontalSnapAlign(133, 224, 100, 400, 'center'), 'left');
  // Shifted right 55px (left=243, center=355 => 63.75%) -> snaps cleanly to 'right'
  assert.equal(resolveCardHorizontalSnapAlign(243, 224, 100, 400, 'center'), 'right');

  // Responsive vertical drag: dragging a tall figure (240px) up by just 40px past paragraph bottom (210)
  // immediately activates index 0 without requiring the user to drag to the top of the screen
  const paraRects = [{ id: 'p1', type: 'text' as const, top: 120, bottom: 210, height: 90 }];
  assert.equal(
    resolveDraggedFigureInsertIndex({
      remainingRects: paraRects,
      currentIndex: 1,
      targetAlign: 'center',
      cardTop: 186, // only 40px up from 226
      cardHeight: 240,
      movingUp: true,
      movingDown: false,
    }),
    0
  );
  // Dragging down while side-by-side with short paragraph activates index 1 as soon as cardTop clears paragraph bottom
  assert.equal(
    resolveDraggedFigureInsertIndex({
      remainingRects: paraRects,
      currentIndex: 0,
      targetAlign: 'left',
      cardTop: 222,
      cardHeight: 240,
      movingUp: false,
      movingDown: true,
      placeholderBottom: 360,
    }),
    1
  );
});

test('line-based vertical drag helpers coalesce text, map rendered lines safely around math, step line-by-line, and split paragraphs cleanly', () => {
  // coalesceAdjacentTextBlocks joins mid-sentence fragments with space and complete sentences with blank line
  const coalesced = coalesceAdjacentTextBlocks([
    { id: 't1', type: 'text', pageNumber: 0, content: 'Hemoglobin binds oxygen inside' },
    { id: 't2', type: 'text', pageNumber: 0, content: 'the alveolar capillaries efficiently.' },
    { id: 't3', type: 'text', pageNumber: 0, content: 'Lower pH causes a Bohr shift.' },
  ]);
  assert.equal(coalesced.length, 1);
  assert.equal(
    coalesced[0].content,
    'Hemoglobin binds oxygen inside the alveolar capillaries efficiently.\n\nLower pH causes a Bohr shift.'
  );

  // buildDragBaseFlow strips the dragged figure, pulls in tailText, and reunites surrounding text
  const built = buildDragBaseFlow(
    [
      { id: 'b1', type: 'text', pageNumber: 0, content: 'First half of sentence' },
      { id: 'fig1', type: 'figure', pageNumber: 0, figureId: 'f1', align: 'left', widthPct: 42 },
      { id: 'b2', type: 'text', pageNumber: 0, content: 'continues right here.' },
    ],
    'And a trailing paragraph.',
    'tail_x',
    'fig1'
  );
  assert.equal(built.hadTailText, true);
  assert.equal(built.baseBlocks.length, 1);
  assert.equal(
    built.baseBlocks[0].content,
    'First half of sentence continues right here.\n\nAnd a trailing paragraph.'
  );

  // mapRenderedLineStartTokensToRawOffsets avoids breaking inside inline KaTeX $...$ and disambiguates repeated phrases
  const mathAndRepeatRaw =
    'We track the heart before the heart pumps with $E = mc^2$ inside active muscle capillaries today.';
  const offsets = mapRenderedLineStartTokensToRawOffsets(mathAndRepeatRaw, [
    { firstWords: ['We', 'track', 'the'], approxCharLength: 26 },
    { firstWords: ['the', 'heart', 'pumps'], approxCharLength: 18 },
    { firstWords: ['inside', 'active', 'muscle'], approxCharLength: 30 },
  ]);
  assert.equal(offsets[0], 0);
  // Line 2 must match the SECOND "the heart pumps" (index 26), NOT the first "the heart" (index 9)!
  assert.equal(mathAndRepeatRaw.slice(offsets[1], offsets[1] + 15), 'the heart pumps');
  // Line 3 starts cleanly after the $E = mc^2$ span
  assert.equal(mathAndRepeatRaw.slice(offsets[2], offsets[2] + 13), 'inside active');
  assert.deepEqual(resolveSplitTextParts(mathAndRepeatRaw, offsets[1]), {
    before: 'We track the heart before',
    after: 'the heart pumps with $E = mc^2$ inside active muscle capillaries today.',
  });

  // resolveLineDragTarget steps 1 line at a time in Left/Right wrap mode and Center mode
  const lineTargets = [
    { blockIndex: 0, splitOffset: 0, lineTop: 100, lineBottom: 124 },
    { blockIndex: 0, splitOffset: 42, lineTop: 124, lineBottom: 148 },
    { blockIndex: 0, splitOffset: 84, lineTop: 148, lineBottom: 172 },
    { blockIndex: 0, splitOffset: 126, lineTop: 172, lineBottom: 196 },
    { blockIndex: 1, splitOffset: 0, lineTop: 196, lineBottom: 236 },
  ];
  // Moving UP from end-of-doc (idx 4) onto line 3 (lineBottom 196)
  assert.equal(
    resolveLineDragTarget({
      targets: lineTargets,
      currentTargetIdx: 4,
      targetAlign: 'left',
      cardTop: 185,
      cardHeight: 160,
      placeholderHeight: 160,
      movingUp: true,
      movingDown: false,
    }),
    3
  );
  // Moving DOWN 1 line in Left wrap mode from line 1 (124..148) -> line 2 when cardTop crosses 146
  assert.equal(
    resolveLineDragTarget({
      targets: lineTargets,
      currentTargetIdx: 1,
      targetAlign: 'left',
      cardTop: 147,
      cardHeight: 160,
      placeholderHeight: 160,
      movingUp: false,
      movingDown: true,
    }),
    2
  );
  // Moving DOWN 1 line in Center mode also activates immediately in ~23px without waiting to drag past full 160px card height
  assert.equal(
    resolveLineDragTarget({
      targets: lineTargets,
      currentTargetIdx: 1,
      targetAlign: 'center',
      cardTop: 147,
      cardHeight: 160,
      placeholderHeight: 160,
      movingUp: false,
      movingDown: true,
    }),
    2
  );

  // applyLineDraggedFigurePlacement splits target text cleanly mid-paragraph on drop
  let newIdCounter = 0;
  const committed = applyLineDraggedFigurePlacement({
    committedBlocks: [
      { id: 't_all', type: 'text', pageNumber: 0, content: 'Line one text.\n\nLine two wraps beside figure.' },
      { id: 'fig_1', type: 'figure', pageNumber: 0, figureId: 'f_1', align: 'center', widthPct: 56 },
    ],
    tailText: '',
    tailBlockId: 'tail_0',
    dragBlockId: 'fig_1',
    targetBlockIndex: 0,
    targetSplitOffset: 16,
    targetAlign: 'left',
    createNewBlockId: () => `new_${++newIdCounter}`,
  });
  assert.equal(committed.committedBlocks.length, 3);
  assert.equal(committed.committedBlocks[0].content, 'Line one text.');
  assert.equal(committed.committedBlocks[1].id, 'fig_1');
  assert.equal(committed.committedBlocks[1].align, 'left');
  assert.equal(committed.committedBlocks[1].widthPct, 56);
  assert.equal(committed.committedBlocks[2].id, 'new_1');
  assert.equal(committed.committedBlocks[2].content, 'Line two wraps beside figure.');
});

test('paragraph splitting, full-width figure normalization, and consistent figure caption cleanup work cleanly', () => {
  const md = [
    '# فصل ۴',
    '## گردش مواد در بدن',
    'در سال‌های گذشته آموختید که دستگاه گردش مواد شامل قلب، رگ‌ها و خون است.',
    '',
    '- مورد اول',
    '- مورد دوم',
    '',
    '$$',
    'CO = HR \\times SV',
    '$$',
    '',
    '```ts',
    'const x = 1;',
    '',
    'const y = 2;',
    '```',
  ].join('\n');

  const paragraphs = splitMarkdownIntoParagraphs(md);
  assert.deepEqual(paragraphs, [
    '# فصل ۴',
    '## گردش مواد در بدن',
    'در سال‌های گذشته آموختید که دستگاه گردش مواد شامل قلب، رگ‌ها و خون است.',
    '- مورد اول\n- مورد دوم',
    '$$\nCO = HR \\times SV\n$$',
    '```ts\nconst x = 1;\n\nconst y = 2;\n```',
  ]);

  let seq = 0;
  const normalized = normalizeBlocksToParagraphs(
    [
      { id: 't1', type: 'text', pageNumber: 1, content: 'Para 1.\n\nPara 2.' },
      { id: 'f1', type: 'figure', pageNumber: 1, figureId: 'fig1', align: 'left', widthPct: 45 },
    ],
    () => `gen_${++seq}`,
    true
  );
  assert.equal(normalized.length, 3);
  assert.equal(normalized[0].id, 't1');
  assert.equal(normalized[0].content, 'Para 1.');
  assert.equal(normalized[1].id, 'gen_1');
  assert.equal(normalized[1].content, 'Para 2.');
  assert.equal(normalized[2].align, 'full');
  assert.equal(normalized[2].widthPct, 100);

  // Caption cleanup & generic detection
  assert.equal(isGenericOrEmptyFigureCaption(''), true);
  assert.equal(isGenericOrEmptyFigureCaption('Figure 1 (Page 4)'), true);
  assert.equal(isGenericOrEmptyFigureCaption('شکل ۱'), true);
  assert.equal(isGenericOrEmptyFigureCaption('سطح شکمی قلب'), false);

  assert.equal(cleanConsistentFigureCaption('Figure 1 (Page 4)'), '');
  assert.equal(cleanConsistentFigureCaption('شکل ۱ـ قلب و رگ‌های متصل به آن'), 'قلب و رگ‌های متصل به آن');
  assert.equal(
    cleanConsistentFigureCaption('شکل ۶ ـ ساختار ماهیچه قلب و ارتباط‌های یاخته‌ای آن'),
    'ساختار ماهیچه قلب و ارتباط‌های یاخته‌ای آن'
  );
  assert.equal(cleanConsistentFigureCaption('Figure 4.2: Cardiac Cycle (Page 8)'), 'Cardiac Cycle');
  assert.equal(cleanConsistentFigureCaption('سطح شکمی قلب'), 'سطح شکمی قلب');

  // New synced formatting markers (pathway chains, interactive cloze, process/vocab/compare callouts)
  assert.equal(
    stripHighlightMarkup(
      '> [!PROCESS] ^^SA node -> AV node -> Bundle of His^^ delivers %%electrical impulse%% while ignoring C++ and $x^2$.'
    ),
    '> SA node -> AV node -> Bundle of His delivers electrical impulse while ignoring C++ and $x^2$.'
  );

  const calloutMd = [
    '## بافت گرهی قلب',
    '> [!VOCAB] **واژه‌شناسی**',
    '> **تاجی (Coronary) / کرونر**',
    '> کلمه کرونر به معنای تاجی است.',
    'پاراگراف بعدی بلافاصله بعد از کادر.',
  ].join('\n');
  assert.deepEqual(splitMarkdownIntoParagraphs(calloutMd), [
    '## بافت گرهی قلب',
    '> [!VOCAB] **واژه‌شناسی**\n> **تاجی (Coronary) / کرونر**\n> کلمه کرونر به معنای تاجی است.',
    'پاراگراف بعدی بلافاصله بعد از کادر.',
  ]);

  const activityBoxMd = [
    '> ### فعالیت ۱',
    '> ### تشریح قلب گوسفند',
    '> **وسایل و مواد لازم:** قلب سالم گوسفند، تشتک تشریح',
    '>',
    '> **الف) مشاهده شکل ظاهری:** سطح پشتی و شکمی را مشخص کنید.',
  ].join('\n');
  assert.deepEqual(splitMarkdownIntoParagraphs(activityBoxMd), [activityBoxMd]);
});

test('cross-page merging and coalescing never glue prose onto headings or Persian ordered lists', () => {
  const merged = mergeContinuousTextbookBlocks([
    { id: 'h1', type: 'text', pageNumber: 1, content: '## گردش مواد در بدن' },
    { id: 'p1', type: 'text', pageNumber: 2, content: 'دستگاه گردش مواد شامل قلب و رگ‌ها است.' },
    { id: 'l1', type: 'text', pageNumber: 2, content: '۱. دهلیز راست خون تیره را دریافت می‌کند' },
    { id: 'p2', type: 'text', pageNumber: 3, content: 'و به بطن راست می‌فرستد.' },
  ]);

  assert.equal(merged.length, 1);
  assert.equal(
    merged[0].content,
    '## گردش مواد در بدن\n\nدستگاه گردش مواد شامل قلب و رگ‌ها است.\n\n۱. دهلیز راست خون تیره را دریافت می‌کند\n\nو به بطن راست می‌فرستد.'
  );

  const coalesced = coalesceAdjacentTextBlocks([
    { id: 'h1', type: 'text', pageNumber: 1, content: '## ساختار قلب' },
    { id: 'p1', type: 'text', pageNumber: 1, content: 'قلب در قفسه سینه قرار دارد.' },
    { id: 'l1', type: 'text', pageNumber: 1, content: '۱. لایه درونی' },
    { id: 'p2', type: 'text', pageNumber: 1, content: 'پاراگراف بعدی پس از فهرست.' },
  ]);

  assert.deepEqual(coalesced.map((b) => b.content), [
    '## ساختار قلب\n\nقلب در قفسه سینه قرار دارد.\n\n۱. لایه درونی\n\nپاراگراف بعدی پس از فهرست.',
  ]);
});

test('parseAnalyzedMarkdownWithImageBoxes extracts ordered text, subtitled image placeholder boxes, and skips lone page numbers', () => {
  const raw = [
    'در سال‌های گذشته آموختید که دستگاه گردش مواد از قلب، رگ‌ها و خون تشکیل شده است.',
    '',
    '۴۸',
    '',
    '[[IMAGE_BOX: شکل ۱ـ قلب و رگ‌های متصل به آن]]',
    '',
    'صفحه 49',
    '',
    'با گردش خون عمومی و ششی آشنا هستید.',
    '',
    '```md',
    '[[IMAGE_BOX: literal example inside code block should stay text]]',
    '48',
    '```',
  ].join('\n');

  const blocks = parseAnalyzedMarkdownWithImageBoxes(raw);
  assert.deepEqual(blocks, [
    {
      type: 'text',
      content: 'در سال‌های گذشته آموختید که دستگاه گردش مواد از قلب، رگ‌ها و خون تشکیل شده است.',
    },
    {
      type: 'figure',
      caption: 'شکل ۱ـ قلب و رگ‌های متصل به آن',
    },
    {
      type: 'text',
      content:
        'با گردش خون عمومی و ششی آشنا هستید.\n\n```md\n[[IMAGE_BOX: literal example inside code block should stay text]]\n48\n```',
    },
  ]);

  // Unfilled placeholder boxes stay clearly labeled alongside filled textbook figures without emitting IMG-N codes
  const serialized = serializeConvertedBlocksForPrompt([
    { id: 't1', type: 'text', pageNumber: 1, content: 'Intro text.' },
    { id: 'ph1', type: 'figure', pageNumber: 1, caption: 'شکل ۱ـ قلب و رگ‌های متصل به آن' },
    { id: 'f1', type: 'figure', pageNumber: 1, figureId: 'fig_1', caption: 'Blood cells' },
  ]);
  assert.ok(serialized.includes('[Image Placeholder (awaiting user upload): شکل ۱ـ قلب و رگ‌های متصل به آن]'));
  assert.ok(serialized.includes('[Figure from Page 1: Blood cells]'));
  assert.ok(!serialized.includes('[Image Code:'));
});

test('undoHistory supports multi-step undo/redo, deduping, depth cap, and Persian/English Ctrl+Z shortcuts', () => {
  let hist = createUndoHistory<{ text: string }>(3);
  const eq = (a: { text: string }, b: { text: string }) => a.text === b.text;

  hist = pushUndoSnapshot(hist, { text: 'v1' }, eq);
  hist = pushUndoSnapshot(hist, { text: 'v1' }, eq); // deduped
  hist = pushUndoSnapshot(hist, { text: 'v2' }, eq);
  hist = pushUndoSnapshot(hist, { text: 'v3' }, eq);
  hist = pushUndoSnapshot(hist, { text: 'v4' }, eq); // maxDepth=3 drops 'v1'
  assert.deepEqual(hist.past.map((x) => x.text), ['v2', 'v3', 'v4']);

  const u1 = stepUndo(hist, { text: 'v5' });
  assert.ok(u1);
  assert.equal(u1.nextState.text, 'v4');
  assert.deepEqual(u1.history.future.map((x) => x.text), ['v5']);

  const u2 = stepUndo(u1.history, u1.nextState);
  assert.ok(u2);
  assert.equal(u2.nextState.text, 'v3');

  const r1 = stepRedo(u2.history, u2.nextState);
  assert.ok(r1);
  assert.equal(r1.nextState.text, 'v4');

  // Pushing new snapshot clears redo future
  const afterNewEdit = pushUndoSnapshot(r1.history, { text: 'v4-edited' }, eq);
  assert.equal(afterNewEdit.future.length, 0);

  // Shortcuts work for both English ('z'/'y') and Persian ('ض'/'غ') via physical key code
  assert.equal(
    isUndoShortcut({ ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, key: 'z', code: 'KeyZ' }),
    true
  );
  assert.equal(
    isUndoShortcut({ ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, key: 'ض', code: 'KeyZ' }),
    true
  );
  assert.equal(
    isUndoShortcut({ ctrlKey: false, metaKey: true, altKey: false, shiftKey: false, key: 'z', code: 'KeyZ' }),
    true
  );
  assert.equal(
    isUndoShortcut({ ctrlKey: true, metaKey: false, altKey: false, shiftKey: true, key: 'Z', code: 'KeyZ' }),
    false
  );
  assert.equal(
    isRedoShortcut({ ctrlKey: true, metaKey: false, altKey: false, shiftKey: true, key: 'ض', code: 'KeyZ' }),
    true
  );
  assert.equal(
    isRedoShortcut({ ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, key: 'غ', code: 'KeyY' }),
    true
  );
});

test('extractStandaloneUrlsFromPaste and extractUrlsFromDropData isolate pure URL pastes and drops safely', () => {
  // Single URL (including angle-bracket wrapped or trailing whitespace)
  assert.deepEqual(
    extractStandaloneUrlsFromPaste('  https://www.theguardian.com/film/2026/nov/26/story  '),
    ['https://www.theguardian.com/film/2026/nov/26/story']
  );
  assert.deepEqual(
    extractStandaloneUrlsFromPaste('<http://localhost:3000/article>'),
    ['http://localhost:3000/article']
  );

  // Multi-URL paste with duplicates and mixed whitespace
  assert.deepEqual(
    extractStandaloneUrlsFromPaste(
      'https://example.com/one\nhttps://example.com/two  https://example.com/one'
    ),
    ['https://example.com/one', 'https://example.com/two']
  );

  // Reject more than 5 unique/non-unique tokens at once
  assert.equal(
    extractStandaloneUrlsFromPaste(
      Array.from({ length: 6 }, (_, i) => `https://example.com/${i}`).join('\n')
    ),
    null
  );

  // Reject prose containing inline URLs, bare words, or non-http(s) schemes
  assert.equal(
    extractStandaloneUrlsFromPaste('Read this article: https://example.com/story'),
    null
  );
  assert.equal(extractStandaloneUrlsFromPaste('javascript:alert(1)'), null);
  assert.equal(extractStandaloneUrlsFromPaste('ftp://files.example.com/a.pdf'), null);
  assert.equal(extractStandaloneUrlsFromPaste('not a url'), null);
  assert.equal(extractStandaloneUrlsFromPaste('https://singleword'), null);

  // Drop data strips text/uri-list # comment lines and falls back to text/plain
  assert.deepEqual(
    extractUrlsFromDropData(
      '# Bookmark from browser\r\nhttps://www.theguardian.com/science/story\r\n',
      'https://www.theguardian.com/science/story'
    ),
    ['https://www.theguardian.com/science/story']
  );
  assert.deepEqual(
    extractUrlsFromDropData('', 'https://en.wikipedia.org/wiki/Bohr_effect'),
    ['https://en.wikipedia.org/wiki/Bohr_effect']
  );
  assert.equal(
    extractUrlsFromDropData('# comment only', 'Just normal dragged prose'),
    null
  );
});

test('convertMarkdownImagesToImageBoxes converts article images into IMAGE_BOX placeholders while skipping UI noise and fenced code', () => {
  const scraped = [
    '# Sample Article',
    '',
    '![Author avatar](https://cdn.example.com/avatar/jane.png)',
    '![Site logo](https://cdn.example.com/logo.svg)',
    '[![Sponsor banner](https://ads.example.com/banner.jpg)](https://ads.example.com/click)',
    '',
    '![Amanda Seyfried smiling on the red carpet](https://media.example.com/photo-1.jpg)',
    '',
    'Opening paragraph preserved verbatim.',
    '',
    '[![Diagram of the Bohr shift](https://media.example.com/bohr.png)](https://example.com/zoom)',
    '',
    '```markdown',
    '![Keep literal markdown example](https://example.com/code.png)',
    '```',
  ].join('\n');

  const converted = convertMarkdownImagesToImageBoxes(scraped);
  assert.equal(converted.includes('avatar'), false);
  assert.equal(converted.includes('logo'), false);
  assert.equal(converted.includes('Sponsor'), false);
  assert.ok(converted.includes('[[IMAGE_BOX: Amanda Seyfried smiling on the red carpet]]'));
  assert.ok(converted.includes('[[IMAGE_BOX: Diagram of the Bohr shift]]'));
  assert.ok(converted.includes('![Keep literal markdown example](https://example.com/code.png)'));

  const parsed = parseAnalyzedMarkdownWithImageBoxes(converted);
  assert.deepEqual(parsed, [
    { type: 'text', content: '# Sample Article' },
    { type: 'figure', caption: 'Amanda Seyfried smiling on the red carpet' },
    { type: 'text', content: 'Opening paragraph preserved verbatim.' },
    { type: 'figure', caption: 'Diagram of the Bohr shift' },
    {
      type: 'text',
      content: '```markdown\n![Keep literal markdown example](https://example.com/code.png)\n```',
    },
  ]);
});

test('detectDominantDirection and computePathwayConnectors handle RTL mixed prose and bent row-wrap train connectors', () => {
  // Mixed Persian pathway starting with a Latin loanword still resolves to RTL
  assert.equal(
    detectDominantDirection('improvising و تمرینات طولانی با بازیگران -> رسیدن به عمل دقیق -> فیلم‌برداری'),
    'rtl'
  );
  // Pure English pathway resolves to LTR even with RTL fallback
  assert.equal(detectDominantDirection('ATP -> ADP -> AMP', 'rtl'), 'ltr');

  // RTL layout: Row 1 has wide step 0 on the right; Row 2 has step 1 on the right and step 2 to its left
  const rtlLayout = computePathwayConnectors({
    flowDir: 'rtl',
    containerWidth: 500,
    connectors: ['->', '->'],
    rects: [
      { left: 40, top: 0, width: 460, height: 56 },
      { left: 340, top: 84, width: 160, height: 32 },
      { left: 202, top: 84, width: 110, height: 32 },
    ],
  });

  assert.equal(rtlLayout.isMultiRow, true);
  assert.equal(rtlLayout.paths.length, 2);
  // First connector bends from left of step 0 down and across to right side of step 1
  assert.equal(rtlLayout.paths[0].isWrap, true);
  assert.equal(rtlLayout.paths[0].startX, 40);
  assert.ok(rtlLayout.paths[0].d.includes('Q '), 'Expected rounded bend in wrapped connector path');
  assert.ok(rtlLayout.paths[0].d.endsWith('82.5'), 'Expected downward entry into top of Row 2 step');
  // Second connector connects same-row RTL from step 1 left (340) to step 2 right (312)
  assert.equal(rtlLayout.paths[1].isWrap, false);
  assert.equal(rtlLayout.paths[1].startX, 340);

  // LTR layout: Row 1 step 0 wraps down to Row 2 step 1 on the left
  const ltrLayout = computePathwayConnectors({
    flowDir: 'ltr',
    containerWidth: 500,
    connectors: ['↔'],
    rects: [
      { left: 0, top: 0, width: 450, height: 32 },
      { left: 0, top: 60, width: 180, height: 32 },
    ],
  });

  assert.equal(ltrLayout.isMultiRow, true);
  assert.equal(ltrLayout.paths[0].isWrap, true);
  assert.equal(ltrLayout.paths[0].isBidirectional, true);
  assert.equal(ltrLayout.paths[0].startX, 450);
  assert.ok(ltrLayout.paths[0].d.includes('Q '));
});

test('precleanWebpageMarkdown and cleanScrapedWebpageFallback isolate main article and strip webpage chrome', () => {
  const noisy = [
    '[Skip to main content](https://www.theguardian.com/world#maincontent)[Skip to navigation](https://www.theguardian.com/world#navigation)',
    '',
    'Close dialogue 1/3 Next image Previous image Toggle caption',
    '',
    'Support the Guardian',
    'Fund independent journalism with $7.50 per month [Make a year-end gift](https://support.theguardian.com/?REFPVID=abc&INTCMP=test)',
    '',
    '[News](https://www.theguardian.com/news)',
    '[Opinion](https://www.theguardian.com/opinion)',
    '[Sport](https://www.theguardian.com/sport)',
    '[Culture](https://www.theguardian.com/culture)',
    '',
    '# ‘I’m no longer a UAE official’: UN hopeful Lana Nusseibeh tries to shake off Sudan record',
    '',
    '![Lana Nusseibeh speaking at the UN](https://media.example.com/photo.jpg)',
    '',
    'In an interview with [The Guardian](https://www.theguardian.com/profile), the diplomat addressed questions about Sudan and regional diplomacy in detailed remarks over several paragraphs of substantive reporting.',
    '',
    'She argued that diplomatic engagement remained vital for humanitarian corridors and long-term stability across the region, rejecting allegations made by critics.',
    '',
    'Support the Guardian Available for everyone, funded by readers [Support us](https://support.theguardian.com/)',
    '[Back to top](https://www.theguardian.com/#top)',
    '© 2026 Guardian News & Media Limited or its affiliated companies. All rights reserved.(dcr)',
    '',
    'Now live: Our critical year-end fundraiser',
    'Please contribute if you can $964,693 of $2,000,000 goal',
    '- Far fewer asks for support',
    '- Ad-free reading on all your devices',
    'Black Friday offer Support another way',
    '[Continue](https://support.theguardian.com/us/contribute?REFPVID=xyz)',
    'Collapse banner',
  ].join('\n');

  const precleaned = precleanWebpageMarkdown(noisy);
  assert.equal(precleaned.includes('Skip to main content'), false);
  assert.equal(precleaned.includes('Close dialogue'), false);
  assert.equal(precleaned.includes('Support the Guardian'), false);
  assert.equal(precleaned.includes('Black Friday offer'), false);
  assert.equal(precleaned.includes('REFPVID'), false);
  assert.equal(precleaned.includes('https://www.theguardian.com/news'), false);
  assert.ok(precleaned.includes('# ‘I’m no longer a UAE official’'));
  assert.ok(precleaned.includes('In an interview with The Guardian, the diplomat addressed'));

  const fallback = cleanScrapedWebpageFallback(noisy);
  assert.ok(fallback.includes('[[IMAGE_BOX: Lana Nusseibeh speaking at the UN]]'));
  assert.equal(fallback.includes('year-end fundraiser'), false);
});

test('extractWebpageMetadataFromHtml and ensureWebpageMarkdownHasTitle recover out-of-article headlines and bylines cleanly', () => {
  const html = `<!doctype html>
    <html>
      <head>
        <title>Germany proposes crisis core network for mobile service | Telecoms Tech News</title>
        <meta property="og:site_name" content="Telecoms Tech News" />
        <meta property="og:title" content="Germany proposes crisis core network for mobile service" />
        <script type="application/ld+json">
          {
            "@context": "https://schema.org",
            "@type": "NewsArticle",
            "headline": "Germany proposes crisis core network for mobile service",
            "author": { "@type": "Person", "name": "Ryan Daws" },
            "datePublished": "2026-11-26T09:00:00Z"
          }
        </script>
      </head>
      <body>
        <header><h1>TELECOMS</h1></header>
        <div class="hero-header">
          <h1 class="entry-title">Germany proposes crisis core network for mobile service</h1>
          <time datetime="2026-11-26">26th November 2026</time>
        </div>
        <main>
          <article>
            <figure>
              <img src="https://cdn.example.com/crisis-tower.jpg" alt="Telecom engineer working on mast" />
              <figcaption>Engineer inspecting mobile relay tower infrastructure</figcaption>
            </figure>
            <p>Germany's Federal Network Agency proposes a crisis core network.</p>
          </article>
        </main>
      </body>
    </html>`;

  const meta = extractWebpageMetadataFromHtml(
    html,
    'https://www.telecomstechnews.com/news/germany-crisis-core-network-for-mobile-service/'
  );
  assert.equal(meta.title, 'Germany proposes crisis core network for mobile service');
  assert.equal(meta.author, 'Ryan Daws');
  assert.equal(meta.publishedDate, '26th November 2026');
  assert.equal(meta.heroImageUrl, 'https://cdn.example.com/crisis-tower.jpg');
  assert.equal(meta.heroImageAlt, 'Engineer inspecting mobile relay tower infrastructure');

  // Prepends title when missing
  assert.equal(
    ensureWebpageMarkdownHasTitle('Opening paragraph verbatim.', meta.title),
    '# Germany proposes crisis core network for mobile service\n\nOpening paragraph verbatim.'
  );

  // Upgrades matching H2 without duplicating
  assert.equal(
    ensureWebpageMarkdownHasTitle(
      '## Germany proposes crisis core network for mobile service\n\nOpening paragraph verbatim.',
      meta.title
    ),
    '# Germany proposes crisis core network for mobile service\n\nOpening paragraph verbatim.'
  );

  // Keeps existing top-level H1 intact
  assert.equal(
    ensureWebpageMarkdownHasTitle('# Existing Headline\n\nBody text.', meta.title),
    '# Existing Headline\n\nBody text.'
  );
});

test('coalesceAdjacentTextBlocks and mergeContinuousTextbookBlocks respect delimited endings and standalone bylines', () => {
  const coalesced = coalesceAdjacentTextBlocks([
    { id: 't1', type: 'text', pageNumber: 0, content: '*Ryan Daws · 26th November 2026*' },
    { id: 't2', type: 'text', pageNumber: 0, content: 'It preserves ==cellular redundancy.==' },
    { id: 't3', type: 'text', pageNumber: 0, content: 'Next paragraph starts cleanly.' },
  ]);
  assert.equal(coalesced.length, 1);
  assert.equal(
    coalesced[0].content,
    '*Ryan Daws · 26th November 2026*\n\nIt preserves ==cellular redundancy.==\n\nNext paragraph starts cleanly.'
  );

  const merged = mergeContinuousTextbookBlocks([
    { id: 'p1', type: 'text', pageNumber: 1, content: '*Ryan Daws · 26th November 2026*' },
    { id: 'p2', type: 'text', pageNumber: 1, content: 'First sentence **complete.**' },
    { id: 'p3', type: 'text', pageNumber: 2, content: 'Second paragraph stays distinct.' },
  ]);
  assert.equal(merged.length, 1);
  assert.equal(
    merged[0].content,
    '*Ryan Daws · 26th November 2026*\n\nFirst sentence **complete.**\n\nSecond paragraph stays distinct.'
  );
});

test('universal book heading hierarchy combines separated unit/lesson titles and enforces cross-language levels', () => {
  assert.deepEqual(splitHeadingLabelAndTitle('فصل ۴ — گردش مواد در بدن'), {
    label: 'فصل ۴',
    title: 'گردش مواد در بدن',
    tierHint: 1,
  });
  assert.deepEqual(splitHeadingLabelAndTitle('گفتار ۱: قلب'), {
    label: 'گفتار ۱',
    title: 'قلب',
    tierHint: 2,
  });
  assert.deepEqual(splitHeadingLabelAndTitle('Chapter 4 — Circulation'), {
    label: 'Chapter 4',
    title: 'Circulation',
    tierHint: 1,
  });
  assert.deepEqual(splitHeadingLabelAndTitle('4.1 Heart Anatomy'), {
    label: '4.1',
    title: 'Heart Anatomy',
    tierHint: 2,
  });
  assert.deepEqual(splitHeadingLabelAndTitle('ساختار قلب'), {
    label: null,
    title: 'ساختار قلب',
    tierHint: null,
  });

  // Demotes # گفتار to ##, promotes ## فصل to #, and merges separated labels + titles
  const normalizedMd = normalizeMarkdownHeadingHierarchy(
    [
      '## فصل ۴',
      '# گردش مواد در بدن',
      '',
      '# گفتار ۱',
      '## قلب',
      '',
      '### سرخرگ‌ها',
      '',
      '> ### فعالیت ۵',
      '> ### اندازه‌گیری فشار خون',
      '',
      '```md',
      '# فصل ۴',
      '## گفتار ۱',
      '```',
    ].join('\n')
  );
  assert.equal(
    normalizedMd,
    [
      '# فصل ۴ — گردش مواد در بدن',
      '',
      '## گفتار ۱ — قلب',
      '',
      '### سرخرگ‌ها',
      '',
      '> ### فعالیت ۵ — اندازه‌گیری فشار خون',
      '',
      '```md',
      '# فصل ۴',
      '## گفتار ۱',
      '```',
    ].join('\n')
  );

  // Cross-block merging in TextbookConvertedBlock[] without ever merging فصل with گفتار
  const normalizedBlocks = normalizeTextbookHeadingHierarchy([
    { id: 'b1', type: 'text', pageNumber: 1, content: '# فصل ۴' },
    { id: 'b2', type: 'text', pageNumber: 1, content: '## گردش مواد در بدن' },
    { id: 'b3', type: 'text', pageNumber: 2, content: '# گفتار یک' },
    { id: 'b4', type: 'text', pageNumber: 2, content: '## قلب' },
    { id: 'b5', type: 'text', pageNumber: 2, content: '# Lesson 2' },
    { id: 'b6', type: 'text', pageNumber: 2, content: '## Cardiac Cycle' },
    { id: 'b7', type: 'text', pageNumber: 3, content: '# Unit 3' },
    { id: 'b8', type: 'text', pageNumber: 3, content: '## گفتار ۲ — رگ‌ها' },
  ]);
  assert.deepEqual(
    normalizedBlocks.map((b) => b.content),
    [
      '# فصل ۴ — گردش مواد در بدن',
      '## گفتار یک — قلب',
      '## Lesson 2 — Cardiac Cycle',
      '# Unit 3',
      '## گفتار ۲ — رگ‌ها',
    ]
  );

  assert.equal(inferUniversalHeadingLevel('گفتار ۲ — رگ‌ها', 1), 2);
  assert.equal(inferUniversalHeadingLevel('فصل ۴ — گردش مواد در بدن', 2), 1);

  const prompt = assembleContextPrompt({
    memory: createEmptyMemory(100),
    messages: [{ id: 'm1', role: 'user', content: 'Hello', createdAt: 100 }],
  });
  assert.equal(prompt.systemPrompt.includes('==term=='), false);
  assert.equal(prompt.systemPrompt.includes('@@concept@@'), false);
});

test('serializeTextbookPackageForFormatFix and restoreTextbookPackageFromFormatFix preserve figures and guard prose length', () => {
  let seq = 0;
  const nextId = () => `fixed_${++seq}`;

  const originalBlocks = [
    { id: 'b1', type: 'text' as const, pageNumber: 1, content: '## فصل ۴' },
    { id: 'b2', type: 'text' as const, pageNumber: 1, content: '# گردش مواد در بدن' },
    {
      id: 'fig1',
      type: 'figure' as const,
      pageNumber: 1,
      figureId: 'f_heart',
      figureCode: 'IMG-1',
      caption: 'شکل ۱ـ قلب و رگ‌های متصل به آن',
      align: 'full' as const,
      widthPct: 100,
    },
    {
      id: 'b3',
      type: 'text' as const,
      pageNumber: 2,
      content: 'قلب تلمبه ماهیچه‌ای است که خون را به سراسر بدن تلمبه می‌کند.',
    },
  ];

  const { markdown, figureMap } = serializeTextbookPackageForFormatFix(originalBlocks);
  assert.ok(markdown.includes('[[TB_FIG_0]]'));
  assert.equal(figureMap.TB_FIG_0.id, 'fig1');

  // Valid holistic format-fixed response restores clean unified headings + exact figure block
  const formattedMd = [
    '# فصل ۴ — گردش مواد در بدن',
    '',
    '[[TB_FIG_0]]',
    '',
    'قلب تلمبه ماهیچه‌ای است که خون را به سراسر بدن تلمبه می‌کند.',
  ].join('\n');

  const restored = restoreTextbookPackageFromFormatFix(
    formattedMd,
    originalBlocks,
    figureMap,
    nextId
  );
  assert.equal(restored.length, 3);
  assert.equal(restored[0].content, '# فصل ۴ — گردش مواد در بدن');
  assert.equal(restored[1].type, 'figure');
  assert.equal(restored[1].id, 'fig1');
  assert.equal(restored[1].figureCode, 'IMG-1');
  assert.equal(restored[2].content, 'قلب تلمبه ماهیچه‌ای است که خون را به سراسر بدن تلمبه می‌کند.');

  // Dropped figure token triggers safe deterministic fallback preserving original figure
  const droppedFigure = restoreTextbookPackageFromFormatFix(
    '# فصل ۴ — گردش مواد در بدن\n\nقلب تلمبه ماهیچه‌ای است.',
    originalBlocks,
    figureMap,
    nextId
  );
  assert.ok(droppedFigure.some((b) => b.type === 'figure' && b.id === 'fig1'));
  assert.equal(droppedFigure[0].content, '# فصل ۴ — گردش مواد در بدن');

  // Truncated prose (< 85% length) triggers safe deterministic fallback without losing text
  const truncated = restoreTextbookPackageFromFormatFix(
    '# فصل ۴ — گردش مواد در بدن\n\n[[TB_FIG_0]]\n\nخلاصه کوتاه.',
    originalBlocks,
    figureMap,
    nextId
  );
  assert.ok(
    truncated.some(
      (b) => b.type === 'text' && b.content?.includes('قلب تلمبه ماهیچه‌ای است که خون را به سراسر بدن تلمبه می‌کند.')
    )
  );

  // Unified cross-page آزمایش / فعالیت box remains a single contiguous blockquote block
  const activityBlocks = [
    { id: 'a1', type: 'text' as const, pageNumber: 1, content: '> ### آزمایش ۱\n> ### بررسی قلب\n> ۱ـ قلب را در سینی قرار دهید.' },
    { id: 'a2', type: 'text' as const, pageNumber: 2, content: '۲ـ دیواره بطن چپ و راست را مقایسه کنید.' },
  ];
  const serializedAct = serializeTextbookPackageForFormatFix(activityBlocks);
  const unifiedActMd = [
    '> ### آزمایش ۱',
    '> ### بررسی قلب',
    '> ۱ـ قلب را در سینی قرار دهید.',
    '>',
    '> ۲ـ دیواره بطن چپ و راست را مقایسه کنید.',
  ].join('\n');
  const restoredAct = restoreTextbookPackageFromFormatFix(
    unifiedActMd,
    activityBlocks,
    serializedAct.figureMap,
    nextId
  );
  assert.equal(restoredAct.length, 1);
  assert.equal(
    restoredAct[0].content,
    '> ### آزمایش ۱ — بررسی قلب\n> ۱ـ قلب را در سینی قرار دهید.\n>\n> ۲ـ دیواره بطن چپ و راست را مقایسه کنید.'
  );
});

test('dedupeAdjacentFigureCaptions, box-embedded figures, and unified بیشتر بدانید / واژه‌شناسی box headers work cleanly', () => {
  // 1. Strip duplicated figure captions adjacent to figures (with Persian/Latin numerals, ZWNJ, and dash differences)
  const deduped = dedupeAdjacentFigureCaptions([
    {
      id: 't_intro',
      type: 'text',
      pageNumber: 5,
      content: 'دریچه‌های سینی از بازگشت خون جلوگیری می‌کنند (شکل ۴).',
    },
    {
      id: 'fig4',
      type: 'figure',
      pageNumber: 5,
      caption: 'شکل ۴ـ دریچه‌های قلب',
    },
    {
      id: 't_dup',
      type: 'text',
      pageNumber: 5,
      content: 'شکل 4 - دریچه های قلب',
    },
    {
      id: 't_next',
      type: 'text',
      pageNumber: 5,
      content: '### صداهای قلب\nاگر گوش خود را به سمت چپ قفسه سینه بچسبانید، صداهای قلب را می‌شنوید.',
    },
  ]);
  assert.deepEqual(
    deduped.map((b) => b.id),
    ['t_intro', 'fig4', 't_next']
  );

  // 2. Embed figures inside activity/experiment boxes via shared boxId + preserve on format-fix round-trip
  const activityMd = [
    '> ### فعالیت ۱ — تشریح قلب گوسفند',
    '> ۱ـ بخش‌های خارجی قلب را بررسی کنید.',
    '> [[IMAGE_BOX: شکل ۵ـ تشریح قلب گوسفند]]',
    '> ۲ـ ضخامت دیواره بطن چپ و راست را مقایسه کنید.',
  ].join('\n');

  const parsedActivity = parseAnalyzedMarkdownWithImageBoxes(activityMd);
  assert.equal(parsedActivity.length, 3);
  assert.equal(parsedActivity[0].type, 'text');
  assert.equal(parsedActivity[1].type, 'figure');
  assert.equal(parsedActivity[2].type, 'text');
  assert.ok(parsedActivity[0].boxId);
  assert.equal(parsedActivity[0].boxId, parsedActivity[1].boxId);
  assert.equal(parsedActivity[1].boxId, parsedActivity[2].boxId);

  const boxedBlocks = [
    {
      id: 'b_head',
      type: 'text' as const,
      pageNumber: 6,
      content: parsedActivity[0].content,
      boxId: 'box_act_1',
      boxVariant: 'quote' as const,
    },
    {
      id: 'b_fig',
      type: 'figure' as const,
      pageNumber: 6,
      figureId: 'fig_sheep',
      figureCode: 'IMG-5',
      caption: 'شکل ۵ـ تشریح قلب گوسفند',
      align: 'full' as const,
      widthPct: 100,
      boxId: 'box_act_1',
      boxVariant: 'quote' as const,
    },
    {
      id: 'b_tail',
      type: 'text' as const,
      pageNumber: 6,
      content: parsedActivity[2].content,
      boxId: 'box_act_1',
      boxVariant: 'quote' as const,
    },
    {
      id: 'b_outside',
      type: 'text' as const,
      pageNumber: 6,
      content: 'متن عادی پس از فعالیت.',
    },
  ];

  const serializedBoxed = serializeTextbookPackageForFormatFix(boxedBlocks);
  assert.ok(serializedBoxed.markdown.includes('> [[TB_FIG_0]]'));

  let fixSeq = 0;
  const restoredBoxed = restoreTextbookPackageFromFormatFix(
    serializedBoxed.markdown,
    boxedBlocks,
    serializedBoxed.figureMap,
    () => `rb_${++fixSeq}`
  );
  assert.equal(restoredBoxed.length, 5);
  assert.ok(restoredBoxed[0].boxId);
  assert.equal(restoredBoxed[0].boxId, restoredBoxed[1].boxId);
  assert.equal(restoredBoxed[1].boxId, restoredBoxed[2].boxId);
  assert.equal(restoredBoxed[2].boxId, restoredBoxed[3].boxId);
  assert.equal(restoredBoxed[2].type, 'figure');
  assert.equal(restoredBoxed[4].boxId, undefined);

  // Moving a figure out of a 2-item box group clears orphaned boxId on the detached item
  const twoItemBox = boxedBlocks.slice(0, 2);
  const movedOut = moveTextbookBlock(twoItemBox, 'b_fig', 'up');
  assert.equal(movedOut[0].id, 'b_fig');
  // Still contiguous so group remains intact; now reorder outside past a non-boxed block
  const withOutside = [boxedBlocks[0], boxedBlocks[1], boxedBlocks[3]];
  const movedPastOutside = reorderTextbookBlock(withOutside, 'b_fig', 'b_outside');
  assert.equal(movedPastOutside[2].id, 'b_fig');
  assert.equal(movedPastOutside[2].boxId, undefined);
  assert.equal(movedPastOutside[0].boxId, 'box_act_1');

  // 3. Combine separated بیشتر بدانید + bold topic title and enforce واژه‌شناسی / Terminology language rule
  const normalizedBoxes = normalizeMarkdownHeadingHierarchy(
    [
      '> ## بیشتر بدانید',
      '> **پژواک نگاری قلب (اکوکاردیوگرافی)**',
      '> با استفاده از پژواک نگاری قلب می‌توان نمایی از دریچه‌ها به دست آورد.',
      '',
      '> ### ترمینولوژی — تاجی (Coronary / کرونر)',
      '> کلمه کرونر به معنای تاجی است و به رگ‌های غذادهنده قلب گفته می‌شود.',
      '',
      '> ### Terminology — Coronary',
      '> Derived from Latin corona, meaning crown.',
    ].join('\n')
  );

  assert.equal(
    normalizedBoxes,
    [
      '> ### بیشتر بدانید — پژواک نگاری قلب (اکوکاردیوگرافی)',
      '> با استفاده از پژواک نگاری قلب می‌توان نمایی از دریچه‌ها به دست آورد.',
      '',
      '> ### واژه‌شناسی — تاجی (Coronary / کرونر)',
      '> کلمه کرونر به معنای تاجی است و به رگ‌های غذادهنده قلب گفته می‌شود.',
      '',
      '> ### Terminology — Coronary',
      '> Derived from Latin corona, meaning crown.',
    ].join('\n')
  );
});

test('splitAssistantMessageByQa extracts quote-wrapped and labeled Q&A pairs for Save checkboxes while preserving non-Q&A callouts', () => {
  const quoteWrapped = [
    'حله! این سوال را می‌توانی با تیک زدن گزینه ذخیره به لیست اضافه کنی:',
    '',
    '> [!KEY]',
    '> سوال مرور و خودآزمایی',
    '> 1. مسیر حرکت خون در رگ‌های تاجی (کرونر) قلب از کجا شروع شده و به کدام بخش از قلب ختم می‌شود؟',
    '> پاسخ: آئورت (منشا) -> سرخرگ‌های تاجی -> مویرگ‌های قلب -> سیاهرگ تاجی -> دهلیز راست (مقصد)',
    '',
    'حالا دوست داری سراغ بخش بعدی برویم؟',
  ].join('\n');

  const segments = splitAssistantMessageByQa(quoteWrapped);
  assert.equal(segments.length, 3);
  assert.equal(segments[0].type, 'markdown');
  assert.equal(segments[1].type, 'qa');
  if (segments[1].type === 'qa') {
    assert.equal(segments[1].suggestion.marker, '1');
    assert.equal(
      segments[1].suggestion.question,
      'مسیر حرکت خون در رگ‌های تاجی (کرونر) قلب از کجا شروع شده و به کدام بخش از قلب ختم می‌شود؟'
    );
    assert.match(segments[1].suggestion.answer, /دهلیز راست/);
  }
  assert.equal(segments[2].type, 'markdown');
  assert.equal(segments[2].content, 'حالا دوست داری سراغ بخش بعدی برویم؟');

  // Unnumbered labeled Q&A works when paired with Answer:/پاسخ:
  const labeled = splitAssistantMessageByQa(
    'سوال پیشنهادی: دهلیز راست خون را از کجا دریافت می‌کند؟\nپاسخ: از بزرگ‌سیاهرگ‌های زبرین و زیرین و سیاهرگ اکلیلی.'
  );
  assert.equal(labeled.length, 1);
  assert.equal(labeled[0].type, 'qa');

  // Normal [!KEY] callout containing numbered steps WITHOUT Answer:/پاسخ: stays intact as markdown
  const nonQaCallout = [
    '> [!KEY]',
    '> 1. خون از دهلیز راست به بطن راست می‌رود.',
    '> 2. سپس از طریق سرخرگ ششی به شش‌ها می‌رود.',
  ].join('\n');
  assert.deepEqual(splitAssistantMessageByQa(nonQaCallout), [
    { type: 'markdown', content: nonQaCallout },
  ]);

  // System prompt explicitly enforces short step-by-step turns and top-level Q&A outside > [!KEY]
  const assembled = assembleContextPrompt({
    memory: createEmptyMemory(100),
    messages: [{ id: 'm1', role: 'user', content: 'Propose a question', createdAt: 100 }],
  });
  assert.ok(assembled.systemPrompt.startsWith('You are aling,'));
  assert.ok(assembled.systemPrompt.includes('Conversational Pacing & Brevity Rules'));
  assert.ok(assembled.systemPrompt.includes('never throw everything at the student at once'));
  assert.ok(assembled.systemPrompt.includes('Save to list'));
  assert.ok(assembled.systemPrompt.includes('OUTSIDE any `>` blockquote'));
});

test('GeminiKeyPool deduplicates keys and fails over sequentially across any non-abort error', async () => {
  // Parsing & deduplication (including numbered list inputs and placeholder filtering)
  assert.deepEqual(
    parseGeminiKeyList('1- test_key_alpha\n2- test_key_beta, test_key_gamma, test_key_gamma'),
    ['test_key_alpha', 'test_key_beta', 'test_key_gamma']
  );

  assert.deepEqual(
    getGeminiKeysFromEnv({
      GEMINI_API_KEYS: 'test_key_1, test_key_2, test_key_3, test_key_3',
      GEMINI_API_KEY: 'MY_GEMINI_API_KEY',
    }),
    ['test_key_1', 'test_key_2', 'test_key_3']
  );

  assert.deepEqual(
    getGeminiKeysFromEnv({
      GEMINI_API_KEYS: 'test_key_1, test_key_2',
      GEMINI_API_KEY: 'test_key_backup',
    }),
    ['test_key_1', 'test_key_2', 'test_key_backup']
  );

  const pool = new GeminiKeyPool(() => ['k1', 'k2', 'k3']);
  const triedOrder: string[] = [];

  // k1 fails (429), k2 fails (403), k3 succeeds
  const firstResult = await pool.execute(async (key) => {
    triedOrder.push(key);
    if (key === 'k1') throw new Error('429 RESOURCE_EXHAUSTED');
    if (key === 'k2') throw new Error('403 PERMISSION_DENIED');
    return `ok:${key}`;
  });
  assert.equal(firstResult, 'ok:k3');
  assert.deepEqual(triedOrder, ['k1', 'k2', 'k3']);

  // Next call starts at healthy key k3; if k3 fails now, wraps around to k1 -> k2
  const secondTried: string[] = [];
  const secondResult = await pool.execute(async (key) => {
    secondTried.push(key);
    if (key === 'k3') throw new Error('500 internal error');
    if (key === 'k1') throw new Error('network reset');
    return `ok:${key}`;
  });
  assert.equal(secondResult, 'ok:k2');
  assert.deepEqual(secondTried, ['k3', 'k1', 'k2']);

  // Throws when every key fails
  await assert.rejects(
    () =>
      pool.execute(async (key) => {
        throw new Error(`failed:${key}`);
      }),
    /failed:/
  );

  // Never fails over when request is aborted
  const ac = new AbortController();
  const abortTried: string[] = [];
  await assert.rejects(
    () =>
      pool.execute(
        async (key) => {
          abortTried.push(key);
          ac.abort();
          throw new DOMException('Aborted', 'AbortError');
        },
        { signal: ac.signal }
      ),
    (err: unknown) => (err as { name?: string })?.name === 'AbortError'
  );
  assert.equal(abortTried.length, 1);

  // Stops failover immediately when shouldFailoverError returns false (e.g., partial SSE output sent)
  const midStreamTried: string[] = [];
  await assert.rejects(
    () =>
      pool.execute(
        async (key) => {
          midStreamTried.push(key);
          throw new Error('mid-stream drop');
        },
        { shouldFailoverError: () => false }
      ),
    /mid-stream drop/
  );
  assert.equal(midStreamTried.length, 1);
});

test('muxOpusPacketsToWebm produces valid WebM EBML header, A_OPUS track, and multi-cluster output over 30s', () => {
  const opusHead = buildOpusHead(16000, 1, 312);
  assert.equal(opusHead.length, 19);
  assert.equal(String.fromCharCode(...opusHead.slice(0, 8)), 'OpusHead');

  // 1,600 x 20ms frames = 32s (crosses the 25s cluster boundary)
  const frame = new Uint8Array([0xf8, 0xff, 0xfe]);
  const packets = Array.from({ length: 1600 }, (_, i) => ({
    data: frame,
    timestampUs: i * 20_000,
    durationUs: 20_000,
  }));

  const webm = muxOpusPacketsToWebm({
    packets,
    inputSampleRate: 16000,
    channels: 1,
    opusHead,
  });

  // EBML header magic 0x1A45DFA3
  assert.deepEqual(Array.from(webm.slice(0, 4)), [0x1a, 0x45, 0xdf, 0xa3]);

  const ascii = new TextDecoder('latin1').decode(webm);
  assert.ok(ascii.includes('webm'));
  assert.ok(ascii.includes('A_OPUS'));
  assert.ok(ascii.includes('OpusHead'));

  // Count Cluster element IDs (0x1F 0x43 0xB6 0x75) -> should split into 2 clusters for 32s
  let clusterCount = 0;
  for (let i = 0; i <= webm.length - 4; i++) {
    if (
      webm[i] === 0x1f &&
      webm[i + 1] === 0x43 &&
      webm[i + 2] === 0xb6 &&
      webm[i + 3] === 0x75
    ) {
      clusterCount++;
    }
  }
  assert.equal(clusterCount, 2);
});

test('encodeCompressedAudio falls back cleanly to WAV when AudioEncoder is unavailable, and onPcmChunk preserves 30s PCM patches', async () => {
  const pcmEvents: Array<{ length: number; durationMs: number; sampleRate: number }> = [];
  const chunker = new SilenceAudioChunker({
    sampleRate: TARGET_SAMPLE_RATE,
    onPcmChunk: (samples, durationMs, sampleRate) => {
      pcmEvents.push({ length: samples.length, durationMs, sampleRate });
    },
  });

  const makeFrame = (durationMs: number, amplitude: number) => {
    const len = Math.round((durationMs / 1000) * TARGET_SAMPLE_RATE);
    const buf = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      buf[i] = amplitude * Math.sin((2 * Math.PI * 440 * i) / TARGET_SAMPLE_RATE);
    }
    return buf;
  };

  for (let i = 0; i < 300; i++) chunker.push(makeFrame(100, 0.12));
  for (let i = 0; i < 3; i++) chunker.push(makeFrame(100, 0.001));
  assert.equal(pcmEvents.length, 1);
  assert.equal(pcmEvents[0].sampleRate, TARGET_SAMPLE_RATE);
  assert.ok(pcmEvents[0].durationMs >= 30000);

  const upsampled = upsampleMonoPcm(makeFrame(10, 0.25), 16000, 48000);
  assert.equal(upsampled.length, 480);

  // In Node where WebCodecs AudioEncoder is absent, encodeCompressedAudio falls back to audio/wav
  const fallbackBlob = await encodeCompressedAudio(makeFrame(100, 0.2), TARGET_SAMPLE_RATE);
  assert.equal(fallbackBlob.type, 'audio/wav');
  assert.equal(fallbackBlob.size, 44 + 1600 * 2);
});

test('PendingVoiceStore retains failed or interrupted voice chunks across reload until sent', async () => {
  const store = createTestPendingVoiceStore();
  const chatId = 'chat_voice_retry';
  const recId = 'voice_123';
  const blob0 = new Blob([new Uint8Array([1, 2, 3])], { type: 'audio/webm' });
  const blob1 = new Blob([new Uint8Array([4, 5, 6])], { type: 'audio/webm' });

  await store.saveChunk({
    id: recId,
    chatId,
    preExistingDraft: 'Quick question:',
    seq: 0,
    blob: blob0,
    durationMs: 30200,
  });
  await store.saveChunk({
    id: recId,
    chatId,
    preExistingDraft: 'Quick question:',
    seq: 1,
    blob: blob1,
    durationMs: 12400,
  });

  // Chunk 0 succeeds; chunk 1 fails due to offline error
  await store.markChunkTranscribed(recId, 0, 'First part of my question');
  await store.markChunkFailed(recId, 1, 'Network interrupted');

  // Simulated reload: loadRecoverableForChat still returns the failed recording with chunk 0 text & chunk 1 blob
  const recovered = await store.loadRecoverableForChat(chatId);
  assert.equal(recovered.length, 1);
  assert.equal(recovered[0].status, 'failed');
  assert.equal(recovered[0].lastError, 'Network interrupted');
  assert.equal(recovered[0].chunks[0].transcript, 'First part of my question');
  assert.equal(recovered[0].chunks[0].blob, null);
  assert.ok(recovered[0].chunks[1].blob && recovered[0].chunks[1].blob.size === 3);
  assert.equal(formatVoiceDurationShort(recovered[0].totalDurationMs), '43s');

  // Simulate retry completing chunk 1, then deleting ONLY after actual send
  await store.markChunkTranscribed(recId, 1, 'and second part.');
  const ready = await store.getRecording(recId);
  assert.ok(ready);
  const combined = buildTranscriptFromRecording(ready);
  assert.equal(combined.hasPendingAudio, false);
  assert.equal(combined.spokenText, 'First part of my question and second part.');
  assert.equal(combined.fullText, 'Quick question: First part of my question and second part.');

  // Simulate reload before send completes (e.g., transcribing interrupted mid-send): stays recoverable
  await store.setStatus(recId, 'transcribing');
  const interrupted = await store.loadRecoverableForChat(chatId);
  assert.equal(interrupted.length, 1);
  assert.equal(interrupted[0].status, 'failed');

  // Deleted once actually sent
  await store.delete(recId);
  const afterSend = await store.loadRecoverableForChat(chatId);
  assert.equal(afterSend.length, 0);
});

test('assembleContextPrompt explains live in-app Notepad access and keeps exact Notes section header', () => {
  const assembled = assembleContextPrompt({
    memory: createEmptyMemory(100),
    note: { title: '', body: 'جدول تناوبی عناصر (Periodic Table)', tags: [], updatedAt: 200 },
    messages: [{ id: 'u1', role: 'user', content: 'What did I write in my notepad?', createdAt: 300 }],
  });

  assert.ok(assembled.systemPrompt.includes('## Live In-App Workspace Panels'));
  assert.ok(assembled.systemPrompt.includes('## Notes for this conversation\nجدول تناوبی عناصر (Periodic Table)'));
});

test('isPrivateOrReservedIp and assertPublicHttpUrl block internal/SSRF targets and allow public URLs', async () => {
  // Blocked IPv4 & IPv6 literals
  for (const blockedIp of [
    '127.0.0.1',
    '10.0.0.5',
    '172.16.4.2',
    '192.168.1.1',
    '169.254.169.254',
    '100.64.0.1',
    '0.0.0.0',
    '::1',
    'fe80::1',
    'fc00::1',
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
    '::ffff:169.254.169.254',
  ]) {
    assert.equal(isPrivateOrReservedIp(blockedIp), true, `Expected ${blockedIp} to be blocked`);
  }

  // Public IPv4 & IPv6 literals
  for (const publicIp of ['8.8.8.8', '1.1.1.1', '93.184.216.34', '2606:4700:4700::1111']) {
    assert.equal(isPrivateOrReservedIp(publicIp), false, `Expected ${publicIp} to be allowed`);
  }

  // Hostname & DNS validation
  await assert.rejects(() => assertPublicHttpUrl('http://localhost:3000/secret'));
  await assert.rejects(() => assertPublicHttpUrl('http://metadata.google.internal/computeMetadata/v1/'));
  await assert.rejects(() => assertPublicHttpUrl('http://169.254.169.254/latest/meta-data/'));
  await assert.rejects(() => assertPublicHttpUrl('http://[::1]:8080/admin'));
  await assert.rejects(() => assertPublicHttpUrl('ftp://example.com/file.pdf'));
  await assert.rejects(() => assertPublicHttpUrl('https://user:pass@example.com/'));

  // Blocks hostname whose DNS resolves to a private IP (DNS rebinding / internal alias)
  await assert.rejects(() =>
    assertPublicHttpUrl('https://internal-alias.example.com/article', async () => [
      { address: '127.0.0.1' },
    ])
  );

  // Allows valid public hostname resolving to public IP
  const allowed = await assertPublicHttpUrl('https://en.wikipedia.org/wiki/Bohr_effect', async () => [
    { address: '208.80.154.224' },
  ]);
  assert.equal(allowed.href, 'https://en.wikipedia.org/wiki/Bohr_effect');
});

test('checkInternetForRecording blocks recording when offline and passes when internet probe succeeds', async () => {
  let fetchCalls = 0;
  const navOffline = await checkInternetForRecording({
    isNavigatorOnline: () => false,
    fetchFn: (async () => {
      fetchCalls++;
      return new Response(JSON.stringify({ ok: true, online: true }), { status: 200 });
    }) as typeof fetch,
  });
  assert.equal(navOffline.online, false);
  assert.match(navOffline.error || '', /internet/i);
  assert.equal(fetchCalls, 0);

  const serverOffline = await checkInternetForRecording({
    isNavigatorOnline: () => true,
    fetchFn: (async () =>
      new Response(
        JSON.stringify({ ok: false, online: false, error: 'Internet unreachable.' }),
        { status: 503 }
      )) as typeof fetch,
  });
  assert.equal(serverOffline.online, false);
  assert.equal(serverOffline.error, 'Internet unreachable.');

  const networkError = await checkInternetForRecording({
    isNavigatorOnline: () => true,
    fetchFn: (async () => {
      throw new Error('ECONNREFUSED');
    }) as typeof fetch,
  });
  assert.equal(networkError.online, false);
  assert.match(networkError.error || '', /internet/i);

  const onlineRes = await checkInternetForRecording({
    isNavigatorOnline: () => true,
    fetchFn: (async () =>
      new Response(JSON.stringify({ ok: true, online: true }), { status: 200 })) as typeof fetch,
  });
  assert.deepEqual(onlineRes, { online: true });
});

test('SilenceAudioChunker captures quiet speech over ambient noise floor and PendingVoiceStore keeps blobs on empty transcript', async () => {
  const emitted: Array<{ durationMs: number }> = [];
  const chunker = new SilenceAudioChunker({
    sampleRate: TARGET_SAMPLE_RATE,
    onChunk: (_blob, durationMs) => {
      emitted.push({ durationMs });
    },
  });

  const makeFrame = (durationMs: number, amplitude: number) => {
    const len = Math.round((durationMs / 1000) * TARGET_SAMPLE_RATE);
    const buf = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      buf[i] = amplitude * Math.sin((2 * Math.PI * 320 * i) / TARGET_SAMPLE_RATE);
    }
    return buf;
  };

  // Ambient room hum + soft voice (amplitude 0.0045 -> RMS ~0.0032) must still flush cleanly on stop
  for (let i = 0; i < 6; i++) chunker.push(makeFrame(100, 0.0018));
  for (let i = 0; i < 8; i++) chunker.push(makeFrame(100, 0.0045));
  chunker.flush();
  assert.equal(emitted.length, 1);
  assert.ok(emitted[0].durationMs >= 800);

  // Empty transcript retains audio blob for Resend voice retry across reloads; non-empty clears it
  const store = createTestPendingVoiceStore();
  const recId = 'voice_empty_retry';
  await store.saveChunk({
    id: recId,
    chatId: 'chat_1',
    preExistingDraft: '',
    seq: 0,
    blob: new Blob([new Uint8Array([10, 20, 30, 40])], { type: 'audio/wav' }),
    durationMs: 2400,
  });

  await store.markChunkTranscribed(recId, 0, '   ');
  await store.setStatus(recId, 'failed', 'Empty transcript');
  const recovered = await store.loadRecoverableForChat('chat_1');
  assert.equal(recovered.length, 1);
  assert.ok(recovered[0].chunks[0].blob && recovered[0].chunks[0].blob.size === 4);

  await store.markChunkTranscribed(recId, 0, 'Hello tutor');
  const updated = await store.getRecording(recId);
  assert.equal(updated?.chunks[0].blob, null);
  assert.equal(updated?.chunks[0].transcript, 'Hello tutor');
});

test('diagramLayout detects Unicode/ASCII box diagrams, trees, fenced diagram languages, and flowchains without misclassifying Markdown tables', () => {
  const unicodeDiagram = [
    'Circuit overview:',
    '┌─────────┐     ┌─────────┐',
    '│ Battery │────▶│  PMIC   │',
    '└─────────┘     └─────────┘',
    'End note.',
  ];
  assert.equal(matchUnfencedDiagramBlock(unicodeDiagram, 0), -1);
  assert.equal(matchUnfencedDiagramBlock(unicodeDiagram, 1), 4);

  const asciiBox = [
    '  +-------+     +--------+',
    '  | 220V  | --> | 5V DC  |',
    '  +-------+     +--------+',
  ];
  assert.equal(matchUnfencedDiagramBlock(asciiBox, 0), 3);
  assert.equal(isBoxDrawingLine(asciiBox[0]), true);

  const dirTree = [
    'src/',
    '├── components/',
    '│   └── TextbookTab.tsx',
    '└── utils/',
  ];
  assert.equal(matchUnfencedDiagramBlock(dirTree, 1), 4);

  // Markdown table must NEVER be classified as an unfenced ASCII diagram
  const mdTable = [
    '| وضعیت مدار | مقاومت | جریان |',
    '| :--- | :--- | :--- |',
    '| مدار باز | بی‌نهایت | صفر |',
  ];
  assert.equal(matchUnfencedDiagramBlock(mdTable, 0), -1);

  assert.equal(isDiagramCodeLanguage('diagram'), true);
  assert.equal(isDiagramCodeLanguage('mermaid'), true);
  assert.equal(isDiagramCodeLanguage('flowchart'), true);
  assert.equal(isDiagramCodeLanguage('circuit'), true);
  assert.equal(isDiagramCodeLanguage('typescript'), false);

  assert.equal(
    parseStandaloneFlowchainDiagram('[220V AC] --> [Adapter] --> [5V DC]'),
    '220V AC -> Adapter -> 5V DC'
  );
  assert.equal(
    parseStandaloneFlowchainDiagram('Battery (3.8V) -> PMIC <-> SoC'),
    'Battery (3.8V) -> PMIC ↔ SoC'
  );
  assert.equal(
    parseStandaloneFlowchainDiagram('- Bullet -> not a standalone diagram'),
    null
  );
  assert.equal(
    parseStandaloneFlowchainDiagram('In physics -> electrons move to positive.'),
    null
  );
});

test('hyphenated section headings and multiline textbook pastes preserve structure, indentation, and newlines', () => {
  assert.deepEqual(splitHeadingLabelAndTitle('۱-۱. ماهیت الکتریسیته؛ همه‌چیز از حرکت بارها شروع می‌شود'), {
    label: '۱.۱',
    title: 'ماهیت الکتریسیته؛ همه‌چیز از حرکت بارها شروع می‌شود',
    tierHint: 2,
  });
  assert.deepEqual(splitHeadingLabelAndTitle('1-2. Four Golden Concepts'), {
    label: '1.2',
    title: 'Four Golden Concepts',
    tierHint: 2,
  });

  const samplePaste = [
    'فصل ۱: مبانی الکترونیک و منطق سیستم‌های دیجیتال',
    '',
    'هدف این فصل: پیش از آنکه حتی یک پیچ از گوشی را باز کنید،',
    'باید بدانید داخل یک گوشی هوشمند دقیقاً چه خبر است.',
    '',
    '۱-۱. ماهیت الکتریسیته؛ همه‌چیز از حرکت بارها شروع می‌شود',
    '',
    '  - دو حقیقت بسیار مهم درباره ولتاژ:',
    '    1.  ولتاژ همیشه نسبی است.',
    '        ادامه توضیح بند اول.',
    '    2.  ولتاژ می‌تواند بدون جریان وجود داشته باشد.',
    '',
    '    ┌────────┐',
    '    │ Input  │',
    '┌───┴────────┴───┐',
    '│   Processor    │',
    '└────────────────┘',
    '',
    '| وضعیت مدار | میزان مقاومت | معنای واقعی |',
    '| :--- | :--- | :--- |',
    '| **۱. سالم** | متعادل | عادی\\! |',
  ].join('\n');

  const chunks = splitMarkdownIntoParagraphs(samplePaste);
  assert.equal(chunks.length, 6);
  assert.equal(chunks[0], 'فصل ۱: مبانی الکترونیک و منطق سیستم‌های دیجیتال');
  assert.ok(chunks[1].includes('\n'));
  assert.equal(chunks[2], '۱-۱. ماهیت الکتریسیته؛ همه‌چیز از حرکت بارها شروع می‌شود');
  assert.ok(chunks[3].includes('    1.  ولتاژ همیشه نسبی است.\n        ادامه توضیح بند اول.'));
  // Leading alignment spaces on the first line of the box-drawing diagram stay intact
  assert.ok(chunks[4].startsWith('    ┌────────┐'));
  assert.ok(chunks[5].startsWith('| وضعیت مدار |'));
});

test('contextual document direction keeps bilingual headings and numbered items consistently aligned in RTL and LTR textbooks', () => {
  const persianDoc = [
    '# فصل ۱ — مبانی الکترونیک',
    'تمام قطعات روی مادربرد موبایل از ترکیب سه گروه ماده ساخته شده‌اند:',
    '1. **رساناها (Conductors):**',
    'موادی که الکترون‌های بیرونی آن‌ها خیلی سست به اتم چسبیده‌اند.',
    '2. **نارساناها یا عایق‌ها (Insulators):**',
    'موادی که اجازه عبور جریان را نمی‌دهند.',
    '3. **نیمه‌رساناها (Semiconductors):**',
    'اینجاست که جادوی دنیای دیجیتال اتفاق می‌افتد.',
  ].join('\n\n');

  const persianDir = detectDocumentDirection(persianDoc);
  assert.equal(persianDir, 'rtl');
  assert.equal(resolveContextualDirection('رساناها (Conductors):', persianDir, { anchorShortLabelsToDocDir: true }), 'rtl');
  assert.equal(resolveContextualDirection('نارساناها یا عایق‌ها (Insulators):', persianDir, { anchorShortLabelsToDocDir: true }), 'rtl');
  assert.equal(resolveContextualDirection('نیمه‌رساناها (Semiconductors):', persianDir, { anchorShortLabelsToDocDir: true }), 'rtl');
  // Even English-first parenthetical labels inside a Persian textbook stay on the RTL rail when Persian or short labels appear
  assert.equal(resolveContextualDirection('Semiconductors (نیمه‌رساناها):', persianDir, { anchorShortLabelsToDocDir: true }), 'rtl');
  assert.equal(resolveContextualDirection('ESD Protection', persianDir, { anchorShortLabelsToDocDir: true }), 'rtl');
  // A full multi-sentence English paragraph inside a Persian document still aligns LTR cleanly
  assert.equal(
    resolveContextualDirection(
      'All integrated circuits and mobile processors are built using doped silicon semiconductors.',
      persianDir
    ),
    'ltr'
  );

  const englishDoc = [
    '# Chapter 1 — Electronics Fundamentals',
    'All smartphone motherboard components are fabricated from three classes of materials:',
    '1. **Conductors (رساناها):**',
    'Materials whose outer electrons move freely.',
    '2. **Insulators (نارساناها یا عایق‌ها):**',
    'Materials that block current flow.',
    '3. **Semiconductors (نیمه‌رساناها):**',
    'Silicon can act as either conductor or insulator.',
  ].join('\n\n');

  const englishDir = detectDocumentDirection(englishDoc);
  assert.equal(englishDir, 'ltr');
  assert.equal(resolveContextualDirection('Conductors (رساناها):', englishDir, { anchorShortLabelsToDocDir: true }), 'ltr');
  assert.equal(resolveContextualDirection('Insulators (نارساناها یا عایق‌ها):', englishDir, { anchorShortLabelsToDocDir: true }), 'ltr');
  assert.equal(resolveContextualDirection('Semiconductors (نیمه‌رساناها):', englishDir, { anchorShortLabelsToDocDir: true }), 'ltr');

  // Pathway layout detection remains unaffected
  assert.equal(detectDominantDirection('ATP -> ADP -> AMP', 'ltr'), 'ltr');
});

test('unifySplitMarkdownCallouts and block/package normalization keep callout titles and bodies unified inside a single card', () => {
  // Case 1: Gemini emitted two separate blockquote runs across a blank line
  const splitQuoteBoxes = [
    '> **نکته طلایی تعمیرکار:**',
    '',
    '> تمام تراشه‌ها، پردازنده‌ها و قطعات هوشمند موبایل از «نیمه‌رساناها» ساخته شده‌اند.',
    '',
    '> [!TIP] **نکته طلایی تعمیرکار:**',
    '',
    '> گرمای بیش از حد باعث سوختن تراشه می‌شود.',
  ].join('\n');

  const unified = unifySplitMarkdownCallouts(splitQuoteBoxes);
  const paragraphs = splitMarkdownIntoParagraphs(unified);
  assert.equal(paragraphs.length, 2);
  assert.equal(
    paragraphs[0],
    '> **نکته طلایی تعمیرکار:**\n>\n> تمام تراشه‌ها، پردازنده‌ها و قطعات هوشمند موبایل از «نیمه‌رساناها» ساخته شده‌اند.'
  );
  assert.equal(
    paragraphs[1],
    '> [!TIP] **نکته طلایی تعمیرکار:**\n>\n> گرمای بیش از حد باعث سوختن تراشه می‌شود.'
  );

  // Case 2: Callout header in `>` separated from an unquoted prose paragraph right below it
  const headerPlusPlainProse = [
    '> [!TIP] **Pro Tip:**',
    '',
    'Always monitor hot-air rework temperature around modern BGA chips.',
    '',
    '## Next Topic',
  ].join('\n');
  const unifiedProse = splitMarkdownIntoParagraphs(headerPlusPlainProse);
  assert.equal(unifiedProse.length, 2);
  assert.equal(
    unifiedProse[0],
    '> [!TIP] **Pro Tip:**\n>\n> Always monitor hot-air rework temperature around modern BGA chips.'
  );
  assert.equal(unifiedProse[1], '## Next Topic');

  // Case 3: Existing split TextbookConvertedBlock array merges via normalizeTextbookHeadingHierarchy
  const normalizedBlocks = normalizeTextbookHeadingHierarchy([
    { id: 'b1', type: 'text', pageNumber: 1, content: '> **نکته طلایی تعمیرکار:**' },
    {
      id: 'b2',
      type: 'text',
      pageNumber: 1,
      content: '> تمام تراشه‌ها و پردازنده‌ها از نیمه‌رسانا ساخته شده‌اند.',
    },
    { id: 'b3', type: 'text', pageNumber: 1, content: '### یک اشاره کوتاه به الکتریسیته ساکن (ESD)' },
  ]);
  assert.equal(normalizedBlocks.length, 2);
  assert.equal(
    normalizedBlocks[0].content,
    '> **نکته طلایی تعمیرکار:**\n>\n> تمام تراشه‌ها و پردازنده‌ها از نیمه‌رسانا ساخته شده‌اند.'
  );

  // Case 4: parseAnalyzedMarkdownWithImageBoxes keeps a split tip header + body as a single text block
  const analyzedBlocks = parseAnalyzedMarkdownWithImageBoxes(
    '> **نکته طلایی تعمیرکار:**\n\n> کنترل حرارت در تعمیرات موبایل حیاتی است.'
  );
  assert.equal(analyzedBlocks.length, 1);
  assert.equal(analyzedBlocks[0].type, 'text');
  assert.ok(analyzedBlocks[0].content?.includes('نکته طلایی تعمیرکار'));
  assert.ok(analyzedBlocks[0].content?.includes('کنترل حرارت در تعمیرات موبایل حیاتی است.'));
});

test('transcribeWithRetry recovers across transient network drops, proxy HTML/502 responses, and offline recovery with health warm-up', async () => {
  const audioBlob = new Blob([new Uint8Array([1, 2, 3, 4, 5, 6])], { type: 'audio/webm' });
  const calls: string[] = [];
  const attemptLogs: Array<{ attempt: number; willRetry: boolean; msg: string }> = [];
  let online = true;
  let waitOnlineCalls = 0;

  let transcribeAttempt = 0;
  const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push(url);
    if (url.startsWith('/api/health?ping=1')) {
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }

    assert.equal(url, '/api/ai/transcribe');
    assert.equal(init?.method, 'POST');
    assert.ok(init?.body instanceof FormData, 'should send fresh FormData on every retry');

    transcribeAttempt += 1;
    if (transcribeAttempt === 1) {
      // Simulate mid-stream network drop & temporarily offline browser
      online = false;
      throw new TypeError('Failed to fetch');
    }
    if (transcribeAttempt === 2) {
      // Simulate proxy 502 Bad Gateway returning an HTML error page
      return new Response('<html><body>502 Bad Gateway</body></html>', {
        status: 502,
        headers: { 'content-type': 'text/html' },
      });
    }
    if (transcribeAttempt === 3) {
      // Simulate proxy returning 200 HTML splash/interrupted response
      return new Response('<html>Bad Proxy</html>', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      });
    }
    return new Response(JSON.stringify({ text: 'Hello recovered voice' }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as unknown as typeof fetch;

  const result = await transcribeWithRetry({
    blob: audioBlob,
    filename: 'chunk-0.webm',
    previousTranscript: 'Prior context',
    retryDelaysMs: [1, 1, 1, 1],
    sleepFn: async () => {},
    isNavigatorOnline: () => online,
    waitForOnlineFn: async () => {
      waitOnlineCalls += 1;
      online = true;
      return true;
    },
    fetchFn: mockFetch,
    onAttemptFailed: (info) => {
      attemptLogs.push({
        attempt: info.attempt,
        willRetry: info.willRetry,
        msg: info.error.message,
      });
    },
  });

  assert.equal(result.text, 'Hello recovered voice');
  assert.equal(waitOnlineCalls, 1, 'should wait for navigator online before retrying when offline');
  assert.equal(attemptLogs.length, 3);
  assert.ok(attemptLogs.every((entry) => entry.willRetry === true));
  const healthPings = calls.filter((c) => c.startsWith('/api/health?ping=1'));
  assert.equal(healthPings.length, 3, 'should warm up HTTP connection via /api/health?ping=1 before each retry');
});

test('transcribeWithRetry fails immediately on permanent API key errors without retrying', async () => {
  const audioBlob = new Blob([new Uint8Array([9, 8, 7])], { type: 'audio/wav' });
  let fetchCalls = 0;

  const mockFetch = (async () => {
    fetchCalls += 1;
    return new Response(JSON.stringify({ error: 'GEMINI_API_KEY is not configured in Settings > Secrets' }), {
      status: 500,
      headers: { 'content-type': 'application/json' },
    });
  }) as unknown as typeof fetch;

  await assert.rejects(
    transcribeWithRetry({
      blob: audioBlob,
      retryDelaysMs: [1, 1, 1],
      sleepFn: async () => {},
      fetchFn: mockFetch,
    }),
    /GEMINI_API_KEY/
  );
  assert.equal(fetchCalls, 1, 'permanent configuration error must fail fast on attempt 1');
});

test('Markdown tables normalize across blank lines, split blocks, blockquotes, smart dashes, and inline math pipes without merging distinct tables', () => {
  // Exact failure pattern from broken Persian textbook table (blank line between every row)
  const brokenTable = [
    'بر اساس همین یک قانون، کل وضعیت‌ها در یکی از چهار حالت زیر قرار می‌گیرد:',
    '',
    '| وضعیت مدار | میزان مقاومت مسیر ($R$) | رفتار جریان ($I$) | وضعیت ولتاژ ($V$) | معنای واقعی در تعمیرات موبایل |',
    '',
    '| :--- | :--- | :--- | :--- | :--- |',
    '',
    '| ۱. مدار سالم (Normal) | مشخص و متعادل | متعادل و کنترل‌شده | ثابت و پایدار | قطعه کارش را انجام می‌دهد. |',
    '',
    '| ۲. مدار باز (Open Circuit) | بی‌نهایت زیاد | صفر | پشت محل قطعی هست | مثل سیم بریده. |',
    '',
    'نکته طلایی تعمیرکار: تمام تراشه‌ها حساس‌اند.',
  ].join('\n');

  const chunks = splitMarkdownIntoParagraphs(brokenTable);
  assert.equal(chunks.length, 3);
  assert.equal(chunks[1].split('\n').length, 4, 'table must remain one contiguous 4-line block');
  assert.ok(isMarkdownTableSeparatorLine(chunks[1].split('\n')[1]));
  assert.equal(chunks[2], 'نکته طلایی تعمیرکار: تمام تراشه‌ها حساس‌اند.');

  // Two distinct tables separated by a blank line must stay two separate tables even when rows inside each had blank lines
  const twoTables = [
    '| Col A | Col B |',
    '',
    '| :--- | :---: |',
    '',
    '| 1 | 2 |',
    '',
    '| Col C | Col D |',
    '',
    '| :--- | ---: |',
    '',
    '| 3 | 4 |',
  ].join('\n');
  const twoChunks = splitMarkdownIntoParagraphs(twoTables);
  assert.equal(twoChunks.length, 2);
  assert.equal(twoChunks[0], '| Col A | Col B |\n| :--- | :---: |\n| 1 | 2 |');
  assert.equal(twoChunks[1], '| Col C | Col D |\n| :--- | ---: |\n| 3 | 4 |');

  // Reunite already-saved row-by-row TextbookConvertedBlock items automatically
  const splitBlocks = normalizeTextbookHeadingHierarchy([
    { id: 'b0', type: 'text', pageNumber: 1, content: '| وضعیت | مقاومت |' },
    { id: 'b1', type: 'text', pageNumber: 1, content: '| :--- | :--- |' },
    { id: 'b2', type: 'text', pageNumber: 1, content: '| سالم | نرمال |' },
    { id: 'b3', type: 'text', pageNumber: 1, content: '| باز | بی‌نهایت |' },
    { id: 'b4', type: 'text', pageNumber: 1, content: '| بعدی | جدول دو |' },
    { id: 'b5', type: 'text', pageNumber: 1, content: '| :--- | :--- |' },
    { id: 'b6', type: 'text', pageNumber: 1, content: '| مقدار | X |' },
  ]);
  assert.equal(splitBlocks.length, 2, 'must reunite into two separate table blocks');
  assert.equal(splitBlocks[0].content, '| وضعیت | مقاومت |\n| :--- | :--- |\n| سالم | نرمال |\n| باز | بی‌نهایت |');
  assert.equal(splitBlocks[1].content, '| بعدی | جدول دو |\n| :--- | :--- |\n| مقدار | X |');

  // Direct mergeSplitTableBlocks also merges when user blurs an edit next to split rows
  const reassembled = mergeSplitTableBlocks([
    { id: 't1', type: 'text', pageNumber: 0, content: '| A | B |' },
    { id: 't2', type: 'text', pageNumber: 0, content: '| --- | --- |' },
    { id: 't3', type: 'text', pageNumber: 0, content: '| 1 | 2 |' },
  ]);
  assert.equal(reassembled.length, 1);

  // Respects smart dashes, math pipes, inline code pipes, escaped pipes, and alignments
  assert.equal(isMarkdownTableSeparatorLine('| :— | :—: | —: |'), true);
  assert.deepEqual(parseMarkdownTableAlignments('| :--- | :---: | ---: |'), ['start', 'center', 'right']);
  assert.deepEqual(
    splitMarkdownTableRow('| $|V|$ | `a | b` | X \\| Y |'),
    ['$|V|$', '`a | b`', 'X | Y']
  );

  // Preserves blank-line tables inside > callouts
  const boxedTable = normalizeMarkdownTables('> [!KEY] مقایسه\n>\n> | A | B |\n>\n> | :--- | :--- |\n>\n> | 1 | 2 |');
  assert.equal(boxedTable, '> [!KEY] مقایسه\n>\n> | A | B |\n> | :--- | :--- |\n> | 1 | 2 |');
});

test('semantic formatting variants distinguish headings and callouts across Persian and English textbooks', () => {
  // Heading classification (# -> hero, ## -> section/summary/quiz, ### -> pillar/aside/topic, #### -> minor)
  assert.equal(classifyHeadingVariant(1, 'فصل ۱ — مبانی الکترونیک'), 'hero');
  assert.equal(classifyHeadingVariant(2, '۱-۱ — ماهیت الکتریسیته'), 'section');
  assert.equal(classifyHeadingVariant(2, '۱-۸. جمع‌بندی طلایی'), 'summary');
  assert.equal(classifyHeadingVariant(2, '۱-۹. ایستگاه گفتگو و خودآزمایی'), 'quiz');
  assert.equal(classifyHeadingVariant(2, 'Chapter Summary & Review'), 'summary');
  assert.equal(classifyHeadingVariant(2, 'Self-Check Quiz & Discussion'), 'quiz');
  assert.equal(classifyHeadingVariant(3, '۱. ولتاژ (Voltage - V)'), 'pillar');
  assert.equal(classifyHeadingVariant(3, 'یک نکته کوچک اما نجات‌بخش درباره جهت جریان:'), 'aside');
  assert.equal(classifyHeadingVariant(3, 'جریان متناوب (AC) در مقابل جریان مستقیم (DC)'), 'topic');
  assert.equal(classifyHeadingVariant(4, 'جزئیات فرعی'), 'minor');

  // Callout auto-classification for untagged & tagged blockquotes
  assert.equal(classifyCalloutVariantFromText('**هدف این فصل:** پیش از آنکه پیچ را باز کنید...'), 'goal');
  assert.equal(classifyCalloutVariantFromText('نکته طلایی تعمیرکار: تمام تراشه‌ها حساس‌اند.'), 'tip');
  assert.equal(classifyCalloutVariantFromText('$$I = \\frac{V}{R}$$'), 'formula');
  assert.equal(classifyCalloutVariantFromText('جمع‌بندی: هر سه کمیت به هم وابسته‌اند.'), 'summary');
  assert.equal(classifyCalloutVariantFromText('### فعالیت ۱ — تشریح قلب گوسفند'), 'activity');
  assert.equal(classifyCalloutVariantFromText('تذکر مهم: هرگز بدون محافظ دست نزنید.'), 'trap');
  assert.equal(classifyCalloutVariantFromText('### واژه‌شناسی — تاجی (Coronary)'), 'vocab');
  assert.equal(classifyCalloutVariantFromText('A quote without any special keyword.'), 'quote');
  assert.equal(classifyCalloutVariantFromText('Anything', 'FORMULA'), 'formula');
  assert.equal(classifyCalloutVariantFromText('Anything', 'GOAL'), 'goal');

  assert.equal(
    classifyBoxGroupVariant(['نکته طلایی تعمیرکار:', 'کنترل حرارت حیاتی است.'], 'quote'),
    'tip'
  );
  assert.equal(classifyBoxGroupVariant(['Plain text'], 'trap'), 'trap');
});

test('computeTextbookBlockHierarchy and Tab/Double-Enter keyboard navigation manage hierarchy cleanly', () => {
  // Cross-block hierarchy scope rail tracking (# -> ## -> ### -> #### and quiz section detection)
  const blocks = [
    { id: 'b0', type: 'text' as const, pageNumber: 1, content: '# فصل ۱ — مبانی الکترونیک' },
    { id: 'b1', type: 'text' as const, pageNumber: 1, content: '## ۱-۱ — ماهیت الکتریسیته' },
    { id: 'b2', type: 'text' as const, pageNumber: 1, content: 'متن زیر بخش ۱-۱.' },
    { id: 'b3', type: 'text' as const, pageNumber: 1, content: '### جریان متناوب (AC)' },
    { id: 'b4', type: 'text' as const, pageNumber: 1, content: '#### نکته زیرمجموعه' },
    { id: 'b5', type: 'text' as const, pageNumber: 1, content: 'متن عمیق‌تر در سطح ۴.' },
    { id: 'b6', type: 'text' as const, pageNumber: 1, content: '## ۱-۹. ایستگاه گفتگو و خودآزمایی' },
    { id: 'b7', type: 'text' as const, pageNumber: 1, content: '۱. سوال اول را تحلیل کنید؟' },
    { id: 'b8', type: 'text' as const, pageNumber: 2, content: '# فصل ۲ — مدارهای قدرت' },
    { id: 'b9', type: 'text' as const, pageNumber: 2, content: 'مقدمه فصل جدید.' },
  ];

  const scopes = computeTextbookBlockHierarchy(blocks);
  assert.deepEqual(scopes[0], { activeTiers: [], isQuizSection: false });
  assert.deepEqual(scopes[1], { activeTiers: [], isQuizSection: false });
  assert.deepEqual(scopes[2], { activeTiers: ['h2'], isQuizSection: false });
  assert.deepEqual(scopes[3], { activeTiers: ['h2'], isQuizSection: false });
  assert.deepEqual(scopes[4], { activeTiers: ['h2', 'h3'], isQuizSection: false });
  assert.deepEqual(scopes[5], { activeTiers: ['h2', 'h3', 'h4'], isQuizSection: false });
  assert.deepEqual(scopes[6], { activeTiers: [], isQuizSection: true });
  assert.deepEqual(scopes[7], { activeTiers: ['h2'], isQuizSection: true });
  assert.deepEqual(scopes[8], { activeTiers: [], isQuizSection: false });
  assert.deepEqual(scopes[9], { activeTiers: [], isQuizSection: false });

  // Tab & Shift+Tab step headings in order (# -> ## -> ### -> ####) and back
  const hTab1 = applyHierarchyTabKey('# عنوان بخش', 5, 5, false);
  assert.equal(hTab1.value, '## عنوان بخش');
  assert.equal(hTab1.selectionStart, 6);
  const hTab2 = applyHierarchyTabKey(hTab1.value, hTab1.selectionStart, hTab1.selectionEnd, false);
  assert.equal(hTab2.value, '### عنوان بخش');
  const hShift = applyHierarchyTabKey(hTab2.value, hTab2.selectionStart, hTab2.selectionEnd, true);
  assert.equal(hShift.value, '## عنوان بخش');

  // Tab indents sub-text 4 spaces and splitMarkdownIntoParagraphs preserves leading 4-space subtext
  const subTab = applyHierarchyTabKey('توضیح زیرمجموعه', 0, 0, false);
  assert.equal(subTab.value, '    توضیح زیرمجموعه');
  const parsedSub = splitMarkdownIntoParagraphs(subTab.value);
  assert.equal(parsedSub[0], '    توضیح زیرمجموعه');

  // Enter #1 inside indented subtext continues indentation; Double Enter breaks out to root
  const enter1 = applyHierarchyEnterKey('    خط اول توضیح', 16, 16);
  assert.ok(enter1);
  assert.equal(enter1.value, '    خط اول توضیح\n    ');
  const enter2 = applyHierarchyEnterKey(enter1.value, enter1.selectionStart, enter1.selectionEnd);
  assert.ok(enter2);
  assert.equal(enter2.value, '    خط اول توضیح\n\n');

  // Double Enter inside nested list item (`    - `) steps out to parent level first, then root
  const nestedListEnter1 = applyHierarchyEnterKey('- آیتم اصلی\n    - زیرآیتم', 25, 25);
  assert.ok(nestedListEnter1);
  assert.equal(nestedListEnter1.value, '- آیتم اصلی\n    - زیرآیتم\n    - ');
  const nestedListOut1 = applyHierarchyEnterKey(
    nestedListEnter1.value,
    nestedListEnter1.selectionStart,
    nestedListEnter1.selectionEnd
  );
  assert.ok(nestedListOut1);
  assert.equal(nestedListOut1.value, '- آیتم اصلی\n    - زیرآیتم\n');

  // Double Enter inside top-level list item (`- `) or quote (`> `) breaks out cleanly
  const quoteEnter1 = applyHierarchyEnterKey('> نکته مهم', 10, 10);
  assert.ok(quoteEnter1);
  assert.equal(quoteEnter1.value, '> نکته مهم\n> ');
  const quoteEnter2 = applyHierarchyEnterKey(
    quoteEnter1.value,
    quoteEnter1.selectionStart,
    quoteEnter1.selectionEnd
  );
  assert.ok(quoteEnter2);
  assert.equal(quoteEnter2.value, '> نکته مهم\n\n');

  // Format-fix round-trip preserves [!GOAL], [!TIP], [!FORMULA], [!SUMMARY], and nested indentation
  let seq = 0;
  const orig = [
    {
      id: 'orig_1',
      type: 'text' as const,
      pageNumber: 1,
      content: 'هدف این فصل: شناخت مدار.\n\n۱. جریان ($I$):\n    توضیح فرعی زیرمجموعه.\n\n$$I = \\frac{V}{R}$$',
    },
  ];
  const { figureMap } = serializeTextbookPackageForFormatFix(orig);
  const formatted = [
    '> [!GOAL] هدف این فصل',
    '> شناخت مدار.',
    '',
    '1. جریان ($I$):',
    '    توضیح فرعی زیرمجموعه.',
    '',
    '> [!FORMULA] قانون اہم',
    '> $$I = \\frac{V}{R}$$',
  ].join('\n');
  const restored = restoreTextbookPackageFromFormatFix(formatted, orig, figureMap, () => `r_${++seq}`);
  assert.ok(restored.some((b) => b.content?.includes('[!GOAL]')));
  assert.ok(restored.some((b) => b.content?.includes('    توضیح فرعی زیرمجموعه.')));
  assert.ok(restored.some((b) => b.content?.includes('[!FORMULA]')));
});

test('classifyTextBlockHeadingMeta and buildHierarchyTree nest continuous section/subsection/minor scopes and match variants', () => {
  assert.deepEqual(
    classifyTextBlockHeadingMeta('# فصل ۱: مبانی الکترونیک'),
    { level: 1, variant: 'hero' }
  );
  assert.deepEqual(
    classifyTextBlockHeadingMeta('## ۱-۴. برق AC در مقابل DC'),
    { level: 2, variant: 'section' }
  );
  assert.deepEqual(
    classifyTextBlockHeadingMeta('### چرا برق DC داخل گوشی باید «تمیز و بدون ریپل» باشد؟'),
    { level: 3, variant: 'aside' }
  );
  assert.deepEqual(
    classifyTextBlockHeadingMeta('### ۱. رسانایی الکتریکی'),
    { level: 3, variant: 'pillar' }
  );
  assert.deepEqual(
    classifyTextBlockHeadingMeta('#### زیرشاخه فنی'),
    { level: 4, variant: 'minor' }
  );
  assert.deepEqual(
    classifyTextBlockHeadingMeta('## جمع‌بندی فصل'),
    { level: 2, variant: 'summary' }
  );
  assert.deepEqual(
    classifyTextBlockHeadingMeta('## خودآزمایی'),
    { level: 2, variant: 'quiz' }
  );
  // Multi-line block or plain prose is never misclassified as a standalone heading
  assert.equal(
    classifyTextBlockHeadingMeta('### تیتر\nمتن پاراگراف'),
    null
  );
  assert.equal(classifyTextBlockHeadingMeta('یک پاراگراف معمولی توضیحی.'), null);

  const sequence = [
    '# فصل ۱: مبانی الکترونیک',
    '## ۱-۴. برق AC در مقابل DC',
    'توضیح مقدماتی بخش اول.',
    '### چرا برق DC داخل گوشی باید «تمیز و بدون ریپل» باشد؟',
    'پاراگراف اول زیر نکته ویژه.',
    'پاراگراف دوم زیر نکته ویژه.',
    '#### تحلیل ریپل',
    'توضیح سطح چهارم.',
    '### مفهوم «زمین (Ground یا GND)»',
    'پاراگراف بخش زمین.',
    '## جمع‌بندی نهایی',
    'نکته پایانی فصل.',
  ];

  const tree = buildHierarchyTree(sequence, classifyTextBlockHeadingMeta);
  assert.equal(tree.length, 3);
  assert.equal(tree[0].kind, 'leaf');
  assert.equal(tree[1].kind, 'group');
  if (tree[1].kind === 'group') {
    assert.equal(tree[1].level, 2);
    assert.equal(tree[1].headingVariant, 'section');
    assert.equal(tree[1].children.length, 3);
    assert.equal(tree[1].children[0].kind, 'leaf');
    assert.equal(tree[1].children[1].kind, 'group');
    if (tree[1].children[1].kind === 'group') {
      assert.equal(tree[1].children[1].level, 3);
      assert.equal(tree[1].children[1].headingVariant, 'aside');
      assert.equal(tree[1].children[1].children.length, 3);
      assert.equal(tree[1].children[1].children[2].kind, 'group');
      if (tree[1].children[1].children[2].kind === 'group') {
        assert.equal(tree[1].children[1].children[2].level, 4);
        assert.equal(tree[1].children[1].children[2].headingVariant, 'minor');
        assert.equal(tree[1].children[1].children[2].children.length, 1);
      }
    }
    assert.equal(tree[1].children[2].kind, 'group');
    if (tree[1].children[2].kind === 'group') {
      assert.equal(tree[1].children[2].level, 3);
      assert.equal(tree[1].children[2].headingVariant, 'topic');
      assert.equal(tree[1].children[2].children.length, 1);
    }
  }
  assert.equal(tree[2].kind, 'group');
  if (tree[2].kind === 'group') {
    assert.equal(tree[2].level, 2);
    assert.equal(tree[2].headingVariant, 'summary');
    assert.equal(tree[2].children.length, 1);
  }
});

test('chatDeletion removes messages and attachments cleanly while keeping compactedCount and context menu bounds accurate', () => {
  const baseMem = {
    ...createEmptyMemory(100),
    compactedCount: 2,
  };
  const msgs: ChatMessage[] = [
    { id: 'm1', role: 'user', content: 'Old question', createdAt: 1 },
    { id: 'm2', role: 'assistant', content: 'Old answer', createdAt: 2 },
    {
      id: 'm3',
      role: 'user',
      content: 'Look at these images',
      createdAt: 3,
      attachments: [
        { id: 'a1', kind: 'image', name: 'img1.png', mimeType: 'image/png', dataUrl: 'data:image/png;base64,AA==' },
        { id: 'a2', kind: 'image', name: 'img2.png', mimeType: 'image/png', dataUrl: 'data:image/png;base64,BB==' },
      ],
    },
    {
      id: 'm4',
      role: 'user',
      content: '',
      createdAt: 4,
      attachments: [
        { id: 'a3', kind: 'image', name: 'only.png', mimeType: 'image/png', dataUrl: 'data:image/png;base64,CC==' },
      ],
    },
  ];

  // Removing a single image from a multi-attachment/text message removes only that attachment
  const delAtt = removeChatMessageAttachmentWithMemory(msgs, baseMem, 'm3', 'a1');
  assert.equal(delAtt.deleted, true);
  assert.equal(delAtt.memoryChanged, false);
  assert.equal(delAtt.messages.length, 4);
  assert.deepEqual(delAtt.messages[2].attachments?.map((a) => a.id), ['a2']);

  // Removing the only attachment on an empty-text message deletes the whole message cleanly
  const delSoleAtt = removeChatMessageAttachmentWithMemory(delAtt.messages, delAtt.memory, 'm4', 'a3');
  assert.equal(delSoleAtt.deleted, true);
  assert.equal(delSoleAtt.messages.length, 3);
  assert.equal(delSoleAtt.memory.compactedCount, 2);

  // Removing an already-compacted message decrements compactedCount so uncompacted active messages don't shift
  const delOld = removeChatMessageWithMemory(delSoleAtt.messages, delSoleAtt.memory, 'm1');
  assert.equal(delOld.deleted, true);
  assert.equal(delOld.memoryChanged, true);
  assert.equal(delOld.memory.compactedCount, 1);
  assert.deepEqual(delOld.messages.map((m) => m.id), ['m2', 'm3']);

  // Removing an uncompacted message leaves compactedCount unchanged
  const delNew = removeChatMessageWithMemory(delOld.messages, delOld.memory, 'm3');
  assert.equal(delNew.deleted, true);
  assert.equal(delNew.memoryChanged, false);
  assert.equal(delNew.memory.compactedCount, 1);
  assert.deepEqual(delNew.messages.map((m) => m.id), ['m2']);

  // Context menu clamping places popup right near pointer and flips/clamps near viewport edges
  assert.deepEqual(clampContextMenuPosition(200, 300, 140, 40, 1280, 800), {
    left: 206,
    top: 306,
  });
  assert.deepEqual(clampContextMenuPosition(1250, 780, 140, 40, 1280, 800), {
    left: 1104,
    top: 734,
  });
  assert.deepEqual(clampContextMenuPosition(2, 2, 140, 40, 1280, 800), {
    left: 8,
    top: 8,
  });
});

test('STT always uses gemini-3.5-flash-lite with ThinkingLevel.LOW and no model fallback', () => {
  assert.equal(GEMINI_STT_MODEL, 'gemini-3.5-flash-lite');
  assert.equal(GEMINI_STT_THINKING_LEVEL, ThinkingLevel.LOW);

  const reqWithoutPrior = buildSttGenerateContentRequest(Buffer.from('audio-bytes'), 'audio/wav');
  assert.equal(reqWithoutPrior.model, 'gemini-3.5-flash-lite');
  assert.equal(reqWithoutPrior.config.thinkingConfig.thinkingLevel, ThinkingLevel.LOW);
  assert.equal(reqWithoutPrior.contents.parts[0].inlineData?.mimeType, 'audio/wav');

  const reqWithPrior = buildSttGenerateContentRequest(
    Buffer.from('next-bytes'),
    'audio/webm;codecs=opus',
    'Previously discussed Krebs cycle.'
  );
  assert.equal(reqWithPrior.model, 'gemini-3.5-flash-lite');
  assert.equal(reqWithPrior.config.thinkingConfig.thinkingLevel, ThinkingLevel.LOW);
  assert.equal(reqWithPrior.contents.parts[0].inlineData?.mimeType, 'audio/webm');
  assert.ok(reqWithPrior.contents.parts[1].text?.includes('Previously discussed Krebs cycle.'));
});

test('textbookDoc keeps connected text, formats/unformats via context menu, enumerates EN/FA lists, and builds unified 2px hierarchy tree', () => {
  let seq = 0;
  const makeId = () => `td_${++seq}`;

  // 1) Blocks <-> unified docNodes round-trip keeps contiguous prose connected cleanly around figures
  const loadedBlocks = [
    { id: 'b1', type: 'text' as const, pageNumber: 1, content: '# Chapter 1\nIntro line 1\nIntro line 2' },
    { id: 'f1', type: 'figure' as const, pageNumber: 1, figureId: 'fig1', caption: 'Heart valve' },
    { id: 'b2', type: 'text' as const, pageNumber: 1, content: '## Section 1.1\n1. First step\n    الف. زیرمجموعه اول\n    ب. زیرمجموعه دوم' },
  ];

  const nodes = blocksToDocNodes(loadedBlocks, makeId);
  assert.equal(nodes.length, 8);
  assert.equal((nodes[0] as TextbookDocLineNode).style, 'h1');
  assert.equal((nodes[1] as TextbookDocLineNode).style, 'normal');
  assert.equal((nodes[2] as TextbookDocLineNode).style, 'normal');
  assert.equal(nodes[3].kind, 'figure');
  assert.equal((nodes[4] as TextbookDocLineNode).style, 'h2');
  assert.equal((nodes[5] as TextbookDocLineNode).style, 'num');
  assert.equal((nodes[6] as TextbookDocLineNode).style, 'alpha_fa');
  assert.equal((nodes[6] as TextbookDocLineNode).indent, 1);

  const reserialized = docNodesToBlocks(nodes, makeId);
  // 2 contiguous text runs separated by 1 figure -> compact block count
  assert.equal(reserialized.length, 3);
  assert.equal(reserialized[1].type, 'figure');

  // 2) Paste inserts multi-line text cleanly as connected lines (not separate boxes)
  let work = blocksToDocNodes(
    [{ id: 'p0', type: 'text' as const, pageNumber: 0, content: 'Start ' }],
    makeId
  );
  const pasted = insertPastedTextIntoDoc(
    work,
    { startLineIdx: 0, startOffset: 6, endLineIdx: 0, endOffset: 6 },
    'line one\nline two\nline three',
    makeId
  );
  assert.equal(pasted.nodes.length, 3);
  assert.equal((pasted.nodes[0] as TextbookDocLineNode).text, 'Start line one');
  assert.equal((pasted.nodes[1] as TextbookDocLineNode).text, 'line two');
  assert.equal((pasted.nodes[2] as TextbookDocLineNode).text, 'line three');

  // 3) Context menu: format phrase out of mid-line prose -> Main Title, format lines -> Persian & English letters, and clear back to Normal text
  const subFormatted = applyDocFormatCommand(
    [{ kind: 'line', id: 'l0', style: 'normal', indent: 0, text: 'In biology Photosynthesis powers plants.' }],
    { startLineIdx: 0, startOffset: 11, endLineIdx: 0, endOffset: 25 },
    'h1',
    makeId
  );
  assert.equal(subFormatted.nodes.length, 3);
  assert.equal((subFormatted.nodes[0] as TextbookDocLineNode).text, 'In biology');
  assert.equal((subFormatted.nodes[1] as TextbookDocLineNode).style, 'h1');
  assert.equal((subFormatted.nodes[1] as TextbookDocLineNode).text, 'Photosynthesis');
  assert.equal((subFormatted.nodes[2] as TextbookDocLineNode).text, 'powers plants.');

  // Unformat heading back to normal ("untitled / clear")
  const clearedTitle = applyDocFormatCommand(
    subFormatted.nodes,
    { startLineIdx: 1, startOffset: 0, endLineIdx: 1, endOffset: 4 },
    'normal',
    makeId
  );
  assert.equal((clearedTitle.nodes[1] as TextbookDocLineNode).style, 'normal');

  // 4) Sequential numbering, Persian Alef/Be/Jim on Enter, Tab indentation, Backspace unformat
  const listStart = applyDocFormatCommand(
    [
      { kind: 'line', id: 'a1', style: 'normal', indent: 0, text: 'مورد اول' },
      { kind: 'line', id: 'a2', style: 'normal', indent: 0, text: 'مورد دوم' },
    ],
    { startLineIdx: 0, startOffset: 0, endLineIdx: 1, endOffset: 8 },
    'alpha_fa',
    makeId
  );
  assert.equal((listStart.nodes[0] as TextbookDocLineNode).marker, 'الف.');
  assert.equal((listStart.nodes[1] as TextbookDocLineNode).marker, 'ب.');

  const entered = applyDocEnter(
    listStart.nodes,
    { startLineIdx: 1, startOffset: 8, endLineIdx: 1, endOffset: 8 },
    makeId
  );
  assert.equal(entered.nodes.length, 3);
  assert.equal((entered.nodes[2] as TextbookDocLineNode).marker, 'ج.');

  // Double-Enter on empty item exits list cleanly
  const exited = applyDocEnter(
    entered.nodes,
    { startLineIdx: 2, startOffset: 0, endLineIdx: 2, endOffset: 0 },
    makeId
  );
  assert.equal((exited.nodes[2] as TextbookDocLineNode).style, 'normal');

  // Whole-doc plain text copy (Ctrl+A -> Ctrl+C) preserves markers & clean lines across titles and lists
  const copiedAll = serializeDocRangeToPlainText(listStart.nodes, {
    startLineIdx: 0,
    startOffset: 0,
    endLineIdx: 1,
    endOffset: 8,
  });
  assert.equal(copiedAll, 'الف. مورد اول\nب. مورد دوم');

  // 5) Hierarchy tier coloring: h1 = Blue, h2 = Purple, same idea/depth = same color, nested sub-levels = distinct colors
  assert.equal(getHierarchyTierTheme('h1', 0).tierKey, 'h1-blue');
  assert.equal(getHierarchyTierTheme('h2', 0).tierKey, 'h2-purple');
  assert.equal(getHierarchyTierTheme('num', 0).tierKey, 'num-sky');
  assert.notEqual(
    getHierarchyTierTheme('num', 0).tierKey,
    getHierarchyTierTheme('alpha_en', 1).tierKey
  );
  assert.equal(
    getHierarchyTierTheme('alpha_fa', 1).tierKey,
    getHierarchyTierTheme('alpha_en', 1).tierKey
  );

  // Visual tree nests nested sub-items beneath numbered parent 1.
  const nestedNodes = applyDocTab(
    [
      { kind: 'line', id: 'n1', style: 'h1', indent: 0, text: 'Chapter' },
      { kind: 'line', id: 'n2', style: 'h2', indent: 0, text: 'Part' },
      { kind: 'line', id: 'n3', style: 'num', indent: 0, marker: '1.', text: 'Primary' },
      { kind: 'line', id: 'n4', style: 'alpha_en', indent: 0, marker: 'a.', text: 'Child' },
    ],
    { startLineIdx: 3, startOffset: 0, endLineIdx: 3, endOffset: 5 },
    false
  ).nodes;

  const tree = buildDocVisualTree(nestedNodes);
  assert.equal(tree.length, 1);
  assert.equal(tree[0].kind, 'group');
  if (tree[0].kind === 'group') {
    assert.equal(tree[0].tier.tierKey, 'h1-blue');
    const sub = tree[0].children[0];
    assert.equal(sub.kind, 'group');
    if (sub.kind === 'group') {
      assert.equal(sub.tier.tierKey, 'h2-purple');
      const numGroup = sub.children[0];
      assert.equal(numGroup.kind, 'group');
      if (numGroup.kind === 'group') {
        assert.equal(numGroup.tier.tierKey, 'num-sky');
        assert.equal(numGroup.children.length, 1);
      }
    }
  }

  // Backspace at offset 0 unformats cleanly
  const unformatted = applyDocBackspace(
    nestedNodes,
    { startLineIdx: 2, startOffset: 0, endLineIdx: 2, endOffset: 0 },
    makeId
  );
  assert.ok(unformatted);
  assert.equal((unformatted.nodes[2] as TextbookDocLineNode).style, 'normal');
});

test('unwrapSoftWrappedMarkdownLines, unprefixed heading promotion, flat sub-bullet nesting, and [!GOAL] + bold round-trip', () => {
  let seq = 0;
  const makeId = () => `fx_${++seq}`;

  // 1) Soft-wrapped mid-sentence lines join cleanly without collapsing real structural breaks or short test lines
  const softWrapped = [
    'فصل ۴: شناخت اجزای برد و اصول نقشه‌خوانی',
    'هدف این فصل: مرز واقعی میان یک «تعویض‌کار» و یک «تعمیرکار متخصص» دقیقاً از همین',
    'فصل شروع می‌شود. در این فصل، ساختار چندطبقه مادربرد را می‌شکافیم.',
    '۴-۱. کالبدشکافی مادربرد (PCB): شهر چندطبقه زیر میکروسکوپ',
    'اجزای ساختاری یک مادربرد موبایل',
    '1. لایه‌های مسی و عایق (Copper Layers): در دل یک برد که ضخامتی کمتر از یک میلی‌متر دارد.',
    '2. چاهک‌های ارتباطی یا ویا (Vias): چطور یک خط برق از طبقه اول (رو) به طبقه پنجم می‌رود؟',
    '- ویای سراسری (Through-hole Via): از روی برد تا پشت برد سوراخ شده است.',
    '- ویای کور و مدفون (Blind & Buried Via): از روی برد فقط تا یک لایه میانی می‌رود.',
    '3. لاک محافظ روی برد (Solder Mask) و چاپ راهنما (Silkscreen): همان رنگ سبز، آبی',
    'یا مشکی روی برد، یک لاک عایق حرارتی و الکتریکی است.',
  ].join('\n');

  const unwrapped = unwrapSoftWrappedMarkdownLines(softWrapped);
  assert.ok(
    unwrapped.includes('دقیقاً از همین فصل شروع می‌شود.'),
    'Expected soft-wrapped callout lines to join into connected prose'
  );
  assert.ok(
    unwrapped.includes('همان رنگ سبز، آبی یا مشکی روی برد، یک لاک عایق حرارتی و الکتریکی است.'),
    'Expected soft-wrapped numbered list item to join cleanly'
  );

  // 2) Unprefixed headings and callouts automatically promote to hierarchical tiers
  const normalized = normalizeMarkdownHeadingHierarchy(unwrapped);
  const normLines = normalized.split('\n');
  assert.equal(normLines[0], '# فصل ۴ — شناخت اجزای برد و اصول نقشه‌خوانی');
  assert.ok(normLines[1].startsWith('> [!GOAL] هدف این فصل:'));
  assert.equal(normLines[2], '## ۴.۱ — کالبدشکافی مادربرد (PCB): شهر چندطبقه زیر میکروسکوپ');
  assert.equal(normLines[3], '### اجزای ساختاری یک مادربرد موبایل');

  // 3) blocksToDocNodes strips [!GOAL], parses inline **bold** cleanly, and auto-nests sub-bullets under 2.
  const boldAndNormalized = normalized.replace('لایه‌های مسی و عایق', '**لایه‌های مسی و عایق**');
  const nodes = blocksToDocNodes(
    [{ id: 'blk1', type: 'text', pageNumber: 0, content: boldAndNormalized }],
    makeId
  );

  const lineNodes = nodes.filter((n): n is TextbookDocLineNode => n.kind === 'line');
  assert.equal(lineNodes[0].style, 'h1');
  assert.equal(lineNodes[1].style, 'quote');
  assert.equal(lineNodes[1].boxVariant, 'goal');
  assert.equal(lineNodes[1].text.includes('[!GOAL]'), false);
  assert.equal(getCalloutTheme(lineNodes[1].boxVariant).variant, 'goal');

  const num1 = lineNodes.find((l) => l.style === 'num' && l.marker === '1.');
  assert.ok(num1);
  assert.equal(num1.text.includes('**'), false);
  assert.deepEqual(num1.boldRanges, [[0, 'لایه‌های مسی و عایق'.length]]);

  const nestedVias = lineNodes.filter((l) => l.style === 'bullet');
  assert.equal(nestedVias.length, 2);
  assert.equal(nestedVias[0].indent, 1);
  assert.equal(nestedVias[1].indent, 1);

  // Visual tree nests sub-bullets inside parent 2.'s downward rail and groups callout lines cleanly
  const visual = buildDocVisualTree(nodes);
  assert.equal(visual.length, 1);
  assert.equal(visual[0].kind, 'group'); // h1 group
  if (visual[0].kind === 'group') {
    const goalCallout = visual[0].children.find((c) => c.kind === 'callout');
    assert.ok(goalCallout);
    if (goalCallout?.kind === 'callout') {
      assert.equal(goalCallout.boxVariant, 'goal');
    }
  }

  // Re-serialization preserves both [!GOAL] and **bold** and 4-space nested bullets
  const serializedBack = docNodesToBlocks(nodes, makeId)[0]?.content || '';
  assert.ok(serializedBack.includes('> [!GOAL] '));
  assert.ok(serializedBack.includes('**لایه‌های مسی و عایق**'));
  assert.ok(serializedBack.includes('    - ویای سراسری'));
});

test('uniform layer headings (لایه ۱/۲/۳), dotted 3.3 sections, prose-bridged nested bullets, الف/ب scope, and Markdown tables/escapes', () => {
  let seq = 0;
  const makeId = () => `fx2_${++seq}`;

  const rawDoc = [
    '۳-۳. پروتکل عیب‌یابی',
    'لایه ۱: پوسته بیرونی و اسکلت میانی (Chassis & Housing)',
    '- فریم یا شاسی میانی (Mid-frame): ستون فقرات گوشی است.',
    'لایه ۲: چسب‌ها، فوم‌ها و سیستم آب‌بندی (Adhesives & Sealing)',
    'برخلاف گوشی‌های قدیمی، گوشی‌های مدرن به مهندسی چسب متکی هستند:',
    '- چسب‌های پیرامونی ضدآب',
    'لایه ۳: ماژول‌های جداشونده و رابط‌ها (Modular Assemblies)',
    'بخش‌هایی که مستقیماً به بدنه وصل می‌شوند:',
    '- ماژول نمایشگر',
    'یک باز کردنِ تمیز، چهار مرحله قانونمند دارد:',
    '1. چک‌لیست پیش از اولین ابزار (Pre-Teardown)',
    '- تست اولیه: پیش از باز کردن تست کنید.',
    '- خارج کردن خشاب سیم‌کارت: این قانون شماره صفر است.',
    'در گوشی‌های ورود از پشت یا فریم‌باز، اگر فراموش کنید خشاب گیر می‌کند.',
    '2. بررسی اتصالات داخلی',
    '',
    '| معیار مقایسه | فلسفه طراحی اپل | فلسفه طراحی اندروید |',
    '| :--- | :--- | :--- |',
    '| **ساختار پیچ‌ها** | تفاوت زیاد در طول پیچ‌ها (خطر آسیب پیچ بلند\\!) | طول‌های یکسان‌تر |',
    '',
    'الف. مورد مستقل اول',
    'ب. مورد مستقل دوم',
  ].join('\n');

  const normalized = normalizeMarkdownHeadingHierarchy(rawDoc);
  const normLines = normalized.split('\n');

  // Dotted section numbering instead of hyphenated ۳-۳
  assert.equal(normLines[0], '## ۳.۳ — پروتکل عیب‌یابی');
  // ALL parallel لایه ۱ / لایه ۲ / لایه ۳ consistently promote to ###
  assert.ok(normLines.includes('### لایه ۱ — پوسته بیرونی و اسکلت میانی (Chassis & Housing)'));
  assert.ok(normLines.includes('### لایه ۲ — چسب‌ها، فوم‌ها و سیستم آب‌بندی (Adhesives & Sealing)'));
  assert.ok(normLines.includes('### لایه ۳ — ماژول‌های جداشونده و رابط‌ها (Modular Assemblies)'));

  const nodes = blocksToDocNodes(
    [{ id: 'b_all', type: 'text', pageNumber: 0, content: normalized }],
    makeId
  );
  const lines = nodes.filter((n): n is TextbookDocLineNode => n.kind === 'line');

  // Verify لایه ۱, لایه ۲, لایه ۳ are all identical style 'h3'
  const layerHeadings = lines.filter((l) => l.text.startsWith('لایه '));
  assert.equal(layerHeadings.length, 3);
  assert.ok(layerHeadings.every((l) => l.style === 'h3'));

  // Bullets AND intervening explanatory prose between `1.` and `2.` nest inside `1.`
  const testInitial = lines.find((l) => l.text.startsWith('تست اولیه'));
  const simTray = lines.find((l) => l.text.startsWith('خارج کردن خشاب'));
  const interpNote = lines.find((l) => l.text.startsWith('در گوشی‌های ورود از پشت'));
  const step2 = lines.find((l) => l.style === 'num' && l.text.startsWith('بررسی اتصالات داخلی'));
  assert.equal(testInitial?.indent, 1);
  assert.equal(simTray?.indent, 1);
  assert.equal(interpNote?.indent, 1);
  assert.equal(step2?.indent, 0);

  // Stray root-level الف/ب without enclosing parent number convert to numbered items
  const rootAlpha1 = lines.find((l) => l.text === 'مورد مستقل اول');
  const rootAlpha2 = lines.find((l) => l.text === 'مورد مستقل دوم');
  assert.equal(rootAlpha1?.style, 'num');
  assert.equal(rootAlpha2?.style, 'num');

  // Visual tree groups Markdown table cleanly without raw `| :--- |` dashes & unescapes `\!`
  const visualTree = buildDocVisualTree(nodes);
  const findTable = (items: typeof visualTree): Extract<(typeof visualTree)[number], { kind: 'table' }> | null => {
    for (const item of items) {
      if (item.kind === 'table') return item;
      if (item.kind === 'group') {
        const inner = findTable(item.children);
        if (inner) return inner;
      }
    }
    return null;
  };
  const tableNode = findTable(visualTree);
  assert.ok(tableNode, 'Expected Markdown table to group cleanly into visual table node');
  assert.equal(tableNode.headers.length, 3);
  assert.equal(tableNode.headers[0].text, 'معیار مقایسه');
  assert.equal(tableNode.rows.length, 1);
  assert.equal(tableNode.rows[0].cells[0].text, 'ساختار پیچ‌ها');
  assert.deepEqual(tableNode.rows[0].cells[0].boldRanges, [[0, 'ساختار پیچ‌ها'.length]]);
  assert.ok(tableNode.rows[0].cells[1].text.includes('پیچ بلند!)'));
  assert.equal(tableNode.rows[0].cells[1].text.includes('\\!'), false);

  // Plain-text whole-doc copy omits raw separator dashes and formats table rows tab-separated
  const plainCopy = serializeDocRangeToPlainText(nodes);
  assert.equal(plainCopy.includes(':---'), false);
  assert.ok(plainCopy.includes('معیار مقایسه\tفلسفه طراحی اپل\tفلسفه طراحی اندروید'));
});

test('mid-parenthesis unwrapping, parenthetical non-heading guard, unified [!GOAL] box, and nested prose/colon/alpha_fa hierarchy under numbers', () => {
  let seq = 0;
  const makeId = () => `fx3_${++seq}`;

  const rawDoc = [
    '# فصل ۳ — کالبدشکافی گوشی و اصول مونتاژ',
    '',
    '> [!GOAL] هدف این فصل: آشنایی با ساختار مکانیکی گوشی و ابزارهای صحیح باز و بسته کردن.',
    '',
    'در این فصل یاد می‌گیرید چطور بدون آسیب به فلت‌ها و شاسی، گوشی را باز کنید و مجدداً ببندید.',
    '',
    '## ۳.۱ — مراحل ایمن باز کردن گوشی',
    '- تست حسی دکمه‌های پاور و ولوم (آیا صدای کلیک نرم و طبیعی دارند یا زیر قاب',
    'گیر کرده‌اند؟)',
    '- کاردک پلاستیکی را با زاویه کم (تقریباً موازی با سطح گوشی، زیر ۱۵ درجه)',
    'و با سرعت یکنواخت و آرام بکشید.',
    '',
    '1. نمایشگر و شاسی',
    '- بررسی نشتی نور در لبه‌ها',
    '2. برد فرعی پایین و فلت رابط',
    'بسیاری از گوشی‌های مدرن به دلیل باریک بودن از یک برد فرعی در پایین استفاده می‌کنند.',
    '3. ماژول دوربین و شیشه محافظ لنز',
    'عدسی دوربین و سطح سنسور داخل آن دارای پوشش‌های نوری فوق‌حساسی هستند.',
    '• خط‌قرمز مطلق: هرگز به لنز برهنه دوربین دست نزنید.',
    '4. هنر مونتاژ و بستن نهایی',
    'تعمیر وقتی تمام می‌شود که مشتری نفهمد گوشی قبلاً باز شده است:',
    '• تمام بقایای چسب قبلی باید کاملاً پاک شود.',
    '• کلیه محافظ‌های فلزی و تمام پیچ‌ها در جای دقیق خود بسته شوند.',
    '',
    '## ۳.۲ — جمع‌بندی و پرسش‌ها',
    '4. چرا در گوشی‌های امروزی، پاره کردن فلت سنسور تشخیص چهره مشکل را حل نمی‌کند؟',
    '(مفهوم جفت‌سازی قطعات)',
    '5. پنل تولید تصویر (LCD یا OLED) + فلت تصویر و آی‌سی درایور:',
    'الف. تعویض کامل ماژول در برابر تعویض گلس روی صفحه',
    'ب. فلسفه «تعویض کامل ماژول» در برابر «بازسازی نمایشگر (گلس‌زدایی)»',
    'وقتی گوشی مشتری زمین می‌خورد و شیشه روی صفحه عنکبوتی می‌شود، اگر پنل سالم باشد فقط گلس تعویض می‌شود.',
    '',
    'مثل همیشه، اگر درباره هر بخش از فصل سوم سؤال یا نکته‌ای دارید بپرسید.',
  ].join('\n');

  const normalized = normalizeMarkdownHeadingHierarchy(rawDoc);

  // 1) Mid-parenthesis and closing-paren mid-sentence wraps join cleanly and NEVER become ###
  assert.ok(
    normalized.includes('(آیا صدای کلیک نرم و طبیعی دارند یا زیر قاب گیر کرده‌اند؟)')
  );
  assert.equal(normalized.includes('### گیر کرده‌اند'), false);
  assert.ok(
    normalized.includes('(تقریباً موازی با سطح گوشی، زیر ۱۵ درجه) و با سرعت یکنواخت و آرام بکشید.')
  );

  // 2) Parenthetical note never promotes to ###
  assert.equal(normalized.includes('### (مفهوم جفت‌سازی قطعات)'), false);

  const nodes = blocksToDocNodes(
    [{ id: 'b_reg', type: 'text', pageNumber: 0, content: normalized }],
    makeId
  );
  const lines = nodes.filter((n): n is TextbookDocLineNode => n.kind === 'line');

  // 3) Both paragraphs of [!GOAL] stay inside ONE unified goal callout card
  const goalQuotes = lines.filter((l) => l.style === 'quote' && l.boxVariant === 'goal');
  assert.ok(
    goalQuotes.some((l) => l.text.includes('آشنایی با ساختار مکانیکی گوشی')) &&
      goalQuotes.some((l) => l.text.includes('در این فصل یاد می‌گیرید چطور بدون آسیب')),
    'Expected multi-paragraph chapter goal to remain unified inside one [!GOAL] card'
  );

  // 4) All child prose, colon lead-ins, final-step bullets, and parenthetical hints nest under parent numbers
  const subBoardProse = lines.find((l) => l.text.startsWith('بسیاری از گوشی‌های مدرن'));
  const cameraProse = lines.find((l) => l.text.startsWith('عدسی دوربین و سطح سنسور'));
  const cameraBullet = lines.find((l) => l.text.startsWith('خط‌قرمز مطلق'));
  const finalColonIntro = lines.find((l) => l.text.startsWith('تعمیر وقتی تمام می‌شود'));
  const finalBullet1 = lines.find((l) => l.text.startsWith('تمام بقایای چسب قبلی'));
  const pairingHint = lines.find((l) => l.text === '(مفهوم جفت‌سازی قطعات)');
  const alphaSub1 = lines.find((l) => l.text.startsWith('تعویض کامل ماژول'));
  const alphaSub2 = lines.find((l) => l.text.startsWith('فلسفه «تعویض کامل ماژول»'));
  const alphaProse = lines.find((l) => l.text.startsWith('وقتی گوشی مشتری زمین می‌خورد'));
  const closingOutro = lines.find((l) => l.text.startsWith('مثل همیشه، اگر درباره هر بخش'));

  assert.equal(subBoardProse?.indent, 1);
  assert.equal(cameraProse?.indent, 1);
  assert.equal(cameraBullet?.indent, 1);
  assert.equal(finalColonIntro?.indent, 1);
  assert.equal(finalBullet1?.indent, 1);
  assert.equal(pairingHint?.style, 'normal');
  assert.equal(pairingHint?.indent, 1);
  assert.equal(alphaSub1?.style, 'alpha_fa');
  assert.equal(alphaSub1?.marker, 'الف.');
  assert.equal(alphaSub1?.indent, 1);
  assert.equal(alphaSub2?.style, 'alpha_fa');
  assert.equal(alphaSub2?.marker, 'ب.');
  assert.equal(alphaSub2?.indent, 1);
  assert.ok((alphaProse?.indent ?? 0) >= 1, 'Prose under ب. must stay nested inside parent rail');
  assert.equal(closingOutro?.indent, 0, 'Chapter closing remark must remain at root indent 0');

  // 5) Visual tree builds 1 unified goal callout (not split into quote + loose text)
  const tree = buildDocVisualTree(nodes);
  assert.equal(tree.length, 1);
  if (tree[0].kind === 'group') {
    const goalCallouts = tree[0].children.filter(
      (c) => c.kind === 'callout' && c.boxVariant === 'goal'
    );
    assert.equal(goalCallouts.length, 1);
  }

  // 6) Unprefixed multi-paragraph goal intro also unifies completely inside one [!GOAL] box
  const unprefixedGoalDoc = [
    'فصل ۴: شناخت اجزای برد',
    '',
    'هدف این فصل: مرز واقعی میان یک تعویض‌کار و یک تعمیرکار متخصص از همین فصل شروع می‌شود.',
    '',
    'در این فصل ساختار چندطبقه مادربرد را گام‌به‌گام بررسی می‌کنیم.',
    '',
    '۴-۱. کالبدشکافی مادربرد',
  ].join('\n');
  const normUnprefixed = normalizeMarkdownHeadingHierarchy(unprefixedGoalDoc);
  const unprefixedNodes = blocksToDocNodes(
    [{ id: 'b_ug', type: 'text', pageNumber: 0, content: normUnprefixed }],
    makeId
  );
  const unprefixedTree = buildDocVisualTree(unprefixedNodes);
  assert.equal(unprefixedTree.length, 1);
  if (unprefixedTree[0].kind === 'group') {
    const ugCallouts = unprefixedTree[0].children.filter(
      (c) => c.kind === 'callout' && c.boxVariant === 'goal'
    );
    assert.equal(ugCallouts.length, 1);
    if (ugCallouts[0]?.kind === 'callout') {
      assert.ok(ugCallouts[0].lines.some((l) => l.node.text.includes('مرز واقعی میان یک تعویض‌کار')));
      assert.ok(ugCallouts[0].lines.some((l) => l.node.text.includes('در این فصل ساختار چندطبقه')));
    }
  }

  // 7) Orphan ب. items WITHOUT any preceding الف. never render as `[ب]`
  const orphanBaDoc = [
    '4. صفحه را به آرامی بلند کنید تا به پشت صفحه برسید.',
    '    ب. مورد تکی داخل شماره بدون الف',
    'ب. مقایسه نظم مهندسی و ساختار داخلی دو اکوسیستم',
    '',
    '| معیار | اپل | اندروید |',
    '| :--- | :--- | :--- |',
    '| پیچ | دقیق | ساده |',
  ].join('\n');
  const orphanNodes = blocksToDocNodes(
    [{ id: 'b_ob', type: 'text', pageNumber: 0, content: orphanBaDoc }],
    makeId
  );
  const orphanLines = orphanNodes.filter((n): n is TextbookDocLineNode => n.kind === 'line');
  assert.equal(
    orphanLines.some((l) => l.style === 'alpha_fa'),
    false,
    'Expected no alpha_fa (ب) items when no الف starts the sub-list'
  );
  const innerOrphan = orphanLines.find((l) => l.text.startsWith('مورد تکی داخل شماره'));
  const outerOrphan = orphanLines.find((l) => l.text.startsWith('مقایسه نظم مهندسی'));
  assert.equal(innerOrphan?.style, 'bullet');
  assert.equal(innerOrphan?.indent, 1);
  assert.equal(outerOrphan?.style, 'bullet');
  assert.equal(outerOrphan?.indent, 0);
});

test('colon-bullet nested sub-lists, wrapped callouts, mid-sentence blank breaks, inline parenthetical مثال, and English-starting RTL lines', () => {
  let seq = 0;
  const makeId = () => `fx4_${++seq}`;

  // 1) English-starting technical terminology lines in a Persian textbook stay RTL
  const rtlLines = [
    'PP (در نقشه‌های اپل): مخفف Positive Power (تغذیه مثبت).',
    'PP1V8_S2 یعنی یک خط برق مثبت با ولتاژ ۱.۸ ولت.',
    'VBAT / VPH_PWR / VSYS / VREG (در نقشه‌های اندروید؛ کوالکام، مدیاتک، سامسونگ):',
    'VBAT: ولتاژ مستقیم باتری.',
    'VPH_PWR یا VSYS: (همان معادل) ولتاژ اصلی سیستم؛ شاهرگی که همه بخش‌های اصلی تغذیه از آن آب می‌خورند.',
    'VREG_L... یا VREG_S...: خروجی‌های تنظیم‌شده از آی‌سی تغذیه.',
    '_L یا _N یا # یا خط تیره بالای کلمه (Active-Low): این علامت یعنی این فرمان در حالت برعکس کار می‌کند.',
    'EN (Enable): پایه «روشن شو!» — تا زمانی که پردازنده روی این پایه فرمان فعال‌سازی نفرستد، کار نمی‌کند.',
    'RST (Reset): فرمان راه‌اندازی مجدد قطعه.',
    'CLK (Clock): همان خط پالس ساعتِ همگام‌کننده.',
    'INT (Interrupt): خط «خبر فوری!» — وقتی انگشتتان به تاچ می‌خورد پیام می‌دهد.',
    'DET (Detect): خط تشخیص حضور (مثل تشخیص جا رفتن سیم‌کارت).',
  ];
  for (const sample of rtlLines) {
    assert.equal(
      resolveContextualDirection(sample, 'rtl', { anchorShortLabelsToDocDir: true }),
      'rtl',
      `Expected RTL direction for: ${sample}`
    );
  }

  // 2) Soft wraps & accidental blank breaks in list items, callouts, and (مثل ...؛\nمثال: ...).
  const wrappedSnippet = [
    '4. نقشه‌های تعاملی ردیابی مسیر و بیت‌مپ (Interactive Bitmap): نسل مدرن ابزارهای نقشه‌خوانی در نرم‌افزارهای تعمیراتی! روی عکس واقعی برد کلیک می‌کنید و نرم‌افزار با رنگ کردن پایه‌ها، دقیقاً نشان می‌دهد آن پایه زیر برد به کدام',
    '',
    'قطعات و کدام پایه‌های آی‌سی‌های دیگر وصل است، و حتی مقادیر مرجع سلامت خط را',
    '',
    'برای مقایسه در اختیارتان می‌گذارد.',
    '',
    '> [!TIP] نکته طلایی تعمیرکار',
    '> ابزارهای تعاملی و بیت‌مپ سرعت کار را بسیار بالا می‌برند،',
    '> اما جای شماتیک را نمی‌گیرند! بیت‌مپ به شما می‌گوید «پایه A به پایه B',
    '> وصل است»،',
    '> اما فقط شماتیک به شما می‌گوید «این خط چند ولت دارد، خط داده',
    '> است یا برق، چه',
    '> مقاومت رویش است و اصلاً کارش چیست!» تعمیرکار واقعی هر دو را با',
    '> هم استفاده',
    '> می‌کند.',
    '',
    '- قطعه در حالت موازی (Parallel): یک سرش به خط اصلی وصل است و سر دیگرش با نماد سه خط افقی کوچک به زمین (GND) وصل شده است (مثل یک خروجی فرعی به فاضلاب؛',
    'مثال: خازن‌های صافی، دیودهای حفاظتی).',
  ].join('\n');

  const unwrapped = unwrapSoftWrappedMarkdownLines(wrappedSnippet);
  assert.ok(
    unwrapped.includes('به کدام قطعات و کدام پایه‌های آی‌سی‌های دیگر وصل است، و حتی مقادیر مرجع سلامت خط را برای مقایسه در اختیارتان می‌گذارد.')
  );
  assert.ok(
    unwrapped.includes('> ابزارهای تعاملی و بیت‌مپ سرعت کار را بسیار بالا می‌برند، اما جای شماتیک را نمی‌گیرند! بیت‌مپ به شما می‌گوید «پایه A به پایه B وصل است»، اما فقط شماتیک به شما می‌گوید «این خط چند ولت دارد، خط داده است یا برق، چه مقاومت رویش است و اصلاً کارش چیست!» تعمیرکار واقعی هر دو را با هم استفاده می‌کند.')
  );
  assert.ok(
    unwrapped.includes('(مثل یک خروجی فرعی به فاضلاب؛ مثال: خازن‌های صافی، دیودهای حفاظتی).')
  );

  // 3) Paste keeps unified [!TIP] box variant across all quote lines and keeps bullet parenthetical intact
  const emptyDoc: TextbookDocLineNode[] = [
    { kind: 'line', id: 'start_0', style: 'normal', indent: 0, text: '' },
  ];
  const pasted = insertPastedTextIntoDoc(
    emptyDoc,
    { startLineIdx: 0, startOffset: 0, endLineIdx: 0, endOffset: 0 },
    wrappedSnippet,
    makeId
  );
  const pastedTree = buildDocVisualTree(pasted.nodes);
  const tipCallouts = pastedTree.filter((n) => n.kind === 'callout');
  assert.equal(tipCallouts.length, 1, 'Expected one unified TIP callout after paste');
  if (tipCallouts[0]?.kind === 'callout') {
    assert.equal(tipCallouts[0].boxVariant, 'tip');
    assert.equal(tipCallouts[0].lines.length, 2);
  }
  const parallelBullets = pasted.nodes.filter(
    (n): n is TextbookDocLineNode =>
      n.kind === 'line' && n.text.includes('قطعه در حالت موازی')
  );
  assert.equal(parallelBullets.length, 1);
  assert.ok(parallelBullets[0].text.includes('مثال: خازن‌های صافی، دیودهای حفاظتی).'));

  // 4) Colon-ending bullet owns 1., 2. sub-items at deeper indent (for both 2/4-space and flat inputs)
  for (const variantDoc of [
    [
      '1. خازن (Capacitor) — مخزن انرژی لحظه‌ای',
      '  - قطبیت: خازن‌های سرامیکی غیرقطبی هستند.',
      '  - مأموریت روی برد: دو نقش کاملاً متفاوت دارند:',
      '    1. خازن صافی و ذخیره لحظه‌ای (Bypass / Decoupling): بین خط مثبت و زمین قرار می‌گیرند.',
      '    2. خازن کوپلاژ (Coupling): به شکل سری در مسیر سیگنال می‌نشینند.',
      '  - الگوی خرابی: خازن‌های سرامیکی مستعد اتصال کوتاه هستند.',
      '2. سلف یا سیم‌پیچ (Inductor / Coil)',
    ].join('\n'),
    [
      '1. خازن (Capacitor) — مخزن انرژی لحظه‌ای',
      '- قطبیت: خازن‌های سرامیکی غیرقطبی هستند.',
      '- مأموریت روی برد: دو نقش کاملاً متفاوت دارند:',
      '1. خازن صافی و ذخیره لحظه‌ای (Bypass / Decoupling): بین خط مثبت و زمین قرار می‌گیرند.',
      '2. خازن کوپلاژ (Coupling): به شکل سری در مسیر سیگنال می‌نشینند.',
      '- الگوی خرابی: خازن‌های سرامیکی مستعد اتصال کوتاه هستند.',
      '2. سلف یا سیم‌پیچ (Inductor / Coil)',
    ].join('\n'),
  ]) {
    const docNodes = blocksToDocNodes(
      [{ id: 'b_nest', type: 'text', pageNumber: 0, content: variantDoc }],
      makeId
    );
    const lines = docNodes.filter((n): n is TextbookDocLineNode => n.kind === 'line');
    const cap = lines.find((l) => l.text.startsWith('خازن (Capacitor)'));
    const mission = lines.find((l) => l.text.startsWith('مأموریت روی برد'));
    const bypass = lines.find((l) => l.text.startsWith('خازن صافی'));
    const coupling = lines.find((l) => l.text.startsWith('خازن کوپلاژ'));
    const failure = lines.find((l) => l.text.startsWith('الگوی خرابی'));
    const inductor = lines.find((l) => l.text.startsWith('سلف یا سیم‌پیچ'));

    assert.equal(cap?.indent, 0);
    assert.equal(cap?.marker, '1.');
    assert.equal(mission?.style, 'bullet');
    assert.equal(mission?.indent, 1);
    assert.equal(bypass?.style, 'num');
    assert.equal(bypass?.marker, '1.');
    assert.equal(bypass?.indent, 2);
    assert.equal(coupling?.style, 'num');
    assert.equal(coupling?.marker, '2.');
    assert.equal(coupling?.indent, 2);
    assert.equal(failure?.style, 'bullet');
    assert.equal(failure?.indent, 1);
    assert.equal(inductor?.style, 'num');
    assert.equal(inductor?.marker, '2.');
    assert.equal(inductor?.indent, 0);

    const tree = buildDocVisualTree(docNodes);
    const capGroup = tree.find((g) => g.kind === 'group' && g.parent.id === cap?.id);
    assert.ok(capGroup && capGroup.kind === 'group');
    if (capGroup?.kind === 'group') {
      const missionGroup = capGroup.children.find(
        (c) => c.kind === 'group' && c.parent.id === mission?.id
      );
      assert.ok(
        missionGroup && missionGroup.kind === 'group' && missionGroup.children.length === 2,
        'Expected yellow/amber bullet مأموریت روی برد to enclose 1. and 2. and emit downward rail'
      );
    }
  }
});




