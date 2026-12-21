import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { AUTODESK_LEGEND, PLAIN_CONFORMED_LEGEND } from "../src/legends.js";
import { readFilingHtml } from "../src/node-io.js";
import { normalizeCanonical, sha256Hex } from "../src/normalize.js";
import { parseRedlineHtml } from "../src/redline-parser.js";

const ROOT = process.cwd();
const REDLINE_PATH = "filings/autodesk/amendment1_redline_20260615.htm";
const CLEAN_BASE_PATH = "filings/autodesk/base_clean_20250508.htm";
const ARTIFACT_PATH = "artifacts/autodesk_oracle_diff.json";

interface ResidualHunk {
  index: number;
  category: string;
  baseSlice: string;
  redlineBaseSlice: string;
  contextBefore: string;
  contextAfter: string;
}

interface InlineBlueAuditEntry {
  text: string;
  htmlEvidence: string;
  precedingDeletedText: string;
  contextInRaw: string;
  contextInAmended: string;
  contextInBase: string;
  foundInCleanBaseContext: boolean;
  verdict: string;
}

function tokenizeWords(text: string): string[] {
  const norm = normalizeCanonical(text);
  return norm.length === 0 ? [] : norm.split(" ").filter(Boolean);
}

/** Longest increasing subsequence over pairs [aIdx, bIdx] sorted by aIdx. */
function lisPairs(pairs: Array<[number, number]>): Array<[number, number]> {
  if (pairs.length === 0) return [];
  const tails: number[] = [];
  const prev = new Int32Array(pairs.length).fill(-1);

  for (let i = 0; i < pairs.length; i++) {
    const bVal = pairs[i]![1];
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (pairs[tails[mid]!]![1] < bVal) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    if (lo > 0) {
      prev[i] = tails[lo - 1]!;
    }
    tails[lo] = i;
  }

  const out: Array<[number, number]> = [];
  let k = tails[tails.length - 1] ?? -1;
  while (k !== -1) {
    out.push(pairs[k]!);
    k = prev[k]!;
  }
  out.reverse();
  return out;
}

function findUniqueNgramAnchors(
  a: string[],
  aStart: number,
  aEnd: number,
  b: string[],
  bStart: number,
  bEnd: number,
  n: number,
): Array<[number, number]> {
  if (aEnd - aStart < n || bEnd - bStart < n) return [];
  const aPos = new Map<string, number>();
  for (let i = aStart; i <= aEnd - n; i++) {
    const key = n === 1 ? a[i]! : a.slice(i, i + n).join("\x00");
    aPos.set(key, aPos.has(key) ? -1 : i);
  }
  const bPos = new Map<string, number>();
  for (let j = bStart; j <= bEnd - n; j++) {
    const key = n === 1 ? b[j]! : b.slice(j, j + n).join("\x00");
    bPos.set(key, bPos.has(key) ? -1 : j);
  }

  const pairs: Array<[number, number]> = [];
  for (const [key, i] of aPos.entries()) {
    if (i < 0) continue;
    const j = bPos.get(key);
    if (j !== undefined && j >= 0) {
      pairs.push([i, j]);
    }
  }
  pairs.sort((p, q) => p[0] - q[0]);
  const lis = lisPairs(pairs);
  if (n === 1) return lis;

  // Expand non-overlapping n-gram anchor matches into 1-token matched pairs
  const expanded: Array<[number, number]> = [];
  let lastA = -1;
  let lastB = -1;
  for (const [i, j] of lis) {
    if (i <= lastA || j <= lastB) continue;
    for (let k = 0; k < n; k++) {
      expanded.push([i + k, j + k]);
    }
    lastA = i + n - 1;
    lastB = j + n - 1;
  }
  return expanded;
}

