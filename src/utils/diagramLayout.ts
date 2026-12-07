const BOX_DRAWING_CHAR_RE = /[┌┐└┘├┤┬┴┼═║╔╗╚╝╠╣╦╩╬╭╮╯╰│├└]/;
const LONE_HORIZONTAL_RULE_RE = /^\s*[-─═_]{3,}\s*$/;
const ASCII_BOX_BORDER_RE = /^\s*\+[-=~]{2,}(?:\+[-=~]{2,})*\+\s*$/;
const TREE_BRANCH_RE = /^\s*(?:[│|]\s*)*(?:├──|└──|\+--|\|--)\s*\S/;
const ASCII_PIPE_ROW_RE = /^\s*\|.*\|\s*$/;
const VERTICAL_CONNECTOR_LINE_RE = /^\s*(?:[│|↓↑▼▲v^]+(?:\s+[│|↓↑▼▲v^]+)*)\s*$/;
const SCHEMATIC_CONNECTOR_LINE_RE =
  /(?:--+>|<-+--|===+>|──+▶|──+>|─+>|\+\s*[-─]+\s*\+|\[[^\]\n]{1,40}\]\s*[-─═]+|\([^)\n]{1,30}\)\s*[-─═]{2,}|[-─═]{2,}\s*\([^)\n]{1,30}\))/;

export function isBoxDrawingLine(line: string): boolean {
  if (!line || LONE_HORIZONTAL_RULE_RE.test(line)) return false;
  if (BOX_DRAWING_CHAR_RE.test(line)) return true;
  if (ASCII_BOX_BORDER_RE.test(line)) return true;
  if (TREE_BRANCH_RE.test(line)) return true;
  return false;
}

function isDiagramContinuationLine(line: string, prevLineHasAsciiBox: boolean): boolean {
  const trimmed = line.trim();
  if (!trimmed) return false;
  if (isBoxDrawingLine(line)) return true;
  if (VERTICAL_CONNECTOR_LINE_RE.test(line)) return true;
  if (ASCII_PIPE_ROW_RE.test(line) && prevLineHasAsciiBox) return true;
  if (SCHEMATIC_CONNECTOR_LINE_RE.test(line) && prevLineHasAsciiBox) return true;
  return false;
}

/**
 * Checks whether lines starting at `startIndex` form an unfenced ASCII/Unicode diagram,
 * box schematic, circuit sketch, or directory/hierarchy tree (excluding Markdown tables).
 * Returns the exclusive end line index when matched, or -1 if not a diagram block.
 */
export function matchUnfencedDiagramBlock(
  lines: string[],
  startIndex: number
): number {
  const first = lines[startIndex];
  if (first === undefined) return -1;
  const trimmed = first.trim();
  if (!trimmed || LONE_HORIZONTAL_RULE_RE.test(trimmed)) return -1;

  // Never misclassify Markdown tables (which have a `| --- | --- |` separator row)
  if (
    first.includes('|') &&
    startIndex + 1 < lines.length &&
    /^\s*\|?(\s*:?-{3,}:?\s*\|)+\s*(?::?-{3,}:?\s*\|?)?$/.test(lines[startIndex + 1].trim())
  ) {
    return -1;
  }

  const startsWithBoxOrTree = isBoxDrawingLine(first);
  const startsWithSchematic =
    !first.includes('|') &&
    SCHEMATIC_CONNECTOR_LINE_RE.test(first) &&
    startIndex + 1 < lines.length &&
    (isBoxDrawingLine(lines[startIndex + 1]) ||
      VERTICAL_CONNECTOR_LINE_RE.test(lines[startIndex + 1]) ||
      SCHEMATIC_CONNECTOR_LINE_RE.test(lines[startIndex + 1]));

  const startsWithAsciiRowAndBoxNext =
    ASCII_PIPE_ROW_RE.test(first) &&
    startIndex + 1 < lines.length &&
    (ASCII_BOX_BORDER_RE.test(lines[startIndex + 1]) || BOX_DRAWING_CHAR_RE.test(lines[startIndex + 1]));

  if (!startsWithBoxOrTree && !startsWithSchematic && !startsWithAsciiRowAndBoxNext) {
    return -1;
  }

  let end = startIndex + 1;
  let sawBoxOrAsciiStructure =
    startsWithBoxOrTree || startsWithSchematic || startsWithAsciiRowAndBoxNext;

  while (end < lines.length) {
    const cur = lines[end];
    const curTrimmed = cur.trim();
    if (!curTrimmed) break;

    if (
      isDiagramContinuationLine(cur, sawBoxOrAsciiStructure) ||
      (sawBoxOrAsciiStructure &&
        (SCHEMATIC_CONNECTOR_LINE_RE.test(cur) ||
          (/^\s{2,}\S/.test(cur) &&
            end + 1 < lines.length &&
            isDiagramContinuationLine(lines[end + 1], sawBoxOrAsciiStructure))))
    ) {
      if (isBoxDrawingLine(cur) || SCHEMATIC_CONNECTOR_LINE_RE.test(cur)) {
        sawBoxOrAsciiStructure = true;
      }
      end++;
      continue;
    }

    break;
  }

  // Require >= 2 lines unless the single line itself contains genuine box/circuit drawing glyphs
  if (end - startIndex === 1 && !BOX_DRAWING_CHAR_RE.test(first) && !TREE_BRANCH_RE.test(first)) {
    return -1;
  }

  return end;
}

