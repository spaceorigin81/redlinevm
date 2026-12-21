import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  AUTODESK_LEGEND,
  PLAIN_CONFORMED_LEGEND,
  VISKASE_LEGEND,
} from "../src/legends.js";
import { readFilingHtml } from "../src/node-io.js";
import { normalizeCanonical, sha256Hex } from "../src/normalize.js";
import { parseRedlineHtml } from "../src/redline-parser.js";

const ROOT = process.cwd();

describe("redline-parser (live SEC filings + CSS invariants)", () => {
  it("decodes and parses all 4 real SEC filings with zero replacement chars", async () => {
    const cases = [
      { id: "itt_base", file: "filings/itt/base_20260218.htm", legend: PLAIN_CONFORMED_LEGEND },
      { id: "itt_amendment1", file: "filings/itt/amendment1_20261203.htm", legend: PLAIN_CONFORMED_LEGEND },
      { id: "autodesk_amendment1", file: "filings/autodesk/amendment1_redline_20260615.htm", legend: AUTODESK_LEGEND },
      { id: "viskase_amendment7", file: "filings/viskase/amendment7_oracle_20260416.htm", legend: VISKASE_LEGEND },
    ];

    for (const c of cases) {
      const loaded = await readFilingHtml(path.join(ROOT, c.file));
      expect(loaded.replacementCharCount).toBe(0);

      const t0 = performance.now();
      const parsed = parseRedlineHtml(c.id, loaded.html, loaded.rawBytes, c.legend, {
        charset: loaded.charset,
        replacementCharCount: loaded.replacementCharCount,
      });
      const elapsedMs = performance.now() - t0;

      expect(parsed.replacementCharCount).toBe(0);
      expect(parsed.rawText).not.toContain("\uFFFD");
      expect(parsed.baseText).not.toContain("\uFFFD");
      expect(parsed.amendedText).not.toContain("\uFFFD");
      expect(parsed.segments.length).toBeGreaterThan(1000);
      expect(elapsedMs).toBeLessThan(2000);
    }
  });

  it("cleanly separates Autodesk cover $1,500,000,000 vs $2,000,000,000 without fusion", async () => {
    const loaded = await readFilingHtml(
      path.join(ROOT, "filings/autodesk/amendment1_redline_20260615.htm"),
    );
    const doc = parseRedlineHtml(
      "autodesk_amendment1",
      loaded.html,
      loaded.rawBytes,
      AUTODESK_LEGEND,
      { charset: loaded.charset, replacementCharCount: loaded.replacementCharCount },
    );

    expect(doc.rawText).toContain("1,500,000,0002,000,000,000");
    expect(doc.baseText).not.toContain("1,500,000,0002,000,000,000");
    expect(doc.amendedText).not.toContain("1,500,000,0002,000,000,000");

    const normBase = normalizeCanonical(doc.baseText);
    const normAmended = normalizeCanonical(doc.amendedText);
    const basePos = normBase.indexOf("U.S. $1,500,000,000");
    const amendedPos = normAmended.indexOf("U.S. $2,000,000,000");
    expect(basePos).toBeGreaterThan(-1);
    expect(amendedPos).toBeGreaterThan(-1);
    const coverBase = normBase.slice(basePos, basePos + 120);
    const coverAmended = normAmended.slice(amendedPos, amendedPos + 250);
    expect(coverBase).toContain("1,500,000,000");
    expect(coverBase).not.toContain("2,000,000,000");
    expect(coverAmended).toContain("2,000,000,000");
    expect(coverAmended).not.toContain("1,500,000,000");
  });

  it("cleanly separates Autodesk Immaterial Subsidiary and TOC page numbers", async () => {
    const loaded = await readFilingHtml(
      path.join(ROOT, "filings/autodesk/amendment1_redline_20260615.htm"),
    );
    const doc = parseRedlineHtml(
      "autodesk_amendment1",
      loaded.html,
      loaded.rawBytes,
      AUTODESK_LEGEND,
      { charset: loaded.charset, replacementCharCount: loaded.replacementCharCount },
    );

    expect(normalizeCanonical(doc.rawText)).toContain("or lessthat is not a Significant Subsidiary");
    expect(normalizeCanonical(doc.baseText)).toContain(
      '"Immaterial Subsidiary" means any Subsidiary of the Borrower having assets with a book value of $200,000,000 or less.',
    );
    expect(normalizeCanonical(doc.amendedText)).toContain(
      '"Immaterial Subsidiary" means any Subsidiary that is not a Significant Subsidiary.',
    );
    expect(doc.amendedText).not.toContain("or lessthat");

    // TOC row Accounting Terms: 18 (deleted) -> 21 (inserted)
    expect(doc.rawText).toContain("1821");
    expect(doc.baseText).not.toContain("1821");
    expect(doc.amendedText).not.toContain("1821");
  });

  it("keeps Autodesk single <u> defined terms and accounting double-border <td> UNCHANGED", async () => {
    const loaded = await readFilingHtml(
      path.join(ROOT, "filings/autodesk/amendment1_redline_20260615.htm"),
    );
    const doc = parseRedlineHtml(
      "autodesk_amendment1",
      loaded.html,
      loaded.rawBytes,
      AUTODESK_LEGEND,
      { charset: loaded.charset, replacementCharCount: loaded.replacementCharCount },
    );

    const definedTerm = doc.segments.find(
      (s) => s.text.trim() === "Existing Lenders" && s.htmlEvidence.includes("u"),
    );
    expect(definedTerm?.markup).toBe("UNCHANGED");

    const accountingTotal = doc.segments.find(
      (s) => s.text.trim() === "2,000,000,000.00",
    );
    expect(accountingTotal?.markup).toBe("UNCHANGED");

    // Overlap: font[color:red] > u > strike ("Increase Leverage Notice") MUST be DELETED
    const overlapSeg = doc.segments.find((s) =>
      s.text.includes("Increase Leverage Notice"),
    );
    expect(overlapSeg?.markup).toBe("DELETED");
    expect(doc.amendedText).not.toContain("Increase Leverage Notice");

    // Verify raw HTML byte-slice SHA-256 matches exact original bytes
    const sampleSeg = doc.segments.find((s) => s.text.includes("Significant Subsidiary"));
    expect(sampleSeg).toBeDefined();
    if (sampleSeg) {
      expect(
        sha256Hex(loaded.rawBytes.subarray(sampleSeg.htmlByteStart, sampleSeg.htmlByteEnd)),
      ).toBe(sampleSeg.rawHtmlSpanSha256);
    }
  });

  it("enforces CSS line-through inheritance (child text-decoration:none does not clear DELETED)", () => {
    const html =
      '<p>Keep <span style="text-decoration: line-through">outer ' +
      '<span style="text-decoration: none">still-deleted</span> end</span>' +
      '<font style="text-decoration: underline double; color: blue">inserted</font>.</p>';
    const rawBytes = new TextEncoder().encode(html);
    const doc = parseRedlineHtml("syn", html, rawBytes, AUTODESK_LEGEND);

    expect(doc.baseText).toContain("outer still-deleted end");
    expect(doc.baseText).not.toContain("inserted");
    expect(doc.amendedText).not.toContain("outer");
    expect(doc.amendedText).not.toContain("still-deleted");
    expect(doc.amendedText).toContain("inserted");
  });

  it("skips script, style, head, title, and noscript completely", () => {
    const html =
      "<html><head><title>SecretTitle</title><style>.x{color:red}</style></head>" +
      "<body><script>var pwn=1;</script><noscript>Fallback</noscript><p>Visible</p></body></html>";
    const rawBytes = new TextEncoder().encode(html);
    const doc = parseRedlineHtml("skip", html, rawBytes, AUTODESK_LEGEND);

    expect(doc.rawText).toContain("Visible");
    expect(doc.rawText).not.toContain("SecretTitle");
    expect(doc.rawText).not.toContain("color:red");
    expect(doc.rawText).not.toContain("pwn");
    expect(doc.rawText).not.toContain("Fallback");
  });
});
