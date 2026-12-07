import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  detectIsTouchViewport,
  getStopRecordingPrompt,
} from '../utils/voiceWave';
import { BOT_PALETTES, type BotPalette } from '../utils/loginBotStage';
import { CuteCubeBot, type GazeViewportTarget } from './CuteCubeBot';

const PALETTE_STORAGE_KEY = 'talk_chat_bot_palette_v1';

function fnv1aHash(str: string): number {
  let hash = 2166136261;
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function resolveBotPaletteForChat(chatId: string): BotPalette {
  const key = chatId || 'default_chat';
  const baseIdx = fnv1aHash(key) % BOT_PALETTES.length;
  if (typeof window === 'undefined') {
    return BOT_PALETTES[baseIdx];
  }

  try {
    const raw = window.localStorage.getItem(PALETTE_STORAGE_KEY);
    const parsed: { map?: Record<string, number>; lastIdx?: number } = raw
      ? JSON.parse(raw)
      : {};
    const map = parsed.map && typeof parsed.map === 'object' ? { ...parsed.map } : {};
    if (typeof map[key] === 'number' && BOT_PALETTES[map[key]]) {
      return BOT_PALETTES[map[key]];
    }

    let chosenIdx = baseIdx;
    if (typeof parsed.lastIdx === 'number' && chosenIdx === parsed.lastIdx) {
      chosenIdx = (chosenIdx + 1) % BOT_PALETTES.length;
    }

    const entries = Object.entries(map);
    if (entries.length > 180) {
      for (const [oldKey] of entries.slice(0, entries.length - 180)) {
        delete map[oldKey];
      }
    }
    map[key] = chosenIdx;
    window.localStorage.setItem(
      PALETTE_STORAGE_KEY,
      JSON.stringify({ map, lastIdx: chosenIdx })
    );
    return BOT_PALETTES[chosenIdx];
  } catch {
    return BOT_PALETTES[baseIdx];
  }
}

/**
 * Measures the exact viewport (x, y) pixel center of the current caret inside a <textarea>,
 * along with the textarea's live bounding box so gaze normalizes accurately across narrow and wide panes.
 */
function measureTextareaCaretViewport(
  textarea: HTMLTextAreaElement
): { x: number; y: number; boxRect: DOMRect } | null {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return null;
  }
  const rect = textarea.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;

  const computed = window.getComputedStyle(textarea);
  const mirror = document.createElement('div');
  const style = mirror.style;

  style.position = 'fixed';
  style.top = '-9999px';
  style.left = '-9999px';
  style.visibility = 'hidden';
  style.pointerEvents = 'none';
  style.whiteSpace = 'pre-wrap';
  style.overflow = 'hidden';

  const copiedProps = [
    'boxSizing',
    'width',
    'paddingTop',
    'paddingRight',
    'paddingBottom',
    'paddingLeft',
    'borderTopWidth',
    'borderRightWidth',
    'borderBottomWidth',
    'borderLeftWidth',
    'fontFamily',
    'fontSize',
    'fontWeight',
    'fontStyle',
    'letterSpacing',
    'lineHeight',
    'textAlign',
    'textTransform',
    'textIndent',
    'wordSpacing',
    'overflowWrap',
    'wordBreak',
    'tabSize',
  ] as const;

  for (const prop of copiedProps) {
    style[prop] = computed[prop];
  }
  style.wordWrap = computed.overflowWrap || 'break-word';

  mirror.dir = textarea.dir || 'auto';
  const caretOffset =
    typeof textarea.selectionEnd === 'number'
      ? textarea.selectionEnd
      : textarea.value.length;

  const textBeforeCaret = textarea.value.slice(0, caretOffset);
  const textAfterCaret = textarea.value.slice(caretOffset);

  mirror.textContent = textBeforeCaret;
  const marker = document.createElement('span');
  marker.textContent = textAfterCaret || '.';
  mirror.appendChild(marker);
  document.body.appendChild(mirror);

  const markerLeft = marker.offsetLeft - textarea.scrollLeft;
  const markerTop = marker.offsetTop - textarea.scrollTop;
  const lineH = parseFloat(computed.lineHeight) || 20;

  document.body.removeChild(mirror);

  const clampedLocalX = Math.max(6, Math.min(rect.width - 6, markerLeft));
  const clampedLocalY = Math.max(6, Math.min(rect.height - 6, markerTop + lineH * 0.5));

  return {
    x: rect.left + clampedLocalX,
    y: rect.top + clampedLocalY,
    boxRect: rect,
  };
}

interface ChatWaitingHeroProps {
  chatId: string;
  inputValue: string;
  isComposerFocused: boolean;
  isRecording?: boolean;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  onFocusComposer: () => void;
  onStopRecording?: () => void;
}

