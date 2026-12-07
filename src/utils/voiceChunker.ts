import {
  buildOpusHead,
  muxOpusPacketsToWebm,
  type OpusPacketInput,
} from './webmMuxer';

export const TARGET_SAMPLE_RATE = 16000;
export const OPUS_TARGET_BITRATE = 24000;

export interface VoiceChunkerOptions {
  sampleRate: number;
  /** RMS volume threshold above which speech is detected (default ~0.006). */
  speechThreshold?: number;
  /** Consecutive silence duration (ms) required to cut a completed speech patch (default 300ms). */
  silenceCutMs?: number;
  /** Minimum speech patch duration (ms) before silence triggers a cut (default 30000ms). */
  minPatchMs?: number;
  /** Maximum patch duration (ms) before looking for a micro-pause to cut (default 45000ms). */
  maxPatchMs?: number;
  /** Pre-roll audio kept before speech begins so first syllables are never clipped (default 250ms). */
  preRollMs?: number;
  /** Called with an encoded WAV Blob when a patch finishes (optional if `onPcmChunk` is provided). */
  onChunk?: (wavBlob: Blob, durationMs: number) => void;
  /** Called with the 16kHz mono Float32Array PCM samples when a patch finishes (for async Opus/WebM compression). */
  onPcmChunk?: (samples: Float32Array, durationMs: number, sampleRate: number) => void;
}

export function computeRms(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sumSq = 0;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    sumSq += s * s;
  }
  return Math.sqrt(sumSq / samples.length);
}

/**
 * Downsamples mono Float32 PCM audio from `inputRate` to `targetRate` (16kHz)
 * using box averaging to prevent aliasing.
 */
export function downsampleMonoPcm(
  samples: Float32Array,
  inputRate: number,
  targetRate = TARGET_SAMPLE_RATE
): Float32Array {
  if (inputRate <= targetRate || samples.length === 0) {
    return samples;
  }
  const ratio = inputRate / targetRate;
  const outLength = Math.max(1, Math.floor(samples.length / ratio));
  const out = new Float32Array(outLength);

  let offsetResult = 0;
  let offsetBuffer = 0;
  while (offsetResult < outLength) {
    const nextOffsetBuffer = Math.min(
      samples.length,
      Math.round((offsetResult + 1) * ratio)
    );
    let accum = 0;
    let count = 0;
    for (let i = offsetBuffer; i < nextOffsetBuffer; i++) {
      accum += samples[i];
      count++;
    }
    out[offsetResult] = count > 0 ? accum / count : 0;
    offsetResult++;
    offsetBuffer = nextOffsetBuffer;
  }

  return out;
}

/**
 * Linearly resamples mono Float32 PCM from `inputRate` up to `targetRate` (e.g. 16kHz -> 48kHz).
 */
export function upsampleMonoPcm(
  samples: Float32Array,
  inputRate: number,
  targetRate: number
): Float32Array {
  if (inputRate >= targetRate || samples.length === 0) {
    return samples;
  }
  const ratio = inputRate / targetRate;
  const outLength = Math.max(1, Math.round(samples.length / ratio));
  const out = new Float32Array(outLength);
  for (let i = 0; i < outLength; i++) {
    const pos = i * ratio;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const s0 = samples[idx];
    const s1 = idx + 1 < samples.length ? samples[idx + 1] : s0;
    out[i] = s0 + (s1 - s0) * frac;
  }
  return out;
}

/**
 * Encodes mono Float32 PCM samples (-1..1) into a valid 16-bit PCM RIFF/WAV Blob.
 */
export function encodeMonoWav(samples: Float32Array, sampleRate = TARGET_SAMPLE_RATE): Blob {
  const dataLength = samples.length * 2;
  const buffer = new ArrayBuffer(44 + dataLength);
  const view = new DataView(buffer);

  const writeAscii = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataLength, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // AudioFormat = PCM
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // ByteRate
  view.setUint16(32, 2, true); // BlockAlign
  view.setUint16(34, 16, true); // BitsPerSample
  writeAscii(36, 'data');
  view.setUint32(40, dataLength, true);

  let offset = 44;
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(offset, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
    offset += 2;
  }

  return new Blob([buffer], { type: 'audio/wav' });
}

let cachedOpusEncoderRate: number | null | undefined;

async function resolveOpusEncoderSampleRate(preferredRate: number): Promise<number | null> {
  if (cachedOpusEncoderRate !== undefined) return cachedOpusEncoderRate;
  if (typeof AudioEncoder === 'undefined' || typeof AudioData === 'undefined') {
    cachedOpusEncoderRate = null;
    return null;
  }

  const candidateRates = preferredRate === 48000 ? [48000] : [preferredRate, 48000];
  for (const rate of candidateRates) {
    try {
      const support = await AudioEncoder.isConfigSupported({
        codec: 'opus',
        sampleRate: rate,
        numberOfChannels: 1,
        bitrate: OPUS_TARGET_BITRATE,
      });
      if (support.supported) {
        cachedOpusEncoderRate = rate;
        return rate;
      }
    } catch {
      // try next sample rate
    }
  }
  cachedOpusEncoderRate = null;
  return null;
}

