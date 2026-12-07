export interface PendingVoiceChunk {
  seq: number;
  blob: Blob | null;
  durationMs: number;
  transcript?: string;
  error?: string;
}

export type PendingVoiceStatus = 'recording' | 'transcribing' | 'failed';

export interface PendingVoiceRecording {
  id: string;
  chatId: string;
  createdAt: number;
  updatedAt: number;
  status: PendingVoiceStatus;
  preExistingDraft: string;
  totalDurationMs: number;
  lastError?: string;
  chunks: PendingVoiceChunk[];
}

const DB_NAME = 'talk_pending_voice_v1';
const DB_VERSION = 1;
const STORE_NAME = 'recordings';

export interface PendingVoiceBackend {
  getAllByChatId(chatId: string): Promise<PendingVoiceRecording[]>;
  get(id: string): Promise<PendingVoiceRecording | null>;
  put(record: PendingVoiceRecording): Promise<void>;
  delete(id: string): Promise<void>;
  deleteByChatId(chatId: string): Promise<void>;
}

function createMemoryBackend(): PendingVoiceBackend {
  const map = new Map<string, PendingVoiceRecording>();
  return {
    async getAllByChatId(chatId) {
      return Array.from(map.values())
        .filter((r) => r.chatId === chatId)
        .sort((a, b) => a.createdAt - b.createdAt);
    },
    async get(id) {
      return map.get(id) ?? null;
    },
    async put(record) {
      map.set(record.id, {
        ...record,
        chunks: record.chunks.map((c) => ({ ...c })),
      });
    },
    async delete(id) {
      map.delete(id);
    },
    async deleteByChatId(chatId) {
      for (const [id, rec] of map.entries()) {
        if (rec.chatId === chatId) map.delete(id);
      }
    },
  };
}

function createIndexedDbBackend(): PendingVoiceBackend | null {
  if (typeof indexedDB === 'undefined') return null;

  let dbPromise: Promise<IDBDatabase> | null = null;
  const openDb = (): Promise<IDBDatabase> => {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      try {
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE_NAME)) {
            const store = db.createObjectStore(STORE_NAME, { keyPath: 'id' });
            store.createIndex('chatId', 'chatId', { unique: false });
          }
        };
        req.onsuccess = () => {
          const db = req.result;
          db.onclose = () => {
            dbPromise = null;
          };
          db.onversionchange = () => {
            dbPromise = null;
            try {
              db.close();
            } catch {
              // ignore close errors
            }
          };
          resolve(db);
        };
        req.onerror = () => {
          dbPromise = null;
          reject(req.error || new Error('Failed to open pending voice database'));
        };
      } catch (err) {
        dbPromise = null;
        reject(err);
      }
    });
    return dbPromise;
  };

  return {
    async getAllByChatId(chatId) {
      const db = await openDb();
      return new Promise<PendingVoiceRecording[]>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const store = tx.objectStore(STORE_NAME);
        const index = store.index('chatId');
        const req = index.getAll(chatId);
        req.onsuccess = () => {
          const rows = Array.isArray(req.result) ? (req.result as PendingVoiceRecording[]) : [];
          rows.sort((a, b) => a.createdAt - b.createdAt);
          resolve(rows);
        };
        req.onerror = () => reject(req.error || new Error('Failed to load pending voice'));
      });
    },
    async get(id) {
      const db = await openDb();
      return new Promise<PendingVoiceRecording | null>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const req = tx.objectStore(STORE_NAME).get(id);
        req.onsuccess = () => resolve((req.result as PendingVoiceRecording | undefined) ?? null);
        req.onerror = () => reject(req.error || new Error('Failed to read pending voice'));
      });
    },
    async put(record) {
      const db = await openDb();
      return new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).put(record);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error || new Error('Failed to save pending voice'));
      });
    },
    async delete(id) {
      const db = await openDb();
      return new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).delete(id);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error || new Error('Failed to delete pending voice'));
      });
    },
    async deleteByChatId(chatId) {
      const rows = await this.getAllByChatId(chatId);
      if (rows.length === 0) return;
      const db = await openDb();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        for (const row of rows) {
          store.delete(row.id);
        }
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error || new Error('Failed to delete chat voices'));
      });
    },
  };
}

export class PendingVoiceStore {
  private backend: PendingVoiceBackend;
  private writeLocks = new Map<string, Promise<unknown>>();

  constructor(backend?: PendingVoiceBackend) {
    this.backend = backend ?? createIndexedDbBackend() ?? createMemoryBackend();
  }

  private serialize<T>(id: string, task: () => Promise<T>): Promise<T> {
    const prev = this.writeLocks.get(id) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(task);
    const tail = next.catch(() => undefined);
    this.writeLocks.set(id, tail);
    void tail.finally(() => {
      if (this.writeLocks.get(id) === tail) {
        this.writeLocks.delete(id);
      }
    });
    return next;
  }

