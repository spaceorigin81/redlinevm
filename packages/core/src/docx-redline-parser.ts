import { unzipSync } from "fflate";
import { Parser } from "htmlparser2";
import { sha256Hex } from "./normalize.js";
import type { ParsedRedlineDocument, RedlineMarkup, RedlineSegment } from "./types.js";

export interface ParsedDocxComment {
  id: string;
  author?: string;
  date?: string;
  text: string;
}

export interface ParsedDocxResult {
  document: ParsedRedlineDocument;
  comments: ParsedDocxComment[];
  deletedCount: number;
  insertedCount: number;
  unchangedCount: number;
  byteLength: number;
}

interface XmlFrame {
  tag: string;
  markup: RedlineMarkup;
  evidence: string;
  inText: boolean;
  inRPr: boolean;
}

function localName(tag: string): string {
  const idx = tag.indexOf(":");
  return idx >= 0 ? tag.slice(idx + 1).toLowerCase() : tag.toLowerCase();
}

function parseCommentsXml(xml: string): ParsedDocxComment[] {
  const comments: ParsedDocxComment[] = [];
  let current: ParsedDocxComment | null = null;
  let inT = false;
  let buf = "";

  const parser = new Parser(
    {
      onopentag(name, attribs) {
        const t = localName(name);
        if (t === "comment") {
          current = {
            id: attribs["w:id"] ?? attribs["id"] ?? String(comments.length),
            ...(attribs["w:author"] ? { author: attribs["w:author"] } : {}),
            ...(attribs["w:date"] ? { date: attribs["w:date"] } : {}),
            text: "",
          };
          buf = "";
        } else if (t === "t" && current) {
          inT = true;
        }
      },
      ontext(data) {
        if (inT && current) {
          buf += data;
        }
      },
      onclosetag(name) {
        const t = localName(name);
        if (t === "t") {
          inT = false;
        } else if (t === "comment" && current) {
          current.text = buf.trim();
          comments.push(current);
          current = null;
          buf = "";
        }
      },
    },
    { xmlMode: true, decodeEntities: true },
  );
  parser.write(xml);
  parser.end();
  return comments;
}

/**
 * Pure browser-safe + Node-safe OOXML (.docx) Track Changes parser.
 * Uses `fflate` + `htmlparser2` (xmlMode) — zero Node built-ins, runs in <50ms locally.
 */
export function parseDocxRedlineBytes(
  docId: string,
  rawBytes: Uint8Array,
): ParsedDocxResult {
  const files = unzipSync(rawBytes);
  const docEntry = files["word/document.xml"];
  if (!docEntry) {
    throw new Error("Invalid .docx archive: missing word/document.xml");
  }
  const decoder = new TextDecoder("utf-8");
  const docXml = decoder.decode(docEntry);
  const commentsEntry = files["word/comments.xml"];
  const comments = commentsEntry ? parseCommentsXml(decoder.decode(commentsEntry)) : [];

  const segments: RedlineSegment[] = [];
  let rawText = "";
  let baseText = "";
  let amendedText = "";
  let rawPos = 0;
  let basePos = 0;
  let amendedPos = 0;

  let curText = "";
  let curMarkup: RedlineMarkup | null = null;
  let curEvidence = "ooxml:text";

  const flush = (): void => {
    if (!curText || curMarkup === null) return;
    const rawStart = rawPos;
    rawText += curText;
    rawPos += curText.length;
    const rawEnd = rawPos;

    let baseStart: number | undefined;
    let baseEnd: number | undefined;
    let amendedStart: number | undefined;
    let amendedEnd: number | undefined;

    if (curMarkup !== "INSERTED") {
      baseStart = basePos;
      baseText += curText;
      basePos += curText.length;
      baseEnd = basePos;
    }
    if (curMarkup !== "DELETED") {
      amendedStart = amendedPos;
      amendedText += curText;
      amendedPos += curText.length;
      amendedEnd = amendedPos;
    }

    const segHash = sha256Hex(`docx_ooxml|${curMarkup}|${curEvidence}|${curText}`);
    segments.push({
      text: curText,
      markup: curMarkup,
      rawStart,
      rawEnd,
      ...(baseStart !== undefined && baseEnd !== undefined ? { baseStart, baseEnd } : {}),
      ...(amendedStart !== undefined && amendedEnd !== undefined ? { amendedStart, amendedEnd } : {}),
      htmlByteStart: rawStart,
      htmlByteEnd: rawEnd,
      rawHtmlSpanSha256: segHash,
      htmlEvidence: curEvidence,
    });
    curText = "";
  };

  const emit = (text: string, markup: RedlineMarkup, evidence: string): void => {
    if (!text) return;
    if (curMarkup === markup && curEvidence === evidence) {
      curText += text;
    } else {
      flush();
      curMarkup = markup;
      curEvidence = evidence;
      curText = text;
    }
  };

  const stack: XmlFrame[] = [];
  const parser = new Parser(
    {
      onopentag(name, attribs) {
        const tag = localName(name);
        const parent = stack[stack.length - 1];
        let markup: RedlineMarkup = parent?.markup ?? "UNCHANGED";
        let evidence = parent?.evidence ?? "ooxml:text";
        const inRPr = tag === "rpr" || (parent?.inRPr ?? false);

        if (tag === "del" || tag === "movefrom") {
          markup = "DELETED";
          evidence = `ooxml:w:${tag}`;
        } else if (tag === "ins" || tag === "moveto") {
          if (markup !== "DELETED") {
            markup = "INSERTED";
            evidence = `ooxml:w:${tag}`;
          }
        } else if ((tag === "strike" || tag === "dstrike") && inRPr) {
          const val = (attribs["w:val"] ?? attribs["val"] ?? "").toLowerCase();
          if (val !== "0" && val !== "false") {
            // Apply strike to enclosing <w:r> frame if present
            for (let i = stack.length - 1; i >= 0; i--) {
              if (stack[i]!.tag === "r") {
                stack[i]!.markup = "DELETED";
                stack[i]!.evidence = "ooxml:w:strike";
                markup = "DELETED";
                evidence = "ooxml:w:strike";
                break;
              }
            }
          }
        }

        const inText = tag === "t" || tag === "deltext";
        stack.push({ tag, markup, evidence, inText, inRPr });

        if (tag === "tab") {
          emit("\t", markup, evidence);
        } else if (tag === "br") {
          emit("\n", markup, evidence);
        }
      },
      ontext(data) {
        const top = stack[stack.length - 1];
        if (top?.inText) {
          emit(data, top.markup, top.evidence);
        }
      },
      onclosetag(name) {
        const tag = localName(name);
        const popped = stack.pop();
        if (tag === "p" || popped?.tag === "p") {
          emit("\n", "UNCHANGED", "ooxml:paragraph-break");
        }
      },
    },
    { xmlMode: true, decodeEntities: true },
  );
  parser.write(docXml);
  parser.end();
  flush();

  const docSha256 = sha256Hex(rawBytes);
  const deletedCount = segments.filter((s) => s.markup === "DELETED").length;
  const insertedCount = segments.filter((s) => s.markup === "INSERTED").length;
  const unchangedCount = segments.filter((s) => s.markup === "UNCHANGED").length;

  return {
    document: {
      docId,
      legendId: "docx_ooxml",
      charset: "utf-8",
      replacementCharCount: 0,
      docSha256,
      rawText,
      baseText,
      amendedText,
      segments,
    },
    comments,
    deletedCount,
    insertedCount,
    unchangedCount,
    byteLength: rawBytes.byteLength,
  };
}
