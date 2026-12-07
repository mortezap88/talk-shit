import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BOT_PALETTES,
  LOGIN_BOT_PROMPTS,
  computeClampedGazeOffset,
  getLoginBotSpeech,
  getNextPaletteIndex,
  getNextPromptIndex,
} from './loginBotStage';

test('getNextPromptIndex cycles cleanly through login bot prompts', () => {
  assert.equal(getNextPromptIndex(0), 1);
  assert.equal(getNextPromptIndex(LOGIN_BOT_PROMPTS.length - 1), 0);
  assert.equal(getNextPromptIndex(-2), 0);
});

test('getNextPaletteIndex wraps around all BOT_PALETTES entries', () => {
  assert.equal(getNextPaletteIndex(0), 1);
  assert.equal(getNextPaletteIndex(BOT_PALETTES.length - 1), 0);
  assert.equal(getNextPaletteIndex(-3), 0);
});

test('getLoginBotSpeech uses timed prompt variety and only overrides while signing in', () => {
  assert.ok(LOGIN_BOT_PROMPTS.length >= 6);
  assert.equal(
    getLoginBotSpeech({ promptIdx: 0, isSigningIn: true }),
    'Opening Google…'
  );
  assert.equal(
    getLoginBotSpeech({ promptIdx: 0 }),
    'Click me to sign in with Google'
  );
  assert.equal(
    getLoginBotSpeech({ promptIdx: 3 }),
    LOGIN_BOT_PROMPTS[3]
  );
});

test('computeClampedGazeOffset bounds eye excursion inside elliptical limits', () => {
  const rightDown = computeClampedGazeOffset(1000, 1000, 200, 150);
  assert.ok(rightDown.eyeX > 0 && rightDown.eyeX <= 0.2001);
  assert.ok(rightDown.eyeY < 0 && rightDown.eyeY >= -0.1151);
  assert.ok(rightDown.headYaw > 0 && rightDown.headYaw <= 0.261);
  assert.ok(rightDown.headPitch < 0 && rightDown.headPitch >= -0.171);

  const centered = computeClampedGazeOffset(0, 0);
  assert.equal(centered.eyeX, 0);
  assert.equal(centered.eyeY, 0);
  assert.equal(centered.headYaw, 0);
  assert.equal(centered.headPitch, 0);
});
