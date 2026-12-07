import test from 'node:test';
import assert from 'node:assert/strict';
import {
  detectIsTouchViewport,
  getStopRecordingPrompt,
  sampleWaveEnvelope,
} from './voiceWave';

test('getStopRecordingPrompt returns Tap to stop on touch and Click to stop on desktop PC', () => {
  assert.equal(getStopRecordingPrompt(true), 'Tap to stop');
  assert.equal(getStopRecordingPrompt(false), 'Click to stop');
});

test('detectIsTouchViewport detects coarse pointer or narrow mobile widths while treating desktop fine pointers as PC', () => {
  assert.equal(detectIsTouchViewport(true, 1024), true);
  assert.equal(detectIsTouchViewport(false, 390), true);
  assert.equal(detectIsTouchViewport(false, 640), false);
  assert.equal(detectIsTouchViewport(false, 1440), false);
});

test('sampleWaveEnvelope tapers cleanly to 0 at edges and rises with live audio bins', () => {
  const quiet = sampleWaveEnvelope(null, 40, 1.2, 0);
  assert.equal(quiet.points.length, 40);
  assert.equal(quiet.points[0], 0);
  assert.ok(quiet.points[39] < 1e-10);
  assert.ok(quiet.points[20] > 0.05);

  const loudBins = new Uint8Array(32).fill(210);
  const loud = sampleWaveEnvelope(loudBins, 40, 1.2, 0.2);
  assert.ok(loud.energy > quiet.energy);
  assert.ok(loud.points[20] > quiet.points[20]);
  assert.ok(loud.points.every((v) => v >= 0 && v <= 1));
});
