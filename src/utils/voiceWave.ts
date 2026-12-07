/**
 * Helpers for mic recording prompt copy and audio waveform envelope math.
 */

export function getStopRecordingPrompt(isTouch: boolean): 'Tap to stop' | 'Click to stop' {
  return isTouch ? 'Tap to stop' : 'Click to stop';
}

export function detectIsTouchViewport(
  hasCoarsePointer: boolean,
  viewportWidth: number
): boolean {
  return hasCoarsePointer || viewportWidth < 640;
}

/**
 * Computes normalized [0..1] amplitude samples across `pointCount` horizontal positions
 * from Web Audio frequency bins, tapered cleanly to 0 at both edges so the wave
 * flows seamlessly into the rounded textbox border.
 */
export function sampleWaveEnvelope(
  bins: Uint8Array | null,
  pointCount: number,
  timeSec: number,
  smoothedEnergy: number
): { points: number[]; energy: number } {
  const count = Math.max(8, pointCount);

  let instantEnergy = 0;
  if (bins && bins.length > 0) {
    let sum = 0;
    const usable = Math.min(bins.length, 32);
    for (let i = 0; i < usable; i++) {
      sum += bins[i] / 255;
    }
    instantEnergy = Math.min(1, (sum / usable) * 2.1);
  }

  const nextEnergy =
    instantEnergy > smoothedEnergy
      ? smoothedEnergy * 0.55 + instantEnergy * 0.45
      : smoothedEnergy * 0.88 + instantEnergy * 0.12;

  const points: number[] = new Array(count);
  for (let i = 0; i < count; i++) {
    const u = i / (count - 1);
    const edgeTaper = Math.pow(Math.sin(Math.PI * u), 0.72);

    let binFactor = 0;
    if (bins && bins.length > 0) {
      const binIdx = Math.min(
        bins.length - 1,
        Math.floor(Math.abs(u - 0.5) * 2 * Math.min(bins.length - 1, 20))
      );
      binFactor = (bins[binIdx] / 255) * 0.65;
    }

    const organicWave =
      0.5 +
      0.5 *
        Math.sin(u * Math.PI * 5 - timeSec * 5.4) *
        Math.cos(u * Math.PI * 2 + timeSec * 2.3);

    const idleBase = 0.14 + 0.08 * organicWave;
    const voiceBoost = (nextEnergy * 0.72 + binFactor * 0.38) * (0.45 + 0.55 * organicWave);
    points[i] = Math.min(1, (idleBase + voiceBoost) * edgeTaper);
  }

  return { points, energy: nextEnergy };
}
