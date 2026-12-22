import { useEffect, useState, type DragEvent, type ReactElement } from "react";
import { AUTODESK_LEGEND, parseRedlineHtml, sha256Hex } from "@redlinevm/core";
import { STUDIO_BUNDLE } from "../data/studio-bundle";

const ENGINE_URL = (
  import.meta.env.VITE_ENGINE_API_URL as string | undefined
)?.replace(/\/$/, "") || "https://redlinevm-engine.vercel.app";

interface ReconstructResult {
  doc_id: string;
  source_format: string;
  doc_sha256: string;
  byte_length: number;
  page_count: number;
  stats: {
    total_spans: number;
    deleted_spans: number;
    inserted_spans: number;
    unchanged_spans: number;
    comments: number;
  };
  sample_deleted: string[];
  sample_inserted: string[];
  warnings: string[];
}

export function UniversalCompilerView(): ReactElement {
  const snap = STUDIO_BUNDLE.engineSnapshots;
  const [engineOnline, setEngineOnline] = useState<boolean>(false);
  const [engineCaps, setEngineCaps] = useState<string>("");
  const [busy, setBusy] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string>("");
  const [dragOver, setDragOver] = useState<boolean>(false);
  const [uploadResult, setUploadResult] = useState<ReconstructResult | null>(null);

  useEffect(() => {
    let cancelled = false;
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => ctrl.abort(), 5000);
    fetch(`${ENGINE_URL}/health`, { signal: ctrl.signal })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error("unhealthy"))))
      .then((data: { status?: string; capabilities?: Record<string, unknown> }) => {
        if (cancelled) return;
        if (data.status === "ok") {
          setEngineOnline(true);
          const nli = String(data.capabilities?.nli_backend ?? "deterministic");
          setEngineCaps(`PyMuPDF · OOXML · Z3 · ${nli}`);
        }
      })
      .catch(() => {
        if (!cancelled) setEngineOnline(false);
      })
      .finally(() => window.clearTimeout(timer));
    return () => {
      cancelled = true;
      ctrl.abort();
      window.clearTimeout(timer);
    };
  }, []);

  async function processFile(file: File): Promise<void> {
    setErrorMsg("");
    setBusy(true);
    try {
      const lower = file.name.toLowerCase();
      if (lower.endsWith(".htm") || lower.endsWith(".html")) {
        // Parse .htm natively inside the browser via @redlinevm/core (zero backend needed!)
        const buf = new Uint8Array(await file.arrayBuffer());
        const html = new TextDecoder("utf-8").decode(buf);
        const doc = parseRedlineHtml(file.name, html, buf, AUTODESK_LEGEND);
        setUploadResult({
          doc_id: doc.docId,
          source_format: "html (@redlinevm/core local)",
          doc_sha256: sha256Hex(buf),
          byte_length: buf.byteLength,
          page_count: 1,
          stats: {
            total_spans: doc.segments.length,
            deleted_spans: doc.segments.filter((s) => s.markup === "DELETED").length,
            inserted_spans: doc.segments.filter((s) => s.markup === "INSERTED").length,
            unchanged_spans: doc.segments.filter((s) => s.markup === "UNCHANGED").length,
            comments: 0,
          },
          sample_deleted: doc.segments
            .filter((s) => s.markup === "DELETED" && s.text.trim().length > 2)
            .slice(0, 8)
            .map((s) => s.text.trim()),
          sample_inserted: doc.segments
            .filter((s) => s.markup === "INSERTED" && s.text.trim().length > 2)
            .slice(0, 8)
            .map((s) => s.text.trim()),
          warnings: [],
        });
        return;
      }

      if (!engineOnline) {
        setErrorMsg(
          `Python engine offline at ${ENGINE_URL}. Start it with 'uvicorn redline_engine.api:app' or deploy services/engine (Render/Vercel) to parse live .pdf/.docx files. Showing verified pre-computed snapshots below.`,
        );
        return;
      }

      const fd = new FormData();
      fd.append("file", file);
      const res = await fetch(`${ENGINE_URL}/reconstruct`, {
        method: "POST",
        body: fd,
      });
      if (!res.ok) {
        const text = await res.text();
        throw new Error(`HTTP ${res.status}: ${text.slice(0, 180)}`);
      }
      const data = (await res.json()) as ReconstructResult;
      setUploadResult(data);
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  function onDrop(e: DragEvent<HTMLDivElement>): void {
    e.preventDefault();
    setDragOver(false);
    const f = e.dataTransfer.files?.[0];
    if (f) void processFile(f);
  }

  const activeDoc: ReconstructResult | null =
    uploadResult ??
    (snap
      ? {
          doc_id: snap.autodeskPdfOracle.docId,
          source_format: snap.autodeskPdfOracle.sourceFormat,
          doc_sha256: snap.autodeskPdfOracle.docSha256,
          byte_length: snap.autodeskPdfOracle.byteLength,
          page_count: snap.autodeskPdfOracle.pageCount,
          stats: snap.autodeskPdfOracle.stats,
          sample_deleted: snap.autodeskPdfOracle.sampleDeleted,
          sample_inserted: snap.autodeskPdfOracle.sampleInserted,
          warnings: snap.autodeskPdfOracle.warnings,
        }
      : null);

  const br = snap?.stealthBlastRadius;

  return (
    <div className="space-y-3 text-xs">
      {/* Live Engine Status + Dropzone */}
      <div
        className="p-3.5 space-y-2.5"
        style={{ backgroundColor: "#110e0b", border: "1px solid rgba(231,189,100,0.2)" }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-[13px] font-medium" style={{ color: "#f5f4f7" }}>
              Universal Redline Compiler (.pdf · .docx · .htm)
            </h3>
            <p className="text-[10.5px] mt-0.5" style={{ color: "rgba(245,244,247,0.56)" }}>
              Drop flattened vector-redline PDFs, Word Track Changes (<code className="font-mono-tabular">.docx</code>), or SEC <code className="font-mono-tabular">.htm</code> filings.
            </p>
          </div>
          <span
            className="text-[9.5px] font-mono-tabular px-2 py-0.5 font-semibold"
            style={
              engineOnline
                ? { backgroundColor: "rgba(231,189,100,0.18)", color: "#f7e6c4", border: "1px solid rgba(231,189,100,0.45)" }
                : { backgroundColor: "#1c1713", color: "rgba(245,244,247,0.62)", border: "1px solid rgba(231,189,100,0.18)" }
            }
          >
            {engineOnline ? `LIVE PYTHON ENGINE · ${engineCaps}` : "OFFLINE SNAPSHOT FALLBACK"}
          </span>
        </div>

        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={onDrop}
          className="p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 transition"
          style={{
            backgroundColor: dragOver ? "rgba(231,189,100,0.1)" : "#171310",
            border: dragOver ? "1px dashed #e7bd64" : "1px dashed rgba(231,189,100,0.28)",
          }}
        >
          <div className="space-y-0.5">
            <div className="font-medium" style={{ color: "#f7e6c4" }}>
              {busy ? "Reconstructing redline spans…" : "Drag & drop any .pdf, .docx, or .htm contract"}
            </div>
            <div className="text-[10px] font-mono-tabular" style={{ color: "rgba(245,244,247,0.48)" }}>
              .htm runs locally in-browser · .pdf / .docx call {ENGINE_URL}/reconstruct
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <label
              className="px-3 py-1.5 text-[10.5px] font-mono-tabular font-semibold cursor-pointer"
              style={{
                background: "linear-gradient(135deg, #e7bd64, #a56e36)",
                color: "#0e0904",
              }}
            >
              Choose File
              <input
                type="file"
                accept=".pdf,.docx,.htm,.html"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void processFile(f);
                }}
              />
            </label>
            {uploadResult && (
              <button
                type="button"
                onClick={() => {
                  setUploadResult(null);
                  setErrorMsg("");
                }}
                className="px-2.5 py-1.5 text-[10.5px] font-mono-tabular cursor-pointer"
                style={{
                  backgroundColor: "#1c1713",
                  color: "#f5f4f7",
                  border: "1px solid rgba(231,189,100,0.22)",
                }}
              >
                Reset to Autodesk PDF Oracle
              </button>
            )}
          </div>
        </div>

        {errorMsg && (
          <div
            className="px-3 py-2 text-[10.5px] font-mono-tabular"
            style={{
              backgroundColor: "rgba(245,158,11,0.08)",
              border: "1px solid rgba(245,158,11,0.34)",
              color: "#fde68a",
            }}
          >
            {errorMsg}
          </div>
        )}
      </div>

      {/* Active Vector/OOXML/HTML Extraction Stats */}
      {activeDoc && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-3">
          <div
            className="lg:col-span-6 p-3.5 space-y-2.5"
            style={{ backgroundColor: "#1c1713", border: "1px solid rgba(231,189,100,0.18)" }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-[11px] font-mono-tabular uppercase tracking-[0.12em]" style={{ color: "#e7bd64" }}>
                {activeDoc.doc_id} · {activeDoc.source_format}
              </div>
              <span className="text-[9.5px] font-mono-tabular" style={{ color: "rgba(245,244,247,0.48)" }}>
                {activeDoc.page_count} page(s) · {activeDoc.byte_length.toLocaleString("en-US")} bytes
              </span>
            </div>
            <div className="grid grid-cols-4 gap-2 font-mono-tabular">
              <div className="p-2" style={{ backgroundColor: "#110e0b" }}>
                <div className="text-[9px]" style={{ color: "rgba(245,244,247,0.45)" }}>TOTAL</div>
                <div className="text-sm font-medium mt-0.5" style={{ color: "#f5f4f7" }}>
                  {activeDoc.stats.total_spans.toLocaleString()}
                </div>
              </div>
              <div className="p-2" style={{ backgroundColor: "#110e0b" }}>
                <div className="text-[9px]" style={{ color: "#fca5a5" }}>DELETED</div>
                <div className="text-sm font-medium mt-0.5" style={{ color: "#ef4444" }}>
                  {activeDoc.stats.deleted_spans.toLocaleString()}
                </div>
              </div>
              <div className="p-2" style={{ backgroundColor: "#110e0b" }}>
                <div className="text-[9px]" style={{ color: "#e7bd64" }}>INSERTED</div>
                <div className="text-sm font-medium mt-0.5" style={{ color: "#f7e6c4" }}>
                  {activeDoc.stats.inserted_spans.toLocaleString()}
                </div>
              </div>
              <div className="p-2" style={{ backgroundColor: "#110e0b" }}>
                <div className="text-[9px]" style={{ color: "rgba(245,244,247,0.45)" }}>SHA-256</div>
                <div className="text-[10.5px] font-medium mt-1 truncate" style={{ color: "#e7bd64" }}>
                  {activeDoc.doc_sha256.slice(0, 10)}…
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[10px] font-mono-tabular">
              <div className="p-2 space-y-1" style={{ backgroundColor: "rgba(239,68,68,0.05)", border: "1px solid rgba(239,68,68,0.22)" }}>
                <div className="uppercase text-[9px]" style={{ color: "#ef4444" }}>Sample DELETED (Vector Mid-Band)</div>
                {activeDoc.sample_deleted.slice(0, 4).map((t, i) => (
                  <div key={i} className="line-through truncate" style={{ color: "#fca5a5" }}>
                    {t}
                  </div>
                ))}
              </div>
              <div className="p-2 space-y-1" style={{ backgroundColor: "rgba(231,189,100,0.05)", border: "1px solid rgba(231,189,100,0.22)" }}>
                <div className="uppercase text-[9px]" style={{ color: "#e7bd64" }}>Sample INSERTED (Double-Underline)</div>
                {activeDoc.sample_inserted.slice(0, 4).map((t, i) => (
                  <div
                    key={i}
                    className="truncate"
                    style={{
                      color: "#f7e6c4",
                      textDecorationLine: "underline",
                      textDecorationStyle: "double",
                      textDecorationColor: "#e7bd64",
                    }}
                  >
                    {t}
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* Pillar 2: Stealth Blast-Radius Symbol Graph */}
          {br && (
            <div
              className="lg:col-span-6 p-3.5 space-y-2.5"
              style={{ backgroundColor: "#1c1713", border: "1px solid rgba(231,189,100,0.18)" }}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-[11px] font-mono-tabular uppercase tracking-[0.12em]" style={{ color: "#e7bd64" }}>
                    Stealth Blast-Radius · “{br.editedTerm}”
                  </div>
                  <div className="text-[10px] font-mono-tabular mt-0.5" style={{ color: "rgba(245,244,247,0.48)" }}>
                    {br.report.total_nodes} symbol nodes · {br.report.total_edges} edges · {br.shift.backend} classifier
                  </div>
                </div>
                <div className="text-right font-mono-tabular">
                  <div
                    className="text-[10px] px-2 py-0.5 font-semibold"
                    style={{ backgroundColor: "rgba(239,68,68,0.14)", color: "#fecaca", border: "1px solid rgba(239,68,68,0.38)" }}
                  >
                    {br.shift.label}
                  </div>
                  <div className="text-[10px] mt-0.5" style={{ color: "#f7e6c4" }}>
                    Risk Score: {br.shift.stealth_risk_score.toFixed(1)}
                  </div>
                </div>
              </div>

              <div className="space-y-1.5 max-h-[215px] overflow-y-auto rvm-scroll text-[10.5px]">
                <div className="text-[9.5px] font-mono-tabular uppercase" style={{ color: "#fca5a5" }}>
                  1-Hop Direct Unmarked References ({br.report.direct_hits_1hop.length})
                </div>
                {br.report.direct_hits_1hop.map((h) => (
                  <div
                    key={h.target_id}
                    className="p-2"
                    style={{ backgroundColor: "#110e0b", borderLeft: "2px solid #ef4444" }}
                  >
                    <div className="font-mono-tabular font-semibold" style={{ color: "#f7e6c4" }}>
                      {h.target_label}
                    </div>
                    <div className="text-[10px] mt-0.5 line-clamp-2" style={{ color: "rgba(245,244,247,0.62)" }}>
                      {h.snippet}
                    </div>
                  </div>
                ))}
                <div className="text-[9.5px] font-mono-tabular uppercase pt-1" style={{ color: "#fde68a" }}>
                  2-Hop Indirect Ripples ({br.report.indirect_hits_2hop.length})
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {br.report.indirect_hits_2hop.map((h) => (
                    <span
                      key={h.target_id}
                      className="px-2 py-0.5 text-[10px] font-mono-tabular"
                      style={{
                        backgroundColor: "#110e0b",
                        border: "1px solid rgba(245,158,11,0.3)",
                        color: "#fde68a",
                      }}
                    >
                      {h.target_label}
                    </span>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
