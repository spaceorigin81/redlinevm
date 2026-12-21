import { readFile } from "node:fs/promises";
import iconv from "iconv-lite";

export interface DecodedHtmlResult {
  html: string;
  charset: string;
  replacementCharCount: number;
}

export interface LoadedFilingResult extends DecodedHtmlResult {
  rawBytes: Uint8Array;
}

const MAX_META_SCAN_BYTES = 4096;

const CHARSET_ALIASES: Record<string, string> = {
  utf8: "utf-8",
  "utf-8": "utf-8",
  utf16le: "utf-16le",
  "utf-16le": "utf-16le",
  utf16be: "utf-16be",
  "utf-16be": "utf-16be",
  cp1252: "windows-1252",
  win1252: "windows-1252",
  "windows-1252": "windows-1252",
  "x-cp1252": "windows-1252",
  latin1: "windows-1252",
  "latin-1": "windows-1252",
  "iso-8859-1": "windows-1252",
  iso88591: "windows-1252",
  "iso_8859-1": "windows-1252",
  "iso-8859-1:1987": "windows-1252",
  usascii: "windows-1252",
  "us-ascii": "windows-1252",
  ascii: "windows-1252",
};

function toNodeBuffer(buf: Buffer | Uint8Array): Buffer {
  return Buffer.isBuffer(buf)
    ? buf
    : Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength);
}

function countReplacementChars(text: string): number {
  let count = 0;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 0xfffd) {
      count++;
    }
  }
  return count;
}

function normalizeDeclaredCharset(raw: string): string | null {
  const cleaned = raw.trim().toLowerCase();
  if (!cleaned) return null;
  const mapped = CHARSET_ALIASES[cleaned] ?? cleaned;
  return iconv.encodingExists(mapped) ? mapped : null;
}

function scanMetaCharset(buf: Buffer): string | null {
  const head = buf
    .subarray(0, Math.min(buf.byteLength, MAX_META_SCAN_BYTES))
    .toString("latin1");

  const directMeta = head.match(
    /<meta\b[^>]*\bcharset\s*=\s*["']?\s*([A-Za-z0-9._:-]+)\s*["']?/i,
  );
  if (directMeta?.[1]) {
    const normalized = normalizeDeclaredCharset(directMeta[1]);
    if (normalized) return normalized;
  }

  const httpEquivFirst = head.match(
    /<meta\b[^>]*\bhttp-equiv\s*=\s*["']?content-type["']?[^>]*\bcontent\s*=\s*["'][^"']*\bcharset\s*=\s*([A-Za-z0-9._:-]+)/i,
  );
  if (httpEquivFirst?.[1]) {
    const normalized = normalizeDeclaredCharset(httpEquivFirst[1]);
    if (normalized) return normalized;
  }

  const contentFirst = head.match(
    /<meta\b[^>]*\bcontent\s*=\s*["'][^"']*\bcharset\s*=\s*([A-Za-z0-9._:-]+)[^"']*["'][^>]*\bhttp-equiv\s*=\s*["']?content-type["']?/i,
  );
  if (contentFirst?.[1]) {
    const normalized = normalizeDeclaredCharset(contentFirst[1]);
    if (normalized) return normalized;
  }

  return null;
}

function isValidStrictUtf8(buf: Buffer): boolean {
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(buf);
    return true;
  } catch {
    return false;
  }
}

/**
 * Node-only HTML charset detector inspecting BOM, first 4 KB meta charset/Content-Type,
 * and strict UTF-8 validity with fallback to windows-1252.
 */
export function detectCharset(buf: Buffer | Uint8Array): string {
  const nodeBuf = toNodeBuffer(buf);

  if (
    nodeBuf.byteLength >= 3 &&
    nodeBuf[0] === 0xef &&
    nodeBuf[1] === 0xbb &&
    nodeBuf[2] === 0xbf
  ) {
    return "utf-8";
  }
  if (nodeBuf.byteLength >= 2 && nodeBuf[0] === 0xff && nodeBuf[1] === 0xfe) {
    return "utf-16le";
  }
  if (nodeBuf.byteLength >= 2 && nodeBuf[0] === 0xfe && nodeBuf[1] === 0xff) {
    return "utf-16be";
  }

  const declared = scanMetaCharset(nodeBuf);
  if (declared) {
    if (declared === "utf-8" && !isValidStrictUtf8(nodeBuf)) {
      return "windows-1252";
    }
    return declared;
  }

  return isValidStrictUtf8(nodeBuf) ? "utf-8" : "windows-1252";
}

/**
 * Node-only HTML buffer decoder via iconv-lite with zero-mojibake fallback.
 */
export function decodeHtmlBuffer(buf: Buffer | Uint8Array): DecodedHtmlResult {
  const nodeBuf = toNodeBuffer(buf);
  let charset = detectCharset(nodeBuf);
  let html = iconv.decode(nodeBuf, charset);
  let replacementCharCount = countReplacementChars(html);

  if (charset === "utf-8" && replacementCharCount > 0) {
    const winHtml = iconv.decode(nodeBuf, "windows-1252");
    const winReplacementCount = countReplacementChars(winHtml);
    if (winReplacementCount < replacementCharCount) {
      html = winHtml;
      charset = "windows-1252";
      replacementCharCount = winReplacementCount;
    }
  }

  return {
    html,
    charset,
    replacementCharCount,
  };
}

/**
 * Reads a raw SEC EDGAR HTML file from disk, preserving rawBytes for SHA-256 verification.
 * Kept strictly out of `@redlinevm/core` browser exports so Vite never bundles `node:fs` or `iconv-lite`.
 */
export async function readFilingHtml(filePath: string): Promise<LoadedFilingResult> {
  const nodeBuf = await readFile(filePath);
  const decoded = decodeHtmlBuffer(nodeBuf);
  return {
    ...decoded,
    rawBytes: new Uint8Array(nodeBuf.buffer, nodeBuf.byteOffset, nodeBuf.byteLength),
  };
}