function lcsMatchesSmall(
  a: string[],
  aStart: number,
  aEnd: number,
  b: string[],
  bStart: number,
  bEnd: number,
): Array<[number, number]> {
  const m = aEnd - aStart;
  const n = bEnd - bStart;
  if (m === 0 || n === 0) return [];
  const stride = n + 1;
  const dp = new Int32Array((m + 1) * stride);

  for (let i = m - 1; i >= 0; i--) {
    const ai = a[aStart + i]!;
    const row = i * stride;
    const nextRow = (i + 1) * stride;
    for (let j = n - 1; j >= 0; j--) {
      if (ai === b[bStart + j]!) {
        dp[row + j] = dp[nextRow + j + 1]! + 1;
      } else {
        const down = dp[nextRow + j]!;
        const right = dp[row + j + 1]!;
        dp[row + j] = down >= right ? down : right;
      }
    }
  }

  const matches: Array<[number, number]> = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[aStart + i] === b[bStart + j]) {
      matches.push([aStart + i, bStart + j]);
      i++;
      j++;
    } else if (dp[(i + 1) * stride + j]! >= dp[i * stride + j + 1]!) {
      i++;
    } else {
      j++;
    }
  }
  return matches;
}

/**
 * Deterministic monotonic token diff using Patience unique 1-gram / 3-gram anchors,
 * falling back to exact LCS DP on small gaps. Zero reordering, zero double-counting.
 */
function computeMatchedPairs(
  a: string[],
  aStart: number,
  aEnd: number,
  b: string[],
  bStart: number,
  bEnd: number,
  out: Array<[number, number]>,
): void {
  let sA = aStart;
  let eA = aEnd;
  let sB = bStart;
  let eB = bEnd;

  while (sA < eA && sB < eB && a[sA] === b[sB]) {
    out.push([sA++, sB++]);
  }
  const suffix: Array<[number, number]> = [];
  while (sA < eA && sB < eB && a[eA - 1] === b[eB - 1]) {
    suffix.push([--eA, --eB]);
  }

  if (sA < eA && sB < eB) {
    let anchors = findUniqueNgramAnchors(a, sA, eA, b, sB, eB, 1);
    if (anchors.length === 0) {
      anchors = findUniqueNgramAnchors(a, sA, eA, b, sB, eB, 3);
    }
    if (anchors.length > 0) {
      let curA = sA;
      let curB = sB;
      for (const [ai, bj] of anchors) {
        if (ai > curA && bj > curB) {
          computeMatchedPairs(a, curA, ai, b, curB, bj, out);
        }
        out.push([ai, bj]);
        curA = ai + 1;
        curB = bj + 1;
      }
      if (curA < eA && curB < eB) {
        computeMatchedPairs(a, curA, eA, b, curB, eB, out);
      }
    } else if ((eA - sA) * (eB - sB) <= 400_000) {
      const small = lcsMatchesSmall(a, sA, eA, b, sB, eB);
      for (const pair of small) {
        out.push(pair);
      }
    }
  }

  for (let k = suffix.length - 1; k >= 0; k--) {
    out.push(suffix[k]!);
  }
}

function classifyResidual(baseSlice: string, redlineSlice: string): string {
  const b = baseSlice.trim();
  const r = redlineSlice.trim();
  if (/^\d{1,3}$/.test(b) || /^\d{1,3}$/.test(r)) return "PAGE_OR_TOC_NUMBER";
  if (b.replace(/\s+/g, "") === r.replace(/\s+/g, "") && b.length > 0) {
    return "WHITESPACE_BOUNDARY";
  }
  if (/^[^\w$]+$/.test(b) && /^[^\w$]+$/.test(r)) return "PUNCTUATION_DIFF";
  if ((b.includes("—") || r.includes("—") || b.includes("-") || r.includes("-")) && b.replace(/[-—\s]/g, "") === r.replace(/[-—\s]/g, "")) {
    return "HYPHEN_OR_DASH_STYLE";
  }
  if (/^(?:Schedule|Exhibit)\b/i.test(b) || /^(?:Schedule|Exhibit)\b/i.test(r)) {
    return "EXHIBIT_OR_SCHEDULE_REF";
  }
  return "TEXT_CONTENT_RESIDUAL";
}

function sliceExhibitABody(text: string, startMarkerText: string, endMarker: string, skipStart: number): string {
  const startMarker = text.indexOf(startMarkerText, skipStart);
  if (startMarker === -1) {
    throw new Error(`Could not locate ${JSON.stringify(startMarkerText)} after ${skipStart}`);
  }
  const endPos = text.indexOf(endMarker, startMarker);
  if (endPos === -1) {
    throw new Error(`Could not locate end marker ${JSON.stringify(endMarker)}`);
  }
  return text.slice(startMarker, endPos + endMarker.length);
}

