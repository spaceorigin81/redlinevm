import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  AUTODESK_DEAL_ID,
  AUTODESK_LEGEND,
  buildAutodeskDealNodes,
  buildIttDealNodes,
  createInjectedDeletedSpanTrap,
  findOverlappingSegments,
  ITT_DEAL_ID,
  parseRedlineHtml,
  PLAIN_CONFORMED_LEGEND,
  sliceKey,
  type CompiledNode,
  type DocumentView,
  type ParsedRedlineDocument,
  type RedlineSegment,
} from "@redlinevm/core";
import { readFilingHtml } from "@redlinevm/core/node-io";
import { scoreAllRuns, type CellScoreSummary } from "../eval/score.js";

const ROOT = process.cwd();
const OUT_FILE = path.join(ROOT, "apps/studio/src/data/studio-bundle.ts");

interface CompactDocBuild {
  doc: ParsedRedlineDocument;
  rawSliceBase64: Record<string, string>;
  evidenceByNodeId: Record<string, string>;
  remappedNodes: CompiledNode[];
}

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

function buildCompactDocBundle(params: {
  sourceDoc: ParsedRedlineDocument;
  rawBytes: Uint8Array;
  nodes: CompiledNode[];
}): CompactDocBuild {
  const { sourceDoc, rawBytes, nodes } = params;
  const rawSliceBase64: Record<string, string> = {};
  const evidenceByNodeId: Record<string, string> = {};

  let rawText = "";
  let baseText = "";
  let amendedText = "";
  const segments: RedlineSegment[] = [];

  const remappedNodes: CompiledNode[] = nodes.map((node) => {
    const span = node.span;
    if (!span || span.docId !== sourceDoc.docId) {
      return node;
    }

    const lookupView: DocumentView =
      span.view === "amended" && span.expectedMarkup === "DELETED" ? "base" : span.view;
    const viewText = getViewText(sourceDoc, lookupView);
    const quote = viewText.slice(span.charStart, span.charEnd);
    const overlapping = findOverlappingSegments(
      sourceDoc,
      lookupView,
      span.charStart,
      span.charEnd,
    );
    const contentSegs = overlapping.filter((s) => s.htmlEvidence !== "block-boundary");
    const evidenceParts = [
      ...new Set(
        (contentSegs.length > 0 ? contentSegs : overlapping).map((s) => s.htmlEvidence),
      ),
    ];
    evidenceByNodeId[node.id] = evidenceParts.join(" | ");

    const key = sliceKey(span.docId, span.htmlByteStart, span.htmlByteEnd);
    const rawSlice = rawBytes.subarray(span.htmlByteStart, span.htmlByteEnd);
    rawSliceBase64[key] = Buffer.from(rawSlice).toString("base64");

    const rawStart = rawText.length;
    rawText += quote;
    const rawEnd = rawText.length;
    rawText += "\n";

    let remappedStart = rawStart;
    let remappedEnd = rawEnd;
    const seg: RedlineSegment = {
      text: quote,
      markup: span.expectedMarkup,
      rawStart,
      rawEnd,
      htmlByteStart: span.htmlByteStart,
      htmlByteEnd: span.htmlByteEnd,
      rawHtmlSpanSha256: span.rawHtmlSpanSha256,
      htmlEvidence: evidenceByNodeId[node.id] ?? "plain",
    };

    if (lookupView === "base") {
      const bStart = baseText.length;
      baseText += quote;
      const bEnd = baseText.length;
      baseText += "\n";
      seg.baseStart = bStart;
      seg.baseEnd = bEnd;
      remappedStart = bStart;
      remappedEnd = bEnd;
    } else if (lookupView === "amended") {
      const aStart = amendedText.length;
      amendedText += quote;
      const aEnd = amendedText.length;
      amendedText += "\n";
      seg.amendedStart = aStart;
      seg.amendedEnd = aEnd;
      remappedStart = aStart;
      remappedEnd = aEnd;
    }

    segments.push(seg);

    const isTrap = span.view === "amended" && span.expectedMarkup === "DELETED";
    return {
      ...node,
      span: {
        ...span,
        charStart: isTrap ? 0 : remappedStart,
        charEnd: isTrap ? Math.max(1, quote.length) : remappedEnd,
      },
    };
  });

  return {
    doc: {
      docId: sourceDoc.docId,
      legendId: sourceDoc.legendId,
      charset: sourceDoc.charset,
      replacementCharCount: sourceDoc.replacementCharCount,
      docSha256: sourceDoc.docSha256,
      rawText,
      baseText,
      amendedText,
      segments,
    },
    rawSliceBase64,
    evidenceByNodeId,
    remappedNodes,
  };
}

