// Browser-safe public exports for @redlinevm/core.
// IMPORTANT: node-io.ts is intentionally excluded so Vite never bundles node:fs or iconv-lite.

export type {
  CompiledEdge,
  CompiledNode,
  DocumentView,
  EdgeKind,
  EvaluatedNode,
  GraphAuditReport,
  NodeKind,
  NodeStatus,
  ParsedRedlineDocument,
  RedlineLegendConfig,
  RedlineMarkup,
  RedlineSegment,
  ScenarioConfig,
  ScenarioOwner,
  SourceSpan,
  SpanGateOptions,
  SpanGateResult,
} from "./types.js";

export { makeByteMapper, normalizeCanonical, sha256Hex } from "./normalize.js";

export {
  AUTODESK_LEGEND,
  LEGENDS_BY_ID,
  PLAIN_CONFORMED_LEGEND,
  VISKASE_LEGEND,
} from "./legends.js";

export { parseRedlineHtml } from "./redline-parser.js";
export type { ParseRedlineOptions } from "./redline-parser.js";

export { parseDocxRedlineBytes } from "./docx-redline-parser.js";
export type { ParsedDocxComment, ParsedDocxResult } from "./docx-redline-parser.js";

export {
  anchorSpan,
  findOverlappingSegments,
  sliceKey,
  verifySpan,
} from "./span-gate.js";

export { evaluateFormula } from "./decimal-vm.js";

export { evaluateAmendmentGraph } from "./amendment-dag.js";
export type { EvaluateGraphParams } from "./amendment-dag.js";

export { buildIttDealNodes, ITT_DEAL_ID } from "./deals/itt.js";
export type { IttDealBuildInput } from "./deals/itt.js";

export {
  AUTODESK_DEAL_ID,
  AUTODESK_RATING_TIERS,
  buildAutodeskDealNodes,
  createInjectedDeletedSpanTrap,
} from "./deals/autodesk.js";
export type { AutodeskDealBuildInput } from "./deals/autodesk.js";
