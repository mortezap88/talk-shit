import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ClipboardEvent,
  type DragEvent,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowDown,
  Copy,
  FileText,
  Image as ImageIcon,
  Loader2,
  Mic,
  Paperclip,
  RotateCw,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import { AnimatePresence, MotionConfig, motion } from 'motion/react';
import type {
  ChatAttachment,
  ChatMessage,
  StoredQuestion,
  TtsVoice,
} from '../types/talk';
import {
  ACCEPTED_CHAT_FILE_INPUT,
  classifyFileForIngestion,
} from '../utils/docExtractor';
import {
  splitAssistantMessageByQa,
  type ParsedQaSuggestion,
} from '../utils/qaParser';
import { computeComposerLayout } from '../utils/formatters';
import {
  formatVoiceDurationShort,
  pendingVoiceStore,
  type PendingVoiceRecording,
} from '../utils/pendingVoiceStore';
import { isRedoShortcut, isUndoShortcut } from '../utils/undoHistory';
import { RichInlineText, RichMessage } from './RichMessage';
import { ChatWaitingHero } from './ChatWaitingStage';
import { FerrofluidOrb, type FerroMorphPhase } from './FerrofluidOrb';
import { detectDominantDirection } from '../utils/pathwayLayout';
import {
  base64ToUint8Array,
  computeRmsLevel,
  downsampleFloat32,
  float32ToPcm16Bytes,
  pcm16BytesToFloat32,
  uint8ArrayToBase64,
} from '../utils/audioMath';
import {
  appendTranscriptSegment,
  combineDraftTranscript,
  detectOverCommand,
  detectSleepCommand,
  detectStopCommand,
  prepareTutorReplyForSpeech,
  type VoiceOrbMode,
} from '../utils/turnParser';
import { checkInternetForRecording } from '../utils/networkCheck';
import { clampContextMenuPosition } from '../utils/chatDeletion';

type ChatContextTarget =
  | { kind: 'message'; messageId: string; selectedText: string }
  | {
      kind: 'messageAttachment';
      messageId: string;
      attachmentId: string;
      attachmentKind: 'image' | 'file';
      canDeleteOnlyAttachment: boolean;
    }
  | { kind: 'pendingAttachment'; attachmentId: string; attachmentKind: 'image' | 'file' }
  | { kind: 'failedVoice'; voiceId: string };

interface ChatContextMenuState {
  clientX: number;
  clientY: number;
  target: ChatContextTarget;
}

export interface SendMessageOutcome {
  replyText?: string;
  cancelled?: boolean;
}

interface ChatTabProps {
  chatId: string;
  chatTitle: string;
  messages: ChatMessage[];
  savedQuestions: StoredQuestion[];
  streamingText: string | null;
  isStreaming: boolean;
  isSearchingWeb: boolean;
  fileProcessingStatus?: string | null;
  errorBanner: string | null;
  onDismissError: () => void;
  input: string;
  onChangeInput: (value: string) => void;
  attachments: ChatAttachment[];
  onRemoveAttachment: (id: string) => void;
  onClearAttachments: () => void;
  onProcessFiles: (files: FileList | File[]) => Promise<void>;
  webSearchArmed: boolean;
  onClearWebSearch: () => void;
  onSendMessage: (
    text: string,
    attachments: ChatAttachment[],
    useWebSearch: boolean,
    onDispatched?: () => void
  ) => Promise<SendMessageOutcome | void>;
  onCancelStream: () => void;
  onDeleteMessage: (messageId: string) => void | Promise<void>;
  onDeleteMessageAttachment: (
    messageId: string,
    attachmentId: string
  ) => void | Promise<void>;
  onToggleSuggestedQa: (suggestion: ParsedQaSuggestion, checked: boolean) => void;
  onTranscribeAudio: (blob: Blob, previousTranscript?: string) => Promise<string>;
  ttsVoice?: TtsVoice;
}

