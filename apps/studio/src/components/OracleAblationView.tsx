import type { ReactElement } from "react";
import { STUDIO_BUNDLE } from "../data/studio-bundle";

export function OracleAblationView(): ReactElement {
  const adsk = STUDIO_BUNDLE.autodeskOracle;
  const visk = STUDIO_BUNDLE.viskaseOracle;
  const abl = STUDIO_BUNDLE.ablationSummary;
  const hook = STUDIO_BUNDLE.hookExperiment;
  const bench = STUDIO_BUNDLE.systemsBenchmark;

  return (
    <div className="space-y-3 text-[14px]">
      {/* Deterministic Systems Benchmark (v1.0) */}
      {bench && (
        <section
          className="p-3.5 space-y-2.5"
          style={{
            backgroundColor: "#0C0906",
            border: "1px solid rgba(231,189,100,0.34)",
          }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-[14.5px] font-medium" style={{ color: "#F7F2EA" }}>
                Deterministic Systems Benchmark (0 LLM Calls · <code className="font-mono-tabular text-[#F0C66E]">artifacts/systems_benchmark.json</code>)
              </h3>
              <p className="text-[12px] mt-0.5" style={{ color: "#CBC0B0" }}>
                Reproducible offline verification across flattened PDF, OOXML <code className="font-mono-tabular">.docx</code>, 2-Doc Silent-Edit Diff, Z3 SMT, <code className="font-mono-tabular">@iqidis/blackboard-mcp@0.2.4</code>, and Word comment injection.
              </p>
            </div>
            <span className="text-[11.5px] font-mono-tabular font-semibold px-2 py-0.5" style={{ backgroundColor: "rgba(231,189,100,0.16)", color: "#F7F2EA", border: "1px solid rgba(231,189,100,0.42)" }}>
              0 LLM CALLS
            </span>
          </div>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-2 font-mono-tabular">
            <div className="p-2.5" style={{ backgroundColor: "#130F0A", border: "1px solid rgba(231,189,100,0.18)" }}>
              <div className="text-[11.5px] uppercase" style={{ color: "#A39686" }}>Redline Recovery</div>
              <div className="text-base font-semibold mt-0.5" style={{ color: "#F7F2EA" }}>
                {bench.redlineIntegrity.passed}/{bench.redlineIntegrity.total} Fixtures
              </div>
              <div className="text-[11.5px]" style={{ color: "#F0C66E" }}>PDF · DOCX · 2-Doc Diff</div>
            </div>
            <div className="p-2.5" style={{ backgroundColor: "#130F0A", border: "1px solid rgba(231,189,100,0.18)" }}>
              <div className="text-[11.5px] uppercase" style={{ color: "#A39686" }}>Z3 Formal Prover</div>
              <div className="text-base font-semibold mt-0.5" style={{ color: "#F7F2EA" }}>
                {bench.z3ProverSuite.passed}/{bench.z3ProverSuite.total} Proofs
              </div>
              <div className="text-[11.5px]" style={{ color: "#F0C66E" }}>{bench.z3ProverSuite.elapsedMs}ms total</div>
            </div>
            <div className="p-2.5" style={{ backgroundColor: "#130F0A", border: "1px solid rgba(231,189,100,0.18)" }}>
              <div className="text-[11.5px] uppercase" style={{ color: "#A39686" }}>Blackboard v0.2.4</div>
              <div className="text-base font-semibold mt-0.5" style={{ color: "#F7F2EA" }}>
                {bench.blackboardMutation.recompute_saved_pct}% Warm Saved
              </div>
              <div className="text-[11.5px]" style={{ color: "#F0C66E" }}>{bench.blackboardMutation.superseded} sup · {bench.blackboardMutation.cascaded_stale} stale ({bench.blackboardMutation.elapsed_ms}ms)</div>
            </div>
            <div className="p-2.5" style={{ backgroundColor: "#130F0A", border: "1px solid rgba(231,189,100,0.18)" }}>
              <div className="text-[11.5px] uppercase" style={{ color: "#A39686" }}>Word .docx Export</div>
              <div className="text-base font-semibold mt-0.5" style={{ color: "#F7F2EA" }}>
                {bench.docxAnnotation.commentsInjected} Comments
              </div>
              <div className="text-[11.5px]" style={{ color: "#F0C66E" }}>OOXML valid ({bench.docxAnnotation.elapsedMs}ms)</div>
            </div>
          </div>
        </section>
      )}

      {/* Live 2x2 Ablation Matrix (Full Width) */}
      <section
        className="p-3.5 space-y-2.5"
        style={{
          backgroundColor: "#130F0A",
          border: "1px solid rgba(231,189,100,0.28)",
        }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-[14.5px] font-medium" style={{ color: "#F7F2EA" }}>
              Live 2×2 Ablation Matrix (Offline-Verified via <code className="font-mono-tabular text-[#F0C66E]">eval/score.ts</code>)
            </h3>
            <p className="text-[12px] mt-0.5" style={{ color: "#CBC0B0" }}>
              {abl.caseStudyDisclaimer} · {abl.activeCriteriaCount} locked self-authored checks · {abl.pendingBlindPeerCount} blind-peer slots open.
            </p>
          </div>
          <span
            className="text-[11.5px] font-mono-tabular font-semibold px-2 py-0.5"
            style={{
              backgroundColor: "rgba(231,189,100,0.14)",
              color: "#F7F2EA",
              border: "1px solid rgba(231,189,100,0.36)",
            }}
          >
            {abl.runFilesFound} RUN FILES SCORED
          </span>
        </div>

        <div className="overflow-x-auto">
          <table
            className="w-full text-[12px] font-mono-tabular border-collapse"
            style={{ border: "1px solid rgba(231,189,100,0.14)" }}
          >
            <thead className="sticky top-0 z-10" style={{ backgroundColor: "#0C0906", color: "#CBC0B0" }}>
              <tr>
                <th className="py-3 px-4 text-left font-medium">Cell</th>
                <th className="py-3 px-4 text-left font-medium">Model</th>
                <th className="py-3 px-4 text-right font-medium">Graded</th>
                <th className="py-3 px-4 text-right font-medium">Correct</th>
                <th className="py-3 px-4 text-right font-medium">Abst.</th>
                <th className="py-3 px-4 text-right font-medium">Wrong</th>
                <th className="py-3 px-4 text-right font-medium">Gate Rej.</th>
                <th className="py-3 px-4 text-right font-medium">Acc. (All)</th>
                <th className="py-3 px-4 text-right font-medium">Acc. (Ans.)</th>
                <th className="py-3 px-4 text-right font-medium">LAB-AA Pass</th>
                <th className="py-3 px-4 text-right font-medium">In Tok</th>
              </tr>
            </thead>
            <tbody>
              {abl.cells.map((c) => (
                <tr key={c.cell} style={{ borderTop: "1px solid rgba(231,189,100,0.1)" }}>
                  <td className="py-3 px-4 font-semibold whitespace-nowrap" style={{ color: "#F7F2EA" }}>
                    {c.cell}
                  </td>
                  <td className="py-3 px-4 whitespace-nowrap" style={{ color: "#CBC0B0" }}>
                    {c.modelVersions.join(", ")}
                  </td>
                  <td className="py-3 px-4 text-right" style={{ color: "#F7F2EA" }}>{c.gradedResponses}</td>
                  <td className="py-3 px-4 text-right" style={{ color: "#F7F2EA" }}>{c.correct}</td>
                  <td className="py-3 px-4 text-right" style={{ color: "#CBC0B0" }}>{c.abstained}</td>
                  <td className="py-3 px-4 text-right font-semibold" style={{ color: c.wrong > 0 ? "#FF6B5B" : "#F0C66E" }}>
                    {c.wrong}
                  </td>
                  <td className="py-3 px-4 text-right" style={{ color: c.gateRejected > 0 ? "#fde68a" : "#A39686" }}>
                    {c.gateRejected}
                  </td>
                  <td className="py-3 px-4 text-right" style={{ color: "#F7F2EA" }}>{c.accuracyPct.toFixed(2)}%</td>
                  <td className="py-3 px-4 text-right font-semibold" style={{ color: c.answeredAccuracyPct === 100 ? "#F7F2EA" : "#F0C66E" }}>
                    {c.answeredAccuracyPct.toFixed(2)}%
                  </td>
                  <td className="py-3 px-4 text-right font-semibold" style={{ color: c.labAaZeroHallucinationPassRatePct === 100 ? "#F7F2EA" : "#fca5a5" }}>
                    {c.labAaZeroHallucinationPassRatePct.toFixed(2)}%
                  </td>
                  <td className="py-3 px-4 text-right" style={{ color: "#CBC0B0" }}>
                    {c.totalInputTokens > 0 ? c.totalInputTokens.toLocaleString("en-US") : "N/A"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="text-[11.5px] leading-relaxed" style={{ color: "#A39686" }}>
          External UI runs (<code className="font-mono-tabular">irys_web</code>, <code className="font-mono-tabular">frontier_chat</code>) used PDFs printed with Background graphics ON (<code className="font-mono-tabular">itt_am1.pdf</code> stripped remote <code className="font-mono-tabular">&lt;img&gt;</code> &amp; converted white OCR to black, driving <code className="font-mono-tabular">ITT-20</code>: Irys <span style={{ color: "#fca5a5" }}>FALSE</span> vs. Claude <span style={{ color: "#fde68a" }}>ABSTAIN</span>). UIs do not expose token counts.
        </div>
      </section>

      {/* Hook Experiment Proof */}
      {hook && (
        <section
          className="p-3.5 space-y-2"
          style={{
            backgroundColor: "rgba(239,68,68,0.05)",
            border: "1px solid rgba(239,68,68,0.32)",
          }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-[13.5px] font-medium" style={{ color: "#fecaca" }}>
              Live Fused-Redline Hook Proof · <code className="font-mono-tabular">{hook.modelVersion}</code>
            </h3>
            <span className="text-[11.5px] font-mono-tabular" style={{ color: "#A39686" }}>
              {hook.utcTimestamp}
            </span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 text-[12px]">
            <div className="p-2.5" style={{ backgroundColor: "#0C0906", border: "1px solid rgba(231,189,100,0.1)" }}>
              <div className="font-mono-tabular uppercase text-[11.5px] mb-1" style={{ color: "#FF6B5B" }}>
                Tag-Stripped Input Snippet
              </div>
              <div className="font-mono-tabular leading-relaxed" style={{ color: "#F7F2EA" }}>
                {hook.sourceSnippet}
              </div>
            </div>
            <div className="p-2.5" style={{ backgroundColor: "#0C0906", border: "1px solid rgba(239,68,68,0.28)" }}>
              <div className="font-mono-tabular uppercase text-[11.5px] mb-1" style={{ color: "#fca5a5" }}>
                Verbatim Model Reply (Hallucinated Deleted $200M)
              </div>
              <div className="leading-relaxed" style={{ color: "#F7F2EA" }}>
                “{hook.verbatimReply}”
              </div>
            </div>
          </div>
        </section>
      )}

      {/* Oracles & Failure Ledger Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
        {/* Autodesk Objective Clean-Base Oracle */}
        <div
          className="p-3.5 space-y-2.5"
          style={{
            backgroundColor: "#130F0A",
            border: "1px solid rgba(231,189,100,0.22)",
          }}
        >
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-[13.5px] font-medium" style={{ color: "#F7F2EA" }}>
              Autodesk Clean-Base Oracle (May 8, 2025)
            </h3>
            <span
              className="text-[11.5px] font-mono-tabular font-semibold px-2 py-0.5"
              style={{ backgroundColor: "rgba(231,189,100,0.16)", color: "#F7F2EA", border: "1px solid rgba(231,189,100,0.36)" }}
            >
              {adsk ? `${adsk.tokenMatchPct.toFixed(2)}% RECALL` : "PENDING"}
            </span>
          </div>
          {adsk && (
            <>
              <div className="grid grid-cols-3 gap-2 font-mono-tabular">
                <div className="p-2" style={{ backgroundColor: "#0C0906" }}>
                  <div className="text-[11.5px]" style={{ color: "#A39686" }}>Recall</div>
                  <div className="text-sm font-medium mt-0.5" style={{ color: "#F7F2EA" }}>
                    {adsk.tokenMatchPct.toFixed(2)}%
                  </div>
                </div>
                <div className="p-2" style={{ backgroundColor: "#0C0906" }}>
                  <div className="text-[11.5px]" style={{ color: "#A39686" }}>Precision</div>
                  <div className="text-sm font-medium mt-0.5" style={{ color: "#F0C66E" }}>
                    {adsk.redlineBasePrecisionPct.toFixed(2)}%
                  </div>
                </div>
                <div className="p-2" style={{ backgroundColor: "#0C0906" }}>
                  <div className="text-[11.5px]" style={{ color: "#A39686" }}>Matched</div>
                  <div className="text-sm font-medium mt-0.5" style={{ color: "#F7F2EA" }}>
                    {adsk.matchedTokens.toLocaleString()}
                  </div>
                </div>
              </div>
              <div className="text-[12px] space-y-1" style={{ color: "#CBC0B0" }}>
                <div>
                  <span className="font-medium" style={{ color: "#F7F2EA" }}>Inline-blue audit:</span>{" "}
                  {adsk.inlineBlueAudit.bareBlueNonWhitespaceCount} non-ws → {adsk.inlineBlueAudit.genuineNewInsertionCount} genuine (<code>e→i</code>), {adsk.inlineBlueAudit.redundantSameCharStrikeReplaceCount} redundant <code>)</code>, {adsk.inlineBlueAudit.unexplainedPresentInCleanBaseCount} unexplained.
                </div>
                <div className="font-mono-tabular text-[11.5px]">
                  {Object.entries(adsk.residualCountsByCategory).map(([k, v]) => `${k}=${v}`).join(" · ")}
                </div>
              </div>
              <a
                href={adsk.cleanBaseEdgarIndexUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-block text-[12px] font-mono-tabular underline underline-offset-2"
                style={{ color: "#F0C66E" }}
              >
                Inspect May 8, 2025 SEC Filing ↗
              </a>
            </>
          )}
        </div>

        {/* Viskase Stress Test */}
        <div
          className="p-3.5 space-y-2.5"
          style={{
            backgroundColor: "#130F0A",
            border: "1px solid rgba(231,189,100,0.14)",
          }}
        >
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-[13.5px] font-medium" style={{ color: "#F7F2EA" }}>
              Viskase Seventh Amendment Stress Test
            </h3>
            <span
              className="text-[11.5px] font-mono-tabular font-semibold px-2 py-0.5"
              style={{ backgroundColor: "rgba(245,158,11,0.14)", color: "#fde68a", border: "1px solid rgba(245,158,11,0.36)" }}
            >
              A-2 OMITTED
            </span>
          </div>
          {visk && (
            <>
              <div className="grid grid-cols-3 gap-2 font-mono-tabular">
                <div className="p-2" style={{ backgroundColor: "#0C0906" }}>
                  <div className="text-[11.5px]" style={{ color: "#A39686" }}>A-1 Segments</div>
                  <div className="text-sm font-medium mt-0.5" style={{ color: "#F7F2EA" }}>
                    {visk.exhibitA1ParseStats.totalSegments.toLocaleString()}
                  </div>
                </div>
                <div className="p-2" style={{ backgroundColor: "#0C0906" }}>
                  <div className="text-[11.5px]" style={{ color: "#A39686" }}>Del / Ins</div>
                  <div className="text-sm font-medium mt-0.5" style={{ color: "#F0C66E" }}>
                    {visk.exhibitA1ParseStats.deletedSegments} / {visk.exhibitA1ParseStats.insertedSegments}
                  </div>
                </div>
                <div className="p-2" style={{ backgroundColor: "#0C0906" }}>
                  <div className="text-[11.5px]" style={{ color: "#A39686" }}>Partition</div>
                  <div className="text-sm font-medium mt-0.5" style={{ color: "#F7F2EA" }}>
                    {visk.exhibitA1ParseStats.partitionInvariantPassed ? "EXACT" : "FAIL"}
                  </div>
                </div>
              </div>
              <p className="text-[12px] leading-relaxed" style={{ color: "#CBC0B0" }}>
                {visk.explanation}
              </p>
              <a
                href={visk.edgarIndexUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-block text-[12px] font-mono-tabular underline underline-offset-2"
                style={{ color: "#F0C66E" }}
              >
                Verify on SEC EDGAR ↗
              </a>
            </>
          )}
        </div>
      </div>

      {/* Honest Failure Ledger */}
      <section
        className="p-3.5 space-y-2"
        style={{
          backgroundColor: "#130F0A",
          border: "1px solid rgba(231,189,100,0.14)",
        }}
      >
        <h3 className="text-[13.5px] font-medium" style={{ color: "#F7F2EA" }}>
          Failure Ledger — Real Observed Errors &amp; Where RedlineVM Loses
        </h3>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-x-4 gap-y-1.5 text-[12px] leading-relaxed" style={{ color: "#CBC0B0" }}>
          <div><strong style={{ color: "#FF6B5B" }}>ADSK-05 Hallucination:</strong> Plain-text Gate-OFF claimed deleted $200M threshold was active (2/2 trials).</div>
          <div><strong style={{ color: "#F0C66E" }}>2× Token Cost:</strong> Gate-ON repair doubled input tokens (18,430 → 36,270) and dropped raw recall 92.5% → 80.0%.</div>
          <div><strong style={{ color: "#fde68a" }}>ITT-19 Legal Nuance (Irys &amp; Claude Win):</strong> Both flagged §2.01(d) all-or-nothing lender rule missed by our continuous slider.</div>
          <div><strong style={{ color: "#fca5a5" }}>ITT-01 Semantic Gap:</strong> Wrong answer backed by a <em>real verbatim</em> sub-definition quote ($2.375B vs $2.875B).</div>
        </div>
      </section>
    </div>
  );
}
