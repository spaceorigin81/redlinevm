import type { ReactElement } from "react";
import type { CompiledNode, EvaluatedNode } from "@redlinevm/core";
import { STUDIO_BUNDLE } from "../data/studio-bundle";

interface SpanInspectorProps {
  node: CompiledNode | undefined;
  evaluated: EvaluatedNode | undefined;
}

export function SpanInspector({
  node,
  evaluated,
}: SpanInspectorProps): ReactElement {
  if (!node || !evaluated) {
    return (
      <div
        className="rounded-xl p-4 text-[14px]"
        style={{
          backgroundColor: "#130F0A",
          border: "1px solid rgba(231,189,100,0.12)",
          color: "#CBC0B0",
        }}
      >
        Select a node in the dependency graph to inspect its SEC source span, HTML evidence, SHA-256 hash, and DecimalVM formula.
      </div>
    );
  }

  const evidence = STUDIO_BUNDLE.evidenceByNodeId[node.id];
  const span = node.span;

  const badgeStyle = !evaluated.provenancePassed
    ? { bg: "rgba(220,38,38,0.18)", fg: "#fca5a5", border: "rgba(220,38,38,0.5)", text: "PROVENANCE REJECTED" }
    : evaluated.status === "SUPERSEDED"
      ? { bg: "rgba(120,113,108,0.2)", fg: "#d6d3d1", border: "rgba(120,113,108,0.4)", text: "SUPERSEDED" }
      : evaluated.status === "STALE"
        ? { bg: "rgba(245,158,11,0.18)", fg: "#fde68a", border: "rgba(245,158,11,0.45)", text: "STALE" }
        : { bg: "rgba(231,189,100,0.16)", fg: "#F7F2EA", border: "rgba(231,189,100,0.45)", text: "ACTIVE" };

  return (
    <div className="space-y-2.5 text-[14px] min-w-0">
      <div className="pb-2" style={{ borderBottom: "1px solid rgba(231,189,100,0.12)" }}>
        <div className="flex flex-wrap items-center gap-1.5 mb-1.5">
          <span
            className="px-2 py-0.5 rounded font-mono-tabular font-semibold text-[11.5px]"
            style={{
              backgroundColor: badgeStyle.bg,
              color: badgeStyle.fg,
              border: `1px solid ${badgeStyle.border}`,
            }}
          >
            {badgeStyle.text}
          </span>
          <span
            className="px-2 py-0.5 rounded font-mono-tabular text-[11.5px]"
            style={{
              backgroundColor: "#211b16",
              color: "#CBC0B0",
            }}
          >
            v{node.version} · {node.kind}
          </span>
        </div>
        <h3 className="text-[14.5px] font-medium leading-snug" style={{ color: "#F7F2EA" }}>
          {node.label}
        </h3>
        <div className="font-mono-tabular text-[11.5px] mt-0.5" style={{ color: "#A39686" }}>
          {node.id}
        </div>
      </div>

      {evaluated.rejectionReason && (
        <div
          className="rounded-lg p-2.5 space-y-1"
          style={{
            backgroundColor: !evaluated.provenancePassed
              ? "rgba(220,38,38,0.12)"
              : "rgba(245,158,11,0.1)",
            border: !evaluated.provenancePassed
              ? "1px solid rgba(239,68,68,0.45)"
              : "1px solid rgba(245,158,11,0.35)",
          }}
        >
          <div
            className="text-[11.5px] uppercase tracking-[0.16em] font-semibold"
            style={{ color: !evaluated.provenancePassed ? "#f87171" : "#fbbf24" }}
          >
            {!evaluated.provenancePassed ? "SpanGate Counterexample" : "Status Reason"}
          </div>
          <p
            className="font-mono-tabular text-[12px] leading-relaxed break-words"
            style={{ color: !evaluated.provenancePassed ? "#fecaca" : "#fef3c7" }}
          >
            {evaluated.rejectionReason}
          </p>
        </div>
      )}

      {(evaluated.computedValue !== undefined || node.formula !== undefined) && (
        <div
          className="rounded-lg p-2.5 space-y-1.5"
          style={{
            backgroundColor: "#0C0906",
            border: "1px solid rgba(231,189,100,0.12)",
          }}
        >
          {evaluated.computedValue !== undefined && (
            <div>
              <div className="text-[11.5px] uppercase tracking-[0.16em]" style={{ color: "#A39686" }}>
                DecimalVM Exact Output
              </div>
              <div className="text-base font-medium font-mono-tabular mt-0.5 break-all" style={{ color: "#F7F2EA" }}>
                {evaluated.computedValue}
              </div>
            </div>
          )}
          {node.formula && (
            <div className="pt-1.5" style={{ borderTop: "1px solid rgba(231,189,100,0.1)" }}>
              <div className="text-[11.5px] uppercase tracking-[0.16em]" style={{ color: "#A39686" }}>
                Pratt Formula (precision 34)
              </div>
              <code className="block font-mono-tabular text-[12px] mt-0.5 break-words" style={{ color: "#F0C66E" }}>
                {node.formula}
              </code>
            </div>
          )}
        </div>
      )}

      {span ? (
        <div
          className="rounded-lg p-2.5 space-y-2"
          style={{
            backgroundColor: "#0C0906",
            border: "1px solid rgba(231,189,100,0.12)",
          }}
        >
          <div className="flex flex-wrap items-center justify-between gap-1">
            <span className="text-[11.5px] uppercase tracking-[0.16em]" style={{ color: "#A39686" }}>
              Byte-Verified Source Span
            </span>
            <span
              className="text-[11.5px] font-mono-tabular font-semibold px-1.5 py-0.5 rounded"
              style={
                span.expectedMarkup === "DELETED"
                  ? { backgroundColor: "rgba(239,68,68,0.16)", color: "#fca5a5" }
                  : span.expectedMarkup === "INSERTED"
                    ? { backgroundColor: "rgba(231,189,100,0.16)", color: "#F7F2EA" }
                    : { backgroundColor: "#211b16", color: "#CBC0B0" }
              }
            >
              {span.expectedMarkup}
            </span>
          </div>

          <div>
            <div className="text-[11.5px] uppercase tracking-[0.12em]" style={{ color: "#A39686" }}>
              Section
            </div>
            <div className="text-[11.5px] mt-0.5" style={{ color: "#F7F2EA" }}>
              {span.sectionRef}
            </div>
          </div>

          <div>
            <div className="text-[11.5px] uppercase tracking-[0.12em]" style={{ color: "#A39686" }}>
              Verbatim SEC Filing Quote
            </div>
            <blockquote className="mt-1 pl-2.5 text-[11.5px] leading-relaxed break-words" style={{ borderLeft: "2px solid rgba(231,189,100,0.45)", color: "#F7F2EA" }}>
              <span
                className={
                  span.expectedMarkup === "DELETED"
                    ? "rvm-quote-deleted"
                    : span.expectedMarkup === "INSERTED"
                      ? "rvm-quote-inserted"
                      : undefined
                }
              >
                {span.verbatimQuote}
              </span>
            </blockquote>
          </div>

          <div className="grid grid-cols-2 gap-2 text-[12px]">
            <div>
              <div className="text-[11.5px]" style={{ color: "#A39686" }}>View</div>
              <div className="font-mono-tabular" style={{ color: "#F7F2EA" }}>{span.view}</div>
            </div>
            <div>
              <div className="text-[11.5px]" style={{ color: "#A39686" }}>Raw HTML Bytes</div>
              <div className="font-mono-tabular" style={{ color: "#F7F2EA" }}>
                [{span.htmlByteStart}, {span.htmlByteEnd})
              </div>
            </div>
          </div>

          {evidence && (
            <div>
              <div className="text-[11.5px]" style={{ color: "#A39686" }}>
                HTML Tag / Style Evidence
              </div>
              <code
                className="block font-mono-tabular text-[11.5px] rounded px-2 py-1 mt-0.5 break-all"
                style={{ backgroundColor: "#130F0A", color: "#F0C66E" }}
              >
                {evidence}
              </code>
            </div>
          )}

          <div>
            <div className="text-[11.5px]" style={{ color: "#A39686" }}>
              Raw HTML Span SHA-256 (verified live)
            </div>
            <code
              className="block font-mono-tabular text-[11.5px] rounded px-2 py-1 mt-0.5 break-all"
              style={{ backgroundColor: "#130F0A", color: "#F7F2EA" }}
            >
              {span.rawHtmlSpanSha256}
            </code>
          </div>
        </div>
      ) : (
        <div
          className="rounded-lg p-2.5 text-[12px]"
          style={{
            backgroundColor: "#0C0906",
            border: "1px solid rgba(231,189,100,0.12)",
            color: "#CBC0B0",
          }}
        >
          {node.kind === "SCENARIO_INPUT"
            ? `Scenario Input (${node.scenario?.owner ?? "USER"}). Explicitly separated from verified SEC facts.`
            : "Derived Formula node — inherits byte provenance from every declared DEPENDS_ON parent."}
        </div>
      )}
    </div>
  );
}
