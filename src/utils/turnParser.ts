export type VoiceOrbMode = 'idle' | 'listening' | 'thinking' | 'speaking';
export type SpeechLanguage = 'en-fa' | 'en-US' | 'fa-IR';
export type SttStatus = 'idle' | 'connecting' | 'ready' | 'reconnecting';

export interface OverDetectionResult {
  triggered: boolean;
  cleanedText: string;
}

export interface WakeDetectionResult {
  triggered: boolean;
  afterCueText: string;
}

const TRAILING_OVER_REGEX =
  /(?:^|[\s,;:\-—،؛\u200c]+)(?:over(?:\s+and\s+out)?|تمام)\s*[.!?…,"'’”)،؛؟»]*\s*$/i;

const STANDALONE_STOP_REGEX =
  /(?:\bstop\b|(?:^|[\s,;:\-—،؛.!؟?"'«»()[\]{}\u200c])وا[یي]سا(?=$|[\s,;:\-—،؛.!؟?"'«»()[\]{}\u200c]))/i;

const WAKE_UP_REGEX =
  /(?:^|[\s,;:\-—.!?،؛؟"'«»()[\]{}]+)(?:(?:hey|ok|okay|please|hi|hello)\s*[,\s]*)?wake\s+up\b/i;

const NEGATED_WAKE_REGEX =
  /\b(?:don['’]?t|do\s+not|not|never|didn['’]?t|did\s+not|wouldn['’]?t|won['’]?t)\s+wake\s+up\b/i;

const STANDALONE_SLEEP_REGEX =
  /^(?:(?:hey|ok|okay|please|now)\s*[,\s]*)?go(?:\s+to)?\s+sleep\s*[.!?…,"'’”)،؛؟»]*\s*$/i;

const TRAILING_SLEEP_REGEX =
  /(?:^|[\s,;:\-—،؛]+)(?:(?:hey|ok|okay|please|now)\s*[,\s]*)?go\s+sleep\s*[.!?…,"'’”)،؛؟»]*\s*$/i;

const NEGATED_SLEEP_REGEX =
  /\b(?:don['’]?t|do\s+not|not|never|didn['’]?t|did\s+not)\s+go(?:\s+to)?\s+sleep\b/i;

export function cleanTrailingPunctuation(text: string): string {
  return text.replace(/[\s,;:\-—،؛]+$/g, '').trim();
}

export function detectOverCommand(rawText: string): OverDetectionResult {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return { triggered: false, cleanedText: '' };
  }
  const match = TRAILING_OVER_REGEX.exec(trimmed);
  if (!match) {
    return { triggered: false, cleanedText: trimmed };
  }
  const withoutOver = trimmed.slice(0, match.index);
  return {
    triggered: true,
    cleanedText: cleanTrailingPunctuation(withoutOver),
  };
}

export function detectStopCommand(rawText: string): boolean {
  const trimmed = rawText.trim();
  if (!trimmed) return false;
  return STANDALONE_STOP_REGEX.test(trimmed);
}

export function detectWakeCommand(rawText: string): WakeDetectionResult {
  const trimmed = rawText.trim();
  if (!trimmed || NEGATED_WAKE_REGEX.test(trimmed)) {
    return { triggered: false, afterCueText: '' };
  }
  const match = WAKE_UP_REGEX.exec(trimmed);
  if (!match) {
    return { triggered: false, afterCueText: '' };
  }
  const afterStart = match.index + match[0].length;
  const remainder = trimmed
    .slice(afterStart)
    .replace(/^[\s,;:\-—.!?،؛؟"'«»)]+/g, '')
    .trim();
  return {
    triggered: true,
    afterCueText: remainder,
  };
}

export function detectSleepCommand(rawText: string): boolean {
  const trimmed = rawText.trim();
  if (!trimmed || NEGATED_SLEEP_REGEX.test(trimmed)) {
    return false;
  }
  return STANDALONE_SLEEP_REGEX.test(trimmed) || TRAILING_SLEEP_REGEX.test(trimmed);
}

export function appendTranscriptSegment(existing: string, nextSegment: string): string {
  const base = existing.trim();
  const addition = nextSegment.trim();
  if (!addition) return base;
  if (!base) return addition;
  return `${base} ${addition}`.replace(/\s+/g, ' ').trim();
}

export function combineDraftTranscript(committed: string, interim: string): string {
  return appendTranscriptSegment(committed, interim);
}

/**
 * Cleans rich study-tutor markdown (QA suggestion blocks, fenced code, markdown symbols)
 * into smooth natural spoken text for Gemini TTS.
 */
export function prepareTutorReplyForSpeech(rawMarkdown: string): string {
  if (!rawMarkdown || !rawMarkdown.trim()) return '';
  let text = rawMarkdown
    // Strip Talk Q&A suggestion blocks
    .replace(/\[QA_CANDIDATE\][\s\S]*?\[\/QA_CANDIDATE\]/gi, '')
    // Replace code fences with short spoken note
    .replace(/```[\s\S]*?```/g, ' ')
    // Strip inline code ticks
    .replace(/`([^`]+)`/g, '$1')
    // Strip markdown links keeping label
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    // Strip heading markers and blockquote prefixes
    .replace(/^\s*(?:#{1,6}\s+|>\s*(?:\[![A-Z]+\]\s*)?|[-*•]\s+)/gm, '')
    // Strip bold/italic/highlight markers
    .replace(/(?:\*\*|__|~~|==|@@)/g, '')
    .replace(/(^|\s)\*([^*\n]+)\*/g, '$1$2')
    // Strip LaTeX delimiters while keeping readable math tokens
    .replace(/\$\$([\s\S]*?)\$\$/g, '$1')
    .replace(/\$([^$\n]+)\$/g, '$1')
    // Collapse excess whitespace
    .replace(/\n{2,}/g, '. ')
    .replace(/\n/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Keep TTS responsive and crisp for long textbook-style replies
  if (text.length > 2400) {
    const cut = text.slice(0, 2400);
    const lastEnd = Math.max(cut.lastIndexOf('.'), cut.lastIndexOf('!'), cut.lastIndexOf('?'), cut.lastIndexOf('؟'));
    text = (lastEnd > 400 ? cut.slice(0, lastEnd + 1) : cut).trim();
  }
  return text;
}
