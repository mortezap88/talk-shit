import { useEffect, useRef, type RefObject } from 'react';
import type { VoiceOrbMode } from '../utils/turnParser';

export type FerroMorphPhase = 'idle' | 'entering' | 'active' | 'exiting';

interface FerrofluidOrbProps {
  isActive: boolean;
  phase: FerroMorphPhase;
  mode: VoiceOrbMode;
  inputLevelRef: RefObject<number>;
  outputLevelRef: RefObject<number>;
}

interface HslColor {
  h: number;
  s: number;
  l: number;
  a: number;
}

interface ChannelPalette {
  listen: HslColor;
  think: HslColor;
  speak: HslColor;
}

interface ChannelSpec {
  dark: ChannelPalette;
  light: ChannelPalette;
  shift: number;
  ox: number;
  oy: number;
  orbitAng: number;
  triSpinMult: number;
  triAngBase: number;
  triOx: number;
  triOy: number;
  rate: number;
}

// Blue (Listening) -> Green (Thinking) -> Yellow (Speaking)
const CHANNELS: ChannelSpec[] = [
  {
    dark: {
      listen: { h: 188, s: 90, l: 44, a: 0.7 }, // Cyan-Blue
      think: { h: 142, s: 84, l: 44, a: 0.72 }, // Vibrant Leaf Green
      speak: { h: 55, s: 96, l: 54, a: 0.62 }, // Canary Yellow
    },
    light: {
      listen: { h: 188, s: 88, l: 38, a: 0.56 },
      think: { h: 142, s: 82, l: 38, a: 0.58 },
      speak: { h: 51, s: 98, l: 49, a: 0.7 },
    },
    shift: 0.0,
    ox: -1.2,
    oy: -0.9,
    orbitAng: 0,
    triSpinMult: 0.85,
    triAngBase: 0.0,
    triOx: -1.0,
    triOy: -0.8,
    rate: 5.2,
  },
  {
    dark: {
      listen: { h: 208, s: 90, l: 50, a: 0.72 }, // Ocean Azure Blue
      think: { h: 158, s: 86, l: 42, a: 0.7 }, // Emerald Green
      speak: { h: 45, s: 96, l: 50, a: 0.62 }, // Golden Yellow
    },
    light: {
      listen: { h: 208, s: 88, l: 44, a: 0.58 },
      think: { h: 158, s: 84, l: 36, a: 0.58 },
      speak: { h: 43, s: 96, l: 48, a: 0.64 },
    },
    shift: 0.45,
    ox: 0.0,
    oy: 1.3,
    orbitAng: (Math.PI * 2) / 3,
    triSpinMult: -0.72,
    triAngBase: 0.65,
    triOx: 1.0,
    triOy: -0.6,
    rate: 4.1,
  },
  {
    dark: {
      listen: { h: 225, s: 85, l: 55, a: 0.8 }, // Cobalt Blue
      think: { h: 172, s: 85, l: 40, a: 0.74 }, // Jade Green
      speak: { h: 35, s: 92, l: 47, a: 0.64 }, // Honey Amber
    },
    light: {
      listen: { h: 225, s: 84, l: 48, a: 0.64 },
      think: { h: 172, s: 84, l: 35, a: 0.6 },
      speak: { h: 35, s: 94, l: 46, a: 0.6 },
    },
    shift: 0.9,
    ox: 1.2,
    oy: -0.5,
    orbitAng: (Math.PI * 4) / 3,
    triSpinMult: 0.62,
    triAngBase: 1.35,
    triOx: 0.0,
    triOy: 1.1,
    rate: 3.2,
  },
  {
    dark: {
      listen: { h: 205, s: 85, l: 48, a: 0.0 },
      think: { h: 155, s: 85, l: 42, a: 0.0 },
      speak: { h: 50, s: 96, l: 52, a: 0.56 },
    },
    light: {
      listen: { h: 205, s: 85, l: 42, a: 0.0 },
      think: { h: 155, s: 85, l: 38, a: 0.0 },
      speak: { h: 48, s: 97, l: 48, a: 0.58 },
    },
    shift: 1.4,
    ox: -1.1,
    oy: 0.7,
    orbitAng: 0,
    triSpinMult: -0.95,
    triAngBase: 2.05,
    triOx: -1.1,
    triOy: 0.7,
    rate: 4.4,
  },
  {
    dark: {
      listen: { h: 205, s: 85, l: 48, a: 0.0 },
      think: { h: 155, s: 85, l: 42, a: 0.0 },
      speak: { h: 40, s: 94, l: 49, a: 0.56 },
    },
    light: {
      listen: { h: 205, s: 85, l: 42, a: 0.0 },
      think: { h: 155, s: 85, l: 38, a: 0.0 },
      speak: { h: 39, s: 95, l: 46, a: 0.56 },
    },
    shift: 2.1,
    ox: 1.1,
    oy: 0.7,
    orbitAng: 0,
    triSpinMult: 1.05,
    triAngBase: 2.75,
    triOx: 1.1,
    triOy: 0.7,
    rate: 3.8,
  },
];

