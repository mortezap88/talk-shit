import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent,
  type ReactNode,
} from 'react';
import katex from 'katex';
import {
  AlertTriangle,
  BookMarked,
  BookmarkCheck,
  Check,
  ClipboardList,
  Copy,
  Eye,
  EyeOff,
  FlaskConical,
  GitCompare,
  HelpCircle,
  Lightbulb,
  ListChecks,
  Quote,
  Sigma,
  Sparkles,
  Target,
  Workflow,
} from 'lucide-react';
import { parseMessageSegments } from '../utils/qaParser';
import {
  isDiagramCodeLanguage,
  matchUnfencedDiagramBlock,
  parseStandaloneFlowchainDiagram,
} from '../utils/diagramLayout';
import {
  computePathwayConnectors,
  detectDocumentDirection,
  detectDominantDirection,
  resolveContextualDirection,
  type PathwayConnector,
  type TextDirection,
} from '../utils/pathwayLayout';
import {
  buildHierarchyTree,
  classifyCalloutVariantFromText,
  classifyHeadingVariant,
  isMarkdownTableSeparatorLine,
  isPipeTableRowCandidate,
  mapBoxVariantFromTag,
  normalizeBoxLabelLanguage,
  normalizeMarkdownHeadingHierarchy,
  parseMarkdownTableAlignments,
  splitHeadingLabelAndTitle,
  splitMarkdownTableRow,
  type HeadingHierarchyMeta,
  type HeadingVariant,
  type HierarchyRailTier,
  type HierarchyTreeNode,
  type SemanticBoxVariant,
} from '../utils/textbookLayout';

export type MessageVariant = 'assistant' | 'user';

function detectBaseDirection(
  text: string,
  documentDir?: TextDirection,
  anchorShortLabelsToDocDir = false
): 'rtl' | 'ltr' {
  return resolveContextualDirection(text, documentDir, {
    anchorShortLabelsToDocDir,
  });
}


function sanitizeLatex(raw: string): string {
  // AI occasionally emits `\-` for a chemical bond inside math mode; KaTeX expects `-`.
  return raw.replace(/\\-(?=[A-Za-z0-9\\({[])/g, '-').trim();
}

function InteractiveTitleFrame({
  bookPage,
  children,
}: {
  bookPage: boolean;
  children: ReactNode;
}) {
  const frameRef = useRef<HTMLDivElement | null>(null);

  const handlePointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const el = frameRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    el.style.setProperty('--mx', `${x.toFixed(1)}px`);
    el.style.setProperty('--my', `${y.toFixed(1)}px`);
    el.style.setProperty('--glow', '1');

    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!prefersReducedMotion) {
      const nx = (x / rect.width - 0.5) * 2;
      const ny = (y / rect.height - 0.5) * 2;
      const maxTilt = 1.15;
      el.style.setProperty('--rx', `${(-ny * maxTilt).toFixed(2)}deg`);
      el.style.setProperty('--ry', `${(nx * maxTilt).toFixed(2)}deg`);
      el.style.setProperty('--ty', '-1px');
    }
  };

  const handlePointerDown = () => {
    const el = frameRef.current;
    if (!el) return;
    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!prefersReducedMotion) {
      el.style.setProperty('--sc', '0.996');
      el.style.setProperty('--ty', '0px');
    }
  };

  const handlePointerUp = () => {
    const el = frameRef.current;
    if (!el) return;
    el.style.setProperty('--sc', '1');
    el.style.setProperty('--ty', '-1px');
  };

  const handlePointerLeave = () => {
    const el = frameRef.current;
    if (!el) return;
    el.style.setProperty('--rx', '0deg');
    el.style.setProperty('--ry', '0deg');
    el.style.setProperty('--ty', '0px');
    el.style.setProperty('--sc', '1');
    el.style.setProperty('--glow', '0');
  };

  return (
    <div
      ref={frameRef}
      onPointerMove={handlePointerMove}
      onPointerDown={handlePointerDown}
      onPointerUp={handlePointerUp}
      onPointerLeave={handlePointerLeave}
      className={`rich-title-frame ${
        bookPage
          ? 'px-4 py-3 sm:px-5 sm:py-4'
          : 'px-3.5 py-2.5 sm:px-4 sm:py-3'
      }`}
    >
      {children}
    </div>
  );
}

function MathSpan({
  expr,
  displayMode = false,
}: {
  expr: string;
  displayMode?: boolean;
  variant?: MessageVariant;
}) {
  const containerRef = useRef<HTMLSpanElement | null>(null);
  const cleaned = useMemo(() => sanitizeLatex(expr), [expr]);

  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    try {
      katex.render(cleaned, el, {
        displayMode,
        throwOnError: false,
        strict: false,
        trust: false,
      });
    } catch {
      el.textContent = expr;
    }
  }, [cleaned, displayMode, expr]);

  if (displayMode) {
    return (
      <div
        dir="ltr"
        className="rich-block-enter my-2 px-3.5 py-2.5 rounded-lg border overflow-x-auto text-center border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/60 text-slate-900 dark:text-slate-100"
      >
        <span ref={containerRef} className="inline-block" />
      </div>
    );
  }

  return (
    <span
      ref={containerRef}
      dir="ltr"
      className="inline-block align-baseline mx-0.5 px-0.5"
    />
  );
}

function ClozeSpan({
  text,
  variant,
  depth,
  parentDir,
}: {
  text: string;
  variant: MessageVariant;
  depth: number;
  parentDir?: TextDirection;
}) {
  const [revealed, setRevealed] = useState(false);

  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        setRevealed((prev) => !prev);
      }}
      title={revealed ? 'Click to hide recall blank' : 'Click to reveal recall blank'}
      aria-pressed={revealed}
      className={`inline-flex items-center gap-1 mx-0.5 px-2 py-0.5 rounded-md border align-baseline text-[0.94em] font-medium transition-all duration-200 cursor-pointer ${
        revealed
          ? 'bg-emerald-50/90 dark:bg-emerald-950/65 text-emerald-900 dark:text-emerald-100 border-emerald-300/90 dark:border-emerald-700/80 shadow-2xs'
          : 'rich-cloze-shimmer bg-slate-100/95 dark:bg-slate-800/90 text-slate-700 dark:text-slate-200 border-indigo-300/80 dark:border-indigo-700/70 hover:border-indigo-400 dark:hover:border-indigo-500'
      }`}
    >
      {revealed ? (
        <EyeOff className="w-3 h-3 shrink-0 text-emerald-600 dark:text-emerald-400" />
      ) : (
        <Eye className="w-3 h-3 shrink-0 text-indigo-500 dark:text-indigo-400" />
      )}
      <span
        className={`transition-all duration-200 ${
          revealed ? 'blur-0 opacity-100' : 'blur-[4.5px] opacity-65 select-none'
        }`}
      >
        <RichInlineText
          text={text}
          variant={variant}
          depth={depth + 1}
          parentDir={parentDir}
        />
      </span>
    </button>
  );
}

const PATHWAY_SPLIT_RE = /\s*(<-->|<->|-->|==>|──▶|──>|─>|->|=>|→|⟶|↔|⇌|←)\s*/;

function DiagramBlock({
  content,
  label = 'Diagram',
}: {
  content: string;
  label?: string;
}) {
  const [copied, setCopied] = useState(false);

  return (
    <div
      dir="ltr"
      className="rich-block-enter my-2 rounded-xl border border-slate-200 dark:border-slate-700/80 bg-slate-50/90 dark:bg-slate-950/75 text-slate-900 dark:text-slate-100 overflow-hidden shadow-2xs"
    >
      <div className="px-3 py-1.5 border-b border-slate-200/80 dark:border-slate-800/90 bg-white/65 dark:bg-slate-900/65 flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
        <span className="font-mono font-medium inline-flex items-center gap-1.5">
          <Workflow className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400 shrink-0" />
          <span>{label}</span>
        </span>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            navigator.clipboard?.writeText(content);
            setCopied(true);
            setTimeout(() => setCopied(false), 1400);
          }}
          aria-label="Copy diagram"
          className="inline-flex items-center gap-1 hover:text-slate-800 dark:hover:text-slate-200 transition-colors cursor-pointer"
        >
          {copied ? (
            <Check className="w-3.5 h-3.5 text-emerald-500 dark:text-emerald-400" />
          ) : (
            <Copy className="w-3.5 h-3.5" />
          )}
          <span>{copied ? 'Copied' : 'Copy'}</span>
        </button>
      </div>
      <pre className="p-3.5 overflow-x-auto text-[12.5px] sm:text-[13px] leading-[1.28] font-mono whitespace-pre text-left">
        <code>{content}</code>
      </pre>
    </div>
  );
}

function PathwaySpan({
  text,
  variant,
  depth,
  parentDir,
}: {
  text: string;
  variant: MessageVariant;
  depth: number;
  parentDir?: TextDirection;
}) {
  const parts = useMemo(() => text.split(PATHWAY_SPLIT_RE), [text]);
  const isChain = parts.length >= 3;
  const flowDir = useMemo(
    () => detectDominantDirection(text, parentDir ?? 'ltr'),
    [text, parentDir]
  );

  const steps = useMemo(() => {
    if (!isChain) return [];
    const list: Array<{ label: string; connectorAfter?: string }> = [];
    for (let i = 0; i < parts.length; i += 2) {
      const label = (parts[i] ?? '').trim();
      const rawConn = parts[i + 1];
      const connectorAfter =
        rawConn === '<-->' || rawConn === '<->' || rawConn === '↔' || rawConn === '⇌'
          ? '↔'
          : rawConn;
      if (label) {
        list.push({ label, connectorAfter });
      }
    }
    return list;
  }, [isChain, parts]);

  const containerRef = useRef<HTMLSpanElement | null>(null);
  const nodeRefs = useRef<Array<HTMLSpanElement | null>>([]);
  const [paths, setPaths] = useState<PathwayConnector[]>([]);
  const [isMultiRow, setIsMultiRow] = useState(false);
  const uid = useId().replace(/:/g, '');

  const recomputeConnectors = useMemo(() => {
    return () => {
      const container = containerRef.current;
      if (!container || steps.length < 2) {
        setPaths([]);
        setIsMultiRow(false);
        return;
      }
      const cRect = container.getBoundingClientRect();
      if (cRect.width <= 0) return;

      const rects = steps.map((_, idx) => {
        const node = nodeRefs.current[idx];
        if (!node) return { left: 0, top: 0, width: 0, height: 0 };
        const nRect = node.getBoundingClientRect();
        return {
          left: nRect.left - cRect.left,
          top: nRect.top - cRect.top,
          width: nRect.width,
          height: nRect.height,
        };
      });

      const computed = computePathwayConnectors({
        rects,
        connectors: steps.map((s) => s.connectorAfter),
        flowDir,
        containerWidth: cRect.width,
      });
      setPaths(computed.paths);
      setIsMultiRow(computed.isMultiRow);
    };
  }, [flowDir, steps]);

  useLayoutEffect(() => {
    if (!isChain || steps.length < 2) return;
    recomputeConnectors();
  }, [isChain, steps.length, recomputeConnectors]);

  useEffect(() => {
    if (!isChain || steps.length < 2) return;
    const container = containerRef.current;
    if (!container) return;

    let rafId = 0;
    const scheduleRecompute = () => {
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(recomputeConnectors);
    };

    const observer =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(scheduleRecompute)
        : null;
    observer?.observe(container);
    nodeRefs.current.forEach((node) => {
      if (node) observer?.observe(node);
    });

    if (typeof document !== 'undefined' && document.fonts?.ready) {
      document.fonts.ready.then(scheduleRecompute).catch(() => {});
    }

    return () => {
      cancelAnimationFrame(rafId);
      observer?.disconnect();
    };
  }, [isChain, steps.length, recomputeConnectors]);

  if (!isChain || steps.length < 2) {
    return (
      <span
        dir={flowDir}
        className="rich-concept-chip px-1.5 py-0.5 mx-0.5 rounded-md font-medium bg-indigo-50/90 dark:bg-indigo-950/60 text-indigo-800 dark:text-indigo-200 border border-indigo-200/90 dark:border-indigo-800/70 shadow-2xs"
      >
        <RichInlineText
          text={text}
          variant={variant}
          depth={depth + 1}
          parentDir={flowDir}
        />
      </span>
    );
  }

  const arrowEndId = `pathway-arrow-end-${uid}`;
  const arrowStartId = `pathway-arrow-start-${uid}`;

  return (
    <span
      ref={containerRef}
      dir={flowDir}
      style={{ columnGap: '28px', rowGap: '28px' }}
      className={`relative inline-flex flex-wrap items-center max-w-full ${
        isMultiRow ? 'my-2 align-middle' : 'my-1 align-middle'
      }`}
    >
      <svg
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 w-full h-full overflow-visible text-sky-600 dark:text-sky-400"
      >
        <defs>
          <marker
            id={arrowEndId}
            markerUnits="userSpaceOnUse"
            markerWidth="8"
            markerHeight="8"
            refX="7"
            refY="4"
            orient="auto"
          >
            <path d="M 0.5 1.1 L 7.2 4 L 0.5 6.9 Z" fill="currentColor" />
          </marker>
          <marker
            id={arrowStartId}
            markerUnits="userSpaceOnUse"
            markerWidth="8"
            markerHeight="8"
            refX="1"
            refY="4"
            orient="auto"
          >
            <path d="M 7.5 1.1 L 0.8 4 L 7.5 6.9 Z" fill="currentColor" />
          </marker>
        </defs>
        {paths.map((p) => (
          <g key={p.id}>
            <path
              d={p.d}
              fill="none"
              stroke="currentColor"
              strokeWidth="1.75"
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeOpacity="0.88"
              markerStart={p.isBidirectional ? `url(#${arrowStartId})` : undefined}
              markerEnd={`url(#${arrowEndId})`}
            />
            <path
              d={p.d}
              fill="none"
              stroke="currentColor"
              strokeWidth="1.75"
              strokeLinecap="round"
              strokeLinejoin="round"
              className="pathway-train-pulse"
            />
            {!p.isBidirectional ? (
              <circle
                cx={p.startX}
                cy={p.startY}
                r="2.4"
                fill="currentColor"
                opacity="0.95"
              />
            ) : null}
          </g>
        ))}
      </svg>

      {steps.map((step, sIdx) => {
        const stepDir = detectDominantDirection(step.label, flowDir);
        return (
          <span
            key={sIdx}
            ref={(el) => {
              nodeRefs.current[sIdx] = el;
            }}
            dir={stepDir}
            style={{ '--stagger-idx': sIdx } as CSSProperties}
            className="rich-block-enter relative z-10 inline-block max-w-full rounded-lg border border-sky-200/95 dark:border-sky-700/75 bg-white/95 dark:bg-slate-900/95 px-2.5 py-1 text-[0.92em] font-medium leading-snug text-slate-900 dark:text-slate-100 shadow-2xs transition-colors hover:border-sky-400 dark:hover:border-sky-500"
          >
            <span className="bidi-isolate block">
              <RichInlineText
                text={step.label}
                variant={variant}
                depth={depth + 1}
                parentDir={stepDir}
              />
            </span>
            {sIdx < steps.length - 1 && step.connectorAfter ? (
              <span className="sr-only">{` ${step.connectorAfter} `}</span>
            ) : null}
          </span>
        );
      })}
    </span>
  );
}

