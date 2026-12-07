import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertCircle,
  Clock,
  Database,
  Layers,
  Loader2,
  Maximize2,
  RefreshCw,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type { ChatMemory, ChatMessage, MemoryPack } from '../types/talk';
import {
  ACTIVE_WINDOW_MAX_MESSAGES,
  analyzeActiveWindow,
  COMPACTION_TRIGGER_TOKENS,
  estimateMessageTokens,
  estimateTokens,
  getRollingPacks,
  getStage2Packs,
  getStage3Packs,
  normalizeSingleParagraphMemory,
  sanitizeConsolidatedMemory,
  STAGE1_SLOTS,
  STAGE2_SLOTS,
  STAGE3_SLOTS,
} from '../utils/memoryEngine';
import { formatRelativeTime } from '../utils/formatters';
import { RichInlineText } from './RichMessage';

interface MemoryPanelProps {
  memory: ChatMemory;
  messages: ChatMessage[];
  isCompacting: boolean;
  isConsolidating: boolean;
  onCompactNow: () => void;
  onConsolidateNow: (targetStage?: 2 | 3) => void;
  onClearConsolidated: () => void;
  onDeletePack: (packId: string) => void;
}

type ActiveMemoryModal =
  | { kind: 'active' }
  | { kind: 'waiting' }
  | { kind: 'consolidated' }
  | { kind: 'pack'; packId: string }
  | null;

function getStagePackageColorClass(stage: 1 | 2 | 3, slotIdx: number): string {
  if (stage === 2) {
    if (slotIdx === 0) {
      return 'bg-indigo-600 text-white border-indigo-700 dark:bg-indigo-500 dark:border-indigo-400';
    }
    if (slotIdx <= 2) {
      return 'bg-indigo-500/80 text-white border-indigo-600 dark:bg-indigo-600/80 dark:border-indigo-500';
    }
    if (slotIdx === 3) {
      return 'bg-indigo-200 text-indigo-950 border-indigo-300 dark:bg-indigo-900/80 dark:text-indigo-100 dark:border-indigo-700';
    }
    return 'bg-slate-200 text-slate-800 border-slate-300 dark:bg-slate-800 dark:text-slate-200 dark:border-slate-700';
  }
  if (stage === 3) {
    if (slotIdx === 0) {
      return 'bg-teal-600 text-white border-teal-700 dark:bg-teal-500 dark:border-teal-400';
    }
    if (slotIdx <= 2) {
      return 'bg-teal-500/80 text-white border-teal-600 dark:bg-teal-600/80 dark:border-teal-500';
    }
    if (slotIdx === 3) {
      return 'bg-teal-200 text-teal-950 border-teal-300 dark:bg-teal-900/80 dark:text-teal-100 dark:border-teal-700';
    }
    return 'bg-slate-200 text-slate-800 border-slate-300 dark:bg-slate-800 dark:text-slate-200 dark:border-slate-700';
  }
  if (slotIdx === 0) {
    return 'bg-sky-600 text-white border-sky-700 dark:bg-sky-500 dark:border-sky-400';
  }
  if (slotIdx <= 2) {
    return 'bg-sky-500/80 text-white border-sky-600 dark:bg-sky-600/80 dark:border-sky-500';
  }
  if (slotIdx === 3) {
    return 'bg-sky-200 text-sky-950 border-sky-300 dark:bg-sky-900/80 dark:text-sky-100 dark:border-sky-700';
  }
  return 'bg-slate-200 text-slate-800 border-slate-300 dark:bg-slate-800 dark:text-slate-200 dark:border-slate-700';
}

function getPackDisplayText(pack: MemoryPack): string {
  if (pack.stage && pack.stage >= 2) {
    const cleaned = sanitizeConsolidatedMemory(pack.summary);
    if (cleaned) return cleaned;
  }
  const fromSummary = normalizeSingleParagraphMemory(pack.summary);
  if (fromSummary) return fromSummary;
  if (Array.isArray(pack.bullets) && pack.bullets.length > 0) {
    return normalizeSingleParagraphMemory(pack.bullets.join(' '));
  }
  return '';
}