export function ChatTab({
  chatId,
  chatTitle,
  messages,
  savedQuestions,
  streamingText,
  isStreaming,
  isSearchingWeb,
  fileProcessingStatus,
  errorBanner,
  onDismissError,
  input,
  onChangeInput,
  attachments,
  onRemoveAttachment,
  onClearAttachments,
  onProcessFiles,
  webSearchArmed,
  onClearWebSearch,
  onSendMessage,
  onCancelStream,
  onDeleteMessage,
  onDeleteMessageAttachment,
  onToggleSuggestedQa,
  onTranscribeAudio,
  ttsVoice = 'Zephyr',
}: ChatTabProps) {
  const [isDraggingOver, setIsDraggingOver] = useState(false);
  const [lightboxImage, setLightboxImage] = useState<{ src: string; name: string } | null>(null);
  const [previewTextDoc, setPreviewTextDoc] = useState<{ name: string; content: string } | null>(null);
  const [contextMenu, setContextMenu] = useState<ChatContextMenuState | null>(null);
  const [contextMenuCoords, setContextMenuCoords] = useState<{ left: number; top: number } | null>(null);
  const contextMenuRef = useRef<HTMLDivElement | null>(null);
  const [brokenImageIds, setBrokenImageIds] = useState<Record<string, boolean>>({});
  const [showJumpBottom, setShowJumpBottom] = useState(false);
  const [voiceMode, setVoiceMode] = useState<VoiceOrbMode>('idle');
  const [isCheckingInternet, setIsCheckingInternet] = useState(false);
  const [micError, setMicError] = useState<string | null>(null);
  const [failedVoices, setFailedVoices] = useState<PendingVoiceRecording[]>([]);
  const [retryingVoiceId, setRetryingVoiceId] = useState<string | null>(null);
  const [retryingProgress, setRetryingProgress] = useState<{
    voiceId: string;
    current: number;
    total: number;
  } | null>(null);
  const [isComposerFocused, setIsComposerFocused] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [botExitDir, setBotExitDir] = useState<1 | -1>(() =>
    Math.random() < 0.5 ? 1 : -1
  );

  const isVoiceActive = voiceMode !== 'idle';
  const [morphPhase, setMorphPhase] = useState<FerroMorphPhase>('idle');
  const [morphBoxStyle, setMorphBoxStyle] = useState<CSSProperties | undefined>(undefined);
  const composerStageRef = useRef<HTMLDivElement | null>(null);
  const composerFormRef = useRef<HTMLFormElement | null>(null);
  const morphTimerRef = useRef<number | null>(null);
  const morphRafRef = useRef<number | null>(null);
  const morphPhaseRef = useRef<FerroMorphPhase>('idle');
  morphPhaseRef.current = morphPhase;
  const idleBoxHeightRef = useRef(42);
  const [adaptiveOrbSize, setAdaptiveOrbSize] = useState(136);
  const isComposerMorphing = isVoiceActive || morphPhase !== 'idle';

  const computeAdaptiveOrbSize = (stageEl: HTMLElement | null) => {
    const cw = Math.max(240, stageEl?.clientWidth || 640);
    return Math.round(Math.max(100, Math.min(152, cw * 0.25)));
  };

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const voiceModeRef = useRef<VoiceOrbMode>('idle');
  const inputLevelRef = useRef(0);
  const outputLevelRef = useRef(0);
  const draftTranscriptRef = useRef('');
  const interimTranscriptRef = useRef('');
  const echoGuardUntilRef = useRef(0);
  const interimOverTimerRef = useRef<number | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const wsReconnectTimerRef = useRef<number | null>(null);
  const wsShouldRunRef = useRef(false);
  const micStreamRef = useRef<MediaStream | null>(null);
  const micAudioCtxRef = useRef<AudioContext | null>(null);
  const micSourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const micProcessorRef = useRef<ScriptProcessorNode | null>(null);
  const micGainRef = useRef<GainNode | null>(null);

  const ttsAudioCtxRef = useRef<AudioContext | null>(null);
  const ttsAnalyserRef = useRef<AnalyserNode | null>(null);
  const ttsActiveSourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());
  const ttsNextStartTimeRef = useRef(0);
  const ttsAbortControllerRef = useRef<AbortController | null>(null);
  const ttsMeterRafRef = useRef<number | null>(null);
  const ttsPlaybackGenRef = useRef(0);

  const voiceSessionCounterRef = useRef(0);
  const voiceTurnInFlightRef = useRef(false);
  const isStartingMicRef = useRef(false);
  const activeRecordingIdsRef = useRef<Set<string>>(new Set());
  const isSubmittingRef = useRef(false);
  const chatIdRef = useRef(chatId);
  chatIdRef.current = chatId;
  const latestInputRef = useRef(input);
  latestInputRef.current = input;
  const onChangeInputRef = useRef(onChangeInput);
  onChangeInputRef.current = onChangeInput;
  const isStreamingRef = useRef(isStreaming);
  isStreamingRef.current = isStreaming;
  const hasMessagesRef = useRef(messages.length > 0 || streamingText !== null);
  hasMessagesRef.current = messages.length > 0 || streamingText !== null;
  const attachmentsRef = useRef(attachments);
  attachmentsRef.current = attachments;
  const webSearchArmedRef = useRef(webSearchArmed);
  webSearchArmedRef.current = webSearchArmed;
  const onSendMessageRef = useRef(onSendMessage);
  onSendMessageRef.current = onSendMessage;
  const onCancelStreamRef = useRef(onCancelStream);
  onCancelStreamRef.current = onCancelStream;
  const onClearAttachmentsRef = useRef(onClearAttachments);
  onClearAttachmentsRef.current = onClearAttachments;
  const onClearWebSearchRef = useRef(onClearWebSearch);
  onClearWebSearchRef.current = onClearWebSearch;
  const ttsVoiceRef = useRef<TtsVoice>(ttsVoice);
  ttsVoiceRef.current = ttsVoice;
  const stopVoiceSessionRef = useRef<() => void>(() => {});

  const clearMorphTimers = () => {
    if (morphTimerRef.current !== null) {
      window.clearTimeout(morphTimerRef.current);
      morphTimerRef.current = null;
    }
    if (morphRafRef.current !== null) {
      window.cancelAnimationFrame(morphRafRef.current);
      morphRafRef.current = null;
    }
  };

  useEffect(() => {
    const stageEl = composerStageRef.current;
    if (stageEl) {
      setAdaptiveOrbSize(computeAdaptiveOrbSize(stageEl));
    }
    const ro =
      typeof ResizeObserver !== 'undefined' && stageEl
        ? new ResizeObserver(() => {
            setAdaptiveOrbSize(computeAdaptiveOrbSize(stageEl));
          })
        : null;
    if (stageEl && ro) ro.observe(stageEl);
    return () => {
      ro?.disconnect();
      clearMorphTimers();
    };
  }, []);

  const startEnterMorph = () => {
    clearMorphTimers();
    const formEl = composerFormRef.current;
    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

    if (!formEl || prefersReducedMotion) {
      setMorphPhase('active');
      setMorphBoxStyle(undefined);
      return;
    }

    const rect = formEl.getBoundingClientRect();
    const startWidth = Math.max(136, Math.round(rect.width * 10) / 10);
    const startHeight = Math.max(40, Math.round(rect.height * 10) / 10);
    if (morphPhaseRef.current === 'idle') {
      idleBoxHeightRef.current = startHeight;
    }
    const startRadius =
      morphPhaseRef.current === 'exiting'
        ? getComputedStyle(formEl).borderRadius || '12px'
        : '12px';

    setMorphPhase('entering');
    setMorphBoxStyle({
      width: `${startWidth}px`,
      maxWidth: `${startWidth}px`,
      height: `${startHeight}px`,
      minHeight: `${startHeight}px`,
      borderRadius: startRadius,
    });

    morphRafRef.current = window.requestAnimationFrame(() => {
      morphRafRef.current = window.requestAnimationFrame(() => {
        morphRafRef.current = null;
        const orbSize = computeAdaptiveOrbSize(composerStageRef.current);
        setAdaptiveOrbSize(orbSize);
        setMorphBoxStyle({
          width: `${orbSize}px`,
          maxWidth: `${orbSize}px`,
          height: `${orbSize}px`,
          minHeight: `${orbSize}px`,
          borderRadius: `${orbSize * 0.5}px`,
        });
      });
    });

    morphTimerRef.current = window.setTimeout(() => {
      morphTimerRef.current = null;
      setMorphPhase('active');
      setMorphBoxStyle(undefined);
    }, 580);
  };

  const startExitMorph = () => {
    clearMorphTimers();
    const formEl = composerFormRef.current;
    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

    if (!formEl || prefersReducedMotion || morphPhaseRef.current === 'idle') {
      setMorphPhase('idle');
      setMorphBoxStyle(undefined);
      return;
    }

    const rect = formEl.getBoundingClientRect();
    const startWidth = Math.max(136, Math.round(rect.width * 10) / 10);
    const startHeight = Math.max(40, Math.round(rect.height * 10) / 10);
    const startRadius = getComputedStyle(formEl).borderRadius || '68px';

    setMorphPhase('exiting');
    setMorphBoxStyle({
      width: `${startWidth}px`,
      maxWidth: `${startWidth}px`,
      height: `${startHeight}px`,
      minHeight: `${startHeight}px`,
      borderRadius: startRadius,
    });

    morphRafRef.current = window.requestAnimationFrame(() => {
      morphRafRef.current = window.requestAnimationFrame(() => {
        morphRafRef.current = null;
        const targetWidth = Math.max(
          280,
          Math.round((composerStageRef.current?.clientWidth || startWidth) * 10) / 10
        );
        const targetHeight = Math.max(40, idleBoxHeightRef.current || 42);
        setMorphBoxStyle({
          width: `${targetWidth}px`,
          maxWidth: `${targetWidth}px`,
          height: `${targetHeight}px`,
          minHeight: `${targetHeight}px`,
          borderRadius: '12px',
        });
      });
    });

    morphTimerRef.current = window.setTimeout(() => {
      morphTimerRef.current = null;
      setMorphPhase('idle');
      setMorphBoxStyle(undefined);
    }, 405);
  };

  const setVoiceModeSync = (next: VoiceOrbMode) => {
    voiceModeRef.current = next;
    setVoiceMode(next);
  };

  const refreshFailedVoicesForChat = async (targetChatId: string) => {
    try {
      const recovered = await pendingVoiceStore.loadRecoverableForChat(
        targetChatId,
        activeRecordingIdsRef.current
      );
      if (chatIdRef.current === targetChatId) {
        setFailedVoices(recovered);
      }
    } catch {
      // ignore IndexedDB read errors in restricted environments
    }
  };

  // On switching chats: leave empty chats unfocused so the bot greets first until user activates the box
  useEffect(() => {
    if (hasMessagesRef.current) {
      textareaRef.current?.focus({ preventScroll: true });
    } else {
      textareaRef.current?.blur();
      setIsComposerFocused(false);
    }
    setShowJumpBottom(false);
    setMicError(null);
    setFailedVoices([]);
    setRetryingVoiceId(null);
    void refreshFailedVoicesForChat(chatId);
    return () => {
      stopVoiceSessionRef.current();
    };
  }, [chatId]);

  useEffect(() => {
    if (!micError) return;
    const timer = window.setTimeout(() => {
      setMicError(null);
    }, 3200);
    return () => window.clearTimeout(timer);
  }, [micError]);

  // Auto-grow composer vertically on input changes and keep scrollbar hidden until max height;
  // lock to single-line height when empty or while voice mode is active so morph width transitions
  // never inflate scrollHeight.
  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    const syncHeight = () => {
      if (isComposerMorphing || !el.value) {
        el.style.height = '32px';
        el.style.overflowY = 'hidden';
        return;
      }
      const borderHeight = el.offsetHeight - el.clientHeight;
      el.style.height = '32px';
      const { heightPx, overflowY } = computeComposerLayout(el.scrollHeight, borderHeight, 32, 180);
      el.style.height = `${heightPx}px`;
      el.style.overflowY = overflowY;
    };
    syncHeight();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(syncHeight);
    ro.observe(el);
    return () => ro.disconnect();
  }, [input, chatId, isComposerMorphing]);

  // Close lightbox or text preview on Escape, or stop active voice session
  useEffect(() => {
    setContextMenu(null);
    setContextMenuCoords(null);
  }, [chatId]);

  useEffect(() => {
    if (!lightboxImage && !previewTextDoc && !isVoiceActive && !contextMenu) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (contextMenu) {
          setContextMenu(null);
          return;
        }
        if (isVoiceActive) {
          stopVoiceSessionRef.current();
          return;
        }
        setLightboxImage(null);
        setPreviewTextDoc(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [lightboxImage, previewTextDoc, isVoiceActive, contextMenu]);

  useEffect(() => {
    if (!contextMenu) {
      setContextMenuCoords(null);
      return;
    }
    const handleDismiss = (e: Event) => {
      if (
        e.target instanceof Node &&
        contextMenuRef.current?.contains(e.target)
      ) {
        return;
      }
      setContextMenu(null);
    };
    const handleViewportChange = () => setContextMenu(null);
    window.addEventListener('pointerdown', handleDismiss, true);
    window.addEventListener('resize', handleViewportChange);
    return () => {
      window.removeEventListener('pointerdown', handleDismiss, true);
      window.removeEventListener('resize', handleViewportChange);
    };
  }, [contextMenu]);

  useLayoutEffect(() => {
    if (!contextMenu || typeof window === 'undefined') return;
    const el = contextMenuRef.current;
    const width = el ? el.offsetWidth : 156;
    const height = el ? el.offsetHeight : 44;
    setContextMenuCoords(
      clampContextMenuPosition(
        contextMenu.clientX,
        contextMenu.clientY,
        width,
        height,
        window.innerWidth,
        window.innerHeight
      )
    );
  }, [contextMenu]);

  const openChatContextMenu = (
    e: ReactMouseEvent<HTMLElement>,
    target: ChatContextTarget
  ) => {
    e.preventDefault();
    e.stopPropagation();
    setContextMenu({
      clientX: e.clientX,
      clientY: e.clientY,
      target,
    });
  };

  const scrollToBottom = (behavior: ScrollBehavior = 'smooth') => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior });
  };

  const syncJumpBottom = () => {
    const el = scrollRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    setShowJumpBottom(distance > 140);
  };

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (distanceFromBottom < 180) {
      el.scrollTop = el.scrollHeight;
    }
    syncJumpBottom();
  }, [messages.length, streamingText]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onResize = () => syncJumpBottom();
    window.addEventListener('resize', onResize);
    window.visualViewport?.addEventListener('resize', onResize);
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(onResize);
      ro.observe(el);
    }
    return () => {
      window.removeEventListener('resize', onResize);
      window.visualViewport?.removeEventListener('resize', onResize);
      ro?.disconnect();
    };
  }, [chatId]);

  const handleScroll = () => {
    if (contextMenu) setContextMenu(null);
    syncJumpBottom();
  };

  const handlePaste = async (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const dt = e.clipboardData;
    if (!dt) return;
    const pastedFiles: File[] = [];
    const seen = new Set<string>();
    const addIfSupported = (file: File | null, forceImage = false) => {
      if (!file) return;
      const isSupported = forceImage || classifyFileForIngestion(file) !== 'unsupported';
      if (!isSupported) return;
      const key = `${file.name}:${file.size}:${file.type}`;
      if (seen.has(key)) return;
      seen.add(key);
      pastedFiles.push(file);
    };
    for (const item of Array.from(dt.items || [])) {
      if (item.kind === 'file') {
        addIfSupported(item.getAsFile(), item.type.startsWith('image/'));
      }
    }
    for (const file of Array.from(dt.files || [])) {
      addIfSupported(file, false);
    }
    if (pastedFiles.length > 0) {
      e.preventDefault();
      await onProcessFiles(pastedFiles);
    }
  };

  const handleDrop = async (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDraggingOver(false);
    if (e.dataTransfer?.files?.length) {
      await onProcessFiles(e.dataTransfer.files);
    }
  };

  const clearVoiceDraftBuffers = () => {
    if (interimOverTimerRef.current !== null) {
      window.clearTimeout(interimOverTimerRef.current);
      interimOverTimerRef.current = null;
    }
    draftTranscriptRef.current = '';
    interimTranscriptRef.current = '';
  };

  const stopAllTtsAudioImmediately = () => {
    ttsPlaybackGenRef.current += 1;
    if (ttsAbortControllerRef.current) {
      ttsAbortControllerRef.current.abort();
      ttsAbortControllerRef.current = null;
    }
    for (const source of ttsActiveSourcesRef.current) {
      try {
        source.onended = null;
        source.stop();
        source.disconnect();
      } catch {
        // Ignore already-stopped audio nodes
      }
    }
    ttsActiveSourcesRef.current.clear();
    ttsNextStartTimeRef.current = 0;
    if (ttsMeterRafRef.current !== null) {
      window.cancelAnimationFrame(ttsMeterRafRef.current);
      ttsMeterRafRef.current = null;
    }
    outputLevelRef.current = 0;
    echoGuardUntilRef.current = Date.now() + 260;
  };

  const ensureTtsAudioPipeline = async (): Promise<{
    ctx: AudioContext;
    analyser: AnalyserNode;
  }> => {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!ttsAudioCtxRef.current || ttsAudioCtxRef.current.state === 'closed') {
      const ctx = new AudioCtx({ sampleRate: 24000 });
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      analyser.connect(ctx.destination);
      ttsAudioCtxRef.current = ctx;
      ttsAnalyserRef.current = analyser;
    }
    if (ttsAudioCtxRef.current.state === 'suspended') {
      await ttsAudioCtxRef.current.resume().catch(() => {});
    }
    return {
      ctx: ttsAudioCtxRef.current,
      analyser: ttsAnalyserRef.current!,
    };
  };

  const startTtsOutputMeter = (analyser: AnalyserNode, playGen: number) => {
    if (ttsMeterRafRef.current !== null) {
      window.cancelAnimationFrame(ttsMeterRafRef.current);
    }
    const timeData = new Float32Array(analyser.fftSize);
    const tick = () => {
      if (playGen !== ttsPlaybackGenRef.current) {
        outputLevelRef.current = 0;
        ttsMeterRafRef.current = null;
        return;
      }
      analyser.getFloatTimeDomainData(timeData);
      outputLevelRef.current = computeRmsLevel(timeData);
      ttsMeterRafRef.current = window.requestAnimationFrame(tick);
    };
    ttsMeterRafRef.current = window.requestAnimationFrame(tick);
  };

  const speakTutorReply = async (rawText: string, expectedSessionId: number) => {
    const spoken = prepareTutorReplyForSpeech(rawText);
    if (!spoken || !wsShouldRunRef.current || expectedSessionId !== voiceSessionCounterRef.current) {
      if (wsShouldRunRef.current && expectedSessionId === voiceSessionCounterRef.current) {
        setVoiceModeSync('listening');
      }
      return;
    }

    stopAllTtsAudioImmediately();
    const playGen = ttsPlaybackGenRef.current;
    const controller = new AbortController();
    ttsAbortControllerRef.current = controller;
    setVoiceModeSync('speaking');

    try {
      const { ctx, analyser } = await ensureTtsAudioPipeline();
      if (playGen !== ttsPlaybackGenRef.current) return;
      startTtsOutputMeter(analyser, playGen);
      ttsNextStartTimeRef.current = ctx.currentTime + 0.04;

      const res = await fetch('/api/tts/stream', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: spoken, voiceName: ttsVoiceRef.current }),
        signal: controller.signal,
      });

      if (!res.ok || !res.body) {
        throw new Error('Speech synthesis unavailable.');
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      const schedulePcmBase64 = (base64Audio: string) => {
        if (playGen !== ttsPlaybackGenRef.current) return;
        const bytes = base64ToUint8Array(base64Audio);
        const samples = pcm16BytesToFloat32(bytes);
        if (samples.length === 0) return;

        const audioBuffer = ctx.createBuffer(1, samples.length, 24000);
        audioBuffer.getChannelData(0).set(samples);

        const source = ctx.createBufferSource();
        source.buffer = audioBuffer;
        source.connect(analyser);

        const startAt = Math.max(ctx.currentTime + 0.02, ttsNextStartTimeRef.current);
        ttsNextStartTimeRef.current = startAt + audioBuffer.duration;
        ttsActiveSourcesRef.current.add(source);
        source.onended = () => {
          ttsActiveSourcesRef.current.delete(source);
          try {
            source.disconnect();
          } catch {
            // ignore
          }
        };
        source.start(startAt);
      };

      while (playGen === ttsPlaybackGenRef.current) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          try {
            const parsed = JSON.parse(trimmed) as { audio?: string; error?: string };
            if (parsed.error) {
              throw new Error(parsed.error);
            }
            if (parsed.audio) {
              schedulePcmBase64(parsed.audio);
            }
          } catch (lineErr) {
            if (lineErr instanceof SyntaxError) continue;
            throw lineErr;
          }
        }
      }

      if (buffer.trim() && playGen === ttsPlaybackGenRef.current) {
        try {
          const parsed = JSON.parse(buffer.trim()) as { audio?: string };
          if (parsed.audio) {
            schedulePcmBase64(parsed.audio);
          }
        } catch {
          // ignore trailing incomplete line
        }
      }

      // Keep the Yellow Speaking orb alive until the final scheduled PCM buffer finishes playing
      while (playGen === ttsPlaybackGenRef.current) {
        const remainingMs = (ttsNextStartTimeRef.current - ctx.currentTime) * 1000;
        if (remainingMs <= 20 && ttsActiveSourcesRef.current.size === 0) {
          break;
        }
        await new Promise((resolve) =>
          window.setTimeout(resolve, Math.min(180, Math.max(30, remainingMs)))
        );
      }
    } catch (err) {
      if ((err as Error)?.name !== 'AbortError' && playGen === ttsPlaybackGenRef.current) {
        setMicError((err as Error)?.message || 'Voice playback failed.');
      }
    } finally {
      if (ttsAbortControllerRef.current === controller) {
        ttsAbortControllerRef.current = null;
      }
      if (playGen === ttsPlaybackGenRef.current) {
        if (ttsMeterRafRef.current !== null) {
          window.cancelAnimationFrame(ttsMeterRafRef.current);
          ttsMeterRafRef.current = null;
        }
        outputLevelRef.current = 0;
        echoGuardUntilRef.current = Date.now() + 260;
        if (wsShouldRunRef.current && expectedSessionId === voiceSessionCounterRef.current) {
          clearVoiceDraftBuffers();
          setVoiceModeSync('listening');
        }
      }
    }
  };

  const stopVoiceSession = () => {
    voiceSessionCounterRef.current += 1;
    wsShouldRunRef.current = false;
    voiceTurnInFlightRef.current = false;
    clearVoiceDraftBuffers();
    stopAllTtsAudioImmediately();

    if (wsReconnectTimerRef.current !== null) {
      window.clearTimeout(wsReconnectTimerRef.current);
      wsReconnectTimerRef.current = null;
    }
    if (wsRef.current) {
      try {
        wsRef.current.onopen = null;
        wsRef.current.onmessage = null;
        wsRef.current.onerror = null;
        wsRef.current.onclose = null;
        wsRef.current.close();
      } catch {
        // ignore close errors
      }
      wsRef.current = null;
    }

    if (micProcessorRef.current) {
      micProcessorRef.current.onaudioprocess = null;
      try {
        micProcessorRef.current.disconnect();
      } catch {
        // ignore
      }
      micProcessorRef.current = null;
    }
    if (micSourceRef.current) {
      try {
        micSourceRef.current.disconnect();
      } catch {
        // ignore
      }
      micSourceRef.current = null;
    }
    if (micGainRef.current) {
      try {
        micGainRef.current.disconnect();
      } catch {
        // ignore
      }
      micGainRef.current = null;
    }
    if (micStreamRef.current) {
      micStreamRef.current.getTracks().forEach((t) => t.stop());
      micStreamRef.current = null;
    }
    if (micAudioCtxRef.current && micAudioCtxRef.current.state !== 'closed') {
      void micAudioCtxRef.current.close().catch(() => {});
    }
    micAudioCtxRef.current = null;
    inputLevelRef.current = 0;
    startExitMorph();
    setVoiceModeSync('idle');
  };
  stopVoiceSessionRef.current = stopVoiceSession;

  const handleInterruptToListening = () => {
    if (!wsShouldRunRef.current) return;
    stopAllTtsAudioImmediately();
    if (isStreamingRef.current) {
      onCancelStreamRef.current();
    }
    voiceTurnInFlightRef.current = false;
    clearVoiceDraftBuffers();
    echoGuardUntilRef.current = Date.now() + 260;
    setVoiceModeSync('listening');
  };

  const submitVoiceTurn = async (spokenText: string, exitAfterSubmit = false) => {
    const sessionId = voiceSessionCounterRef.current;
    const preExisting = latestInputRef.current.trim();
    const cleaned = spokenText.trim();
    const finalText = [preExisting, cleaned].filter(Boolean).join(' ');
    const atts = [...attachmentsRef.current];
    const useSearch = webSearchArmedRef.current;

    if (!finalText && atts.length === 0) return;
    if (voiceTurnInFlightRef.current || isStreamingRef.current) return;

    const targetChatId = chatIdRef.current;
    clearVoiceDraftBuffers();

    if (exitAfterSubmit) {
      stopVoiceSession();
      onChangeInputRef.current('');
      try {
        await onSendMessageRef.current(finalText, atts, useSearch, () => {
          if (chatIdRef.current === targetChatId) {
            latestInputRef.current = '';
            onChangeInputRef.current('');
            onClearAttachmentsRef.current();
            onClearWebSearchRef.current();
          }
        });
      } catch {
        // Error banner handled by App
      }
      return;
    }

    voiceTurnInFlightRef.current = true;
    setVoiceModeSync('thinking');

    try {
      const outcome = await onSendMessageRef.current(finalText, atts, useSearch, () => {
        if (chatIdRef.current === targetChatId) {
          latestInputRef.current = '';
          onChangeInputRef.current('');
          onClearAttachmentsRef.current();
          onClearWebSearchRef.current();
        }
      });

      voiceTurnInFlightRef.current = false;
      if (!wsShouldRunRef.current || sessionId !== voiceSessionCounterRef.current) {
        return;
      }
      if (voiceModeRef.current !== 'thinking') {
        return;
      }
      if (!outcome || outcome.cancelled || !outcome.replyText) {
        setVoiceModeSync('listening');
        return;
      }
      await speakTutorReply(outcome.replyText, sessionId);
    } catch {
      voiceTurnInFlightRef.current = false;
      if (
        wsShouldRunRef.current &&
        sessionId === voiceSessionCounterRef.current &&
        voiceModeRef.current === 'thinking'
      ) {
        setVoiceModeSync('listening');
      }
    }
  };

  const handleIncomingSttTranscript = (type: 'interim' | 'final', rawText: string) => {
    if (!wsShouldRunRef.current) return;
    if (Date.now() < echoGuardUntilRef.current) return;

    if (detectStopCommand(rawText)) {
      if (voiceModeRef.current === 'thinking' || voiceModeRef.current === 'speaking') {
        handleInterruptToListening();
      } else {
        clearVoiceDraftBuffers();
      }
      return;
    }

    if (detectSleepCommand(rawText)) {
      if (isStreamingRef.current) {
        onCancelStreamRef.current();
      }
      stopVoiceSession();
      return;
    }

    if (voiceModeRef.current !== 'listening') {
      return;
    }

    if (type === 'interim') {
      if (interimOverTimerRef.current !== null) {
        window.clearTimeout(interimOverTimerRef.current);
        interimOverTimerRef.current = null;
      }
      interimTranscriptRef.current = rawText;

      const combined = combineDraftTranscript(draftTranscriptRef.current, rawText);
      const overCheck = detectOverCommand(combined);
      if (overCheck.triggered && overCheck.cleanedText) {
        const queuedText = overCheck.cleanedText;
        const expectedSessionId = voiceSessionCounterRef.current;
        interimOverTimerRef.current = window.setTimeout(() => {
          interimOverTimerRef.current = null;
          if (
            wsShouldRunRef.current &&
            expectedSessionId === voiceSessionCounterRef.current &&
            voiceModeRef.current === 'listening'
          ) {
            void submitVoiceTurn(queuedText, false);
          }
        }, 750);
      }
      return;
    }

    // Finalized segment
    if (interimOverTimerRef.current !== null) {
      window.clearTimeout(interimOverTimerRef.current);
      interimOverTimerRef.current = null;
    }
    const nextDraft = appendTranscriptSegment(draftTranscriptRef.current, rawText);
    interimTranscriptRef.current = '';

    const overCheck = detectOverCommand(nextDraft);
    if (overCheck.triggered) {
      if (overCheck.cleanedText) {
        void submitVoiceTurn(overCheck.cleanedText, false);
      } else {
        clearVoiceDraftBuffers();
      }
      return;
    }

    draftTranscriptRef.current = nextDraft;
  };

  const openSttWebSocket = (expectedSessionId: number) => {
    if (!wsShouldRunRef.current || expectedSessionId !== voiceSessionCounterRef.current) return;
    if (wsReconnectTimerRef.current !== null) {
      window.clearTimeout(wsReconnectTimerRef.current);
      wsReconnectTimerRef.current = null;
    }
    if (wsRef.current) {
      try {
        wsRef.current.onopen = null;
        wsRef.current.onmessage = null;
        wsRef.current.onerror = null;
        wsRef.current.onclose = null;
        wsRef.current.close();
      } catch {
        // ignore
      }
      wsRef.current = null;
    }

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${proto}//${window.location.host}/ws/stt?lang=en-fa`;

    const ws = new WebSocket(wsUrl);
    wsRef.current = ws;

    ws.onmessage = (event) => {
      if (!wsShouldRunRef.current || expectedSessionId !== voiceSessionCounterRef.current) return;
      try {
        const msg = JSON.parse(String(event.data)) as {
          type?: string;
          text?: string;
          message?: string;
        };
        if (msg.type === 'interim' && typeof msg.text === 'string') {
          handleIncomingSttTranscript('interim', msg.text);
        } else if (msg.type === 'final' && typeof msg.text === 'string') {
          handleIncomingSttTranscript('final', msg.text);
        } else if (msg.type === 'error' && msg.message) {
          setMicError(msg.message);
        }
      } catch {
        // ignore malformed WS messages
      }
    };

    const scheduleWsReconnect = () => {
      if (!wsShouldRunRef.current || expectedSessionId !== voiceSessionCounterRef.current) return;
      if (wsReconnectTimerRef.current === null) {
        wsReconnectTimerRef.current = window.setTimeout(() => {
          wsReconnectTimerRef.current = null;
          openSttWebSocket(expectedSessionId);
        }, 1000);
      }
    };

    ws.onerror = scheduleWsReconnect;
    ws.onclose = scheduleWsReconnect;
  };

  const handleToggleMic = async () => {
    setMicError(null);
    if (isVoiceActive) {
      stopVoiceSession();
      return;
    }
    if (isStartingMicRef.current || isCheckingInternet) return;

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;

    if (!navigator.mediaDevices?.getUserMedia || !AudioCtx) {
      setMicError('Live voice capture is not supported in this browser.');
      return;
    }

    isStartingMicRef.current = true;
    const requestedChatId = chatId;
    try {
      setIsCheckingInternet(true);
      let netCheck;
      try {
        netCheck = await checkInternetForRecording();
      } finally {
        setIsCheckingInternet(false);
      }
      if (chatIdRef.current !== requestedChatId) {
        return;
      }
      if (!netCheck.online) {
        setMicError(
          netCheck.error ||
            'No internet connection detected. Connect to the internet before using voice mode.'
        );
        return;
      }

      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          channelCount: 1,
        },
      });
      if (chatIdRef.current !== requestedChatId) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }

      const audioCtx = new AudioCtx({ sampleRate: 16000 });
      if (audioCtx.state === 'suspended') {
        await audioCtx.resume();
      }

      const source = audioCtx.createMediaStreamSource(stream);
      const processor = audioCtx.createScriptProcessor(2048, 1, 1);
      const silentGain = audioCtx.createGain();
      silentGain.gain.value = 0;

      const sessionId = ++voiceSessionCounterRef.current;
      wsShouldRunRef.current = true;
      voiceTurnInFlightRef.current = false;
      clearVoiceDraftBuffers();

      micStreamRef.current = stream;
      micAudioCtxRef.current = audioCtx;
      micSourceRef.current = source;
      micProcessorRef.current = processor;
      micGainRef.current = silentGain;

      processor.onaudioprocess = (ev) => {
        if (!wsShouldRunRef.current || sessionId !== voiceSessionCounterRef.current) return;
        const rawSamples = ev.inputBuffer.getChannelData(0);
        inputLevelRef.current = computeRmsLevel(rawSamples);

        const ws = wsRef.current;
        if (!ws || ws.readyState !== WebSocket.OPEN) return;

        const downsampled = downsampleFloat32(rawSamples, audioCtx.sampleRate, 16000);
        const pcmBytes = float32ToPcm16Bytes(downsampled);
        const base64Audio = uint8ArrayToBase64(pcmBytes);
        ws.send(JSON.stringify({ type: 'audio', data: base64Audio }));
      };

      source.connect(processor);
      processor.connect(silentGain);
      silentGain.connect(audioCtx.destination);

      setIsComposerFocused(false);
      startEnterMorph();
      setVoiceModeSync('listening');
      openSttWebSocket(sessionId);
    } catch (err) {
      stopVoiceSession();
      setMicError((err as Error).message || 'Could not access microphone');
    } finally {
      isStartingMicRef.current = false;
    }
  };

  const handleFerroOrbClick = () => {
    if (!isVoiceActive) return;
    if (voiceModeRef.current === 'listening') {
      const spoken = combineDraftTranscript(
        draftTranscriptRef.current,
        interimTranscriptRef.current
      );
      if (spoken.trim()) {
        void submitVoiceTurn(spoken, true);
        return;
      }
    }
    if (isStreamingRef.current) {
      onCancelStreamRef.current();
    }
    stopVoiceSession();
  };

  const handleDiscardFailedVoice = async (voiceId: string) => {
    setFailedVoices((prev) => prev.filter((v) => v.id !== voiceId));
    await pendingVoiceStore.delete(voiceId).catch(() => {});
  };

  const handleResendVoice = async (voice: PendingVoiceRecording) => {
    if (
      retryingVoiceId ||
      isVoiceActive ||
      isCheckingInternet ||
      isStreamingRef.current
    ) {
      return;
    }
    setMicError(null);
    setRetryingVoiceId(voice.id);
    await pendingVoiceStore.setStatus(voice.id, 'transcribing').catch(() => {});

    const latestSource =
      (await pendingVoiceStore.getRecording(voice.id).catch(() => null)) || voice;
    const orderedChunks = [...latestSource.chunks].sort((a, b) => a.seq - b.seq);
    const pendingTotal = orderedChunks.filter(
      (chunk) =>
        Boolean(chunk.blob && chunk.blob.size > 0) &&
        !(chunk.transcript !== undefined && chunk.transcript.trim().length > 0)
    ).length;
    setRetryingProgress(
      pendingTotal > 0 ? { voiceId: voice.id, current: 1, total: pendingTotal } : null
    );

    let runningTranscript = '';
    const savedPrefix = latestSource.preExistingDraft.trim();
    let pendingCompleted = 0;

    try {
      for (const chunk of orderedChunks) {
        const existingText = chunk.transcript?.trim() ?? '';
        if (
          chunk.transcript !== undefined &&
          (existingText.length > 0 || !chunk.blob || chunk.blob.size === 0)
        ) {
          if (existingText) {
            runningTranscript = runningTranscript
              ? `${runningTranscript} ${existingText}`
              : existingText;
          }
          continue;
        }
        if (!chunk.blob || chunk.blob.size === 0) continue;

        setRetryingProgress(
          pendingTotal > 0
            ? {
                voiceId: voice.id,
                current: Math.min(pendingTotal, pendingCompleted + 1),
                total: pendingTotal,
              }
            : null
        );
        const priorContext = [savedPrefix, runningTranscript].filter(Boolean).join(' ');
        try {
          const transcript = await onTranscribeAudio(
            chunk.blob,
            priorContext || undefined
          );
          const text = (transcript || '').trim();
          await pendingVoiceStore
            .markChunkTranscribed(voice.id, chunk.seq, text)
            .catch(() => {});
          pendingCompleted++;
          if (text) {
            runningTranscript = runningTranscript ? `${runningTranscript} ${text}` : text;
          }
        } catch (err) {
          const errMsg = (err as Error)?.message || 'Voice transcription failed.';
          const updated = await pendingVoiceStore
            .markChunkFailed(voice.id, chunk.seq, errMsg)
            .catch(() => null);
          if (chatIdRef.current === latestSource.chatId) {
            if (updated) {
              setFailedVoices((prev) =>
                prev.map((v) => (v.id === voice.id ? updated : v))
              );
            } else {
              await refreshFailedVoicesForChat(latestSource.chatId);
            }
          }
          return;
        }
      }

      const spoken = runningTranscript.trim();
      if (!spoken) {
        const latestRecord = await pendingVoiceStore.getRecording(voice.id).catch(() => null);
        const hasRetainedAudio = (latestRecord?.chunks || voice.chunks).some(
          (c) => Boolean(c.blob && c.blob.size > 0)
        );
        if (hasRetainedAudio) {
          const updated = await pendingVoiceStore
            .setStatus(
              voice.id,
              'failed',
              'Transcription returned empty text. Tap Resend voice to try again.'
            )
            .catch(() => null);
          if (chatIdRef.current === voice.chatId) {
            if (updated) {
              setFailedVoices((prev) =>
                prev.map((v) => (v.id === voice.id ? updated : v))
              );
            } else {
              await refreshFailedVoicesForChat(voice.chatId);
            }
          }
          return;
        }
        await pendingVoiceStore.delete(voice.id).catch(() => {});
        if (chatIdRef.current === voice.chatId) {
          setFailedVoices((prev) => prev.filter((v) => v.id !== voice.id));
          setMicError('No speech was detected in the recording.');
        }
        return;
      }

      if (isStreamingRef.current) {
        const updated = await pendingVoiceStore
          .setStatus(
            voice.id,
            'failed',
            'Wait for the current reply to finish, then tap Resend voice.'
          )
          .catch(() => null);
        if (chatIdRef.current === voice.chatId && updated) {
          setFailedVoices((prev) =>
            prev.map((v) => (v.id === voice.id ? updated : v))
          );
        }
        return;
      }

      const curDraft = latestInputRef.current.trim();
      const prefix = curDraft || savedPrefix;
      const finalText = prefix ? `${prefix} ${spoken}` : spoken;
      const atts = [...attachmentsRef.current];
      const useSearch = webSearchArmedRef.current;

      let dispatched = false;
      try {
        await onSendMessageRef.current(finalText, atts, useSearch, () => {
          dispatched = true;
          void pendingVoiceStore.delete(voice.id).catch(() => {});
          if (chatIdRef.current === voice.chatId) {
            setFailedVoices((prev) => prev.filter((v) => v.id !== voice.id));
            if (curDraft && curDraft === prefix) {
              latestInputRef.current = '';
              onChangeInputRef.current('');
            }
            onClearAttachmentsRef.current();
            onClearWebSearchRef.current();
          }
        });
        if (!dispatched) {
          await pendingVoiceStore.delete(voice.id).catch(() => {});
          if (chatIdRef.current === voice.chatId) {
            setFailedVoices((prev) => prev.filter((v) => v.id !== voice.id));
          }
        }
      } catch (sendErr) {
        if (!dispatched) {
          const errMsg = (sendErr as Error)?.message || 'Failed to send voice message.';
          const updated = await pendingVoiceStore
            .setStatus(voice.id, 'failed', errMsg)
            .catch(() => null);
          if (chatIdRef.current === voice.chatId) {
            if (updated) {
              setFailedVoices((prev) =>
                prev.map((v) => (v.id === voice.id ? updated : v))
              );
            } else {
              await refreshFailedVoicesForChat(voice.chatId);
            }
          }
        }
      }
    } finally {
      setRetryingVoiceId((curr) => (curr === voice.id ? null : curr));
      setRetryingProgress((curr) => (curr?.voiceId === voice.id ? null : curr));
    }
  };

  const submitMessage = async () => {
    if (isStreaming || isVoiceActive || isSubmittingRef.current) return;
    const text = input.trim();
    if (!text && attachments.length === 0) return;
    isSubmittingRef.current = true;
    setMicError(null);
    const submitChatId = chatId;
    const useSearch = webSearchArmed;
    const atts = [...attachments];
    let dispatched = false;
    onChangeInput('');
    try {
      await onSendMessage(text, atts, useSearch, () => {
        dispatched = true;
        isSubmittingRef.current = false;
        if (chatIdRef.current === submitChatId) {
          onClearAttachmentsRef.current();
          onClearWebSearchRef.current();
        }
      });
    } catch {
      if (!dispatched && chatIdRef.current === submitChatId) {
        onChangeInputRef.current(input);
      }
    } finally {
      isSubmittingRef.current = false;
    }
  };

  const savedQuestionNormalized = useMemo(
    () => new Set(savedQuestions.map((q) => q.question.trim().toLowerCase())),
    [savedQuestions]
  );

  const isFirstMessageMode = messages.length === 0 && streamingText === null;

  useEffect(() => {
    if (isFirstMessageMode) {
      setBotExitDir(Math.random() < 0.5 ? 1 : -1);
    }
  }, [isFirstMessageMode, chatId]);

  const waitingExitCustom = {
    dir: botExitDir,
    dist: Math.max(320, (scrollRef.current?.clientWidth || 720) * 0.62),
  };

  return (
    <MotionConfig reducedMotion="user">
      <div
        className="relative flex-1 min-h-0 flex flex-col bg-slate-50 dark:bg-slate-950 overflow-hidden"
        onDragOver={(e) => {
          e.preventDefault();
          setIsDraggingOver(true);
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node)) {
            setIsDraggingOver(false);
          }
        }}
        onDrop={handleDrop}
      >
        {/* Top dismissible error banner */}
        {errorBanner ? (
          <div
            role="alert"
            className="relative z-20 shrink-0 pt-14 px-4 pb-2.5 bg-red-50 dark:bg-red-950/70 border-b border-red-200 dark:border-red-900 flex items-center justify-between gap-3 text-sm text-red-800 dark:text-red-200"
          >
            <span className="truncate">{errorBanner}</span>
            <button
              type="button"
              onClick={onDismissError}
              aria-label="Dismiss error"
              className="h-7 w-7 inline-flex items-center justify-center rounded hover:bg-red-100 dark:hover:bg-red-900/60 shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        ) : null}

        {/* Top Area: Centered Cute Bot Buddy on empty chat -> Scrollable Message Feed once started */}
        <div
          ref={scrollRef}
          onScroll={handleScroll}
          className={
            isFirstMessageMode
              ? 'relative z-10 chat-scroll flex-1 min-h-0 overflow-y-auto overflow-x-hidden px-4 sm:px-8 pt-14 pb-3 flex flex-col items-center justify-end'
              : 'relative z-10 chat-scroll flex-1 min-h-0 overflow-y-auto overflow-x-hidden px-4 sm:px-6 lg:px-8 pt-16 pb-28'
          }
        >
          <AnimatePresence mode="popLayout" custom={waitingExitCustom}>
            {isFirstMessageMode ? (
              <motion.div
                key="waiting-bot-stage"
                custom={waitingExitCustom}
                variants={{
                  initial: { opacity: 0, scale: 0.96 },
                  animate: {
                    opacity: 1,
                    scale: 1,
                    transition: { duration: 0.32, ease: [0.22, 1, 0.36, 1] as const },
                  },
                  exit: (custom: { dir: 1 | -1; dist: number }) => ({
                    x: custom.dir * custom.dist,
                    rotate: custom.dir * 8,
                    opacity: [1, 1, 0],
                    transition: {
                      x: { duration: 0.84, ease: [0.22, 1, 0.36, 1] as const },
                      rotate: { duration: 0.84, ease: [0.22, 1, 0.36, 1] as const },
                      opacity: { duration: 0.84, times: [0, 0.68, 1], ease: 'linear' as const },
                    },
                  }),
                }}
                initial="initial"
                animate="animate"
                exit="exit"
                className="w-full flex justify-center pointer-events-auto"
              >
                <ChatWaitingHero
                  chatId={chatId}
                  inputValue={input}
                  isComposerFocused={isComposerFocused}
                  isRecording={isVoiceActive}
                  textareaRef={textareaRef}
                  onFocusComposer={() => {
                    textareaRef.current?.focus();
                  }}
                  onStopRecording={() => {
                    stopVoiceSession();
                  }}
                />
              </motion.div>
            ) : (
              <motion.div
                key="active-chat-feed"
                initial={{ opacity: 0, y: 12 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.48, delay: 0.12, ease: [0.22, 1, 0.36, 1] }}
                className="max-w-[78rem] mx-auto"
              >

          {messages.map((msg, idx) => {
            const prevMsg = idx > 0 ? messages[idx - 1] : null;
            const isSameSender =
              Boolean(prevMsg) &&
              !prevMsg?.memoryStage &&
              !msg.memoryStage &&
              prevMsg?.role === msg.role;
            const topGapClass = idx === 0 ? '' : isSameSender ? 'mt-1.5' : 'mt-3.5';

            if (msg.memoryStage) {
              const isMemoryTarget =
                contextMenu?.target.kind === 'message' &&
                contextMenu.target.messageId === msg.id;
              return (
                <div
                  key={msg.id}
                  onContextMenu={(e) =>
                    openChatContextMenu(e, {
                      kind: 'message',
                      messageId: msg.id,
                      selectedText: (window.getSelection()?.toString() || '').trim(),
                    })
                  }
                  className={`${topGapClass} max-w-[68rem] mx-auto p-3.5 rounded-xl border bg-white/80 dark:bg-slate-900/60 text-xs text-slate-600 dark:text-slate-300 space-y-1 transition-shadow ${
                    isMemoryTarget
                      ? 'border-red-300 dark:border-red-700 ring-2 ring-red-400/35'
                      : 'border-slate-200 dark:border-slate-800'
                  }`}
                >
                  <div className="flex items-center justify-between text-slate-500 dark:text-slate-400 font-medium">
                    <span>Legacy Embedded Memory · Stage {msg.memoryStage}</span>
                  </div>
                  <p className="leading-relaxed text-slate-700 dark:text-slate-300">{msg.content}</p>
                </div>
              );
            }

            const isUser = msg.role === 'user';
            const assistantSegments = !isUser ? splitAssistantMessageByQa(msg.content) : null;
            const hasInlineQa = Boolean(assistantSegments?.some((s) => s.type === 'qa'));
            const isMessageContextTarget =
              contextMenu?.target.kind === 'message' &&
              contextMenu.target.messageId === msg.id;
            const canDeleteSingleAtt = Boolean(
              msg.content.trim() || (msg.attachments?.length ?? 0) > 1
            );

            return (
              <div key={msg.id} className={`${topGapClass} flex flex-col ${isUser ? 'items-end' : 'items-start'}`}>
                <div
                  onContextMenu={(e) =>
                    openChatContextMenu(e, {
                      kind: 'message',
                      messageId: msg.id,
                      selectedText: (window.getSelection()?.toString() || '').trim(),
                    })
                  }
                  className={`${
                    isUser
                      ? 'max-w-[85%] px-1 py-0.5 text-slate-900 dark:text-slate-100 rounded-xl'
                      : 'max-w-[68rem] w-full rounded-xl px-4 py-2.5 border bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 border-slate-200 dark:border-slate-800'
                  } ${
                    isMessageContextTarget
                      ? 'ring-2 ring-red-400/45 dark:ring-red-500/45 transition-shadow'
                      : ''
                  }`}
                >
                  {hasInlineQa && assistantSegments ? (
                    <div className="space-y-3">
                      {assistantSegments.map((seg, sIdx) => {
                        if (seg.type === 'markdown') {
                          return (
                            <RichMessage
                              key={`${msg.id}_md_${sIdx}`}
                              content={seg.content}
                              variant="assistant"
                            />
                          );
                        }
                        const item = seg.suggestion;
                        const isChecked = savedQuestionNormalized.has(
                          item.question.trim().toLowerCase()
                        );
                        const qaSample = `${item.question} ${item.answer}`;
                        const qaDir = detectDominantDirection(qaSample, 'ltr');
                        const isPersianQa = /[\u0600-\u06FF]/.test(qaSample);
                        return (
                          <div
                            key={`${msg.id}_qa_${sIdx}`}
                            dir={qaDir}
                            className={`rounded-xl border p-3.5 transition-colors space-y-2 ${
                              isChecked
                                ? 'bg-sky-50/75 dark:bg-sky-950/40 border-sky-300 dark:border-sky-700'
                                : 'bg-slate-50/80 dark:bg-slate-950/55 border-slate-200 dark:border-slate-800'
                            }`}
                          >
                            <div className="flex items-start justify-between gap-3">
                              <div className="min-w-0 flex-1 flex items-start gap-2.5 text-[15px] leading-relaxed">
                                {item.marker ? (
                                  <span className="shrink-0 min-w-[1.45rem] h-[1.45rem] px-1 mt-0.5 rounded-md bg-sky-50 dark:bg-sky-950/60 border border-sky-200/85 dark:border-sky-800/75 text-xs font-semibold tabular-nums text-sky-700 dark:text-sky-300 inline-flex items-center justify-center">
                                    {item.marker}
                                  </span>
                                ) : null}
                                <div
                                  dir="auto"
                                  className="bidi-plaintext flex-1 min-w-0 font-medium text-slate-900 dark:text-slate-100"
                                >
                                  <RichInlineText
                                    text={item.question}
                                    variant="assistant"
                                    parentDir={qaDir}
                                  />
                                </div>
                              </div>
                              <label
                                title="Check to add to your Questions list & EXAM flashcards"
                                className={`shrink-0 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-xs font-medium cursor-pointer select-none transition-colors ${
                                  isChecked
                                    ? 'bg-sky-100/85 dark:bg-sky-900/55 border-sky-300 dark:border-sky-700 text-sky-800 dark:text-sky-200'
                                    : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:border-sky-300 dark:hover:border-sky-700'
                                }`}
                              >
                                <input
                                  type="checkbox"
                                  checked={isChecked}
                                  aria-label={`Save question to list: ${item.question}`}
                                  onChange={(e) => onToggleSuggestedQa(item, e.target.checked)}
                                  className="h-3.5 w-3.5 rounded border-slate-300 text-sky-600 focus:ring-sky-500 cursor-pointer"
                                />
                                <span>{isChecked ? 'Saved' : 'Save to list'}</span>
                              </label>
                            </div>

                            <div className="text-xs sm:text-[13.5px] text-slate-700 dark:text-slate-300 leading-relaxed ps-0.5">
                              <span className="font-semibold text-slate-700 dark:text-slate-300">
                                {isPersianQa ? 'پاسخ:' : 'Answer:'}{' '}
                              </span>
                              <div className="mt-1">
                                <RichMessage content={item.answer} variant="assistant" />
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <RichMessage
                      content={msg.content}
                      variant={isUser ? 'user' : 'assistant'}
                    />
                  )}

                  {/* Image & document attachments */}
                  {msg.attachments && msg.attachments.length > 0 ? (
                    <div className="mt-2.5 flex flex-wrap gap-2">
                      {msg.attachments
                        .filter((a) => a.kind === 'image' && a.dataUrl)
                        .map((img) => {
                          const isAttTarget =
                            contextMenu?.target.kind === 'messageAttachment' &&
                            contextMenu.target.messageId === msg.id &&
                            contextMenu.target.attachmentId === img.id;
                          return brokenImageIds[img.id] ? (
                            <div
                              key={img.id}
                              onContextMenu={(e) =>
                                openChatContextMenu(e, {
                                  kind: 'messageAttachment',
                                  messageId: msg.id,
                                  attachmentId: img.id,
                                  attachmentKind: 'image',
                                  canDeleteOnlyAttachment: canDeleteSingleAtt,
                                })
                              }
                              className={`inline-flex items-center gap-2 px-3 py-2 rounded-lg border bg-white dark:bg-slate-900 text-xs text-slate-700 dark:text-slate-200 ${
                                isAttTarget
                                  ? 'border-red-400 ring-2 ring-red-400/45'
                                  : 'border-slate-200 dark:border-slate-700'
                              }`}
                            >
                              <ImageIcon className="w-4 h-4 text-sky-600 dark:text-sky-400 shrink-0" />
                              <span className="max-w-[14rem] truncate">{img.name}</span>
                            </div>
                          ) : (
                            <button
                              key={img.id}
                              type="button"
                              onClick={() =>
                                setLightboxImage({ src: img.dataUrl!, name: img.name })
                              }
                              onContextMenu={(e) =>
                                openChatContextMenu(e, {
                                  kind: 'messageAttachment',
                                  messageId: msg.id,
                                  attachmentId: img.id,
                                  attachmentKind: 'image',
                                  canDeleteOnlyAttachment: canDeleteSingleAtt,
                                })
                              }
                              aria-label={`Zoom image ${img.name}`}
                              className={`group relative rounded-lg overflow-hidden border bg-white dark:bg-slate-950 focus-visible:outline-2 focus-visible:outline-sky-500 ${
                                isAttTarget
                                  ? 'border-red-400 ring-2 ring-red-400/45'
                                  : 'border-slate-200 dark:border-slate-700'
                              }`}
                            >
                              <img
                                src={img.dataUrl}
                                alt={img.name}
                                referrerPolicy="no-referrer"
                                onError={() =>
                                  setBrokenImageIds((prev) => ({ ...prev, [img.id]: true }))
                                }
                                className="h-32 w-48 object-cover transition-transform duration-150 group-hover:scale-105"
                              />
                            </button>
                          );
                        })}
                      {msg.attachments
                        .filter((a) => a.kind === 'text' && a.textContent)
                        .map((docAtt) => {
                          const isDocTarget =
                            contextMenu?.target.kind === 'messageAttachment' &&
                            contextMenu.target.messageId === msg.id &&
                            contextMenu.target.attachmentId === docAtt.id;
                          return (
                            <button
                              key={docAtt.id}
                              type="button"
                              onClick={() =>
                                setPreviewTextDoc({
                                  name: docAtt.name,
                                  content: docAtt.textContent || '',
                                })
                              }
                              onContextMenu={(e) =>
                                openChatContextMenu(e, {
                                  kind: 'messageAttachment',
                                  messageId: msg.id,
                                  attachmentId: docAtt.id,
                                  attachmentKind: 'file',
                                  canDeleteOnlyAttachment: canDeleteSingleAtt,
                                })
                              }
                              aria-label={`Preview attached file ${docAtt.name}`}
                              className={`inline-flex items-center gap-2 px-3 py-2 rounded-lg border bg-white dark:bg-slate-900 hover:border-sky-300 dark:hover:border-sky-700 text-xs font-medium text-slate-700 dark:text-slate-200 transition-colors focus-visible:outline-2 focus-visible:outline-sky-500 ${
                                isDocTarget
                                  ? 'border-red-400 ring-2 ring-red-400/45'
                                  : 'border-slate-200 dark:border-slate-700'
                              }`}
                            >
                              <FileText className="w-4 h-4 text-sky-600 dark:text-sky-400 shrink-0" />
                              <span className="max-w-[15rem] truncate">{docAtt.name}</span>
                            </button>
                          );
                        })}
                    </div>
                  ) : null}

                </div>
              </div>
            );
          })}

          {/* Live streaming assistant reply */}
          {streamingText !== null ? (
            <div
              className={`${
                messages.length === 0
                  ? ''
                  : !messages[messages.length - 1]?.memoryStage &&
                    messages[messages.length - 1]?.role === 'assistant'
                  ? 'mt-1.5'
                  : 'mt-3.5'
              } flex flex-col items-start`}
            >
              <div className="max-w-[68rem] w-full rounded-xl px-4 py-2.5 border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100">
                {streamingText ? (
                  <RichMessage
                    content={streamingText}
                    variant="assistant"
                  />
                ) : (
                  <div className="inline-flex items-center gap-2 text-sm text-slate-500 dark:text-slate-400">
                    <Loader2 className="w-4 h-4 animate-spin text-sky-600" />
                    <span>Thinking…</span>
                  </div>
                )}
              </div>
            </div>
          ) : null}
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        {/* Drag-over indicator */}
        {isDraggingOver ? (
          <div className="absolute inset-4 z-30 rounded-xl border-2 border-dashed border-sky-500 bg-sky-50/90 dark:bg-sky-950/85 flex items-center justify-center pointer-events-none">
            <p className="font-display text-base font-semibold text-sky-800 dark:text-sky-200">
              Drop images, PDFs, Word (.docx), or text files to attach
            </p>
          </div>
        ) : null}

        {/* Hidden file input for attaching files from the composer */}
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept={ACCEPTED_CHAT_FILE_INPUT}
          aria-label="Choose files to attach"
          className="hidden"
          onChange={(e) => {
            if (e.target.files?.length) {
              void onProcessFiles(e.target.files);
            }
            e.target.value = '';
          }}
        />

        {/* Persistent Prompt Bar: centered on first message, floats directly over the scroll feed once active */}
        <motion.footer
          layout="position"
          transition={{
            layout: {
              duration: messages.length <= 1 ? 0.78 : 0.22,
              ease: [0.22, 1, 0.36, 1],
            },
          }}
          className={
            isFirstMessageMode
              ? 'pointer-events-none relative z-20 shrink-0 w-full max-w-[44rem] mx-auto px-4 sm:px-8 pt-0 pb-[max(8px,env(safe-area-inset-bottom))] flex flex-col gap-2 select-none transition-[max-width,padding] duration-[780ms] ease-[cubic-bezier(0.22,1,0.36,1)]'
              : 'pointer-events-none absolute bottom-0 inset-x-0 z-20 w-full max-w-[120rem] mx-auto px-3 sm:px-4 pb-[max(14px,env(safe-area-inset-bottom))] flex flex-col gap-2 select-none transition-[max-width,padding] duration-[780ms] ease-[cubic-bezier(0.22,1,0.36,1)]'
          }
        >
          {/* Jump-to-bottom button anchored independently above the composer footer so toggling it never shifts the text box */}
          <AnimatePresence>
            {!isFirstMessageMode && showJumpBottom ? (
              <motion.button
                key="jump-to-bottom-btn"
                type="button"
                onClick={() => scrollToBottom('smooth')}
                aria-label="Jump to bottom"
                initial={{ opacity: 0, y: 6, scale: 0.96 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: 6, scale: 0.96 }}
                transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
                className="pointer-events-auto absolute bottom-full right-4 sm:right-5 mb-2 h-9 px-3 rounded-full border border-slate-200 dark:border-slate-700 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md shadow-md text-xs font-medium text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                <ArrowDown className="w-3.5 h-3.5" />
                <span>Jump to bottom</span>
              </motion.button>
            ) : null}
          </AnimatePresence>
          {isSearchingWeb ||
          Boolean(fileProcessingStatus) ||
          webSearchArmed ||
          attachments.length > 0 ? (
            <div className="pointer-events-auto rounded-xl border border-slate-200/80 dark:border-slate-700/80 bg-white/85 dark:bg-slate-900/85 backdrop-blur-md shadow-[0_6px_22px_-6px_rgba(15,23,42,0.12)] px-3 py-2 space-y-2">
              {fileProcessingStatus ? (
                <div className="flex items-center gap-2 text-xs text-sky-700 dark:text-sky-300 font-medium">
                  <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                  <span>{fileProcessingStatus}</span>
                </div>
              ) : null}

              {isSearchingWeb ? (
                <div className="flex items-center gap-2 text-xs text-sky-700 dark:text-sky-300 font-medium">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Searching the web with Tavily before sending…</span>
                </div>
              ) : webSearchArmed ? (
                <div className="text-xs text-sky-700 dark:text-sky-300 font-medium">
                  Web search enabled — next message will include live Tavily results.
                </div>
              ) : null}

              {attachments.length > 0 ? (
                <div className="flex flex-wrap gap-2">
                  {attachments.map((att) =>
                    att.kind === 'image' && att.dataUrl ? (
                      <div
                        key={att.id}
                        onContextMenu={(e) =>
                          openChatContextMenu(e, {
                            kind: 'pendingAttachment',
                            attachmentId: att.id,
                            attachmentKind: 'image',
                          })
                        }
                        className="relative group rounded-lg border border-slate-200 dark:border-slate-700 overflow-hidden bg-slate-50 dark:bg-slate-800"
                      >
                        {brokenImageIds[att.id] ? (
                          <div className="h-14 px-2.5 flex items-center gap-1.5 text-xs text-slate-700 dark:text-slate-200 pr-7">
                            <ImageIcon className="w-4 h-4 text-sky-600 dark:text-sky-400 shrink-0" />
                            <span className="max-w-[9rem] truncate">{att.name}</span>
                          </div>
                        ) : (
                          <img
                            src={att.dataUrl}
                            alt={att.name}
                            title={att.name}
                            referrerPolicy="no-referrer"
                            onError={() =>
                              setBrokenImageIds((prev) => ({ ...prev, [att.id]: true }))
                            }
                            className="h-14 w-20 object-cover"
                          />
                        )}
                        <button
                          type="button"
                          onClick={() => onRemoveAttachment(att.id)}
                          aria-label={`Remove ${att.name}`}
                          className="absolute top-1 right-1 h-5 w-5 rounded-full bg-slate-900/75 text-white inline-flex items-center justify-center hover:bg-slate-900"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </div>
                    ) : (
                      <div
                        key={att.id}
                        onContextMenu={(e) =>
                          openChatContextMenu(e, {
                            kind: 'pendingAttachment',
                            attachmentId: att.id,
                            attachmentKind: 'file',
                          })
                        }
                        className="relative group inline-flex items-center gap-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 pl-2.5 pr-7 py-2 text-xs text-slate-700 dark:text-slate-200"
                      >
                        <button
                          type="button"
                          onClick={() =>
                            setPreviewTextDoc({
                              name: att.name,
                              content: att.textContent || '',
                            })
                          }
                          aria-label={`Preview ${att.name}`}
                          className="inline-flex items-center gap-1.5 text-left hover:text-sky-700 dark:hover:text-sky-300"
                        >
                          <FileText className="w-4 h-4 text-sky-600 dark:text-sky-400 shrink-0" />
                          <span className="max-w-[12rem] truncate font-medium">{att.name}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onRemoveAttachment(att.id)}
                          aria-label={`Remove ${att.name}`}
                          className="absolute top-1/2 -translate-y-1/2 right-1.5 h-5 w-5 rounded-full bg-slate-200/80 dark:bg-slate-700 text-slate-700 dark:text-slate-200 inline-flex items-center justify-center hover:bg-slate-300 dark:hover:bg-slate-600"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </div>
                    )
                  )}
                </div>
              ) : null}
            </div>
          ) : null}

          <div ref={composerStageRef} className="w-full flex flex-col items-center">
            <form
              ref={composerFormRef}
              style={{
                ...({ '--ferro-orb-size': `${adaptiveOrbSize}px` } as CSSProperties),
                ...morphBoxStyle,
              }}
              onSubmit={(e) => {
                e.preventDefault();
                void submitMessage();
              }}
              className={`ferro-box-shell pointer-events-auto relative border flex flex-col ${
                morphPhase === 'active'
                  ? 'is-morph-active'
                  : morphPhase === 'entering'
                    ? 'is-morph-entering'
                    : `${morphPhase === 'exiting' ? 'is-morph-exiting ' : ''}backdrop-blur-md ${
                        micError
                          ? 'border-red-300/85 dark:border-red-500/45 bg-white/85 dark:bg-slate-900/85 shadow-[0_6px_22px_-6px_rgba(239,68,68,0.16)]'
                          : failedVoices.length > 0
                            ? 'border-amber-300/70 dark:border-amber-500/35 bg-white/85 dark:bg-slate-900/85 shadow-[0_6px_22px_-6px_rgba(15,23,42,0.12)]'
                            : `bg-white/80 dark:bg-slate-900/80 focus-within:border-slate-300 dark:focus-within:border-slate-600 focus-within:shadow-[0_10px_28px_-10px_rgba(15,23,42,0.14)] ${
                                isFirstMessageMode
                                  ? 'border-slate-200/90 dark:border-slate-700/80 shadow-[0_8px_24px_-10px_rgba(15,23,42,0.1)]'
                                  : 'border-slate-200/80 dark:border-slate-700/80 shadow-[0_6px_22px_-6px_rgba(15,23,42,0.12)]'
                              }`
                      }`
              }`}
            >
              <div
                className="ferro-voice-box flex-1 flex flex-col justify-center"
                onClick={isVoiceActive ? handleFerroOrbClick : undefined}
                role={isVoiceActive ? 'button' : undefined}
                tabIndex={isVoiceActive ? 0 : undefined}
                aria-label={isVoiceActive ? 'Voice orb: click to send or stop' : undefined}
                onKeyDown={
                  isVoiceActive
                    ? (e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          handleFerroOrbClick();
                        }
                      }
                    : undefined
                }
              >
                <FerrofluidOrb
                  isActive={isVoiceActive}
                  phase={morphPhase}
                  mode={voiceMode}
                  inputLevelRef={inputLevelRef}
                  outputLevelRef={outputLevelRef}
                />

                <div className="ferro-input-layer flex flex-col">
                  <AnimatePresence initial={false}>
                    {failedVoices.length > 0 && !isVoiceActive ? (
                      <motion.div
                        key="integrated-failed-voices"
                        initial={{ height: 0, opacity: 0 }}
                        animate={{ height: 'auto', opacity: 1 }}
                        exit={{ height: 0, opacity: 0 }}
                        transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
                        className="overflow-hidden border-b border-amber-500/15 dark:border-amber-400/15 bg-amber-50/70 dark:bg-amber-500/[0.06]"
                      >
                        <div className="divide-y divide-amber-500/10 dark:divide-amber-400/10">
                          {failedVoices.map((voice) => {
                            const isRetryingThis = retryingVoiceId === voice.id;
                            const durationText =
                              voice.totalDurationMs > 0
                                ? formatVoiceDurationShort(voice.totalDurationMs)
                                : '';
                            return (
                              <div
                                key={voice.id}
                                onContextMenu={(e) =>
                                  openChatContextMenu(e, {
                                    kind: 'failedVoice',
                                    voiceId: voice.id,
                                  })
                                }
                                className="flex items-center justify-between gap-3 pl-[14px] pr-2 py-1.5"
                              >
                                <div className="min-w-0 flex-1 flex items-center gap-2">
                                  <Mic className="w-3.5 h-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
                                  <div className="min-w-0 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                                    <span className="text-xs font-medium text-slate-800 dark:text-slate-100 whitespace-nowrap tabular-nums">
                                      Voice not sent{durationText ? ` · ${durationText}` : ''}
                                    </span>
                                    {voice.lastError ? (
                                      <span
                                        title={voice.lastError}
                                        className="text-[11.5px] text-amber-700/90 dark:text-amber-300/80 truncate max-w-[28rem]"
                                      >
                                        {voice.lastError}
                                      </span>
                                    ) : null}
                                  </div>
                                </div>
                                <div className="flex items-center gap-1 shrink-0">
                                  <button
                                    type="button"
                                    onClick={() => void handleResendVoice(voice)}
                                    disabled={
                                      Boolean(retryingVoiceId) ||
                                      isVoiceActive ||
                                      isCheckingInternet ||
                                      isStreaming
                                    }
                                    className="h-7 px-3 rounded-lg bg-amber-600 hover:bg-amber-700 dark:bg-amber-500 dark:hover:bg-amber-400 text-white dark:text-slate-950 text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-55 transition-colors cursor-pointer whitespace-nowrap"
                                  >
                                    {isRetryingThis ? (
                                      <>
                                        <Loader2 className="w-3 h-3 animate-spin" />
                                        <span>
                                          {retryingProgress?.voiceId === voice.id &&
                                          retryingProgress.total > 1
                                            ? `Sending ${retryingProgress.current}/${retryingProgress.total}…`
                                            : 'Sending…'}
                                        </span>
                                      </>
                                    ) : (
                                      <>
                                        <RotateCw className="w-3 h-3" />
                                        <span>Resend voice</span>
                                      </>
                                    )}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => void handleDiscardFailedVoice(voice.id)}
                                    disabled={isRetryingThis}
                                    aria-label="Discard failed voice"
                                    title="Discard saved voice"
                                    className="h-7 w-7 rounded-lg hover:bg-amber-500/15 text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-100 inline-flex items-center justify-center disabled:opacity-40 transition-colors"
                                  >
                                    <X className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </motion.div>
                    ) : null}
                  </AnimatePresence>

                  <div className="relative w-full min-h-10 flex items-end gap-1.5 py-[3px] pl-[14px] pr-[5px]">
                    <AnimatePresence>
                      {micError && !isVoiceActive ? (
                        <motion.div
                          key={micError}
                          role="status"
                          aria-live="polite"
                          onClick={() => {
                            setMicError(null);
                            textareaRef.current?.focus();
                          }}
                          initial={{ opacity: 0, y: 6, filter: 'blur(3px)' }}
                          animate={{ opacity: 1, y: 0, filter: 'blur(0px)' }}
                          exit={{ opacity: 0, y: -5, filter: 'blur(3px)' }}
                          transition={{ duration: 0.28, ease: [0.22, 1, 0.36, 1] }}
                          className={`bidi-plaintext absolute inset-y-0 left-[14px] ${
                            isStreaming ? 'right-[142px]' : 'right-[74px]'
                          } z-[2] flex items-center cursor-text select-none`}
                        >
                          <span className="text-[12.5px] sm:text-[13.5px] leading-snug text-red-600 dark:text-red-400 font-medium line-clamp-2">
                            {micError}
                          </span>
                        </motion.div>
                      ) : null}
                    </AnimatePresence>

                    <label htmlFor="chat-composer-input" className="sr-only">
                      Ask your study tutor
                    </label>
                    <textarea
                      id="chat-composer-input"
                      ref={textareaRef}
                      dir="auto"
                      rows={1}
                      value={input}
                      onFocus={() => setIsComposerFocused(true)}
                      onBlur={() => setIsComposerFocused(false)}
                      onChange={(e) => {
                        if (micError) setMicError(null);
                        onChangeInput(e.target.value);
                      }}
                      onPaste={handlePaste}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.shiftKey) {
                          e.preventDefault();
                          void submitMessage();
                          return;
                        }
                        const undoPressed = isUndoShortcut(e);
                        const redoPressed = !undoPressed && isRedoShortcut(e);
                        if (
                          (undoPressed || redoPressed) &&
                          e.key.toLowerCase() !== 'z' &&
                          e.key.toLowerCase() !== 'y' &&
                          typeof document.execCommand === 'function'
                        ) {
                          e.preventDefault();
                          document.execCommand(undoPressed ? 'undo' : 'redo');
                        }
                      }}
                      placeholder="Ask a question..."
                      className={`bidi-plaintext flex-1 min-w-0 self-center min-h-8 resize-none overflow-hidden border-0 bg-transparent py-[5px] text-[13.5px] leading-[22px] text-[#0f172a] dark:text-slate-100 placeholder:text-[#94a3b8] dark:placeholder:text-slate-500 focus:outline-none transition-opacity duration-250 ${
                        isVoiceActive || Boolean(micError) ? 'opacity-0 pointer-events-none' : ''
                      }`}
                    />
                    {isStreaming && !isVoiceActive ? (
                      <button
                        type="button"
                        onClick={onCancelStream}
                        aria-label="Stop generating"
                        title="Stop generating"
                        className="relative z-[2] h-[30px] mb-[1px] px-2.5 rounded-lg bg-slate-800 dark:bg-slate-700 hover:bg-slate-900 text-white text-xs font-medium inline-flex items-center gap-1.5 shrink-0 transition-colors"
                      >
                        <Square className="w-3 h-3 fill-current" />
                        <span>Stop</span>
                      </button>
                    ) : null}
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      disabled={Boolean(fileProcessingStatus) || isVoiceActive}
                      aria-label="Attach files"
                      title="Attach images, PDF, Word (.docx), or text files"
                      className={`relative z-[2] w-[30px] h-[30px] mb-[1px] rounded-lg border border-transparent bg-transparent text-[#64748b] dark:text-slate-400 hover:bg-[#f1f5f9] dark:hover:bg-slate-800 hover:text-[#0f172a] dark:hover:text-slate-100 disabled:opacity-50 inline-flex items-center justify-center shrink-0 transition-all duration-150 focus-visible:outline-2 focus-visible:outline-sky-600 ${
                        isVoiceActive ? 'opacity-0 pointer-events-none' : ''
                      }`}
                    >
                      <Paperclip className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={handleToggleMic}
                      disabled={isCheckingInternet}
                      aria-pressed={isVoiceActive}
                      aria-label={
                        isCheckingInternet
                          ? 'Checking internet connection'
                          : 'Start live voice mode'
                      }
                      title={
                        isCheckingInternet
                          ? 'Checking internet connection…'
                          : 'Start live voice mode'
                      }
                      className="relative z-[2] w-[30px] h-[30px] mb-[1px] rounded-lg border border-transparent bg-transparent text-[#64748b] dark:text-slate-400 hover:bg-[#f1f5f9] dark:hover:bg-slate-800 hover:text-sky-600 dark:hover:text-sky-400 inline-flex items-center justify-center shrink-0 transition-all duration-200 active:scale-[0.94] focus-visible:outline-2 focus-visible:outline-sky-600 cursor-pointer"
                    >
                      {isCheckingInternet ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <Mic className="w-4 h-4" />
                      )}
                    </button>
                  </div>
                </div>
              </div>
            </form>
          </div>
        </motion.footer>

        {/* Bottom balance spacer keeps Hero + Composer centered when empty, collapses on first message */}
        <div
          aria-hidden="true"
          className={
            isFirstMessageMode
              ? 'flex-[0.85] min-h-4 pointer-events-none'
              : 'h-0 overflow-hidden pointer-events-none'
          }
        />

        {/* Image Zoom Lightbox */}
        {lightboxImage ? (
          <div
            className="fixed inset-0 z-50 bg-slate-950/80 flex items-center justify-center p-6"
            onClick={() => setLightboxImage(null)}
          >
            <div
              className="relative max-w-6xl max-h-[90vh] flex flex-col items-center gap-3"
              onClick={(e) => e.stopPropagation()}
            >
              <button
                type="button"
                onClick={() => setLightboxImage(null)}
                aria-label="Close image zoom"
                className="self-end h-9 px-3 rounded-lg bg-slate-900/90 text-white text-xs font-medium inline-flex items-center gap-1.5 hover:bg-slate-800"
              >
                <X className="w-4 h-4" />
                <span>Close</span>
              </button>
              <img
                src={lightboxImage.src}
                alt={lightboxImage.name}
                referrerPolicy="no-referrer"
                className="max-w-full max-h-[80vh] rounded-xl bg-white object-contain shadow-2xl"
              />
              <div className="text-xs text-slate-300">{lightboxImage.name}</div>
            </div>
          </div>
        ) : null}
        {/* Text Document Preview Modal */}
        {previewTextDoc ? (
          <div
            role="dialog"
            aria-modal="true"
            aria-label={`Preview ${previewTextDoc.name}`}
            className="fixed inset-0 z-50 bg-slate-950/75 flex items-center justify-center p-6"
            onClick={() => setPreviewTextDoc(null)}
          >
            <div
              className="relative w-full max-w-2xl max-h-[82vh] rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-2xl flex flex-col overflow-hidden"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
                <div className="flex items-center gap-2 min-w-0">
                  <FileText className="w-4 h-4 text-sky-600 dark:text-sky-400 shrink-0" />
                  <span className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                    {previewTextDoc.name}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setPreviewTextDoc(null)}
                  aria-label="Close file preview"
                  className="h-7 w-7 rounded-md text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center justify-center shrink-0"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <pre className="doc-scroll flex-1 min-h-0 overflow-y-auto p-4 text-xs leading-relaxed text-slate-800 dark:text-slate-200 whitespace-pre-wrap break-words font-mono">
                {previewTextDoc.content}
              </pre>
            </div>
          </div>
        ) : null}
        {/* Right-Click Context Menu Popup */}
        {contextMenu && typeof document !== 'undefined'
          ? createPortal(
              <div
                ref={contextMenuRef}
                role="menu"
                aria-label="Chat item actions"
                onContextMenu={(e) => e.preventDefault()}
                style={{
                  left: `${
                    contextMenuCoords?.left ??
                    clampContextMenuPosition(
                      contextMenu.clientX,
                      contextMenu.clientY,
                      156,
                      44,
                      typeof window !== 'undefined' ? window.innerWidth : 1200,
                      typeof window !== 'undefined' ? window.innerHeight : 800
                    ).left
                  }px`,
                  top: `${
                    contextMenuCoords?.top ??
                    clampContextMenuPosition(
                      contextMenu.clientX,
                      contextMenu.clientY,
                      156,
                      44,
                      typeof window !== 'undefined' ? window.innerWidth : 1200,
                      typeof window !== 'undefined' ? window.innerHeight : 800
                    ).top
                  }px`,
                }}
                className="fixed z-[75] min-w-[7.25rem] rounded-lg border border-slate-200/95 dark:border-slate-700/90 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md shadow-[0_10px_28px_-6px_rgba(15,23,42,0.22)] p-1 flex flex-col gap-0.5 select-none"
              >
                {contextMenu.target.kind === 'message' ? (
                  <>
                    {contextMenu.target.selectedText ? (
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          const txt = contextMenu.target.kind === 'message'
                            ? contextMenu.target.selectedText
                            : '';
                          if (txt) {
                            void navigator.clipboard?.writeText(txt).catch(() => {});
                          }
                          setContextMenu(null);
                        }}
                        className="w-full px-2.5 py-1.5 rounded-md text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center gap-2 transition-colors cursor-pointer"
                      >
                        <Copy className="w-3.5 h-3.5 shrink-0 text-slate-500 dark:text-slate-400" />
                        <span>Copy</span>
                      </button>
                    ) : null}
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        const targetMsgId =
                          contextMenu.target.kind === 'message'
                            ? contextMenu.target.messageId
                            : null;
                        setContextMenu(null);
                        if (targetMsgId) {
                          void onDeleteMessage(targetMsgId);
                        }
                      }}
                      className="w-full px-2.5 py-1.5 rounded-md text-xs font-medium text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/50 inline-flex items-center gap-2 transition-colors cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5 shrink-0" />
                      <span>Delete</span>
                    </button>
                  </>
                ) : contextMenu.target.kind === 'messageAttachment' ? (
                  <>
                    {contextMenu.target.canDeleteOnlyAttachment ? (
                      <>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            const tgt = contextMenu.target;
                            setContextMenu(null);
                            if (tgt.kind === 'messageAttachment') {
                              void onDeleteMessageAttachment(
                                tgt.messageId,
                                tgt.attachmentId
                              );
                            }
                          }}
                          className="w-full px-2.5 py-1.5 rounded-md text-xs font-medium text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/50 inline-flex items-center gap-2 transition-colors cursor-pointer whitespace-nowrap"
                        >
                          <Trash2 className="w-3.5 h-3.5 shrink-0" />
                          <span>
                            Delete{' '}
                            {contextMenu.target.attachmentKind === 'image'
                              ? 'image'
                              : 'file'}
                          </span>
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            const tgt = contextMenu.target;
                            setContextMenu(null);
                            if (tgt.kind === 'messageAttachment') {
                              void onDeleteMessage(tgt.messageId);
                            }
                          }}
                          className="w-full px-2.5 py-1.5 rounded-md text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center gap-2 transition-colors cursor-pointer whitespace-nowrap"
                        >
                          <Trash2 className="w-3.5 h-3.5 shrink-0 text-slate-500 dark:text-slate-400" />
                          <span>Delete message</span>
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          const tgt = contextMenu.target;
                          setContextMenu(null);
                          if (tgt.kind === 'messageAttachment') {
                            void onDeleteMessageAttachment(
                              tgt.messageId,
                              tgt.attachmentId
                            );
                          }
                        }}
                        className="w-full px-2.5 py-1.5 rounded-md text-xs font-medium text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/50 inline-flex items-center gap-2 transition-colors cursor-pointer whitespace-nowrap"
                      >
                        <Trash2 className="w-3.5 h-3.5 shrink-0" />
                        <span>Delete</span>
                      </button>
                    )}
                  </>
                ) : contextMenu.target.kind === 'pendingAttachment' ? (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      const tgt = contextMenu.target;
                      setContextMenu(null);
                      if (tgt.kind === 'pendingAttachment') {
                        onRemoveAttachment(tgt.attachmentId);
                      }
                    }}
                    className="w-full px-2.5 py-1.5 rounded-md text-xs font-medium text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/50 inline-flex items-center gap-2 transition-colors cursor-pointer whitespace-nowrap"
                  >
                    <Trash2 className="w-3.5 h-3.5 shrink-0" />
                    <span>Delete</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      const tgt = contextMenu.target;
                      setContextMenu(null);
                      if (tgt.kind === 'failedVoice') {
                        void handleDiscardFailedVoice(tgt.voiceId);
                      }
                    }}
                    className="w-full px-2.5 py-1.5 rounded-md text-xs font-medium text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/50 inline-flex items-center gap-2 transition-colors cursor-pointer whitespace-nowrap"
                  >
                    <Trash2 className="w-3.5 h-3.5 shrink-0" />
                    <span>Delete</span>
                  </button>
                )}
              </div>,
              document.body
            )
          : null}
      </div>
    </MotionConfig>
  );
}
