import {
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  forwardRef,
} from 'react';
import { motion } from 'motion/react';
import {
  computeClampedGazeOffset,
  type BotPalette,
} from '../utils/loginBotStage';

const VERTEX_SHADER_SRC = `
  attribute vec2 a_pos;
  varying vec2 v_uv;
  void main() {
    v_uv = a_pos;
    gl_Position = vec4(a_pos, 0.0, 1.0);
  }
`;

// Unified single-piece 3D clay rounded cube + embedded sculpted pill eyes
const FRAGMENT_SHADER_SRC = `
  precision highp float;
  varying vec2 v_uv;

  uniform vec2 u_res;
  uniform vec3 u_rot;       // (pitchX, yawY, rollZ) in radians
  uniform vec3 u_offset;    // (translateX, translateY, squash)
  uniform vec2 u_eyeOffset; // (eyeX, eyeY) in local cube units
  uniform float u_blink;    // 1.0 = open, 0.12 = blinked
  uniform vec3 u_bodyColor;
  uniform vec3 u_shadowColor;
  uniform vec3 u_highlightColor;

  mat2 rot2(float a) {
    float c = cos(a);
    float s = sin(a);
    return mat2(c, -s, s, c);
  }

  float sdRoundBox(vec3 p, vec3 b, float r) {
    vec3 q = abs(p) - b;
    return length(max(q, 0.0)) + min(max(q.x, max(q.y, q.z)), 0.0) - r;
  }

  vec3 toLocal(vec3 p) {
    vec3 q = p - vec3(u_offset.x, u_offset.y, 0.0);
    float sy = 1.0 + u_offset.z;
    float sxz = 1.0 / sqrt(max(0.55, sy));
    q.x /= sxz;
    q.z /= sxz;
    q.y /= sy;

    q.xy = rot2(-u_rot.z) * q.xy;
    q.yz = rot2(-u_rot.x) * q.yz;
    q.xz = rot2(-u_rot.y) * q.xz;
    return q;
  }

  float sdBody(vec3 q) {
    return sdRoundBox(q, vec3(0.45, 0.27, 0.35), 0.25);
  }

  float sdEyes(vec3 q) {
    float halfH = 0.088 * u_blink;
    vec3 eyeSize = vec3(0.028, halfH, 0.018);
    float eyeRad = 0.044;

    // Gentle curve wrap when eyes sweep wide left/right so they hug the rounded cube face naturally
    float lx = -0.195 + u_eyeOffset.x;
    float rx =  0.195 + u_eyeOffset.x;
    float zPullL = max(0.0, abs(lx) - 0.34) * 0.22;
    float zPullR = max(0.0, abs(rx) - 0.34) * 0.22;

    vec3 pL = q - vec3(lx, u_eyeOffset.y, 0.568 - zPullL);
    vec3 pR = q - vec3(rx, u_eyeOffset.y, 0.568 - zPullR);

    float dL = sdRoundBox(pL, eyeSize, eyeRad);
    float dR = sdRoundBox(pR, eyeSize, eyeRad);
    return min(dL, dR);
  }

  float mapScene(vec3 p) {
    vec3 q = toLocal(p);
    return min(sdBody(q), sdEyes(q));
  }

  vec3 calcNormal(vec3 p) {
    vec2 e = vec2(0.0022, 0.0);
    return normalize(vec3(
      mapScene(p + e.xyy) - mapScene(p - e.xyy),
      mapScene(p + e.yxy) - mapScene(p - e.yxy),
      mapScene(p + e.yyx) - mapScene(p - e.yyx)
    ));
  }

  void main() {
    float aspect = u_res.x / max(1.0, u_res.y);
    vec2 uv = vec2(v_uv.x * aspect, v_uv.y);

    vec3 ro = vec3(0.0, 0.02, 2.75);
    vec3 rd = normalize(vec3(uv, -2.15));

    float t = 0.0;
    float minDist = 10.0;
    bool hit = false;

    for (int i = 0; i < 40; i++) {
      vec3 p = ro + rd * t;
      float d = mapScene(p);
      minDist = min(minDist, d);
      if (d < 0.0014) {
        hit = true;
        break;
      }
      t += d * 0.92;
      if (t > 5.0) break;
    }

    float alpha = hit ? 1.0 : smoothstep(0.013, 0.0, minDist);
    if (alpha <= 0.002) {
      gl_FragColor = vec4(0.0);
      return;
    }

    vec3 p = ro + rd * t;
    vec3 q = toLocal(p);
    vec3 n = calcNormal(p);
    vec3 v = -rd;

    float dB = sdBody(q);
    float dE = sdEyes(q);
    float eyeMask = smoothstep(0.011, -0.005, dE - dB);

    // 3-point soft studio clay lighting
    vec3 keyDir = normalize(vec3(-0.48, 0.76, 0.68));
    vec3 fillDir = normalize(vec3(0.55, -0.62, 0.42));
    vec3 specDir = normalize(vec3(-0.32, 0.65, 0.85));

    float wrapKey = pow(clamp(dot(n, keyDir) * 0.5 + 0.5, 0.0, 1.0), 1.45);
    float bottomBounce = clamp(dot(n, fillDir) * 0.5 + 0.5, 0.0, 1.0);

    float fresnel = pow(clamp(1.0 - max(dot(n, v), 0.0), 0.0, 1.0), 3.1);
    float topMask = smoothstep(-0.35, 0.75, n.y);

    vec3 halfVec = normalize(specDir + v);
    float spec = pow(max(dot(n, halfVec), 0.0), 20.0) * 0.22;

    vec3 bodyShade = mix(u_shadowColor, u_bodyColor, smoothstep(0.08, 0.68, wrapKey));
    bodyShade = mix(bodyShade, u_highlightColor, smoothstep(0.68, 1.0, wrapKey) * 0.46);
    bodyShade += u_highlightColor * bottomBounce * 0.08;
    bodyShade += mix(u_bodyColor, vec3(1.0), 0.65) * fresnel * (0.14 + 0.24 * topMask);
    bodyShade += vec3(1.0) * spec;

    float eyeAo = mix(0.76, 1.0, smoothstep(0.0, 0.072, max(0.0, dE)));
    bodyShade *= eyeAo;

    vec3 eyeShade = vec3(0.99, 0.995, 1.0) * (0.87 + 0.13 * wrapKey) + vec3(0.08) * spec;

    vec3 finalRgb = mix(bodyShade, eyeShade, eyeMask);
    finalRgb = clamp(finalRgb, 0.0, 1.0);

    gl_FragColor = vec4(finalRgb * alpha, alpha);
  }
`;

