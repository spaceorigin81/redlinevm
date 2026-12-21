import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import iconv from "iconv-lite";
import { Parser } from "htmlparser2";
import {
  makeByteMapper,
  normalizeCanonical,
  sha256Hex,
} from "../packages/core/src/normalize.js";
import {
  decodeHtmlBuffer,
  detectCharset,
} from "../packages/core/src/node-io.js";

interface ManifestEntry {
  docId: string;
  relativePath: string;
  sourceUrl: string;
  indexUrl?: string;
  discoveredRow?: {
    seq: string;
    description: string;
    document: string;
    href: string | null;
    type: string;
    size: string;
  };
  allIndexRows?: Array<{
    seq: string;
    description: string;
    document: string;
    href: string | null;
    type: string;
    size: string;
  }>;
  httpStatus: number;
  contentType: string | null;
  byteLength: number;
  sha256: string;
}

interface Manifest {
  fetchedAtUtc: string;
  userAgent: string;
  filings: Record<string, ManifestEntry>;
}

const ROOT_DIR = process.cwd();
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
const TRACKED_TAGS = new Set([
  "u",
  "s",
  "strike",
  "del",
  "ins",
  "em",
  "strong",
  "b",
  "i",
  "font",
  "mark",
  "sup",
  "sub",
  "span",
]);

interface OpenElem {
  tag: string;
  attrs: Record<string, string>;
  style: string;
  classes: string;
  underline: boolean;
  doubleUnderline: boolean;
  lineThrough: boolean;
  textDecNone: boolean;
  borderBottom: string | null;
  color: string | null;
  bgColor: string | null;
  sig: string;
  startIndex: number;
}

interface StyleStat {
  count: number;
  samples: string[];
}

interface StackStat {
  count: number;
  chars: number;
  samples: string[];
  rawSample: string;
}

interface HtmlAudit {
  tagCounts: Map<string, number>;
  styleBlocks: string[];
  redlineStyleDeclCounts: Map<string, StyleStat>;
  colorCounts: Map<string, StyleStat>;
  bgColorCounts: Map<string, StyleStat>;
  borderBottomCounts: Map<string, StyleStat>;
  classCounts: Map<string, number>;
  formattingStacks: Map<string, StackStat>;
  singleUnderlineSamples: string[];
  nestedUnderlineCount: number;
  nestedUnderlineStacks: Map<string, StackStat>;
  lineThroughWithNoneChildCount: number;
  lineThroughWithNoneChildSamples: Array<{ stack: string; text: string; raw: string }>;
  lineThroughAndUnderlineOverlapCount: number;
  lineThroughAndUnderlineOverlapSamples: Array<{ stack: string; text: string; raw: string }>;
  borderDoubleSamples: Array<{ tag: string; style: string; text: string; raw: string }>;
  deletedTagSamples: Array<{ tag: string; text: string; raw: string }>;
  insertedTagSamples: Array<{ tag: string; text: string; raw: string }>;
  totalTextNodes: number;
  imgCount: number;
  imgSamples: string[];
  entityStats: Map<string, number>;
  fusedText: string;
  /** Maps fusedText offset ranges (only for checkpoints) back to html char index */
  fusedMap: Array<{ fusedPos: number; htmlPos: number }>;
  fusedBlocks: Array<{ text: string; htmlStart: number; htmlEnd: number; fusedStart: number }>;
}

function normalizeStyle(style: string): string {
  return style.replace(/\s+/g, " ").trim().toLowerCase();
}

function parseStyleProps(style: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const part of style.split(";")) {
    const colon = part.indexOf(":");
    if (colon === -1) continue;
    const key = part.slice(0, colon).trim().toLowerCase();
    const val = part.slice(colon + 1).replace(/\s+/g, " ").trim().toLowerCase();
    if (key) {
      map.set(key, val);
    }
  }
  return map;
}

function shorten(s: string, maxLen = 140): string {
  const oneLine = s.replace(/\s+/g, " ").trim();
  if (oneLine.length <= maxLen) return oneLine;
  return oneLine.slice(0, maxLen) + "...";
}

function bumpStyleStat(map: Map<string, StyleStat>, key: string, sample: string): void {
  let stat = map.get(key);
  if (!stat) {
    stat = { count: 0, samples: [] };
    map.set(key, stat);
  }
  stat.count++;
  const clean = shorten(sample, 80);
  if (clean && stat.samples.length < 3 && !stat.samples.includes(clean)) {
    stat.samples.push(clean);
  }
}

function bumpStackStat(
  map: Map<string, StackStat>,
  sig: string,
  text: string,
  rawHtml: string,
): void {
  let stat = map.get(sig);
  if (!stat) {
    stat = { count: 0, chars: 0, samples: [], rawSample: rawHtml };
    map.set(sig, stat);
  }
  stat.count++;
  stat.chars += text.length;
  const clean = shorten(text, 90);
  if (clean && stat.samples.length < 4 && !stat.samples.includes(clean)) {
    stat.samples.push(clean);
  }
}

function extractElementSig(elem: OpenElem): string {
  const parts: string[] = [];
  if (elem.attrs["class"]) parts.push(`class=${elem.attrs["class"]}`);
  if (elem.attrs["color"]) parts.push(`color=${elem.attrs["color"].toLowerCase()}`);
  const styleProps = parseStyleProps(elem.style);
  for (const [k, v] of styleProps.entries()) {
    if (
      k.startsWith("text-decoration") ||
      k.startsWith("border-bottom") ||
      k === "color" ||
      k === "background" ||
      k === "background-color"
    ) {
      parts.push(`${k}:${v}`);
    }
  }
  return parts.length > 0 ? `${elem.tag}[${parts.join("; ")}]` : elem.tag;
}

function countReplacementChars(text: string): number {
  let count = 0;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 0xfffd) count++;
  }
  return count;
}

