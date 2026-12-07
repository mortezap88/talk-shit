import { useCallback, useEffect, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import {
  BOT_PALETTES,
  getLoginBotSpeech,
  getNextPromptIndex,
} from '../utils/loginBotStage';
import {
  CuteCubeBot,
  type CuteCubeBotHandle,
  type GazeViewportTarget,
} from './CuteCubeBot';

interface AuthGateProps {
  isSigningIn: boolean;
  authError: string | null;
  onSignInWithGoogle: () => Promise<void>;
}

function GoogleMark() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      className="w-5 h-5 shrink-0"
    >
      <path
        fill="#4285F4"
        d="M23.49 12.27c0-.79-.07-1.54-.2-2.27H12v4.51h6.47a5.54 5.54 0 0 1-2.4 3.63v3.01h3.88c2.27-2.09 3.54-5.17 3.54-8.88Z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.24 0 5.96-1.07 7.95-2.91l-3.88-3.01c-1.08.72-2.45 1.15-4.07 1.15-3.13 0-5.78-2.11-6.73-4.96H1.26v3.1A12 12 0 0 0 12 24Z"
      />
      <path
        fill="#FBBC05"
        d="M5.27 14.27A7.2 7.2 0 0 1 4.89 12c0-.79.14-1.56.38-2.27V6.63H1.26A12 12 0 0 0 0 12c0 1.93.46 3.76 1.26 5.37l4.01-3.1Z"
      />
      <path
        fill="#EA4335"
        d="M12 4.77c1.76 0 3.34.61 4.59 1.8l3.44-3.44C17.95 1.19 15.23 0 12 0A12 12 0 0 0 1.26 6.63l4.01 3.1C6.22 6.88 8.87 4.77 12 4.77Z"
      />
    </svg>
  );
}