const FENCED_DIAGRAM_LANGS = new Set([
  'diagram',
  'diagrams',
  'ascii',
  'asciiart',
  'box',
  'flowchart',
  'flow',
  'tree',
  'circuit',
  'schematic',
  'mermaid',
  'graph',
  'sequence',
  'erd',
]);

export function isDiagramCodeLanguage(language?: string): boolean {
  if (!language) return false;
  return FENCED_DIAGRAM_LANGS.has(language.trim().toLowerCase());
}

const STANDALONE_ARROW_TOKEN_RE =
  /\s*(<-->|<->|-->|==>|──▶|──>|─>|->|=>|→|⟶|↔|⇌|←)\s*/;

/**
 * Recognizes a standalone unfenced flowchart chain such as:
 *   Battery (3.8V) -> PMIC -> SoC
 *   [220V AC] --> [Adapter] --> [5V DC]
 *   ورودی ──▶ پردازش ──▶ خروجی
 * Returns normalized ` -> ` / ` ↔ ` text suitable for `PathwaySpan`, or null if normal prose.
 */
export function parseStandaloneFlowchainDiagram(line: string): string | null {
  const trimmed = (line || '').trim();
  if (!trimmed || trimmed.length > 220) return null;
  if (/^(?:#{1,6}\s+|>\s*|[-*•]\s+|[0-9۰-۹٠-٩]+[.)]\s+|\||\$|```)/.test(trimmed)) {
    return null;
  }
  if (trimmed.includes('^^') || BOX_DRAWING_CHAR_RE.test(trimmed)) {
    return null;
  }

  const parts = trimmed.split(STANDALONE_ARROW_TOKEN_RE);
  // parts structure: [node0, arrow0, node1, arrow1, node2, ...]
  if (parts.length < 3) return null;

  const arrowCount = Math.floor(parts.length / 2);
  const arrows: string[] = [];
  const nodes: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const val = parts[i].trim();
    if (i % 2 === 0) {
      if (!val || val.length > 64) return null;
      nodes.push(val);
    } else {
      arrows.push(val);
    }
  }

  if (nodes.length < 2) return null;

  const hasExplicitFlowArrow = arrows.some((a) =>
    a === '-->' || a === '==>' || a === '──▶' || a === '──>' || a === '─>' || a === '⟶'
  );
  const allBracketed = nodes.every(
    (n) => (/^\[[^[\]]+\]$/.test(n) || /^\([^()]+\)$/.test(n))
  );

  // Avoid false positives on ordinary prose containing a single `->` unless explicitly structured as >=2 steps or bracketed/long arrow
  if (arrowCount < 2 && !hasExplicitFlowArrow && !allBracketed) {
    return null;
  }

  const cleanedNodes = allBracketed
    ? nodes.map((n) => n.slice(1, -1).trim())
    : nodes;

  if (cleanedNodes.some((n) => !n)) return null;

  const normalizedParts: string[] = [];
  for (let i = 0; i < cleanedNodes.length; i++) {
    normalizedParts.push(cleanedNodes[i]);
    if (i < arrows.length) {
      const a = arrows[i];
      if (a === '<-->' || a === '<->' || a === '↔' || a === '⇌') {
        normalizedParts.push('↔');
      } else {
        normalizedParts.push('->');
      }
    }
  }

  return normalizedParts.join(' ');
}
