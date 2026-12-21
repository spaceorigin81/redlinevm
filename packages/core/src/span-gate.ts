import { normalizeCanonical, sha256Hex } from "./normalize.js";
import type {
  DocumentView,
  ParsedRedlineDocument,
  RedlineMarkup,
  RedlineSegment,
  SourceSpan,
  SpanGateOptions,
  SpanGateResult,
} from "./types.js";

function getViewText(doc: ParsedRedlineDocument, view: DocumentView): string {
  switch (view) {
    case "base":
      return doc.baseText;
    case "amended":
      return doc.amendedText;
    case "raw":
      return doc.rawText;
  }
}

function getSegmentViewRange(
  seg: RedlineSegment,
  view: DocumentView,
): { start: number; end: number } | null {
  switch (view) {
    case "base":
      if (seg.baseStart === undefined || seg.baseEnd === undefined) return null;
      return { start: seg.baseStart, end: seg.baseEnd };
    case "amended":
      if (seg.amendedStart === undefined || seg.amendedEnd === undefined) return null;
      return { start: seg.amendedStart, end: seg.amendedEnd };
    case "raw":
      return { start: seg.rawStart, end: seg.rawEnd };
  }
}

/**
 * Returns every segment overlapping `[charStart, charEnd)` in the requested view.
 */
export function findOverlappingSegments(
  doc: ParsedRedlineDocument,
  view: DocumentView,
  charStart: number,
  charEnd: number,
): RedlineSegment[] {
  const overlapping: RedlineSegment[] = [];
  for (const seg of doc.segments) {
    const range = getSegmentViewRange(seg, view);
    if (!range) continue;
    if (range.end > charStart && range.start < charEnd) {
      overlapping.push(seg);
    }
  }
  return overlapping;
}

export function sliceKey(
  docId: string,
  htmlByteStart: number,
  htmlByteEnd: number,
): string {
  return `${docId}:${htmlByteStart}:${htmlByteEnd}`;
}

/**
 * Programmatically anchors a verbatim substring in a parsed filing to exact
 * view offsets, raw HTML byte bounds, and SHA-256 hash. Never hand-type offsets.
 */
export function anchorSpan(params: {
  doc: ParsedRedlineDocument;
  rawBytes: Uint8Array;
  sectionRef: string;
  view: DocumentView;
  expectedMarkup: RedlineMarkup;
  needle: string;
  occurrence?: number;
  startAfter?: number;
}): SourceSpan {
  const {
    doc,
    rawBytes,
    sectionRef,
    view,
    expectedMarkup,
    needle,
    occurrence = 0,
    startAfter = 0,
  } = params;

  const viewText = getViewText(doc, view);
  let searchPos = startAfter;
  let foundIdx = -1;
  for (let k = 0; k <= occurrence; k++) {
    foundIdx = viewText.indexOf(needle, searchPos);
    if (foundIdx === -1) {
      throw new Error(
        `anchorSpan failed: could not locate occurrence ${occurrence} of ${JSON.stringify(needle.slice(0, 80))} in ${doc.docId}:${view} (after ${startAfter})`,
      );
    }
    searchPos = foundIdx + needle.length;
  }

  const charStart = foundIdx;
  const charEnd = foundIdx + needle.length;
  const overlapping = findOverlappingSegments(doc, view, charStart, charEnd);
  if (overlapping.length === 0) {
    throw new Error(
      `anchorSpan failed: no overlapping segments for ${doc.docId}:${view}[${charStart}..${charEnd}]`,
    );
  }

  const contentSegs = overlapping.filter((s) => s.htmlEvidence !== "block-boundary");
  const hashSegs = contentSegs.length > 0 ? contentSegs : overlapping;

  let htmlByteStart = Number.POSITIVE_INFINITY;
  let htmlByteEnd = 0;
  for (const seg of hashSegs) {
    if (seg.htmlByteStart < htmlByteStart) htmlByteStart = seg.htmlByteStart;
    if (seg.htmlByteEnd > htmlByteEnd) htmlByteEnd = seg.htmlByteEnd;
  }
  if (!Number.isFinite(htmlByteStart) || htmlByteEnd < htmlByteStart) {
    throw new Error(`anchorSpan failed: invalid byte range for ${sectionRef}`);
  }

  const hasExpectedMarkup = overlapping.some((seg) => seg.markup === expectedMarkup);
  if (!hasExpectedMarkup) {
    const foundMarkups = [...new Set(overlapping.map((s) => s.markup))].join(", ");
    throw new Error(
      `anchorSpan failed: expected markup ${expectedMarkup} in ${doc.docId}:${view} for ${sectionRef}, found [${foundMarkups}]`,
    );
  }

  const rawHtmlSpanSha256 = sha256Hex(rawBytes.subarray(htmlByteStart, htmlByteEnd));

  return {
    docId: doc.docId,
    docSha256: doc.docSha256,
    sectionRef,
    view,
    expectedMarkup,
    charStart,
    charEnd,
    htmlByteStart,
    htmlByteEnd,
    rawHtmlSpanSha256,
    verbatimQuote: viewText.slice(charStart, charEnd),
  };
}

/**
 * Verifies a SourceSpan against parsed documents and original raw HTML bytes.
 * Checks:
 * 1. docId exists and docSha256 matches.
 * 2. [charStart, charEnd) is inside bounds of the target view.
 * 3. normalizeCanonical(viewText.slice(charStart, charEnd)) === normalizeCanonical(verbatimQuote).
 * 4. Hard reject if view === "amended" and expectedMarkup === "DELETED".
 * 5. Overlapping segment in view matches expectedMarkup AND raw HTML byte-slice SHA-256 matches.
 */
