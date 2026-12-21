import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";

const textEncoder = new TextEncoder();

/**
 * Single canonical text normalizer shared across parser, SpanGate, and tests.
 * - Unicode NFC normalization
 * - NBSP (\u00a0) and narrow NBSP (\u202f, heavily used in Viskase EDGAR HTML) -> ASCII space
 * - Curly single/double quotes -> straight ASCII quotes
 * - Collapses [ \t\r\n]+ runs to a single space and trims ends
 */
export function normalizeCanonical(text: string): string {
  return text
    .normalize("NFC")
    .replace(/[\u00a0\u202f]/g, " ")
    .replace(/[\u2018\u2019\u201A\u201B]/g, "'")
    .replace(/[\u201C\u201D\u201E\u201F]/g, '"')
    .replace(/[ \t\r\n]+/g, " ")
    .trim();
}

/**
 * O(n) monotonic UTF-16 char-index -> UTF-8 byte-offset cursor mapper.
 * Uses TextEncoder so it runs identically in Node and modern browsers without polyfills.
 */
export function makeByteMapper(text: string): (charIndex: number) => number {
  let prevChar = 0;
  let prevByte = 0;
  return (charIndex: number): number => {
    if (!Number.isInteger(charIndex) || charIndex < prevChar || charIndex > text.length) {
      throw new RangeError(
        `makeByteMapper requires monotonic integer index in [${prevChar}, ${text.length}], got ${charIndex}`,
      );
    }
    if (charIndex === prevChar) {
      return prevByte;
    }
    prevByte += textEncoder.encode(text.slice(prevChar, charIndex)).byteLength;
    prevChar = charIndex;
    return prevByte;
  };
}

/**
 * Isomorphic SHA-256 lowercase hex digest via @noble/hashes (zero Node polyfills).
 */
export function sha256Hex(data: Uint8Array | string): string {
  const bytes = typeof data === "string" ? utf8ToBytes(data) : data;
  return bytesToHex(sha256(bytes));
}