function auditHtml(html: string): HtmlAudit {
  const tagCounts = new Map<string, number>();
  const styleBlocks: string[] = [];
  const redlineStyleDeclCounts = new Map<string, StyleStat>();
  const colorCounts = new Map<string, StyleStat>();
  const bgColorCounts = new Map<string, StyleStat>();
  const borderBottomCounts = new Map<string, StyleStat>();
  const classCounts = new Map<string, number>();
  const formattingStacks = new Map<string, StackStat>();
  const singleUnderlineSamples: string[] = [];
  const nestedUnderlineStacks = new Map<string, StackStat>();
  const lineThroughWithNoneChildSamples: Array<{ stack: string; text: string; raw: string }> = [];
  const lineThroughAndUnderlineOverlapSamples: Array<{ stack: string; text: string; raw: string }> = [];
  const borderDoubleSamples: Array<{ tag: string; style: string; text: string; raw: string }> = [];
  const deletedTagSamples: Array<{ tag: string; text: string; raw: string }> = [];
  const insertedTagSamples: Array<{ tag: string; text: string; raw: string }> = [];
  const entityStats = new Map<string, number>();

  for (const m of html.matchAll(/&(?:#\d+|#x[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]+);/g)) {
    const ent = m[0];
    entityStats.set(ent, (entityStats.get(ent) ?? 0) + 1);
  }

  const stack: OpenElem[] = [];
  let skipDepth = 0;
  let inStyle = false;
  let styleBuf = "";
  let totalTextNodes = 0;
  let imgCount = 0;
  const imgSamples: string[] = [];
  let nestedUnderlineCount = 0;
  let lineThroughWithNoneChildCount = 0;
  let lineThroughAndUnderlineOverlapCount = 0;

  const fusedChunks: string[] = [];
  let fusedLen = 0;
  const fusedMap: Array<{ fusedPos: number; htmlPos: number }> = [];
  let lastMapPos = -1000;

  const fusedBlocks: Array<{
    text: string;
    htmlStart: number;
    htmlEnd: number;
    fusedStart: number;
  }> = [];
  let blockChunks: string[] = [];
  let blockHtmlStart = 0;
  let blockFusedStart = 0;

  function emitSpace(htmlPos: number): void {
    if (fusedLen > 0) {
      const prev = fusedChunks[fusedChunks.length - 1] ?? "";
      if (!/\s$/.test(prev)) {
        fusedChunks.push(" ");
        fusedLen += 1;
        if (fusedLen - lastMapPos >= 256) {
          fusedMap.push({ fusedPos: fusedLen, htmlPos });
          lastMapPos = fusedLen;
        }
      }
    }
  }

  function flushBlock(htmlEnd: number): void {
    const text = blockChunks.join("").replace(/\s+/g, " ").trim();
    if (text.length > 0) {
      fusedBlocks.push({
        text,
        htmlStart: blockHtmlStart,
        htmlEnd,
        fusedStart: blockFusedStart,
      });
    }
    blockChunks = [];
    blockHtmlStart = htmlEnd;
    blockFusedStart = fusedLen;
  }

  const parser = new Parser(
    {
      onopentag(name, attribs) {
        const tag = name.toLowerCase();
        tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1);
        const startIndex = parser.startIndex ?? 0;

        if (tag === "img") {
          imgCount++;
          if (imgSamples.length < 15) {
            imgSamples.push(
              `src=${attribs["src"] ?? "(none)"} alt=${JSON.stringify(shorten(attribs["alt"] ?? "", 60))} @htmlChar=${startIndex}`,
            );
          }
        }

        if (BLOCK_TAGS.has(tag)) {
          flushBlock(startIndex);
          emitSpace(startIndex);
        }

        if (tag === "style") {
          inStyle = true;
          styleBuf = "";
        }
        if (SKIP_TAGS.has(tag)) {
          skipDepth++;
        }

        const style = normalizeStyle(attribs["style"] ?? "");
        const props = parseStyleProps(style);
        const td = props.get("text-decoration") ?? "";
        const tdLine = props.get("text-decoration-line") ?? "";
        const tdStyle = props.get("text-decoration-style") ?? "";
        const borderBottom = props.get("border-bottom") ?? props.get("border-bottom-style") ?? null;
        const borderBottomWidth = props.get("border-bottom-width") ?? "";
        const combinedTd = `${td} ${tdLine}`.trim();

        const hasUnderline =
          tag === "u" ||
          /\bunderline\b/.test(combinedTd) ||
          (borderBottom !== null && borderBottom !== "none" && borderBottom !== "0" && borderBottomWidth !== "0px" && borderBottomWidth !== "0");
        const hasDoubleUnderline =
          (/\bunderline\b/.test(combinedTd) && (/\bdouble\b/.test(td) || /\bdouble\b/.test(tdStyle))) ||
          (borderBottom !== null && /\bdouble\b/.test(borderBottom));
        const hasLineThrough =
          tag === "s" ||
          tag === "strike" ||
          tag === "del" ||
          /\bline-through\b/.test(combinedTd);
        const hasTextDecNone =
          /\bnone\b/.test(combinedTd) ||
          (props.get("border-bottom") === "none") ||
          (props.get("border-bottom-style") === "none");

        const color = props.get("color") ?? attribs["color"]?.toLowerCase() ?? null;
        const bgColor = props.get("background-color") ?? props.get("background") ?? null;
        const classes = (attribs["class"] ?? "").trim();
        if (classes) {
          for (const cls of classes.split(/\s+/)) {
            classCounts.set(cls, (classCounts.get(cls) ?? 0) + 1);
          }
        }

        const elem: OpenElem = {
          tag,
          attrs: attribs,
          style,
          classes,
          underline: hasUnderline,
          doubleUnderline: hasDoubleUnderline,
          lineThrough: hasLineThrough,
          textDecNone: hasTextDecNone,
          borderBottom,
          color,
          bgColor,
          sig: "",
          startIndex,
        };
        elem.sig = extractElementSig(elem);
        stack.push(elem);
      },

      ontext(text) {
        if (inStyle) {
          styleBuf += text;
          return;
        }
        if (skipDepth > 0) return;

        totalTextNodes++;
        const startIdx = parser.startIndex ?? 0;
        const endIdx = parser.endIndex ?? startIdx + text.length;

        if (fusedLen - lastMapPos >= 256) {
          fusedMap.push({ fusedPos: fusedLen, htmlPos: startIdx });
          lastMapPos = fusedLen;
        }
        fusedChunks.push(text);
        fusedLen += text.length;
        if (blockChunks.length === 0) {
          blockHtmlStart = startIdx;
          blockFusedStart = fusedLen - text.length;
        }
        blockChunks.push(text);

        const trimmed = text.trim();
        if (!trimmed) return;

        // Collect formatting flags from active ancestor stack
        let underlineDepth = 0;
        let hasDoubleUnderline = false;
        let hasLineThrough = false;
        let hasNoneAfterLineThrough = false;
        let hasIns = false;
        let hasDelTag = false;
        let hasAnyColor = false;
        let hasAnyBg = false;
        let hasBorderBottom = false;
        const sigParts: string[] = [];

        for (const el of stack) {
          if (el.underline) underlineDepth++;
          if (el.doubleUnderline) hasDoubleUnderline = true;
          if (el.lineThrough) hasLineThrough = true;
          if (hasLineThrough && el.textDecNone && !el.lineThrough) {
            hasNoneAfterLineThrough = true;
          }
          if (el.tag === "ins") hasIns = true;
          if (el.tag === "del" || el.tag === "s" || el.tag === "strike") hasDelTag = true;

          if (el.color && !isNeutralBlack(el.color)) {
            hasAnyColor = true;
            bumpStyleStat(colorCounts, `${el.tag}:color=${el.color}`, trimmed);
          }
          if (el.bgColor && !isTransparentOrWhite(el.bgColor)) {
            hasAnyBg = true;
            bumpStyleStat(bgColorCounts, `${el.tag}:bg=${el.bgColor}`, trimmed);
          }
          if (el.borderBottom) {
            hasBorderBottom = true;
            bumpStyleStat(borderBottomCounts, `${el.tag}:border-bottom=${el.borderBottom}`, trimmed);
          }

          if (el.style) {
            const props = parseStyleProps(el.style);
            for (const [k, v] of props.entries()) {
              if (
                k.startsWith("text-decoration") ||
                k.startsWith("border-bottom") ||
                (k === "color" && !isNeutralBlack(v)) ||
                ((k === "background" || k === "background-color") && !isTransparentOrWhite(v))
              ) {
                bumpStyleStat(redlineStyleDeclCounts, `${el.tag} { ${k}: ${v} }`, trimmed);
              }
            }
          }

          if (
            el.underline ||
            el.doubleUnderline ||
            el.lineThrough ||
            el.textDecNone ||
            el.tag === "ins" ||
            (el.color && !isNeutralBlack(el.color)) ||
            (el.bgColor && !isTransparentOrWhite(el.bgColor)) ||
            el.borderBottom
          ) {
            sigParts.push(el.sig);
          }
        }

        const rawSnippet = html.slice(Math.max(0, startIdx - 140), Math.min(html.length, endIdx + 100));

        if (sigParts.length > 0 || hasAnyColor || hasAnyBg || hasBorderBottom) {
          const fullSig = sigParts.join(" > ");
          bumpStackStat(formattingStacks, fullSig, trimmed, rawSnippet);

          if (underlineDepth >= 2 || hasDoubleUnderline) {
            nestedUnderlineCount++;
            bumpStackStat(nestedUnderlineStacks, fullSig, trimmed, rawSnippet);
          } else if (underlineDepth === 1 && !hasLineThrough && singleUnderlineSamples.length < 15) {
            const sample = shorten(trimmed, 90);
            if (!singleUnderlineSamples.includes(sample)) {
              singleUnderlineSamples.push(`[${fullSig}] ${sample}`);
            }
          }

          if (hasNoneAfterLineThrough) {
            lineThroughWithNoneChildCount++;
            if (lineThroughWithNoneChildSamples.length < 10) {
              lineThroughWithNoneChildSamples.push({
                stack: fullSig,
                text: shorten(trimmed, 120),
                raw: shorten(rawSnippet, 320),
              });
            }
          }

          if (hasLineThrough && (underlineDepth > 0 || hasDoubleUnderline)) {
            lineThroughAndUnderlineOverlapCount++;
            if (lineThroughAndUnderlineOverlapSamples.length < 10) {
              lineThroughAndUnderlineOverlapSamples.push({
                stack: fullSig,
                text: shorten(trimmed, 120),
                raw: shorten(rawSnippet, 320),
              });
            }
          }

          if (hasDoubleUnderline && borderDoubleSamples.length < 10) {
            const top = stack[stack.length - 1];
            borderDoubleSamples.push({
              tag: top?.tag ?? "?",
              style: top?.style ?? "",
              text: shorten(trimmed, 120),
              raw: shorten(rawSnippet, 320),
            });
          }

          if (hasDelTag && deletedTagSamples.length < 10) {
            deletedTagSamples.push({
              tag: fullSig,
              text: shorten(trimmed, 120),
              raw: shorten(rawSnippet, 300),
            });
          }
          if (hasIns && insertedTagSamples.length < 10) {
            insertedTagSamples.push({
              tag: fullSig,
              text: shorten(trimmed, 120),
              raw: shorten(rawSnippet, 300),
            });
          }
        }
      },

      onclosetag(name) {
        const tag = name.toLowerCase();
        const endIndex = parser.endIndex ?? 0;

        if (tag === "style" && inStyle) {
          styleBlocks.push(styleBuf.trim());
          inStyle = false;
          styleBuf = "";
        }
        if (SKIP_TAGS.has(tag) && skipDepth > 0) {
          skipDepth--;
        }
        if (BLOCK_TAGS.has(tag)) {
          flushBlock(endIndex);
          emitSpace(endIndex);
        }

        for (let i = stack.length - 1; i >= 0; i--) {
          if (stack[i]?.tag === tag) {
            stack.splice(i, 1);
            break;
          }
        }
      },
    },
    { decodeEntities: true, lowerCaseTags: true },
  );

  parser.write(html);
  parser.end();
  flushBlock(html.length);

  return {
    tagCounts,
    styleBlocks,
    redlineStyleDeclCounts,
    colorCounts,
    bgColorCounts,
    borderBottomCounts,
    classCounts,
    formattingStacks,
    singleUnderlineSamples,
    nestedUnderlineCount,
    nestedUnderlineStacks,
    lineThroughWithNoneChildCount,
    lineThroughWithNoneChildSamples,
    lineThroughAndUnderlineOverlapCount,
    lineThroughAndUnderlineOverlapSamples,
    borderDoubleSamples,
    deletedTagSamples,
    insertedTagSamples,
    totalTextNodes,
    imgCount,
    imgSamples,
    entityStats,
    fusedText: fusedChunks.join(""),
    fusedMap,
    fusedBlocks,
  };
}

function isNeutralBlack(color: string): boolean {
  const c = color.replace(/\s+/g, "").toLowerCase();
  return c === "#000" || c === "#000000" || c === "black" || c === "rgb(0,0,0)" || c === "windowtext" || c === "inherit" || c === "initial";
}

function isTransparentOrWhite(bg: string): boolean {
  const c = bg.replace(/\s+/g, "").toLowerCase();
  return c === "transparent" || c === "none" || c === "#fff" || c === "#ffffff" || c === "white" || c === "rgb(255,255,255)" || c === "inherit";
}

function lookupApproxHtmlPos(fusedMap: Array<{ fusedPos: number; htmlPos: number }>, fusedPos: number): number {
  let lo = 0;
  let hi = fusedMap.length - 1;
  let best = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const entry = fusedMap[mid];
    if (!entry) break;
    if (entry.fusedPos <= fusedPos) {
      best = entry.htmlPos;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return best;
}

function findRawMatches(
  html: string,
  pattern: RegExp,
  label: string,
  maxMatches = 40,
  before = 240,
  after = 360,
): string[] {
  const lines: string[] = [];
  const regex = new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : pattern.flags + "g");
  let count = 0;
  for (const m of html.matchAll(regex)) {
    count++;
    if (count > maxMatches) continue;
    const idx = m.index ?? 0;
    const raw = html.slice(Math.max(0, idx - before), Math.min(html.length, idx + m[0].length + after));
    const stripped = raw.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
    lines.push(`  [${label} #${count} @htmlChar=${idx}] match="${m[0]}"`);
    lines.push(`    STRIPPED: ${stripped}`);
    lines.push(`    RAW HTML: ${raw.replace(/\r?\n/g, "\\n")}`);
  }
  lines.unshift(`Total raw HTML matches for ${label}: ${count}${count > maxMatches ? ` (showing first ${maxMatches})` : ""}`);
  return lines;
}

function findBlockMatches(
  blocks: HtmlAudit["fusedBlocks"],
  html: string,
  pattern: RegExp,
  label: string,
  maxMatches = 25,
  rawLimit = 1400,
  includeRaw = true,
): string[] {
  const lines: string[] = [];
  let count = 0;
  for (const blk of blocks) {
    if (!pattern.test(blk.text)) continue;
    count++;
    if (count > maxMatches) continue;
    lines.push(`  [${label} #${count} @htmlChars=${blk.htmlStart}..${blk.htmlEnd}]`);
    lines.push(`    TEXT: ${blk.text.length > 1200 ? blk.text.slice(0, 1200) + "..." : blk.text}`);
    if (includeRaw) {
      const raw = html.slice(blk.htmlStart, Math.min(blk.htmlEnd, blk.htmlStart + rawLimit));
      const suffix = blk.htmlEnd - blk.htmlStart > rawLimit ? " ...[TRUNCATED]" : "";
      lines.push(`    RAW: ${raw.replace(/\r?\n/g, "\\n")}${suffix}`);
    }
  }
  lines.unshift(`Total block matches for ${label}: ${count}${count > maxMatches ? ` (showing first ${maxMatches})` : ""}`);
  return lines;
}

function findFusedMatches(
  fusedText: string,
  fusedMap: Array<{ fusedPos: number; htmlPos: number }>,
  pattern: RegExp,
  label: string,
  maxMatches = 30,
  ctxBefore = 120,
  ctxAfter = 220,
): string[] {
  const lines: string[] = [];
  const regex = new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : pattern.flags + "g");
  let count = 0;
  const fusedNorm = fusedText.replace(/[\u00a0\u202f]/g, " ");
  for (const m of fusedNorm.matchAll(regex)) {
    count++;
    if (count > maxMatches) continue;
    const idx = m.index ?? 0;
    const approxHtml = lookupApproxHtmlPos(fusedMap, idx);
    const snippet = fusedNorm
      .slice(Math.max(0, idx - ctxBefore), Math.min(fusedNorm.length, idx + m[0].length + ctxAfter))
      .replace(/\s+/g, " ")
      .trim();
    lines.push(`  [${label} #${count} @fusedChar=${idx} ~htmlChar=${approxHtml}] ${snippet}`);
  }
  lines.unshift(`Total fused-text matches for ${label}: ${count}${count > maxMatches ? ` (showing first ${maxMatches})` : ""}`);
  return lines;
}

