import { useEffect, useRef, type RefObject } from 'react';

interface AudioWaveCanvasProps {
  isListening: boolean;
  analyserRef: RefObject<AnalyserNode | null>;
}

interface Bubble {
  x: number;
  y: number;
  vy: number;
  r: number;
  wobble: number;
}

const MESH_NODES = 76;

export function AudioWaveCanvas({ isListening, analyserRef }: AudioWaveCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const isListeningRef = useRef(isListening);
  isListeningRef.current = isListening;
  const startAnimationRef = useRef<(() => void) | null>(null);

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
    let rafId: number | null = null;
    let lastTime = 0;
    let elapsed = 0;
    let fade = 0;
    let loudness = 0;
    let prevLoudness = 0;
    let timeData: Uint8Array<ArrayBuffer> | null = null;

    const h = new Float32Array(MESH_NODES);
    const v = new Float32Array(MESH_NODES);
    const bubbles: Bubble[] = [];

    const resetWater = () => {
      h.fill(0);
      v.fill(0);
      bubbles.length = 0;
      loudness = 0;
      prevLoudness = 0;
    };

    const syncSize = () => {
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
      width = rect.width;
      height = rect.height;
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    syncSize();
    const ro =
      typeof ResizeObserver !== 'undefined' ? new ResizeObserver(syncSize) : null;
    ro?.observe(canvas);
    window.addEventListener('resize', syncSize);

    const getTargetLoudness = (): number => {
      if (!isListeningRef.current) return 0;
      const analyser = analyserRef.current;
      if (!analyser) return 0.03;
      if (!timeData || timeData.length !== analyser.fftSize) {
        timeData = new Uint8Array(new ArrayBuffer(analyser.fftSize));
      }
      analyser.getByteTimeDomainData(timeData);
      let sumSq = 0;
      for (let i = 0; i < timeData.length; i++) {
        const norm = (timeData[i] - 128) / 128;
        sumSq += norm * norm;
      }
      const rms = Math.sqrt(sumSq / timeData.length);
      const gated = Math.max(0, rms - 0.008);
      return Math.min(1, Math.pow(gated * 7.8, 0.72));
    };

    const injectSplash = (centerFrac: number, strength: number) => {
      const centerIdx = centerFrac * (MESH_NODES - 1);
      for (let i = 0; i < MESH_NODES; i++) {
        const dist = i - centerIdx;
        v[i] += strength * Math.exp(-(dist * dist) / 18);
      }
    };

    const stepPhysics = (dt: number, loud: number, spike: number) => {
      const subSteps = 4;
      const subDt = dt / subSteps;
      const stiffness = 14;
      const spread = 460;
      const damping = 1.65;

      // Subtle ambient slosh + voice-driven wave impulses
      const ambientPulse = Math.sin(elapsed * 2.1) * 0.4;
      v[2] += ambientPulse * dt * 8;
      v[MESH_NODES - 3] -= ambientPulse * dt * 8;

      if (loud > 0.04) {
        const dir = Math.sin(elapsed * 3.7) >= 0 ? 1 : -1;
        const pos1 = 0.28 + 0.44 * (0.5 + 0.5 * Math.sin(elapsed * 2.9));
        const pos2 = 0.22 + 0.56 * (0.5 + 0.5 * Math.cos(elapsed * 4.3));
        injectSplash(pos1, (loud * 58 + spike * 260) * dir * dt * 8);
        injectSplash(
          pos2,
          -(loud * 46 + spike * 200) * Math.cos(elapsed * 5.1) * dt * 8
        );
      }

      // Occasional tiny air bubbles when speaking louder
      if (loud > 0.28 && Math.random() < loud * 0.35 && bubbles.length < 22) {
        bubbles.push({
          x: 24 + Math.random() * Math.max(40, width - 86),
          y: height - 4,
          vy: 14 + Math.random() * 22 + loud * 18,
          r: 0.9 + Math.random() * 1.4,
          wobble: Math.random() * Math.PI * 2,
        });
      }

      const maxWave = height * 0.36;
      for (let s = 0; s < subSteps; s++) {
        for (let i = 0; i < MESH_NODES; i++) {
          const left = i > 0 ? h[i - 1] : h[1];
          const right = i < MESH_NODES - 1 ? h[i + 1] : h[MESH_NODES - 2];
          const force = -stiffness * h[i] + spread * (left + right - 2 * h[i]);
          v[i] += force * subDt;
          v[i] *= Math.exp(-damping * subDt);
        }
        for (let i = 0; i < MESH_NODES; i++) {
          h[i] += v[i] * subDt;
          if (h[i] > maxWave) {
            h[i] = maxWave;
            v[i] *= -0.4;
          }
          if (h[i] < -maxWave) {
            h[i] = -maxWave;
            v[i] *= -0.4;
          }
        }
      }
    };

    const traceWaterCurve = (restY: number, mirror: boolean) => {
      ctx.beginPath();
      for (let i = 0; i < MESH_NODES; i++) {
        const idx = mirror ? MESH_NODES - 1 - i : i;
        const x = (i / (MESH_NODES - 1)) * width;
        const y = restY + h[idx] * (mirror ? 0.65 : 1) * fade;
        if (i === 0) {
          ctx.moveTo(x, y);
        } else {
          const prevX = ((i - 1) / (MESH_NODES - 1)) * width;
          const prevIdx = mirror ? MESH_NODES - i : i - 1;
          const prevY = restY + h[prevIdx] * (mirror ? 0.65 : 1) * fade;
          ctx.quadraticCurveTo(prevX, prevY, (prevX + x) * 0.5, (prevY + y) * 0.5);
        }
      }
      const lastIdx = mirror ? 0 : MESH_NODES - 1;
      ctx.lineTo(width, restY + h[lastIdx] * (mirror ? 0.65 : 1) * fade);
    };

    const render = (now: number) => {
      if (width <= 0 || height <= 0) {
        syncSize();
      }
      if (!lastTime) lastTime = now;
      const dt = prefersReducedMotion ? 0.016 : Math.min((now - lastTime) / 1000, 0.05);
      lastTime = now;

      const active = isListeningRef.current;
      fade += ((active ? 1 : 0) - fade) * Math.min(1, dt * 6);
      if (!active && fade < 0.005) {
        fade = 0;
        ctx.clearRect(0, 0, width, height);
        rafId = null;
        lastTime = 0;
        return;
      }

      if (!prefersReducedMotion) {
        elapsed += dt;
        const target = getTargetLoudness();
        const rate = target > loudness ? 14.0 : 3.8; // Fast attack, natural liquid settle
        prevLoudness = loudness;
        loudness += (target - loudness) * Math.min(1, dt * rate);
        const spike = Math.max(0, loudness - prevLoudness);
        stepPhysics(dt, loudness, spike);
      }

      ctx.clearRect(0, 0, width, height);

      const isDark = document.documentElement.classList.contains('dark');
      const restY = height * (1 - 0.44 * fade);

      // 1. Back glass wall reflection layer
      traceWaterCurve(restY - 2.5, true);
      ctx.lineTo(width, height + 2);
      ctx.lineTo(0, height + 2);
      ctx.closePath();
      ctx.fillStyle = isDark
        ? `rgba(56, 138, 158, ${0.24 * fade})`
        : `rgba(130, 178, 190, ${0.22 * fade})`;
      ctx.fill();

      // 2. Main sea-glass water body
      traceWaterCurve(restY, false);
      ctx.strokeStyle = isDark
        ? `rgba(186, 230, 245, ${0.52 * fade})`
        : `rgba(255, 255, 255, ${0.75 * fade})`;
      ctx.lineWidth = 1.4;
      ctx.stroke();

      ctx.lineTo(width, height + 2);
      ctx.lineTo(0, height + 2);
      ctx.closePath();
      const grad = ctx.createLinearGradient(0, restY - 12, 0, height);
      if (isDark) {
        grad.addColorStop(0, `rgba(56, 152, 176, ${0.38 * fade})`);
        grad.addColorStop(1, `rgba(28, 92, 112, ${0.56 * fade})`);
      } else {
        grad.addColorStop(0, `rgba(98, 156, 170, ${0.42 * fade})`);
        grad.addColorStop(1, `rgba(62, 118, 134, ${0.58 * fade})`);
      }
      ctx.fillStyle = grad;
      ctx.fill();

      // 3. Fine surface meniscus highlight
      traceWaterCurve(restY, false);
      ctx.strokeStyle = isDark
        ? `rgba(125, 211, 232, ${0.42 * fade})`
        : `rgba(60, 114, 128, ${0.38 * fade})`;
      ctx.lineWidth = 0.85;
      ctx.stroke();

      // 4. Tiny rising bubbles triggered by louder speech
      if (!prefersReducedMotion) {
        for (let i = bubbles.length - 1; i >= 0; i--) {
          const b = bubbles[i];
          b.y -= b.vy * dt;
          const surfaceIdx = Math.min(
            MESH_NODES - 1,
            Math.max(0, Math.round((b.x / Math.max(1, width)) * (MESH_NODES - 1)))
          );
          const surfaceY = restY + h[surfaceIdx] * fade;
          if (b.y <= surfaceY + 2) {
            bubbles.splice(i, 1);
            continue;
          }
          const bx = b.x + Math.sin(elapsed * 5 + b.wobble) * 1.5;
          ctx.beginPath();
          ctx.arc(bx, b.y, b.r, 0, Math.PI * 2);
          ctx.strokeStyle = isDark
            ? `rgba(224, 247, 255, ${0.62 * fade})`
            : `rgba(245, 252, 255, ${0.55 * fade})`;
          ctx.lineWidth = 0.7;
          ctx.stroke();
        }
      }

      rafId = window.requestAnimationFrame(render);
    };

    const startLoop = (fresh: boolean) => {
      if (fresh) {
        resetWater();
      }
      if (!rafId) {
        lastTime = 0;
        rafId = window.requestAnimationFrame(render);
      }
    };

    startAnimationRef.current = () => startLoop(true);

    if (isListeningRef.current) {
      startLoop(true);
    }

    return () => {
      startAnimationRef.current = null;
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      ro?.disconnect();
      window.removeEventListener('resize', syncSize);
    };
  }, [analyserRef]);

  useEffect(() => {
    if (isListening) {
      startAnimationRef.current?.();
    }
  }, [isListening]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="absolute inset-0 block w-full h-full pointer-events-none"
    />
  );
}