export function MemoryPanel({
  memory,
  messages,
  isCompacting,
  isConsolidating,
  onCompactNow,
  onConsolidateNow,
  onClearConsolidated,
  onDeletePack,
}: MemoryPanelProps) {
  const [openModal, setOpenModal] = useState<ActiveMemoryModal>(null);

  const analysis = analyzeActiveWindow(messages, memory.compactedCount);
  const stage1Packs = getRollingPacks(memory.packs);
  const stage2Packs = getStage2Packs(memory.packs);
  const stage3Packs = getStage3Packs(memory.packs);
  const consolidatedText = sanitizeConsolidatedMemory(memory.condensedArchive || '');
  const consolidatedTokens = estimateTokens(consolidatedText);

  const selectedPackId = openModal?.kind === 'pack' ? openModal.packId : null;
  const selectedStage1Idx = selectedPackId
    ? stage1Packs.findIndex((p) => p.id === selectedPackId)
    : -1;
  const selectedStage2Idx = selectedPackId
    ? stage2Packs.findIndex((p) => p.id === selectedPackId)
    : -1;
  const selectedStage3Idx = selectedPackId
    ? stage3Packs.findIndex((p) => p.id === selectedPackId)
    : -1;

  const selectedPack: MemoryPack | null =
    selectedStage1Idx >= 0
      ? stage1Packs[selectedStage1Idx]
      : selectedStage2Idx >= 0
        ? stage2Packs[selectedStage2Idx]
        : selectedStage3Idx >= 0
          ? stage3Packs[selectedStage3Idx]
          : null;

  const selectedStageNumber: 1 | 2 | 3 =
    selectedStage3Idx >= 0 ? 3 : selectedStage2Idx >= 0 ? 2 : 1;
  const selectedPackageIndex =
    selectedStage3Idx >= 0
      ? selectedStage3Idx
      : selectedStage2Idx >= 0
        ? selectedStage2Idx
        : selectedStage1Idx;

  const progressTokens = Math.min(COMPACTION_TRIGGER_TOKENS, analysis.uncompactedOutsideTokens);
  const progressPct = Math.round((progressTokens / COMPACTION_TRIGGER_TOKENS) * 100);

  useEffect(() => {
    if (!openModal) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpenModal(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [openModal]);

  const stageConfigs: Array<{
    stage: 1 | 2 | 3;
    title: string;
    subtitle: string;
    limit: number;
    packs: MemoryPack[];
    ringClass: string;
    canReanalyze: boolean;
    onReanalyze?: () => void;
    extraHeader?: React.ReactNode;
  }> = [
    {
      stage: 1,
      title: 'Stage 1',
      subtitle: `Packs at ${COMPACTION_TRIGGER_TOKENS.toLocaleString()} tokens (P1 newest → P${STAGE1_SLOTS} oldest); all ${STAGE1_SLOTS} move to Stage 2 when full.`,
      limit: STAGE1_SLOTS,
      packs: stage1Packs,
      ringClass: 'ring-sky-500',
      canReanalyze: false,
    },
    {
      stage: 2,
      title: 'Stage 2',
      subtitle: `Re-analyzes ${STAGE1_SLOTS} Stage 1 packages into 1 package (P1 newest → P${STAGE2_SLOTS} oldest); all ${STAGE2_SLOTS} move to Stage 3 when full.`,
      limit: STAGE2_SLOTS,
      packs: stage2Packs,
      ringClass: 'ring-indigo-500',
      canReanalyze: stage1Packs.length > 0,
      onReanalyze: () => onConsolidateNow(2),
      extraHeader: consolidatedText ? (
        <button
          type="button"
          onClick={() => setOpenModal({ kind: 'consolidated' })}
          aria-haspopup="dialog"
          aria-label="Open Legacy Consolidated Archive"
          className="px-2 py-1 rounded-md border border-slate-200 dark:border-slate-700 text-[11px] font-medium text-slate-600 dark:text-slate-300 hover:text-sky-600 dark:hover:text-sky-400 hover:border-sky-300 dark:hover:border-sky-700 inline-flex items-center gap-1 transition-colors"
        >
          <Maximize2 className="w-3 h-3" />
          <span>Archive ({consolidatedTokens.toLocaleString()}t)</span>
        </button>
      ) : null,
    },
    {
      stage: 3,
      title: 'Stage 3',
      subtitle: `Re-analyzes ${STAGE2_SLOTS} Stage 2 packages into 1 package (P1 newest → P${STAGE3_SLOTS} oldest).`,
      limit: STAGE3_SLOTS,
      packs: stage3Packs,
      ringClass: 'ring-teal-500',
      canReanalyze: stage2Packs.length > 0,
      onReanalyze: () => onConsolidateNow(3),
    },
  ];

  return (
    <div className="doc-scroll flex-1 min-h-0 overflow-y-auto bg-slate-50 dark:bg-slate-950 px-4 sm:px-5 pt-4 pb-5">
      <div className="max-w-4xl mx-auto space-y-4">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Database className="w-4 h-4 text-sky-600 dark:text-sky-400" />
            <div>
              <h1 className="font-display text-lg font-semibold text-slate-900 dark:text-slate-100">
                Memory Inspector
              </h1>
              <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                {memory.compactedCount} packed msgs · {memory.compactedTokens.toLocaleString()} tok
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={isCompacting || isConsolidating || analysis.uncompactedTotalCount === 0}
            onClick={onCompactNow}
            className="px-3.5 py-2 rounded-lg text-xs font-medium bg-sky-600 hover:bg-sky-700 disabled:opacity-50 text-white inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
          >
            {isCompacting ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>Packing…</span>
              </>
            ) : memory.lastError ? (
              <>
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Retry pack</span>
              </>
            ) : (
              <span>Pack now</span>
            )}
          </button>
        </div>

        {memory.lastError ? (
          <div className="rounded-xl border border-red-200 dark:border-red-900/60 px-4 py-3 flex items-start gap-2 text-xs text-red-700 dark:text-red-400 bg-red-50/70 dark:bg-red-950/20">
            <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
            <span>{memory.lastError}</span>
          </div>
        ) : null}

        {/* Card 1: Active Messages */}
        <button
          type="button"
          onClick={() => setOpenModal({ kind: 'active' })}
          aria-haspopup="dialog"
          className="w-full text-left rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 flex items-center justify-between gap-3 hover:border-sky-300 dark:hover:border-sky-700 hover:bg-slate-50/70 dark:hover:bg-slate-800/40 transition-colors group"
        >
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <Layers className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400 shrink-0" />
              <span className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
                Active Messages
              </span>
              <span className="px-1.5 py-0.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 text-[10px] font-medium text-slate-600 dark:text-slate-300">
                Excluded · Verbatim
              </span>
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Last {ACTIVE_WINDOW_MAX_MESSAGES} messages (5 you, 5 aling) stay untouched and are subtracted before waiting to pack.
            </p>
          </div>
          <div className="flex items-center gap-2.5 shrink-0">
            <div className="text-right tabular-nums">
              <div className="text-xs font-medium text-slate-800 dark:text-slate-200">
                {analysis.activeWindow.length} / {ACTIVE_WINDOW_MAX_MESSAGES} msgs
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                {analysis.activeTokens.toLocaleString()} tok
              </div>
            </div>
            <Maximize2 className="w-3.5 h-3.5 text-slate-400 group-hover:text-sky-600 dark:group-hover:text-sky-400 transition-colors" />
          </div>
        </button>

        {/* Card 2: Waiting to Pack */}
        <button
          type="button"
          onClick={() => setOpenModal({ kind: 'waiting' })}
          aria-haspopup="dialog"
          className="w-full text-left rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-2.5 hover:border-amber-300 dark:hover:border-amber-700 hover:bg-slate-50/70 dark:hover:bg-slate-800/40 transition-colors group"
        >
          <div className="flex items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 min-w-0">
              <Clock className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
              <span className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                Waiting to Pack
              </span>
              <span className="text-xs text-slate-500 dark:text-slate-400 tabular-nums whitespace-nowrap">
                · {analysis.uncompactedOutsideTokens.toLocaleString()} /{' '}
                {COMPACTION_TRIGGER_TOKENS.toLocaleString()} tok ({progressPct}%)
              </span>
            </div>
            <div className="flex items-center gap-2.5 shrink-0">
              <span className="text-xs font-medium text-slate-800 dark:text-slate-200 tabular-nums">
                {analysis.uncompactedOutsideWindow.length} msg
                {analysis.uncompactedOutsideWindow.length === 1 ? '' : 's'}
              </span>
              <Maximize2 className="w-3.5 h-3.5 text-slate-400 group-hover:text-amber-600 dark:group-hover:text-amber-400 transition-colors" />
            </div>
          </div>

          <div className="h-1.5 w-full rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
            <div
              className="h-full bg-sky-600 dark:bg-sky-500 transition-all duration-200"
              style={{ width: `${progressPct}%` }}
            />
          </div>

          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            {analysis.uncompactedOutsideWindow.length > 0
              ? `${analysis.uncompactedOutsideWindow.length} older msg${analysis.uncompactedOutsideWindow.length === 1 ? '' : 's'} queued — packs into Stage 1 P1 at ${COMPACTION_TRIGGER_TOKENS.toLocaleString()} tok and clears.`
              : `Empty — older messages beyond the last ${ACTIVE_WINDOW_MAX_MESSAGES} accumulate here until ${COMPACTION_TRIGGER_TOKENS.toLocaleString()} tok.`}
          </p>
        </button>

        {/* Cards 3, 4, 5: Stage 1, Stage 2, Stage 3 (Uniform 1x5 Package Layout) */}
        {stageConfigs.map(
          ({
            stage,
            title,
            subtitle,
            limit,
            packs,
            ringClass,
            canReanalyze,
            onReanalyze,
            extraHeader,
          }) => (
            <section
              key={stage}
              aria-label={`${title} packages`}
              className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
                    {title}
                  </h2>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    {subtitle}
                  </p>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  {extraHeader}
                  {canReanalyze && onReanalyze ? (
                    <button
                      type="button"
                      disabled={isConsolidating || isCompacting}
                      onClick={onReanalyze}
                      className="px-2 py-1 rounded-md border border-slate-200 dark:border-slate-700 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 inline-flex items-center gap-1 transition-colors"
                    >
                      {isConsolidating ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      ) : (
                        <Sparkles className="w-3 h-3" />
                      )}
                      <span>Pack to {title}</span>
                    </button>
                  ) : null}
                  <span className="text-xs text-slate-500 dark:text-slate-400 tabular-nums whitespace-nowrap">
                    {packs.length} / {limit} packages
                  </span>
                </div>
              </div>

              <div className="grid grid-cols-5 gap-2">
                {Array.from({ length: limit }, (_, slotIdx) => {
                  const pack = packs[slotIdx];
                  const packageLabel = `P${slotIdx + 1}`;
                  if (!pack) {
                    return (
                      <div
                        key={packageLabel}
                        className="h-12 rounded-md border border-dashed border-slate-300 dark:border-slate-700 flex items-center justify-center text-xs text-slate-400 dark:text-slate-600 font-mono"
                      >
                        {packageLabel}
                      </div>
                    );
                  }
                  const isSelected = selectedPackId === pack.id;
                  const colorClass = getStagePackageColorClass(stage, slotIdx);
                  return (
                    <button
                      key={pack.id}
                      type="button"
                      onClick={() => setOpenModal({ kind: 'pack', packId: pack.id })}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        if (selectedPackId === pack.id) setOpenModal(null);
                        onDeletePack(pack.id);
                      }}
                      aria-label={`Open ${title} Package ${packageLabel} (${pack.tokenCount} tokens)`}
                      title={`${title} ${packageLabel} (${pack.tokenCount} tok) — click to open, right-click to delete`}
                      className={`h-12 rounded-md border flex flex-col items-center justify-center text-xs font-mono transition-transform hover:scale-[1.02] ${colorClass} ${
                        isSelected ? `ring-2 ring-offset-1 ${ringClass} dark:ring-offset-slate-900` : ''
                      }`}
                    >
                      <span className="font-semibold">{packageLabel}</span>
                      <span className="text-[10px] opacity-85 tabular-nums">{pack.tokenCount}t</span>
                    </button>
                  );
                })}
              </div>
            </section>
          )
        )}
      </div>

      {/* 1. Separate 95% Popup: Active Messages ONLY */}
      {openModal?.kind === 'active' && typeof document !== 'undefined'
        ? createPortal(
            <div
              className="fixed inset-0 z-[60] flex items-center justify-center p-2 sm:p-4 bg-slate-950/55 backdrop-blur-[1px]"
              onClick={() => setOpenModal(null)}
            >
              <div
                role="dialog"
                aria-modal="true"
                aria-labelledby="active-messages-dialog-title"
                onClick={(e) => e.stopPropagation()}
                className="w-[95vw] h-[95vh] rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl flex flex-col overflow-hidden"
              >
                <div className="px-4 sm:px-6 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3 shrink-0">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Layers className="w-4 h-4 text-sky-600 dark:text-sky-400 shrink-0" />
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <h2
                          id="active-messages-dialog-title"
                          className="font-display text-sm sm:text-base font-semibold text-slate-900 dark:text-slate-100 truncate"
                        >
                          Active Messages
                        </h2>
                        <span className="px-1.5 py-0.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 text-[10px] font-medium text-slate-600 dark:text-slate-300 shrink-0">
                          Excluded · Verbatim
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums truncate">
                        {analysis.activeWindow.length} / {ACTIVE_WINDOW_MAX_MESSAGES} messages ·{' '}
                        {analysis.activeTokens.toLocaleString()} tok · Always kept untouched as-is (5 you, 5 aling)
                      </p>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => setOpenModal(null)}
                    aria-label="Close active messages popup"
                    className="h-8 w-8 inline-flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                <div className="doc-scroll flex-1 min-h-0 overflow-y-auto p-4 sm:p-6 bg-slate-50/50 dark:bg-slate-950/40">
                  <div className="max-w-4xl mx-auto space-y-2.5">
                    {analysis.activeWindow.length === 0 ? (
                      <p className="text-xs text-slate-500 dark:text-slate-400 py-12 text-center rounded-xl border border-dashed border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
                        No messages in the active window yet.
                      </p>
                    ) : (
                      analysis.activeWindow.map((msg, idx) => (
                        <div
                          key={msg.id}
                          className="p-3.5 sm:p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-xs sm:text-[13px] space-y-1.5"
                        >
                          <div className="flex items-center justify-between text-slate-500 dark:text-slate-400">
                            <span className="font-semibold text-slate-800 dark:text-slate-200">
                              #{idx + 1} · {msg.role === 'user' ? 'Student' : 'aling'}
                            </span>
                            <span className="tabular-nums">
                              {estimateMessageTokens(msg).toLocaleString()} tok ·{' '}
                              {formatRelativeTime(msg.createdAt)}
                            </span>
                          </div>
                          <p
                            dir="auto"
                            className="bidi-plaintext text-slate-700 dark:text-slate-300 whitespace-pre-wrap break-words leading-relaxed"
                          >
                            {msg.content}
                          </p>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </div>
            </div>,
            document.body
          )
        : null}

      {/* 2. Separate 95% Popup: Waiting to Pack ONLY */}
      {openModal?.kind === 'waiting' && typeof document !== 'undefined'
        ? createPortal(
            <div
              className="fixed inset-0 z-[60] flex items-center justify-center p-2 sm:p-4 bg-slate-950/55 backdrop-blur-[1px]"
              onClick={() => setOpenModal(null)}
            >
              <div
                role="dialog"
                aria-modal="true"
                aria-labelledby="waiting-to-pack-dialog-title"
                onClick={(e) => e.stopPropagation()}
                className="w-[95vw] h-[95vh] rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl flex flex-col overflow-hidden"
              >
                <div className="px-4 sm:px-6 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3 shrink-0">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Clock className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
                    <div className="min-w-0">
                      <h2
                        id="waiting-to-pack-dialog-title"
                        className="font-display text-sm sm:text-base font-semibold text-slate-900 dark:text-slate-100 truncate"
                      >
                        Waiting to Pack
                      </h2>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums truncate">
                        {analysis.uncompactedOutsideWindow.length} msgs ·{' '}
                        {analysis.uncompactedOutsideTokens.toLocaleString()} /{' '}
                        {COMPACTION_TRIGGER_TOKENS.toLocaleString()} tok ({progressPct}%) · Packs into Stage 1 P1 when threshold passes, then clears
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      disabled={isCompacting || isConsolidating || analysis.uncompactedTotalCount === 0}
                      onClick={onCompactNow}
                      className="px-3 py-1.5 rounded-lg text-xs font-medium bg-sky-600 hover:bg-sky-700 disabled:opacity-50 text-white inline-flex items-center gap-1.5 transition-colors"
                    >
                      {isCompacting ? (
                        <>
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          <span>Packing…</span>
                        </>
                      ) : (
                        <span>Pack now</span>
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => setOpenModal(null)}
                      aria-label="Close waiting to pack popup"
                      className="h-8 w-8 inline-flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                <div className="px-4 sm:px-6 py-2.5 border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 shrink-0">
                  <div className="h-1.5 w-full rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                    <div
                      className="h-full bg-sky-600 dark:bg-sky-500 transition-all duration-200"
                      style={{ width: `${progressPct}%` }}
                    />
                  </div>
                </div>

                <div className="doc-scroll flex-1 min-h-0 overflow-y-auto p-4 sm:p-6 bg-slate-50/50 dark:bg-slate-950/40">
                  <div className="max-w-4xl mx-auto space-y-2.5">
                    {analysis.uncompactedOutsideWindow.length === 0 ? (
                      <p className="text-xs text-slate-500 dark:text-slate-400 py-12 text-center rounded-xl border border-dashed border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
                        Waiting queue is empty — once older messages accumulate beyond the last {ACTIVE_WINDOW_MAX_MESSAGES}, they queue here until passing{' '}
                        {COMPACTION_TRIGGER_TOKENS.toLocaleString()} tok.
                      </p>
                    ) : (
                      analysis.uncompactedOutsideWindow.map((msg, idx) => (
                        <div
                          key={msg.id}
                          className="p-3.5 sm:p-4 rounded-xl border border-amber-200/80 dark:border-amber-900/50 bg-white dark:bg-slate-900 text-xs sm:text-[13px] space-y-1.5"
                        >
                          <div className="flex items-center justify-between text-slate-500 dark:text-slate-400">
                            <span className="font-semibold text-slate-800 dark:text-slate-200">
                              #{idx + 1} · {msg.role === 'user' ? 'Student' : 'aling'}
                            </span>
                            <span className="tabular-nums">
                              {estimateMessageTokens(msg).toLocaleString()} tok ·{' '}
                              {formatRelativeTime(msg.createdAt)}
                            </span>
                          </div>
                          <p
                            dir="auto"
                            className="bidi-plaintext text-slate-700 dark:text-slate-300 whitespace-pre-wrap break-words leading-relaxed"
                          >
                            {msg.content}
                          </p>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </div>
            </div>,
            document.body
          )
        : null}

      {/* 3. Separate 95% Popup: Legacy Consolidated Archive (if present) */}
      {openModal?.kind === 'consolidated' && typeof document !== 'undefined'
        ? createPortal(
            <div
              className="fixed inset-0 z-[60] flex items-center justify-center p-2 sm:p-4 bg-slate-950/55 backdrop-blur-[1px]"
              onClick={() => setOpenModal(null)}
            >
              <div
                role="dialog"
                aria-modal="true"
                aria-labelledby="big-picture-memory-dialog-title"
                onClick={(e) => e.stopPropagation()}
                className="w-[95vw] h-[95vh] rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl flex flex-col overflow-hidden"
              >
                <div className="px-4 sm:px-6 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3 shrink-0">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Database className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
                    <div className="min-w-0">
                      <h2
                        id="big-picture-memory-dialog-title"
                        className="font-display text-sm sm:text-base font-semibold text-slate-900 dark:text-slate-100 truncate"
                      >
                        Prior Archive
                      </h2>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums truncate">
                        {consolidatedText ? `${consolidatedTokens.toLocaleString()} tok` : 'Empty'}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {consolidatedText ? (
                      <button
                        type="button"
                        onClick={() => {
                          onClearConsolidated();
                          setOpenModal(null);
                        }}
                        aria-label="Clear Prior Archive"
                        className="h-8 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-red-600 dark:hover:text-red-400 hover:border-red-300 dark:hover:border-red-800 inline-flex items-center gap-1.5 transition-colors"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Clear</span>
                      </button>
                    ) : null}
                    <button
                      type="button"
                      onClick={() => setOpenModal(null)}
                      aria-label="Close archive popup"
                      className="h-8 w-8 inline-flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                <div className="doc-scroll flex-1 min-h-0 overflow-y-auto p-5 sm:p-8 bg-slate-50/50 dark:bg-slate-950/40">
                  <div className="max-w-4xl mx-auto">
                    {consolidatedText ? (
                      <div className="p-5 sm:p-6 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
                        <div
                          dir="auto"
                          className="bidi-plaintext text-[15px] sm:text-base text-slate-800 dark:text-slate-200 whitespace-pre-wrap leading-relaxed"
                        >
                          <RichInlineText text={consolidatedText} />
                        </div>
                      </div>
                    ) : (
                      <p className="text-xs text-slate-500 dark:text-slate-400 py-12 text-center rounded-xl border border-dashed border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
                        No prior archive present.
                      </p>
                    )}
                  </div>
                </div>
              </div>
            </div>,
            document.body
          )
        : null}

      {/* 4. Package Inspector 95% Popup (Stage 1 / Stage 2 / Stage 3 P1..P5) */}
      {selectedPack && typeof document !== 'undefined'
        ? createPortal(
            <div
              className="fixed inset-0 z-[60] flex items-center justify-center p-2 sm:p-4 bg-slate-950/55 backdrop-blur-[1px]"
              onClick={() => setOpenModal(null)}
            >
              <div
                role="dialog"
                aria-modal="true"
                aria-labelledby="memory-pack-dialog-title"
                onClick={(e) => e.stopPropagation()}
                className="w-[95vw] h-[95vh] rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl flex flex-col overflow-hidden"
              >
                <div className="px-4 sm:px-6 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3 shrink-0">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Database
                      className={`w-4 h-4 shrink-0 ${
                        selectedStageNumber === 3
                          ? 'text-teal-600 dark:text-teal-400'
                          : selectedStageNumber === 2
                            ? 'text-indigo-600 dark:text-indigo-400'
                            : 'text-sky-600 dark:text-sky-400'
                      }`}
                    />
                    <h2
                      id="memory-pack-dialog-title"
                      className="font-display text-sm sm:text-base font-semibold text-slate-900 dark:text-slate-100 truncate"
                    >
                      {`Stage ${selectedStageNumber} · Package P${selectedPackageIndex + 1}${
                        selectedPackageIndex === 0 ? ' (Newest)' : ''
                      }`}
                    </h2>
                    <span className="text-xs text-slate-500 dark:text-slate-400 tabular-nums shrink-0">
                      {selectedPack.tokenCount.toLocaleString()} tok
                    </span>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        const id = selectedPack.id;
                        setOpenModal(null);
                        onDeletePack(id);
                      }}
                      aria-label={`Delete Stage ${selectedStageNumber} P${selectedPackageIndex + 1}`}
                      className="h-8 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-red-600 dark:hover:text-red-400 hover:border-red-300 dark:hover:border-red-800 inline-flex items-center gap-1.5 transition-colors"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Delete</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setOpenModal(null)}
                      aria-label="Close package popup"
                      className="h-8 w-8 inline-flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                <div className="doc-scroll flex-1 min-h-0 overflow-y-auto p-5 sm:p-8 bg-slate-50/50 dark:bg-slate-950/40">
                  <div className="max-w-4xl mx-auto space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
                      <span className="font-medium">
                        {selectedStageNumber === 3
                          ? 'Stage 3 Package (Re-analyzed from 5 Stage 2 Packages)'
                          : selectedStageNumber === 2
                            ? 'Stage 2 Package (Re-analyzed from 5 Stage 1 Packages)'
                            : 'Stage 1 Package (Single-Paragraph Semantic Memory)'}
                      </span>
                      <span className="tabular-nums">
                        {selectedPack.sourceRange
                          ? `Msgs ${selectedPack.sourceRange[0] + 1}–${selectedPack.sourceRange[1]} · `
                          : ''}
                        {formatRelativeTime(selectedPack.createdAt)}
                      </span>
                    </div>

                    <div className="p-5 sm:p-6 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
                      <div
                        dir="auto"
                        className={`bidi-plaintext text-[15px] sm:text-base text-slate-800 dark:text-slate-200 leading-relaxed ${
                          selectedStageNumber >= 2 ? 'whitespace-pre-wrap' : ''
                        }`}
                      >
                        <RichInlineText text={getPackDisplayText(selectedPack)} />
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>,
            document.body
          )
        : null}
    </div>
  );
}
