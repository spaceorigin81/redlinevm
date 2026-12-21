import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { AblationRunFile, CriteriaFile, Criterion } from "./run-ablation.js";

export interface CellScoreSummary {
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

export interface ScoreReport {
  runFilesFound: number;
  activeCriteriaCount: number;
  pendingBlindPeerCount: number;
  caseStudyDisclaimer: string;
  message: string;
  cells: CellScoreSummary[];
  markdownTable: string;
}

const CELL_ORDER = [
  "plainText__gateOff",
  "plainText__gateOn",
  "redlineParsed__gateOff",
  "redlineParsed__gateOn",
  "irys_web",
  "frontier_chat",
];

const ROOT = process.cwd();
const DEFAULT_CRITERIA = path.join(ROOT, "eval/criteria.json");
const DEFAULT_RUNS_DIR = path.join(ROOT, "artifacts/runs");

export function formatMarkdownTable(report: ScoreReport): string {
  if (report.cells.length === 0) {
    return "_No ablation run files found in `artifacts/runs/` yet._";
  }
  const header = [
    "| Cell | Model | Trials | Graded | Correct | Abstained | Wrong | Gate Rej. | Repairs | Accuracy (all) | Accuracy (answered) | LAB-AA Zero-Halluc. Deal Pass | In Tokens | Out Tokens |",
    "|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|",
  ];
  const rows = report.cells.map((c) => {
    const modelStr = c.modelVersions.join(", ");
    return `| \`${c.cell}\` | \`${modelStr}\` | ${c.trials} | ${c.gradedResponses} | ${c.correct} | ${c.abstained} | ${c.wrong} | ${c.gateRejected} | ${c.repairs} | ${c.accuracyPct.toFixed(2)}% | ${c.answeredAccuracyPct.toFixed(2)}% | ${c.labAaZeroHallucinationPassRatePct.toFixed(2)}% | ${c.totalInputTokens.toLocaleString("en-US")} | ${c.totalOutputTokens.toLocaleString("en-US")} |`;
  });
  return [...header, ...rows].join("\n");
}

/**
 * Offline LAB-AA-style zero-material-hallucination deterministic scorer over artifacts/runs/.
 * Gracefully reports "0 run files yet" when no runs have been executed.
 */
export async function scoreAllRuns(
  criteriaPath = DEFAULT_CRITERIA,
  runsDir = DEFAULT_RUNS_DIR,
): Promise<ScoreReport> {
  const criteria = JSON.parse(await readFile(criteriaPath, "utf8")) as CriteriaFile;
  const criterionMap = new Map<string, Criterion>();
  let activeCriteriaCount = 0;
  let pendingBlindPeerCount = 0;

  for (const c of criteria.criteria) {
    criterionMap.set(c.id, c);
    if (c.expectedAnswer !== null && c.question.trim().length > 0) {
      activeCriteriaCount++;
    } else if (c.author === "blind_peer") {
      pendingBlindPeerCount++;
    }
  }

  let jsonFiles: string[] = [];
  try {
    const entries = await readdir(runsDir);
    jsonFiles = entries.filter((f) => f.endsWith(".json")).sort();
  } catch {
    jsonFiles = [];
  }

  if (jsonFiles.length === 0) {
    const empty: ScoreReport = {
      runFilesFound: 0,
      activeCriteriaCount,
      pendingBlindPeerCount,
      caseStudyDisclaimer: criteria.caseStudyDisclaimer,
      message: "0 run files yet — Step 7 has not been executed.",
      cells: [],
      markdownTable: "_No ablation run files found in `artifacts/runs/` yet._",
    };
    return empty;
  }

  const agg = new Map<
    string,
    {
      modelVersions: Set<string>;
      runFiles: number;
      trialNumbers: Set<number>;
      dealRuns: number;
      zeroHallucinationDealRuns: number;
      gradedResponses: number;
      correct: number;
      abstained: number;
      wrong: number;
      gateRejected: number;
      repairs: number;
      materialHallucinations: number;
      totalInputTokens: number;
      totalOutputTokens: number;
    }
  >();

  for (const file of jsonFiles) {
    const run = JSON.parse(
      await readFile(path.join(runsDir, file), "utf8"),
    ) as AblationRunFile;
    let bucket = agg.get(run.cell);
    if (!bucket) {
      bucket = {
        modelVersions: new Set<string>(),
        runFiles: 0,
        trialNumbers: new Set<number>(),
        dealRuns: 0,
        zeroHallucinationDealRuns: 0,
        gradedResponses: 0,
        correct: 0,
        abstained: 0,
        wrong: 0,
        gateRejected: 0,
        repairs: 0,
        materialHallucinations: 0,
        totalInputTokens: 0,
        totalOutputTokens: 0,
      };
      agg.set(run.cell, bucket);
    }

    bucket.modelVersions.add(run.modelVersion);
    bucket.runFiles++;
    bucket.trialNumbers.add(run.trialNumber);
    bucket.dealRuns++;
    bucket.repairs += run.repairCount ?? 0;
    bucket.totalInputTokens += run.tokenUsage?.inputTokens ?? run.inputTokens ?? 0;
    bucket.totalOutputTokens += run.tokenUsage?.outputTokens ?? run.outputTokens ?? 0;

    let runHasMaterialHallucination = false;
    for (const resp of run.responses) {
      const crit = criterionMap.get(resp.criterionId);
      if (!crit || crit.expectedAnswer === null) continue;
      bucket.gradedResponses++;
      if (resp.gateRejected) {
        bucket.gateRejected++;
      }
      if (resp.abstained || resp.answer === null) {
        bucket.abstained++;
        continue;
      }
      if (resp.answer === crit.expectedAnswer && !resp.materialHallucination) {
        bucket.correct++;
      } else {
        bucket.wrong++;
        if (crit.material || resp.materialHallucination) {
          bucket.materialHallucinations++;
          runHasMaterialHallucination = true;
        }
      }
    }
    if (!runHasMaterialHallucination) {
      bucket.zeroHallucinationDealRuns++;
    }
  }

  const orderedEntries = [...agg.entries()].sort(([a], [b]) => {
    const ia = CELL_ORDER.indexOf(a);
    const ib = CELL_ORDER.indexOf(b);
    return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
  });

  const cells: CellScoreSummary[] = orderedEntries.map(([cell, b]) => {
    const answered = b.correct + b.wrong;
    return {
      cell,
      modelVersions: [...b.modelVersions].sort(),
      runFiles: b.runFiles,
      trials: b.trialNumbers.size,
      dealRuns: b.dealRuns,
      gradedResponses: b.gradedResponses,
      correct: b.correct,
      abstained: b.abstained,
      wrong: b.wrong,
      gateRejected: b.gateRejected,
      repairs: b.repairs,
      materialHallucinations: b.materialHallucinations,
      accuracyPct:
        b.gradedResponses === 0
          ? 0
          : Number(((b.correct / b.gradedResponses) * 100).toFixed(2)),
      answeredAccuracyPct:
        answered === 0 ? 0 : Number(((b.correct / answered) * 100).toFixed(2)),
      labAaZeroHallucinationPassRatePct:
        b.dealRuns === 0
          ? 0
          : Number(((b.zeroHallucinationDealRuns / b.dealRuns) * 100).toFixed(2)),
      totalInputTokens: b.totalInputTokens,
      totalOutputTokens: b.totalOutputTokens,
    };
  });

  const report: ScoreReport = {
    runFilesFound: jsonFiles.length,
    activeCriteriaCount,
    pendingBlindPeerCount,
    caseStudyDisclaimer: criteria.caseStudyDisclaimer,
    message: `Scored ${jsonFiles.length} run file(s) across ${cells.length} cell(s).`,
    cells,
    markdownTable: "",
  };
  report.markdownTable = formatMarkdownTable(report);
  return report;
}

const isDirectCli =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]).endsWith(path.join("eval", "score.ts"));

if (isDirectCli) {
  const jsonOnly = process.argv.includes("--json");
  scoreAllRuns()
    .then((report) => {
      if (jsonOnly) {
        console.log(JSON.stringify(report, null, 2));
      } else {
        console.log(`=== RedlineVM Offline Eval Score ===`);
        console.log(`${report.message} (activeCriteria=${report.activeCriteriaCount}, pendingBlindPeer=${report.pendingBlindPeerCount})`);
        console.log(`Disclaimer: ${report.caseStudyDisclaimer}\n`);
        console.log(report.markdownTable);
      }
    })
    .catch((err: unknown) => {
      console.error(err);
      process.exit(1);
    });
}
