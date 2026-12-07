import { useCallback, useEffect, useRef, useState } from 'react';
import { Loader2, LogIn, LogOut, Monitor, Moon, Square, Sun, Volume2, X } from 'lucide-react';
import type { GeminiModel, ThemeMode, ThinkingLevel, TtsVoice } from '../types/talk';
import { base64ToUint8Array, pcm16BytesToFloat32 } from '../utils/audioMath';

interface SettingsModalProps {
  isOpen: boolean;
  currentTheme: ThemeMode;
  currentGeminiModel: GeminiModel;
  currentThinkingLevel: ThinkingLevel;
  currentTtsVoice: TtsVoice;
  isFirebaseConnected: boolean;
  userDisplayName?: string | null;
  userEmail?: string | null;
  onSignInWithGoogle: () => Promise<void>;
  onSignOut: () => Promise<void>;
  onSave: (theme: ThemeMode, geminiModel: GeminiModel, ttsVoice: TtsVoice) => void;
  onClose: () => void;
}

const THEME_OPTIONS: Array<{ value: ThemeMode; label: string; icon: typeof Monitor }> = [
  { value: 'system', label: 'System', icon: Monitor },
  { value: 'light', label: 'Light', icon: Sun },
  { value: 'dark', label: 'Dark', icon: Moon },
];

const GEMINI_MODEL_OPTIONS: Array<{
  value: GeminiModel;
  label: string;
  description: string;
}> = [
  {
    value: 'gemini-4-hydrogen',
    label: 'Gemini 4 Hydrogen',
    description: 'Default · balanced reasoning, supports Extra High thinking',
  },
  {
    value: 'gemini-3.5-flash-lite',
    label: 'Gemini 3.5 Flash Lite',
    description: 'Lightweight & low-latency for fast chat and memory updates',
  },
  {
    value: 'gemini-3.8-flash',
    label: 'Gemini 3.8 Flash',
    description: 'Fast general-purpose Flash model for chat and memory',
  },
];

const TTS_VOICE_OPTIONS: Array<{
  value: TtsVoice;
  label: string;
  description: string;
}> = [
  {
    value: 'Zephyr',
    label: 'Zephyr',
    description: 'Bright, balanced & clear (Default)',
  },
  {
    value: 'Kore',
    label: 'Kore',
    description: 'Warm, calm & articulate',
  },
  {
    value: 'Puck',
    label: 'Puck',
    description: 'Upbeat, lively & expressive',
  },
  {
    value: 'Charon',
    label: 'Charon',
    description: 'Deep, steady & informative',
  },
  {
    value: 'Fenrir',
    label: 'Fenrir',
    description: 'Bold, resonant & energetic',
  },
];

