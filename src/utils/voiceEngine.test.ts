import assert from 'node:assert/strict';
import test from 'node:test';
import {
  base64ToUint8Array,
  computeRmsLevel,
  downsampleFloat32,
  float32ToPcm16Bytes,
  pcm16BytesToFloat32,
  uint8ArrayToBase64,
} from './audioMath';
import {
  appendTranscriptSegment,
  detectOverCommand,
  detectSleepCommand,
  detectStopCommand,
  detectWakeCommand,
  prepareTutorReplyForSpeech,
} from './turnParser';

test('audioMath downsamples Float32, round-trips PCM16 bytes & base64, and computes bounded RMS', () => {
  const sameRate = new Float32Array([0.1, -0.2, 0.3]);
  assert.equal(downsampleFloat32(sameRate, 16000, 16000), sameRate);

  const src = new Float32Array(480);
  for (let i = 0; i < src.length; i++) {
    src[i] = Math.sin((i / 48) * Math.PI * 2) * 0.5;
  }
  const down = downsampleFloat32(src, 48000, 16000);
  assert.equal(down.length, 160);

  const pcm = float32ToPcm16Bytes(down);
  assert.equal(pcm.byteLength, 320);
  const roundTrip = pcm16BytesToFloat32(base64ToUint8Array(uint8ArrayToBase64(pcm)));
  assert.equal(roundTrip.length, 160);
  for (let i = 0; i < roundTrip.length; i++) {
    assert.ok(Math.abs(roundTrip[i] - down[i]) < 0.001);
  }

  assert.equal(computeRmsLevel(new Float32Array(0)), 0);
  const loud = new Float32Array(64).fill(0.9);
  assert.equal(computeRmsLevel(loud), 1);
});

test('turnParser detects English and Persian over, stop, wake, and sleep cues cleanly', () => {
  assert.deepEqual(detectOverCommand('Explain the Bohr shift over.'), {
    triggered: true,
    cleanedText: 'Explain the Bohr shift',
  });
  assert.deepEqual(detectOverCommand('این مبحث رو توضیح بده تمام'), {
    triggered: true,
    cleanedText: 'این مبحث رو توضیح بده',
  });
  assert.deepEqual(detectOverCommand('Explain turnover rate'), {
    triggered: false,
    cleanedText: 'Explain turnover rate',
  });

  assert.equal(detectStopCommand('stop'), true);
  assert.equal(detectStopCommand('لطفا وایسا'), true);
  assert.equal(detectStopCommand('keep going'), false);

  assert.deepEqual(detectWakeCommand('Hey wake up, quiz me on hemoglobin'), {
    triggered: true,
    afterCueText: 'quiz me on hemoglobin',
  });
  assert.deepEqual(detectWakeCommand("don't wake up"), {
    triggered: false,
    afterCueText: '',
  });

  assert.equal(detectSleepCommand('ok go sleep'), true);
  assert.equal(detectSleepCommand("don't go sleep"), false);

  assert.equal(
    appendTranscriptSegment('Hello world', 'how are you'),
    'Hello world how are you'
  );
});

test('prepareTutorReplyForSpeech strips QA candidate blocks, markdown syntax, and code fences', () => {
  const md = `## Bohr Shift
**Increased CO2** lowers affinity.
\`\`\`ts
const x = 1;
\`\`\`
[QA_CANDIDATE]
Q: What happens at low pH?
A: Right shift.
[/QA_CANDIDATE]
See $P_{50}$.`;

  const spoken = prepareTutorReplyForSpeech(md);
  assert.ok(spoken.includes('Bohr Shift'));
  assert.ok(spoken.includes('Increased CO2 lowers affinity.'));
  assert.ok(!spoken.includes('QA_CANDIDATE'));
  assert.ok(!spoken.includes('const x = 1'));
  assert.ok(!spoken.includes('**'));
  assert.ok(!spoken.includes('$'));
});
