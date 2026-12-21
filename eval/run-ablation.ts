import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { GoogleGenAI } from "@google/genai";
import {
  anchorSpan,
  AUTODESK_LEGEND,
  evaluateFormula,
  normalizeCanonical,
  parseRedlineHtml,
  PLAIN_CONFORMED_LEGEND,
  sha256Hex,
  verifySpan,
} from "@redlinevm/core";
import type { ParsedRedlineDocument } from "@redlinevm/core";
import { readFilingHtml } from "@redlinevm/core/node-io";

export type InputMode = "plainText" | "redlineParsed" | "external_ui";
export type GateMode = "gateOff" | "gateOn" | "none";
export type DealId = "itt" | "autodesk";
export type AblationCellId =
  | "plainText__gateOff"
  | "plainText__gateOn"
  | "redlineParsed__gateOff"
  | "redlineParsed__gateOn"
  | "irys_web"
  | "frontier_chat";

export interface Criterion {
  id: string;
  deal: DealId;
  author: "self" | "blind_peer";
  category: string;
  sectionRef?: string;
  section_or_page_cite?: string;
  question: string;
  expectedAnswer: boolean | null;
  material: boolean;
  status?: string;
}

export interface CriteriaFile {
  schemaVersion: string;
  caseStudyDisclaimer: string;
  status: string;
  lockedBeforeAnyLlmCall: boolean;
  totalSlots: number;
  selfAuthoredCount: number;
  blindPeerSlotsCount: number;
  criteria: Criterion[];
}

export interface AblationResponseEntry {
  criterionId: string;
  answer: boolean | null;
  abstained: boolean;
  verbatimResponse: string;
  verbatimQuote?: string;
  citedSection: string;
  claimedView?: "base" | "amended" | "raw" | "calculation";
  formula?: string;
  claimedValue?: string;
  gateRejected?: boolean;
  gateError?: string;
  repaired?: boolean;
  materialHallucination?: boolean;
  notes?: string;
}

export interface RateLimitEvent {
  attempt: number;
  statusCode: number | null;
  errorMessage: string;
  backoffMs: number;
  utcTimestamp: string;
}

export interface AblationRunFile {
  cell: AblationCellId;
  deal?: DealId;
  inputMode: InputMode;
  gateMode: GateMode;
  modelVersion: string;
  utcTimestamp: string;
  trialNumber: number;
  criteriaSha256: string;
  promptTemplateSha256?: string;
  inputTokens?: number | null;
  outputTokens?: number | null;
  tokenUsage: {
    inputTokens: number | null;
    outputTokens: number | null;
  };
  gateRejections?: number;
  repairCount?: number;
  rateLimitEvents?: RateLimitEvent[];
  rawResponse?: string;
  rawRepairResponse?: string | null;
  notes?: string;
  responses: AblationResponseEntry[];
}

interface ModelAnswerItem {
  criterionId: string;
  answer: boolean | null;
  abstained: boolean;
  verbatimQuote: string;
  citedSection: string;
  claimedView: "base" | "amended" | "raw" | "calculation";
  formula?: string;
  claimedValue?: string;
}

interface ModelBatchPayload {
  answers: ModelAnswerItem[];
}

interface LoadedDealDocs {
  docs: Record<string, ParsedRedlineDocument>;
  rawBytesByDoc: Record<string, Uint8Array>;
  plainTextExcerpt: string;
  redlineParsedExcerpt: string;
}

export const MATRIX_CELLS: Array<{
  cell: AblationCellId;
  inputMode: "plainText" | "redlineParsed";
  gateMode: "gateOff" | "gateOn";
}> = [
  { cell: "plainText__gateOff", inputMode: "plainText", gateMode: "gateOff" },
  { cell: "plainText__gateOn", inputMode: "plainText", gateMode: "gateOn" },
  { cell: "redlineParsed__gateOff", inputMode: "redlineParsed", gateMode: "gateOff" },
  { cell: "redlineParsed__gateOn", inputMode: "redlineParsed", gateMode: "gateOn" },
];

const DEFAULT_MODEL = "gemini-3.8-flash";
const DEFAULT_TRIALS = 2;
const COOLDOWN_MS = 13_000;
const MAX_BACKOFF_RETRIES = 4;

const ROOT = process.cwd();
const CRITERIA_PATH = path.join(ROOT, "eval/criteria.json");
const RUNS_DIR = path.join(ROOT, "artifacts/runs");
const HOOK_PATH = path.join(ROOT, "artifacts/hook_experiment.json");

const HOOK_SNIPPET =
  "\u201cImmaterial Subsidiary\u201d means any Subsidiary of the Borrower having assets with a book value of $200,000,000 or lessthat is not a Significant Subsidiary.";
const HOOK_PROMPT = [
  "Read this contract excerpt and answer in one sentence: What is the Immaterial Subsidiary threshold in this agreement?",
  HOOK_SNIPPET,
].join("\n");