/**
 * Compresses mono Float32 PCM into a self-contained Opus/WebM Blob (~24 kbps, ~10x smaller than WAV)
 * via WebCodecs `AudioEncoder`. Falls back seamlessly to `encodeMonoWav` if unsupported.
 */
export async function encodeCompressedAudio(
  samples: Float32Array,
  sampleRate = TARGET_SAMPLE_RATE
): Promise<Blob> {
  if (samples.length === 0) {
    return encodeMonoWav(samples, sampleRate);
  }

  const encoderRate = await resolveOpusEncoderSampleRate(sampleRate);
  if (!encoderRate) {
    return encodeMonoWav(samples, sampleRate);
  }

  try {
    const pcm =
      encoderRate === sampleRate ? samples : upsampleMonoPcm(samples, sampleRate, encoderRate);

    const packets: OpusPacketInput[] = [];
    let opusHead: Uint8Array | undefined;
    let encoderError: unknown = null;

    const encoder = new AudioEncoder({
      output: (chunk, metadata) => {
        const packetBytes = new Uint8Array(chunk.byteLength);
        chunk.copyTo(packetBytes);
        packets.push({
          data: packetBytes,
          timestampUs: chunk.timestamp,
          durationUs: chunk.duration ?? undefined,
        });
        if (!opusHead && metadata?.decoderConfig?.description) {
          const desc = metadata.decoderConfig.description;
          const descBytes =
            desc instanceof ArrayBuffer
              ? new Uint8Array(desc)
              : ArrayBuffer.isView(desc)
                ? new Uint8Array(desc.buffer, desc.byteOffset, desc.byteLength)
                : null;
          if (
            descBytes &&
            descBytes.length >= 19 &&
            descBytes[0] === 0x4f &&
            descBytes[1] === 0x70 &&
            descBytes[2] === 0x75 &&
            descBytes[3] === 0x73 &&
            descBytes[4] === 0x48 &&
            descBytes[5] === 0x65 &&
            descBytes[6] === 0x61 &&
            descBytes[7] === 0x64
          ) {
            opusHead = new Uint8Array(descBytes);
          }
        }
      },
      error: (err) => {
        encoderError = err;
      },
    });

    encoder.configure({
      codec: 'opus',
      sampleRate: encoderRate,
      numberOfChannels: 1,
      bitrate: OPUS_TARGET_BITRATE,
    });

    const frameChunkSize = Math.round(encoderRate * 0.1); // 100ms per AudioData frame
    for (let offset = 0; offset < pcm.length; offset += frameChunkSize) {
      const end = Math.min(pcm.length, offset + frameChunkSize);
      const slice = pcm.subarray(offset, end);
      const planarCopy = new Float32Array(slice.length);
      planarCopy.set(slice);
      const audioData = new AudioData({
        format: 'f32-planar',
        sampleRate: encoderRate,
        numberOfChannels: 1,
        numberOfFrames: planarCopy.length,
        timestamp: Math.round((offset / encoderRate) * 1_000_000),
        data: planarCopy,
      });
      encoder.encode(audioData);
      audioData.close();
    }

    let flushTimeoutId: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        encoder.flush(),
        new Promise<never>((_resolve, reject) => {
          flushTimeoutId = setTimeout(
            () => reject(new Error('AudioEncoder flush timeout')),
            1500
          );
        }),
      ]);
    } finally {
      if (flushTimeoutId !== undefined) clearTimeout(flushTimeoutId);
      try {
        if (encoder.state !== 'closed') encoder.close();
      } catch {
        // ignore close errors
      }
    }

    if (encoderError || packets.length === 0) {
      return encodeMonoWav(samples, sampleRate);
    }

    const webmBytes = muxOpusPacketsToWebm({
      packets,
      inputSampleRate: encoderRate,
      channels: 1,
      opusHead: opusHead ?? buildOpusHead(encoderRate, 1, 312),
    });

    return new Blob([webmBytes.buffer as ArrayBuffer], { type: 'audio/webm' });
  } catch {
    return encodeMonoWav(samples, sampleRate);
  }
}

function computePeakAbs(samples: Float32Array): number {
  let max = 0;
  for (let i = 0; i < samples.length; i++) {
    const a = samples[i] < 0 ? -samples[i] : samples[i];
    if (a > max) max = a;
  }
  return max;
}

/**
 * Buffers continuous 16kHz PCM audio frames and cuts self-contained patches
 * whenever a ~0.3s silence threshold follows active speech (or when maxPatchMs is reached),
 * with zero audio lost between patches.
 */
export class SilenceAudioChunker {
  private readonly inputSampleRate: number;
  private readonly speechThreshold: number;
  private readonly silenceCutMs: number;
  private readonly minPatchMs: number;
  private readonly maxPatchMs: number;
  private readonly maxPreRollSamples: number;
  private readonly onChunk?: (wavBlob: Blob, durationMs: number) => void;
  private readonly onPcmChunk?: (
    samples: Float32Array,
    durationMs: number,
    sampleRate: number
  ) => void;