function compileShader(
  gl: WebGLRenderingContext,
  type: number,
  source: string
): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

export interface CuteCubeBotHandle {
  triggerHop: (strength?: number) => void;
  getBoundingClientRect: () => DOMRect | null;
}

export interface GazeViewportTarget {
  x: number;
  y: number;
  spreadX?: number;
  spreadY?: number;
  /** When true, head also turns subtly toward the target; when false, eyes do most of the tracking (great for typing). */
  turnHead?: boolean;
}

interface CuteCubeBotProps {
  palette: BotPalette;
  ariaLabel?: string;
  /** CSS display dimensions for the WebGL stage (preserves exact cube aspect ratio). */
  width?: number;
  height?: number;
  /** When true, bot slows down bobbing to focus intently (e.g. while typing). */
  steadyFocus?: boolean;
  /** When true, bot bobs a bit livelier (e.g. listening / signing in). */
  energetic?: boolean;
  /** Optional dynamic gaze target in viewport coordinates. */
  getGazeTarget?: () => GazeViewportTarget | null;
  /** Called each animation frame with subtle motion deltas so an adjacent speech card can float in sync. */
  onFrameMotion?: (frame: { rotY: number; rotZ: number; posY: number; steadyFocus: boolean }) => void;
  onClick?: () => void;
  onHoverChange?: (hovered: boolean) => void;
  disabled?: boolean;
}