export function SettingsModal({
  isOpen,
  currentTheme,
  currentGeminiModel,
  currentThinkingLevel,
  currentTtsVoice,
  isFirebaseConnected,
  userDisplayName,
  userEmail,
  onSignInWithGoogle,
  onSignOut,
  onSave,
  onClose,
}: SettingsModalProps) {
  const [draftTheme, setDraftTheme] = useState<ThemeMode>(currentTheme);
  const [draftGeminiModel, setDraftGeminiModel] = useState<GeminiModel>(currentGeminiModel);
  const [draftTtsVoice, setDraftTtsVoice] = useState<TtsVoice>(currentTtsVoice);
  const [previewingVoice, setPreviewingVoice] = useState<TtsVoice | null>(null);
  const [loadingPreviewVoice, setLoadingPreviewVoice] = useState<TtsVoice | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);

  const previewGenRef = useRef(0);
  const previewAbortRef = useRef<AbortController | null>(null);
  const previewAudioCtxRef = useRef<AudioContext | null>(null);
  const previewSourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());

  const stopVoicePreview = useCallback(() => {
    previewGenRef.current += 1;
    if (previewAbortRef.current) {
      previewAbortRef.current.abort();
      previewAbortRef.current = null;
    }
    for (const source of previewSourcesRef.current) {
      try {
        source.onended = null;
        source.stop();
        source.disconnect();
      } catch {
        // ignore stopped source
      }
    }
    previewSourcesRef.current.clear();
    setPreviewingVoice(null);
    setLoadingPreviewVoice(null);
  }, []);

  useEffect(() => {
    if (isOpen) {
      setDraftTheme(currentTheme);
      setDraftGeminiModel(currentGeminiModel);
      setDraftTtsVoice(currentTtsVoice);
      setPreviewError(null);
    } else {
      stopVoicePreview();
    }
  }, [isOpen, currentTheme, currentGeminiModel, currentTtsVoice, stopVoicePreview]);

  useEffect(() => {
    return () => {
      stopVoicePreview();
      if (previewAudioCtxRef.current) {
        void previewAudioCtxRef.current.close().catch(() => {});
        previewAudioCtxRef.current = null;
      }
    };
  }, [stopVoicePreview]);

  const handleClose = useCallback(() => {
    stopVoicePreview();
    onClose();
  }, [onClose, stopVoicePreview]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') handleClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, handleClose]);

  const handlePreviewVoice = async (voice: TtsVoice) => {
    if (previewingVoice === voice || loadingPreviewVoice === voice) {
      stopVoicePreview();
      return;
    }

    stopVoicePreview();
    setPreviewError(null);
    const playGen = previewGenRef.current;
    const controller = new AbortController();
    previewAbortRef.current = controller;
    setLoadingPreviewVoice(voice);

    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!previewAudioCtxRef.current) {
        previewAudioCtxRef.current = new AudioCtx({ sampleRate: 24000 });
      }
      const ctx = previewAudioCtxRef.current;
      if (ctx.state === 'suspended') {
        await ctx.resume().catch(() => {});
      }

      const res = await fetch('/api/tts/stream', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: `Hi, I am ${voice}, ready to help you study.`,
          voiceName: voice,
        }),
        signal: controller.signal,
      });

      if (!res.ok || !res.body) {
        throw new Error('Voice preview unavailable.');
      }

      if (playGen !== previewGenRef.current) return;
      setLoadingPreviewVoice(null);
      setPreviewingVoice(voice);

      let nextStartAt = ctx.currentTime + 0.03;
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      const schedulePcmBase64 = (base64Audio: string) => {
        if (playGen !== previewGenRef.current) return;
        const bytes = base64ToUint8Array(base64Audio);
        const samples = pcm16BytesToFloat32(bytes);
        if (samples.length === 0) return;

        const audioBuffer = ctx.createBuffer(1, samples.length, 24000);
        audioBuffer.getChannelData(0).set(samples);

        const source = ctx.createBufferSource();
        source.buffer = audioBuffer;
        source.connect(ctx.destination);

        const startAt = Math.max(ctx.currentTime + 0.02, nextStartAt);
        nextStartAt = startAt + audioBuffer.duration;
        previewSourcesRef.current.add(source);
        source.onended = () => {
          previewSourcesRef.current.delete(source);
          try {
            source.disconnect();
          } catch {
            // ignore
          }
        };
        source.start(startAt);
      };

      while (playGen === previewGenRef.current) {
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
            if (parsed.error) throw new Error(parsed.error);
            if (parsed.audio) schedulePcmBase64(parsed.audio);
          } catch (lineErr) {
            if (lineErr instanceof SyntaxError) continue;
            throw lineErr;
          }
        }
      }

      if (buffer.trim() && playGen === previewGenRef.current) {
        try {
          const parsed = JSON.parse(buffer.trim()) as { audio?: string };
          if (parsed.audio) schedulePcmBase64(parsed.audio);
        } catch {
          // ignore
        }
      }

      while (playGen === previewGenRef.current) {
        const remainingMs = (nextStartAt - ctx.currentTime) * 1000;
        if (remainingMs <= 20 && previewSourcesRef.current.size === 0) {
          break;
        }
        await new Promise((resolve) =>
          window.setTimeout(resolve, Math.min(180, Math.max(30, remainingMs)))
        );
      }
    } catch (err) {
      if ((err as Error)?.name !== 'AbortError' && playGen === previewGenRef.current) {
        setPreviewError((err as Error)?.message || 'Voice preview failed.');
      }
    } finally {
      if (previewAbortRef.current === controller) {
        previewAbortRef.current = null;
      }
      if (playGen === previewGenRef.current) {
        setLoadingPreviewVoice(null);
        setPreviewingVoice(null);
      }
    }
  };

  if (!isOpen) return null;

  const activeModelSummary = `${draftGeminiModel} (chat & memory) + gemini-3.5-transcribe-live (STT) + gemini-3.8-flash-lite-tts (${draftTtsVoice})`;
  const showXhighNotice =
    currentThinkingLevel === 'xhigh' && draftGeminiModel !== 'gemini-4-hydrogen';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/40 backdrop-blur-[1px]"
      onClick={handleClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-modal-title"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md max-h-[90dvh] flex flex-col rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-xl overflow-hidden"
      >
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between shrink-0">
          <h2 id="settings-modal-title" className="font-display text-base font-semibold text-slate-900 dark:text-slate-100">
            Settings
          </h2>
          <button
            type="button"
            onClick={handleClose}
            aria-label="Close Settings"
            className="h-8 w-8 inline-flex items-center justify-center rounded-md text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-5 overflow-y-auto">
          <div>
            <div className="text-sm font-medium text-slate-900 dark:text-slate-100 mb-2">
              Appearance
            </div>
            <div
              role="radiogroup"
              aria-label="Appearance theme"
              className="grid grid-cols-3 gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700"
            >
              {THEME_OPTIONS.map(({ value, label, icon: Icon }) => {
                const selected = draftTheme === value;
                return (
                  <button
                    key={value}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    onClick={() => setDraftTheme(value)}
                    className={`py-2 px-3 rounded-md text-sm font-medium inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap ${
                      selected
                        ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-50 shadow-xs'
                        : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" />
                    <span>{label}</span>
                  </button>
                );
              })}
            </div>
            <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">
              Choose how aling looks across sessions. System follows your operating system preference.
            </p>
          </div>

          <div>
            <div className="text-sm font-medium text-slate-900 dark:text-slate-100 mb-2">
              Gemini Model
            </div>
            <div
              role="radiogroup"
              aria-label="Gemini Model"
              className="space-y-1.5"
            >
              {GEMINI_MODEL_OPTIONS.map(({ value, label, description }) => {
                const selected = draftGeminiModel === value;
                return (
                  <button
                    key={value}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    onClick={() => setDraftGeminiModel(value)}
                    className={`w-full text-left px-3 py-2.5 rounded-lg border transition-colors ${
                      selected
                        ? 'border-sky-500/70 bg-sky-50/70 dark:bg-sky-950/30 dark:border-sky-500/60'
                        : 'border-slate-200 dark:border-slate-700 bg-slate-50/60 dark:bg-slate-800/50 hover:border-slate-300 dark:hover:border-slate-600'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-medium text-slate-900 dark:text-slate-100">
                        {label}
                      </span>
                      <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                        {value}
                      </span>
                    </div>
                    <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                      {description}
                    </p>
                  </button>
                );
              })}
            </div>
            {showXhighNotice && (
              <p className="mt-2 text-xs text-amber-700 dark:text-amber-400">
                Extra High thinking automatically adjusts to High when using this model.
              </p>
            )}
            <p className="mt-2.5 text-xs text-slate-500 dark:text-slate-400 font-mono">
              {activeModelSummary}
            </p>
          </div>

          <div>
            <div className="flex items-center justify-between gap-2 mb-2">
              <div className="text-sm font-medium text-slate-900 dark:text-slate-100">
                Voice
              </div>
              <span className="text-[11px] text-slate-500 dark:text-slate-400">
                Used in live voice mode
              </span>
            </div>
            <div
              role="radiogroup"
              aria-label="Tutor speaking voice"
              className="space-y-1.5"
            >
              {TTS_VOICE_OPTIONS.map(({ value, label, description }) => {
                const selected = draftTtsVoice === value;
                const isLoadingPreview = loadingPreviewVoice === value;
                const isPlayingPreview = previewingVoice === value;
                return (
                  <div
                    key={value}
                    role="radio"
                    aria-checked={selected}
                    tabIndex={0}
                    onClick={() => setDraftTtsVoice(value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setDraftTtsVoice(value);
                      }
                    }}
                    className={`w-full flex items-center justify-between gap-3 px-3 py-2 rounded-lg border transition-colors cursor-pointer ${
                      selected
                        ? 'border-sky-500/70 bg-sky-50/70 dark:bg-sky-950/30 dark:border-sky-500/60'
                        : 'border-slate-200 dark:border-slate-700 bg-slate-50/60 dark:bg-slate-800/50 hover:border-slate-300 dark:hover:border-slate-600'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="text-sm font-medium text-slate-900 dark:text-slate-100">
                        {label}
                      </div>
                      <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                        {description}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setDraftTtsVoice(value);
                        void handlePreviewVoice(value);
                      }}
                      aria-label={
                        isPlayingPreview || isLoadingPreview
                          ? `Stop ${label} preview`
                          : `Preview ${label} voice`
                      }
                      className="shrink-0 h-8 px-2.5 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center gap-1.5 transition-colors"
                    >
                      {isLoadingPreview ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin text-sky-600" />
                      ) : isPlayingPreview ? (
                        <Square className="w-3 h-3 fill-current text-amber-500" />
                      ) : (
                        <Volume2 className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" />
                      )}
                      <span>{isPlayingPreview ? 'Stop' : 'Preview'}</span>
                    </button>
                  </div>
                );
              })}
            </div>
            {previewError && (
              <p className="mt-2 text-xs text-rose-600 dark:text-rose-400">{previewError}</p>
            )}
          </div>

          <div className="pt-4 border-t border-slate-200 dark:border-slate-800">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="text-sm font-medium text-slate-900 dark:text-slate-100">
                  {isFirebaseConnected ? 'Firebase Firestore Sync' : 'Local Browser Mode'}
                </div>
                <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                  {isFirebaseConnected
                    ? userEmail || userDisplayName || 'Signed in with Google'
                    : 'Sign in with Google to sync chats and study data in Firestore.'}
                </p>
              </div>
              {isFirebaseConnected ? (
                <button
                  type="button"
                  onClick={async () => {
                    handleClose();
                    await onSignOut();
                  }}
                  className="shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>Sign out</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={async () => {
                    handleClose();
                    await onSignInWithGoogle();
                  }}
                  className="shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-700 text-xs font-medium text-white transition-colors"
                >
                  <LogIn className="w-3.5 h-3.5" />
                  <span>Sign in</span>
                </button>
              )}
            </div>
          </div>

        </div>

        <div className="px-5 py-3.5 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60 flex items-center justify-end gap-2 shrink-0">
          <button
            type="button"
            onClick={handleClose}
            className="px-4 py-2 rounded-lg text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-200/60 dark:hover:bg-slate-800 transition-colors"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => {
              stopVoicePreview();
              onSave(draftTheme, draftGeminiModel, draftTtsVoice);
            }}
            className="px-4 py-2 rounded-lg text-sm font-medium bg-sky-600 hover:bg-sky-700 text-white transition-colors"
          >
            Save settings
          </button>
        </div>
      </div>
    </div>
  );
}
