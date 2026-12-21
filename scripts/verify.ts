import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import {
  AUTODESK_DEAL_ID,
  AUTODESK_LEGEND,
  buildAutodeskDealNodes,
  buildIttDealNodes,
  createInjectedDeletedSpanTrap,
  evaluateAmendmentGraph,
  ITT_DEAL_ID,
  parseRedlineHtml,
  PLAIN_CONFORMED_LEGEND,
  sha256Hex,
  VISKASE_LEGEND,
} from "@redlinevm/core";
import { readFilingHtml } from "@redlinevm/core/node-io";
import { scoreAllRuns } from "../eval/score.js";

const ROOT = process.cwd();

function runNodeScript(relScript: string, args: string[]): void {
  execFileSync(process.execPath, [path.join(ROOT, relScript), ...args], {
    cwd: ROOT,
    stdio: "inherit",
  });
}

function assert(cond: boolean, message: string): void {
  if (!cond) {
    throw new Error(`VERIFY FAILED: ${message}`);
  }
}

async function main(): Promise<void> {
  console.log("=== [1/5] TypeScript Strict Check (tsc --noEmit) ===");
  runNodeScript("node_modules/typescript/bin/tsc", ["--noEmit"]);

  console.log("\n=== [2/5] Automated Test Suite (vitest run) ===");
  runNodeScript("node_modules/vitest/vitest.mjs", ["run"]);

  console.log("\n=== [3/5] Compile Real SEC Deals Offline ===");
  const ittBaseFile = await readFilingHtml(path.join(ROOT, "filings/itt/base_20260218.htm"));
  const ittAm1File = await readFilingHtml(path.join(ROOT, "filings/itt/amendment1_20261203.htm"));
  const adskFile = await readFilingHtml(
    path.join(ROOT, "filings/autodesk/amendment1_redline_20260615.htm"),
  );
  const viskFile = await readFilingHtml(
    path.join(ROOT, "filings/viskase/amendment7_oracle_20260416.htm"),
  );

  for (const [name, f] of [
    ["itt_base", ittBaseFile],
    ["itt_amendment1", ittAm1File],
    ["autodesk_amendment1", adskFile],
    ["viskase_amendment7", viskFile],
  ] as const) {
    assert(f.replacementCharCount === 0, `${name} had ${f.replacementCharCount} \\uFFFD chars`);
  }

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
  const viskDoc = parseRedlineHtml(
    "viskase_amendment7",
    viskFile.html,
    viskFile.rawBytes,
    VISKASE_LEGEND,
    { charset: viskFile.charset, replacementCharCount: viskFile.replacementCharCount },
  );

  // ITT verification
  const ittNodes = buildIttDealNodes({
    ittBaseDoc,
    ittBaseRawBytes: ittBaseFile.rawBytes,
    ittAmendment1Doc: ittAm1Doc,
    ittAmendment1RawBytes: ittAm1File.rawBytes,
  });
  const ittDocs = { itt_base: ittBaseDoc, itt_amendment1: ittAm1Doc };
  const ittOpts = {
    rawBytesByDoc: { itt_base: ittBaseFile.rawBytes, itt_amendment1: ittAm1File.rawBytes },
  };
  const ittV1 = evaluateAmendmentGraph({
    dealId: ITT_DEAL_ID,
    nodes: ittNodes,
    docs: ittDocs,
    activeVersion: 1,
    spanGateOptions: ittOpts,
  });
  const ittV2Zero = evaluateAmendmentGraph({
    dealId: ITT_DEAL_ID,
    nodes: ittNodes,
    docs: ittDocs,
    activeVersion: 2,
    scenarioOverrides: { itt_lender_elections: "100000000", itt_directed_prepayment: "120000000" },
    spanGateOptions: ittOpts,
  });
  assert(!ittV1.cycleError && ittV1.failedProvenanceIds.length === 0, "ITT v1 provenance/cycle failure");
  assert(ittV1.nodes["itt_v1_base_2028_wall"]?.computedValue === "2790000000", "ITT v1 wall mismatch");
  assert(!ittV2Zero.cycleError && ittV2Zero.failedProvenanceIds.length === 0, "ITT v2 provenance/cycle failure");
  assert(ittV2Zero.nodes["itt_v2_amended_2028_wall"]?.computedValue === "0", "ITT v2 wall should reach 0");
  assert(ittV2Zero.nodes["itt_v2_runway_days_gained"]?.computedValue === "880", "ITT runway days != 880");

  // Autodesk verification
  const adskNodes = buildAutodeskDealNodes({
    autodeskDoc: adskDoc,
    autodeskRawBytes: adskFile.rawBytes,
  });
  const adskDocs = { autodesk_amendment1: adskDoc };
  const adskOpts = { rawBytesByDoc: { autodesk_amendment1: adskFile.rawBytes } };
  const adskV1 = evaluateAmendmentGraph({
    dealId: AUTODESK_DEAL_ID,
    nodes: adskNodes,
    docs: adskDocs,
    activeVersion: 1,
    spanGateOptions: adskOpts,
  });
  const adskV2 = evaluateAmendmentGraph({
    dealId: AUTODESK_DEAL_ID,
    nodes: adskNodes,
    docs: adskDocs,
    activeVersion: 2,
    scenarioOverrides: { adsk_assumed_fee_rate: "0.00100" },
    spanGateOptions: adskOpts,
  });
  const adskTrap = evaluateAmendmentGraph({
    dealId: AUTODESK_DEAL_ID,
    nodes: [...adskNodes, createInjectedDeletedSpanTrap(adskDoc, adskFile.rawBytes)],
    docs: adskDocs,
    activeVersion: 2,
    spanGateOptions: adskOpts,
  });
  assert(adskV1.failedProvenanceIds.length === 0, "Autodesk v1 provenance failure");
  assert(adskV1.nodes["adsk_v1_facility_fee_365"]?.computedValue === "1520833.33", "Autodesk v1 fee mismatch");
  assert(adskV2.failedProvenanceIds.length === 0, "Autodesk v2 provenance failure");
  assert(adskV2.nodes["adsk_v1_facility_fee_365"]?.status === "STALE", "Autodesk v1 fee should be STALE in v2");
  assert(adskV2.nodes["adsk_v2_facility_fee_365"]?.computedValue === "2027777.78", "Autodesk v2 fee mismatch");
  assert(adskV2.nodes["adsk_v2_nominal_annual_lift"]?.computedValue === "500000", "Autodesk nominal lift mismatch");
  assert(
    adskTrap.failedProvenanceIds.includes("adsk_trap_deleted_citation"),
    "Autodesk deleted-citation trap was not rejected",
  );

  console.log("\n=== [4/5] Verify Autodesk Clean-Base & Viskase Oracle Artifacts ===");
  const adskBaseFile = await readFilingHtml(
    path.join(ROOT, "filings/autodesk/base_clean_20250508.htm"),
  );
  assert(adskBaseFile.replacementCharCount === 0, "autodesk_base_clean had \\uFFFD chars");

  const adskOracleRaw = await readFile(
    path.join(ROOT, "artifacts/autodesk_oracle_diff.json"),
    "utf8",
  );
  const adskOracle = JSON.parse(adskOracleRaw) as {
    cleanBaseFiling: { sha256: string };
    redlineFiling: { sha256: string };
    tokenMatchPct: number;
    redlineBasePrecisionPct: number;
    totalBaseTokens: number;
    matchedTokens: number;
    sectionChecks: Array<{ name: string; passed: boolean }>;
    inlineBlueAudit: {
      bareBlueNonWhitespaceCount: number;
      redundantSameCharStrikeReplaceCount: number;
      genuineNewInsertionCount: number;
      unexplainedPresentInCleanBaseCount: number;
    };
  };
  assert(
    adskOracle.cleanBaseFiling.sha256 === sha256Hex(adskBaseFile.rawBytes),
    "Autodesk clean-base oracle SHA-256 mismatch",
  );
  assert(
    adskOracle.redlineFiling.sha256 === sha256Hex(adskFile.rawBytes),
    "Autodesk redline oracle SHA-256 mismatch",
  );
  assert(adskOracle.tokenMatchPct >= 95, `Autodesk oracle tokenMatchPct < 95 (${adskOracle.tokenMatchPct})`);
  assert(
    adskOracle.sectionChecks.every((s) => s.passed),
    "Autodesk oracle had failing sectionChecks",
  );
  assert(
    adskOracle.inlineBlueAudit.unexplainedPresentInCleanBaseCount === 0,
    "Autodesk oracle found unexplained inline-blue tokens already present in clean base",
  );

  const oracleRaw = await readFile(path.join(ROOT, "artifacts/viskase_oracle_diff.json"), "utf8");
  const oracle = JSON.parse(oracleRaw) as {
    fileSha256: string;
    oracleStatus: string;
    tokenDiffAvailable: boolean;
    exhibitA1ParseStats: { partitionInvariantPassed: boolean; totalSegments: number };
  };
  assert(oracle.fileSha256 === sha256Hex(viskFile.rawBytes), "Viskase artifact SHA-256 mismatch");
  assert(oracle.exhibitA1ParseStats.partitionInvariantPassed === true, "Viskase partition invariant false");

  console.log("\n=== [5/5] Offline Eval Scorer (eval/score.ts) ===");
  const scoreReport = await scoreAllRuns();
  console.log(
    `  ${scoreReport.message} (activeCriteria=${scoreReport.activeCriteriaCount}, pendingBlindPeer=${scoreReport.pendingBlindPeerCount})`,
  );

  console.log("\nVERIFIED SUMMARY (all reproducible offline):");
  console.log(`  itt_base:             ${ittBaseFile.rawBytes.byteLength} bytes, ${ittBaseDoc.segments.length} segs, \\uFFFD=0`);
  console.log(`  itt_amendment1:       ${ittAm1File.rawBytes.byteLength} bytes, ${ittAm1Doc.segments.length} segs, \\uFFFD=0`);
  console.log(`  autodesk_base_clean:  ${adskBaseFile.rawBytes.byteLength} bytes, \\uFFFD=0`);
  console.log(`  autodesk_amendment1:  ${adskFile.rawBytes.byteLength} bytes, ${adskDoc.segments.length} segs, \\uFFFD=0`);
  console.log(`  viskase_amendment7:   ${viskFile.rawBytes.byteLength} bytes, ${viskDoc.segments.length} segs, \\uFFFD=0`);
  console.log(`  ITT v1/v2 wall:       $2,790,000,000 -> $0 (100M elec + 120M prepay), runway=+880 days`);
  console.log(`  Autodesk fee (0.10%): $1,520,833.33 (v1 STALE) -> $2,027,777.78 (v2), trap=REJECTED`);
  console.log(
    `  Autodesk oracle:      ${adskOracle.tokenMatchPct}% token match (${adskOracle.matchedTokens}/${adskOracle.totalBaseTokens}), precision=${adskOracle.redlineBasePrecisionPct}%, inlineBlueUnexplained=0`,
  );
  console.log(`  Viskase stress test:  status=${oracle.oracleStatus}, A-1 segs=${oracle.exhibitA1ParseStats.totalSegments}, partition=OK, A-2_diff=${oracle.tokenDiffAvailable}`);
  console.log("\nnpm run verify PASSED (exit 0).");
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