function formatAuditSummary(label: string, audit: HtmlAudit): string[] {
  const lines: string[] = [];
  lines.push(`\n--- Inline Redline & Styling Inventory: ${label} ---`);
  lines.push(`Total text nodes (outside skip tags): ${audit.totalTextNodes}`);
  lines.push(`Total <img> tags: ${audit.imgCount}`);
  if (audit.imgSamples.length > 0) {
    lines.push("  <img> samples (up to 15):");
    for (const img of audit.imgSamples) {
      lines.push(`    ${img}`);
    }
  }
  lines.push(`Total <style> blocks: ${audit.styleBlocks.length}`);
  if (audit.styleBlocks.length > 0) {
    for (let i = 0; i < Math.min(audit.styleBlocks.length, 5); i++) {
      lines.push(`  <style #${i + 1}>: ${shorten(audit.styleBlocks[i] ?? "", 500)}`);
    }
  }

  lines.push("\nTracked HTML tag counts:");
  const tagEntries = [...TRACKED_TAGS]
    .map((t) => [t, audit.tagCounts.get(t) ?? 0] as const)
    .filter(([, c]) => c > 0);
  for (const [t, c] of tagEntries) {
    lines.push(`  <${t}>: ${c}`);
  }
  if (tagEntries.length === 0) lines.push("  (none)");

  const topDecls = [...audit.redlineStyleDeclCounts.entries()].sort((a, b) => b[1].count - a[1].count);
  lines.push(`\nDistinct redline-relevant inline style declarations (${topDecls.length}):`);
  for (const [decl, st] of topDecls.slice(0, 60)) {
    lines.push(`  ${st.count}x  ${decl}  | samples: ${st.samples.map((s) => JSON.stringify(s)).join(", ")}`);
  }

  const topColors = [...audit.colorCounts.entries()].sort((a, b) => b[1].count - a[1].count);
  lines.push(`\nNon-black text colors (${topColors.length}):`);
  for (const [k, st] of topColors.slice(0, 25)) {
    lines.push(`  ${st.count}x  ${k}  | samples: ${st.samples.map((s) => JSON.stringify(s)).join(", ")}`);
  }

  const topBg = [...audit.bgColorCounts.entries()].sort((a, b) => b[1].count - a[1].count);
  lines.push(`\nNon-white/transparent background colors (${topBg.length}):`);
  for (const [k, st] of topBg.slice(0, 20)) {
    lines.push(`  ${st.count}x  ${k}  | samples: ${st.samples.map((s) => JSON.stringify(s)).join(", ")}`);
  }

  const topBorders = [...audit.borderBottomCounts.entries()].sort((a, b) => b[1].count - a[1].count);
  lines.push(`\nborder-bottom declarations (${topBorders.length}):`);
  for (const [k, st] of topBorders.slice(0, 25)) {
    lines.push(`  ${st.count}x  ${k}  | samples: ${st.samples.map((s) => JSON.stringify(s)).join(", ")}`);
  }

  const topStacks = [...audit.formattingStacks.entries()].sort((a, b) => b[1].count - a[1].count);
  lines.push(`\nDistinct active formatting ancestor stacks (${topStacks.length}, showing top 45):`);
  for (const [sig, st] of topStacks.slice(0, 45)) {
    lines.push(
      `  ${st.count} nodes (${st.chars} chars)  ${sig}\n    samples: ${st.samples.map((s) => JSON.stringify(s)).join(", ")}`,
    );
  }

  lines.push(`\nNested underline / double-underline text nodes: ${audit.nestedUnderlineCount}`);
  const nestedSorted = [...audit.nestedUnderlineStacks.entries()].sort((a, b) => b[1].count - a[1].count);
  for (const [sig, st] of nestedSorted.slice(0, 25)) {
    lines.push(
      `  ${st.count} nodes (${st.chars} chars)  ${sig}\n    samples: ${st.samples.map((s) => JSON.stringify(s)).join(", ")}\n    rawSample: ${shorten(st.rawSample, 320)}`,
    );
  }

  lines.push(`\nSingle underline (depth=1, no line-through) samples (up to 15):`);
  for (const s of audit.singleUnderlineSamples) {
    lines.push(`  ${s}`);
  }

  lines.push(`\nCSS line-through with descendant text-decoration:none / border-bottom:none: ${audit.lineThroughWithNoneChildCount}`);
  for (const s of audit.lineThroughWithNoneChildSamples) {
    lines.push(`  stack=${s.stack} | text=${JSON.stringify(s.text)} | raw=${s.raw}`);
  }

  lines.push(`\nOverlapping line-through + underline text nodes: ${audit.lineThroughAndUnderlineOverlapCount}`);
  for (const s of audit.lineThroughAndUnderlineOverlapSamples) {
    lines.push(`  stack=${s.stack} | text=${JSON.stringify(s.text)} | raw=${s.raw}`);
  }

  if (audit.borderDoubleSamples.length > 0) {
    lines.push(`\nDouble-underline / double border-bottom samples (up to 10):`);
    for (const s of audit.borderDoubleSamples) {
      lines.push(`  <${s.tag} style="${s.style}"> text=${JSON.stringify(s.text)} | raw=${s.raw}`);
    }
  }

  if (audit.deletedTagSamples.length > 0) {
    lines.push(`\n<del>/<s>/<strike> samples:`);
    for (const s of audit.deletedTagSamples) {
      lines.push(`  ${s.tag} | text=${JSON.stringify(s.text)} | raw=${s.raw}`);
    }
  }

  if (audit.insertedTagSamples.length > 0) {
    lines.push(`\n<ins> samples:`);
    for (const s of audit.insertedTagSamples) {
      lines.push(`  ${s.tag} | text=${JSON.stringify(s.text)} | raw=${s.raw}`);
    }
  }

  const topEntities = [...audit.entityStats.entries()].sort((a, b) => b[1] - a[1]);
  lines.push(`\nTop HTML entities (distinct=${topEntities.length}):`);
  lines.push(
    "  " +
      topEntities
        .slice(0, 25)
        .map(([ent, c]) => `${ent}=${c}`)
        .join(", "),
  );

  return lines;
}

