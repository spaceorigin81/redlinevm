import { readFile } from "node:fs/promises";
import path from "node:path";
import {
  AUTODESK_LEGEND,
  parseRedlineHtml,
  PLAIN_CONFORMED_LEGEND,
  sha256Hex,
  verifySpan,
  VISKASE_LEGEND,
  type ParsedRedlineDocument,
  type RedlineLegendConfig,
  type SourceSpan,
} from "@redlinevm/core";
import { readFilingHtml } from "@redlinevm/core/node-io";

interface AuditReceiptClause {
  id: string;
  label: string;
  kind: string;
  version: number;
  status: string;
  provenancePassed: boolean;
  computedValue?: string;
  formula?: string;
  scenarioOwner?: string;
  span?: SourceSpan;
}

interface AuditReceipt {
  schemaVersion: string;
  dealId: string;
  activeVersion: number;
  generatedAtUtc: string;
  compilerVersion: string;
  disclaimer: string;
  documents: Array<{ docId: string; docSha256: string; legendId?: string }>;
  scenarioInputs: Array<{
    nodeId: string;
    label: string;
    owner: string;
    value: string;
  }>;
  clauses: AuditReceiptClause[];
}

function pickLegend(legendHint: string | undefined, filePath: string): RedlineLegendConfig {
  const hint = (legendHint ?? "").toLowerCase();
  const full = filePath.toLowerCase().replace(/\\/g, "/");
  if (hint.includes("autodesk")) return AUTODESK_LEGEND;
  if (hint.includes("viskase")) return VISKASE_LEGEND;
  if (hint.includes("plain")) return PLAIN_CONFORMED_LEGEND;
  if (full.includes("autodesk") && full.includes("redline")) return AUTODESK_LEGEND;
  if (full.includes("viskase") || full.includes("amendment7")) return VISKASE_LEGEND;
  return PLAIN_CONFORMED_LEGEND;
}

function inferDocId(filePath: string): string {
  const lower = filePath.toLowerCase().replace(/\\/g, "/");
  if (lower.includes("itt") && lower.includes("base")) return "itt_base";
  if (lower.includes("itt") && lower.includes("amendment1")) return "itt_amendment1";
  if (lower.includes("autodesk") && lower.includes("redline")) return "autodesk_amendment1";
  if (lower.includes("autodesk") && lower.includes("base_clean")) return "autodesk_base_clean";
  if (lower.includes("viskase")) return "viskase_amendment7";
  return path.basename(filePath, path.extname(filePath));
}

async function cmdParse(args: string[]): Promise<void> {
  const fileArg = args[0];
  if (!fileArg) {
    throw new Error("Usage: npx tsx scripts/cli.ts parse <filing.htm> [--legend auto|autodesk|viskase|plain]");
  }
  const legendIdx = args.indexOf("--legend");
  const legendOpt = legendIdx !== -1 ? args[legendIdx + 1] : undefined;
  const absPath = path.resolve(process.cwd(), fileArg);
  const loaded = await readFilingHtml(absPath);
  const legend = pickLegend(legendOpt, absPath);
  const docId = inferDocId(absPath);
  const doc = parseRedlineHtml(docId, loaded.html, loaded.rawBytes, legend, {
    charset: loaded.charset,
    replacementCharCount: loaded.replacementCharCount,
  });

  const delSegs = doc.segments.filter((s) => s.markup === "DELETED");
  const insSegs = doc.segments.filter((s) => s.markup === "INSERTED");
  const unchSegs = doc.segments.filter((s) => s.markup === "UNCHANGED");

  console.log("=== RedlineVM Offline Parse Report ===");
  console.log(`File:             ${fileArg}`);
  console.log(`docId:            ${doc.docId}`);
  console.log(`Legend:           ${doc.legendId}`);
  console.log(`Charset / \\uFFFD: ${loaded.charset} / ${loaded.replacementCharCount}`);
  console.log(`Bytes:            ${loaded.rawBytes.byteLength.toLocaleString("en-US")}`);
  console.log(`SHA-256:          ${doc.docSha256}`);
  console.log(`Segments:         ${doc.segments.length} (DELETED=${delSegs.length}, INSERTED=${insSegs.length}, UNCHANGED=${unchSegs.length})`);
  console.log(`View lengths:     raw=${doc.rawText.length}, base=${doc.baseText.length}, amended=${doc.amendedText.length}`);
  if (delSegs.length > 0) {
    const sample = delSegs.filter((s) => s.text.trim().length > 2).slice(0, 3).map((s) => JSON.stringify(s.text.trim().slice(0, 50)));
    console.log(`Sample DELETED:   ${sample.join(" | ")}`);
  }
  if (insSegs.length > 0) {
    const sample = insSegs.filter((s) => s.text.trim().length > 2).slice(0, 3).map((s) => JSON.stringify(s.text.trim().slice(0, 50)));
    console.log(`Sample INSERTED:  ${sample.join(" | ")}`);
  }
}