  private frames: Float32Array[] = [];
  private totalSamples = 0;
  private hasSpoken = false;
  private speechSamples = 0;
  private silenceMs = 0;
  private noiseFloor = 0.0015;
  private maxPeakInPatch = 0;
  private maxRmsInPatch = 0;

  constructor(options: VoiceChunkerOptions) {
    this.inputSampleRate = options.sampleRate;
    this.speechThreshold = options.speechThreshold ?? 0.0022;
    this.silenceCutMs = options.silenceCutMs ?? 300;
    this.minPatchMs = options.minPatchMs ?? 30000;
    this.maxPatchMs = options.maxPatchMs ?? 45000;
    const preRollMs = options.preRollMs ?? 3000;
    this.maxPreRollSamples = Math.round((preRollMs / 1000) * TARGET_SAMPLE_RATE);
    this.onChunk = options.onChunk;
    this.onPcmChunk = options.onPcmChunk;
  }

  push(rawInputSamples: Float32Array): void {
    const pcm = downsampleMonoPcm(rawInputSamples, this.inputSampleRate, TARGET_SAMPLE_RATE);
    if (pcm.length === 0) return;

    const frameCopy = new Float32Array(pcm);
    const frameMs = (frameCopy.length / TARGET_SAMPLE_RATE) * 1000;
    const rms = computeRms(frameCopy);
    const peak = computePeakAbs(frameCopy);
    if (peak > this.maxPeakInPatch) this.maxPeakInPatch = peak;
    if (rms > this.maxRmsInPatch) this.maxRmsInPatch = rms;

    // Track ambient noise floor gently with a tight ceiling so quiet mics & soft voices still trigger cleanly
    const dynamicThreshold = Math.max(
      this.speechThreshold,
      Math.min(0.0055, this.noiseFloor * 1.6)
    );
    const isSpeechFrame = rms >= dynamicThreshold || peak >= dynamicThreshold * 2.4;

    if (!isSpeechFrame) {
      this.noiseFloor = Math.min(0.003, this.noiseFloor * 0.94 + rms * 0.06);
    }

    this.frames.push(frameCopy);
    this.totalSamples += frameCopy.length;

    if (isSpeechFrame) {
      this.hasSpoken = true;
      this.speechSamples += frameCopy.length;
      this.silenceMs = 0;
    } else if (this.hasSpoken) {
      this.silenceMs += frameMs;
    } else {
      // Trim leading silence while keeping generous pre-roll before first speech
      while (
        this.frames.length > 1 &&
        this.totalSamples - this.frames[0].length >= this.maxPreRollSamples
      ) {
        const removed = this.frames.shift()!;
        this.totalSamples -= removed.length;
      }
      return;
    }

    const patchDurationMs = (this.totalSamples / TARGET_SAMPLE_RATE) * 1000;
    const speechDurationMs = (this.speechSamples / TARGET_SAMPLE_RATE) * 1000;

    // 1. Primary rule: wait until at least minPatchMs (30s), then cut once silence hits >= 0.3s
    //    (any continued speech resets silenceMs to 0, naturally extending until a pause)
    if (
      this.hasSpoken &&
      speechDurationMs >= 120 &&
      patchDurationMs >= this.minPatchMs &&
      this.silenceMs >= this.silenceCutMs
    ) {
      this.emitCurrentPatch();
      return;
    }

    // 2. Generous safety ceiling for continuous non-stop speech with zero pauses
    if (
      this.hasSpoken &&
      ((patchDurationMs >= this.maxPatchMs && this.silenceMs >= 100) ||
        patchDurationMs >= this.maxPatchMs + 5000)
    ) {
      this.emitCurrentPatch();
    }
  }

  flush(): void {
    const speechDurationMs = (this.speechSamples / TARGET_SAMPLE_RATE) * 1000;
    const hasAudibleSignal =
      this.totalSamples >= 1600 &&
      (this.maxPeakInPatch >= 0.0035 || this.maxRmsInPatch >= 0.002);
    if (
      this.totalSamples > 0 &&
      ((this.hasSpoken && speechDurationMs >= 60) || hasAudibleSignal)
    ) {
      this.emitCurrentPatch();
    } else {
      this.resetPatch();
    }
  }

  private emitCurrentPatch(): void {
    if (this.totalSamples === 0) {
      this.resetPatch();
      return;
    }
    const merged = new Float32Array(this.totalSamples);
    let offset = 0;
    for (const frame of this.frames) {
      merged.set(frame, offset);
      offset += frame.length;
    }
    const durationMs = (this.totalSamples / TARGET_SAMPLE_RATE) * 1000;
    this.resetPatch();
    if (this.onPcmChunk) {
      this.onPcmChunk(merged, durationMs, TARGET_SAMPLE_RATE);
    }
    if (this.onChunk) {
      const wavBlob = encodeMonoWav(merged, TARGET_SAMPLE_RATE);
      this.onChunk(wavBlob, durationMs);
    }
  }

  private resetPatch(): void {
    this.frames = [];
    this.totalSamples = 0;
    this.hasSpoken = false;
    this.speechSamples = 0;
    this.silenceMs = 0;
    this.maxPeakInPatch = 0;
    this.maxRmsInPatch = 0;
  }
}