export function verifySpan(
  span: SourceSpan,
  docs: Record<string, ParsedRedlineDocument>,
  options: SpanGateOptions = {},
): SpanGateResult {
  // 1. Document presence & whole-file SHA-256 check
  const doc = docs[span.docId];
  if (!doc) {
    return { passed: false, reason: `Document "${span.docId}" not found.` };
  }
  if (doc.docSha256 !== span.docSha256) {
    return {
      passed: false,
      reason: `Document SHA-256 mismatch for "${span.docId}": expected ${span.docSha256.slice(0, 12)}..., got ${doc.docSha256.slice(0, 12)}...`,
    };
  }

  // 4. Hard reject DELETED markup claimed inside amended view (check early for crisp diagnostics)
  if (span.view === "amended" && span.expectedMarkup === "DELETED") {
    return {
      passed: false,
      reason: `Rejected: expectedMarkup="DELETED" is forbidden in view="amended" (${span.sectionRef}).`,
    };
  }

  // 2. View bounds check
  const viewText = getViewText(doc, span.view);
  if (
    !Number.isInteger(span.charStart) ||
    !Number.isInteger(span.charEnd) ||
    span.charStart < 0 ||
    span.charEnd <= span.charStart ||
    span.charEnd > viewText.length
  ) {
    return {
      passed: false,
      reason: `Span [${span.charStart}, ${span.charEnd}) out of bounds for ${span.docId}:${span.view} (len=${viewText.length}).`,
    };
  }

  // 3. Canonical quote equality
  const actualSlice = viewText.slice(span.charStart, span.charEnd);
  const normActual = normalizeCanonical(actualSlice);
  const normExpected = normalizeCanonical(span.verbatimQuote);
  if (normActual !== normExpected) {
    return {
      passed: false,
      reason: `Quote mismatch in ${span.docId}:${span.view} (${span.sectionRef}): got ${JSON.stringify(normActual.slice(0, 80))}, expected ${JSON.stringify(normExpected.slice(0, 80))}.`,
    };
  }

  // 5a. Overlapping segment markup check
  const overlapping = findOverlappingSegments(doc, span.view, span.charStart, span.charEnd);
  if (overlapping.length === 0) {
    return {
      passed: false,
      reason: `No parsed segments overlap [${span.charStart}, ${span.charEnd}) in ${span.docId}:${span.view}.`,
    };
  }
  const hasExpectedMarkup = overlapping.some((seg) => seg.markup === span.expectedMarkup);
  if (!hasExpectedMarkup) {
    const actualMarkups = [...new Set(overlapping.map((s) => s.markup))].join(", ");
    return {
      passed: false,
      reason: `Markup mismatch in ${span.docId}:${span.view} (${span.sectionRef}): expected ${span.expectedMarkup}, found [${actualMarkups}].`,
    };
  }

  // 5b. Raw HTML byte-slice SHA-256 verification
  const rawBytes = options.rawBytesByDoc?.[span.docId];
  if (rawBytes) {
    if (
      !Number.isInteger(span.htmlByteStart) ||
      !Number.isInteger(span.htmlByteEnd) ||
      span.htmlByteStart < 0 ||
      span.htmlByteEnd < span.htmlByteStart ||
      span.htmlByteEnd > rawBytes.byteLength
    ) {
      return {
        passed: false,
        reason: `Raw HTML byte range [${span.htmlByteStart}, ${span.htmlByteEnd}) out of bounds (len=${rawBytes.byteLength}).`,
      };
    }
    const actualHash = sha256Hex(rawBytes.subarray(span.htmlByteStart, span.htmlByteEnd));
    if (actualHash !== span.rawHtmlSpanSha256) {
      return {
        passed: false,
        reason: `Raw HTML byte SHA-256 tamper detected for ${span.sectionRef}: expected ${span.rawHtmlSpanSha256.slice(0, 12)}..., got ${actualHash.slice(0, 12)}...`,
      };
    }
    return { passed: true };
  }

  const sliceBytes =
    options.rawByteSlices?.[sliceKey(span.docId, span.htmlByteStart, span.htmlByteEnd)];
  if (sliceBytes) {
    const expectedLen = span.htmlByteEnd - span.htmlByteStart;
    if (sliceBytes.byteLength !== expectedLen) {
      return {
        passed: false,
        reason: `Raw HTML slice length mismatch for ${span.sectionRef}: expected ${expectedLen}, got ${sliceBytes.byteLength}.`,
      };
    }
    const actualHash = sha256Hex(sliceBytes);
    if (actualHash !== span.rawHtmlSpanSha256) {
      return {
        passed: false,
        reason: `Raw HTML slice SHA-256 tamper detected for ${span.sectionRef}: expected ${span.rawHtmlSpanSha256.slice(0, 12)}..., got ${actualHash.slice(0, 12)}...`,
      };
    }
    return { passed: true };
  }

  // Fallback when caller supplied only ParsedRedlineDocument without raw bytes:
  // verify byte bounds match overlapping segments and single-segment SHA-256 when exact.
  const matchingByteSeg = overlapping.find(
    (s) =>
      s.htmlByteStart === span.htmlByteStart &&
      s.htmlByteEnd === span.htmlByteEnd &&
      s.rawHtmlSpanSha256 === span.rawHtmlSpanSha256,
  );
  if (matchingByteSeg) {
    return { passed: true };
  }

  return {
    passed: false,
    reason: `Raw HTML bytes required to verify multi-segment byte-slice SHA-256 for ${span.sectionRef}.`,
  };
}
