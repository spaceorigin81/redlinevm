import { useMemo, useState, type ReactElement } from "react";
import {
  AUTODESK_LEGEND,
  parseRedlineHtml,
  PLAIN_CONFORMED_LEGEND,
  sha256Hex,
  VISKASE_LEGEND,
  type RedlineLegendConfig,
} from "@redlinevm/core";
import { STUDIO_BUNDLE } from "../data/studio-bundle";

type SandboxLegendKey = "autodesk" | "viskase" | "plain";

const LEGEND_MAP: Record<SandboxLegendKey, RedlineLegendConfig> = {
  autodesk: AUTODESK_LEGEND,
  viskase: VISKASE_LEGEND,
  plain: PLAIN_CONFORMED_LEGEND,
};

/**
 * Naive tag-stripping preview mimicking copy/paste or BeautifulSoup `.get_text("")`
 * without inserting delimiters at inline redline tag boundaries.
 */
function stripHtmlNaive(html: string): string {
  const noBlocks = html
    .replace(/<(script|style|head|title)[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/<\/(p|div|tr|td|li|h[1-6])\s*>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "");
  // Decode common numeric & named HTML entities safely without innerHTML
  return noBlocks
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, "\"")
    .replace(/&rsquo;/gi, "\u2019")
    .replace(/&ldquo;/gi, "\u201c")
    .replace(/&rdquo;/gi, "\u201d")
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n+/g, "\n")
    .trim();
}

function renderHighlightedFusions(text: string): ReactElement[] {
  const patterns = [
    "1,500,000,0002,000,000,000",
    "or lessthat is not",
    "lessthat",
    "1821",
  ];
  const escaped = patterns.map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const re = new RegExp(`(${escaped.join("|")})`, "g");
  const parts = text.split(re);
  return parts.map((part, i) => {
    const isHit = patterns.includes(part);
    if (!isHit) return <span key={i}>{part}</span>;
    return (
      <mark
        key={i}
        className="px-1 font-semibold"
        style={{
          backgroundColor: "rgba(239,68,68,0.28)",
          color: "#fecaca",
          borderBottom: "1px solid #ef4444",
        }}
      >
        {part}
      </mark>
    );
  });
}

