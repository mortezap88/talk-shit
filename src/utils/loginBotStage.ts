export interface BotPalette {
  id: string;
  label: string;
  body: [number, number, number];
  shadow: [number, number, number];
  highlight: [number, number, number];
  dropShadowRgba: string;
}

export const BOT_PALETTES: BotPalette[] = [
  {
    id: 'periwinkle',
    label: 'Periwinkle',
    body: [0.49, 0.56, 0.98],
    shadow: [0.24, 0.29, 0.72],
    highlight: [0.81, 0.85, 1.0],
    dropShadowRgba: 'rgba(84, 98, 224, 0.28)',
  },
  {
    id: 'mint',
    label: 'Mint',
    body: [0.3, 0.83, 0.64],
    shadow: [0.11, 0.48, 0.36],
    highlight: [0.74, 0.98, 0.89],
    dropShadowRgba: 'rgba(36, 179, 128, 0.26)',
  },
  {
    id: 'peach',
    label: 'Peach',
    body: [0.98, 0.55, 0.46],
    shadow: [0.68, 0.24, 0.19],
    highlight: [1.0, 0.84, 0.79],
    dropShadowRgba: 'rgba(232, 99, 77, 0.26)',
  },
  {
    id: 'sky',
    label: 'Sky',
    body: [0.33, 0.71, 0.99],
    shadow: [0.13, 0.38, 0.72],
    highlight: [0.78, 0.92, 1.0],
    dropShadowRgba: 'rgba(49, 149, 234, 0.26)',
  },
  {
    id: 'rose',
    label: 'Rose',
    body: [0.96, 0.49, 0.69],
    shadow: [0.62, 0.18, 0.39],
    highlight: [1.0, 0.82, 0.9],
    dropShadowRgba: 'rgba(220, 86, 142, 0.26)',
  },
  {
    id: 'lilac',
    label: 'Lilac',
    body: [0.69, 0.52, 0.99],
    shadow: [0.38, 0.21, 0.72],
    highlight: [0.89, 0.82, 1.0],
    dropShadowRgba: 'rgba(138, 92, 235, 0.26)',
  },
  {
    id: 'honey',
    label: 'Honey',
    body: [0.99, 0.69, 0.3],
    shadow: [0.68, 0.36, 0.08],
    highlight: [1.0, 0.91, 0.74],
    dropShadowRgba: 'rgba(227, 134, 32, 0.26)',
  },
  {
    id: 'aqua',
    label: 'Aqua',
    body: [0.25, 0.8, 0.86],
    shadow: [0.09, 0.45, 0.54],
    highlight: [0.74, 0.96, 0.99],
    dropShadowRgba: 'rgba(32, 174, 191, 0.26)',
  },
  {
    id: 'berry',
    label: 'Berry',
    body: [0.57, 0.49, 0.98],
    shadow: [0.29, 0.22, 0.71],
    highlight: [0.84, 0.81, 1.0],
    dropShadowRgba: 'rgba(110, 86, 230, 0.28)',
  },
  {
    id: 'strawberry',
    label: 'Strawberry',
    body: [0.97, 0.5, 0.62],
    shadow: [0.64, 0.19, 0.32],
    highlight: [1.0, 0.83, 0.88],
    dropShadowRgba: 'rgba(219, 86, 120, 0.26)',
  },
];

export const LOGIN_BOT_PROMPTS = [
  'Click me to sign in with Google',
  'Tap me to enter with Google',
  'Boop me to sign in with Google',
  'Ready when you are — click me!',
  'One tap on me gets you in',
  'Google sign in — just tap me',
  'Click me to hop right in!',
] as const;

export function getNextPromptIndex(currentIdx: number): number {
  if (!Number.isFinite(currentIdx) || currentIdx < 0) return 0;
  return (Math.floor(currentIdx) + 1) % LOGIN_BOT_PROMPTS.length;
}

export function getNextPaletteIndex(currentIdx: number): number {
  if (!Number.isFinite(currentIdx) || currentIdx < 0) return 0;
  return (Math.floor(currentIdx) + 1) % BOT_PALETTES.length;
}

export function getLoginBotSpeech(options: {
  promptIdx: number;
  isSigningIn?: boolean;
}): string {
  if (options.isSigningIn) {
    return 'Opening Google…';
  }
  const safeIdx =
    Number.isFinite(options.promptIdx) && options.promptIdx >= 0
      ? Math.floor(options.promptIdx) % LOGIN_BOT_PROMPTS.length
      : 0;
  return LOGIN_BOT_PROMPTS[safeIdx];
}

export function computeClampedGazeOffset(
  dx: number,
  dy: number,
  spreadX = 240,
  spreadY = 160
): { eyeX: number; eyeY: number; headYaw: number; headPitch: number } {
  const safeSpreadX = Math.max(40, spreadX);
  const safeSpreadY = Math.max(40, spreadY);
  const normX = Math.max(-1, Math.min(1, dx / safeSpreadX));
  const normY = Math.max(-1, Math.min(1, dy / safeSpreadY));

  const maxRx = 0.2;
  const maxRy = 0.115;
  const rawX = normX * maxRx;
  const rawY = -normY * maxRy;
  const radial = Math.hypot(rawX / maxRx, rawY / maxRy);

  const eyeX = radial > 1 ? rawX / radial : rawX;
  const eyeY = radial > 1 ? rawY / radial : rawY;

  return {
    eyeX: eyeX || 0,
    eyeY: eyeY || 0,
    headYaw: normX * 0.26 || 0,
    headPitch: -normY * 0.17 || 0,
  };
}