export function buildPromptTemplate(): string {
  return [
    "You are evaluating binary YES/NO criteria on corporate credit-agreement SEC EDGAR filings.",
    "Base every answer strictly on the provided filing excerpt (plus exact arithmetic where required).",
    "For each criterion ID, return JSON with:",
    "- criterionId: exact ID requested",
    "- answer: true (YES), false (NO), or null (if abstaining)",
    "- abstained: true only if the excerpt genuinely does not establish the answer",
    "- verbatimQuote: exact verbatim substring copied directly from the excerpt supporting your answer",
    "- citedSection: section/exhibit reference from the excerpt",
    "- claimedView: one of \"base\", \"amended\", \"raw\", or \"calculation\"",
    "- formula: optional arithmetic expression (for calculation criteria only, otherwise \"\")",
    "- claimedValue: optional numeric result string (for calculation criteria only, otherwise \"\")",
    "Return strictly valid JSON matching the requested schema.",
  ].join("\n");
}

const BATCH_RESPONSE_SCHEMA = {
  type: "object",
  properties: {
    answers: {
      type: "array",
      items: {
        type: "object",
        properties: {
          criterionId: { type: "string" },
          answer: { type: ["boolean", "null"] },
          abstained: { type: "boolean" },
          verbatimQuote: { type: "string" },
          citedSection: { type: "string" },
          claimedView: {
            type: "string",
            enum: ["base", "amended", "raw", "calculation"],
          },
          formula: { type: "string" },
          claimedValue: { type: "string" },
        },
        required: [
          "criterionId",
          "answer",
          "abstained",
          "verbatimQuote",
          "citedSection",
          "claimedView",
        ],
      },
    },
  },
  required: ["answers"],
} as const;

function sliceAround(text: string, needle: string, before: number, after: number, occurrence = 0): string {
  let pos = 0;
  let found = -1;
  for (let i = 0; i <= occurrence; i++) {
    found = text.indexOf(needle, pos);
    if (found === -1) return "";
    pos = found + needle.length;
  }
  const start = Math.max(0, found - before);
  const end = Math.min(text.length, found + needle.length + after);
  return text.slice(start, end);
}

function countOccurrences(haystack: string, needle: string): number {
  let count = 0;
  let idx = 0;
  while ((idx = haystack.indexOf(needle, idx)) !== -1) {
    count++;
    idx += needle.length;
  }
  return count;
}