export function RedlineSandboxView(): ReactElement {
  const firstPreset = STUDIO_BUNDLE.sandboxPresets[0];
  const [htmlInput, setHtmlInput] = useState<string>(firstPreset?.html ?? "");
  const [legendKey, setLegendKey] = useState<SandboxLegendKey>(
    firstPreset?.legendId ?? "autodesk",
  );
  const [activePresetLabel, setActivePresetLabel] = useState<string>(
    firstPreset?.sourceRef ?? "Custom pasted HTML",
  );

  const parsed = useMemo(() => {
    const bytes = new TextEncoder().encode(htmlInput);
    const legend = LEGEND_MAP[legendKey];
    const doc = parseRedlineHtml("sandbox_input", htmlInput, bytes, legend);
    const plainNaive = stripHtmlNaive(htmlInput);
    const docHash = sha256Hex(bytes);
    return { doc, plainNaive, docHash, byteLength: bytes.byteLength };
  }, [htmlInput, legendKey]);

  const nonBoundarySegs = parsed.doc.segments.filter(
    (s) => s.htmlEvidence !== "block-boundary" && s.text.trim().length > 0,
  );
  const delCount = nonBoundarySegs.filter((s) => s.markup === "DELETED").length;
  const insCount = nonBoundarySegs.filter((s) => s.markup === "INSERTED").length;

  return (
    <div className="space-y-3 text-xs">
      {/* Presets & legend bar */}
      <div
        className="px-3.5 py-2.5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-2.5"
        style={{
          backgroundColor: "#110e0b",
          border: "1px solid rgba(231,189,100,0.16)",
        }}
      >
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[10px] font-mono-tabular uppercase tracking-[0.14em] mr-1" style={{ color: "#e7bd64" }}>
            Real SEC Presets:
          </span>
          {STUDIO_BUNDLE.sandboxPresets.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => {
                setHtmlInput(p.html);
                setLegendKey(p.legendId);
                setActivePresetLabel(p.sourceRef);
              }}
              className="px-2.5 py-1 text-[10.5px] font-mono-tabular cursor-pointer transition"
              style={
                activePresetLabel === p.sourceRef
                  ? {
                      background: "linear-gradient(135deg, #e7bd64, #a56e36)",
                      color: "#0e0904",
                      fontWeight: 600,
                    }
                  : {
                      backgroundColor: "#1c1713",
                      color: "rgba(245,244,247,0.78)",
                      border: "1px solid rgba(231,189,100,0.2)",
                    }
              }
            >
              {p.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2 text-[10.5px] font-mono-tabular shrink-0">
          <label htmlFor="sb-legend" style={{ color: "rgba(245,244,247,0.52)" }}>
            Legend:
          </label>
          <select
            id="sb-legend"
            value={legendKey}
            onChange={(e) => setLegendKey(e.target.value as SandboxLegendKey)}
            className="px-2 py-1 text-[10.5px] font-mono-tabular focus:outline-none"
            style={{
              backgroundColor: "#1c1713",
              border: "1px solid rgba(231,189,100,0.28)",
              color: "#f7e6c4",
            }}
          >
            <option value="autodesk">AUTODESK_LEGEND</option>
            <option value="viskase">VISKASE_LEGEND</option>
            <option value="plain">PLAIN_CONFORMED</option>
          </select>
        </div>
      </div>

      {/* Paste box */}
      <div style={{ backgroundColor: "#1c1713", border: "1px solid rgba(231,189,100,0.14)" }}>
        <div
          className="px-3 py-1.5 flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono-tabular"
          style={{ borderBottom: "1px solid rgba(231,189,100,0.12)", color: "rgba(245,244,247,0.56)", backgroundColor: "#14100d" }}
        >
          <span>RAW SEC REDLINE HTML INPUT · {activePresetLabel}</span>
          <span>
            {parsed.byteLength} bytes · SHA-256{" "}
            <span style={{ color: "#f7e6c4" }}>{parsed.docHash.slice(0, 16)}…</span>
          </span>
        </div>
        <textarea
          aria-label="Paste raw SEC redline HTML"
          value={htmlInput}
          onChange={(e) => {
            setHtmlInput(e.target.value);
            setActivePresetLabel("Custom pasted HTML");
          }}
          rows={4}
          spellCheck={false}
          className="w-full p-3 text-[11px] font-mono-tabular leading-relaxed focus:outline-none resize-y"
          style={{
            backgroundColor: "#0e0904",
            color: "rgba(245,244,247,0.84)",
          }}
        />
      </div>

      {/* 3-Way Live Comparison */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-2.5">
        <div
          className="p-3 space-y-1.5"
          style={{
            backgroundColor: "rgba(239,68,68,0.05)",
            border: "1px solid rgba(239,68,68,0.32)",
          }}
        >
          <div className="text-[9.5px] font-mono-tabular uppercase tracking-[0.14em] font-semibold" style={{ color: "#ef4444" }}>
            1 · Plain-Text Fetch (Broken)
          </div>
          <div className="text-[11px] font-mono-tabular leading-relaxed whitespace-pre-wrap break-words" style={{ color: "rgba(245,244,247,0.82)" }}>
            {renderHighlightedFusions(parsed.plainNaive || "(empty)")}
          </div>
        </div>

        <div
          className="p-3 space-y-1.5"
          style={{
            backgroundColor: "#1c1713",
            border: "1px solid rgba(231,189,100,0.18)",
          }}
        >
          <div className="text-[9.5px] font-mono-tabular uppercase tracking-[0.14em] font-semibold" style={{ color: "#fca5a5" }}>
            2 · Reconstructed Base (INSERTED stripped)
          </div>
          <div className="text-[11px] font-mono-tabular leading-relaxed whitespace-pre-wrap break-words" style={{ color: "rgba(245,244,247,0.82)" }}>
            {nonBoundarySegs
              .filter((s) => s.markup !== "INSERTED")
              .map((s, i) =>
                s.markup === "DELETED" ? (
                  <span key={i} className="line-through" style={{ color: "#ef4444" }}>
                    {s.text}
                  </span>
                ) : (
                  <span key={i}>{s.text}</span>
                ),
              )}
          </div>
        </div>

        <div
          className="p-3 space-y-1.5"
          style={{
            backgroundColor: "rgba(231,189,100,0.05)",
            border: "1px solid rgba(231,189,100,0.32)",
          }}
        >
          <div className="text-[9.5px] font-mono-tabular uppercase tracking-[0.14em] font-semibold" style={{ color: "#e7bd64" }}>
            3 · Active Amended (DELETED stripped)
          </div>
          <div className="text-[11px] font-mono-tabular leading-relaxed whitespace-pre-wrap break-words" style={{ color: "#f5f4f7" }}>
            {nonBoundarySegs
              .filter((s) => s.markup !== "DELETED")
              .map((s, i) =>
                s.markup === "INSERTED" ? (
                  <span
                    key={i}
                    style={{
                      color: "#f7e6c4",
                      textDecorationLine: "underline",
                      textDecorationStyle: "double",
                      textDecorationColor: "#e7bd64",
                      textUnderlineOffset: "3px",
                    }}
                  >
                    {s.text}
                  </span>
                ) : (
                  <span key={i}>{s.text}</span>
                ),
              )}
          </div>
        </div>
      </div>

      {/* Live Segment Byte-Offset & SHA-256 Table */}
      <div style={{ backgroundColor: "#1c1713", border: "1px solid rgba(231,189,100,0.14)" }}>
        <div
          className="px-3 py-1.5 flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono-tabular"
          style={{ borderBottom: "1px solid rgba(231,189,100,0.12)", color: "rgba(245,244,247,0.56)", backgroundColor: "#14100d" }}
        >
          <span>PARSED SEGMENTS ({nonBoundarySegs.length})</span>
          <span>
            <span style={{ color: "#ef4444" }}>DELETED={delCount}</span> ·{" "}
            <span style={{ color: "#e7bd64" }}>INSERTED={insCount}</span> · runs live via @redlinevm/core
          </span>
        </div>
        <div className="overflow-x-auto max-h-[190px] overflow-y-auto rvm-scroll">
          <table className="w-full text-left border-collapse text-[10px] font-mono-tabular">
            <thead style={{ color: "rgba(245,244,247,0.45)", borderBottom: "1px solid rgba(231,189,100,0.1)" }}>
              <tr>
                <th className="py-1.5 px-2.5 font-medium">Markup</th>
                <th className="py-1.5 px-2.5 font-medium">Text</th>
                <th className="py-1.5 px-2.5 font-medium">HTML Bytes</th>
                <th className="py-1.5 px-2.5 font-medium">Evidence</th>
                <th className="py-1.5 px-2.5 font-medium">SHA-256</th>
              </tr>
            </thead>
            <tbody>
              {nonBoundarySegs.slice(0, 24).map((s, idx) => (
                <tr key={idx} style={{ borderBottom: "1px solid rgba(231,189,100,0.06)" }}>
                  <td
                    className="py-1.5 px-2.5 whitespace-nowrap font-semibold"
                    style={{
                      color:
                        s.markup === "DELETED"
                          ? "#ef4444"
                          : s.markup === "INSERTED"
                            ? "#e7bd64"
                            : "rgba(245,244,247,0.58)",
                    }}
                  >
                    {s.markup}
                  </td>
                  <td className="py-1.5 px-2.5 max-w-[220px] truncate" style={{ color: "#f5f4f7" }}>
                    {s.text.trim()}
                  </td>
                  <td className="py-1.5 px-2.5 whitespace-nowrap" style={{ color: "rgba(245,244,247,0.62)" }}>
                    [{s.htmlByteStart}..{s.htmlByteEnd}]
                  </td>
                  <td className="py-1.5 px-2.5 max-w-[180px] truncate" style={{ color: "rgba(245,244,247,0.5)" }}>
                    {s.htmlEvidence}
                  </td>
                  <td className="py-1.5 px-2.5 whitespace-nowrap" style={{ color: "#f7e6c4" }}>
                    {s.rawHtmlSpanSha256.slice(0, 12)}…
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