function inspectHeaderAndEncoding(
  label: string,
  buf: Buffer,
  manifestEntry: ManifestEntry | undefined,
): { html: string; lines: string[]; charset: string } {
  const lines: string[] = [];
  lines.push(`\n================================================================================`);
  lines.push(`FILE: ${label}`);
  lines.push(`================================================================================`);
  if (manifestEntry) {
    lines.push(`Path: ${manifestEntry.relativePath}`);
    lines.push(`Source URL: ${manifestEntry.sourceUrl}`);
    if (manifestEntry.indexUrl) {
      lines.push(`Index URL: ${manifestEntry.indexUrl}`);
    }
    if (manifestEntry.discoveredRow) {
      lines.push(
        `Discovered Row: seq=${manifestEntry.discoveredRow.seq} type=${manifestEntry.discoveredRow.type} doc=${manifestEntry.discoveredRow.document} desc=${manifestEntry.discoveredRow.description}`,
      );
    }
    lines.push(`HTTP Status: ${manifestEntry.httpStatus}`);
    lines.push(`HTTP Content-Type: ${manifestEntry.contentType ?? "(none)"}`);
  }
  lines.push(`Raw Byte Length: ${buf.byteLength}`);
  lines.push(`Raw SHA-256: ${sha256Hex(buf)}`);
  lines.push(
    `First 8 bytes (hex): ${[...buf.subarray(0, 8)].map((b) => b.toString(16).padStart(2, "0")).join(" ")}`,
  );

  const headAscii = buf.subarray(0, 4096).toString("latin1");
  const metaMatches = [...headAscii.matchAll(/<meta\b[^>]*>/gi)].map((m) => m[0]);
  lines.push(`<meta> tags in first 4KB (${metaMatches.length}):`);
  for (const mm of metaMatches) {
    lines.push(`  ${mm}`);
  }

  const detected = detectCharset(buf);
  const naiveUtf8 = buf.toString("utf8");
  const naiveUtf8Fffd = countReplacementChars(naiveUtf8);
  const iconvUtf8 = iconv.decode(buf, "utf-8");
  const iconvUtf8Fffd = countReplacementChars(iconvUtf8);

  const decoded = decodeHtmlBuffer(buf);
  const t0 = performance.now();
  const mapper = makeByteMapper(decoded.html);
  const step = Math.max(1, Math.floor(decoded.html.length / 10000));
  let lastMapped = 0;
  for (let i = 0; i <= decoded.html.length; i += step) {
    lastMapped = mapper(i);
  }
  lastMapped = mapper(decoded.html.length);
  const mapMs = performance.now() - t0;

  const byteLenMatch = lastMapped === buf.byteLength;
  const nonAsciiCount = [...decoded.html].filter((ch) => ch.charCodeAt(0) > 127).length;

  lines.push(`detectCharset(): ${detected}`);
  lines.push(`naive buffer.toString("utf8") \\uFFFD count: ${naiveUtf8Fffd}`);
  lines.push(`iconv.decode("utf-8") \\uFFFD count: ${iconvUtf8Fffd}`);
  lines.push(`decodeHtmlBuffer() chosen charset: ${decoded.charset}`);
  lines.push(`decodeHtmlBuffer() \\uFFFD count: ${decoded.replacementCharCount}`);
  lines.push(`Decoded char length: ${decoded.html.length}`);
  lines.push(`Decoded non-ASCII char count: ${nonAsciiCount}`);
  lines.push(
    `makeByteMapper() final byte offset: ${lastMapped} (matches raw buf.byteLength=${buf.byteLength}? ${byteLenMatch ? "YES" : "NO — raw vs UTF-8 decoded offset mismatch!"}) [${mapMs.toFixed(2)} ms]`,
  );

  // Sample non-ASCII chars if present
  const nonAsciiMap = new Map<string, number>();
  for (const ch of decoded.html) {
    const code = ch.charCodeAt(0);
    if (code > 127) {
      const key = `U+${code.toString(16).toUpperCase().padStart(4, "0")}`;
      nonAsciiMap.set(key, (nonAsciiMap.get(key) ?? 0) + 1);
    }
  }
  if (nonAsciiMap.size > 0) {
    const topNonAscii = [...nonAsciiMap.entries()].sort((a, b) => b[1] - a[1]).slice(0, 20);
    lines.push(
      `Top non-ASCII code points (distinct=${nonAsciiMap.size}): ${topNonAscii.map(([k, v]) => `${k}=${v}`).join(", ")}`,
    );
  }

  return { html: decoded.html, lines, charset: decoded.charset };
}

