import type { RedlineLegendConfig, RedlineMarkup } from "./types.js";

const INLINE_REDLINE_TAGS = new Set([
  "font",
  "span",
  "u",
  "b",
  "i",
  "em",
  "strong",
  "a",
  "sup",
  "sub",
]);

const NEVER_MATCH_PATTERN = /$^/;

function getStyle(attrs: Record<string, string>): string {
  return (attrs["style"] ?? "").replace(/\s+/g, " ").trim().toLowerCase();
}

function hasInlineColorBlue(style: string, attrs: Record<string, string>): boolean {
  if (/(?:^|;)\s*color\s*:\s*blue\b/i.test(style)) {
    return true;
  }
  return (attrs["color"] ?? "").trim().toLowerCase() === "blue";
}

function hasDoubleUnderlineStyle(tag: string, style: string): boolean {
  if (/text-decoration\s*:\s*[^;]*\bunderline\b[^;]*\bdouble\b/i.test(style)) {
    return true;
  }
  if (/text-decoration\s*:\s*[^;]*\bdouble\b[^;]*\bunderline\b/i.test(style)) {
    return true;
  }
  // CSS: `text-decoration-style: double` alone produces no underline without `<u>` or
  // `text-decoration: underline` (verified on Autodesk cover `<font style="text-decoration-style: double">U.S. $...`).
  if (tag === "u" && /text-decoration-style\s*:\s*double\b/i.test(style)) {
    return true;
  }
  if (
    /text-decoration(?:-line)?\s*:\s*[^;]*\bunderline\b/i.test(style) &&
    /text-decoration-style\s*:\s*double\b/i.test(style)
  ) {
    return true;
  }
  if (/border-bottom(?:-style)?\s*:\s*[^;]*\bdouble\b/i.test(style)) {
    return true;
  }
  return false;
}

/**
 * Legend for clean/conformed filings (ITT Base Feb 18, 2026 & ITT Amendment No. 1 Dec 3, 2026).
 * Verified in artifacts/inspect_report.txt:
 * - ITT Base has only single text-decoration: underline on defined terms/headings.
 * - ITT Amendment No. 1 has 177 scanned JPG pages with color:white OCR overlay text.
 */
export const PLAIN_CONFORMED_LEGEND: RedlineLegendConfig = {
  id: "plain-conformed-v1",
  description:
    "Clean conformed agreement without inline redline markup (all segments UNCHANGED).",
  deletedTags: [],
  deletedStylePattern: NEVER_MATCH_PATTERN,
  insertedTags: [],
  insertedStylePattern: NEVER_MATCH_PATTERN,
};

/**
 * Legend for Autodesk Amendment No. 1 (June 15, 2026 — ea029470901ex10-1.htm).
 * Verified strictly against artifacts/inspect_report.txt Section 1:
 * - DELETED: <strike> (69x), text-decoration: line-through (solid / red / double).
 * - INSERTED: text-decoration: underline double (incl. `underline double blue`),
 *   inline text-decoration-style: double (<font>, <u>), inline border-bottom-style: double
 *   ("or an Approved Fund"), and bare inline <font style="color: blue"> (8 non-ws nodes —
 *   empirically audited against the May 8, 2025 clean base filing in
 *   artifacts/autodesk_oracle_diff.json: 1 genuine replacement `e`→`i` in §2.07(i) +
 *   7 redundant strike/reinsert `)` pairs; 0 unexplained false positives).
 * - EXCLUDED (NOT redline): single <u> (469x defined terms/headings), td/p wrapper
 *   text-decoration-style: double (e.g. TOC cell wrapping deleted 18 + inserted 21),
 *   and td[border-bottom: black 4pt double] (accounting total borders).
 */
export const AUTODESK_LEGEND: RedlineLegendConfig = {
  id: "autodesk-amendment1-redline-v1",
  description:
    "Autodesk Amendment No. 1 inline redline: strike/line-through = DELETED; double-underline & verified inline blue = INSERTED; single <u> & table double borders = UNCHANGED.",
  deletedTags: ["strike", "del", "s"],
  deletedStylePattern: /text-decoration(?:-line)?\s*:\s*[^;]*\bline-through\b/i,
  insertedTags: ["ins"],
  insertedStylePattern:
    /text-decoration\s*:\s*[^;]*\bunderline\b[^;]*\bdouble\b|text-decoration\s*:\s*[^;]*\bdouble\b[^;]*\bunderline\b/i,
  customMatch(tag, attrs): RedlineMarkup | null {
    const style = getStyle(attrs);
    if (!INLINE_REDLINE_TAGS.has(tag)) {
      // Explicitly ignore container/table-cell double borders and td/p double-style wrappers
      return null;
    }
    if (hasDoubleUnderlineStyle(tag, style)) {
      return "INSERTED";
    }
    if (tag === "font" && hasInlineColorBlue(style, attrs)) {
      return "INSERTED";
    }
    return null;
  },
};

/**
 * Legend for Viskase Seventh Amendment Exhibit A-1 (April 16, 2026 — tm2612273d1_ex10-1.htm).
 * Verified strictly against artifacts/inspect_report.txt Section 2:
 * - DELETED: <strike> (722x), p[text-decoration: line-through] (6x).
 *   (Bare font[color: red] without strike is NOT marked DELETED: all 18 verified nodes
 *   were stray punctuation preceding insertions.)
 * - INSERTED: text-decoration: underline double (525x), inline text-decoration-style: double,
 *   inline border-bottom-style: double / border-bottom: .5pt double (89x + 26x),
 *   and verified bare <font style="color: blue"> (5 nodes: TOC 114, Annualized Basis, 0).
 * - EXCLUDED (NOT redline): single <u> (1,979x defined terms/headings) and
 *   td[border-bottom: #010101 1pt double] (12x table cell borders).
 * - Note: DELETED always overrides INSERTED in redline-parser.ts.
 */
export const VISKASE_LEGEND: RedlineLegendConfig = {
  id: "viskase-amendment7-redline-v1",
  description:
    "Viskase Seventh Amendment Exhibit A-1 redline: strike/line-through = DELETED; double-underline, inline double border-bottom & verified inline blue = INSERTED; single <u> & td borders = UNCHANGED.",
  deletedTags: ["strike", "del", "s"],
  deletedStylePattern: /text-decoration(?:-line)?\s*:\s*[^;]*\bline-through\b/i,
  insertedTags: ["ins"],
  insertedStylePattern:
    /text-decoration\s*:\s*[^;]*\bunderline\b[^;]*\bdouble\b|text-decoration\s*:\s*[^;]*\bdouble\b[^;]*\bunderline\b/i,
  customMatch(tag, attrs): RedlineMarkup | null {
    const style = getStyle(attrs);
    if (!INLINE_REDLINE_TAGS.has(tag)) {
      return null;
    }
    if (hasDoubleUnderlineStyle(tag, style)) {
      return "INSERTED";
    }
    if (tag === "font" && hasInlineColorBlue(style, attrs)) {
      return "INSERTED";
    }
    return null;
  },
};

export const LEGENDS_BY_ID: Record<string, RedlineLegendConfig> = {
  [PLAIN_CONFORMED_LEGEND.id]: PLAIN_CONFORMED_LEGEND,
  [AUTODESK_LEGEND.id]: AUTODESK_LEGEND,
  [VISKASE_LEGEND.id]: VISKASE_LEGEND,
};