export function ChatWaitingHero({
  chatId,
  inputValue,
  isComposerFocused,
  isRecording = false,
  textareaRef,
  onFocusComposer,
  onStopRecording,
}: ChatWaitingHeroProps) {
  const greetingCardRef = useRef<HTMLButtonElement | null>(null);
  const [isTouchDevice, setIsTouchDevice] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    const coarse = window.matchMedia?.('(pointer: coarse)').matches ?? false;
    return detectIsTouchViewport(coarse, window.innerWidth);
  });

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mq = window.matchMedia?.('(pointer: coarse)');
    const syncInteractionMode = () => {
      setIsTouchDevice(detectIsTouchViewport(mq?.matches ?? false, window.innerWidth));
    };
    syncInteractionMode();
    mq?.addEventListener?.('change', syncInteractionMode);
    window.addEventListener('resize', syncInteractionMode);
    return () => {
      mq?.removeEventListener?.('change', syncInteractionMode);
      window.removeEventListener('resize', syncInteractionMode);
    };
  }, []);

  const palette = useMemo(() => resolveBotPaletteForChat(chatId), [chatId]);

  const prefersReducedMotion =
    typeof window !== 'undefined' &&
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

  const caretWorldRef = useRef<{
    x: number;
    y: number;
    boxHalfW: number;
  } | null>(null);

  const refreshCaretTarget = useCallback(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    const measured = measureTextareaCaretViewport(textarea);
    if (!measured) return;
    caretWorldRef.current = {
      x: measured.x,
      y: measured.y,
      boxHalfW: Math.max(95, measured.boxRect.width * 0.45),
    };
  }, [textareaRef]);

  useEffect(() => {
    if (!isComposerFocused) {
      caretWorldRef.current = null;
      return;
    }

    const rafId = window.requestAnimationFrame(() => {
      refreshCaretTarget();
    });

    const textarea = textareaRef.current;
    if (!textarea) {
      return () => window.cancelAnimationFrame(rafId);
    }

    const syncCaret = () => {
      window.requestAnimationFrame(refreshCaretTarget);
    };
    textarea.addEventListener('keyup', syncCaret);
    textarea.addEventListener('mouseup', syncCaret);
    textarea.addEventListener('select', syncCaret);
    textarea.addEventListener('scroll', syncCaret);
    window.addEventListener('resize', syncCaret);

    return () => {
      window.cancelAnimationFrame(rafId);
      textarea.removeEventListener('keyup', syncCaret);
      textarea.removeEventListener('mouseup', syncCaret);
      textarea.removeEventListener('select', syncCaret);
      textarea.removeEventListener('scroll', syncCaret);
      window.removeEventListener('resize', syncCaret);
    };
  }, [isComposerFocused, inputValue, chatId, textareaRef, refreshCaretTarget]);

  const getGazeTarget = useCallback((): GazeViewportTarget | null => {
    if (isComposerFocused && !isRecording && caretWorldRef.current) {
      return {
        x: caretWorldRef.current.x,
        y: caretWorldRef.current.y,
        spreadX: caretWorldRef.current.boxHalfW,
        spreadY: 130,
        turnHead: false,
      };
    }
    return null;
  }, [isComposerFocused, isRecording]);

  const handleFrameMotion = useCallback(
    ({
      rotY,
      rotZ,
      posY,
      steadyFocus,
    }: {
      rotY: number;
      rotZ: number;
      posY: number;
      steadyFocus: boolean;
    }) => {
      const greetingEl = greetingCardRef.current;
      if (!greetingEl) return;
      if (!steadyFocus && !prefersReducedMotion) {
        const offsetX = rotY * 4.5;
        const offsetY = -posY * 46;
        const tiltDeg = (-rotZ * 0.55 * 180) / Math.PI;
        greetingEl.style.transform = `translate3d(${offsetX.toFixed(2)}px, ${offsetY.toFixed(2)}px, 0) rotate(${tiltDeg.toFixed(2)}deg)`;
      } else if (greetingEl.style.transform) {
        greetingEl.style.transform = '';
      }
    },
    [prefersReducedMotion]
  );

  const showSpeechBubble = isRecording || !isComposerFocused;
  const promptText = isRecording
    ? getStopRecordingPrompt(isTouchDevice)
    : 'Send your first message';

  return (
    <div className="relative z-10 w-full flex items-center justify-center px-2 select-none">
      <div className="relative inline-flex items-center justify-center max-w-full">
        <motion.div
          layout
          transition={
            prefersReducedMotion
              ? { duration: 0 }
              : {
                  layout: {
                    type: 'spring',
                    stiffness: 95,
                    damping: 20,
                    mass: 1.05,
                  },
                }
          }
          className="relative flex flex-col items-center shrink-0"
        >
          <CuteCubeBot
            palette={palette}
            width={136}
            height={114}
            steadyFocus={isComposerFocused}
            energetic={isRecording}
            getGazeTarget={getGazeTarget}
            onFrameMotion={handleFrameMotion}
          />
        </motion.div>

        <AnimatePresence mode="popLayout">
          {showSpeechBubble ? (
            <motion.div
              key="first-msg-bubble"
              layout
              initial={
                prefersReducedMotion
                  ? { opacity: 1 }
                  : { opacity: 0, scale: 0.86, x: -8 }
              }
              animate={
                prefersReducedMotion
                  ? { opacity: 1 }
                  : { opacity: 1, scale: 1, x: 0 }
              }
              exit={
                prefersReducedMotion
                  ? { opacity: 0 }
                  : { opacity: 0, scale: 0.86, x: -8 }
              }
              transition={{
                opacity: { duration: 0.22 },
                scale: { type: 'spring', stiffness: 320, damping: 26 },
                layout: { type: 'spring', stiffness: 95, damping: 20, mass: 1.05 },
              }}
              className="ml-2.5 sm:ml-3.5 -mt-2 shrink-0"
            >
              <button
                ref={greetingCardRef}
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  if (isRecording && onStopRecording) {
                    onStopRecording();
                  } else {
                    onFocusComposer();
                  }
                }}
                className="relative inline-flex items-center rounded-xl px-4 py-2.5 border bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 border-slate-200 dark:border-slate-800 text-[15px] leading-relaxed font-normal hover:border-slate-300 dark:hover:border-slate-700 transition-colors cursor-pointer whitespace-nowrap will-change-transform focus-visible:outline-2 focus-visible:outline-sky-600"
              >
                <span>{promptText}</span>
              </button>
            </motion.div>
          ) : null}
        </AnimatePresence>
      </div>
    </div>
  );
}