describe("autodesk-oracle (objective May 8, 2025 clean base vs June 2026 redline baseText)", () => {
  it("diffs parsed redline baseText against clean May 8, 2025 SEC filing and audits inline-blue nodes", async () => {
    const redlineFile = await readFilingHtml(path.join(ROOT, REDLINE_PATH));
    const cleanFile = await readFilingHtml(path.join(ROOT, CLEAN_BASE_PATH));

    expect(redlineFile.replacementCharCount).toBe(0);
    expect(cleanFile.replacementCharCount).toBe(0);

    const redlineDoc = parseRedlineHtml(
      "autodesk_amendment1",
      redlineFile.html,
      redlineFile.rawBytes,
      AUTODESK_LEGEND,
      {
        charset: redlineFile.charset,
        replacementCharCount: redlineFile.replacementCharCount,
      },
    );
    const cleanDoc = parseRedlineHtml(
      "autodesk_base_clean",
      cleanFile.html,
      cleanFile.rawBytes,
      PLAIN_CONFORMED_LEGEND,
      {
        charset: cleanFile.charset,
        replacementCharCount: cleanFile.replacementCharCount,
      },
    );

    const redlineNormBase = normalizeCanonical(redlineDoc.baseText);
    const cleanNormBase = normalizeCanonical(cleanDoc.amendedText);

    // Slice strictly to Credit Agreement body (cover "U.S. $1,500,000,000" through end of Section 8.17 waiver text).
    const juryEnd = "NEGOTIATION, ADMINISTRATION, PERFORMANCE OR ENFORCEMENT THEREOF.";
    const redlineCoverStart = redlineNormBase.indexOf("U.S. $1,500,000,000");
    expect(redlineCoverStart).toBeGreaterThan(0);

    const redlineBody = sliceExhibitABody(redlineNormBase, "U.S. $1,500,000,000", juryEnd, redlineCoverStart);
    const cleanBody = sliceExhibitABody(cleanNormBase, "U.S. $1,500,000,000", juryEnd, 0);

    const baseTokens = tokenizeWords(cleanBody);
    const redlineBaseTokens = tokenizeWords(redlineBody);

    const matches: Array<[number, number]> = [];
    computeMatchedPairs(baseTokens, 0, baseTokens.length, redlineBaseTokens, 0, redlineBaseTokens.length, matches);

    const matchedTokens = matches.length;
    const totalBaseTokens = baseTokens.length;
    const tokenMatchPct = Number(((matchedTokens / totalBaseTokens) * 100).toFixed(4));
    const redlineBasePrecisionPct = Number(
      ((matchedTokens / redlineBaseTokens.length) * 100).toFixed(4),
    );

    // Collect residual hunks & category counts
    const residuals: ResidualHunk[] = [];
    const residualCountsByCategory: Record<string, number> = {};
    let prevA = 0;
    let prevB = 0;
    let hunkIndex = 0;

    const recordHunk = (aEnd: number, bEnd: number) => {
      if (aEnd === prevA && bEnd === prevB) return;
      const baseSlice = baseTokens.slice(prevA, aEnd).join(" ");
      const redlineSlice = redlineBaseTokens.slice(prevB, bEnd).join(" ");
      const category = classifyResidual(baseSlice, redlineSlice);
      residualCountsByCategory[category] = (residualCountsByCategory[category] ?? 0) + 1;
      if (residuals.length < 40) {
        residuals.push({
          index: hunkIndex,
          category,
          baseSlice: baseSlice.slice(0, 180),
          redlineBaseSlice: redlineSlice.slice(0, 180),
          contextBefore: baseTokens.slice(Math.max(0, prevA - 5), prevA).join(" "),
          contextAfter: baseTokens.slice(aEnd, Math.min(baseTokens.length, aEnd + 5)).join(" "),
        });
      }
      hunkIndex++;
    };

    for (const [ai, bj] of matches) {
      recordHunk(ai, bj);
      prevA = ai + 1;
      prevB = bj + 1;
    }
    recordHunk(baseTokens.length, redlineBaseTokens.length);

    // Section-level exact checks
    const sectionProbes: Array<{ name: string; expectedSubstring: string; mustBeAbsentInAmended?: boolean }> = [
      {
        name: "Cover Base Commitment ($1.5B)",
        expectedSubstring: "U.S. $1,500,000,000",
        mustBeAbsentInAmended: true,
      },
      {
        name: "Immaterial Subsidiary (May 2025 Definition)",
        expectedSubstring:
          '"Immaterial Subsidiary" means any Subsidiary of the Borrower having assets with a book value of $200,000,000 or less.',
        mustBeAbsentInAmended: true,
      },
      {
        name: "Section 2.03(a) Facility Fee",
        expectedSubstring:
          "on the aggregate amount of such Lender's Commitment (whether used or unused)",
      },
      {
        name: "Section 2.12(b) Actual/360 Basis",
        expectedSubstring:
          "and of Facility Fees shall be made by the Agent on the basis of a year of 360 days",
      },
      {
        name: "Applicable Percentage Rating Grid (Level 1-5)",
        expectedSubstring: "Level 1 A+ / A1 / A+ or above 0.050",
      },
      {
        name: "Matterhorn Certain Funds Absent in May 2025 Base",
        expectedSubstring: "Certain Funds Sublimit",
        mustBeAbsentInAmended: false,
      },
      {
        name: "Section 8.17 Waiver of Jury Trial",
        expectedSubstring: "WAIVER OF JURY TRIAL.",
      },
    ];

    const redlineAmendedNorm = normalizeCanonical(redlineDoc.amendedText);
    const sectionChecks = sectionProbes.map((p) => {
      if (p.name.includes("Absent")) {
        const inClean = cleanBody.includes(p.expectedSubstring);
        const inRedlineBase = redlineBody.includes(p.expectedSubstring);
        return {
          name: p.name,
          inCleanBase: inClean,
          inRedlineBase,
          passed: !inClean && !inRedlineBase,
        };
      }
      const inClean = cleanBody.includes(p.expectedSubstring);
      const inRedlineBase = redlineBody.includes(p.expectedSubstring);
      const absentCheck =
        p.mustBeAbsentInAmended === true
          ? !redlineAmendedNorm.includes(p.expectedSubstring)
          : true;
      return {
        name: p.name,
        inCleanBase: inClean,
        inRedlineBase,
        absentInAmendedView: p.mustBeAbsentInAmended ? absentCheck : undefined,
        passed: inClean && inRedlineBase && absentCheck,
      };
    });

    // Explicit audit of ALL bare inline-blue segments (inserted without double-underline)
    const bareBlueEntries: InlineBlueAuditEntry[] = [];
    let bareBlueWhitespaceOnly = 0;
    for (let idx = 0; idx < redlineDoc.segments.length; idx++) {
      const seg = redlineDoc.segments[idx]!;
      if (
        seg.markup !== "INSERTED" ||
        !/color:\s*blue/i.test(seg.htmlEvidence) ||
        /double/i.test(seg.htmlEvidence)
      ) {
        continue;
      }
      if (seg.text.trim().length === 0) {
        bareBlueWhitespaceOnly++;
        continue;
      }
      const prevSeg = redlineDoc.segments[idx - 1];
      const precedingDeletedText = prevSeg?.markup === "DELETED" ? prevSeg.text : "";
      const contextInRaw = normalizeCanonical(
        redlineDoc.rawText.slice(Math.max(0, seg.rawStart - 25), Math.min(redlineDoc.rawText.length, seg.rawEnd + 25)),
      );
      const aStart = seg.amendedStart ?? 0;
      const aEnd = seg.amendedEnd ?? aStart;
      const contextInAmended = normalizeCanonical(
        redlineDoc.amendedText.slice(Math.max(0, aStart - 25), Math.min(redlineDoc.amendedText.length, aEnd + 25)),
      );
      const probePrefix = normalizeCanonical(
        redlineDoc.amendedText.slice(Math.max(0, aStart - 16), aStart),
      );
      const probeFull = normalizeCanonical(
        redlineDoc.amendedText.slice(Math.max(0, aStart - 16), Math.min(redlineDoc.amendedText.length, aEnd + 16)),
      );
      const contextInBase = probeFull;
      const foundInCleanBaseContext = cleanNormBase.includes(probeFull);

      const isSameCharStrikeReplace =
        precedingDeletedText.length > 0 && precedingDeletedText === seg.text;
      bareBlueEntries.push({
        text: seg.text,
        htmlEvidence: seg.htmlEvidence,
        precedingDeletedText,
        contextInRaw,
        contextInAmended,
        contextInBase: probePrefix,
        foundInCleanBaseContext,
        verdict: isSameCharStrikeReplace
          ? "REDUNDANT_STRIKE_REPLACE_SAME_CHAR_BOTH_VIEWS_MATCH"
          : foundInCleanBaseContext
            ? "UNEXPLAINED_PRESENT_IN_CLEAN_BASE"
            : "GENUINE_NEW_INSERTION_ABSENT_IN_CLEAN_BASE",
      });
    }

    const suspiciousBareBlue = bareBlueEntries.filter(
      (e) => e.verdict === "UNEXPLAINED_PRESENT_IN_CLEAN_BASE",
    );
    const redundantSameCharCount = bareBlueEntries.filter(
      (e) => e.verdict === "REDUNDANT_STRIKE_REPLACE_SAME_CHAR_BOTH_VIEWS_MATCH",
    ).length;
    const genuineNewInsertionCount = bareBlueEntries.filter(
      (e) => e.verdict === "GENUINE_NEW_INSERTION_ABSENT_IN_CLEAN_BASE",
    ).length;

    const artifact = {
      generatedAtUtc: new Date().toISOString(),
      oracleKind: "CLEAN_BASE_RECONSTRUCTION_DIFF",
      cleanBaseFiling: {
        path: CLEAN_BASE_PATH,
        edgarIndexUrl:
          "https://www.sec.gov/Archives/edgar/data/769397/000076939725000063/0000769397-25-000063-index.html",
        sourceUrl:
          "https://www.sec.gov/Archives/edgar/data/769397/000076939725000063/autodesk-revolvingcreditag.htm",
        sha256: sha256Hex(cleanFile.rawBytes),
        byteLength: cleanFile.rawBytes.byteLength,
      },
      redlineFiling: {
        path: REDLINE_PATH,
        sourceUrl:
          "https://www.sec.gov/Archives/edgar/data/769397/000121390026068533/ea029470901ex10-1.htm",
        sha256: sha256Hex(redlineFile.rawBytes),
        byteLength: redlineFile.rawBytes.byteLength,
      },
      legendId: AUTODESK_LEGEND.id,
      scope:
        "Credit Agreement body from cover ('CREDIT AGREEMENT') through end of Section 8.17 Waiver of Jury Trial (excludes Amendment No. 1 recitals, Exhibit B commitment table, and May 2025 schedules/exhibits).",
      tokenMatchPct,
      redlineBasePrecisionPct,
      totalBaseTokens,
      redlineBaseTokenCount: redlineBaseTokens.length,
      matchedTokens,
      totalResidualHunks: hunkIndex,
      residualCountsByCategory,
      sectionChecks,
      inlineBlueAudit: {
        bareBlueNonWhitespaceCount: bareBlueEntries.length,
        bareBlueWhitespaceOnlyCount: bareBlueWhitespaceOnly,
        redundantSameCharStrikeReplaceCount: redundantSameCharCount,
        genuineNewInsertionCount,
        unexplainedPresentInCleanBaseCount: suspiciousBareBlue.length,
        note: "Removing inline-blue from AUTODESK_LEGEND would fuse 7 redundant strike/reinsert ')' pairs (e.g. 5.01(i))(iii)) and 1 genuine replacement 'i' (2.07(ei)). Keeping inline-blue reconstructs both clean views accurately.",
        entries: bareBlueEntries,
      },
      residualSamples: residuals,
    };

    const fullPath = path.join(ROOT, ARTIFACT_PATH);
    await mkdir(path.dirname(fullPath), { recursive: true });
    await writeFile(fullPath, JSON.stringify(artifact, null, 2) + "\n", "utf8");

    // Assert section checks, transparent numeric threshold, and inline-blue audit after writing artifact.
    for (const sc of sectionChecks) {
      expect(sc.passed, `Section check failed: ${sc.name}`).toBe(true);
    }
    expect(tokenMatchPct).toBeGreaterThanOrEqual(95);
    expect(suspiciousBareBlue.length).toBe(0);
  });
});
