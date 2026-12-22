import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseDocxRedlineBytes } from "../src/index.js";

const ROOT = path.resolve(process.cwd());

describe("docx-redline-parser (browser-safe fflate + htmlparser2 XML)", () => {
  it("parses saas_msa_redline.docx cleanly into base vs amended views", () => {
    const raw = new Uint8Array(readFileSync(path.join(ROOT, "examples/saas_msa_redline.docx")));
    const res = parseDocxRedlineBytes("saas_msa_redline.docx", raw);

    expect(res.deletedCount).toBeGreaterThanOrEqual(3);
    expect(res.insertedCount).toBeGreaterThanOrEqual(3);
    expect(res.document.baseText).toContain("$5,000,000");
    expect(res.document.baseText).not.toContain("$500,000");
    expect(res.document.amendedText).toContain("$500,000");
    expect(res.document.amendedText).not.toContain("$5,000,000");
    expect(res.document.docSha256).toHaveLength(64);
  });

  it("parses lease_fee_amendment.docx accurately", () => {
    const raw = new Uint8Array(readFileSync(path.join(ROOT, "examples/lease_fee_amendment.docx")));
    const res = parseDocxRedlineBytes("lease_fee_amendment.docx", raw);

    expect(res.document.baseText).toContain("21%");
    expect(res.document.amendedText).toContain("12%");
    expect(res.document.baseText).toContain("30");
    expect(res.document.amendedText).toContain("10");
  });
});