export function AuthGate({
  isSigningIn,
  authError,
  onSignInWithGoogle,
}: AuthGateProps) {
  const botRef = useRef<CuteCubeBotHandle | null>(null);
  const speechRef = useRef<HTMLButtonElement | null>(null);

  const [promptIdx, setPromptIdx] = useState(0);
  const [isHoveringAction, setIsHoveringAction] = useState(false);
  const [pointerActive, setPointerActive] = useState(false);

  const prefersReducedMotion =
    typeof window !== 'undefined' &&
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

  // Gently cycle the speech bubble prompt on a timely schedule without stopping on hover
  useEffect(() => {
    if (prefersReducedMotion || isSigningIn) return;
    const timer = window.setInterval(() => {
      setPromptIdx((prev) => getNextPromptIndex(prev));
      setPointerActive(false);
      botRef.current?.triggerHop(0.45);
    }, 3400);
    return () => window.clearInterval(timer);
  }, [prefersReducedMotion, isSigningIn]);

  // Hop eagerly when starting Google sign-in
  useEffect(() => {
    if (isSigningIn) {
      botRef.current?.triggerHop(0.85);
    }
  }, [isSigningIn]);

  // Track user pointer when active; when idle, glance softly up toward its white speech bubble
  useEffect(() => {
    if (typeof window === 'undefined') return;
    let idleTimeout = 0;
    const onMove = () => {
      setPointerActive(true);
      window.clearTimeout(idleTimeout);
      idleTimeout = window.setTimeout(() => {
        setPointerActive(false);
      }, 1600);
    };
    window.addEventListener('pointermove', onMove, { passive: true });
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.clearTimeout(idleTimeout);
    };
  }, []);

  const getGazeTarget = useCallback((): GazeViewportTarget | null => {
    if (isHoveringAction || isSigningIn) {
      // Look forward/up slightly toward the visitor & speech bubble when hovered
      const bubble = speechRef.current;
      if (!bubble) return null;
      const rect = bubble.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return null;
      return {
        x: rect.left + rect.width * 0.5,
        y: rect.top + rect.height * 0.75,
        spreadX: 320,
        spreadY: 220,
        turnHead: true,
      };
    }
    if (!pointerActive) {
      const bubble = speechRef.current;
      if (!bubble) return null;
      const rect = bubble.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return null;
      return {
        x: rect.left + rect.width * 0.5,
        y: rect.top + rect.height * 0.6,
        spreadX: 340,
        spreadY: 240,
        turnHead: true,
      };
    }
    return null;
  }, [isHoveringAction, isSigningIn, pointerActive]);

  const handleFrameMotion = useCallback(
    ({
      rotY,
      rotZ,
      posY,
    }: {
      rotY: number;
      rotZ: number;
      posY: number;
      steadyFocus: boolean;
    }) => {
      const bubbleEl = speechRef.current;
      if (!bubbleEl) return;
      if (!prefersReducedMotion) {
        const offsetX = rotY * 4.5;
        const offsetY = -posY * 44;
        const tiltDeg = (-rotZ * 0.55 * 180) / Math.PI;
        bubbleEl.style.transform = `translate3d(${offsetX.toFixed(2)}px, ${offsetY.toFixed(2)}px, 0) rotate(${tiltDeg.toFixed(2)}deg)`;
      } else if (bubbleEl.style.transform) {
        bubbleEl.style.transform = '';
      }
    },
    [prefersReducedMotion]
  );

  const palette = BOT_PALETTES[0];
  const botSpeech = getLoginBotSpeech({
    promptIdx,
    isSigningIn,
  });

  return (
    <main className="min-h-dvh w-full bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex items-center justify-center p-6 select-none">
      <h1 className="sr-only">Sign in or sign up with Google</h1>

      <div className="w-full max-w-md flex flex-col items-center">
        {/* White speech bubble telling the user to click the bot for Google sign-in */}
        <button
          ref={speechRef}
          type="button"
          disabled={isSigningIn}
          onMouseEnter={() => {
            setIsHoveringAction(true);
            botRef.current?.triggerHop(0.5);
          }}
          onMouseLeave={() => setIsHoveringAction(false)}
          onFocus={() => setIsHoveringAction(true)}
          onBlur={() => setIsHoveringAction(false)}
          onClick={() => void onSignInWithGoogle()}
          className="relative z-10 rounded-xl px-4 py-2.5 border bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 border-slate-200 dark:border-slate-800 shadow-xs text-[15px] font-medium leading-relaxed inline-flex items-center gap-2.5 hover:border-slate-300 dark:hover:border-slate-700 disabled:opacity-75 transition-colors cursor-pointer disabled:cursor-wait whitespace-nowrap will-change-transform focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-600"
        >
          {isSigningIn ? (
            <Loader2 className="w-4 h-4 animate-spin text-sky-600 shrink-0" />
          ) : (
            <GoogleMark />
          )}
          <span>{botSpeech}</span>
          <span
            aria-hidden="true"
            className="pointer-events-none absolute -bottom-[6px] left-1/2 -translate-x-1/2 w-2.5 h-2.5 rotate-45 bg-white dark:bg-slate-900 border-r border-b border-slate-200 dark:border-slate-800"
          />
        </button>

        {/* Prominent 3D cute bot acting as the main Google sign-in button */}
        <div className="-mt-4">
          <CuteCubeBot
            ref={botRef}
            palette={palette}
            width={288}
            height={240}
            disabled={isSigningIn}
            energetic={isHoveringAction || isSigningIn}
            getGazeTarget={getGazeTarget}
            onFrameMotion={handleFrameMotion}
            onHoverChange={(hovered) => {
              setIsHoveringAction(hovered);
              if (hovered) {
                botRef.current?.triggerHop(0.55);
              }
            }}
            onClick={() => void onSignInWithGoogle()}
            ariaLabel="Sign in or sign up with Google"
          />
        </div>

        {authError ? (
          <div
            role="alert"
            className="mt-2 w-full max-w-[360px] rounded-xl border border-rose-200 dark:border-rose-900/70 bg-rose-50 dark:bg-rose-950/40 px-4 py-3 text-xs text-rose-700 dark:text-rose-300 leading-relaxed text-center select-text"
          >
            {authError}
          </div>
        ) : null}
      </div>
    </main>
  );
}
