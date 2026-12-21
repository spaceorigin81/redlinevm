import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  makeByteMapper,
  normalizeCanonical,
  sha256Hex,
} from "../src/normalize.js";
import { decodeHtmlBuffer, detectCharset } from "../src/node-io.js";

describe("detectCharset & decodeHtmlBuffer (node-io)", () => {
  it("detects UTF-8 BOM and decodes without replacement chars", () => {
    const bom = Buffer.from([0xef, 0xbb, 0xbf]);
    const body = Buffer.from("<p>Hello — §2.12 “quoted”</p>", "utf8");
    const buf = Buffer.concat([bom, body]);

    expect(detectCharset(buf)).toBe("utf-8");
    const decoded = decodeHtmlBuffer(buf);
    expect(decoded.charset).toBe("utf-8");
    expect(decoded.replacementCharCount).toBe(0);
    expect(decoded.html).toBe("<p>Hello — §2.12 “quoted”</p>");
  });

  it("detects UTF-16 LE BOM and decodes cleanly", () => {
    const bom = Buffer.from([0xff, 0xfe]);
    const body = Buffer.from("<p>UTF16 §</p>", "utf16le");
    const buf = Buffer.concat([bom, body]);

    expect(detectCharset(buf)).toBe("utf-16le");
    const decoded = decodeHtmlBuffer(buf);
    expect(decoded.charset).toBe("utf-16le");
    expect(decoded.replacementCharCount).toBe(0);
    expect(decoded.html).toBe("<p>UTF16 §</p>");
  });

  it("detects legacy http-equiv Content-Type and maps iso-8859-1 to windows-1252", () => {
    const prefix =
      '<html><head><meta http-equiv="Content-Type" content="text/html; charset=iso-8859-1"></head><body>';
    const suffix = "</body></html>";
    const buf = Buffer.concat([
      Buffer.from(prefix, "ascii"),
      Buffer.from([0x93, 0x54, 0x65, 0x73, 0x74, 0x94, 0x20, 0x97, 0x20, 0xa7]),
      Buffer.from(suffix, "ascii"),
    ]);

    expect(detectCharset(buf)).toBe("windows-1252");
    const decoded = decodeHtmlBuffer(buf);
    expect(decoded.replacementCharCount).toBe(0);
    expect(decoded.html).toContain("“Test” — §");
  });

  it("falls back to windows-1252 even if <meta charset=utf-8> lies about CP1252 bytes", () => {
    const buf = Buffer.concat([
      Buffer.from('<meta charset="utf-8">', "ascii"),
      Buffer.from([0x93, 0x41, 0x94]),
    ]);
    expect(detectCharset(buf)).toBe("windows-1252");
    const decoded = decodeHtmlBuffer(buf);
    expect(decoded.replacementCharCount).toBe(0);
    expect(decoded.html).toContain("“A”");
  });
});

describe("normalizeCanonical", () => {
  it("applies NFC, replaces NBSP & narrow NBSP (U+202F), normalizes quotes, collapses whitespace", () => {
    const raw = "  \u201cTerm\u00a0\t\r\nLoan\u201d\u202f\u2018A\u2019   cafe\u0301  ";
    expect(normalizeCanonical(raw)).toBe(`"Term Loan" 'A' caf\u00e9`);
  });
});

describe("makeByteMapper (isomorphic TextEncoder)", () => {
  it("computes exact UTF-8 byte offsets monotonically across multibyte chars", () => {
    const s = "a§—😀z";
    const map = makeByteMapper(s);
    expect(map(0)).toBe(0);
    expect(map(1)).toBe(1);
    expect(map(2)).toBe(3);
    expect(map(3)).toBe(6);
    expect(map(5)).toBe(10);
    expect(map(6)).toBe(11);
    expect(map(6)).toBe(11);
  });

  it("throws on non-monotonic or out-of-range indices", () => {
    const map = makeByteMapper("hello");
    expect(map(3)).toBe(3);
    expect(() => map(2)).toThrow(RangeError);
    expect(() => map(6)).toThrow(RangeError);
    expect(() => map(3.5)).toThrow(RangeError);
  });

  it("runs linearly on >1MB input", () => {
    const big = "<p>Section 2.12 — §1,500,000,000 “Facility Fee”</p>\n".repeat(25000);
    const t0 = performance.now();
    const map = makeByteMapper(big);
    let last = 0;
    for (let i = 0; i <= big.length; i += 50) {
      last = map(i);
    }
    last = map(big.length);
    expect(last).toBe(Buffer.byteLength(big, "utf8"));
    expect(performance.now() - t0).toBeLessThan(2000);
  });
});

describe("sha256Hex (@noble/hashes)", () => {
  it("matches node:crypto sha256 for strings and Uint8Array slices", () => {
    const text = "RedlineVM — §2.12(b) $2,000,000,000";
    const expected = createHash("sha256").update(text, "utf8").digest("hex");
    expect(sha256Hex(text)).toBe(expected);

    const padded = Buffer.concat([Buffer.from("XX"), Buffer.from(text, "utf8"), Buffer.from("YY")]);
    const slice = new Uint8Array(padded.buffer, padded.byteOffset + 2, Buffer.byteLength(text, "utf8"));
    expect(sha256Hex(slice)).toBe(expected);
  });
});