interface ChannelWeights {
  listen: number;
  think: number;
  speak: number;
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function hslToRgba(h: number, s: number, l: number, a: number): string {
  const sNorm = s / 100;
  const lNorm = l / 100;
  const c = (1 - Math.abs(2 * lNorm - 1)) * sNorm;
  const hp = (((h % 360) + 360) % 360) / 60;
  const x = c * (1 - Math.abs((hp % 2) - 1));
  let r1 = 0;
  let g1 = 0;
  let b1 = 0;
  if (hp < 1) {
    r1 = c;
    g1 = x;
  } else if (hp < 2) {
    r1 = x;
    g1 = c;
  } else if (hp < 3) {
    g1 = c;
    b1 = x;
  } else if (hp < 4) {
    g1 = x;
    b1 = c;
  } else if (hp < 5) {
    r1 = x;
    b1 = c;
  } else {
    r1 = c;
    b1 = x;
  }
  const m = lNorm - c * 0.5;
  const r = Math.round((r1 + m) * 255);
  const g = Math.round((g1 + m) * 255);
  const b = Math.round((b1 + m) * 255);
  return `rgba(${r}, ${g}, ${b}, ${Math.max(0, Math.min(1, a)).toFixed(3)})`;
}

function drawSmoothClosedLoop(
  ctx: CanvasRenderingContext2D,
  points: Array<{ x: number; y: number }>
): void {
  const n = points.length;
  ctx.beginPath();
  const firstMidX = (points[n - 1].x + points[0].x) * 0.5;
  const firstMidY = (points[n - 1].y + points[0].y) * 0.5;
  ctx.moveTo(firstMidX, firstMidY);
  for (let i = 0; i < n; i++) {
    const p = points[i];
    const next = points[(i + 1) % n];
    ctx.quadraticCurveTo(p.x, p.y, (p.x + next.x) * 0.5, (p.y + next.y) * 0.5);
  }
  ctx.closePath();
}

function evalRoundedTriangle(a: number, roundness = 0.048): number {
  const thetaSmooth = Math.acos(Math.cos(3 * a) * (1 - roundness)) / 3;
  const rExact = 0.5 / Math.cos(Math.PI / 3 - thetaSmooth);
  return rExact / 0.64;
}

function getTriangleCountFloat(t: number): number {
  const cycle = ((t % 4.2) + 4.2) % 4.2;
  if (cycle < 0.95) return 5.0;
  if (cycle < 1.45) return 5.0 - smoothstep(0.95, 1.45, cycle);
  if (cycle < 2.35) return 4.0;
  if (cycle < 2.85) return 4.0 - smoothstep(2.35, 2.85, cycle);
  if (cycle < 3.7) return 3.0;
  return 3.0 + 2.0 * smoothstep(3.7, 4.2, cycle);
}

function getTrianglePresence(idx: number, triCountFloat: number): number {
  if (idx < 3) return 1;
  if (idx === 3) return Math.max(0, Math.min(1, triCountFloat - 3));
  return Math.max(0, Math.min(1, triCountFloat - 4));
}

function sampleThinkingCadence(t: number): number {
  return 0.34 + 0.18 * Math.sin(t * 3.4) + 0.08 * Math.cos(t * 7.2);
}

export function FerrofluidOrb({
  isActive,
  phase,
  mode,
  inputLevelRef,
  outputLevelRef,
}: FerrofluidOrbProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const isActiveRef = useRef(isActive);
  isActiveRef.current = isActive;
  const phaseRef = useRef<FerroMorphPhase>(phase);
  phaseRef.current = phase;
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const startLoopRef = useRef<() => void>(() => {});
  const resetOnEnterRef = useRef<() => void>(() => {});
  const morphImpulseRef = useRef(0);

  useEffect(() => {
    if (phase === 'entering') {
      morphImpulseRef.current = 0.68;
      resetOnEnterRef.current();
      startLoopRef.current();
    } else if (phase === 'exiting') {
      morphImpulseRef.current = 0.5;
      startLoopRef.current();
    } else if (phase === 'active') {
      startLoopRef.current();
    }
  }, [phase, isActive]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

    let width = 0;
    let height = 0;
    let dpr = 1;
    let rafId: number | null = null;
    let lastTimestamp = 0;
    let sessionElapsed = 0;
    let speakElapsed = 0;
    let wavePhase = 0;
    let thinkSpin = 0;
    let speakSpin = 0;
    let smoothedLevel = 0;
    let visualAlpha = phaseRef.current === 'idle' ? 0 : 1;
    let capsuleMix = 0;
    let prevTarget: 'listen' | 'think' | 'speak' = 'listen';

    let themeMix = document.documentElement.classList.contains('dark') ? 0 : 1;

    const chWeights: ChannelWeights[] = CHANNELS.map((_, idx) => ({
      listen: idx < 3 ? 1 : 0,
      think: 0,
      speak: 0,
    }));

    const setInstantWeights = (stateName: 'listen' | 'think' | 'speak') => {
      chWeights.forEach((cw, idx) => {
        if (idx >= 3) {
          cw.listen = 0;
          cw.think = 0;
          cw.speak = stateName === 'speak' ? 1 : 0;
        } else {
          cw.listen = stateName === 'listen' ? 1 : 0;
          cw.think = stateName === 'think' ? 1 : 0;
          cw.speak = stateName === 'speak' ? 1 : 0;
        }
      });
    };

    resetOnEnterRef.current = () => {
      sessionElapsed = 0;
      speakElapsed = 0;
      const cur = modeRef.current;
      const target = cur === 'speaking' ? 'speak' : cur === 'thinking' ? 'think' : 'listen';
      prevTarget = target;
      setInstantWeights(target);
      themeMix = document.documentElement.classList.contains('dark') ? 0 : 1;
    };

    const syncCanvasSize = () => {
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const nextDpr = Math.min(window.devicePixelRatio || 1, 2);
      if (
        Math.abs(rect.width - width) > 0.35 ||
        Math.abs(rect.height - height) > 0.35 ||
        nextDpr !== dpr
      ) {
        width = Math.max(1, rect.width);
        height = Math.max(1, rect.height);
        dpr = nextDpr;
        canvas.width = Math.ceil(width * dpr);
        canvas.height = Math.ceil(height * dpr);
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      }
    };

    const clearFullCanvas = () => {
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.restore();
    };

    const buildChannelGeometry = (
      ch: ChannelSpec,
      idx: number,
      w: ChannelWeights,
      cx: number,
      cy: number,
      minDim: number,
      motionScale: number,
      triPresence: number
    ) => {
      const extraScale = idx < 3 ? 1 : 0.55 + 0.45 * triPresence;
      const scaleMult = (w.listen * 1.0 + w.think * 0.86 + w.speak * 0.73) * extraScale;
      const circleR = minDim * (0.255 + smoothedLevel * 0.028 * motionScale) * scaleMult;

      // Bridge horizontally across the wide composer bar while morphing, settling to 0 at orb
      const pillRx = width * 0.45 * scaleMult;
      const pillRy = Math.max(7, height * 0.36) * scaleMult;
      const rxBase = lerp(circleR, pillRx, capsuleMix);
      const ryBase = lerp(circleR, pillRy, capsuleMix);

      const listenSplit = minDim * (0.006 + smoothedLevel * 0.022 * motionScale);
      const listenOx = ch.ox * listenSplit * (1 + capsuleMix * 6.5);
      const listenOy = ch.oy * listenSplit * (1 + capsuleMix * 0.35);

      const orbitR = minDim * (0.038 + smoothedLevel * 0.022 * motionScale);
      const thinkOx = Math.cos(thinkSpin + ch.orbitAng) * orbitR;
      const thinkOy = Math.sin(thinkSpin + ch.orbitAng) * orbitR;

      const speakOrbit = minDim * (0.008 + smoothedLevel * 0.012 * motionScale) * triPresence;
      const speakOx = ch.triOx * speakOrbit;
      const speakOy = ch.triOy * speakOrbit;

      const ox = cx + w.listen * listenOx + w.think * thinkOx + w.speak * speakOx;
      const oy = cy + w.listen * listenOy + w.think * thinkOy + w.speak * speakOy;

      const impulse = prefersReducedMotion ? 0 : morphImpulseRef.current;
      const wobL = minDim * (0.012 + smoothedLevel * 0.055 * motionScale + impulse * 0.014);
      const wobT = minDim * (0.026 + smoothedLevel * 0.028 * motionScale);
      const microWobS = minDim * (0.004 + smoothedLevel * 0.012 * motionScale);

      const triRot = speakSpin * ch.triSpinMult + ch.triAngBase;
      const pts: Array<{ x: number; y: number }> = [];
      const count = 72;

      for (let i = 0; i < count; i++) {
        const ang = (i / count) * Math.PI * 2;

        const rListen =
          (Math.sin(ang * 3 + wavePhase * 1.9 + ch.shift) * 0.58 +
            Math.cos(ang * 5 - wavePhase * 2.5 + ch.shift * 1.3) * 0.42) *
          wobL;

        const rThink =
          (Math.sin(ang * 4 - thinkSpin * 2.1 + ch.shift * 0.6) * 0.65 +
            Math.cos(ang * 2 + thinkSpin * 1.4) * 0.35) *
          wobT;

        const triProfile = evalRoundedTriangle(ang - triRot, 0.048);
        const triPulse = Math.sin(ang * 3 + wavePhase * 2.5 + ch.shift) * microWobS;

        const morphPinch =
          capsuleMix *
          (Math.sin(ang * 2 - wavePhase * 3.2 + ch.shift * 1.8) * (4.0 + impulse * 4.8) +
            Math.cos(ang * 4 + wavePhase * 2.4) * 2.0);

        const shapeScale = w.listen * 1 + w.think * 1 + w.speak * triProfile;
        const delta = w.listen * rListen + w.think * rThink + w.speak * triPulse;

        const rx = Math.max(
          2,
          rxBase * shapeScale + delta * (1 + capsuleMix * 0.45) + morphPinch
        );
        const ry = Math.max(
          2,
          ryBase * shapeScale + delta * (1 - capsuleMix * 0.35) + morphPinch * 0.32
        );

        pts.push({
          x: ox + Math.cos(ang) * rx,
          y: oy + Math.sin(ang) * ry,
        });
      }

      return pts;
    };

    const drawThemePass = (
      isLight: boolean,
      passAlpha: number,
      geometries: Array<Array<{ x: number; y: number }>>,
      presences: number[],
      triCountFloat: number,
      alphaOut: number
    ) => {
      ctx.globalCompositeOperation = isLight ? 'source-over' : 'screen';
      const stackBalance = 3 / Math.max(3, triCountFloat);

      CHANNELS.forEach((ch, idx) => {
        const w = chWeights[idx];
        const presence = presences[idx];
        const effectiveSpeak = w.speak * presence;
        const totalVis = w.listen + w.think + effectiveSpeak;
        if (totalVis <= 0.01) return;

        const pal = isLight ? ch.light : ch.dark;
        const h =
          (w.listen * pal.listen.h + w.think * pal.think.h + effectiveSpeak * pal.speak.h) /
          totalVis;
        const s =
          (w.listen * pal.listen.s + w.think * pal.think.s + effectiveSpeak * pal.speak.s) /
          totalVis;
        const l =
          (w.listen * pal.listen.l + w.think * pal.think.l + effectiveSpeak * pal.speak.l) /
          totalVis;

        const speakAlpha = pal.speak.a * (0.72 + 0.28 * stackBalance) * presence;
        const a = (w.listen * pal.listen.a + w.think * pal.think.a + w.speak * speakAlpha) * alphaOut;

        if (a <= 0.005) return;

        ctx.globalAlpha = passAlpha;
        drawSmoothClosedLoop(ctx, geometries[idx]);
        ctx.fillStyle = hslToRgba(h, s, l, a);
        ctx.fill();
      });
    };

    const renderChromaticOrb = () => {
      if (width <= 0 || height <= 0) return;
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1;
      clearFullCanvas();
      if (visualAlpha <= 0.004) return;

      const alphaOut = visualAlpha * visualAlpha * (3 - 2 * visualAlpha);
      const cx = width * 0.5;
      const cy = height * 0.5;
      const minDim = Math.min(width, height);
      const motionScale = prefersReducedMotion ? 0.45 : 1;
      const impulse = prefersReducedMotion ? 0 : morphImpulseRef.current;

      // Soft sky-blue plasma halo only during box-to-orb condensation / expansion
      if (capsuleMix > 0.03 || impulse > 0.08) {
        const haloAlpha = Math.min(0.28, (capsuleMix * 0.24 + impulse * 0.12) * alphaOut);
        const haloRx = Math.max(width * 0.46, 40);
        const haloRy = Math.max(height * 0.44, 28);
        ctx.save();
        ctx.translate(cx, cy);
        ctx.scale(1, haloRy / haloRx);
        const grad = ctx.createRadialGradient(0, 0, haloRx * 0.1, 0, 0, haloRx);
        grad.addColorStop(0, hslToRgba(202, 88, 56, haloAlpha));
        grad.addColorStop(0.55, hslToRgba(212, 85, 50, haloAlpha * 0.42));
        grad.addColorStop(1, hslToRgba(212, 85, 50, 0));
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(0, 0, haloRx, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      const triCountFloat = getTriangleCountFloat(speakElapsed);
      const presences = CHANNELS.map((_, idx) => getTrianglePresence(idx, triCountFloat));

      const geometries = CHANNELS.map((ch, idx) =>
        buildChannelGeometry(
          ch,
          idx,
          chWeights[idx],
          cx,
          cy,
          minDim,
          motionScale,
          presences[idx]
        )
      );

      if (themeMix <= 0.001) {
        drawThemePass(false, 1, geometries, presences, triCountFloat, alphaOut);
      } else if (themeMix >= 0.999) {
        drawThemePass(true, 1, geometries, presences, triCountFloat, alphaOut);
      } else {
        drawThemePass(false, 1 - themeMix, geometries, presences, triCountFloat, alphaOut);
        drawThemePass(true, themeMix, geometries, presences, triCountFloat, alphaOut);
      }

      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'source-over';
    };

    const loop = (timestamp: number) => {
      if (!lastTimestamp) lastTimestamp = timestamp;
      const dt = Math.min((timestamp - lastTimestamp) / 1000, 0.05);
      lastTimestamp = timestamp;
      sessionElapsed += dt;
      syncCanvasSize();

      const currentPhase = phaseRef.current;
      const shouldShow = currentPhase === 'entering' || currentPhase === 'active';

      if (currentPhase === 'idle' && !isActiveRef.current) {
        visualAlpha = 0;
        smoothedLevel = 0;
        clearFullCanvas();
        rafId = null;
        lastTimestamp = 0;
        return;
      }

      if (prefersReducedMotion) {
        visualAlpha = shouldShow ? 1 : 0;
      } else if (shouldShow) {
        visualAlpha += (1 - visualAlpha) * (1 - Math.exp(-dt * 8.5));
        if (visualAlpha > 0.995) visualAlpha = 1;
      } else {
        // Complete fade cleanly before the ~380ms exit morph finishes so zero residue remains
        visualAlpha = Math.max(0, visualAlpha - dt * 4.4);
      }

      const aspect = width / Math.max(1, height);
      const rawCapsule = clamp01((aspect - 1.04) / 2.8);
      capsuleMix += (rawCapsule - capsuleMix) * (1 - Math.exp(-dt * 18));
      morphImpulseRef.current *= Math.exp(-dt * 4.2);

      const currentMode = modeRef.current;
      const targetState: 'listen' | 'think' | 'speak' =
        currentMode === 'speaking'
          ? 'speak'
          : currentMode === 'thinking'
            ? 'think'
            : 'listen';

      if (targetState === 'speak') {
        if (prevTarget !== 'speak') speakElapsed = 0;
        else speakElapsed += dt;
      }
      prevTarget = targetState;

      CHANNELS.forEach((ch, idx) => {
        const cw = chWeights[idx];
        const k = 1 - Math.exp(-dt * ch.rate);
        cw.listen += ((targetState === 'listen' ? 1 : 0) - cw.listen) * k;
        cw.think += ((targetState === 'think' ? 1 : 0) - cw.think) * k;
        cw.speak += ((targetState === 'speak' ? 1 : 0) - cw.speak) * k;
      });

      const targetThemeMix = document.documentElement.classList.contains('dark') ? 0 : 1;
      const themeRate = 2.5;
      if (themeMix < targetThemeMix) {
        themeMix = Math.min(targetThemeMix, themeMix + dt * themeRate);
      } else if (themeMix > targetThemeMix) {
        themeMix = Math.max(targetThemeMix, themeMix - dt * themeRate);
      }

      const wMid = chWeights[1];
      const listenLvl = Math.max(0.06, inputLevelRef.current ?? 0);
      const thinkLvl = sampleThinkingCadence(sessionElapsed);
      const speakLvl = Math.max(0.12, outputLevelRef.current ?? 0);

      const rawLevel = wMid.listen * listenLvl + wMid.think * thinkLvl + wMid.speak * speakLvl;
      const rate = rawLevel > smoothedLevel ? 0.3 : 0.085;
      smoothedLevel += (rawLevel - smoothedLevel) * rate;

      wavePhase += dt * (0.7 + smoothedLevel * 4.0 + capsuleMix * 1.4);
      thinkSpin += dt * (2.4 + smoothedLevel * 2.2);
      speakSpin += dt * (0.75 + smoothedLevel * 1.5);

      renderChromaticOrb();

      if (currentPhase !== 'idle' || isActiveRef.current) {
        rafId = window.requestAnimationFrame(loop);
      } else {
        clearFullCanvas();
        rafId = null;
        lastTimestamp = 0;
      }
    };

    const startLoop = () => {
      syncCanvasSize();
      if (rafId === null) {
        lastTimestamp = 0;
        rafId = window.requestAnimationFrame(loop);
      }
    };
    startLoopRef.current = startLoop;

    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(syncCanvasSize) : null;
    ro?.observe(canvas);
    window.addEventListener('resize', syncCanvasSize);

    if (phaseRef.current !== 'idle' || isActiveRef.current) {
      startLoop();
    }

    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      rafId = null;
      ro?.disconnect();
      window.removeEventListener('resize', syncCanvasSize);
    };
  }, [inputLevelRef, outputLevelRef]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className={`absolute inset-0 w-full h-full z-[1] pointer-events-none ${
        phase === 'idle' ? 'opacity-0' : 'opacity-100'
      }`}
    />
  );
}