const INLINE_TOKEN_RE =
  /(\$\$(?:[^$\n]|\\\$)+\$\$|\$(?!\s)(?:[^$\n]|\\\$)+?(?<!\s)\$|\\\((?:[^)\n]|\\\))+?\\\)|\[\[\s*[Ii][Mm][Gg][-_\s]?\d+\s*\]\]|`[^`\n]+`|==[^=\n]+==|!![^!\n]+!!|\+\+[^+\n]+\+\+|@@[^@\n]+@@|\^\^(?!\s)[^\^\n]+?(?<!\s)\^\^|%%(?!\s)(?:[^%\n]|%(?!%))*?(?<!\s)%%|~~[^~\n]+~~|__[^_\n]+__|\*\*[^\s*](?:[^\n]*?[^\s*])?\*\*|\*[^\s*](?:[^*\n]*?[^\s*])?\*)/;

const TEXTBOOK_CHIP_RE = /^\[\[\s*IMG[-_\s]?(\d+)\s*\]\]$/i;

const BARE_INLINE_LATEX_RE =
  /(?:[A-Za-z0-9_()[\]^*/.+\-%]+\s*=\s*)?[A-Za-z0-9_()[\]^*/.+\-% ]*\\(?:frac\{[^{}]+\}\{[^{}]+\}|sqrt\{[^{}]+\}|times|div|cdot|pm|neq|leq|geq|approx|Omega|mu|alpha|beta|gamma|Delta|Sigma)(?:\s*[A-Za-z0-9_()[\]^*/.=+\-%]+)*/g;

function pushPlainTextWithBareMath(
  chunk: string,
  nodes: ReactNode[],
  variant: MessageVariant,
  keyPrefix: string
) {
  if (!chunk) return;
  if (!chunk.includes('\\')) {
    nodes.push(chunk);
    return;
  }

  BARE_INLINE_LATEX_RE.lastIndex = 0;
  let lastIdx = 0;
  let seq = 0;
  let m: RegExpExecArray | null;

  while ((m = BARE_INLINE_LATEX_RE.exec(chunk)) !== null) {
    let rawExpr = m[0];
    let exprStart = m.index;
    const trimmedLeadingLen = rawExpr.length - rawExpr.trimStart().length;
    rawExpr = rawExpr.trimStart();
    exprStart += trimmedLeadingLen;

    // Preserve trailing punctuation or unmatched outer parentheses as plain prose text
    let trimmedExpr = rawExpr.replace(/[.,;:!?]+$/, '');
    while (trimmedExpr.startsWith('(')) {
      const closeCount = (trimmedExpr.match(/\)/g) || []).length;
      const openCount = (trimmedExpr.match(/\(/g) || []).length;
      if (openCount > closeCount) {
        const afterDrop = trimmedExpr.slice(1);
        const afterTrim = afterDrop.trimStart();
        exprStart += 1 + (afterDrop.length - afterTrim.length);
        trimmedExpr = afterTrim;
      } else {
        break;
      }
    }
    while (trimmedExpr.endsWith(')')) {
      const closeCount = (trimmedExpr.match(/\)/g) || []).length;
      const openCount = (trimmedExpr.match(/\(/g) || []).length;
      if (closeCount > openCount) {
        trimmedExpr = trimmedExpr.slice(0, -1).trimEnd();
      } else {
        break;
      }
    }
    // Strip wrapping parens if prose wrote `(I^2 \times R)` or `(5 \times 4 = 20W)`
    let wrappedInParens = false;
    if (trimmedExpr.startsWith('(') && trimmedExpr.endsWith(')')) {
      let depth = 0;
      let balancedOuter = true;
      for (let k = 0; k < trimmedExpr.length - 1; k++) {
        if (trimmedExpr[k] === '(') depth++;
        else if (trimmedExpr[k] === ')') depth--;
        if (depth === 0 && k < trimmedExpr.length - 1) {
          balancedOuter = false;
          break;
        }
      }
      if (balancedOuter) {
        wrappedInParens = true;
      }
    }

    const beforeText = chunk.slice(lastIdx, exprStart).replace(/\\([!?.#*_~|\\])/g, '$1');
    if (beforeText) {
      nodes.push(beforeText);
    }

    if (wrappedInParens) {
      nodes.push('(');
      nodes.push(
        <MathSpan
          key={`${keyPrefix}_bm_${seq++}`}
          expr={trimmedExpr.slice(1, -1).trim()}
          variant={variant}
        />
      );
      nodes.push(')');
    } else if (trimmedExpr) {
      nodes.push(
        <MathSpan
          key={`${keyPrefix}_bm_${seq++}`}
          expr={trimmedExpr}
          variant={variant}
        />
      );
    }

    lastIdx = exprStart + trimmedExpr.length;
  }

  const tailText = chunk.slice(lastIdx).replace(/\\([!?.#*_~|\\])/g, '$1');
  if (tailText) {
    nodes.push(tailText);
  }
}

export function RichInlineText({
  text,
  variant = 'assistant',
  depth = 0,
  parentDir,
}: {
  text: string;
  variant?: MessageVariant;
  depth?: number;
  parentDir?: TextDirection;
}) {
  if (!text) return null;
  if (depth > 4) return <>{text}</>;

  const nodes: ReactNode[] = [];
  let remaining = text;
  let keyCounter = 0;

  while (remaining.length > 0) {
    const match = INLINE_TOKEN_RE.exec(remaining);
    if (!match || match.index === undefined) {
      pushPlainTextWithBareMath(remaining, nodes, variant, `${depth}_tail_${keyCounter}`);
      break;
    }

    if (match.index > 0) {
      pushPlainTextWithBareMath(
        remaining.slice(0, match.index),
        nodes,
        variant,
        `${depth}_pre_${keyCounter}`
      );
    }

    const token = match[0];
    const k = `${depth}_${keyCounter++}`;

    if (token.startsWith('$$') && token.endsWith('$$') && token.length > 4) {
      nodes.push(<MathSpan key={k} expr={token.slice(2, -2)} variant={variant} />);
    } else if (token.startsWith('$') && token.endsWith('$') && token.length > 2) {
      nodes.push(<MathSpan key={k} expr={token.slice(1, -1)} variant={variant} />);
    } else if (token.startsWith('\\(') && token.endsWith('\\)') && token.length > 4) {
      nodes.push(<MathSpan key={k} expr={token.slice(2, -2)} variant={variant} />);
    } else if (TEXTBOOK_CHIP_RE.test(token)) {
      // Textbook figures live in the Textbook tab; ignore any legacy [[IMG-N]] markers in text.
    } else if (token.startsWith('`') && token.endsWith('`') && token.length > 2) {
      const inner = token.slice(1, -1);
      if (/^(==[^=\n]+==|!![^!\n]+!!|\+\+[^+\n]+\+\+|@@[^@\n]+@@|\^\^[^\^\n]+\^\^|%%[^%\n]+%%)$/.test(inner)) {
        nodes.push(
          <RichInlineText
            key={k}
            text={inner}
            variant={variant}
            depth={depth + 1}
            parentDir={parentDir}
          />
        );
      } else {
        nodes.push(
          <code
            key={k}
            dir="ltr"
            className="inline-block px-1.5 py-0.5 rounded font-mono text-[0.85em] bg-slate-100 dark:bg-slate-800/90 text-sky-700 dark:text-sky-300 border border-slate-200/80 dark:border-slate-700"
          >
            {inner}
          </code>
        );
      }
    } else if (
      (token.startsWith('==') && token.endsWith('==') && token.length > 4) ||
      (token.startsWith('!!') && token.endsWith('!!') && token.length > 4) ||
      (token.startsWith('++') && token.endsWith('++') && token.length > 4) ||
      (token.startsWith('@@') && token.endsWith('@@') && token.length > 4)
    ) {
      nodes.push(
        <RichInlineText
          key={k}
          text={token.slice(2, -2)}
          variant={variant}
          depth={depth + 1}
          parentDir={parentDir}
        />
      );
    } else if (token.startsWith('^^') && token.endsWith('^^') && token.length > 4) {
      nodes.push(
        <PathwaySpan
          key={k}
          text={token.slice(2, -2)}
          variant={variant}
          depth={depth}
          parentDir={parentDir ?? detectDominantDirection(text)}
        />
      );
    } else if (token.startsWith('%%') && token.endsWith('%%') && token.length > 4) {
      nodes.push(
        <ClozeSpan
          key={k}
          text={token.slice(2, -2)}
          variant={variant}
          depth={depth}
          parentDir={parentDir}
        />
      );
    } else if (token.startsWith('~~') && token.endsWith('~~') && token.length > 4) {
      nodes.push(
        <del key={k} className="line-through opacity-70 decoration-rose-500/80">
          <RichInlineText
            text={token.slice(2, -2)}
            variant={variant}
            depth={depth + 1}
            parentDir={parentDir}
          />
        </del>
      );
    } else if (token.startsWith('__') && token.endsWith('__') && token.length > 4) {
      nodes.push(
        <span
          key={k}
          className="underline decoration-2 underline-offset-4 decoration-sky-500/75"
        >
          <RichInlineText
            text={token.slice(2, -2)}
            variant={variant}
            depth={depth + 1}
            parentDir={parentDir}
          />
        </span>
      );
    } else if (token.startsWith('**') && token.endsWith('**') && token.length > 4) {
      nodes.push(
        <strong key={k} className="font-semibold text-slate-950 dark:text-white">
          <RichInlineText
            text={token.slice(2, -2)}
            variant={variant}
            depth={depth + 1}
            parentDir={parentDir}
          />
        </strong>
      );
    } else if (token.startsWith('*') && token.endsWith('*') && token.length > 2) {
      nodes.push(
        <em key={k} className="italic">
          <RichInlineText
            text={token.slice(1, -1)}
            variant={variant}
            depth={depth + 1}
            parentDir={parentDir}
          />
        </em>
      );
    } else {
      nodes.push(token);
    }

    remaining = remaining.slice(match.index + token.length);
  }

  return <>{nodes}</>;
}

export type CalloutKind = Exclude<SemanticBoxVariant, 'quote'>;

const CALLOUT_CONFIG: Record<
  CalloutKind,
  {
    title: string;
    faTitle: string;
    icon: typeof Lightbulb;
    wrapperClass: string;
    iconBoxClass: string;
    titleClass: string;
    topBarClass: string;
    headerBorderClass: string;
  }
> = {
  key: {
    title: 'Key Point',
    faTitle: 'نکته کلیدی',
    icon: Lightbulb,
    wrapperClass:
      'border-sky-200/90 dark:border-sky-800/80 bg-gradient-to-br from-sky-50/85 via-white to-sky-50/40 dark:from-sky-950/45 dark:via-slate-900 dark:to-sky-950/20 text-slate-900 dark:text-slate-100',
    iconBoxClass:
      'bg-sky-100/90 dark:bg-sky-900/70 text-sky-600 dark:text-sky-300 border-sky-200/90 dark:border-sky-700/70',
    titleClass: 'text-sky-700 dark:text-sky-300',
    topBarClass: 'from-sky-400 via-cyan-400 to-transparent',
    headerBorderClass: 'border-sky-200/70 dark:border-sky-800/60',
  },
  tip: {
    title: 'Pro Tip',
    faTitle: 'نکته طلایی',
    icon: Sparkles,
    wrapperClass:
      'border-amber-200/95 dark:border-amber-800/75 bg-gradient-to-br from-amber-50/85 via-white to-emerald-50/35 dark:from-amber-950/35 dark:via-slate-900 dark:to-emerald-950/20 text-slate-900 dark:text-slate-100',
    iconBoxClass:
      'bg-amber-100/95 dark:bg-amber-900/70 text-amber-700 dark:text-amber-300 border-amber-200/90 dark:border-amber-700/70',
    titleClass: 'text-amber-800 dark:text-amber-300',
    topBarClass: 'from-amber-400 via-emerald-400 to-transparent',
    headerBorderClass: 'border-amber-200/70 dark:border-amber-800/60',
  },
  goal: {
    title: 'Chapter Goal',
    faTitle: 'هدف فصل',
    icon: Target,
    wrapperClass:
      'border-teal-200/90 dark:border-teal-800/80 bg-gradient-to-br from-teal-50/85 via-white to-cyan-50/40 dark:from-teal-950/45 dark:via-slate-900 dark:to-cyan-950/20 text-slate-900 dark:text-slate-100',
    iconBoxClass:
      'bg-teal-100/90 dark:bg-teal-900/70 text-teal-700 dark:text-teal-300 border-teal-200/90 dark:border-teal-700/70',
    titleClass: 'text-teal-800 dark:text-teal-300',
    topBarClass: 'from-teal-500 via-cyan-400 to-transparent',
    headerBorderClass: 'border-teal-200/70 dark:border-teal-800/60',
  },
  formula: {
    title: 'Formula & Law',
    faTitle: 'فرمول و قانون',
    icon: Sigma,
    wrapperClass:
      'border-indigo-200/90 dark:border-indigo-800/80 bg-gradient-to-br from-indigo-50/75 via-slate-50/90 to-white dark:from-indigo-950/45 dark:via-slate-900 dark:to-slate-950 text-slate-900 dark:text-slate-100',
    iconBoxClass:
      'bg-indigo-100/90 dark:bg-indigo-900/70 text-indigo-700 dark:text-indigo-300 border-indigo-200/90 dark:border-indigo-700/70',
    titleClass: 'text-indigo-800 dark:text-indigo-300',
    topBarClass: 'from-indigo-500 via-violet-400 to-transparent',
    headerBorderClass: 'border-indigo-200/70 dark:border-indigo-800/60',
  },
  summary: {
    title: 'Summary',
    faTitle: 'جمع‌بندی',
    icon: BookmarkCheck,
    wrapperClass:
      'border-emerald-200/90 dark:border-emerald-800/80 bg-gradient-to-br from-emerald-50/85 via-white to-teal-50/40 dark:from-emerald-950/45 dark:via-slate-900 dark:to-teal-950/20 text-slate-900 dark:text-slate-100',
    iconBoxClass:
      'bg-emerald-100/90 dark:bg-emerald-900/70 text-emerald-700 dark:text-emerald-300 border-emerald-200/90 dark:border-emerald-700/70',
    titleClass: 'text-emerald-800 dark:text-emerald-300',
    topBarClass: 'from-emerald-500 via-teal-400 to-transparent',
    headerBorderClass: 'border-emerald-200/70 dark:border-emerald-800/60',
  },
  activity: {
    title: 'Activity',
    faTitle: 'فعالیت',
    icon: ClipboardList,
    wrapperClass:
      'border-blue-200/90 dark:border-blue-800/80 bg-gradient-to-br from-blue-50/80 via-white to-indigo-50/35 dark:from-blue-950/40 dark:via-slate-900 dark:to-indigo-950/20 text-slate-900 dark:text-slate-100',
    iconBoxClass:
      'bg-blue-100/90 dark:bg-blue-900/70 text-blue-700 dark:text-blue-300 border-blue-200/90 dark:border-blue-700/70',
    titleClass: 'text-blue-800 dark:text-blue-300',
    topBarClass: 'from-blue-500 via-indigo-400 to-transparent',
    headerBorderClass: 'border-blue-200/70 dark:border-blue-800/60',
  },
  trap: {
    title: 'Watch Out',
    faTitle: 'توجه و هشدار',
    icon: AlertTriangle,
    wrapperClass:
      'border-rose-200/90 dark:border-rose-800/80 bg-gradient-to-br from-rose-50/85 via-white to-amber-50/35 dark:from-rose-950/45 dark:via-slate-900 dark:to-rose-950/20 text-slate-900 dark:text-slate-100',
    iconBoxClass:
      'bg-rose-100/90 dark:bg-rose-900/70 text-rose-600 dark:text-rose-300 border-rose-200/90 dark:border-rose-700/70',
    titleClass: 'text-rose-700 dark:text-rose-300',
    topBarClass: 'from-rose-400 via-amber-400 to-transparent',
    headerBorderClass: 'border-rose-200/70 dark:border-rose-800/60',
  },
  example: {
    title: 'Example',
    faTitle: 'مثال',
    icon: FlaskConical,
    wrapperClass:
      'border-indigo-200/90 dark:border-indigo-800/80 bg-gradient-to-br from-indigo-50/85 via-white to-sky-50/40 dark:from-indigo-950/45 dark:via-slate-900 dark:to-indigo-950/20 text-slate-900 dark:text-slate-100',
    iconBoxClass:
      'bg-indigo-100/90 dark:bg-indigo-900/70 text-indigo-600 dark:text-indigo-300 border-indigo-200/90 dark:border-indigo-700/70',
    titleClass: 'text-indigo-700 dark:text-indigo-300',
    topBarClass: 'from-indigo-400 via-sky-400 to-transparent',
    headerBorderClass: 'border-indigo-200/70 dark:border-indigo-800/60',
  },
  vocab: {
    title: 'Terminology',
    faTitle: 'واژه‌شناسی',
    icon: BookMarked,
    wrapperClass:
      'border-amber-200/90 dark:border-amber-800/80 bg-gradient-to-br from-amber-50/80 via-white to-orange-50/35 dark:from-amber-950/40 dark:via-slate-900 dark:to-amber-950/20 text-slate-900 dark:text-slate-100',
    iconBoxClass:
      'bg-amber-100/90 dark:bg-amber-900/70 text-amber-700 dark:text-amber-300 border-amber-200/90 dark:border-amber-700/70',
    titleClass: 'text-amber-800 dark:text-amber-300',
    topBarClass: 'from-amber-400 via-orange-300 to-transparent',
    headerBorderClass: 'border-amber-200/70 dark:border-amber-800/60',
  },
  process: {
    title: 'Sequence',
    faTitle: 'فرایند',
    icon: ListChecks,
    wrapperClass:
      'border-cyan-200/90 dark:border-cyan-800/80 bg-gradient-to-br from-cyan-50/80 via-white to-sky-50/40 dark:from-cyan-950/40 dark:via-slate-900 dark:to-sky-950/20 text-slate-900 dark:text-slate-100',
    iconBoxClass:
      'bg-cyan-100/90 dark:bg-cyan-900/70 text-cyan-700 dark:text-cyan-300 border-cyan-200/90 dark:border-cyan-700/70',
    titleClass: 'text-cyan-700 dark:text-cyan-300',
    topBarClass: 'from-cyan-400 via-sky-400 to-transparent',
    headerBorderClass: 'border-cyan-200/70 dark:border-cyan-800/60',
  },
  compare: {
    title: 'Comparison',
    faTitle: 'مقایسه',
    icon: GitCompare,
    wrapperClass:
      'border-violet-200/90 dark:border-violet-800/80 bg-gradient-to-br from-violet-50/80 via-white to-sky-50/35 dark:from-violet-950/40 dark:via-slate-900 dark:to-slate-900 text-slate-900 dark:text-slate-100',
    iconBoxClass:
      'bg-violet-100/90 dark:bg-violet-900/70 text-violet-700 dark:text-violet-300 border-violet-200/90 dark:border-violet-700/70',
    titleClass: 'text-violet-700 dark:text-violet-300',
    topBarClass: 'from-violet-400 via-indigo-400 to-transparent',
    headerBorderClass: 'border-violet-200/70 dark:border-violet-800/60',
  },
};

export function getBookBoxCardClasses(variant: SemanticBoxVariant): string {
  if (variant === 'quote') {
    return 'border-slate-200/90 dark:border-slate-700/80 border-s-[3px] border-s-slate-400/80 dark:border-s-slate-500/80 bg-slate-50/75 dark:bg-slate-800/45 text-slate-800 dark:text-slate-200';
  }
  return CALLOUT_CONFIG[variant].wrapperClass;
}

const RAIL_TIER_BORDER_CLASS: Record<HierarchyRailTier, string> = {
  h2: 'border-indigo-400/75 dark:border-indigo-500/65',
  h3: 'border-sky-400/80 dark:border-sky-500/65',
  h4: 'border-teal-400/80 dark:border-teal-500/65',
};

export function getHeadingStemBgClass(
  variant: HeadingVariant,
  level: 2 | 3 | 4
): string {
  if (level === 2) {
    if (variant === 'summary') return 'bg-emerald-400/85 dark:bg-emerald-500/70';
    if (variant === 'quiz') return 'bg-violet-400/85 dark:bg-violet-500/70';
    return 'bg-indigo-400/80 dark:bg-indigo-500/65';
  }
  if (level === 3) {
    if (variant === 'aside') return 'bg-amber-400/90 dark:bg-amber-500/75';
    return 'bg-sky-400/85 dark:bg-sky-500/70';
  }
  return 'bg-teal-400/85 dark:bg-teal-500/70';
}

const GROUP_RAIL_CONFIG: Record<2 | 3 | 4, { padClass: string; railPosClass: string }> = {
  2: {
    padClass: 'ps-9 sm:ps-10 pt-2 pb-1',
    railPosClass: 'start-[24px] sm:start-[26px]',
  },
  3: {
    padClass: 'ps-[34px] pt-2 pb-1',
    railPosClass: 'start-[11px]',
  },
  4: {
    padClass: 'ps-7 pt-1.5 pb-1',
    railPosClass: 'start-[9px]',
  },
};

export function HierarchyGroupWrap({
  level,
  headingVariant,
  dir,
  children,
}: {
  level: 2 | 3 | 4;
  headingVariant: HeadingVariant;
  dir: TextDirection;
  children: ReactNode;
}) {
  const cfg = GROUP_RAIL_CONFIG[level];
  const stemBg = getHeadingStemBgClass(headingVariant, level);
  return (
    <div
      dir={dir}
      data-hierarchy-rail={`h${level}`}
      data-hierarchy-variant={headingVariant}
      className={`relative ${cfg.padClass}`}
    >
      <span
        aria-hidden="true"
        className={`pointer-events-none absolute ${cfg.railPosClass} top-0 bottom-3 w-[2px] rounded-b-full ${stemBg}`}
      />
      {children}
    </div>
  );
}

export function HierarchyRailWrap({
  tiers,
  dir,
  children,
}: {
  tiers: HierarchyRailTier[];
  dir: TextDirection;
  children: ReactNode;
}) {
  if (tiers.length === 0) {
    return <>{children}</>;
  }
  let node = children;
  for (let idx = tiers.length - 1; idx >= 0; idx--) {
    const tier = tiers[idx];
    node = (
      <div
        dir={dir}
        data-hierarchy-rail={tier}
        className={`border-s-[2px] ${RAIL_TIER_BORDER_CLASS[tier]} ps-3 sm:ps-3.5 ms-1`}
      >
        {node}
      </div>
    );
  }
  return <>{node}</>;
}

interface RichCollectedBlock {
  id: string;
  headingMeta: HeadingHierarchyMeta | null;
  render: (hasChildren: boolean) => ReactNode;
}

function RichTextBlock({
  content,
  variant = 'assistant',
  bookPage = false,
  insideBookBox = false,
  quoteDepth = 0,
  listDepth = 0,
  suppressScopeRails = false,
  inQuizSection = false,
  hasTreeChildren = false,
  baseDir,
}: {
  content: string;
  variant?: MessageVariant;
  bookPage?: boolean;
  insideBookBox?: boolean;
  quoteDepth?: number;
  listDepth?: number;
  suppressScopeRails?: boolean;
  inQuizSection?: boolean;
  hasTreeChildren?: boolean;
  baseDir?: TextDirection;
}) {
  const normalizedContent = useMemo(
    () => normalizeMarkdownHeadingHierarchy(content),
    [content]
  );
  const docDir = useMemo(
    () => baseDir ?? detectDocumentDirection(normalizedContent),
    [baseDir, normalizedContent]
  );
  const lines = normalizedContent.split(/\r?\n/);
  const collectedItems: RichCollectedBlock[] = [];
  let lastBlockType: 'boxed' | 'heading' | 'hr' | 'prose' | null = null;
  let activeQuizSection = inQuizSection;
  const shouldApplyScopeRails =
    !suppressScopeRails && quoteDepth === 0 && !insideBookBox && listDepth === 0;
  const pushCollected = (
    id: string,
    nodeOrRenderer: ReactNode | ((hasChildren: boolean) => ReactNode),
    headingMeta: HeadingHierarchyMeta | null = null
  ) => {
    const render =
      typeof nodeOrRenderer === 'function' ? nodeOrRenderer : () => nodeOrRenderer;
    collectedItems.push({ id, headingMeta, render });
  };
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    // Blank line
    if (!trimmed) {
      i++;
      continue;
    }

    // Display math block $$...$$ or \[...\]
    if (trimmed.startsWith('$$') || trimmed.startsWith('\\[')) {
      const isBracket = trimmed.startsWith('\\[');
      const closeDelim = isBracket ? '\\]' : '$$';
      const openLen = 2;

      if (trimmed.length > 4 && trimmed.endsWith(closeDelim)) {
        pushCollected(
          `dm_${i}`,
          <MathSpan
            key={`dm_${i}`}
            expr={trimmed.slice(openLen, -2)}
            displayMode
            variant={variant}
          />
        );
        lastBlockType = 'boxed';
        i++;
        continue;
      }

      const mathLines: string[] = [trimmed.slice(openLen)];
      let j = i + 1;
      let closed = false;
      while (j < lines.length) {
        const nextLine = lines[j];
        const closeIdx = nextLine.indexOf(closeDelim);
        if (closeIdx !== -1) {
          mathLines.push(nextLine.slice(0, closeIdx));
          closed = true;
          j++;
          break;
        }
        mathLines.push(nextLine);
        j++;
      }

      if (closed) {
        pushCollected(
          `dm_${i}`,
          <MathSpan
            key={`dm_${i}`}
            expr={mathLines.join('\n')}
            displayMode
            variant={variant}
          />
        );
        lastBlockType = 'boxed';
        i = j;
        continue;
      }
    }

    // Horizontal rule — omit when adjacent to boxed blocks (callouts/quotes/tables/h1) or headings
    // so cards never get a stray line rendered directly beneath them.
    if (/^(?:---+|\*\*\*+|___+)$/.test(trimmed)) {
      let nextTrimmed = '';
      for (let k = i + 1; k < lines.length; k++) {
        const candidate = lines[k].trim();
        if (candidate) {
          nextTrimmed = candidate;
          break;
        }
      }
      const nextIsStructural =
        !nextTrimmed ||
        /^#{1,6}\s+/.test(nextTrimmed) ||
        /^>/.test(nextTrimmed) ||
        /^(?:---+|\*\*\*+|___+)$/.test(nextTrimmed) ||
        nextTrimmed.startsWith('$$') ||
        nextTrimmed.startsWith('\\[');

      const suppressHr =
        lastBlockType === null ||
        lastBlockType === 'boxed' ||
        lastBlockType === 'heading' ||
        lastBlockType === 'hr' ||
        nextIsStructural;

      if (!suppressHr) {
        pushCollected(
          `hr_${i}`,
          <div
            key={`hr_${i}`}
            className="my-3 h-px w-full bg-slate-200/75 dark:bg-slate-800/80"
          />
        );
        lastBlockType = 'hr';
      }
      i++;
      continue;
    }

    // Headings (#, ##, ###, ####, #####, ######) or standalone plain-text Chapter/Section headings
    const explicitHeadingMatch = trimmed.match(/^(#{1,6})\s+(.+)$/);
    let inferredHeadingLevel: number | null = null;
    if (!explicitHeadingMatch) {
      const prevIsBlank = i === 0 || !lines[i - 1].trim();
      const nextIsBlank = i === lines.length - 1 || !lines[i + 1].trim();
      if (
        prevIsBlank &&
        nextIsBlank &&
        trimmed.length <= 130 &&
        !/[.!?؟؛:]$/.test(trimmed) &&
        !trimmed.startsWith('>') &&
        !/^(?:[-*•]\s|[0-9۰-۹٠-٩]+[.)]\s)/.test(trimmed)
      ) {
        const candidateParsed = splitHeadingLabelAndTitle(trimmed);
        if (candidateParsed.tierHint === 1 && candidateParsed.label && candidateParsed.title) {
          inferredHeadingLevel = 1;
        } else if (candidateParsed.tierHint === 2 && candidateParsed.label && candidateParsed.title) {
          const isNumericLabel = /^[0-9۰-۹٠-٩]+[-.][0-9۰-۹٠-٩]+$/.test(candidateParsed.label);
          const startsWithUnitOrRange =
            /^(?:تا|و|یا|to|V|A|mA|W|Hz|MHz|GHz|Ω|ولت|آمپر|وات|اهم|هرتز)\b/i.test(
              candidateParsed.title
            );
          if (!isNumericLabel || !startsWithUnitOrRange) {
            inferredHeadingLevel = 2;
          }
        }
      }
    }

    if (explicitHeadingMatch || inferredHeadingLevel !== null) {
      const level = explicitHeadingMatch ? explicitHeadingMatch[1].length : inferredHeadingLevel!;
      const text = explicitHeadingMatch ? explicitHeadingMatch[2] : trimmed;
      const headingDir = detectBaseDirection(text, docDir, true);
      const parsedHeading = splitHeadingLabelAndTitle(text);
      const useCompactBoxHeading = quoteDepth > 0 || insideBookBox;
      const hVariant = classifyHeadingVariant(level, text);

      if (level === 1 && !useCompactBoxHeading) {
        activeQuizSection = false;
        pushCollected(
          `h1_${i}`,
          <div
            key={`h_${i}`}
            dir={headingDir}
            className={`rich-block-enter ${bookPage ? 'pt-1.5 pb-2' : 'pt-1 pb-1.5'}`}
          >
            <InteractiveTitleFrame bookPage={bookPage}>
              {parsedHeading.label && parsedHeading.title ? (
                <div className="relative z-10 space-y-1">
                  <div className="flex items-center gap-2 text-xs sm:text-[13px] font-semibold tracking-wide text-sky-700 dark:text-sky-300">
                    <span
                      aria-hidden="true"
                      className="w-3.5 h-1 rounded-full bg-sky-500 dark:bg-sky-400 shrink-0"
                    />
                    <span className="bidi-isolate">
                      <RichInlineText
                        text={parsedHeading.label}
                        variant={variant}
                        parentDir={headingDir}
                      />
                    </span>
                  </div>
                  <h1
                    className={`bidi-isolate font-display font-bold tracking-tight text-slate-950 dark:text-white text-balance ${
                      bookPage ? 'text-[21px] sm:text-[23px] leading-snug' : 'text-lg sm:text-xl leading-snug'
                    }`}
                  >
                    <RichInlineText
                      text={parsedHeading.title}
                      variant={variant}
                      parentDir={headingDir}
                    />
                  </h1>
                </div>
              ) : (
                <h1
                  className={`relative z-10 bidi-isolate font-display font-bold tracking-tight text-slate-950 dark:text-white text-balance ${
                    bookPage ? 'text-[20px] sm:text-[22px] leading-snug' : 'text-lg sm:text-xl leading-snug'
                  }`}
                >
                  <RichInlineText
                    text={text}
                    variant={variant}
                    parentDir={headingDir}
                  />
                </h1>
              )}
            </InteractiveTitleFrame>
          </div>,
          { level: 1, variant: hVariant }
        );
      } else if (level === 2 && !useCompactBoxHeading) {
        activeQuizSection = hVariant === 'quiz';
        const frameClass =
          hVariant === 'summary'
            ? 'rich-section-frame-summary'
            : hVariant === 'quiz'
              ? 'rich-section-frame-quiz'
              : 'rich-section-frame';
        const accentTextClass =
          hVariant === 'summary'
            ? 'text-emerald-700 dark:text-emerald-300'
            : hVariant === 'quiz'
              ? 'text-violet-700 dark:text-violet-300'
              : 'text-indigo-700 dark:text-indigo-300';
        const accentBarClass =
          hVariant === 'summary'
            ? 'bg-emerald-500/90 dark:bg-emerald-400/90'
            : hVariant === 'quiz'
              ? 'bg-violet-500/90 dark:bg-violet-400/90'
              : 'bg-indigo-500/85 dark:bg-indigo-400/85';
        const stemBgClass = getHeadingStemBgClass(hVariant, 2);
        const SectionBadgeIcon =
          hVariant === 'summary'
            ? BookmarkCheck
            : hVariant === 'quiz'
              ? HelpCircle
              : null;

        pushCollected(
          `h2_${i}`,
          (renderHasChildren) => (
            <div
              key={`h_${i}`}
              dir={docDir}
              className={`rich-block-enter ${
                renderHasChildren
                  ? bookPage
                    ? 'pt-2.5 pb-0'
                    : 'pt-2 pb-0'
                  : bookPage
                    ? 'pt-2.5 pb-1'
                    : 'pt-2 pb-1'
              }`}
            >
              <div
                className={`${frameClass} ${
                  bookPage ? 'px-3.5 py-2.5 sm:px-4 sm:py-3' : 'px-3.5 py-2'
                }`}
              >
                <div className="flex items-stretch gap-2.5">
                  <div className="w-5 shrink-0 flex flex-col items-center">
                    <div className="h-[24px] flex items-center justify-center shrink-0">
                      {SectionBadgeIcon ? (
                        <SectionBadgeIcon
                          className={`w-4 h-4 shrink-0 ${accentTextClass}`}
                          aria-hidden="true"
                        />
                      ) : (
                        <span
                          aria-hidden="true"
                          className={`w-1.5 h-3.5 rounded-full ${accentBarClass}`}
                        />
                      )}
                    </div>
                    {renderHasChildren ? (
                      <span
                        aria-hidden="true"
                        className={`w-[2px] flex-1 min-h-[6px] -mt-0.5 ${
                          bookPage ? '-mb-[11px] sm:-mb-[13px]' : '-mb-[9px]'
                        } ${stemBgClass}`}
                      />
                    ) : null}
                  </div>
                  {parsedHeading.label && parsedHeading.title ? (
                    <h2
                      dir={headingDir}
                      className={`bidi-isolate flex-1 min-w-0 flex flex-wrap items-baseline gap-x-2.5 gap-y-1 font-display font-bold tracking-tight text-slate-900 dark:text-slate-50 text-balance ${
                        bookPage ? 'text-[16.5px] sm:text-[17.5px] leading-snug' : 'text-[16px] leading-snug'
                      }`}
                    >
                      <span className={`text-[13px] sm:text-[13.5px] font-semibold shrink-0 ${accentTextClass}`}>
                        <RichInlineText
                          text={parsedHeading.label}
                          variant={variant}
                          parentDir={headingDir}
                        />
                      </span>
                      <span aria-hidden="true" className="text-slate-300 dark:text-slate-600 font-normal select-none">
                        ·
                      </span>
                      <span className="min-w-0">
                        <RichInlineText
                          text={parsedHeading.title}
                          variant={variant}
                          parentDir={headingDir}
                        />
                      </span>
                    </h2>
                  ) : (
                    <h2
                      dir={headingDir}
                      className={`bidi-isolate flex-1 min-w-0 font-display font-bold tracking-tight text-slate-900 dark:text-slate-50 text-balance ${
                        bookPage ? 'text-[16.5px] sm:text-[17.5px] leading-snug' : 'text-[16px] leading-snug'
                      }`}
                    >
                      <RichInlineText
                        text={text}
                        variant={variant}
                        parentDir={headingDir}
                      />
                    </h2>
                  )}
                </div>
              </div>
            </div>
          ),
          { level: 2, variant: hVariant }
        );
      } else if (level === 3 || (level <= 2 && useCompactBoxHeading)) {
        const displayLabel = parsedHeading.label
          ? normalizeBoxLabelLanguage(parsedHeading.label, text)
          : null;
        const isStandaloneKnownLabel =
          !displayLabel &&
          parsedHeading.tierHint === 3 &&
          /^(?:واژه[‌\s]*شناسی|ترمینولوژی|terminology|بیشتر\s*بدانید|فعالیت|آزمایش|فکر\s*کنید|گفت[‌\s]*و[‌\s]*گو\s*کنید|خود\s*را\s*بیازمایید|کار\s*در\s*کلاس|نکته)/i.test(
            parsedHeading.title
          );
        const pillarNumMatch =
          hVariant === 'pillar'
            ? text.match(/^\s*([0-9۰-۹٠-٩]+)[.)]\s+(.+)$/)
            : null;
        const isAside = hVariant === 'aside';
        const stemBgClass = getHeadingStemBgClass(hVariant, 3);

        pushCollected(
          `h3_${i}`,
          (renderHasChildren) => {
            const connectStem = !useCompactBoxHeading && renderHasChildren;
            return (
              <div
                key={`h_${i}`}
                dir={docDir}
                className={`rich-block-enter ${
                  useCompactBoxHeading
                    ? 'pb-1.5 mb-0.5 border-b border-slate-200/75 dark:border-slate-700/70'
                    : connectStem
                      ? bookPage
                        ? 'pt-2 pb-0'
                        : 'pt-1.5 pb-0'
                      : bookPage
                        ? 'pt-2 pb-1'
                        : 'pt-1.5 pb-1'
                }`}
              >
                <div className="flex items-stretch gap-2.5">
                  <div className="w-6 shrink-0 flex flex-col items-center">
                    {pillarNumMatch ? (
                      <span className="min-w-[1.5rem] h-6 px-1 rounded-md bg-sky-100/95 dark:bg-sky-900/75 border border-sky-300/90 dark:border-sky-700/75 text-xs font-bold tabular-nums text-sky-700 dark:text-sky-300 inline-flex items-center justify-center shrink-0">
                        {pillarNumMatch[1]}
                      </span>
                    ) : isAside ? (
                      <span className="w-6 h-6 rounded-lg bg-amber-100/95 dark:bg-amber-900/70 border border-amber-300/90 dark:border-amber-700/75 text-amber-700 dark:text-amber-300 inline-flex items-center justify-center shrink-0">
                        <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
                      </span>
                    ) : (
                      <span
                        aria-hidden="true"
                        className={`w-[4px] ${
                          connectStem ? 'h-[18px] mt-[3px] rounded-t-full' : 'h-4 mt-[3px] rounded-full'
                        } bg-sky-500 dark:bg-sky-400 shrink-0`}
                      />
                    )}
                    {connectStem ? (
                      <span
                        aria-hidden="true"
                        className={`w-[2px] flex-1 min-h-[6px] ${stemBgClass}`}
                      />
                    ) : null}
                  </div>
                  <div
                    className={`flex-1 min-w-0 ${
                      useCompactBoxHeading
                        ? ''
                        : isAside
                          ? 'pb-1.5 border-b border-dashed border-amber-300/80 dark:border-amber-700/65'
                          : hVariant === 'pillar'
                            ? 'pb-1.5 border-b border-sky-200/80 dark:border-sky-800/65'
                            : 'pb-1.5 border-b border-slate-200/75 dark:border-slate-700/70'
                    }`}
                  >
                    <h3
                      dir={headingDir}
                      className={`flex items-center font-display font-semibold text-balance ${
                        isAside
                          ? 'text-amber-900 dark:text-amber-200'
                          : 'text-slate-900 dark:text-slate-100'
                      } ${
                        bookPage ? 'text-[15px] sm:text-[15.5px] leading-snug' : 'text-[14.5px] leading-snug'
                      }`}
                    >
                      {displayLabel && parsedHeading.title ? (
                        <span className="bidi-isolate flex flex-wrap items-baseline gap-x-2 gap-y-0.5 flex-1 min-w-0">
                          <span className="text-[13px] font-semibold text-sky-700 dark:text-sky-300 shrink-0">
                            <RichInlineText
                              text={displayLabel}
                              variant={variant}
                              parentDir={headingDir}
                            />
                          </span>
                          <span aria-hidden="true" className="text-slate-300 dark:text-slate-600 font-normal select-none">
                            ·
                          </span>
                          <span className="min-w-0">
                            <RichInlineText
                              text={parsedHeading.title}
                              variant={variant}
                              parentDir={headingDir}
                            />
                          </span>
                        </span>
                      ) : (
                        <span
                          className={`bidi-isolate flex-1 min-w-0 ${
                            isStandaloneKnownLabel
                              ? 'text-[13px] font-semibold text-sky-700 dark:text-sky-300'
                              : ''
                          }`}
                        >
                          <RichInlineText
                            text={
                              pillarNumMatch
                                ? normalizeBoxLabelLanguage(pillarNumMatch[2], text)
                                : normalizeBoxLabelLanguage(text, text)
                            }
                            variant={variant}
                            parentDir={headingDir}
                          />
                        </span>
                      )}
                    </h3>
                  </div>
                </div>
              </div>
            );
          },
          !useCompactBoxHeading ? { level: 3, variant: hVariant } : null
        );
      } else {
        const h4StemBg = getHeadingStemBgClass('minor', 4);
        pushCollected(
          `h4_${i}`,
          (renderHasChildren) => {
            const connectStem = !useCompactBoxHeading && renderHasChildren;
            return (
              <div
                key={`h_${i}`}
                dir={docDir}
                className={`rich-block-enter ${
                  connectStem ? 'pt-1 pb-0' : bookPage ? 'pt-1 pb-0.5' : 'pt-0.5 pb-0.5'
                }`}
              >
                <div className="flex items-stretch gap-2">
                  <div className="w-5 shrink-0 flex flex-col items-center">
                    <span
                      aria-hidden="true"
                      className="w-2.5 h-2.5 mt-[5px] rounded-full border-[2px] border-teal-500 dark:border-teal-400 bg-white dark:bg-slate-900 shrink-0"
                    />
                    {connectStem ? (
                      <span
                        aria-hidden="true"
                        className={`w-[2px] flex-1 min-h-[5px] ${h4StemBg}`}
                      />
                    ) : null}
                  </div>
                  <h4
                    dir={headingDir}
                    className={`bidi-isolate flex-1 min-w-0 font-display font-semibold text-slate-700 dark:text-slate-300 ${
                      connectStem ? 'pb-1' : ''
                    } ${bookPage ? 'text-[14px]' : 'text-[13.5px]'}`}
                  >
                    <RichInlineText
                      text={text}
                      variant={variant}
                      parentDir={headingDir}
                    />
                  </h4>
                </div>
              </div>
            );
          },
          !useCompactBoxHeading ? { level: 4, variant: 'minor' } : null
        );
      }
      lastBlockType = level <= 2 ? 'boxed' : 'heading';
      i++;
      continue;
    }

    // Unfenced ASCII/Unicode box-drawing diagram, circuit schematic, or hierarchy tree
    const diagramEnd = matchUnfencedDiagramBlock(lines, i);
    if (diagramEnd > i) {
      pushCollected(
        `diag_${i}`,
        <DiagramBlock
          key={`diag_${i}`}
          content={lines.slice(i, diagramEnd).join('\n')}
          label="Diagram"
        />
      );
      lastBlockType = 'boxed';
      i = diagramEnd;
      continue;
    }

    // Standalone arrow flowchart chain (e.g., [Input] --> [Process] --> [Output] or A -> B -> C)
    const standaloneFlow = parseStandaloneFlowchainDiagram(line);
    if (standaloneFlow) {
      const flowDir = detectBaseDirection(standaloneFlow, docDir);
      pushCollected(
        `flow_${i}`,
        <div
          key={`flow_${i}`}
          dir={flowDir}
          className="rich-block-enter my-2 rounded-xl border border-slate-200/85 dark:border-slate-700/80 bg-slate-50/75 dark:bg-slate-900/50 px-3.5 py-2.5 overflow-x-auto"
        >
          <PathwaySpan
            text={standaloneFlow}
            variant={variant}
            depth={0}
            parentDir={flowDir}
          />
        </div>
      );
      lastBlockType = 'boxed';
      i++;
      continue;
    }

    // Markdown table (tolerates accidental blank lines between header/separator/rows)
    let tableSepIdx = -1;
    if (isPipeTableRowCandidate(line)) {
      let sepProbe = i + 1;
      while (sepProbe < lines.length && !lines[sepProbe].trim()) {
        sepProbe++;
      }
      if (sepProbe < lines.length && isMarkdownTableSeparatorLine(lines[sepProbe])) {
        tableSepIdx = sepProbe;
      }
    }

    if (tableSepIdx !== -1) {
      const headers = splitMarkdownTableRow(line);
      const alignments = parseMarkdownTableAlignments(lines[tableSepIdx]);
      const rows: string[][] = [];
      let j = tableSepIdx + 1;
      while (j < lines.length) {
        const rowLine = lines[j];
        if (!rowLine.trim()) {
          let nextNonBlank = j + 1;
          while (nextNonBlank < lines.length && !lines[nextNonBlank].trim()) {
            nextNonBlank++;
          }
          if (nextNonBlank >= lines.length || !isPipeTableRowCandidate(lines[nextNonBlank])) {
            break;
          }
          let afterNext = nextNonBlank + 1;
          while (afterNext < lines.length && !lines[afterNext].trim()) {
            afterNext++;
          }
          if (afterNext < lines.length && isMarkdownTableSeparatorLine(lines[afterNext])) {
            break;
          }
          j = nextNonBlank;
          continue;
        }
        if (!isPipeTableRowCandidate(rowLine)) {
          break;
        }
        rows.push(splitMarkdownTableRow(rowLine));
        j++;
      }

      const colCount = Math.max(
        headers.length,
        alignments.length,
        rows.reduce((m, r) => Math.max(m, r.length), 0)
      );
      const paddedHeaders = Array.from({ length: colCount }, (_, idx) => headers[idx] ?? '');
      const colAlignClass = (cIdx: number) => {
        const align = alignments[cIdx] ?? 'start';
        if (align === 'center') return 'text-center';
        if (align === 'right') return 'text-right';
        return 'text-start';
      };

      const tableDir = detectBaseDirection(paddedHeaders.join(' '), docDir, true);
      pushCollected(
        `tbl_${i}`,
        <div
          key={`tbl_${i}`}
          dir={tableDir}
          className="rich-block-enter my-2.5 overflow-x-auto rounded-xl border border-slate-200/95 dark:border-slate-700/85 bg-white dark:bg-slate-900/75 shadow-2xs"
        >
          <table className="w-full border-collapse text-xs sm:text-[13px] tabular-nums">
            <thead>
              <tr className="bg-slate-100/90 dark:bg-slate-800/85 border-b border-slate-200 dark:border-slate-700">
                {paddedHeaders.map((h, hIdx) => {
                  const hDir = detectBaseDirection(h, tableDir, true);
                  return (
                    <th
                      key={hIdx}
                      dir={hDir}
                      className={`bidi-isolate px-3.5 py-2.5 font-semibold align-bottom text-slate-900 dark:text-slate-100 border-e border-slate-200/75 dark:border-slate-700/75 last:border-e-0 leading-relaxed ${colAlignClass(
                        hIdx
                      )}`}
                    >
                      <RichInlineText
                        text={h}
                        variant={variant}
                        parentDir={hDir}
                      />
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200/75 dark:divide-slate-800/80">
              {rows.map((row, rIdx) => (
                <tr
                  key={rIdx}
                  className="even:bg-slate-50/55 dark:even:bg-slate-800/30 transition-colors hover:bg-sky-50/55 dark:hover:bg-sky-950/30"
                >
                  {paddedHeaders.map((_, cIdx) => {
                    const cellText = row[cIdx] ?? '';
                    const cellDir = detectBaseDirection(cellText, tableDir, true);
                    return (
                      <td
                        key={cIdx}
                        dir={cellDir}
                        className={`bidi-isolate px-3.5 py-2.5 align-top leading-relaxed text-slate-700 dark:text-slate-300 border-e border-slate-200/60 dark:border-slate-800/75 last:border-e-0 ${colAlignClass(
                          cIdx
                        )}`}
                      >
                        <RichInlineText
                          text={cellText}
                          variant={variant}
                          parentDir={cellDir}
                        />
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
      lastBlockType = 'boxed';
      i = j;
      continue;
    }

    // Blockquote or Semantic Study Callout (> [!KEY], [!TIP], [!GOAL], [!FORMULA], [!TRAP], [!EXAMPLE], [!PROCESS], [!VOCAB], [!COMPARE], [!SUMMARY], [!ACTIVITY], or auto-classified > block)
    if (trimmed.startsWith('>') && quoteDepth < 3) {
      const quoteLines: string[] = [];
      let j = i;
      while (j < lines.length && lines[j].trim().startsWith('>')) {
        quoteLines.push(lines[j].trim().replace(/^>\s?/, ''));
        j++;
      }

      const first = quoteLines[0] || '';
      const calloutMatch = first.match(
        /^\[!(KEY|NOTE|TIP|TRAP|WARNING|CAUTION|IMPORTANT|EXAMPLE|PROCESS|STEPS|FLOW|VOCAB|TERM|ETYMOLOGY|WORDS|COMPARE|VS|CONTRAST|GOAL|OBJECTIVE|OBJECTIVES|FOCUS|FORMULA|LAW|EQUATION|SUMMARY|TAKEAWAY|ACTIVITY|EXERCISE|DISCUSSION|EXPERIMENT)\]\s*(.*)$/i
      );
      const inferredVariant: SemanticBoxVariant = calloutMatch
        ? mapBoxVariantFromTag(calloutMatch[1])
        : variant === 'assistant' && bookPage
          ? classifyCalloutVariantFromText(quoteLines.join('\n'))
          : 'quote';
      const isSemanticCallout =
        variant === 'assistant' && (Boolean(calloutMatch) || (bookPage && inferredVariant !== 'quote'));

      if (isSemanticCallout) {
        const kind: CalloutKind = inferredVariant === 'quote' ? 'key' : inferredVariant;
        const cfg = CALLOUT_CONFIG[kind];
        const Icon = cfg.icon;
        const rawRestLines = calloutMatch
          ? [calloutMatch[2], ...quoteLines.slice(1)].filter(
              (l, idx) => idx > 0 || l.trim().length > 0
            )
          : [...quoteLines];
        const normalizedRestLines = normalizeMarkdownHeadingHierarchy(rawRestLines.join('\n')).split(
          '\n'
        );
        const calloutDir = detectBaseDirection(normalizedRestLines.join(' '), docDir, true);
        const hasPersianContent = /[\u0600-\u06FF]/.test(normalizedRestLines.join(' ')) || calloutDir === 'rtl';

        const localizedBookLabel = hasPersianContent ? cfg.faTitle : cfg.title;

        let bookHeaderLabel = localizedBookLabel;
        let bookHeaderTitle: string | null = null;
        let bodyLines = [...normalizedRestLines];

        if (bookPage) {
          const inlineTagTitle = calloutMatch ? calloutMatch[2].trim() : '';
          const firstIdx = bodyLines.findIndex((l) => l.trim().length > 0);
          if (firstIdx !== -1) {
            const firstTrimmed = bodyLines[firstIdx].trim();
            const hasBodyAfterFirst = bodyLines.slice(firstIdx + 1).some((l) => l.trim().length > 0);
            const headingFirst = firstTrimmed.match(/^#{1,6}\s+(.+)$/);
            // Also extract inline bold lead-in from the first line like `**هدف این فصل:** متن...`
            const inlineBoldLead = firstTrimmed.match(/^\*\*([^*\n]{2,65}?[:：])\*\*\s+(.+)$/);
            if (inlineBoldLead && !calloutMatch) {
              const leadClean = inlineBoldLead[1].replace(/[:：]+$/, '').trim();
              bookHeaderLabel = leadClean;
              bodyLines[firstIdx] = inlineBoldLead[2].trim();
            } else {
              const cleanFirst = (headingFirst ? headingFirst[1] : firstTrimmed)
                .replace(/^(?:\*\*([^*\n]+)\*\*|__([^_\n]+)__)$/, '$1$2')
                .trim();
              const cleanTitleNoColon = cleanFirst.replace(/[:：]+$/, '').trim();
              const parsedFirst = splitHeadingLabelAndTitle(cleanTitleNoColon);

              const isGenericBoxLabel =
                parsedFirst.tierHint === 3 &&
                !parsedFirst.label &&
                /^(?:واژه[‌\s]*شناسی|ترمینولوژی|terminology|بیشتر\s*بدانید|فعالیت|آزمایش|فکر\s*کنید|گفت[‌\s]*و[‌\s]*گو\s*کنید|خود\s*را\s*بیازمایید|کار\s*در\s*کلاس|نکته|key\s*point|learn\s*more)/i.test(
                  parsedFirst.title
                );

              if (parsedFirst.label && parsedFirst.title) {
                bookHeaderLabel = normalizeBoxLabelLanguage(
                  parsedFirst.label,
                  normalizedRestLines.join(' ')
                );
                bookHeaderTitle = parsedFirst.title;
                bodyLines.splice(firstIdx, 1);
              } else if (isGenericBoxLabel) {
                bookHeaderLabel = normalizeBoxLabelLanguage(
                  parsedFirst.title,
                  normalizedRestLines.join(' ')
                );
                bodyLines.splice(firstIdx, 1);
                const secondIdx = bodyLines.findIndex((l) => l.trim().length > 0);
                if (secondIdx !== -1 && kind !== 'process') {
                  const secondTrimmed = bodyLines[secondIdx].trim();
                  const hasBodyAfterSecond = bodyLines
                    .slice(secondIdx + 1)
                    .some((l) => l.trim().length > 0);
                  const h2 = secondTrimmed.match(/^#{1,6}\s+(.+)$/);
                  const b2 = secondTrimmed.match(/^(?:\*\*([^*\n]+)\*\*|__([^_\n]+)__)$/);
                  const cand = (h2?.[1] ?? b2?.[1] ?? b2?.[2] ?? '').trim();
                  const candClean = cand.replace(/[:：]+$/, '').trim();
                  if (
                    candClean &&
                    candClean.length <= 95 &&
                    (hasBodyAfterSecond ? !/[.!?؟؛;]$/.test(candClean) : !/[.!?؟؛;:]$/.test(cand))
                  ) {
                    bookHeaderTitle = candClean;
                    bodyLines.splice(secondIdx, 1);
                  }
                }
              } else if (
                kind !== 'process' &&
                kind !== 'formula' &&
                (headingFirst ||
                  (/^(?:\*\*[^*\n]+\*\*|__[^_\n]+__)$/.test(firstTrimmed) &&
                    cleanTitleNoColon.length <= 95 &&
                    (hasBodyAfterFirst
                      ? !/[.!?؟؛;]$/.test(cleanTitleNoColon)
                      : !/[.!?؟؛;:]$/.test(cleanFirst))) ||
                  (Boolean(inlineTagTitle) &&
                    firstIdx === 0 &&
                    hasBodyAfterFirst &&
                    cleanTitleNoColon.length <= 95 &&
                    !/[.!?؟؛;]$/.test(cleanTitleNoColon)))
              ) {
                bookHeaderTitle = cleanTitleNoColon;
                bodyLines.splice(firstIdx, 1);
              }
            }
          }

          if (bookHeaderTitle) {
            bookHeaderTitle = bookHeaderTitle
              .replace(
                /^(?:واژه[‌\s]*شناسی|ترمینولوژی|terminology|بیشتر\s*بدانید)\s*[:\-–—ـ.]?\s*/i,
                ''
              )
              .replace(/[:：]+$/, '')
              .trim();
            if (!bookHeaderTitle || bookHeaderTitle === bookHeaderLabel) {
              bookHeaderTitle = null;
            } else if (
              kind === 'tip' ||
              kind === 'key' ||
              kind === 'trap' ||
              kind === 'example' ||
              kind === 'goal' ||
              kind === 'summary'
            ) {
              if (
                bookHeaderTitle.startsWith(bookHeaderLabel) ||
                (hasPersianContent && /^(?:نکته|هدف|جمع‌بندی|توجه)\b/.test(bookHeaderTitle)) ||
                (!hasPersianContent && /^(?:key\s*point|study\s*tip|pro\s*tip|tip|note|chapter\s*goal|summary)\b/i.test(bookHeaderTitle))
              ) {
                bookHeaderLabel = bookHeaderTitle;
                bookHeaderTitle = null;
              }
            }
          }
          bodyLines = bodyLines.filter((l, idx) => idx > 0 || l.trim().length > 0);
        }

        const nonEmptyLines = bodyLines.filter((l) => l.trim().length > 0);

        const renderCalloutBody = () => {
          if (kind === 'process' && nonEmptyLines.length > 0) {
            const steps = nonEmptyLines.map((rawLine) => {
              const stripped = rawLine
                .trim()
                .replace(/^(?:[-*•]|[0-9۰-۹٠-٩]+[.)])\s+/, '');
              return stripped;
            });
            return (
              <div className="relative space-y-2.5 pt-1">
                {steps.map((stepText, sIdx) => {
                  const stepDir = detectBaseDirection(stepText, calloutDir, true);
                  return (
                    <div
                      key={sIdx}
                      style={{ '--stagger-idx': sIdx } as CSSProperties}
                      className="rich-block-enter relative flex items-start gap-2.5"
                    >
                      <div className="relative flex flex-col items-center shrink-0">
                        <span className="w-5 h-5 rounded-full bg-white dark:bg-slate-900 border border-cyan-400/80 dark:border-cyan-600/80 text-[11px] font-semibold tabular-nums text-cyan-700 dark:text-cyan-300 inline-flex items-center justify-center shadow-2xs z-10">
                          {sIdx + 1}
                        </span>
                        {sIdx < steps.length - 1 ? (
                          <span
                            aria-hidden="true"
                            className="w-px h-4 bg-gradient-to-b from-cyan-400/70 to-transparent mt-0.5"
                          />
                        ) : null}
                      </div>
                      <p dir={stepDir} className="bidi-isolate text-sm leading-relaxed flex-1 min-w-0">
                        <RichInlineText
                          text={stepText}
                          variant={variant}
                          parentDir={stepDir}
                        />
                      </p>
                    </div>
                  );
                })}
              </div>
            );
          }

          if (kind === 'compare' && nonEmptyLines.some((l) => l.includes('||'))) {
            const pairs = nonEmptyLines.map((l) => {
              const clean = l.trim().replace(/^[-*•]\s+/, '');
              const splitIdx = clean.indexOf('||');
              if (splitIdx === -1) return { left: clean, right: '' };
              return {
                left: clean.slice(0, splitIdx).trim(),
                right: clean.slice(splitIdx + 2).trim(),
              };
            });
            return (
              <div className="space-y-2 pt-0.5">
                {pairs.map((pair, pIdx) => {
                  const leftDir = detectBaseDirection(pair.left, calloutDir, true);
                  const rightDir = pair.right ? detectBaseDirection(pair.right, calloutDir, true) : calloutDir;
                  return (
                    <div
                      key={pIdx}
                      style={{ '--stagger-idx': pIdx } as CSSProperties}
                      className="rich-block-enter grid grid-cols-1 sm:grid-cols-2 gap-2"
                    >
                      <div
                        dir={leftDir}
                        className="bidi-isolate rounded-lg border border-violet-200/75 dark:border-violet-800/60 bg-white/80 dark:bg-slate-900/70 px-3 py-2 text-xs sm:text-sm leading-relaxed"
                      >
                        <RichInlineText
                          text={pair.left}
                          variant={variant}
                          parentDir={leftDir}
                        />
                      </div>
                      {pair.right ? (
                        <div
                          dir={rightDir}
                          className="bidi-isolate rounded-lg border border-sky-200/75 dark:border-sky-800/60 bg-white/80 dark:bg-slate-900/70 px-3 py-2 text-xs sm:text-sm leading-relaxed"
                        >
                          <RichInlineText
                            text={pair.right}
                            variant={variant}
                            parentDir={rightDir}
                          />
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            );
          }

          return (
            <div className={bookPage ? 'text-[14.5px] leading-[1.75]' : 'text-sm leading-relaxed'}>
              <RichTextBlock
                content={bodyLines.join('\n')}
                variant={variant}
                bookPage={bookPage}
                insideBookBox={insideBookBox || bookPage}
                quoteDepth={quoteDepth + 1}
                baseDir={calloutDir}
              />
            </div>
          );
        };

        if (bookPage) {
          pushCollected(
            `call_${i}`,
            <div
              key={`call_${i}`}
              dir={calloutDir}
              className={`rich-block-enter rich-callout-card relative overflow-hidden my-2 rounded-xl border px-4 py-3 space-y-2 shadow-2xs text-[14.5px] leading-[1.75] ${cfg.wrapperClass}`}
            >
              <div
                aria-hidden="true"
                className={`absolute top-0 inset-x-0 h-[2.5px] bg-gradient-to-r ${cfg.topBarClass} ${
                  calloutDir === 'rtl' ? 'bg-gradient-to-l' : ''
                }`}
              />
              <div className={`border-b pb-1.5 ${cfg.headerBorderClass}`}>
                <div className="flex items-center gap-2 font-display font-semibold text-[14.5px] leading-snug">
                  <span
                    className={`w-6 h-6 rounded-lg border inline-flex items-center justify-center shrink-0 ${cfg.iconBoxClass}`}
                  >
                    <Icon className="w-3.5 h-3.5" aria-hidden="true" />
                  </span>
                  {bookHeaderTitle ? (
                    <span className="bidi-isolate flex flex-wrap items-baseline gap-x-2 gap-y-0.5 flex-1 min-w-0">
                      <span className={`text-[13px] font-semibold shrink-0 ${cfg.titleClass}`}>
                        <RichInlineText
                          text={bookHeaderLabel}
                          variant={variant}
                          parentDir={calloutDir}
                        />
                      </span>
                      <span aria-hidden="true" className="text-slate-300 dark:text-slate-600 font-normal select-none">
                        ·
                      </span>
                      <span className="min-w-0 text-slate-900 dark:text-slate-100">
                        <RichInlineText
                          text={bookHeaderTitle}
                          variant={variant}
                          parentDir={calloutDir}
                        />
                      </span>
                    </span>
                  ) : (
                    <span className={`bidi-isolate text-[13.5px] font-semibold flex-1 min-w-0 ${cfg.titleClass}`}>
                      <RichInlineText
                        text={bookHeaderLabel}
                        variant={variant}
                        parentDir={calloutDir}
                      />
                    </span>
                  )}
                </div>
              </div>
              {renderCalloutBody()}
            </div>
          );
        } else if (kind === 'tip') {
          const tipBody = normalizedRestLines.join('\n').trim();
          if (tipBody) {
            pushCollected(
              `tip_${i}`,
              <RichTextBlock
                key={`tip_plain_${i}`}
                content={tipBody}
                variant={variant}
                bookPage={bookPage}
                insideBookBox={insideBookBox}
                quoteDepth={quoteDepth + 1}
                baseDir={calloutDir}
              />
            );
          }
        } else {
          pushCollected(
            `call_${i}`,
            <div
              key={`call_${i}`}
              dir={calloutDir}
              className={`rich-block-enter rich-callout-card relative overflow-hidden my-2 rounded-xl border px-4 py-3 space-y-2 shadow-2xs ${cfg.wrapperClass}`}
            >
              <div
                aria-hidden="true"
                className={`absolute top-0 inset-x-0 h-[2px] bg-gradient-to-r ${cfg.topBarClass} ${
                  calloutDir === 'rtl' ? 'bg-gradient-to-l' : ''
                }`}
              />
              <div className={`flex items-center gap-2 text-xs font-semibold ${cfg.titleClass}`}>
                <span
                  className={`w-6 h-6 rounded-lg border inline-flex items-center justify-center shrink-0 ${cfg.iconBoxClass}`}
                >
                  <Icon className="w-3.5 h-3.5" />
                </span>
                <span>{hasPersianContent ? cfg.faTitle : cfg.title}</span>
              </div>
              {renderCalloutBody()}
            </div>
          );
        }
      } else {
        const quoteDir = detectBaseDirection(quoteLines.join(' '), docDir, true);
        pushCollected(
          `q_${i}`,
          <blockquote
            key={`q_${i}`}
            dir={quoteDir}
            className={
              bookPage
                ? 'rich-block-enter my-2 rounded-xl border border-slate-200/90 dark:border-slate-700/80 border-s-[3px] border-s-slate-400/80 dark:border-s-slate-500/80 bg-slate-50/70 dark:bg-slate-800/40 px-4 py-3 space-y-1.5 text-[14.5px] leading-[1.78] text-slate-700 dark:text-slate-300'
                : 'rich-block-enter my-2 rounded-xl border border-slate-200/90 dark:border-slate-700/80 bg-slate-50/75 dark:bg-slate-900/50 px-4 py-3 space-y-1.5 text-slate-700 dark:text-slate-300'
            }
          >
            <div className="flex items-start gap-2.5">
              <Quote
                aria-hidden="true"
                className="w-3.5 h-3.5 mt-1.5 text-slate-400 dark:text-slate-500 shrink-0"
              />
              <div className="flex-1 min-w-0">
                <RichTextBlock
                  content={quoteLines.join('\n')}
                  variant={variant}
                  bookPage={bookPage}
                  insideBookBox={insideBookBox || bookPage}
                  quoteDepth={quoteDepth + 1}
                  baseDir={quoteDir}
                />
              </div>
            </div>
          </blockquote>
        );
      }
      lastBlockType = 'boxed';
      i = j;
      continue;
    }

    // Unordered list (- item or * item or • item) with wrapped continuations and nested sub-lists
    // Ordered list (1. item or ۱) item) with wrapped continuations and nested sub-lists
    const ulMatch = line.match(/^(\s*)[-*•]\s+(.+)$/);
    const olMatch = !ulMatch ? line.match(/^(\s*)([0-9۰-۹٠-٩]+)[.)]\s+(.+)$/) : null;
    if (ulMatch || olMatch) {
      const isOrdered = Boolean(olMatch);
      const baseIndent = (ulMatch ? ulMatch[1] : olMatch![1]).length;
      const items: Array<{ marker: string; leadText: string; subBlocksText: string }> = [];
      let j = i;

      while (j < lines.length) {
        const curLine = lines[j];
        const m = isOrdered
          ? curLine.match(/^(\s*)([0-9۰-۹٠-٩]+)[.)]\s+(.+)$/)
          : curLine.match(/^(\s*)[-*•]\s+(.+)$/);
        if (!m) break;
        const itemIndent = m[1].length;
        if (itemIndent > baseIndent + 1) break;

        const marker = isOrdered ? m[2] : '';
        const leadParts: string[] = [isOrdered ? m[3].trim() : m[2].trim()];
        const subRawLines: string[] = [];
        let collectingSub = false;
        j++;

        while (j < lines.length) {
          const nextLine = lines[j];
          const nextTrimmed = nextLine.trim();

          if (!nextTrimmed) {
            let look = j + 1;
            while (look < lines.length && !lines[look].trim()) look++;
            if (look >= lines.length) break;
            const afterBlank = lines[look];
            const afterIndent = afterBlank.search(/\S/);
            const isNextSibling = isOrdered
              ? /^\s*[0-9۰-۹٠-٩]+[.)]\s+/.test(afterBlank) && afterIndent <= baseIndent + 1
              : /^\s*[-*•]\s+/.test(afterBlank) && afterIndent <= baseIndent + 1;
            if (isNextSibling) {
              j = look;
              break;
            }
            if (afterIndent > baseIndent) {
              collectingSub = true;
              subRawLines.push('');
              j++;
              continue;
            }
            break;
          }

          const nextIndent = nextLine.search(/\S/);
          const isSiblingOrParentMarker =
            nextIndent <= baseIndent + 1 &&
            (/^\s*[-*•]\s+/.test(nextLine) || /^\s*[0-9۰-۹٠-٩]+[.)]\s+/.test(nextLine));
          if (isSiblingOrParentMarker) break;
          if (nextIndent <= baseIndent) break;

          const isSubBlockStart =
            /^\s*(?:[-*•]\s+|[0-9۰-۹٠-٩]+[.)]\s+|#{1,6}\s+|>\s?|\$\$|\\\[|\|)/.test(nextLine) ||
            matchUnfencedDiagramBlock(lines, j) > j ||
            Boolean(parseStandaloneFlowchainDiagram(nextLine));

          if (collectingSub || isSubBlockStart) {
            collectingSub = true;
            subRawLines.push(nextLine);
          } else {
            leadParts.push(nextTrimmed);
          }
          j++;
        }

        // Dedent nested sub-blocks cleanly
        let subBlocksText = '';
        if (subRawLines.length > 0) {
          const minSubIndent = subRawLines.reduce((min, l) => {
            if (!l.trim()) return min;
            const ind = l.search(/\S/);
            return Math.min(min, ind === -1 ? min : ind);
          }, Infinity);
          const stripLen = Number.isFinite(minSubIndent) ? minSubIndent : 0;
          subBlocksText = subRawLines
            .map((l) => (l.trim() ? l.slice(stripLen) : ''))
            .join('\n')
            .trim();
        }

        items.push({
          marker,
          leadText: leadParts.join(' '),
          subBlocksText,
        });

        // If inner loop exited on a blank line before a non-sibling line, exit outer list
        if (j < lines.length && !lines[j].trim()) {
          let look = j + 1;
          while (look < lines.length && !lines[look].trim()) look++;
          if (look >= lines.length) break;
          const afterBlank = lines[look];
          const afterIndent = afterBlank.search(/\S/);
          const continuesSibling = isOrdered
            ? /^\s*[0-9۰-۹٠-٩]+[.)]\s+/.test(afterBlank) && afterIndent <= baseIndent + 1
            : /^\s*[-*•]\s+/.test(afterBlank) && afterIndent <= baseIndent + 1;
          if (!continuesSibling) break;
          j = look;
        }
      }

      const listDir = detectBaseDirection(
        items.map((x) => x.leadText).join(' '),
        docDir,
        true
      );
      const isQuizList = isOrdered && listDepth === 0 && activeQuizSection;
      const ListTag = isOrdered ? 'ol' : 'ul';
      const listNode = (
        <ListTag
          key={`${isOrdered ? 'ol' : 'ul'}_${i}`}
          dir={docDir}
          className={`${isOrdered ? (isQuizList ? 'space-y-2.5' : 'space-y-2') : 'space-y-1.5'} py-0.5`}
        >
          {items.map((item, idx) => {
            const itemDir = detectBaseDirection(item.leadText, docDir, true);
            const hasSubBlocks = Boolean(item.subBlocksText);
            const listStemBgClass = isQuizList
              ? 'bg-violet-400/80 dark:bg-violet-500/70'
              : isOrdered
                ? listDepth === 0
                  ? 'bg-sky-400/80 dark:bg-sky-500/70'
                  : 'bg-slate-400/75 dark:bg-slate-500/70'
                : listDepth === 0
                  ? 'bg-slate-400/75 dark:bg-slate-500/70'
                  : 'bg-sky-400/80 dark:bg-sky-500/70';

            return (
              <li
                key={idx}
                style={{ '--stagger-idx': idx } as CSSProperties}
                className={
                  isQuizList
                    ? 'rich-block-enter flex items-stretch gap-2.5 rounded-lg border border-violet-200/75 dark:border-violet-800/55 bg-violet-50/35 dark:bg-violet-950/20 px-3 py-2 transition-colors hover:border-violet-300 dark:hover:border-violet-700/80'
                    : 'rich-block-enter flex items-stretch gap-2.5 rounded-md px-1.5 py-0.5 -mx-1.5 transition-colors hover:bg-slate-50/80 dark:hover:bg-slate-800/35'
                }
              >
                <div className="flex flex-col items-center shrink-0">
                  {isOrdered ? (
                    isQuizList ? (
                      <span className="shrink-0 min-w-[1.5rem] h-[1.5rem] px-1 mt-0.5 rounded-md bg-violet-100/90 dark:bg-violet-900/70 border border-violet-200/90 dark:border-violet-700/75 text-xs font-bold tabular-nums text-violet-700 dark:text-violet-300 inline-flex items-center justify-center">
                        {item.marker}
                      </span>
                    ) : listDepth === 0 ? (
                      <span className="shrink-0 min-w-[1.45rem] h-[1.45rem] px-1 mt-0.5 rounded-md bg-sky-50 dark:bg-sky-950/60 border border-sky-200/85 dark:border-sky-800/75 text-xs font-semibold tabular-nums text-sky-700 dark:text-sky-300 inline-flex items-center justify-center">
                        {item.marker}
                      </span>
                    ) : (
                      <span className="shrink-0 min-w-[1.25rem] h-[1.25rem] px-1 mt-1 rounded-full bg-slate-100 dark:bg-slate-800 border border-slate-300/90 dark:border-slate-600/80 text-[11px] font-semibold tabular-nums text-slate-600 dark:text-slate-300 inline-flex items-center justify-center">
                        {item.marker}
                      </span>
                    )
                  ) : listDepth === 0 ? (
                    <span
                      aria-hidden="true"
                      className="w-1.5 h-1.5 rounded-full bg-slate-500/85 dark:bg-slate-400/85 mt-[0.62em] shrink-0"
                    />
                  ) : (
                    <span
                      aria-hidden="true"
                      className="w-1.5 h-1.5 rounded-full border-[1.5px] border-sky-500/85 dark:border-sky-400/85 bg-transparent mt-[0.62em] shrink-0"
                    />
                  )}
                  {hasSubBlocks ? (
                    <span
                      aria-hidden="true"
                      data-subtext-rail={listDepth + 1}
                      className={`w-[1.5px] flex-1 min-h-[8px] mb-0.5 rounded-b-full ${
                        isOrdered ? '' : 'mt-0.5'
                      } ${listStemBgClass}`}
                    />
                  ) : null}
                </div>
                <div className="flex-1 min-w-0 space-y-1.5">
                  <div dir={itemDir} className="bidi-isolate">
                    <RichInlineText
                      text={item.leadText}
                      variant={variant}
                      parentDir={itemDir}
                    />
                  </div>
                  {hasSubBlocks ? (
                    <div dir={docDir}>
                      <RichTextBlock
                        content={item.subBlocksText}
                        variant={variant}
                        bookPage={bookPage}
                        insideBookBox={insideBookBox}
                        quoteDepth={quoteDepth}
                        listDepth={listDepth + 1}
                        suppressScopeRails
                        inQuizSection={activeQuizSection}
                        baseDir={docDir}
                      />
                    </div>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ListTag>
      );
      pushCollected(`list_${i}`, listNode);
      lastBlockType = 'prose';
      i = j;
      continue;
    }

    // Skip standalone legacy textbook image marker line(s), e.g. "[[IMG-1]]"
    if (/^(?:\[\[\s*IMG[-_\s]?\d+\s*\]\]\s*)+$/i.test(trimmed)) {
      i++;
      continue;
    }

    // Tab-indented sub-text lines (`    subtext...`) get vertical coding-style indent guide rails
    const indentedLineMatch = line.match(/^((?: {2,}|\t)+)(\S.*)$/);
    if (indentedLineMatch) {
      const normalizedSpaces = indentedLineMatch[1].replace(/\t/g, '    ').length;
      const indentLevel = Math.min(3, Math.max(1, Math.ceil(normalizedSpaces / 4)));
      const subLines: string[] = [indentedLineMatch[2]];
      let sj = i + 1;
      while (sj < lines.length) {
        const nextSub = lines[sj];
        const nextSubTrimmed = nextSub.trim();
        if (!nextSubTrimmed) break;
        const mNext = nextSub.match(/^((?: {2,}|\t)+)(\S.*)$/);
        if (!mNext) break;
        if (
          /^(?:[-*•]\s+|[0-9۰-۹٠-٩]+[.)]\s+|#{1,6}\s+|>\s?|\$\$|\\\[)/.test(nextSubTrimmed) ||
          (isPipeTableRowCandidate(nextSub) &&
            sj + 1 < lines.length &&
            isMarkdownTableSeparatorLine(lines[sj + 1])) ||
          matchUnfencedDiagramBlock(lines, sj) > sj ||
          Boolean(parseStandaloneFlowchainDiagram(nextSub))
        ) {
          break;
        }
        subLines.push(mNext[2]);
        sj++;
      }

      const subText = subLines.join('\n');
      const subDir = detectBaseDirection(subText, docDir);
      const subTiers: HierarchyRailTier[] = [];
      for (let t = 0; t < indentLevel; t++) {
        subTiers.push(t === 0 ? 'h3' : t === 1 ? 'h4' : 'h2');
      }
      const subNode = (
        <HierarchyRailWrap key={`sub_${i}`} tiers={subTiers} dir={docDir}>
          <p dir={subDir} className="rich-block-enter bidi-isolate whitespace-pre-wrap text-[0.96em] text-slate-700 dark:text-slate-300">
            <RichInlineText
              text={subText}
              variant={variant}
              parentDir={subDir}
            />
          </p>
        </HierarchyRailWrap>
      );
      pushCollected(`subp_${i}`, subNode);
      lastBlockType = 'prose';
      i = sj;
      continue;
    }

    // Collect contiguous prose paragraph lines (unwrap soft-wrapped prose lines cleanly)
    const paraLines: string[] = [line];
    let pj = i + 1;
    while (pj < lines.length) {
      const nextLine = lines[pj];
      const nextTrimmed = nextLine.trim();
      if (!nextTrimmed) break;
      if (
        nextTrimmed.startsWith('$$') ||
        nextTrimmed.startsWith('\\[') ||
        /^(?:---+|\*\*\*+|___+)$/.test(nextTrimmed) ||
        /^#{1,6}\s+/.test(nextTrimmed) ||
        nextTrimmed.startsWith('>') ||
        /^\s*[-*•]\s+/.test(nextLine) ||
        /^\s*[0-9۰-۹٠-٩]+[.)]\s+/.test(nextLine) ||
        /^(?: {2,}|\t)+\S/.test(nextLine) ||
        (isPipeTableRowCandidate(nextLine) &&
          pj + 1 < lines.length &&
          isMarkdownTableSeparatorLine(lines[pj + 1])) ||
        /^(?:\[\[\s*IMG[-_\s]?\d+\s*\]\]\s*)+$/i.test(nextTrimmed) ||
        matchUnfencedDiagramBlock(lines, pj) > pj ||
        Boolean(parseStandaloneFlowchainDiagram(nextLine))
      ) {
        break;
      }
      paraLines.push(nextLine);
      pj++;
    }

    const isHardWrappedProse =
      paraLines.length > 1 && paraLines.some((pl) => pl.trim().length >= 52);
    const paraText =
      paraLines.length === 1
        ? paraLines[0]
        : isHardWrappedProse
          ? paraLines.reduce((acc, curLine, idx) => {
              if (idx === 0) return curLine.trimEnd();
              const prevRaw = paraLines[idx - 1];
              const hasExplicitHardBreak = /\s{2,}$/.test(prevRaw);
              return hasExplicitHardBreak
                ? `${acc}\n${curLine.trimStart()}`
                : `${acc} ${curLine.trim()}`;
            }, '')
          : paraLines.join('\n');

    const paraDir = detectBaseDirection(paraText, docDir);
    pushCollected(
      `p_${i}`,
      <p key={`p_${i}`} dir={paraDir} className="rich-block-enter bidi-isolate whitespace-pre-wrap">
        <RichInlineText
          text={paraText}
          variant={variant}
          parentDir={paraDir}
        />
      </p>
    );
    lastBlockType = 'prose';
    i = pj;
  }

  if (!shouldApplyScopeRails) {
    return (
      <div className="space-y-2">
        {collectedItems.map((item, idx) =>
          item.render(Boolean(hasTreeChildren && idx === collectedItems.length - 1))
        )}
      </div>
    );
  }

  const hierarchyTree = buildHierarchyTree(collectedItems, (item) => item.headingMeta);
  const renderHierarchyNodes = (
    nodes: HierarchyTreeNode<RichCollectedBlock>[],
    isRootLevel: boolean
  ): ReactNode =>
    nodes.map((node, idx) => {
      const isLastAtRoot = isRootLevel && idx === nodes.length - 1;
      if (node.kind === 'leaf') {
        return node.item.render(Boolean(hasTreeChildren && isLastAtRoot));
      }
      const internalHasChildren = node.children.length > 0;
      const stemHasChildren =
        internalHasChildren || Boolean(hasTreeChildren && isLastAtRoot);
      return (
        <div key={`tree_${node.headingItem.id}`} className="flow-root">
          {node.headingItem.render(stemHasChildren)}
          {internalHasChildren ? (
            <HierarchyGroupWrap
              level={node.level}
              headingVariant={node.headingVariant}
              dir={docDir}
            >
              <div className="space-y-2">
                {renderHierarchyNodes(node.children, false)}
              </div>
            </HierarchyGroupWrap>
          ) : null}
        </div>
      );
    });

  return <div className="space-y-2">{renderHierarchyNodes(hierarchyTree, true)}</div>;
}

export function RichMessage({
  content,
  variant = 'assistant',
  bookPage = false,
  insideBookBox = false,
  suppressScopeRails = false,
  inQuizSection = false,
  hasTreeChildren = false,
  baseDir,
}: {
  content: string;
  variant?: MessageVariant;
  bookPage?: boolean;
  insideBookBox?: boolean;
  suppressScopeRails?: boolean;
  inQuizSection?: boolean;
  hasTreeChildren?: boolean;
  baseDir?: TextDirection;
}) {
  const segments = useMemo(() => parseMessageSegments(content), [content]);
  const effectiveBaseDir = useMemo(
    () => baseDir ?? detectDocumentDirection(content),
    [baseDir, content]
  );
  const [copiedIdx, setCopiedIdx] = useState<number | null>(null);

  return (
    <div
      className={
        bookPage
          ? insideBookBox
            ? 'space-y-2 text-[14.5px] leading-[1.75] text-slate-800 dark:text-slate-200 break-words'
            : 'space-y-3.5 text-[15.5px] leading-[1.82] text-slate-800 dark:text-slate-200 break-words'
          : 'space-y-3 text-[15px] leading-relaxed break-words'
      }
    >
      {segments.map((seg, idx) => {
        if (seg.type === 'code') {
          if (isDiagramCodeLanguage(seg.language)) {
            return (
              <DiagramBlock
                key={idx}
                content={seg.content}
                label={seg.language || 'Diagram'}
              />
            );
          }
          return (
            <div
              key={idx}
              dir="ltr"
              className="rich-block-enter text-left rounded-xl border border-slate-200 dark:border-slate-700/80 bg-slate-900 dark:bg-slate-950 text-slate-100 overflow-hidden shadow-2xs"
            >
              <div className="px-3 py-1.5 border-b border-slate-800 flex items-center justify-between text-xs text-slate-400">
                <span className="font-mono">{seg.language || 'code'}</span>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    navigator.clipboard?.writeText(seg.content);
                    setCopiedIdx(idx);
                    setTimeout(() => setCopiedIdx(null), 1400);
                  }}
                  aria-label="Copy code block"
                  className="inline-flex items-center gap-1 hover:text-slate-200 transition-colors"
                >
                  {copiedIdx === idx ? (
                    <Check className="w-3.5 h-3.5 text-emerald-400" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  <span>{copiedIdx === idx ? 'Copied' : 'Copy'}</span>
                </button>
              </div>
              <pre className="p-3 overflow-x-auto text-xs leading-relaxed font-mono">
                <code>{seg.content}</code>
              </pre>
            </div>
          );
        }

        return (
          <RichTextBlock
            key={idx}
            content={seg.content}
            variant={variant}
            bookPage={bookPage}
            insideBookBox={insideBookBox}
            suppressScopeRails={suppressScopeRails}
            inQuizSection={inQuizSection}
            hasTreeChildren={hasTreeChildren && idx === segments.length - 1}
            baseDir={effectiveBaseDir}
          />
        );
      })}
    </div>
  );
}
