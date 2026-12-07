import { useEffect, useRef, useState, type ClipboardEvent, type DragEvent } from 'react';
import { AlertTriangle, X } from 'lucide-react';
import type { NoteData } from '../types/talk';
import {
  classifyFileForIngestion,
  extractDocxContent,
  readPlainTextDocument,
} from '../utils/docExtractor';
import {
  createUndoHistory,
  isRedoShortcut,
  isUndoShortcut,
  pushUndoSnapshot,
  stepRedo,
  stepUndo,
  type UndoHistory,
} from '../utils/undoHistory';
import { RichMessage } from './RichMessage';

interface NotesTabProps {
  chatId: string;
  note: NoteData;
  onSaveNote: (chatId: string, nextNote: NoteData) => Promise<void>;
  onNoteDraftChange?: (chatId: string, nextNote: NoteData) => void;
}

export function NotesTab({ chatId, note, onSaveNote, onNoteDraftChange }: NotesTabProps) {
  const [body, setBody] = useState(note.body);
  const [saveFailed, setSaveFailed] = useState(false);
  const [fileNotice, setFileNotice] = useState<string | null>(null);
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);
  const [isEditing, setIsEditing] = useState(!note.body.trim());

  const containerRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingBodyRef = useRef<string | null>(null);
  const activeChatRef = useRef(chatId);
  const prevChatIdRef = useRef(chatId);
  const latestBodyRef = useRef(note.body);
  const lastSavedBodyRef = useRef(note.body);
  const metaByChatRef = useRef<
    Record<string, { title: string; tags: string[]; images?: NoteData['images'] }>
  >({});
  metaByChatRef.current[chatId] = {
    title: note.title,
    tags: Array.isArray(note.tags) ? note.tags : [],
    images: note.images,
  };
  const buildNoteSnapshot = (
    targetChatId: string,
    nextBody: string,
    updatedAt = Date.now()
  ): NoteData => {
    const meta = metaByChatRef.current[targetChatId];
    return {
      title: meta?.title || '',
      body: nextBody,
      tags: Array.isArray(meta?.tags) ? meta.tags : [],
      ...(meta?.images && meta.images.length > 0 ? { images: meta.images } : {}),
      updatedAt,
    };
  };
  const onSaveNoteRef = useRef(onSaveNote);
  onSaveNoteRef.current = onSaveNote;
  const onNoteDraftChangeRef = useRef(onNoteDraftChange);
  onNoteDraftChangeRef.current = onNoteDraftChange;

  const historyRef = useRef<UndoHistory<string>>(createUndoHistory(80));
  const lastTypingBurstRef = useRef<{
    kind: 'insert' | 'delete';
    at: number;
  } | null>(null);
  const nativeUndoDepthRef = useRef(0);
  const nativeRedoDepthRef = useRef(0);

  const recordUndoCheckpoint = (
    prevBody: string,
    mode: 'immediate' | 'typing',
    kind: 'insert' | 'delete' = 'insert'
  ) => {
    if (mode === 'immediate') {
      lastTypingBurstRef.current = null;
      historyRef.current = pushUndoSnapshot(historyRef.current, prevBody);
      return;
    }
    const now = Date.now();
    const prevBurst = lastTypingBurstRef.current;
    const isSameBurst =
      Boolean(prevBurst) && prevBurst!.kind === kind && now - prevBurst!.at < 700;
    if (!isSameBurst) {
      historyRef.current = pushUndoSnapshot(historyRef.current, prevBody);
    }
    lastTypingBurstRef.current = { kind, at: now };
  };

  useEffect(() => {
    activeChatRef.current = chatId;
    if (prevChatIdRef.current !== chatId) {
      prevChatIdRef.current = chatId;
      historyRef.current = createUndoHistory(80);
      lastTypingBurstRef.current = null;
      nativeUndoDepthRef.current = 0;
      nativeRedoDepthRef.current = 0;
      latestBodyRef.current = note.body;
      lastSavedBodyRef.current = note.body;
      setBody(note.body);
      setIsEditing(!note.body.trim());
      setSaveFailed(false);
      pendingBodyRef.current = null;
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      return;
    }

    // Ignore echoes from our own autosave so typing and undo history are never disrupted
    if (note.body === lastSavedBodyRef.current || note.body === latestBodyRef.current) {
      return;
    }

    // Genuine external update
    recordUndoCheckpoint(latestBodyRef.current, 'immediate');
    nativeUndoDepthRef.current = 0;
    nativeRedoDepthRef.current = 0;
    latestBodyRef.current = note.body;
    lastSavedBodyRef.current = note.body;
    setBody(note.body);
    setIsEditing(!note.body.trim());
    setSaveFailed(false);
  }, [chatId, note.body]);

  const flushPendingSave = (targetChatId = activeChatRef.current) => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (pendingBodyRef.current === null) return;
    const bodyToSave = pendingBodyRef.current;
    pendingBodyRef.current = null;
    lastSavedBodyRef.current = bodyToSave;
    void onSaveNoteRef
      .current(targetChatId, buildNoteSnapshot(targetChatId, bodyToSave))
      .then(() => {
        if (activeChatRef.current === targetChatId) {
          setSaveFailed(false);
        }
      })
      .catch(() => {
        if (activeChatRef.current === targetChatId) {
          setSaveFailed(true);
        }
      });
  };

  useEffect(() => {
    if (!isEditing) {
      nativeUndoDepthRef.current = 0;
      nativeRedoDepthRef.current = 0;
      return;
    }
    textareaRef.current?.focus();
    const onGlobalPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!containerRef.current || !target || !containerRef.current.contains(target)) {
        flushPendingSave(chatId);
        if ((textareaRef.current?.value ?? '').trim()) {
          setIsEditing(false);
        }
      }
    };
    window.addEventListener('pointerdown', onGlobalPointerDown, true);
    return () => window.removeEventListener('pointerdown', onGlobalPointerDown, true);
  }, [isEditing, chatId]);

  const scheduleSave = (nextBody: string, immediate = false) => {
    setSaveFailed(false);
    latestBodyRef.current = nextBody;
    pendingBodyRef.current = nextBody;
    const now = Date.now();
    onNoteDraftChangeRef.current?.(chatId, buildNoteSnapshot(chatId, nextBody, now));
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    const targetChatId = chatId;
    const flushSave = async () => {
      timerRef.current = null;
      const bodyToSave = pendingBodyRef.current ?? nextBody;
      pendingBodyRef.current = null;
      lastSavedBodyRef.current = bodyToSave;
      try {
        await onSaveNoteRef.current(targetChatId, buildNoteSnapshot(targetChatId, bodyToSave));
        if (activeChatRef.current === targetChatId) {
          setSaveFailed(false);
        }
      } catch {
        if (activeChatRef.current === targetChatId) {
          setSaveFailed(true);
        }
      }
    };

    if (immediate) {
      void flushSave();
      return;
    }

    timerRef.current = setTimeout(() => {
      void flushSave();
    }, 600);
  };

  const applyUndoRedo = (direction: 'undo' | 'redo') => {
    let res =
      direction === 'undo'
        ? stepUndo(historyRef.current, latestBodyRef.current)
        : stepRedo(historyRef.current, latestBodyRef.current);
    while (res && res.nextState === latestBodyRef.current) {
      res =
        direction === 'undo'
          ? stepUndo(res.history, latestBodyRef.current)
          : stepRedo(res.history, latestBodyRef.current);
    }
    if (!res) return;
    historyRef.current = res.history;
    lastTypingBurstRef.current = null;
    nativeUndoDepthRef.current = 0;
    nativeRedoDepthRef.current = 0;
    latestBodyRef.current = res.nextState;
    setBody(res.nextState);
    setIsEditing(true);
    scheduleSave(res.nextState, true);
  };

  const applyUndoRedoRef = useRef(applyUndoRedo);
  applyUndoRedoRef.current = applyUndoRedo;

  useEffect(() => {
    const onWindowKeyDown = (e: KeyboardEvent) => {
      const undoPressed = isUndoShortcut(e);
      const redoPressed = !undoPressed && isRedoShortcut(e);
      if (!undoPressed && !redoPressed) return;

      const active = document.activeElement as HTMLElement | null;
      const isAnyEditable = Boolean(
        active &&
          (active.tagName === 'TEXTAREA' ||
            active.isContentEditable ||
            (active.tagName === 'INPUT' && (active as HTMLInputElement).type !== 'range'))
      );

      if (active && isAnyEditable && !containerRef.current?.contains(active)) {
        return;
      }

      if (active && active === textareaRef.current) {
        const isNonLatin =
          e.key.toLowerCase() !== 'z' && e.key.toLowerCase() !== 'y';
        if (undoPressed && nativeUndoDepthRef.current > 0) {
          if (isNonLatin && typeof document.execCommand === 'function') {
            e.preventDefault();
            if (document.execCommand('undo')) return;
          } else {
            return;
          }
        } else if (redoPressed && nativeRedoDepthRef.current > 0) {
          if (isNonLatin && typeof document.execCommand === 'function') {
            e.preventDefault();
            if (document.execCommand('redo')) return;
          } else {
            return;
          }
        }
      }

      if (undoPressed && historyRef.current.past.length > 0) {
        e.preventDefault();
        applyUndoRedoRef.current('undo');
      } else if (redoPressed && historyRef.current.future.length > 0) {
        e.preventDefault();
        applyUndoRedoRef.current('redo');
      }
    };

    window.addEventListener('keydown', onWindowKeyDown);
    return () => window.removeEventListener('keydown', onWindowKeyDown);
  }, []);

  useEffect(() => {
    const mountedChatId = chatId;
    return () => {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      if (pendingBodyRef.current !== null) {
        const bodyToSave = pendingBodyRef.current;
        pendingBodyRef.current = null;
        lastSavedBodyRef.current = bodyToSave;
        void onSaveNoteRef
          .current(mountedChatId, buildNoteSnapshot(mountedChatId, bodyToSave))
          .catch(() => {});
      }
    };
  }, [chatId]);

  const handleIncomingFiles = async (fileList: FileList | File[]) => {
    const files = Array.from(fileList);
    if (files.length === 0) return;

    setFileNotice(null);
    const extractedParts: string[] = [];
    const errors: string[] = [];

    for (const file of files) {
      const kind = classifyFileForIngestion(file);
      if (kind === 'docx') {
        try {
          const res = await extractDocxContent(file);
          const md = res.markdown
            .replace(/\[\[DOCX_IMG_(\d+)\]\]/g, (_m, idxStr) => {
              const img = res.images[Number(idxStr)];
              return img?.alt ? `[Image: ${img.alt}]` : '[Embedded Image]';
            })
            .trim();
          if (md) extractedParts.push(md);
          else errors.push(`No readable text found in "${file.name}".`);
        } catch (err) {
          errors.push(
            err instanceof Error
              ? `Could not read "${file.name}": ${err.message}`
              : `Could not read "${file.name}".`
          );
        }
        continue;
      }
      if (kind === 'text') {
        try {
          const txt = await readPlainTextDocument(file);
          if (txt.trim()) extractedParts.push(txt.trim());
          else errors.push(`"${file.name}" is empty.`);
        } catch {
          errors.push(`Could not read "${file.name}".`);
        }
        continue;
      }
      if (kind === 'legacy_doc') {
        try {
          const raw = await file.text();
          if (raw.trimStart().startsWith('{\\rtf')) {
            const txt = await readPlainTextDocument(file);
            if (txt.trim()) {
              extractedParts.push(txt.trim());
              continue;
            }
          }
        } catch {
          // ignore
        }
        errors.push(`Legacy binary .doc ("${file.name}") is not supported — save as .docx or .txt.`);
        continue;
      }
      errors.push(
        `Notes supports .txt, .md, .docx, and text files (drop PDFs or images into Textbook or Chat).`
      );
    }

    if (extractedParts.length > 0) {
      const prev = latestBodyRef.current;
      recordUndoCheckpoint(prev, 'immediate');
      const incoming = extractedParts.join('\n\n');
      const nextBody = prev.trim() ? `${prev.trimEnd()}\n\n${incoming}` : incoming;
      nativeUndoDepthRef.current = 0;
      nativeRedoDepthRef.current = 0;
      setBody(nextBody);
      scheduleSave(nextBody, true);
    }

    if (errors.length > 0) {
      setFileNotice(errors[0]);
    }
  };

  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (e.dataTransfer?.types?.includes('Files')) {
      e.preventDefault();
      setIsDraggingFiles(true);
    }
  };

  const handleDragLeave = (e: DragEvent<HTMLDivElement>) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node)) {
      setIsDraggingFiles(false);
    }
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    setIsDraggingFiles(false);
    if (e.dataTransfer?.files?.length) {
      e.preventDefault();
      void handleIncomingFiles(e.dataTransfer.files);
    }
  };

  const handlePaste = (e: ClipboardEvent<HTMLDivElement>) => {
    const dt = e.clipboardData;
    if (!dt) return;
    const files: File[] = [];
    const seen = new Set<string>();
    const addFile = (f: File | null) => {
      if (!f) return;
      const key = `${f.name}:${f.size}:${f.type}`;
      if (seen.has(key)) return;
      seen.add(key);
      files.push(f);
    };
    for (const item of Array.from(dt.items || [])) {
      if (item.kind === 'file') addFile(item.getAsFile());
    }
    for (const f of Array.from(dt.files || [])) {
      addFile(f);
    }
    if (files.length > 0) {
      e.preventDefault();
      void handleIncomingFiles(files);
    }
  };

  const showEditor = isEditing || !body.trim();

  return (
    <div
      ref={containerRef}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      onPaste={handlePaste}
      className={`flex-1 min-h-0 flex flex-col bg-white dark:bg-slate-900 px-6 sm:px-8 pt-4 pb-6 transition-colors ${
        isDraggingFiles
          ? 'ring-2 ring-inset ring-sky-500/45 bg-sky-50/20 dark:bg-sky-950/15'
          : ''
      }`}
    >
      {saveFailed ? (
        <div
          role="alert"
          className="mb-3 rounded-lg border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/40 px-3 py-2 flex items-center gap-2 text-xs text-red-700 dark:text-red-300 shrink-0"
        >
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
          <span>Save failed</span>
        </div>
      ) : null}

      {fileNotice ? (
        <div
          role="status"
          className="mb-3 rounded-lg border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/40 px-3 py-2 flex items-center justify-between gap-2 text-xs text-amber-800 dark:text-amber-300 shrink-0"
        >
          <span>{fileNotice}</span>
          <button
            type="button"
            onClick={() => setFileNotice(null)}
            aria-label="Dismiss note file notice"
            className="p-0.5 rounded hover:bg-amber-100 dark:hover:bg-amber-900/60"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      ) : null}

      {showEditor ? (
        <div className="relative flex-1 min-h-0 flex flex-col">
          {body.length === 0 ? (
            <div
              aria-hidden="true"
              className="pointer-events-none select-none absolute inset-x-0 top-0 max-w-xl text-[13.5px] leading-[1.68] text-slate-400 dark:text-slate-500"
            >
              <p className="mb-2 text-[14px] font-medium text-slate-500 dark:text-slate-400">
                Start typing notes:
              </p>
              <ul className="list-disc pl-5 space-y-1.5 marker:text-slate-400/75 dark:marker:text-slate-600">
                <li>Markdown, code, and math (<code className="font-mono text-[12px] text-slate-500 dark:text-slate-400">$...$</code> / <code className="font-mono text-[12px] text-slate-500 dark:text-slate-400">$$...$$</code>)</li>
                <li>Highlights: <code className="font-mono text-[12px] text-slate-500 dark:text-slate-400">==term==</code>, <code className="font-mono text-[12px] text-slate-500 dark:text-slate-400">@@concept@@</code>, <code className="font-mono text-[12px] text-slate-500 dark:text-slate-400">^^A-&gt;B^^</code>, <code className="font-mono text-[12px] text-slate-500 dark:text-slate-400">%%blank%%</code></li>
                <li>Callouts: <code className="font-mono text-[12px] text-slate-500 dark:text-slate-400">&gt; **TIP:**</code>, <code className="font-mono text-[12px] text-slate-500 dark:text-slate-400">TRAP:</code>, <code className="font-mono text-[12px] text-slate-500 dark:text-slate-400">PROCESS:</code>, <code className="font-mono text-[12px] text-slate-500 dark:text-slate-400">COMPARE:</code></li>
                <li>Click outside to preview, or click text to edit</li>
              </ul>
            </div>
          ) : null}
          <textarea
            ref={textareaRef}
            id="note-body"
            aria-label="Conversation notes"
            dir="auto"
            value={body}
            onChange={(e) => {
              const v = e.target.value;
              const prev = latestBodyRef.current;
              const inputType = (e.nativeEvent as InputEvent | undefined)?.inputType;

              if (inputType === 'historyUndo') {
                nativeUndoDepthRef.current = Math.max(0, nativeUndoDepthRef.current - 1);
                nativeRedoDepthRef.current += 1;
              } else if (inputType === 'historyRedo') {
                nativeRedoDepthRef.current = Math.max(0, nativeRedoDepthRef.current - 1);
                nativeUndoDepthRef.current += 1;
              } else {
                nativeUndoDepthRef.current += 1;
                nativeRedoDepthRef.current = 0;
                const delta = v.length - prev.length;
                const isBulk = Math.abs(delta) > 1 || (prev.length > 0 && v.length === 0);
                recordUndoCheckpoint(
                  prev,
                  isBulk ? 'immediate' : 'typing',
                  delta < 0 ? 'delete' : 'insert'
                );
              }

              setBody(v);
              scheduleSave(v);
            }}
            onBlur={() => {
              flushPendingSave(chatId);
              if (body.trim()) {
                setIsEditing(false);
              }
            }}
            placeholder=""
            className="doc-scroll bidi-plaintext flex-1 min-h-0 w-full bg-transparent text-[15px] text-slate-900 dark:text-slate-100 leading-relaxed focus:outline-none resize-none"
          />
        </div>
      ) : (
        <div
          onClick={() => {
            const selText = window.getSelection()?.toString() || '';
            if (selText.length > 0) return;
            setIsEditing(true);
          }}
          className="doc-scroll flex-1 min-h-0 overflow-y-auto rounded-lg px-2 -mx-2 py-1 hover:bg-slate-50/70 dark:hover:bg-slate-800/30 transition-colors cursor-text"
        >
          <RichMessage content={body} variant="assistant" />
        </div>
      )}
    </div>
  );
}

