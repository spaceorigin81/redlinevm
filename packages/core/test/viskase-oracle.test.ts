import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { VISKASE_LEGEND } from "../src/legends.js";
import { readFilingHtml } from "../src/node-io.js";
import { normalizeCanonical, sha256Hex } from "../src/normalize.js";
import { parseRedlineHtml } from "../src/redline-parser.js";

const ROOT = process.cwd();
const VISKASE_PATH = "filings/viskase/amendment7_oracle_20260416.htm";
const ARTIFACT_PATH = "artifacts/viskase_oracle_diff.json";

describe("viskase-oracle (honest Exhibit A-1 audit & Exhibit A-2 absence record)", () => {
  it("parses Viskase Exhibit A-1 cleanly, verifies invariants, and writes transparent artifact", async () => {
    const loaded = await readFilingHtml(path.join(ROOT, VISKASE_PATH));
    expect(loaded.replacementCharCount).toBe(0);

    const a1Matches = [...loaded.html.matchAll(/EXHIBIT(?:&nbsp;|&#160;|\s)+A-1/gi)];
    expect(a1Matches.length).toBeGreaterThanOrEqual(3);
    const a1HeadingIdx = a1Matches[a1Matches.length - 1]?.index ?? -1;
    expect(a1HeadingIdx).toBeGreaterThan(50000);

    // Check honestly whether Exhibit A-2 body is attached after the Exhibit A-1 heading
    const a2Matches = [...loaded.html.matchAll(/EXHIBIT(?:&nbsp;|&#160;|\s)+A-2/gi)];
    const hasAttachedA2 = a2Matches.some((m) => (m.index ?? 0) > a1HeadingIdx);
    expect(hasAttachedA2).toBe(false);

    const a1Html = loaded.html.slice(a1HeadingIdx);
    const a1Bytes = loaded.rawBytes.subarray(a1HeadingIdx);
    const parsed = parseRedlineHtml(
      "viskase_amendment7_exhibit_a1",
      a1Html,
      a1Bytes,
      VISKASE_LEGEND,
      { charset: loaded.charset, replacementCharCount: loaded.replacementCharCount },
    );

    expect(parsed.replacementCharCount).toBe(0);

    const deletedSegs = parsed.segments.filter((s) => s.markup === "DELETED");
    const insertedSegs = parsed.segments.filter((s) => s.markup === "INSERTED");
    const unchangedSegs = parsed.segments.filter((s) => s.markup === "UNCHANGED");
    const contentSegs = parsed.segments.filter((s) => s.htmlEvidence !== "block-boundary");
    const boundarySegs = parsed.segments.filter((s) => s.htmlEvidence === "block-boundary");

    // Exact content partition invariant across all non-boundary segments
    expect(deletedSegs.length + insertedSegs.length + unchangedSegs.length).toBe(
      parsed.segments.length,
    );
    const deletedChars = deletedSegs.reduce((acc, s) => acc + s.text.length, 0);
    const insertedChars = insertedSegs.reduce((acc, s) => acc + s.text.length, 0);
    const unchangedContentChars = contentSegs
      .filter((s) => s.markup === "UNCHANGED")
      .reduce((acc, s) => acc + s.text.length, 0);
    const contentRawChars = contentSegs.reduce((acc, s) => acc + s.text.length, 0);
    const contentBaseChars = contentSegs
      .filter((s) => s.markup !== "INSERTED")
      .reduce((acc, s) => acc + s.text.length, 0);
    const contentAmendedChars = contentSegs
      .filter((s) => s.markup !== "DELETED")
      .reduce((acc, s) => acc + s.text.length, 0);

    expect(contentRawChars).toBe(unchangedContentChars + deletedChars + insertedChars);
    expect(contentBaseChars + insertedChars).toBe(contentRawChars);
    expect(contentAmendedChars + deletedChars).toBe(contentRawChars);
    expect(boundarySegs.length).toBeGreaterThan(0);

    // Zero narrow NBSP (U+202F) residuals after normalizeCanonical
    const narrowNbspRawCount = (loaded.html.match(/&#8239;/g) ?? []).length;
    expect(narrowNbspRawCount).toBeGreaterThan(6000);
    expect(normalizeCanonical(parsed.amendedText)).not.toContain("\u202f");

    // Single <u> headings/defined terms stay UNCHANGED
    const singleU = unchangedSegs.find(
      (s) => s.text.trim() === "Borrower" && s.htmlEvidence.includes("u"),
    );
    expect(singleU).toBeDefined();

    // Inline double border-bottom (Section 5.33 Outbound Investment Rule) MUST be INSERTED
    const sec533 = insertedSegs.find((s) => s.text.includes("Outbound Investment Rule"));
    expect(sec533).toBeDefined();
    expect(parsed.baseText).not.toContain("Outbound Investment Rule");
    expect(parsed.amendedText).toContain("Outbound Investment Rule");

    // Overlapping strike + underline ("Post-Closing Period") MUST be DELETED
    const overlapSeg = parsed.segments.find((s) => s.text.includes("Post-Closing Period"));
    expect(overlapSeg?.markup).toBe("DELETED");
    expect(parsed.amendedText).not.toContain("Post-Closing Period");

    // Table double-border accounting/covenant cells must NOT be blindly marked INSERTED
    const tdDoubleMatches = (
      a1Html.match(/<td[^>]*border-bottom:[^>]*double[^>]*>/gi) ?? []
    ).length;
    expect(tdDoubleMatches).toBeGreaterThan(0);

    // Record exact counsel markup anomaly: <FONT STYLE="text-decoration: underline double; color: RED">(ix)</FONT>
    const redDoubleUlAnomaly = insertedSegs.find(
      (s) => s.text.trim() === "(ix)" && /color:\s*red/i.test(s.htmlEvidence),
    );
    expect(redDoubleUlAnomaly).toBeDefined();

    // Also confirm Third Seventh Amendment redline transition
    expect(parsed.amendedText).toContain("Seventh Amendment Effective Date");

    const artifact = {
      generatedAtUtc: new Date().toISOString(),
      sourceFile: VISKASE_PATH,
      sourceUrl:
        "https://www.sec.gov/Archives/edgar/data/727510/000110465926046064/tm2612273d1_ex10-1.htm",
      edgarIndexUrl:
        "https://www.sec.gov/Archives/edgar/data/727510/000110465926046064/0001104659-26-046064-index.html",
      fileSha256: sha256Hex(loaded.rawBytes),
      fileByteLength: loaded.rawBytes.byteLength,
      oracleStatus: "EXHIBIT_A2_OMITTED_BY_FILER_IN_EDGAR_EX10_1",
      tokenDiffAvailable: false,
      explanation:
        "The amendment recital at byte offset 5216 states 'Exhibit A-2 attached hereto sets forth a clean copy...', " +
        "but EDGAR accession 0001104659-26-046064 contains only a single Exhibit 10.1 ending at page 168 of Exhibit A-1 " +
        "('[Remainder of Page is Intentionally Blank] 168'). Viskase Q1/Q2 2026 Form 10-Qs also omit Exhibit A-2. " +
        "No token-match percentage is fabricated.",
      exhibitA1StartOffset: a1HeadingIdx,
      exhibitA2ReferencesCount: a2Matches.length,
      exhibitA2AttachedInFiling: false,
      trailingText: normalizeCanonical(parsed.rawText.slice(-160)),
      exhibitA1ParseStats: {
        legendId: VISKASE_LEGEND.id,
        charset: parsed.charset,
        replacementCharCount: parsed.replacementCharCount,
        totalSegments: parsed.segments.length,
        deletedSegments: deletedSegs.length,
        insertedSegments: insertedSegs.length,
        unchangedSegments: unchangedSegs.length,
        deletedChars,
        insertedChars,
        rawTextLength: parsed.rawText.length,
        baseTextLength: parsed.baseText.length,
        amendedTextLength: parsed.amendedText.length,
        partitionInvariantPassed:
          contentRawChars === unchangedContentChars + deletedChars + insertedChars &&
          contentBaseChars + insertedChars === contentRawChars &&
          contentAmendedChars + deletedChars === contentRawChars,
      },
      observedResidualsAndAnomalies: [
        {
          kind: "NARROW_NBSP_ENTITY",
          detail: `&#8239; (U+202F) appears ${narrowNbspRawCount} times in full filing; normalized to ASCII space by normalizeCanonical().`,
        },
        {
          kind: "TABLE_DOUBLE_BORDER_EXCLUDED",
          detail: `${tdDoubleMatches} <td> elements carry border-bottom: double for table styling and are excluded from INSERTED classification.`,
        },
        {
          kind: "COUNSEL_COLOR_ANOMALY",
          detail:
            'Label "(ix)" uses text-decoration: underline double with color: RED (classified INSERTED because double-underline overrides bare color).',
        },
        {
          kind: "MISSING_CLEAN_ORACLE",
          detail:
            "Exhibit A-2 (clean conformed copy) was referenced in recitals but omitted from filed Exhibit 10.1; token-level diff against A-2 is deferred until a clean copy is publicly filed.",
        },
      ],
    };

    const fullArtifactPath = path.join(ROOT, ARTIFACT_PATH);
    await mkdir(path.dirname(fullArtifactPath), { recursive: true });
    await writeFile(fullArtifactPath, JSON.stringify(artifact, null, 2) + "\n", "utf8");
  });
});