async function cmdVerifyReceipt(args: string[]): Promise<void> {
  const receiptArg = args[0];
  const filingArgs = args.slice(1);
  if (!receiptArg || filingArgs.length === 0) {
    throw new Error(
      "Usage: npx tsx scripts/cli.ts verify-receipt <receipt.json> <filing1.htm> [filing2.htm ...]",
    );
  }

  const receipt = JSON.parse(
    await readFile(path.resolve(process.cwd(), receiptArg), "utf8"),
  ) as AuditReceipt;

  const docs: Record<string, ParsedRedlineDocument> = {};
  const rawBytesByDoc: Record<string, Uint8Array> = {};
  const shaToDocId = new Map<string, string>();
  const receiptLegendByDoc = new Map<string, string>();
  for (const d of receipt.documents ?? []) {
    if (d.legendId) receiptLegendByDoc.set(d.docId, d.legendId);
  }

  for (const fArg of filingArgs) {
    const abs = path.resolve(process.cwd(), fArg);
    const loaded = await readFilingHtml(abs);
    const actualSha = sha256Hex(loaded.rawBytes);
    const matchingReceiptDoc = receipt.documents.find((d) => d.docSha256 === actualSha);
    const docId = matchingReceiptDoc?.docId ?? inferDocId(abs);
    const legend = pickLegend(
      matchingReceiptDoc?.legendId ?? receiptLegendByDoc.get(docId),
      abs,
    );
    const parsed = parseRedlineHtml(docId, loaded.html, loaded.rawBytes, legend, {
      charset: loaded.charset,
      replacementCharCount: loaded.replacementCharCount,
    });
    docs[docId] = parsed;
    rawBytesByDoc[docId] = loaded.rawBytes;
    shaToDocId.set(actualSha, docId);
  }

  console.log("=== RedlineVM Cryptographic Receipt Verifier ===");
  console.log(`Receipt:   ${receiptArg}`);
  console.log(`Deal:      ${receipt.dealId} (v${receipt.activeVersion})`);
  console.log(`Generated: ${receipt.generatedAtUtc}`);
  console.log(`Loaded:    ${Object.keys(docs).join(", ")}`);

  let checked = 0;
  let passed = 0;
  let failed = 0;
  let skipped = 0;

  for (const clause of receipt.clauses) {
    if (!clause.span) continue;
    const targetDoc = docs[clause.span.docId];
    if (!targetDoc) {
      skipped++;
      console.log(`  [SKIP] ${clause.id} — filing "${clause.span.docId}" not supplied`);
      continue;
    }
    checked++;

    // Re-verify raw HTML bytes SHA-256 directly + quote existence inside target view.
    // Note: Studio compact bundles remap charStart/charEnd to excerpt indices, while
    // htmlByteStart, htmlByteEnd, rawHtmlSpanSha256, docSha256, expectedMarkup, and
    // verbatimQuote match the FULL filing byte-for-byte!
    const rawBytes = rawBytesByDoc[clause.span.docId]!;
    if (targetDoc.docSha256 !== clause.span.docSha256) {
      failed++;
      console.error(`  [FAIL] ${clause.id}: docSha256 mismatch (file tampered?)`);
      continue;
    }
    if (clause.span.view === "amended" && clause.span.expectedMarkup === "DELETED") {
      failed++;
      console.error(`  [FAIL] ${clause.id}: forbidden DELETED markup claimed in amended view`);
      continue;
    }
    if (
      clause.span.htmlByteStart < 0 ||
      clause.span.htmlByteEnd > rawBytes.byteLength ||
      clause.span.htmlByteEnd < clause.span.htmlByteStart
    ) {
      failed++;
      console.error(`  [FAIL] ${clause.id}: raw HTML byte range out of bounds`);
      continue;
    }
    const actualSliceHash = sha256Hex(
      rawBytes.subarray(clause.span.htmlByteStart, clause.span.htmlByteEnd),
    );
    if (actualSliceHash !== clause.span.rawHtmlSpanSha256) {
      failed++;
      console.error(
        `  [FAIL] ${clause.id}: rawHtmlSpanSha256 tamper detected (${actualSliceHash.slice(0, 12)} != ${clause.span.rawHtmlSpanSha256.slice(0, 12)})`,
      );
      continue;
    }

    const viewText =
      clause.span.view === "base"
        ? targetDoc.baseText
        : clause.span.view === "raw"
          ? targetDoc.rawText
          : targetDoc.amendedText;
    // Find matching occurrence in viewText (handles repeated quotes like "2,000,000,000"
    // where recital is UNCHANGED and Exhibit A cover is INSERTED).
    const exactOffsetMatch =
      viewText.slice(clause.span.charStart, clause.span.charEnd) === clause.span.verbatimQuote;
    let verifiedGate: { passed: boolean; reason?: string } | null = null;
    if (exactOffsetMatch) {
      verifiedGate = verifySpan(clause.span, docs, { rawBytesByDoc });
    } else {
      let searchPos = 0;
      let anyMatch = false;
      while (searchPos < viewText.length) {
        const foundAt = viewText.indexOf(clause.span.verbatimQuote, searchPos);
        if (foundAt === -1) break;
        anyMatch = true;
        const candidate: SourceSpan = {
          ...clause.span,
          charStart: foundAt,
          charEnd: foundAt + clause.span.verbatimQuote.length,
        };
        const g = verifySpan(candidate, docs, { rawBytesByDoc });
        if (g.passed) {
          verifiedGate = g;
          break;
        }
        verifiedGate = g;
        searchPos = foundAt + 1;
      }
      if (!anyMatch) {
        failed++;
        console.error(
          `  [FAIL] ${clause.id}: verbatimQuote not found in full ${clause.span.docId}:${clause.span.view}`,
        );
        continue;
      }
    }

    if (!verifiedGate || !verifiedGate.passed) {
      failed++;
      console.error(`  [FAIL] ${clause.id}: ${verifiedGate?.reason ?? "verification failed"}`);
      continue;
    }
    passed++;
    console.log(
      `  [PASS] ${clause.id} (${clause.span.docId}:${clause.span.view} [${clause.span.htmlByteStart}..${clause.span.htmlByteEnd}] ${actualSliceHash.slice(0, 12)}…)`,
    );
  }

  console.log(`\nSummary: checked=${checked}, passed=${passed}, failed=${failed}, skipped=${skipped}`);
  if (failed > 0 || checked === 0) {
    process.exit(1);
  }
  console.log("RECEIPT VERIFICATION PASSED (exit 0).");
}

async function main(): Promise<void> {
  const [cmd, ...rest] = process.argv.slice(2);
  if (cmd === "parse") {
    await cmdParse(rest);
  } else if (cmd === "verify-receipt") {
    await cmdVerifyReceipt(rest);
  } else {
    console.log("RedlineVM Offline CLI");
    console.log("  npx tsx scripts/cli.ts parse <filing.htm> [--legend auto|autodesk|viskase|plain]");
    console.log("  npx tsx scripts/cli.ts verify-receipt <receipt.json> <filing1.htm> [filing2.htm ...]");
    process.exit(cmd ? 1 : 0);
  }
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
