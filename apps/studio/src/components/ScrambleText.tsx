import type { ReactElement } from "react";

const SCRAMBLE_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789#$%+-=/";
const CHAR_STEP_SEC = 0.028;

interface ScrambleTextProps {
  text: string;
  elapsed: number;
  startOffset?: number;
  className?: string;
}

function pseudoGlyph(seedIndex: number, tick: number): string {
  const n = Math.abs(Math.sin(seedIndex * 12.9898 + tick * 78.233) * 43758.5453);
  return SCRAMBLE_CHARS[Math.floor((n % 1) * SCRAMBLE_CHARS.length)] ?? "X";
}

/**
 * Deterministic per-glyph scramble decoder (0.028s/glyph, unresolved glyphs at 45% opacity).
 * Driven directly by the single rAF loop via `elapsed` so zero React timers exist.
 */
export function ScrambleText({
  text,
  elapsed,
  startOffset = 0,
  className,
}: ScrambleTextProps): ReactElement {
  const local = elapsed - startOffset;
  if (local >= text.length * CHAR_STEP_SEC + 0.06) {
    return <span className={className}>{text}</span>;
  }
  const tick = Math.floor(Math.max(0, local) / 0.032);
  const resolvedCount = local <= 0 ? 0 : Math.floor(local / CHAR_STEP_SEC);

  const chars: ReactElement[] = [];
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === " ") {
      chars.push(<span key={i}>{" "}</span>);
    } else if (i < resolvedCount) {
      chars.push(<span key={i}>{ch}</span>);
    } else if (i < resolvedCount + 8 || local <= 0) {
      chars.push(
        <span key={i} style={{ opacity: local <= 0 ? 0.0 : 0.45 }}>
          {local <= 0 ? ch : pseudoGlyph(i + 1, tick)}
        </span>,
      );
    } else {
      chars.push(
        <span key={i} style={{ opacity: 0 }}>
          {ch}
        </span>,
      );
    }
  }
  return <span className={className}>{chars}</span>;
}
