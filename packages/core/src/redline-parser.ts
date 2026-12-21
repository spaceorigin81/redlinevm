import { Parser } from "htmlparser2";
import { makeByteMapper, sha256Hex } from "./normalize.js";
import type {
  ParsedRedlineDocument,
  RedlineLegendConfig,
  RedlineMarkup,
  RedlineSegment,
} from "./types.js";

const BLOCK_TAGS = new Set([
  "address",
  "article",
  "aside",
  "blockquote",
  "br",
  "caption",
  "dd",
  "div",
  "dl",
  "dt",
  "fieldset",
  "figcaption",
  "figure",
  "footer",
  "form",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "header",
  "hr",
  "li",
  "main",
  "nav",
  "ol",
  "p",
  "pre",
  "section",
  "table",
  "tbody",
  "td",
  "tfoot",
  "th",
  "thead",
  "tr",
  "ul",
]);

const SKIP_TAGS = new Set(["script", "style", "head", "title", "noscript"]);
const VOID_TAGS = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);

interface StackFrame {
  tag: string;
  isDeleted: boolean;
  isInserted: boolean;
  evidencePart: string | null;
}

export interface ParseRedlineOptions {
  charset?: string;
  replacementCharCount?: number;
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

function detectUtf8BomOffset(rawBytes: Uint8Array, html: string): number {
  if (
    rawBytes.byteLength >= 3 &&
    rawBytes[0] === 0xef &&
    rawBytes[1] === 0xbb &&
    rawBytes[2] === 0xbf &&
    html.charCodeAt(0) !== 0xfeff
  ) {
    return 3;
  }
  return 0;
}

function summarizeEvidence(
  tag: string,
  attrs: Record<string, string>,
  isDeleted: boolean,
  isInserted: boolean,
  isSingleUnderline: boolean,
): string | null {
  if (!isDeleted && !isInserted && !isSingleUnderline) {
    return null;
  }
  const style = (attrs["style"] ?? "").replace(/\s+/g, " ").trim();
  const parts: string[] = [];
  if (style) {
    for (const decl of style.split(";")) {
      const trimmed = decl.trim();
      if (/^(?:text-decoration|border-bottom|color)\b/i.test(trimmed)) {
        parts.push(trimmed);
      }
    }
  }
  if (attrs["color"]) {
    parts.push(`color=${attrs["color"]}`);
  }
  return parts.length > 0 ? `${tag}[${parts.join("; ")}]` : tag;
}

function classifyTag(
  tag: string,
  attrs: Record<string, string>,
  ancestorTags: string[],
  legend: RedlineLegendConfig,
): { isDeleted: boolean; isInserted: boolean; isSingleUnderline: boolean } {
  const style = (attrs["style"] ?? "").replace(/\s+/g, " ").trim().toLowerCase();

  let isDeleted =
    legend.deletedTags.includes(tag) ||
    (style.length > 0 && legend.deletedStylePattern.test(style));
  let isInserted =
    legend.insertedTags.includes(tag) ||
    (style.length > 0 && legend.insertedStylePattern.test(style));

  if (legend.customMatch) {
    const custom = legend.customMatch(tag, attrs, ancestorTags);
    if (custom === "DELETED") {
      isDeleted = true;
    } else if (custom === "INSERTED") {
      isInserted = true;
    }
  }

  const isSingleUnderline =
    tag === "u" || /text-decoration(?:-line)?\s*:\s*[^;]*\bunderline\b/i.test(style);

  return { isDeleted, isInserted, isSingleUnderline };
}

/**
 * Streaming redline HTML parser converting real SEC HTML into aligned
 * `rawText`, `baseText` (drops INSERTED), and `amendedText` (drops DELETED) views
 * with O(n) monotonic byte offsets and raw HTML byte-slice SHA-256 hashes.
 *
 * Invariants:
 * - Child `text-decoration: none` never clears an inherited DELETED state.
 * - DELETED always overrides INSERTED so stricken text cannot leak into `amendedText`.
 * - Single `<u>` / `text-decoration: underline` stays UNCHANGED unless a legend explicitly matches it.
 */
export function parseRedlineHtml(
  docId: string,
  html: string,
  rawBytes: Uint8Array,
  legend: RedlineLegendConfig,
  options: ParseRedlineOptions = {},
): ParsedRedlineDocument {
  const docSha256 = sha256Hex(rawBytes);
  const charset = options.charset ?? "utf-8";
  const replacementCharCount =
    options.replacementCharCount ?? countReplacementChars(html);

  const bomOffset = detectUtf8BomOffset(rawBytes, html);
  const mapByte = makeByteMapper(html);
  const isUtf8Aligned = charset === "utf-8";

  const stack: StackFrame[] = [];
  let skipDepth = 0;

  const rawChunks: string[] = [];
  const baseChunks: string[] = [];
  const amendedChunks: string[] = [];
  let rawLen = 0;
  let baseLen = 0;
  let amendedLen = 0;

  const segments: RedlineSegment[] = [];

  function endsWithWhitespace(chunks: string[]): boolean {
    if (chunks.length === 0) return true;
    const last = chunks[chunks.length - 1] ?? "";
    return last.length === 0 || /\s$/.test(last);
  }

  function emitBoundarySpace(htmlPos: number): void {
    const needRaw = rawLen > 0 && !endsWithWhitespace(rawChunks);
    const needBase = baseLen > 0 && !endsWithWhitespace(baseChunks);
    const needAmended = amendedLen > 0 && !endsWithWhitespace(amendedChunks);
    if (!needRaw && !needBase && !needAmended) {
      return;
    }

    const bytePos = isUtf8Aligned
      ? Math.min(rawBytes.byteLength, mapByte(htmlPos) + bomOffset)
      : 0;
    const rawStart = rawLen;
    if (needRaw) {
      rawChunks.push(" ");
      rawLen += 1;
    }
    const baseStart = needBase ? baseLen : undefined;
    if (needBase) {
      baseChunks.push(" ");
      baseLen += 1;
    }
    const amendedStart = needAmended ? amendedLen : undefined;
    if (needAmended) {
      amendedChunks.push(" ");
      amendedLen += 1;
    }

    const seg: RedlineSegment = {
      text: " ",
      markup: "UNCHANGED",
      rawStart,
      rawEnd: rawLen,
      htmlByteStart: bytePos,
      htmlByteEnd: bytePos,
      rawHtmlSpanSha256: sha256Hex(rawBytes.subarray(bytePos, bytePos)),
      htmlEvidence: "block-boundary",
    };
    if (baseStart !== undefined) {
      seg.baseStart = baseStart;
      seg.baseEnd = baseLen;
    }
    if (amendedStart !== undefined) {
      seg.amendedStart = amendedStart;
      seg.amendedEnd = amendedLen;
    }
    segments.push(seg);
  }

  function activeMarkupAndEvidence(): { markup: RedlineMarkup; evidence: string } {
    let deleted = false;
    let inserted = false;
    const evidenceParts: string[] = [];

    for (const frame of stack) {
      if (frame.isDeleted) deleted = true;
      if (frame.isInserted) inserted = true;
      if (frame.evidencePart) evidenceParts.push(frame.evidencePart);
    }

    // DELETED always beats INSERTED; child `text-decoration: none` never clears deleted.
    const markup: RedlineMarkup = deleted
      ? "DELETED"
      : inserted
        ? "INSERTED"
        : "UNCHANGED";

    return {
      markup,
      evidence: evidenceParts.length > 0 ? evidenceParts.join(" > ") : "plain",
    };
  }

  const parser = new Parser(
    {
      onopentag(name, attribs) {
        const tag = name.toLowerCase();
        const startIndex = parser.startIndex ?? 0;

        if (BLOCK_TAGS.has(tag)) {
          emitBoundarySpace(startIndex);
        }
        if (SKIP_TAGS.has(tag)) {
          skipDepth++;
        }

        const ancestorTags = stack.map((f) => f.tag);
        const { isDeleted, isInserted, isSingleUnderline } = classifyTag(
          tag,
          attribs,
          ancestorTags,
          legend,
        );
        const evidencePart = summarizeEvidence(
          tag,
          attribs,
          isDeleted,
          isInserted,
          isSingleUnderline,
        );

        if (!VOID_TAGS.has(tag)) {
          stack.push({ tag, isDeleted, isInserted, evidencePart });
        }
      },

      ontext(text) {
        if (skipDepth > 0 || text.length === 0) {
          return;
        }

        const rawStartIdx = Math.max(0, parser.startIndex ?? 0);
        // htmlparser2 endIndex is inclusive; +1 gives exclusive end index.
        const rawEndIdx = Math.min(
          html.length,
          Math.max(rawStartIdx, (parser.endIndex ?? rawStartIdx + text.length - 1) + 1),
        );

        const htmlByteStart = isUtf8Aligned
          ? Math.min(rawBytes.byteLength, mapByte(rawStartIdx) + bomOffset)
          : 0;
        const htmlByteEnd = isUtf8Aligned
          ? Math.min(rawBytes.byteLength, Math.max(htmlByteStart, mapByte(rawEndIdx) + bomOffset))
          : 0;
        const rawHtmlSpanSha256 = sha256Hex(rawBytes.subarray(htmlByteStart, htmlByteEnd));

        const { markup, evidence } = activeMarkupAndEvidence();

        const rawStart = rawLen;
        rawChunks.push(text);
        rawLen += text.length;
        const rawEnd = rawLen;

        const seg: RedlineSegment = {
          text,
          markup,
          rawStart,
          rawEnd,
          htmlByteStart,
          htmlByteEnd,
          rawHtmlSpanSha256,
          htmlEvidence: evidence,
        };

        if (markup !== "INSERTED") {
          seg.baseStart = baseLen;
          baseChunks.push(text);
          baseLen += text.length;
          seg.baseEnd = baseLen;
        }

        if (markup !== "DELETED") {
          seg.amendedStart = amendedLen;
          amendedChunks.push(text);
          amendedLen += text.length;
          seg.amendedEnd = amendedLen;
        }

        segments.push(seg);
      },

      onclosetag(name) {
        const tag = name.toLowerCase();
        const endIndex = Math.min(html.length, (parser.endIndex ?? 0) + 1);

        if (SKIP_TAGS.has(tag) && skipDepth > 0) {
          skipDepth--;
        }
        if (BLOCK_TAGS.has(tag)) {
          emitBoundarySpace(endIndex);
        }

        if (!VOID_TAGS.has(tag)) {
          for (let i = stack.length - 1; i >= 0; i--) {
            if (stack[i]?.tag === tag) {
              stack.splice(i, 1);
              break;
            }
          }
        }
      },
    },
    {
      decodeEntities: true,
      lowerCaseTags: true,
      lowerCaseAttributeNames: true,
    },
  );

  parser.write(html);
  parser.end();

  return {
    docId,
    legendId: legend.id,
    charset,
    replacementCharCount,
    docSha256,
    rawText: rawChunks.join(""),
    baseText: baseChunks.join(""),
    amendedText: amendedChunks.join(""),
    segments,
  };
}