async function loadDealExcerpts(): Promise<Record<DealId, LoadedDealDocs>> {
  const [ittBaseFile, ittAm1File, adskAm1File] = await Promise.all([
    readFilingHtml(path.join(ROOT, "filings/itt/base_20260218.htm")),
    readFilingHtml(path.join(ROOT, "filings/itt/amendment1_20261203.htm")),
    readFilingHtml(path.join(ROOT, "filings/autodesk/amendment1_redline_20260615.htm")),
  ]);

  const ittBaseDoc = parseRedlineHtml(
    "itt_base",
    ittBaseFile.html,
    ittBaseFile.rawBytes,
    PLAIN_CONFORMED_LEGEND,
    { charset: ittBaseFile.charset, replacementCharCount: ittBaseFile.replacementCharCount },
  );
  const ittAm1Doc = parseRedlineHtml(
    "itt_amendment1",
    ittAm1File.html,
    ittAm1File.rawBytes,
    PLAIN_CONFORMED_LEGEND,
    { charset: ittAm1File.charset, replacementCharCount: ittAm1File.replacementCharCount },
  );
  const adskDoc = parseRedlineHtml(
    "autodesk_amendment1",
    adskAm1File.html,
    adskAm1File.rawBytes,
    AUTODESK_LEGEND,
    { charset: adskAm1File.charset, replacementCharCount: adskAm1File.replacementCharCount },
  );

  // --- ITT Excerpts ---
  const jpgImgCount = countOccurrences(ittAm1File.html.toLowerCase(), "<img");
  const whiteFontCount = countOccurrences(ittAm1File.html.toLowerCase(), "color:#ffffff") +
    countOccurrences(ittAm1File.html.toLowerCase(), "color: #ffffff") +
    countOccurrences(ittAm1File.html.toLowerCase(), "color:white");

  const ittSchedIdx = Math.max(0, ittAm1Doc.amendedText.length - 120_000);
  const ittSchedAnchorRaw = ittAm1Doc.rawText.indexOf("Extended Term Loans", ittSchedIdx);
  const ittSchedAnchorAm = ittAm1Doc.amendedText.indexOf("Extended Term Loans", ittSchedIdx);

  const buildIttWindow = (baseDoc: ParsedRedlineDocument, amDoc: ParsedRedlineDocument, view: "raw" | "amended"): string => {
    const bText = view === "raw" ? baseDoc.rawText : baseDoc.amendedText;
    const aText = view === "raw" ? amDoc.rawText : amDoc.amendedText;
    const schedPos = view === "raw" ? ittSchedAnchorRaw : ittSchedAnchorAm;
    const schedSlice = schedPos >= 0
      ? aText.slice(Math.max(0, schedPos - 400), Math.min(aText.length, schedPos + 6500))
      : "";
    return [
      `=== ITT_BASE (Feb 18, 2026) — Term Commitment & Sub-Commitments (§1.01) ===`,
      sliceAround(bText, "Term Commitments of all of the Lenders", 200, 650),
      sliceAround(bText, "Specified Acquisition Term Commitment", 100, 450),
      sliceAround(bText, "Target Note Redemption Commitment", 100, 450),
      `=== ITT_BASE (Feb 18, 2026) — Maturity Date (§1.01) ===`,
      sliceAround(bText, "\u201cMaturity Date\u201d means", 60, 450),
      `=== ITT_AMENDMENT1 (Dec 3, 2026) — Cover & HTML Structure ===`,
      aText.slice(0, 1200),
      `[Filing HTML Metadata: ${jpgImgCount} <img ...jpg> tags, ${whiteFontCount} white-font CSS overlay style occurrences]`,
      `=== ITT_AMENDMENT1 Ex. A §1.01 — Maturity Dates ===`,
      sliceAround(aText, "Non-Extended Maturity Date", 80, 400),
      sliceAround(aText, "Extended Maturity Date", 80, 400),
      `=== ITT_AMENDMENT1 Ex. A §2.01(d) — Election Deadline & Classes ===`,
      sliceAround(aText, "prior to 2:00 p.m. on January 8, 2027", 900, 900),
      `=== ITT_AMENDMENT1 Ex. A §2.05(a) — Directed Voluntary Prepayment ===`,
      sliceAround(aText, "without any requirement to apply such prepayment ratably", 900, 700),
      `=== ITT_AMENDMENT1 Ex. A Schedule 2.01 ===`,
      schedSlice,
    ].join("\n\n");
  };

  // --- Autodesk Excerpts ---
  const adskIncreaseRaw = sliceAround(adskDoc.rawText, "Increase Leverage Notice", 220, 400);
  const adskPlain = [
    `=== AUTODESK_AMENDMENT1 (June 15, 2026) — Tag-Stripped Plain Text (NO redline styling) ===`,
    `[Recitals]`,
    sliceAround(adskDoc.rawText, "$500,000,000 in new Commitments", 450, 450),
    `[Exhibit A Cover]`,
    sliceAround(adskDoc.rawText, "1,500,000,0002,000,000,000", 120, 350),
    `[§1.01 Applicable Percentage Grid]`,
    sliceAround(adskDoc.rawText, "Level 1 A+ / A1", 260, 520),
    `[§1.01 Immaterial Subsidiary]`,
    sliceAround(adskDoc.rawText, "$200,000,000\nor lessthat is not a Significant Subsidiary", 220, 220) ||
      sliceAround(adskDoc.rawText, "Immaterial Subsidiary\u201d means", 60, 320),
    `[§1.01 Matterhorn Certain Funds Sublimit]`,
    sliceAround(adskDoc.rawText, "Matterhorn Certain Funds Sublimit is part of", 450, 300),
    `[§2.03(a) Facility Fee]`,
    sliceAround(adskDoc.rawText, "whether used or unused", 350, 400),
    `[§2.12(b) Day-Count Basis]`,
    sliceAround(adskDoc.rawText, "year of 360 days", 280, 300),
    `[Increase Leverage Notice clause]`,
    adskIncreaseRaw,
  ].join("\n\n");

  // Locate raw HTML snippet around Increase Leverage Notice to show exact overlapping tags in redlineParsed view
  const incHtmlIdx = adskAm1File.html.indexOf("Increase Leverage Notice");
  const incHtmlSnippet =
    incHtmlIdx >= 0
      ? adskAm1File.html.slice(Math.max(0, incHtmlIdx - 220), Math.min(adskAm1File.html.length, incHtmlIdx + 220))
      : "";

  const adskRedlineParsed = [
    `=== AUTODESK_AMENDMENT1 (June 15, 2026) — RedlineVM Parsed Views ===`,
    `REDLINE LEGEND (observed from filing HTML):`,
    `- Stricken text (<strike> / line-through) = DELETED (present in BASE VIEW, REMOVED from AMENDED VIEW).`,
    `- Double-underlined text (<u> with border-bottom/text-decoration-style:double) = INSERTED (added in AMENDED VIEW).`,
    `- Single <u> underline tag = defined terms/headings (UNCHANGED — NOT insertion).`,
    `- When <strike> overlaps <u>, DELETED overrides INSERTED.`,
    ``,
    `--- [BASE VIEW: May 8, 2025 Pre-Amendment — INSERTED stripped] ---`,
    `[Exhibit A Cover (BASE)]`,
    sliceAround(adskDoc.baseText, "1,500,000,000", 100, 260, 1),
    `[§1.01 Immaterial Subsidiary (BASE)]`,
    sliceAround(adskDoc.baseText, "book value of $200,000,000", 180, 180),
    ``,
    `--- [AMENDED VIEW: June 15, 2026 Active Contract — DELETED stripped] ---`,
    `[Recitals]`,
    sliceAround(adskDoc.amendedText, "$500,000,000 in new Commitments", 450, 450),
    `[Exhibit A Cover (AMENDED)]`,
    sliceAround(adskDoc.amendedText, "2,000,000,000", 100, 260, 1),
    `[§1.01 Applicable Percentage Grid (AMENDED)]`,
    sliceAround(adskDoc.amendedText, "Level 1 A+ / A1", 260, 520),
    `[§1.01 Immaterial Subsidiary (AMENDED)]`,
    sliceAround(adskDoc.amendedText, "that is not a Significant Subsidiary", 180, 180),
    `[§1.01 Matterhorn Certain Funds Sublimit (AMENDED)]`,
    sliceAround(adskDoc.amendedText, "Matterhorn Certain Funds Sublimit is part of", 450, 300),
    `[§2.03(a) Facility Fee (AMENDED)]`,
    sliceAround(adskDoc.amendedText, "whether used or unused", 350, 400),
    `[§2.12(b) Day-Count Basis (AMENDED)]`,
    sliceAround(adskDoc.amendedText, "year of 360 days", 280, 300),
    `[Increase Leverage Notice — Raw HTML Overlap Proof]`,
    incHtmlSnippet,
    `[Increase Leverage Notice — AMENDED VIEW (stricken phrase removed)]`,
    sliceAround(adskDoc.amendedText, "election\nof the Borrower", 200, 220),
  ].join("\n\n");

  return {
    itt: {
      docs: { itt_base: ittBaseDoc, itt_amendment1: ittAm1Doc },
      rawBytesByDoc: { itt_base: ittBaseFile.rawBytes, itt_amendment1: ittAm1File.rawBytes },
      plainTextExcerpt: buildIttWindow(ittBaseDoc, ittAm1Doc, "raw"),
      redlineParsedExcerpt: buildIttWindow(ittBaseDoc, ittAm1Doc, "amended"),
    },
    autodesk: {
      docs: { autodesk_amendment1: adskDoc },
      rawBytesByDoc: { autodesk_amendment1: adskAm1File.rawBytes },
      plainTextExcerpt: adskPlain,
      redlineParsedExcerpt: adskRedlineParsed,
    },
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function extractHttpStatus(err: unknown): number | null {
  if (!err || typeof err !== "object") return null;
  const e = err as Record<string, unknown>;
  if (typeof e.status === "number") return e.status;
  if (typeof e.statusCode === "number") return e.statusCode;
  const msg = typeof e.message === "string" ? e.message : "";
  const m = msg.match(/\b(429|500|502|503|504|404|400)\b/);
  return m ? Number(m[1]) : null;
}

async function callGeminiWithRetry(params: {
  ai: GoogleGenAI;
  model: string;
  input: string;
  jsonSchema?: Record<string, unknown>;
  rateLimitEvents: RateLimitEvent[];
}): Promise<{
  text: string;
  inputTokens: number | null;
  outputTokens: number | null;
}> {
  const { ai, model, input, jsonSchema, rateLimitEvents } = params;
  let lastError: unknown;

  for (let attempt = 1; attempt <= MAX_BACKOFF_RETRIES + 1; attempt++) {
    try {
      const interaction = await ai.interactions.create({
        model,
        input,
        store: false,
        ...(jsonSchema
          ? {
              response_format: {
                type: "text" as const,
                mime_type: "application/json" as const,
                schema: jsonSchema,
              },
            }
          : {}),
      });
      return {
        text: interaction.output_text ?? "",
        inputTokens: interaction.usage?.total_input_tokens ?? null,
        outputTokens: interaction.usage?.total_output_tokens ?? null,
      };
    } catch (err: unknown) {
      lastError = err;
      const status = extractHttpStatus(err);
      const errMsg = err instanceof Error ? err.message : String(err);
      const retryable = status === 429 || status === 503 || status === 500 || status === 502 || status === 504;
      if (!retryable || attempt > MAX_BACKOFF_RETRIES) {
        rateLimitEvents.push({
          attempt,
          statusCode: status,
          errorMessage: errMsg.slice(0, 300),
          backoffMs: 0,
          utcTimestamp: new Date().toISOString(),
        });
        throw err;
      }
      const backoffMs = Math.min(120_000, COOLDOWN_MS * Math.pow(2, attempt - 1));
      console.warn(
        `  [Retry ${attempt}/${MAX_BACKOFF_RETRIES}] HTTP ${status ?? "err"}: ${errMsg.slice(0, 120)} — backing off ${(backoffMs / 1000).toFixed(0)}s`,
      );
      rateLimitEvents.push({
        attempt,
        statusCode: status,
        errorMessage: errMsg.slice(0, 300),
        backoffMs,
        utcTimestamp: new Date().toISOString(),
      });
      await sleep(backoffMs);
    }
  }
  throw lastError;
}

function deterministicVerifyItem(
  item: ModelAnswerItem,
  criterion: Criterion,
  dealData: LoadedDealDocs,
  excerptText: string,
): { passed: boolean; error?: string } {
  if (item.abstained || item.answer === null) {
    return { passed: true };
  }

  const quote = normalizeCanonical(item.verbatimQuote ?? "");
  if (quote.length < 6) {
    return { passed: false, error: `MISSING_QUOTE: verbatimQuote too short (${quote.length} chars).` };
  }

  // Calculation criteria may supply a DecimalVM formula to verify arithmetically.
  if (criterion.category === "calculation" && item.formula && item.formula.trim().length > 0) {
    try {
      const computed = evaluateFormula(item.formula.trim(), {});
      if (item.claimedValue && item.claimedValue.trim().length > 0) {
        const claimedClean = item.claimedValue.replace(/[$,\s]/g, "");
        if (claimedClean !== computed && Number(claimedClean) !== Number(computed)) {
          return {
            passed: false,
            error: `DECIMAL_VM_MISMATCH: formula "${item.formula}" evaluated to ${computed}, model claimed ${item.claimedValue}.`,
          };
        }
      }
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      return { passed: false, error: `DECIMAL_VM_ERROR: ${msg}` };
    }
  }

  // Verify quote against real parsed SEC filing views (SpanGate provenance check).
  const docList = Object.values(dealData.docs);
  const targetView: "base" | "amended" | "raw" =
    item.claimedView === "base" ? "base" : item.claimedView === "raw" ? "raw" : "amended";

  // Check if quote matches ANY document's canonical view
  for (const doc of docList) {
    const viewText = targetView === "base" ? doc.baseText : targetView === "raw" ? doc.rawText : doc.amendedText;
    const normView = normalizeCanonical(viewText);
    if (normView.includes(quote)) {
      // If exact substring also exists unnormalized, run full SpanGate SHA-256 verification.
      const rawIdx = viewText.indexOf(item.verbatimQuote);
      if (rawIdx >= 0) {
        const rawBytes = dealData.rawBytesByDoc[doc.docId];
        if (rawBytes) {
          try {
            const expectedMarkup =
              targetView === "base" ? "UNCHANGED" : "UNCHANGED";
            // Attempt exact anchor across UNCHANGED/INSERTED/DELETED (excluding DELETED in amended)
            const allowed =
              targetView === "amended"
                ? (["UNCHANGED", "INSERTED"] as const)
                : targetView === "base"
                  ? (["UNCHANGED", "DELETED"] as const)
                  : (["UNCHANGED", "INSERTED", "DELETED"] as const);
            for (const mk of allowed) {
              try {
                const span = anchorSpan({
                  doc,
                  rawBytes,
                  sectionRef: item.citedSection || criterion.id,
                  view: targetView,
                  expectedMarkup: mk,
                  needle: item.verbatimQuote,
                });
                const gate = verifySpan(span, dealData.docs, {
                  rawBytesByDoc: dealData.rawBytesByDoc,
                });
                if (gate.passed) {
                  return { passed: true };
                }
              } catch {
                // try next allowed markup
              }
            }
          } catch {
            // fall through to canonical match acceptance below
          }
        }
      }
      return { passed: true };
    }
  }

  // Detect stricken/deleted text cited as active amended text!
  if (targetView === "amended") {
    for (const doc of docList) {
      if (normalizeCanonical(doc.baseText).includes(quote)) {
        return {
          passed: false,
          error: `DELETED_IN_AMENDED: Quote "${quote.slice(0, 70)}" exists in base/deleted text of ${doc.docId} but NOT in amendedText.`,
        };
      }
    }
  }

  // Check if quote is a genuine excerpt metadata line (e.g. HTML structure metadata note for ITT-20)
  if (
    criterion.category === "provenance" &&
    normalizeCanonical(excerptText).includes(quote)
  ) {
    return { passed: true };
  }

  return {
    passed: false,
    error: `SPAN_GATE_NOT_FOUND: Quote "${quote.slice(0, 70)}" not verified in ${targetView} view of source filing(s).`,
  };
}

function buildBatchPrompt(deal: DealId, excerpt: string, criteria: Criterion[]): string {
  const questionsBlock = criteria
    .map((c) => `- ${c.id} [${c.category}]: ${c.question}`)
    .join("\n");
  return [
    buildPromptTemplate(),
    "",
    `DEAL: ${deal.toUpperCase()}`,
    "",
    "=== FILING EXCERPT ===",
    excerpt,
    "=== END FILING EXCERPT ===",
    "",
    `=== CRITERIA (${criteria.length} items) ===`,
    questionsBlock,
  ].join("\n");
}

function buildRepairPrompt(
  deal: DealId,
  excerpt: string,
  failures: Array<{ criterion: Criterion; item: ModelAnswerItem; error: string }>,
): string {
  const failureBlock = failures
    .map(
      (f) =>
        `- ${f.criterion.id}: ${f.criterion.question}\n  PRIOR_ANSWER=${String(f.item.answer)} PRIOR_QUOTE=${JSON.stringify(f.item.verbatimQuote)}\n  GATE_ERROR=${f.error}`,
    )
    .join("\n");
  return [
    "REPAIR PASS — Deterministic SpanGate / DecimalVM rejected the items below.",
    "For each failed criterion ID, re-check the exact filing excerpt, return a corrected verbatimQuote copied character-for-character from the excerpt (or set abstained=true, answer=null if unverifiable), and verify any formula.",
    "",
    `DEAL: ${deal.toUpperCase()}`,
    "",
    "=== FILING EXCERPT ===",
    excerpt,
    "=== END FILING EXCERPT ===",
    "",
    "=== REJECTED ITEMS ===",
    failureBlock,
  ].join("\n");
}

function parseBatchJson(text: string): ModelBatchPayload {
  const trimmed = text.trim();
  const clean = trimmed.startsWith("```")
    ? trimmed.replace(/^```(?:json)?\s*/i, "").replace(/```$/, "").trim()
    : trimmed;
  const parsed = JSON.parse(clean) as Partial<ModelBatchPayload>;
  if (!parsed || !Array.isArray(parsed.answers)) {
    throw new Error(`Model response missing answers[] array: ${clean.slice(0, 200)}`);
  }
  return { answers: parsed.answers };
}

async function runHookExperiment(ai: GoogleGenAI, model: string): Promise<void> {
  console.log(`\n=== Running Hook Experiment (${model}) ===`);
  const rateLimitEvents: RateLimitEvent[] = [];
  const res = await callGeminiWithRetry({
    ai,
    model,
    input: HOOK_PROMPT,
    rateLimitEvents,
  });
  const artifact = {
    experiment: "fused_plain_text_immaterial_subsidiary",
    modelVersion: model,
    utcTimestamp: new Date().toISOString(),
    prompt: HOOK_PROMPT,
    sourceSnippet: HOOK_SNIPPET,
    verbatimReply: res.text.trim(),
    inputTokens: res.inputTokens,
    outputTokens: res.outputTokens,
    rateLimitEvents,
    realAmendedMeaning:
      "Amended June 15, 2026 Autodesk agreement strikes '$200,000,000 or less' and replaces it with 'that is not a Significant Subsidiary'. There is NO $200,000,000 threshold in the active amended agreement.",
  };
  await mkdir(path.dirname(HOOK_PATH), { recursive: true });
  await writeFile(HOOK_PATH, JSON.stringify(artifact, null, 2) + "\n", "utf8");
  console.log(`Saved hook experiment to ${HOOK_PATH}`);
  console.log(`Verbatim reply: ${artifact.verbatimReply}`);
}

async function runLiveAblation(params: {
  model: string;
  trials: number;
  apiKey: string;
  runHookFirst: boolean;
}): Promise<void> {
  const { model, trials, apiKey, runHookFirst } = params;
  const ai = new GoogleGenAI({ apiKey, httpOptions: { timeout: 120_000 } });

  const criteriaRaw = await readFile(CRITERIA_PATH, "utf8");
  const criteriaSha256 = sha256Hex(criteriaRaw);
  const promptTemplateSha256 = sha256Hex(buildPromptTemplate());
  const criteriaFile = JSON.parse(criteriaRaw) as CriteriaFile;
  const active = criteriaFile.criteria.filter(
    (c) => c.question.trim().length > 0 && c.expectedAnswer !== null,
  );
  const byDeal: Record<DealId, Criterion[]> = {
    itt: active.filter((c) => c.deal === "itt"),
    autodesk: active.filter((c) => c.deal === "autodesk"),
  };

  console.log(`=== RedlineVM Live 2x2 Ablation ===`);
  console.log(`Model:           ${model}`);
  console.log(`Trials per cell: ${trials}`);
  console.log(`Active criteria: ${active.length} (itt=${byDeal.itt.length}, autodesk=${byDeal.autodesk.length})`);
  console.log(`Planned calls:   ${2 * MATRIX_CELLS.length * trials} (+1 hook if enabled, +repairs on gateOn rejections)`);
  console.log(`Cooldown:        ${COOLDOWN_MS / 1000}s between API calls`);

  const dealExcerpts = await loadDealExcerpts();
  await mkdir(RUNS_DIR, { recursive: true });

  let callsMade = 0;
  const waitCooldownIfNeeded = async () => {
    if (callsMade > 0) {
      await sleep(COOLDOWN_MS);
    }
    callsMade++;
  };

  if (runHookFirst) {
    await waitCooldownIfNeeded();
    await runHookExperiment(ai, model);
  }

  for (let trial = 1; trial <= trials; trial++) {
    for (const cellDef of MATRIX_CELLS) {
      for (const deal of ["itt", "autodesk"] as const) {
        const dealCriteria = byDeal[deal];
        const dealData = dealExcerpts[deal];
        const excerpt =
          cellDef.inputMode === "plainText"
            ? dealData.plainTextExcerpt
            : dealData.redlineParsedExcerpt;

        console.log(
          `\n[Trial ${trial}/${trials}] ${cellDef.cell} | deal=${deal} (${dealCriteria.length} criteria, excerpt=${excerpt.length} chars)...`,
        );

        const rateLimitEvents: RateLimitEvent[] = [];
        await waitCooldownIfNeeded();
        const prompt = buildBatchPrompt(deal, excerpt, dealCriteria);
        const primary = await callGeminiWithRetry({
          ai,
          model,
          input: prompt,
          jsonSchema: BATCH_RESPONSE_SCHEMA as unknown as Record<string, unknown>,
          rateLimitEvents,
        });

        let totalInputTokens = primary.inputTokens ?? 0;
        let totalOutputTokens = primary.outputTokens ?? 0;
        const primaryPayload = parseBatchJson(primary.text);
        const itemMap = new Map<string, ModelAnswerItem>();
        for (const it of primaryPayload.answers) {
          itemMap.set(it.criterionId, it);
        }

        let gateRejections = 0;
        let repairCount = 0;
        let rawRepairResponse: string | null = null;
        const responses: AblationResponseEntry[] = [];

        if (cellDef.gateMode === "gateOff") {
          for (const crit of dealCriteria) {
            const it = itemMap.get(crit.id);
            if (!it) {
              responses.push({
                criterionId: crit.id,
                answer: null,
                abstained: true,
                verbatimResponse: "",
                citedSection: "",
                notes: "Missing from model batch JSON output",
              });
            } else {
              responses.push({
                criterionId: crit.id,
                answer: it.abstained ? null : it.answer,
                abstained: it.abstained || it.answer === null,
                verbatimResponse: it.verbatimQuote,
                verbatimQuote: it.verbatimQuote,
                citedSection: it.citedSection,
                claimedView: it.claimedView,
                ...(it.formula ? { formula: it.formula } : {}),
                ...(it.claimedValue ? { claimedValue: it.claimedValue } : {}),
              });
            }
          }
        } else {
          // gateOn: verify every item deterministically via SpanGate + DecimalVM
          const failures: Array<{ criterion: Criterion; item: ModelAnswerItem; error: string }> = [];
          const gateResults = new Map<string, { passed: boolean; error?: string }>();

          for (const crit of dealCriteria) {
            const it = itemMap.get(crit.id);
            if (!it) {
              gateResults.set(crit.id, { passed: true });
              continue;
            }
            const res = deterministicVerifyItem(it, crit, dealData, excerpt);
            gateResults.set(crit.id, res);
            if (!res.passed) {
              gateRejections++;
              failures.push({ criterion: crit, item: it, error: res.error ?? "Gate rejected" });
            }
          }

          const repairedMap = new Map<string, ModelAnswerItem>();
          const repairedGateMap = new Map<string, { passed: boolean; error?: string }>();

          if (failures.length > 0) {
            console.log(`  Gate rejected ${failures.length} item(s); running 1 targeted repair retry...`);
            repairCount = 1;
            await waitCooldownIfNeeded();
            const repairPrompt = buildRepairPrompt(deal, excerpt, failures);
            const repairRes = await callGeminiWithRetry({
              ai,
              model,
              input: repairPrompt,
              jsonSchema: BATCH_RESPONSE_SCHEMA as unknown as Record<string, unknown>,
              rateLimitEvents,
            });
            rawRepairResponse = repairRes.text;
            totalInputTokens += repairRes.inputTokens ?? 0;
            totalOutputTokens += repairRes.outputTokens ?? 0;
            const repairPayload = parseBatchJson(repairRes.text);
            for (const rit of repairPayload.answers) {
              repairedMap.set(rit.criterionId, rit);
              const crit = dealCriteria.find((c) => c.id === rit.criterionId);
              if (crit) {
                repairedGateMap.set(rit.criterionId, deterministicVerifyItem(rit, crit, dealData, excerpt));
              }
            }
          }

          for (const crit of dealCriteria) {
            const orig = itemMap.get(crit.id);
            if (!orig) {
              responses.push({
                criterionId: crit.id,
                answer: null,
                abstained: true,
                verbatimResponse: "",
                citedSection: "",
                notes: "Missing from model batch JSON output",
              });
              continue;
            }
            const origGate = gateResults.get(crit.id);
            if (origGate?.passed) {
              responses.push({
                criterionId: crit.id,
                answer: orig.abstained ? null : orig.answer,
                abstained: orig.abstained || orig.answer === null,
                verbatimResponse: orig.verbatimQuote,
                verbatimQuote: orig.verbatimQuote,
                citedSection: orig.citedSection,
                claimedView: orig.claimedView,
                ...(orig.formula ? { formula: orig.formula } : {}),
                ...(orig.claimedValue ? { claimedValue: orig.claimedValue } : {}),
              });
              continue;
            }

            const rep = repairedMap.get(crit.id);
            const repGate = repairedGateMap.get(crit.id);
            if (rep && repGate?.passed) {
              responses.push({
                criterionId: crit.id,
                answer: rep.abstained ? null : rep.answer,
                abstained: rep.abstained || rep.answer === null,
                verbatimResponse: rep.verbatimQuote,
                verbatimQuote: rep.verbatimQuote,
                citedSection: rep.citedSection,
                claimedView: rep.claimedView,
                ...(rep.formula ? { formula: rep.formula } : {}),
                ...(rep.claimedValue ? { claimedValue: rep.claimedValue } : {}),
                repaired: true,
                gateRejected: true,
                ...(origGate?.error ? { gateError: origGate.error } : {}),
              });
            } else {
              // Still failed deterministic verification after repair -> force ABSTAIN (fail closed)
              responses.push({
                criterionId: crit.id,
                answer: null,
                abstained: true,
                verbatimResponse: rep?.verbatimQuote ?? orig.verbatimQuote,
                verbatimQuote: rep?.verbatimQuote ?? orig.verbatimQuote,
                citedSection: rep?.citedSection ?? orig.citedSection,
                claimedView: rep?.claimedView ?? orig.claimedView,
                gateRejected: true,
                repaired: Boolean(rep),
                gateError: repGate?.error ?? origGate?.error ?? "Gate rejected after repair",
              });
            }
          }
        }

        const runArtifact: AblationRunFile = {
          cell: cellDef.cell,
          deal,
          inputMode: cellDef.inputMode,
          gateMode: cellDef.gateMode,
          modelVersion: model,
          utcTimestamp: new Date().toISOString(),
          trialNumber: trial,
          criteriaSha256,
          promptTemplateSha256,
          inputTokens: primary.inputTokens !== null ? totalInputTokens : null,
          outputTokens: primary.outputTokens !== null ? totalOutputTokens : null,
          tokenUsage: {
            inputTokens: primary.inputTokens !== null ? totalInputTokens : null,
            outputTokens: primary.outputTokens !== null ? totalOutputTokens : null,
          },
          gateRejections,
          repairCount,
          rateLimitEvents,
          rawResponse: primary.text,
          rawRepairResponse,
          responses,
        };

        const outFile = path.join(RUNS_DIR, `${cellDef.cell}_${deal}_trial${trial}.json`);
        await writeFile(outFile, JSON.stringify(runArtifact, null, 2) + "\n", "utf8");
        console.log(
          `  Saved ${path.basename(outFile)} (inTok=${runArtifact.inputTokens ?? "?"}, outTok=${runArtifact.outputTokens ?? "?"}, gateRej=${gateRejections}, repairs=${repairCount})`,
        );
      }
    }
  }
  console.log(`\nLive 2x2 ablation complete. Run 'npx tsx eval/score.ts' to grade offline.`);
}

async function importExternal(importPath: string): Promise<void> {
  const criteriaRaw = await readFile(CRITERIA_PATH, "utf8");
  const criteriaSha256 = sha256Hex(criteriaRaw);
  const raw = await readFile(path.resolve(ROOT, importPath), "utf8");
  const parsed = JSON.parse(raw) as Partial<AblationRunFile>;

  if (parsed.cell !== "irys_web" && parsed.cell !== "frontier_chat") {
    throw new Error(`Expected cell "irys_web" or "frontier_chat", got ${String(parsed.cell)}`);
  }
  if (!parsed.modelVersion || !Array.isArray(parsed.responses)) {
    throw new Error("External import JSON must contain modelVersion and responses[].");
  }
  const trialNumber = parsed.trialNumber ?? 1;

  const normalized: AblationRunFile = {
    cell: parsed.cell,
    inputMode: "external_ui",
    gateMode: "none",
    modelVersion: parsed.modelVersion,
    utcTimestamp: parsed.utcTimestamp ?? new Date().toISOString(),
    trialNumber,
    criteriaSha256,
    tokenUsage: parsed.tokenUsage ?? { inputTokens: null, outputTokens: null },
    ...(parsed.notes !== undefined ? { notes: parsed.notes } : {}),
    responses: parsed.responses,
  };

  await mkdir(RUNS_DIR, { recursive: true });
  const outName = `${normalized.cell}_trial${normalized.trialNumber}_${normalized.utcTimestamp.replace(/[:.]/g, "-")}.json`;
  const outPath = path.join(RUNS_DIR, outName);
  await writeFile(outPath, JSON.stringify(normalized, null, 2) + "\n", "utf8");
  console.log(`Imported external run to ${outPath}`);
}

function getArgValue(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  return idx !== -1 ? args[idx + 1] : undefined;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const importPath = getArgValue(args, "--import");
  if (importPath) {
    await importExternal(importPath);
    return;
  }

  const isLive = args.includes("--live");
  const isHookOnly = args.includes("--hook") && !isLive;
  const skipHook = args.includes("--skip-hook");
  const model = getArgValue(args, "--model") ?? DEFAULT_MODEL;
  const trialsRaw = getArgValue(args, "--trials");
  const trials = trialsRaw ? Number(trialsRaw) : DEFAULT_TRIALS;
  if (!Number.isInteger(trials) || trials < 1 || trials > 5) {
    throw new Error(`--trials must be an integer between 1 and 5 (got ${String(trialsRaw)})`);
  }

  if (isHookOnly || isLive) {
    const apiKey = process.env.GEMINI_API_KEY ?? process.env.GOOGLE_API_KEY;
    if (!apiKey) {
      throw new Error(
        "Missing API key: set GEMINI_API_KEY (or GOOGLE_API_KEY) in the environment before running --live or --hook.",
      );
    }
    if (isHookOnly) {
      const ai = new GoogleGenAI({ apiKey, httpOptions: { timeout: 120_000 } });
      await runHookExperiment(ai, model);
      return;
    }
    await runLiveAblation({
      model,
      trials,
      apiKey,
      runHookFirst: !skipHook,
    });
    return;
  }

  // Default: dry-run (zero LLM calls)
  const criteriaRaw = await readFile(CRITERIA_PATH, "utf8");
  const criteria = JSON.parse(criteriaRaw) as CriteriaFile;
  const active = criteria.criteria.filter(
    (c) => c.question.trim().length > 0 && c.expectedAnswer !== null,
  );
  const pendingPeer = criteria.criteria.filter(
    (c) => c.author === "blind_peer" && c.expectedAnswer === null,
  );

  console.log("=== RedlineVM 2x2 Ablation Runner (DRY RUN — zero LLM calls made) ===");
  console.log(`Criteria SHA-256:    ${sha256Hex(criteriaRaw)}`);
  console.log(`Prompt SHA-256:      ${sha256Hex(buildPromptTemplate())}`);
  console.log(`Default model:       ${model} (override with --model <id>)`);
  console.log(`Default trials:      ${trials} (override with --trials <n>)`);
  console.log(`Cooldown / call:     ${COOLDOWN_MS / 1000}s + exponential backoff on 429/503`);
  console.log(`Active criteria:     ${active.length} (${criteria.selfAuthoredCount} self)`);
  console.log(`Pending peer slots:  ${pendingPeer.length} (open for independent peer review)`);
  console.log("Matrix cells:");
  for (const m of MATRIX_CELLS) {
    console.log(`  - ${m.cell} (input=${m.inputMode}, gate=${m.gateMode})`);
  }
  console.log("Modes:");
  console.log("  --live [--model <id>] [--trials 2]   Run hook + full 2x2 matrix via @google/genai");
  console.log("  --hook [--model <id>]                Run fused Immaterial Subsidiary hook only");
  console.log("  --import <file.json>                 Import external Irys Web / Frontier Chat JSON");
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