  async saveChunk(params: {
    id: string;
    chatId: string;
    preExistingDraft: string;
    seq: number;
    blob: Blob;
    durationMs: number;
    createdAt?: number;
  }): Promise<PendingVoiceRecording> {
    return this.serialize(params.id, async () => {
      const now = Date.now();
      const existing = await this.backend.get(params.id);
      const chunks = existing ? existing.chunks.map((c) => ({ ...c })) : [];
      const nextChunk: PendingVoiceChunk = {
        seq: params.seq,
        blob: params.blob,
        durationMs: Math.max(0, Math.round(params.durationMs)),
      };
      const idx = chunks.findIndex((c) => c.seq === params.seq);
      if (idx >= 0) {
        chunks[idx] = nextChunk;
      } else {
        chunks.push(nextChunk);
        chunks.sort((a, b) => a.seq - b.seq);
      }
      const record: PendingVoiceRecording = {
        id: params.id,
        chatId: params.chatId,
        createdAt: existing?.createdAt ?? params.createdAt ?? now,
        updatedAt: now,
        status: existing?.status === 'failed' ? 'failed' : existing?.status ?? 'recording',
        preExistingDraft: existing ? existing.preExistingDraft : params.preExistingDraft,
        totalDurationMs: chunks.reduce((sum, c) => sum + c.durationMs, 0),
        lastError: existing?.lastError,
        chunks,
      };
      await this.backend.put(record);
      return record;
    });
  }

  async markChunkTranscribed(
    id: string,
    seq: number,
    transcript: string
  ): Promise<PendingVoiceRecording | null> {
    return this.serialize(id, async () => {
      const existing = await this.backend.get(id);
      if (!existing) return null;
      const hasText = transcript.trim().length > 0;
      const chunks = existing.chunks.map((c) =>
        c.seq === seq
          ? {
              ...c,
              transcript,
              blob: hasText ? null : c.blob,
              error: undefined,
            }
          : c
      );
      const hasRemainingError = chunks.some((c) => Boolean(c.error));
      const record: PendingVoiceRecording = {
        ...existing,
        updatedAt: Date.now(),
        lastError: hasRemainingError ? existing.lastError : undefined,
        chunks,
      };
      await this.backend.put(record);
      return record;
    });
  }

  async markChunkFailed(
    id: string,
    seq: number,
    error: string
  ): Promise<PendingVoiceRecording | null> {
    return this.serialize(id, async () => {
      const existing = await this.backend.get(id);
      if (!existing) return null;
      const chunks = existing.chunks.map((c) =>
        c.seq === seq
          ? {
              ...c,
              error,
            }
          : c
      );
      const record: PendingVoiceRecording = {
        ...existing,
        status: 'failed',
        updatedAt: Date.now(),
        lastError: error,
        chunks,
      };
      await this.backend.put(record);
      return record;
    });
  }

  async setStatus(
    id: string,
    status: PendingVoiceStatus,
    lastError?: string
  ): Promise<PendingVoiceRecording | null> {
    return this.serialize(id, async () => {
      const existing = await this.backend.get(id);
      if (!existing) return null;
      const record: PendingVoiceRecording = {
        ...existing,
        status,
        updatedAt: Date.now(),
        ...(lastError !== undefined ? { lastError } : {}),
      };
      await this.backend.put(record);
      return record;
    });
  }

  async getRecording(id: string): Promise<PendingVoiceRecording | null> {
    return this.serialize(id, () => this.backend.get(id));
  }

  /**
   * Loads recoverable voice recordings for a chat (for instance after a page refresh).
   * Any non-empty recording that is not currently active in memory is normalized to `'failed'`
   * so the user can retry sending it cleanly; empty/silent leftovers are pruned.
   */
  async loadRecoverableForChat(
    chatId: string,
    activeRecordingIds: Set<string> = new Set()
  ): Promise<PendingVoiceRecording[]> {
    const rows = await this.backend.getAllByChatId(chatId);
    const recoverable: PendingVoiceRecording[] = [];
    for (const row of rows) {
      if (activeRecordingIds.has(row.id)) continue;
      const hasRetryableData = row.chunks.some(
        (c) => Boolean(c.blob && c.blob.size > 0) || Boolean(c.transcript && c.transcript.trim())
      );
      if (!hasRetryableData) {
        await this.delete(row.id);
        continue;
      }
      if (row.status !== 'failed') {
        const normalized: PendingVoiceRecording = {
          ...row,
          status: 'failed',
          lastError:
            row.lastError || 'Voice message did not finish sending. Tap Resend voice to retry.',
        };
        await this.backend.put(normalized);
        recoverable.push(normalized);
      } else {
        recoverable.push(row);
      }
    }
    return recoverable;
  }

  async delete(id: string): Promise<void> {
    return this.serialize(id, () => this.backend.delete(id));
  }

  async deleteByChatId(chatId: string): Promise<void> {
    await this.backend.deleteByChatId(chatId);
  }
}

export const pendingVoiceStore = new PendingVoiceStore();

export function createTestPendingVoiceStore(): PendingVoiceStore {
  return new PendingVoiceStore(createMemoryBackend());
}

export function buildTranscriptFromRecording(recording: PendingVoiceRecording): {
  spokenText: string;
  fullText: string;
  hasPendingAudio: boolean;
} {
  const spokenParts: string[] = [];
  let hasPendingAudio = false;
  const ordered = [...recording.chunks].sort((a, b) => a.seq - b.seq);
  for (const chunk of ordered) {
    if (chunk.transcript !== undefined) {
      const t = chunk.transcript.trim();
      if (t) spokenParts.push(t);
    } else if (chunk.blob && chunk.blob.size > 0) {
      hasPendingAudio = true;
    }
  }
  const spokenText = spokenParts.join(' ').trim();
  const pre = recording.preExistingDraft.trim();
  const fullText = pre && spokenText ? `${pre} ${spokenText}` : pre || spokenText;
  return { spokenText, fullText, hasPendingAudio };
}

export function formatVoiceDurationShort(durationMs: number): string {
  const totalSec = Math.max(1, Math.round(durationMs / 1000));
  if (totalSec < 60) return `${totalSec}s`;
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
}
