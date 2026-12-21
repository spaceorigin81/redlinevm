import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildAutodeskDealNodes,
  createInjectedDeletedSpanTrap,
} from "../src/deals/autodesk.js";
import { AUTODESK_LEGEND } from "../src/legends.js";
import { readFilingHtml } from "../src/node-io.js";
import { sha256Hex } from "../src/normalize.js";
import { parseRedlineHtml } from "../src/redline-parser.js";
import { anchorSpan, sliceKey, verifySpan } from "../src/span-gate.js";

const ROOT = process.cwd();

describe("span-gate (raw byte SHA-256 + active-view quote & markup gate)", () => {
  it("passes valid spans with full rawBytes and compact rawByteSlices, and rejects 1-byte tampers", async () => {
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
    const docs = { [doc.docId]: doc };

    const nodes = buildAutodeskDealNodes({
      autodeskDoc: doc,
      autodeskRawBytes: loaded.rawBytes,
    });
    const immAmended = nodes.find((n) => n.id === "adsk_v2_immaterial_sub")?.span;
    expect(immAmended).toBeDefined();
    if (!immAmended) return;

    // 1. Full raw file verification
    expect(
      verifySpan(immAmended, docs, {
        rawBytesByDoc: { [doc.docId]: loaded.rawBytes },
      }).passed,
    ).toBe(true);

    // 2. Compact browser rawByteSlices verification
    const slice = loaded.rawBytes.slice(immAmended.htmlByteStart, immAmended.htmlByteEnd);
    expect(
      verifySpan(immAmended, docs, {
        rawByteSlices: {
          [sliceKey(doc.docId, immAmended.htmlByteStart, immAmended.htmlByteEnd)]: slice,
        },
      }).passed,
    ).toBe(true);

    // 3. 1-byte tamper detection on full rawBytes
    const tampered = loaded.rawBytes.slice();
    tampered[immAmended.htmlByteStart] = (tampered[immAmended.htmlByteStart] ?? 0) ^ 0x01;
    const tamperRes = verifySpan(immAmended, docs, {
      rawBytesByDoc: { [doc.docId]: tampered },
    });
    expect(tamperRes.passed).toBe(false);
    expect(tamperRes.reason).toMatch(/tamper/i);

    // 4. 1-byte tamper detection on compact slice
    const tamperedSlice = slice.slice();
    tamperedSlice[0] = (tamperedSlice[0] ?? 0) ^ 0x01;
    expect(
      verifySpan(immAmended, docs, {
        rawByteSlices: {
          [sliceKey(doc.docId, immAmended.htmlByteStart, immAmended.htmlByteEnd)]:
            tamperedSlice,
        },
      }).passed,
    ).toBe(false);
  });

  it("hard-rejects DELETED markup cited in amended view (Autodesk hallucination trap)", async () => {
    const loaded = await readFilingHtml(
      path.join(ROOT, "filings/autodesk/amendment1_redline_20260615.htm"),
    );
    const doc = parseRedlineHtml(
      "autodesk_amendment1",
      loaded.html,
      loaded.rawBytes,
      AUTODESK_LEGEND,
    );
    const trap = createInjectedDeletedSpanTrap(doc, loaded.rawBytes);
    expect(trap.span).toBeDefined();
    if (!trap.span) return;

    const res = verifySpan(trap.span, { [doc.docId]: doc }, {
      rawBytesByDoc: { [doc.docId]: loaded.rawBytes },
    });
    expect(res.passed).toBe(false);
    expect(res.reason).toMatch(/forbidden|DELETED/i);
  });

  it("rejects docSha256 mismatch, missing docId, quote mismatch, and markup mismatch", () => {
    const html =
      '<p>Limit is <font style="color:red"><strike>$100</strike></font>' +
      '<font style="text-decoration: underline double; color: blue">$200</font>.</p>';
    const rawBytes = new TextEncoder().encode(html);
    const doc = parseRedlineHtml("toy", html, rawBytes, AUTODESK_LEGEND);
    const docs = { toy: doc };

    const valid = anchorSpan({
      doc,
      rawBytes,
      sectionRef: "§1",
      view: "amended",
      expectedMarkup: "INSERTED",
      needle: "$200",
    });

    expect(verifySpan(valid, docs, { rawBytesByDoc: { toy: rawBytes } }).passed).toBe(true);
    expect(verifySpan({ ...valid, docId: "missing" }, docs).passed).toBe(false);
    expect(verifySpan({ ...valid, docSha256: sha256Hex("wrong") }, docs).passed).toBe(false);
    expect(verifySpan({ ...valid, verbatimQuote: "$999" }, docs, { rawBytesByDoc: { toy: rawBytes } }).passed).toBe(false);
    expect(verifySpan({ ...valid, expectedMarkup: "UNCHANGED" }, docs, { rawBytesByDoc: { toy: rawBytes } }).passed).toBe(false);
  });

  it("rejects 100 fuzzed out-of-bounds, negative, reversed, and fractional offsets", () => {
    const html = "<p>Section 1: $500,000,000 aggregate commitment.</p>";
    const rawBytes = new TextEncoder().encode(html);
    const doc = parseRedlineHtml("fz", html, rawBytes, AUTODESK_LEGEND);
    const docs = { fz: doc };
    const valid = anchorSpan({
      doc,
      rawBytes,
      sectionRef: "§1",
      view: "amended",
      expectedMarkup: "UNCHANGED",
      needle: "$500,000,000",
    });

    let seed = 0xcafebabe;
    const nextInt = (min: number, max: number) => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return min + (seed % (max - min + 1));
    };

    for (let i = 0; i < 100; i++) {
      let cs: number;
      let ce: number;
      const mode = i % 4;
      if (mode === 0) {
        cs = -nextInt(1, 50);
        ce = valid.charEnd;
      } else if (mode === 1) {
        cs = valid.charStart;
        ce = doc.amendedText.length + nextInt(1, 500);
      } else if (mode === 2) {
        cs = nextInt(5, 30);
        ce = cs - nextInt(0, 5);
      } else {
        cs = valid.charStart + 0.5;
        ce = valid.charEnd;
      }
      const res = verifySpan(
        { ...valid, charStart: cs, charEnd: ce },
        docs,
        { rawBytesByDoc: { fz: rawBytes } },
      );
      expect(res.passed).toBe(false);
    }
  });
});