export const CuteCubeBot = forwardRef<CuteCubeBotHandle, CuteCubeBotProps>(
  function CuteCubeBot(
    {
      palette,
      ariaLabel = 'Cute 3D study cube buddy',
      width = 136,
      height = 114,
      steadyFocus = false,
      energetic = false,
      getGazeTarget,
      onFrameMotion,
      onClick,
      onHoverChange,
      disabled = false,
    },
    forwardedRef
  ) {
    const botBtnRef = useRef<HTMLButtonElement | null>(null);
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const [webglFallback, setWebglFallback] = useState(false);

    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

    const paletteRef = useRef(palette);
    paletteRef.current = palette;
    const steadyFocusRef = useRef(steadyFocus);
    steadyFocusRef.current = steadyFocus;
    const energeticRef = useRef(energetic);
    energeticRef.current = energetic;
    const reducedMotionRef = useRef(prefersReducedMotion);
    reducedMotionRef.current = prefersReducedMotion;
    const getGazeTargetRef = useRef(getGazeTarget);
    getGazeTargetRef.current = getGazeTarget;
    const onFrameMotionRef = useRef(onFrameMotion);
    onFrameMotionRef.current = onFrameMotion;

    const pointerNormRef = useRef({ x: 0, y: 0 });
    const blinkScaleRef = useRef(1);
    const shakeImpulseRef = useRef(0);

    const triggerHop = (strength = 1.0) => {
      if (!reducedMotionRef.current) {
        shakeImpulseRef.current = Math.max(shakeImpulseRef.current, strength);
      }
      blinkScaleRef.current = 0.12;
      window.setTimeout(() => {
        blinkScaleRef.current = 1;
      }, 150);
    };

    useImperativeHandle(forwardedRef, () => ({
      triggerHop,
      getBoundingClientRect: () =>
        botBtnRef.current ? botBtnRef.current.getBoundingClientRect() : null,
    }));

    // Subtle global pointer tracking when no explicit gaze target overrides it
    useEffect(() => {
      const handlePointerMove = (e: globalThis.PointerEvent) => {
        const botEl = botBtnRef.current;
        if (!botEl) return;
        const rect = botEl.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return;
        const cx = rect.left + rect.width / 2;
        const cy = rect.top + rect.height / 2;
        const nx = Math.max(-1, Math.min(1, (e.clientX - cx) / 380));
        const ny = Math.max(-1, Math.min(1, (e.clientY - cy) / 280));
        pointerNormRef.current = { x: nx, y: ny };
      };

      const handlePointerReset = () => {
        pointerNormRef.current = { x: 0, y: 0 };
      };

      window.addEventListener('pointermove', handlePointerMove, { passive: true });
      document.addEventListener('mouseleave', handlePointerReset);
      window.addEventListener('blur', handlePointerReset);
      return () => {
        window.removeEventListener('pointermove', handlePointerMove);
        document.removeEventListener('mouseleave', handlePointerReset);
        window.removeEventListener('blur', handlePointerReset);
      };
    }, []);

    // Natural occasional blinking
    useEffect(() => {
      if (prefersReducedMotion) return;
      let blinkTimeout = 0;
      let openTimeout = 0;
      let doubleTimeout = 0;
      let cancelled = false;

      const scheduleBlink = () => {
        const waitMs = 2400 + Math.random() * 2800;
        blinkTimeout = window.setTimeout(() => {
          if (cancelled) return;
          blinkScaleRef.current = 0.12;
          openTimeout = window.setTimeout(() => {
            if (cancelled) return;
            blinkScaleRef.current = 1;
            if (Math.random() < 0.22) {
              doubleTimeout = window.setTimeout(() => {
                if (cancelled) return;
                blinkScaleRef.current = 0.12;
                openTimeout = window.setTimeout(() => {
                  if (!cancelled) blinkScaleRef.current = 1;
                  scheduleBlink();
                }, 115);
              }, 130);
            } else {
              scheduleBlink();
            }
          }, 135);
        }, waitMs);
      };

      scheduleBlink();
      return () => {
        cancelled = true;
        window.clearTimeout(blinkTimeout);
        window.clearTimeout(openTimeout);
        window.clearTimeout(doubleTimeout);
      };
    }, [prefersReducedMotion]);

    // Real-time WebGL SDF clay cube render loop
    useEffect(() => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const gl = canvas.getContext('webgl', {
        alpha: true,
        premultipliedAlpha: true,
        antialias: true,
      });
      if (!gl) {
        setWebglFallback(true);
        return;
      }

      const vs = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER_SRC);
      const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER_SRC);
      if (!vs || !fs) {
        setWebglFallback(true);
        return;
      }

      const program = gl.createProgram();
      if (!program) {
        setWebglFallback(true);
        return;
      }
      gl.attachShader(program, vs);
      gl.attachShader(program, fs);
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
        setWebglFallback(true);
        return;
      }

      const buffer = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(
        gl.ARRAY_BUFFER,
        new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
        gl.STATIC_DRAW
      );

      const aPos = gl.getAttribLocation(program, 'a_pos');
      const uRes = gl.getUniformLocation(program, 'u_res');
      const uRot = gl.getUniformLocation(program, 'u_rot');
      const uOffset = gl.getUniformLocation(program, 'u_offset');
      const uEyeOffset = gl.getUniformLocation(program, 'u_eyeOffset');
      const uBlink = gl.getUniformLocation(program, 'u_blink');
      const uBodyColor = gl.getUniformLocation(program, 'u_bodyColor');
      const uShadowColor = gl.getUniformLocation(program, 'u_shadowColor');
      const uHighlightColor = gl.getUniformLocation(program, 'u_highlightColor');

      const syncCanvasSize = () => {
        const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
        canvas.width = Math.round(width * dpr);
        canvas.height = Math.round(height * dpr);
        gl.viewport(0, 0, canvas.width, canvas.height);
      };
      syncCanvasSize();
      window.addEventListener('resize', syncCanvasSize);

      let rotX = -0.18;
      let rotY = 0;
      let rotZ = 0;
      let posY = 0;
      let eyeX = 0;
      let eyeY = 0;
      let blinkCur = 1;
      let squash = 0;
      let shakePhase = 0;
      let lastNow = performance.now();
      let rafId = 0;

      const tick = (now: number) => {
        const dt = Math.min(0.05, Math.max(0.004, (now - lastNow) / 1000));
        lastNow = now;
        const tSec = now / 1000;

        const isSteady = steadyFocusRef.current;
        const isEnergetic = energeticRef.current;
        const reduced = reducedMotionRef.current;

        const basePitch = -0.19;
        let targetPitch = basePitch;
        let targetYaw = 0;
        let targetRoll = 0;
        let targetY = 0;

        if ((isEnergetic || !isSteady) && !reduced) {
          const bobSpeed = isEnergetic ? 2.1 : 1.6;
          const bobWave = Math.sin(tSec * bobSpeed);
          const swayWave = Math.sin(tSec * 0.95);
          targetY = bobWave * (isEnergetic ? 0.062 : 0.055);
          targetPitch += bobWave * 0.065;
          targetYaw += swayWave * 0.11;
          targetRoll += swayWave * 0.035;
        }

        // Compute gaze target (explicit viewport target or idle pointer follow)
        let desiredEyeX = 0;
        let desiredEyeY = 0;

        const explicitTarget = getGazeTargetRef.current?.();
        if (explicitTarget && botBtnRef.current) {
          const botRect = botBtnRef.current.getBoundingClientRect();
          if (botRect.width > 0 && botRect.height > 0) {
            const botCx = botRect.left + botRect.width / 2;
            const botCy = botRect.top + botRect.height / 2;
            const gaze = computeClampedGazeOffset(
              explicitTarget.x - botCx,
              explicitTarget.y - botCy,
              explicitTarget.spreadX ?? 240,
              explicitTarget.spreadY ?? 160
            );
            desiredEyeX = gaze.eyeX;
            desiredEyeY = gaze.eyeY;
            if (explicitTarget.turnHead && !reduced) {
              targetYaw += gaze.headYaw;
              targetPitch += gaze.headPitch;
            }
          }
        } else if ((isEnergetic || !isSteady) && !reduced) {
          const ptr = pointerNormRef.current;
          targetYaw += ptr.x * 0.24;
          targetPitch += -ptr.y * 0.17;
          desiredEyeX = -ptr.x * 0.03;
          desiredEyeY = ptr.y * 0.022;
        }

        // Cute springy 3D shake impulse when clicked / hopped
        if (shakeImpulseRef.current > 0.001) {
          shakePhase += dt * 26;
          const amp = shakeImpulseRef.current;
          targetRoll += Math.sin(shakePhase) * 0.28 * amp;
          targetYaw += Math.cos(shakePhase * 0.75) * 0.24 * amp;
          squash += (Math.sin(shakePhase * 1.2) * 0.12 * amp - squash) * 0.38;
          targetY += Math.abs(Math.sin(shakePhase * 0.5)) * 0.05 * amp;
          shakeImpulseRef.current *= Math.pow(0.035, dt);
        } else {
          shakeImpulseRef.current = 0;
          squash += (0 - squash) * Math.min(1, dt * 12);
        }

        const smooth = Math.min(1, dt * 8.5);
        rotX += (targetPitch - rotX) * smooth;
        rotY += (targetYaw - rotY) * smooth;
        rotZ += (targetRoll - rotZ) * smooth;
        posY += (targetY - posY) * smooth;

        const eyeSmooth = Math.min(1, dt * 14);
        eyeX += (desiredEyeX - eyeX) * eyeSmooth;
        eyeY += (desiredEyeY - eyeY) * eyeSmooth;
        blinkCur += (blinkScaleRef.current - blinkCur) * Math.min(1, dt * 28);

        const pal = paletteRef.current;
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.useProgram(program);

        gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
        gl.enableVertexAttribArray(aPos);
        gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

        gl.uniform2f(uRes, canvas.width, canvas.height);
        gl.uniform3f(uRot, rotX, rotY, rotZ);
        gl.uniform3f(uOffset, 0, posY, squash);
        gl.uniform2f(uEyeOffset, eyeX, eyeY);
        gl.uniform1f(uBlink, blinkCur);
        gl.uniform3f(uBodyColor, pal.body[0], pal.body[1], pal.body[2]);
        gl.uniform3f(uShadowColor, pal.shadow[0], pal.shadow[1], pal.shadow[2]);
        gl.uniform3f(uHighlightColor, pal.highlight[0], pal.highlight[1], pal.highlight[2]);

        gl.drawArrays(gl.TRIANGLES, 0, 6);

        onFrameMotionRef.current?.({
          rotY,
          rotZ,
          posY,
          steadyFocus: isSteady && !isEnergetic,
        });

        rafId = window.requestAnimationFrame(tick);
      };

      rafId = window.requestAnimationFrame(tick);

      return () => {
        if (rafId) window.cancelAnimationFrame(rafId);
        window.removeEventListener('resize', syncCanvasSize);
        gl.deleteProgram(program);
        gl.deleteShader(vs);
        gl.deleteShader(fs);
        gl.deleteBuffer(buffer);
      };
    }, [height, width]);

    const shadowWidth = Math.round(width * 0.56);
    const fallbackW = Math.round(width * 0.79);
    const fallbackH = Math.round(height * 0.68);

    return (
      <div className="relative flex flex-col items-center shrink-0">
        <button
          ref={botBtnRef}
          type="button"
          disabled={disabled}
          onMouseEnter={() => onHoverChange?.(true)}
          onMouseLeave={() => onHoverChange?.(false)}
          onFocus={() => onHoverChange?.(true)}
          onBlur={() => onHoverChange?.(false)}
          onClick={(e) => {
            e.stopPropagation();
            triggerHop(1.0);
            onClick?.();
          }}
          aria-label={ariaLabel}
          style={{
            filter: `drop-shadow(0 12px 16px ${palette.dropShadowRgba})`,
          }}
          className="group relative block cursor-pointer disabled:cursor-wait disabled:opacity-75 rounded-[28px] transition-transform duration-150 hover:scale-[1.03] active:scale-95 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-sky-600"
        >
          {webglFallback ? (
            <div
              style={{
                width: `${fallbackW}px`,
                height: `${fallbackH}px`,
                background: `radial-gradient(circle at 38% 24%, rgb(${palette.highlight.map((c) => Math.round(c * 255)).join(',')}), rgb(${palette.body.map((c) => Math.round(c * 255)).join(',')}) 65%, rgb(${palette.shadow.map((c) => Math.round(c * 255)).join(',')}))`,
              }}
              className="rounded-[26px] flex items-center justify-center gap-[20px]"
            >
              <span className="w-[12px] h-[19px] rounded-full bg-white" />
              <span className="w-[12px] h-[19px] rounded-full bg-white" />
            </div>
          ) : (
            <canvas
              ref={canvasRef}
              style={{ width: `${width}px`, height: `${height}px` }}
              className="block"
            />
          )}
        </button>

        <motion.div
          aria-hidden="true"
          animate={
            (steadyFocus && !energetic) || prefersReducedMotion
              ? { scaleX: 1, scaleY: 1, opacity: 0.2 }
              : {
                  scaleX: [1, 0.9, 1],
                  scaleY: [1, 0.88, 1],
                  opacity: [0.22, 0.14, 0.22],
                }
          }
          transition={
            (steadyFocus && !energetic) || prefersReducedMotion
              ? { duration: 0.25 }
              : { duration: 3.9, repeat: Infinity, ease: 'easeInOut' }
          }
          style={{ width: `${shadowWidth}px` }}
          className="-mt-2 h-[8px] rounded-full bg-slate-900/25 dark:bg-black/60 blur-[3.5px]"
        />
      </div>
    );
  }
);