function extractBalancedSnippet(html: string, anchor: string, before: number, after: number, startFrom = 0): string {
  const idx = html.indexOf(anchor, startFrom);
  if (idx === -1) return "";
  const pStart = html.lastIndexOf("<P", idx);
  const start = pStart !== -1 && idx - pStart < before + 220 ? pStart : Math.max(0, idx - before);
  const pEnd = html.indexOf("</P>", idx);
  const end = pEnd !== -1 && pEnd - idx < after + 220 ? pEnd + 4 : Math.min(html.length, idx + after);
  return html.slice(start, end).trim();
}

async function main(): Promise<void> {
  const ittBaseFile = await readFilingHtml(path.join(ROOT, "filings/itt/base_20260218.htm"));
  const ittAm1File = await readFilingHtml(path.join(ROOT, "filings/itt/amendment1_20261203.htm"));
  const adskFile = await readFilingHtml(
    path.join(ROOT, "filings/autodesk/amendment1_redline_20260615.htm"),
  );
  const viskFile = await readFilingHtml(
    path.join(ROOT, "filings/viskase/amendment7_oracle_20260416.htm"),
  );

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
    adskFile.html,
    adskFile.rawBytes,
    AUTODESK_LEGEND,
    { charset: adskFile.charset, replacementCharCount: adskFile.replacementCharCount },
  );

  const ittNodesRaw = buildIttDealNodes({
    ittBaseDoc,
    ittBaseRawBytes: ittBaseFile.rawBytes,
    ittAmendment1Doc: ittAm1Doc,
    ittAmendment1RawBytes: ittAm1File.rawBytes,
  });

  const ittBaseCompact = buildCompactDocBundle({
    sourceDoc: ittBaseDoc,
    rawBytes: ittBaseFile.rawBytes,
    nodes: ittNodesRaw,
  });
  const ittAm1Compact = buildCompactDocBundle({
    sourceDoc: ittAm1Doc,
    rawBytes: ittAm1File.rawBytes,
    nodes: ittBaseCompact.remappedNodes,
  });

  const adskNodesRaw = buildAutodeskDealNodes({
    autodeskDoc: adskDoc,
    autodeskRawBytes: adskFile.rawBytes,
  });
  const adskTrapRaw = createInjectedDeletedSpanTrap(adskDoc, adskFile.rawBytes);
  const adskCompact = buildCompactDocBundle({
    sourceDoc: adskDoc,
    rawBytes: adskFile.rawBytes,
    nodes: [...adskNodesRaw, adskTrapRaw],
  });

  const adskNodes = adskCompact.remappedNodes.filter(
    (n) => n.id !== adskTrapRaw.id,
  );
  const adskTrapNode = adskCompact.remappedNodes.find(
    (n) => n.id === adskTrapRaw.id,
  )!;

  let autodeskOracle: {
    tokenMatchPct: number;
    redlineBasePrecisionPct: number;
    totalBaseTokens: number;
    matchedTokens: number;
    totalResidualHunks: number;
    residualCountsByCategory: Record<string, number>;
    cleanBaseEdgarIndexUrl: string;
    inlineBlueAudit: {
      bareBlueNonWhitespaceCount: number;
      redundantSameCharStrikeReplaceCount: number;
      genuineNewInsertionCount: number;
      unexplainedPresentInCleanBaseCount: number;
      note: string;
    };
  } | null = null;
  try {
    const rawAdsk = JSON.parse(
      await readFile(path.join(ROOT, "artifacts/autodesk_oracle_diff.json"), "utf8"),
    ) as {
      tokenMatchPct: number;
      redlineBasePrecisionPct: number;
      totalBaseTokens: number;
      matchedTokens: number;
      totalResidualHunks: number;
      residualCountsByCategory: Record<string, number>;
      cleanBaseFiling: { edgarIndexUrl: string };
      inlineBlueAudit: {
        bareBlueNonWhitespaceCount: number;
        redundantSameCharStrikeReplaceCount: number;
        genuineNewInsertionCount: number;
        unexplainedPresentInCleanBaseCount: number;
        note: string;
      };
    };
    autodeskOracle = {
      tokenMatchPct: rawAdsk.tokenMatchPct,
      redlineBasePrecisionPct: rawAdsk.redlineBasePrecisionPct,
      totalBaseTokens: rawAdsk.totalBaseTokens,
      matchedTokens: rawAdsk.matchedTokens,
      totalResidualHunks: rawAdsk.totalResidualHunks,
      residualCountsByCategory: rawAdsk.residualCountsByCategory,
      cleanBaseEdgarIndexUrl: rawAdsk.cleanBaseFiling.edgarIndexUrl,
      inlineBlueAudit: {
        bareBlueNonWhitespaceCount: rawAdsk.inlineBlueAudit.bareBlueNonWhitespaceCount,
        redundantSameCharStrikeReplaceCount:
          rawAdsk.inlineBlueAudit.redundantSameCharStrikeReplaceCount,
        genuineNewInsertionCount: rawAdsk.inlineBlueAudit.genuineNewInsertionCount,
        unexplainedPresentInCleanBaseCount:
          rawAdsk.inlineBlueAudit.unexplainedPresentInCleanBaseCount,
        note: rawAdsk.inlineBlueAudit.note,
      },
    };
  } catch {
    autodeskOracle = null;
  }

  interface ViskaseOracleSummary {
    oracleStatus: string;
    tokenDiffAvailable: boolean;
    explanation: string;
    fileSha256: string;
    fileByteLength: number;
    edgarIndexUrl: string;
    exhibitA1ParseStats: {
      totalSegments: number;
      deletedSegments: number;
      insertedSegments: number;
      unchangedSegments: number;
      partitionInvariantPassed: boolean;
    };
    observedResidualsAndAnomalies: Array<{ kind: string; detail: string }>;
  }
  let viskaseOracle: ViskaseOracleSummary | null = null;
  try {
    const rawOracle = JSON.parse(
      await readFile(path.join(ROOT, "artifacts/viskase_oracle_diff.json"), "utf8"),
    ) as ViskaseOracleSummary;
    viskaseOracle = {
      oracleStatus: rawOracle.oracleStatus,
      tokenDiffAvailable: rawOracle.tokenDiffAvailable,
      explanation: rawOracle.explanation,
      fileSha256: rawOracle.fileSha256,
      fileByteLength: rawOracle.fileByteLength,
      edgarIndexUrl: rawOracle.edgarIndexUrl,
      exhibitA1ParseStats: {
        totalSegments: rawOracle.exhibitA1ParseStats.totalSegments,
        deletedSegments: rawOracle.exhibitA1ParseStats.deletedSegments,
        insertedSegments: rawOracle.exhibitA1ParseStats.insertedSegments,
        unchangedSegments: rawOracle.exhibitA1ParseStats.unchangedSegments,
        partitionInvariantPassed: rawOracle.exhibitA1ParseStats.partitionInvariantPassed,
      },
      observedResidualsAndAnomalies: rawOracle.observedResidualsAndAnomalies,
    };
  } catch {
    viskaseOracle = null;
  }

  // Real scored ablation report directly from artifacts/runs/ via eval/score.ts
  const scoreReport = await scoreAllRuns();
  const ablationSummary = {
    runFilesFound: scoreReport.runFilesFound,
    activeCriteriaCount: scoreReport.activeCriteriaCount,
    pendingBlindPeerCount: scoreReport.pendingBlindPeerCount,
    caseStudyDisclaimer: scoreReport.caseStudyDisclaimer,
    message: scoreReport.message,
    cells: scoreReport.cells,
  };

  // Real hook experiment artifact from artifacts/hook_experiment.json
  let hookExperiment: {
    modelVersion: string;
    utcTimestamp: string;
    sourceSnippet: string;
    verbatimReply: string;
    realAmendedMeaning: string;
  } | null = null;
  try {
    const rawHook = JSON.parse(
      await readFile(path.join(ROOT, "artifacts/hook_experiment.json"), "utf8"),
    ) as {
      modelVersion: string;
      utcTimestamp: string;
      sourceSnippet: string;
      verbatimReply: string;
      realAmendedMeaning: string;
    };
    hookExperiment = {
      modelVersion: rawHook.modelVersion,
      utcTimestamp: rawHook.utcTimestamp,
      sourceSnippet: rawHook.sourceSnippet,
      verbatimReply: rawHook.verbatimReply,
      realAmendedMeaning: rawHook.realAmendedMeaning,
    };
  } catch {
    hookExperiment = null;
  }

  // 3 real raw SEC EDGAR redline HTML presets for Live Paste Redline Sandbox
  const adskCoverStart = Math.max(0, adskFile.html.indexOf("A to Amendment"));
  const sandboxPresets = [
    {
      id: "autodesk_cover",
      label: "Autodesk Cover ($1.5B → $2.0B)",
      legendId: "autodesk" as const,
      sourceRef: "autodesk/amendment1_redline_20260615.htm · Exhibit A Cover",
      html: extractBalancedSnippet(adskFile.html, "1,500,000,000", 200, 350, adskCoverStart),
    },
    {
      id: "autodesk_immaterial",
      label: "Autodesk Immaterial Subsidiary",
      legendId: "autodesk" as const,
      sourceRef: "autodesk/amendment1_redline_20260615.htm · §1.01",
      html: extractBalancedSnippet(adskFile.html, "200,000,000", 260, 420),
    },
    {
      id: "viskase_clause_ix",
      label: "Viskase Ex. A-1 (ix) Anomaly",
      legendId: "viskase" as const,
      sourceRef: "viskase/amendment7_oracle_20260416.htm · Exhibit A-1",
      html: extractBalancedSnippet(viskFile.html, "color: RED", 200, 480),
    },
  ];

  // Real Python neuro-symbolic engine snapshots (artifacts/engine_snapshots.json)
  // Keeps Vite/Cloudflare builds 100% Node-only while shipping real verified offline fallbacks.
  let engineSnapshots: unknown = null;
  try {
    engineSnapshots = JSON.parse(
      await readFile(path.join(ROOT, "artifacts/engine_snapshots.json"), "utf8"),
    );
  } catch {
    engineSnapshots = null;
  }

  let systemsBenchmark: unknown = null;
  try {
    systemsBenchmark = JSON.parse(
      await readFile(path.join(ROOT, "artifacts/systems_benchmark.json"), "utf8"),
    );
  } catch {
    systemsBenchmark = null;
  }

  const bundle = {
    generatedAtUtc: new Date().toISOString(),
    docs: {
      itt_base: ittBaseCompact.doc,
      itt_amendment1: ittAm1Compact.doc,
      autodesk_amendment1: adskCompact.doc,
    },
    rawSliceBase64: {
      ...ittBaseCompact.rawSliceBase64,
      ...ittAm1Compact.rawSliceBase64,
      ...adskCompact.rawSliceBase64,
    },
    evidenceByNodeId: {
      ...ittBaseCompact.evidenceByNodeId,
      ...ittAm1Compact.evidenceByNodeId,
      ...adskCompact.evidenceByNodeId,
    },
    deals: {
      itt: {
        dealId: ITT_DEAL_ID,
        title: "ITT Inc. — Amendment No. 1 (Dec 3, 2026)",
        subtitle: "Term Loan Maturity Extension & Directed Voluntary Prepayment",
        nodes: ittAm1Compact.remappedNodes,
      },
      autodesk: {
        dealId: AUTODESK_DEAL_ID,
        title: "Autodesk, Inc. — Amendment No. 1 (June 15, 2026)",
        subtitle: "Inline Redline HTML · Facility Fee · Matterhorn Certain Funds",
        nodes: adskNodes,
        trapNode: adskTrapNode,
      },
    },
    fusionDemos: {
      coverRaw: "U.S. $1,500,000,0002,000,000,000",
      coverBase: "U.S. $1,500,000,000",
      coverAmended: "U.S. $2,000,000,000",
      immaterialRaw:
        "“Immaterial Subsidiary” means any Subsidiary of the Borrower having assets with a book value of $200,000,000 or lessthat is not a Significant Subsidiary.",
      immaterialBase:
        "“Immaterial Subsidiary” means any Subsidiary of the Borrower having assets with a book value of $200,000,000 or less.",
      immaterialAmended:
        "“Immaterial Subsidiary” means any Subsidiary that is not a Significant Subsidiary.",
      tocRaw: "Accounting Terms 1821",
      tocBase: "Accounting Terms 18",
      tocAmended: "Accounting Terms 21",
    },
    autodeskOracle,
    viskaseOracle,
    ablationSummary,
    hookExperiment,
    sandboxPresets,
    engineSnapshots,
    systemsBenchmark,
  };

  const ts = `// Auto-generated by scripts/build-studio-bundle.ts — do not edit manually.
import type { CompiledNode, ParsedRedlineDocument } from "@redlinevm/core";

export interface AblationCellRow {
  cell: string;
  modelVersions: string[];
  runFiles: number;
  trials: number;
  dealRuns: number;
  gradedResponses: number;
  correct: number;
  abstained: number;
  wrong: number;
  gateRejected: number;
  repairs: number;
  materialHallucinations: number;
  accuracyPct: number;
  answeredAccuracyPct: number;
  labAaZeroHallucinationPassRatePct: number;
  totalInputTokens: number;
  totalOutputTokens: number;
}

export interface StudioBundle {
  generatedAtUtc: string;
  docs: Record<string, ParsedRedlineDocument>;
  rawSliceBase64: Record<string, string>;
  evidenceByNodeId: Record<string, string>;
  deals: {
    itt: {
      dealId: string;
      title: string;
      subtitle: string;
      nodes: CompiledNode[];
    };
    autodesk: {
      dealId: string;
      title: string;
      subtitle: string;
      nodes: CompiledNode[];
      trapNode: CompiledNode;
    };
  };
  fusionDemos: {
    coverRaw: string;
    coverBase: string;
    coverAmended: string;
    immaterialRaw: string;
    immaterialBase: string;
    immaterialAmended: string;
    tocRaw: string;
    tocBase: string;
    tocAmended: string;
  };
  autodeskOracle: {
    tokenMatchPct: number;
    redlineBasePrecisionPct: number;
    totalBaseTokens: number;
    matchedTokens: number;
    totalResidualHunks: number;
    residualCountsByCategory: Record<string, number>;
    cleanBaseEdgarIndexUrl: string;
    inlineBlueAudit: {
      bareBlueNonWhitespaceCount: number;
      redundantSameCharStrikeReplaceCount: number;
      genuineNewInsertionCount: number;
      unexplainedPresentInCleanBaseCount: number;
      note: string;
    };
  } | null;
  viskaseOracle: {
    oracleStatus: string;
    tokenDiffAvailable: boolean;
    explanation: string;
    fileSha256: string;
    fileByteLength: number;
    edgarIndexUrl: string;
    exhibitA1ParseStats: {
      totalSegments: number;
      deletedSegments: number;
      insertedSegments: number;
      unchangedSegments: number;
      partitionInvariantPassed: boolean;
    };
    observedResidualsAndAnomalies: Array<{ kind: string; detail: string }>;
  } | null;
  ablationSummary: {
    runFilesFound: number;
    activeCriteriaCount: number;
    pendingBlindPeerCount: number;
    caseStudyDisclaimer: string;
    message: string;
    cells: AblationCellRow[];
  };
  hookExperiment: {
    modelVersion: string;
    utcTimestamp: string;
    sourceSnippet: string;
    verbatimReply: string;
    realAmendedMeaning: string;
  } | null;
  sandboxPresets: Array<{
    id: string;
    label: string;
    legendId: "autodesk" | "viskase";
    sourceRef: string;
    html: string;
  }>;
  engineSnapshots: {
    generatedAtUtc: string;
    autodeskPdfOracle: {
      docId: string;
      sourceFormat: string;
      docSha256: string;
      byteLength: number;
      pageCount: number;
      stats: {
        total_spans: number;
        deleted_spans: number;
        inserted_spans: number;
        unchanged_spans: number;
        comments: number;
      };
      sampleDeleted: string[];
      sampleInserted: string[];
      warnings: string[];
    };
    stealthBlastRadius: {
      editedTerm: string;
      report: {
        seed_symbols: string[];
        total_nodes: number;
        total_edges: number;
        direct_hits_1hop: Array<{
          target_id: string;
          target_kind: string;
          target_label: string;
          hop: number;
          path: string[];
          snippet: string;
          char_start: number;
          char_end: number;
        }>;
        indirect_hits_2hop: Array<{
          target_id: string;
          target_kind: string;
          target_label: string;
          hop: number;
          path: string[];
          snippet: string;
          char_start: number;
          char_end: number;
        }>;
      };
      shift: {
        label: string;
        semantic_weight: number;
        downstream_fanout: number;
        quantitative_weight: number;
        stealth_risk_score: number;
        backend: string;
        rationale: string;
      };
    };
    z3Proofs: Record<
      "ittBaseCheck" | "ittPartial100mUnsat" | "ittZeroExtSat" | "ittFull220mSat" | "draftingBugScan",
      {
        status: "SAT" | "UNSAT" | "UNKNOWN";
        deal_id: string;
        witness: Record<string, string | number | boolean>;
        unsat_core: Array<{
          constraint_id: string;
          label: string;
          section_ref: string;
          verbatim_quote: string;
        }>;
        non_formalizable: Array<{
          constraint_id: string;
          label: string;
          section_ref: string;
          verbatim_quote: string;
        }>;
        counterfactual_repairs: Array<{
          strategy: string;
          adjustments: Record<string, { requested: number | string; nearest_valid: number | string; delta: number }>;
          valid_witness: Record<string, string | number | boolean>;
        }>;
        summary: string;
      }
    >;
    blackboardTrace: {
      beforeSnapshot: Record<
        string,
        { clause_id: string; version: number; value: string; status: string; depends_on: string[]; updated_at_utc: string; reason: string | null }
      >;
      report: {
        mutated_ids: string[];
        tombstoned_ids: string[];
        cascaded_stale_ids: string[];
        warm_preserved_ids: string[];
      };
      afterSnapshot: Record<
        string,
        { clause_id: string; version: number; value: string; status: string; depends_on: string[]; updated_at_utc: string; reason: string | null }
      >;
      totalNodes: number;
      recomputeSavingsPct: number;
    };
    v1Presets?: Record<string, {
      docId: string;
      docSha256: string;
      stats: { total_spans: number; deleted_spans: number; inserted_spans: number; unchanged_spans: number; comments: number };
      sampleDeleted: string[];
      sampleInserted: string[];
      meta?: Record<string, unknown> & { silent_edits_count: number; v1_name: string; v2_name: string };
      z3Audit: Record<string, unknown> & {
        has_v1_v2_deltas: boolean;
        covenants: Array<{ var_name: string; label: string; category: string; unit: string; section_ref: string; base_value: number | null; amended_value: number | null; verbatim_quote: string; proposed_default: number }>;
        non_formalizable_clauses: Array<{ term: string; section_ref: string; verbatim_quote: string }>;
        ir: Record<string, unknown>;
        audit: Record<string, unknown> & {
          status: "SAT" | "UNSAT" | "UNKNOWN";
          summary: string;
          unsat_core: Array<{ constraint_id: string; label: string; section_ref: string; verbatim_quote: string }>;
          counterfactual_repairs: Array<Record<string, unknown> & { strategy: string; adjustments: Record<string, { requested: number | string; nearest_valid: number | string; delta: number }> }>;
        };
      };
      rate18Unsat?: Record<string, unknown> & {
        status: "SAT" | "UNSAT" | "UNKNOWN";
        summary: string;
        unsat_core: Array<{ constraint_id: string; label: string; section_ref: string; verbatim_quote: string }>;
        counterfactual_repairs: Array<Record<string, unknown> & { strategy: string; adjustments: Record<string, { requested: number | string; nearest_valid: number | string; delta: number }> }>;
      };
    }>;
    iqidisBlackboard?: {
      before: {
        id: string;
        task: string;
        iteration: number;
        entries: Array<Record<string, unknown> & { id: string; type: string; label: string; content: string; status: string; confidence: number; tags: string[]; supports_entries: string[]; source: { document: string; section: string; evidence: string } | null }>;
        signals: Array<Record<string, unknown> & { id: string; type: string; content: string; priority: string; status: string; origin_entry: string }>;
        documents: Array<Record<string, unknown>>;
        metadata: Record<string, unknown>;
        created_at: string;
        updated_at: string;
      };
      after: {
        id: string;
        task: string;
        iteration: number;
        entries: Array<Record<string, unknown> & { id: string; type: string; label: string; content: string; status: string; confidence: number; tags: string[]; supports_entries: string[]; source: { document: string; section: string; evidence: string } | null }>;
        signals: Array<Record<string, unknown> & { id: string; type: string; content: string; priority: string; status: string; origin_entry: string }>;
        documents: Array<Record<string, unknown>>;
        metadata: Record<string, unknown>;
        created_at: string;
        updated_at: string;
      };
      metrics: {
        entries_total: number;
        v1_active_before: number;
        v1_entries_original?: number;
        superseded: number;
        superseded_ids: string[];
        cascaded_stale: number;
        cascaded_stale_ids: string[];
        appended_v2: number;
        emitted_signals: number;
        preserved_warm: number;
        preserved_warm_ids?: string[];
        recompute_saved_pct: number;
        elapsed_ms: number;
      };
    };
  } | null;
  systemsBenchmark: {
    generatedAtUtc: string;
    llmCalls: number;
    redlineIntegrity: { passed: number; total: number; elapsedMs: number; fixtures: Array<{ fixture: string; format: string; plain_text_corrupts: string; deleted_spans: number; inserted_spans: number; redlinevm_base_ok: boolean; redlinevm_amended_ok: boolean }> };
    z3ProverSuite: { passed: number; total: number; elapsedMs: number; cases: Array<{ name: string; expected: string; actual: string; passed: boolean }> };
    blackboardMutation: Record<string, unknown> & { schemaCompat: string; schemaValid: boolean; entries_total: number; superseded: number; cascaded_stale: number; preserved_warm: number; recompute_saved_pct: number; elapsed_ms: number };
    docxAnnotation: { commentsInjected: number; anchorRefs: number; roundTripValid: boolean; outputBytes: number; elapsedMs: number };
  } | null;
}

export const STUDIO_BUNDLE: StudioBundle = ${JSON.stringify(bundle, null, 2)};

export function decodeBase64Slices(b64Map: Record<string, string>): Record<string, Uint8Array> {
  const out: Record<string, Uint8Array> = {};
  for (const [key, b64] of Object.entries(b64Map)) {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      bytes[i] = bin.charCodeAt(i);
    }
    out[key] = bytes;
  }
  return out;
}
`;

  // keep CellScoreSummary import checked without unused warning
  const _check: CellScoreSummary[] = scoreReport.cells;
  void _check;

  await mkdir(path.dirname(OUT_FILE), { recursive: true });
  await writeFile(OUT_FILE, ts, "utf8");
  console.log(`Wrote ${OUT_FILE} (${Buffer.byteLength(ts, "utf8")} bytes)`);
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