function findIndexBoundaries(html: string, patterns: Array<{ label: string; regex: RegExp }>): string[] {
  const lines: string[] = [];
  const searchableHtml = html.replace(/&nbsp;|&#160;|&#8239;|&#x[aA]0;|&#x202[fF];|\u00a0|\u202f/g, " ");
  for (const p of patterns) {
    const rx = new RegExp(p.regex.source, p.regex.flags.includes("g") ? p.regex.flags : p.regex.flags + "g");
    const matches = [...searchableHtml.matchAll(rx)];
    lines.push(`\nBoundary probe [${p.label}]: ${matches.length} raw HTML matches (entities normalized to space)`);
    for (const m of matches.slice(0, 15)) {
      const idx = m.index ?? 0;
      const snippet = html.slice(Math.max(0, idx - 120), Math.min(html.length, idx + m[0].length + 220));
      const stripped = snippet.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
      lines.push(`  @htmlChar=${idx} | match=${JSON.stringify(m[0])} | stripped=${JSON.stringify(stripped)}`);
    }
  }
  return lines;
}

async function main(): Promise<void> {
  const out: string[] = [];
  out.push("REDLINEVM PHASE 1 INSPECTION REPORT");
  out.push(`Generated UTC: ${new Date().toISOString()}`);
  out.push(`Node version: ${process.version}`);

  let manifest: Manifest | undefined;
  try {
    const manifestRaw = await readFile(path.join(ROOT_DIR, "filings/manifest.json"), "utf8");
    manifest = JSON.parse(manifestRaw) as Manifest;
    out.push(`Manifest fetchedAtUtc: ${manifest.fetchedAtUtc}`);
    out.push(`Manifest User-Agent: ${manifest.userAgent}`);
  } catch {
    out.push("Manifest: (not found)");
  }

  const paths = {
    itt_base: "filings/itt/base_20260218.htm",
    itt_amendment1: "filings/itt/amendment1_20261203.htm",
    autodesk_amendment1: "filings/autodesk/amendment1_redline_20260615.htm",
    viskase_amendment7: "filings/viskase/amendment7_oracle_20260416.htm",
  } as const;

  const buffers: Record<string, Buffer> = {};
  const decodedHtml: Record<string, string> = {};
  const audits: Record<string, HtmlAudit> = {};

  for (const [docId, relPath] of Object.entries(paths)) {
    const buf = await readFile(path.join(ROOT_DIR, relPath));
    buffers[docId] = buf;
    const info = inspectHeaderAndEncoding(docId, buf, manifest?.filings[docId]);
    out.push(...info.lines);
    decodedHtml[docId] = info.html;

    const audit = auditHtml(info.html);
    audits[docId] = audit;

    // Also run normalizeCanonical sanity check on first 2KB of fusedText
    const normSample = normalizeCanonical(audit.fusedText.slice(0, 2000));
    out.push(`normalizeCanonical() sample len=${normSample.length}, first 200 chars: ${JSON.stringify(normSample.slice(0, 200))}`);
  }

  // ---------------------------------------------------------------------------
  // 1. AUTODESK DEEP INSPECTION
  // ---------------------------------------------------------------------------
  out.push("\n\n################################################################################");
  out.push("SECTION 1: AUTODESK AMENDMENT NO. 1 (REDLINE HTML)");
  out.push("################################################################################");
  const adskHtml = decodedHtml["autodesk_amendment1"]!;
  const adskAudit = audits["autodesk_amendment1"]!;
  out.push(...formatAuditSummary("autodesk_amendment1", adskAudit));

  out.push("\n--- Autodesk: ALL matches of 1,500,000,000 ---");
  out.push(...findRawMatches(adskHtml, /1,500,000,000/g, "1,500,000,000", 50, 260, 420));

  out.push("\n--- Autodesk: Fused plain-text check for 1,500,000,000 & 2,000,000,000 ---");
  out.push(...findFusedMatches(adskAudit.fusedText, adskAudit.fusedMap, /1,500,000,000|2,000,000,000/g, "1.5B/2.0B", 40));

  out.push("\n--- Autodesk: Immaterial Subsidiary (raw HTML + fused text) ---");
  out.push(...findBlockMatches(adskAudit.fusedBlocks, adskHtml, /Immaterial Subsidiary/i, "Immaterial Subsidiary", 25, 3500, true));

  out.push("\n--- Autodesk: Immaterial Subsidiary exact fused-text snippet for LLM hook test ---");
  out.push(...findFusedMatches(adskAudit.fusedText, adskAudit.fusedMap, /Immaterial\s+Subsidiary["\u201d]?\s+means\b/i, "Immaterial Subsidiary def", 10, 20, 220));

  out.push("\n--- Autodesk: Facility Fee & Section 2.03 / 2.12 / actual/360 / rating tiers ---");
  out.push(...findBlockMatches(adskAudit.fusedBlocks, adskHtml, /Facility Fee|0\.050%|0\.125%|0\.05%|0\.125|actual\/360|360-day|year of 360 days|Applicable Percentage/i, "Facility Fee / 360 / Pricing", 35, 1800, true));
  out.push(...findFusedMatches(adskAudit.fusedText, adskAudit.fusedMap, /Section\s+2\.03|Section\s+2\.12/gi, "Sec 2.03/2.12", 25, 100, 300));
  out.push(...findFusedMatches(adskAudit.fusedText, adskAudit.fusedMap, /Applicable Percentage|Level\s+[1-5]/gi, "Pricing Grid Levels", 30, 60, 200));

  out.push("\n--- Autodesk: Bare color:blue / color:red / line-through double / td double anomalies ---");
  out.push(...findRawMatches(adskHtml, /text-decoration:\s*line-through\s+double|text-decoration:\s*underline\s+double\s+blue|text-decoration-color:\s*(?:red|blue)|border-bottom-style:\s*double/gi, "Adsk style anomalies", 20, 120, 180));
  out.push(...findRawMatches(adskHtml, /<td[^>]*text-decoration-style:\s*double[^>]*>/gi, "Adsk td double", 10, 80, 180));
  out.push(...findRawMatches(adskHtml, /<font[^>]*color:\s*blue[^>]*>(?:i|\))<\/font>/gi, "Adsk bare blue", 10, 120, 140));
  out.push(...findRawMatches(adskHtml, /<p[^>]*color:\s*red[^>]*>[\s\S]{0,160}<\/p>/gi, "Adsk p red", 10, 40, 220));

  out.push("\n--- Autodesk: Certain Funds & 1,000,000,000 ---");
  out.push(...findBlockMatches(adskAudit.fusedBlocks, adskHtml, /Certain Funds|1,000,000,000/i, "Certain Funds / 1B", 25, 2200, true));

  out.push("\n--- Autodesk: Sample fused TOC rows / consecutive digit artifacts (like 1821) ---");
  out.push(...findFusedMatches(adskAudit.fusedText, adskAudit.fusedMap, /\b(1821|2021|1922|2123|\d{4})\b(?=[^\n]{0,80}(?:Section|ARTICLE|Exhibit))/g, "TOC fused nums", 15, 80, 80));
  out.push(...findBlockMatches(adskAudit.fusedBlocks, adskHtml, /SECTION\s+2\.0[1-9].*\d{3,4}$/i, "TOC block w/ fused page", 10, 1200, true));

  // ---------------------------------------------------------------------------
  // 2. VISKASE DEEP INSPECTION
  // ---------------------------------------------------------------------------
  out.push("\n\n################################################################################");
  out.push("SECTION 2: VISKASE SEVENTH AMENDMENT (ORACLE: EXHIBIT A-1 vs A-2)");
  out.push("################################################################################");
  const viskHtml = decodedHtml["viskase_amendment7"]!;
  const viskAudit = audits["viskase_amendment7"]!;
  out.push(...formatAuditSummary("viskase_amendment7 (full file)", viskAudit));

  out.push("\n--- Viskase: Exhibit A-1 / A-2 / B / C / Schedule Boundaries ---");
  out.push(
    ...findIndexBoundaries(viskHtml, [
      { label: "Exhibit A-1", regex: /Exhibit\s+A-1/gi },
      { label: "Exhibit A-2", regex: /Exhibit\s+A-2/gi },
      { label: "Exhibit B", regex: /Exhibit\s+B\b/gi },
      { label: "Exhibit C", regex: /Exhibit\s+C\b/gi },
      { label: "Exhibit D", regex: /Exhibit\s+D\b/gi },
      { label: "TABLE OF CONTENTS", regex: /TABLE OF CONTENTS/gi },
      { label: "SCHEDULES", regex: /\bSCHEDULES\b/g },
    ]),
  );

  // Split Viskase by Exhibit A-1 vs Exhibit A-2 headings (handling &nbsp;)
  const viskNormHtml = viskHtml.replace(/&nbsp;|&#160;|&#8239;|\u00a0|\u202f/g, " ");
  const a1Matches = [...viskNormHtml.matchAll(/Exhibit\s+A-1/gi)];
  const a2Matches = [...viskNormHtml.matchAll(/Exhibit\s+A-2/gi)];
  out.push(`\n--- Viskase: Exhibit A-1 (${a1Matches.length}) / Exhibit A-2 (${a2Matches.length}) exact positions ---`);
  for (const m of a1Matches) {
    out.push(`  A-1 @htmlChar=${m.index} raw=${JSON.stringify(shorten(viskHtml.slice(Math.max(0, (m.index ?? 0) - 80), (m.index ?? 0) + 180), 220))}`);
  }
  for (const m of a2Matches) {
    out.push(`  A-2 @htmlChar=${m.index} raw=${JSON.stringify(shorten(viskHtml.slice(Math.max(0, (m.index ?? 0) - 80), (m.index ?? 0) + 180), 220))}`);
  }
  if (a1Matches.length > 0 && a2Matches.length > 0) {
    // Pick the attached exhibit headings (after the cover/amendment body)
    const lastA1 = a1Matches[a1Matches.length - 1]!.index ?? 0;
    const lastA2 = a2Matches[a2Matches.length - 1]!.index ?? 0;
    if (lastA2 > lastA1) {
      out.push(`\n--- Viskase Sub-Audit: Approx Exhibit A-1 region [${lastA1}..${lastA2}) (${lastA2 - lastA1} chars) ---`);
      const subA1 = auditHtml(viskHtml.slice(lastA1, lastA2));
      out.push(...formatAuditSummary("viskase_A1_slice", subA1));

      out.push(`\n--- Viskase Sub-Audit: Approx Exhibit A-2 region [${lastA2}..${viskHtml.length}) (${viskHtml.length - lastA2} chars) ---`);
      const subA2 = auditHtml(viskHtml.slice(lastA2));
      out.push(...formatAuditSummary("viskase_A2_slice", subA2));
    }
  }
  out.push("\n--- Viskase: Bare color:red / color:blue anomalies ---");
  out.push(...findRawMatches(viskHtml, /text-decoration:\s*underline\s+double;\s*color:\s*red/gi, "Visk double-ul red", 10, 120, 180));
  out.push(...findRawMatches(viskHtml, /<td[^>]*border-bottom:[^>]*double[^>]*>/gi, "Visk td double border", 6, 80, 180));

  // ---------------------------------------------------------------------------
  // 3. ITT BASE AGREEMENT (TAG-STRIPPED SEARCH + REDLINE CHECK)
  // ---------------------------------------------------------------------------
  out.push("\n\n################################################################################");
  out.push("SECTION 3: ITT INC. BASE CREDIT AGREEMENT (FEB 18, 2026)");
  out.push("################################################################################");
  const ittBaseHtml = decodedHtml["itt_base"]!;
  const ittBaseAudit = audits["itt_base"]!;
  out.push(...formatAuditSummary("itt_base (redline check)", ittBaseAudit));
  if (manifest?.filings["itt_base"]?.allIndexRows) {
    out.push("\n--- ITT Base Index Table Rows (for discovery audit) ---");
    for (const r of manifest.filings["itt_base"].allIndexRows) {
      out.push(`  seq=${r.seq} | type=${r.type} | doc=${r.document} | size=${r.size} | desc=${r.description}`);
    }
  }
  out.push("\n--- ITT Base: Key terms (2,875,000,000 / 2,375,000,000 / 500,000,000 / 2,790,000,000 / March 2, 2028 / Maturity Date / Voluntary Prepayment) ---");
  out.push(...findFusedMatches(ittBaseAudit.fusedText, ittBaseAudit.fusedMap, /2,875,000,000|2,375,000,000|2,790,000,000|March 2, 2028|“Maturity Date”\s+means|Target Note Redemption Commitments of all/gi, "ITT Base Amount/Date", 25, 100, 220));
  out.push(...findFusedMatches(ittBaseAudit.fusedText, ittBaseAudit.fusedMap, /2\.05\s+Prepayments\.?/gi, "ITT Base Sec 2.05", 10, 40, 1800));
  out.push(...findBlockMatches(ittBaseAudit.fusedBlocks, ittBaseHtml, /voluntary prepayment|optional prepayment|prepayment of loans|prepayments\./i, "ITT Base Prepayment", 20, 800, false));

  // ---------------------------------------------------------------------------
  // 4. ITT AMENDMENT NO. 1 (TAG-STRIPPED SEARCH + EXHIBIT A + REDLINE CHECK)
  // ---------------------------------------------------------------------------
  out.push("\n\n################################################################################");
  out.push("SECTION 4: ITT INC. AMENDMENT NO. 1 (DEC 3, 2026)");
  out.push("################################################################################");
  const ittAmHtml = decodedHtml["itt_amendment1"]!;
  const ittAmAudit = audits["itt_amendment1"]!;
  out.push(...formatAuditSummary("itt_amendment1 (redline check)", ittAmAudit));
  if (manifest?.filings["itt_amendment1"]?.allIndexRows) {
    const rows = manifest.filings["itt_amendment1"].allIndexRows;
    const nonGraphic = rows.filter((r) => r.type.toUpperCase() !== "GRAPHIC");
    const graphic = rows.filter((r) => r.type.toUpperCase() === "GRAPHIC");
    out.push(`\n--- ITT Amendment No. 1 Index Table Rows (total=${rows.length}, non-GRAPHIC=${nonGraphic.length}, GRAPHIC=${graphic.length}) ---`);
    for (const r of nonGraphic) {
      out.push(`  seq=${r.seq} | type=${r.type} | doc=${r.document} | size=${r.size} | desc=${r.description}`);
    }
    if (graphic.length > 0) {
      out.push(`  GRAPHIC rows: first=${graphic[0]?.document} (seq=${graphic[0]?.seq}) .. last=${graphic[graphic.length - 1]?.document} (seq=${graphic[graphic.length - 1]?.seq})`);
    }
  }
  out.push("\n--- ITT Amendment No. 1: Exhibit A boundary ---");
  out.push(...findIndexBoundaries(ittAmHtml, [{ label: "Exhibit A", regex: /Exhibit\s+A\b/gi }]));

  out.push("\n--- ITT Amendment No. 1: Principal & Tranche Amounts / Maturity Dates ---");
  out.push(
    ...findFusedMatches(
      ittAmAudit.fusedText,
      ittAmAudit.fusedMap,
      /2,790,000,000|2,570,000,000|220,000,000|July 30, 2030|March 2, 2028/gi,
      "ITT Am1 Amounts/Dates",
      40,
      100,
      260,
    ),
  );

  out.push("\n--- ITT Amendment No. 1: Jan 8, 2027 Election Cutoff & Irrevocable Notice ---");
  out.push(
    ...findFusedMatches(
      ittAmAudit.fusedText,
      ittAmAudit.fusedMap,
      /January 8, 2027|2:00\s*p\.m\.|irrevocable|Extension Request|Extended Term Loan|Non-Extended Term Loan/gi,
      "ITT Am1 Election/Classes",
      40,
      120,
      300,
    ),
  );

  out.push("\n--- ITT Amendment No. 1: Full Verbatim Text of Section 2.01(d) and Section 2.05(a) ---");
  out.push(...findFusedMatches(ittAmAudit.fusedText, ittAmAudit.fusedMap, /Maturity Extension Election Deadline/gi, "ITT Am1 Sec 2.01(d)", 5, 450, 1600));
  out.push(...findFusedMatches(ittAmAudit.fusedText, ittAmAudit.fusedMap, /2\.05\s+Prepayments\./gi, "ITT Am1 Sec 2.05(a)", 5, 40, 2600));
  out.push(...findFusedMatches(ittAmAudit.fusedText, ittAmAudit.fusedMap, /2,875,000,000|2,570,000,000|2,790,000,000|AMENDMENT NO\. 1 TO CREDIT AGREEMENT/gi, "ITT Am1 Cover/Totals", 10, 120, 280));
  out.push(
    ...findBlockMatches(
      ittAmAudit.fusedBlocks,
      ittAmHtml,
      /separate\s+class|voluntary\s+prepayment|optional\s+prepayment|prepay|prepayment|application\s+of\s+prepayment/i,
      "ITT Am1 Prepay/Classes",
      40,
      1000,
      false,
    ),
  );

  const reportPath = path.join(ROOT_DIR, "artifacts/inspect_report.txt");
  await mkdir(path.dirname(reportPath), { recursive: true });
  await writeFile(reportPath, out.join("\n") + "\n", "utf8");
  console.log(`Wrote ${reportPath} (${out.length} lines, ${Buffer.byteLength(out.join("\n"), "utf8")} bytes)`);
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
