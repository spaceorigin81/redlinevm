import { useState, type DragEvent, type ReactElement } from "react";
import {
  AUTODESK_LEGEND,
  parseDocxRedlineBytes,
  parseRedlineHtml,
  sha256Hex,
} from "@redlinevm/core";
import { STUDIO_BUNDLE } from "../data/studio-bundle";
import { downloadAuditBriefHtml } from "../lib/audit-brief";

export type EngineStatus = "waking" | "online" | "offline";

interface UniversalCompilerViewProps {
  engineStatus: EngineStatus;
  engineCaps: string;
  engineUrl: string;
}

interface Z3AuditPayload {
  has_v1_v2_deltas: boolean;
  covenants: Array<{
    var_name: string;
    label: string;
    category: string;
    unit: string;
    section_ref: string;
    base_value: number | null;
    amended_value: number | null;
    verbatim_quote: string;
  }>;
  non_formalizable_clauses: Array<{
    term: string;
    section_ref: string;
    verbatim_quote: string;
  }>;
  audit: {
    status: "SAT" | "UNSAT" | "UNKNOWN";
    summary: string;
    unsat_core: Array<{
      constraint_id: string;
      label: string;
      section_ref: string;
      verbatim_quote: string;
    }>;
    counterfactual_repairs: Array<{
      strategy: string;
      adjustments: Record<string, { requested: number | string; nearest_valid: number | string; delta: number }>;
    }>;
  };
}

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
  meta?: {
    silent_edits_count?: number;
    v1_name?: string;
    v2_name?: string;
  } | undefined;
  z3_audit?: Z3AuditPayload | undefined;
  rawDocxBytes?: Uint8Array | undefined;
}

type PresetId = "autodesk_pdf" | "saas_msa" | "lease_fee" | "silent_msa";

export function UniversalCompilerView({
  engineStatus,
  engineCaps,
  engineUrl,
}: UniversalCompilerViewProps): ReactElement {
  const snap = STUDIO_BUNDLE.engineSnapshots;
  const [mode, setMode] = useState<"single" | "diff">("single");
  const [activePreset, setActivePreset] = useState<PresetId>("autodesk_pdf");
  const [busy, setBusy] = useState<boolean>(false);
  const [annotating, setAnnotating] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string>("");
  const [dragOver, setDragOver] = useState<boolean>(false);
  const [uploadResult, setUploadResult] = useState<ReconstructResult | null>(null);
  const [diffV1, setDiffV1] = useState<File | null>(null);
  const [diffV2, setDiffV2] = useState<File | null>(null);

  async function runSingleFile(file: File): Promise<void> {
    setErrorMsg("");
    setBusy(true);
    try {
      const lower = file.name.toLowerCase();
      const buf = new Uint8Array(await file.arrayBuffer());

      if (lower.endsWith(".htm") || lower.endsWith(".html")) {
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

      if (lower.endsWith(".docx")) {
        // 1. Parse instantaneously in-browser (<50ms, zero uploads/cold starts!)
        const local = parseDocxRedlineBytes(file.name, buf);
        const localResult: ReconstructResult = {
          doc_id: local.document.docId,
          source_format: "docx_ooxml (@redlinevm/core local)",
          doc_sha256: local.document.docSha256,
          byte_length: local.byteLength,
          page_count: 1,
          stats: {
            total_spans: local.document.segments.length,
            deleted_spans: local.deletedCount,
            inserted_spans: local.insertedCount,
            unchanged_spans: local.unchangedCount,
            comments: local.comments.length,
          },
          sample_deleted: local.document.segments
            .filter((s) => s.markup === "DELETED" && s.text.trim().length > 1)
            .slice(0, 8)
            .map((s) => s.text.trim()),
          sample_inserted: local.document.segments
            .filter((s) => s.markup === "INSERTED" && s.text.trim().length > 1)
            .slice(0, 8)
            .map((s) => s.text.trim()),
          warnings: [],
          rawDocxBytes: buf,
        };
        setUploadResult(localResult);

        // 2. If cloud Z3 engine is online, enrich automatically with full Z3 covenant audit
        if (engineStatus === "online") {
          const fd = new FormData();
          fd.append("file", file);
          fetch(`${engineUrl}/reconstruct`, { method: "POST", body: fd })
            .then((r) => (r.ok ? r.json() : null))
            .then((data: ReconstructResult | null) => {
              if (data) setUploadResult({ ...data, rawDocxBytes: buf });
            })
            .catch(() => {
              /* local result stays displayed seamlessly */
            });
        }
        return;
      }

      if (engineStatus !== "online") {
        setErrorMsg(
          `Cloud PDF engine is ${engineStatus === "waking" ? "still waking up" : "unavailable"} for ${file.name}. Try .docx or .htm for instant zero-server local parsing, or retry in a moment.`,
        );
        return;
      }

      const fd = new FormData();
      fd.append("file", file);
      const res = await fetch(`${engineUrl}/reconstruct`, { method: "POST", body: fd });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 180)}`);
      }
      const data = (await res.json()) as ReconstructResult;
      setUploadResult(data);
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function runCompareFiles(): Promise<void> {
    if (!diffV1 || !diffV2) return;
    setErrorMsg("");
    if (engineStatus !== "online") {
      setErrorMsg("2-Doc Silent-Edit Diff requires the cloud Python engine. Click the 'Silent-Edit MSA (v1 vs v2)' preset to inspect the verified snapshot while it wakes.");
      return;
    }
    setBusy(true);
    try {
      const fd = new FormData();
      fd.append("v1", diffV1);
      fd.append("v2", diffV2);
      const res = await fetch(`${engineUrl}/compare`, { method: "POST", body: fd });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 180)}`);
      }
      const data = (await res.json()) as ReconstructResult;
      setUploadResult(data);
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function loadPreset(id: PresetId): Promise<void> {
    setErrorMsg("");
    setActivePreset(id);
    if (id === "autodesk_pdf") {
      setMode("single");
      setUploadResult(null);
      return;
    }

    if (id === "silent_msa") {
      setMode("diff");
      const p = snap?.v1Presets?.silentEditDiff;
      if (p) {
        setUploadResult({
          doc_id: p.docId,
          source_format: "silent_edit_2doc_diff",
          doc_sha256: p.docSha256,
          byte_length: 3482,
          page_count: 1,
          stats: p.stats,
          sample_deleted: p.sampleDeleted,
          sample_inserted: p.sampleInserted,
          warnings: [`Detected ${p.meta?.silent_edits_count ?? 3} silent edits with Track Changes stripped.`],
          meta: p.meta,
          z3_audit: p.z3Audit,
        });
      }
      return;
    }

    setMode("single");
    const filename = id === "saas_msa" ? "saas_msa_redline.docx" : "lease_fee_amendment.docx";
    const snapPreset = id === "saas_msa" ? snap?.v1Presets?.saasMsa : snap?.v1Presets?.leaseFee;
    setBusy(true);
    try {
      const resp = await fetch(`/examples/${filename}`);
      if (!resp.ok) throw new Error(`Preset fetch failed: ${filename}`);
      const buf = new Uint8Array(await resp.arrayBuffer());
      const local = parseDocxRedlineBytes(filename, buf);
      setUploadResult({
        doc_id: local.document.docId,
        source_format: "docx_ooxml (@redlinevm/core local + Z3)",
        doc_sha256: local.document.docSha256,
        byte_length: local.byteLength,
        page_count: 1,
        stats: {
          total_spans: local.document.segments.length,
          deleted_spans: local.deletedCount,
          inserted_spans: local.insertedCount,
          unchanged_spans: local.unchangedCount,
          comments: local.comments.length,
        },
        sample_deleted: snapPreset?.sampleDeleted ?? local.document.segments.filter((s) => s.markup === "DELETED").map((s) => s.text.trim()),
        sample_inserted: snapPreset?.sampleInserted ?? local.document.segments.filter((s) => s.markup === "INSERTED").map((s) => s.text.trim()),
        warnings: [],
        z3_audit: snapPreset?.z3Audit,
        rawDocxBytes: buf,
      });
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleDownloadAnnotatedDocx(): Promise<void> {
    if (!activeDoc) return;
    setErrorMsg("");
    setAnnotating(true);
    try {
      let bytes = activeDoc.rawDocxBytes;
      let fname = activeDoc.doc_id.endsWith(".docx") ? activeDoc.doc_id : "saas_msa_redline.docx";
      if (!bytes) {
        const resp = await fetch("/examples/saas_msa_redline.docx");
        if (!resp.ok) throw new Error("Upload a .docx file first to inject Word margin comments.");
        bytes = new Uint8Array(await resp.arrayBuffer());
        fname = "saas_msa_redline.docx";
      }
      if (engineStatus !== "online") {
        throw new Error("Cloud Python engine is waking up — wait a few seconds for 'Cloud Engine Ready' to download annotated .docx with Word margin comments.");
      }
      const fd = new FormData();
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      fd.append(
        "file",
        new Blob([copy], {
          type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        }),
        fname,
      );
      const res = await fetch(`${engineUrl}/annotate-docx`, { method: "POST", body: fd });
      if (!res.ok) throw new Error(`Annotator failed: HTTP ${res.status}`);
      const outBlob = await res.blob();
      const url = URL.createObjectURL(outBlob);
      const a = document.createElement("a");
      a.href = url;
      a.download = fname.replace(/\.docx$/i, "_annotated.docx");
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setAnnotating(false);
    }
  }

  function handleDownloadBrief(): void {
    if (!activeDoc) return;
    downloadAuditBriefHtml({
      docId: activeDoc.doc_id,
      sourceFormat: activeDoc.source_format,
      docSha256: activeDoc.doc_sha256,
      byteLength: activeDoc.byte_length,
      pageCount: activeDoc.page_count,
      stats: activeDoc.stats,
      sampleDeleted: activeDoc.sample_deleted,
      sampleInserted: activeDoc.sample_inserted,
      z3Status: activeDoc.z3_audit?.audit.status,
      z3Summary: activeDoc.z3_audit?.audit.summary,
      unsatCore: activeDoc.z3_audit?.audit.unsat_core,
      repairs: activeDoc.z3_audit?.audit.counterfactual_repairs,
      nonFormalizable: activeDoc.z3_audit?.non_formalizable_clauses,
    });
  }

  function onDrop(e: DragEvent<HTMLDivElement>): void {
    e.preventDefault();
    setDragOver(false);
    const f = e.dataTransfer.files?.[0];
    if (f) void runSingleFile(f);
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

  const badgeStyle =
    engineStatus === "online"
      ? { backgroundColor: "rgba(231,189,100,0.18)", color: "#F7F2EA", border: "1px solid rgba(231,189,100,0.45)" }
      : engineStatus === "waking"
        ? { backgroundColor: "rgba(245,158,11,0.1)", color: "#fde68a", border: "1px solid rgba(245,158,11,0.34)" }
        : { backgroundColor: "#130F0A", color: "#CBC0B0", border: "1px solid rgba(231,189,100,0.18)" };

  const badgeText =
    engineStatus === "online"
      ? `CLOUD ENGINE READY · ${engineCaps}`
      : engineStatus === "waking"
        ? "Waking Cloud PDF/Z3 Engine…"
        : "Browser-Local Mode (.docx & .htm Instant)";

  return (
    <div className="space-y-3 text-[14px]">
      {/* Header + Mode Switch + Presets */}
      <div
        className="p-3.5 space-y-2.5"
        style={{ backgroundColor: "#0C0906", border: "1px solid rgba(231,189,100,0.2)" }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-[14.5px] font-medium" style={{ color: "#F7F2EA" }}>
              Universal Redline &amp; Silent-Edit Compiler
            </h3>
            <p className="text-[12px] mt-0.5" style={{ color: "#CBC0B0" }}>
              Single redlines (<code className="font-mono-tabular">.docx</code> &amp; <code className="font-mono-tabular">.htm</code> parse <strong>locally in &lt;50ms</strong>) or clean-vs-clean 2-document silent-edit diff.
            </p>
          </div>
          <span className="text-[11.5px] font-mono-tabular px-2 py-0.5 font-semibold" style={badgeStyle}>
            {badgeText}
          </span>
        </div>

        {/* Mode toggle + 4 one-click real-world presets */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex rounded-lg p-0.5" style={{ backgroundColor: "#171310", border: "1px solid rgba(231,189,100,0.18)" }}>
            <button
              type="button"
              onClick={() => setMode("single")}
              className="px-2.5 py-1 text-[11.5px] font-mono-tabular cursor-pointer rounded-md"
              style={mode === "single" ? { backgroundColor: "#262019", color: "#F7F2EA" } : { color: "#A39686" }}
            >
              Single Redline (.pdf/.docx/.htm)
            </button>
            <button
              type="button"
              onClick={() => setMode("diff")}
              className="px-2.5 py-1 text-[11.5px] font-mono-tabular cursor-pointer rounded-md"
              style={mode === "diff" ? { backgroundColor: "#262019", color: "#F7F2EA" } : { color: "#A39686" }}
            >
              Silent-Edit 2-Doc Diff (v1 vs v2)
            </button>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {(
              [
                ["autodesk_pdf", "Autodesk 89p PDF"],
                ["saas_msa", "SaaS MSA (.docx)"],
                ["lease_fee", "Lease Fee Cap (.docx)"],
                ["silent_msa", "Silent-Edit MSA (v1 vs v2)"],
              ] as Array<[PresetId, string]>
            ).map(([pid, label]) => (
              <button
                key={pid}
                type="button"
                onClick={() => void loadPreset(pid)}
                className="px-2 py-1 text-[11.5px] font-mono-tabular cursor-pointer transition"
                style={
                  activePreset === pid
                    ? { background: "linear-gradient(135deg, #F0C66E, #a56e36)", color: "#0e0904", fontWeight: 600 }
                    : { backgroundColor: "#130F0A", color: "#F7F2EA", border: "1px solid rgba(231,189,100,0.18)" }
                }
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {/* Upload Area */}
        {mode === "single" ? (
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={onDrop}
            className="p-3.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 transition"
            style={{
              backgroundColor: dragOver ? "rgba(231,189,100,0.1)" : "#171310",
              border: dragOver ? "1px dashed #F0C66E" : "1px dashed rgba(231,189,100,0.28)",
            }}
          >
            <div className="space-y-0.5">
              <div className="font-medium" style={{ color: "#F7F2EA" }}>
                {busy ? "Reconstructing redline spans…" : "Drop any .docx, .htm, or flattened .pdf contract"}
              </div>
              <div className="text-[11.5px] font-mono-tabular" style={{ color: "#A39686" }}>
                .docx &amp; .htm parse locally in browser · .pdf + Z3 + Word comments use {engineUrl}
              </div>
            </div>
            <label
              className="px-3 py-1.5 text-[12px] font-mono-tabular font-semibold cursor-pointer shrink-0"
              style={{ background: "linear-gradient(135deg, #F0C66E, #a56e36)", color: "#0e0904" }}
            >
              Choose File
              <input
                type="file"
                accept=".pdf,.docx,.htm,.html"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void runSingleFile(f);
                }}
              />
            </label>
          </div>
        ) : (
          <div
            className="p-3.5 grid grid-cols-1 sm:grid-cols-3 gap-2.5 items-center"
            style={{ backgroundColor: "#171310", border: "1px dashed rgba(231,189,100,0.28)" }}
          >
            <label className="px-2.5 py-2 text-[11.5px] font-mono-tabular cursor-pointer block truncate" style={{ backgroundColor: "#0C0906", border: "1px solid rgba(231,189,100,0.2)", color: "#F7F2EA" }}>
              {diffV1 ? `v1: ${diffV1.name}` : "Upload Clean v1 (.pdf/.docx/.htm)"}
              <input type="file" accept=".pdf,.docx,.htm,.html,.txt" className="hidden" onChange={(e) => setDiffV1(e.target.files?.[0] ?? null)} />
            </label>
            <label className="px-2.5 py-2 text-[11.5px] font-mono-tabular cursor-pointer block truncate" style={{ backgroundColor: "#0C0906", border: "1px solid rgba(231,189,100,0.2)", color: "#F7F2EA" }}>
              {diffV2 ? `v2: ${diffV2.name}` : "Upload Clean v2 (.pdf/.docx/.htm)"}
              <input type="file" accept=".pdf,.docx,.htm,.html,.txt" className="hidden" onChange={(e) => setDiffV2(e.target.files?.[0] ?? null)} />
            </label>
            <button
              type="button"
              disabled={!diffV1 || !diffV2 || busy}
              onClick={() => void runCompareFiles()}
              className="px-3 py-2 text-[12px] font-mono-tabular font-semibold cursor-pointer disabled:opacity-45"
              style={{ background: "linear-gradient(135deg, #F0C66E, #a56e36)", color: "#0e0904" }}
            >
              {busy ? "Diffing…" : "Catch Silent Edits →"}
            </button>
          </div>
        )}

        {errorMsg && (
          <div className="px-3 py-2 text-[12px] font-mono-tabular" style={{ backgroundColor: "rgba(245,158,11,0.08)", border: "1px solid rgba(245,158,11,0.34)", color: "#fde68a" }}>
            {errorMsg}
          </div>
        )}
      </div>

      {/* Results & Deliverable Export Bar */}
      {activeDoc && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-3">
          <div
            className="lg:col-span-6 p-3.5 space-y-2.5"
            style={{ backgroundColor: "#130F0A", border: "1px solid rgba(231,189,100,0.18)" }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-[12px] font-mono-tabular uppercase tracking-[0.12em]" style={{ color: "#F0C66E" }}>
                {activeDoc.doc_id}
              </div>
              <span className="text-[11.5px] font-mono-tabular" style={{ color: "#A39686" }}>
                {activeDoc.source_format} · {activeDoc.byte_length.toLocaleString("en-US")} bytes
              </span>
            </div>

            <div className="grid grid-cols-4 gap-2 font-mono-tabular">
              <div className="p-2" style={{ backgroundColor: "#0C0906" }}>
                <div className="text-[11.5px]" style={{ color: "#A39686" }}>TOTAL</div>
                <div className="text-sm font-medium mt-0.5" style={{ color: "#F7F2EA" }}>
                  {activeDoc.stats.total_spans.toLocaleString()}
                </div>
              </div>
              <div className="p-2" style={{ backgroundColor: "#0C0906" }}>
                <div className="text-[11.5px]" style={{ color: "#fca5a5" }}>DELETED</div>
                <div className="text-sm font-medium mt-0.5" style={{ color: "#FF6B5B" }}>
                  {activeDoc.stats.deleted_spans.toLocaleString()}
                </div>
              </div>
              <div className="p-2" style={{ backgroundColor: "#0C0906" }}>
                <div className="text-[11.5px]" style={{ color: "#F0C66E" }}>INSERTED</div>
                <div className="text-sm font-medium mt-0.5" style={{ color: "#F7F2EA" }}>
                  {activeDoc.stats.inserted_spans.toLocaleString()}
                </div>
              </div>
              <div className="p-2" style={{ backgroundColor: "#0C0906" }}>
                <div className="text-[11.5px]" style={{ color: "#A39686" }}>Z3 AUDIT</div>
                <div
                  className="text-[12px] font-semibold mt-1"
                  style={{
                    color:
                      activeDoc.z3_audit?.audit.status === "UNSAT"
                        ? "#FF6B5B"
                        : "#F7F2EA",
                  }}
                >
                  {activeDoc.z3_audit ? activeDoc.z3_audit.audit.status : "—"}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11.5px] font-mono-tabular">
              <div className="p-2 space-y-1" style={{ backgroundColor: "rgba(239,68,68,0.05)", border: "1px solid rgba(239,68,68,0.22)" }}>
                <div className="uppercase text-[11.5px]" style={{ color: "#FF6B5B" }}>Stricken (DELETED)</div>
                {activeDoc.sample_deleted.slice(0, 4).map((t, i) => (
                  <div key={i} className="line-through truncate" style={{ color: "#fca5a5" }}>{t}</div>
                ))}
              </div>
              <div className="p-2 space-y-1" style={{ backgroundColor: "rgba(231,189,100,0.05)", border: "1px solid rgba(231,189,100,0.22)" }}>
                <div className="uppercase text-[11.5px]" style={{ color: "#F0C66E" }}>Active (INSERTED)</div>
                {activeDoc.sample_inserted.slice(0, 4).map((t, i) => (
                  <div key={i} className="truncate" style={{ color: "#F7F2EA", textDecorationLine: "underline", textDecorationStyle: "double", textDecorationColor: "#F0C66E" }}>{t}</div>
                ))}
              </div>
            </div>

            {/* Real Lawyer Deliverables */}
            <div className="flex flex-wrap gap-2 pt-1">
              <button
                type="button"
                disabled={annotating}
                onClick={() => void handleDownloadAnnotatedDocx()}
                className="px-2.5 py-1.5 text-[11.5px] font-mono-tabular font-semibold cursor-pointer disabled:opacity-50"
                style={{ background: "linear-gradient(135deg, #F0C66E, #a56e36)", color: "#0e0904" }}
              >
                {annotating ? "Injecting Comments…" : "Download Annotated .docx (Word Comments)"}
              </button>
              <button
                type="button"
                onClick={handleDownloadBrief}
                className="px-2.5 py-1.5 text-[11.5px] font-mono-tabular cursor-pointer"
                style={{ backgroundColor: "#0C0906", color: "#F7F2EA", border: "1px solid rgba(231,189,100,0.34)" }}
              >
                Download Audit Brief (.html)
              </button>
            </div>
          </div>

          {/* Right Pane: Dynamic Z3 Audit (when preset/DOCX loaded) OR Autodesk Blast-Radius */}
          {activeDoc.z3_audit ? (
            <div
              className="lg:col-span-6 p-3.5 space-y-2"
              style={{
                backgroundColor: activeDoc.z3_audit.audit.status === "UNSAT" ? "rgba(239,68,68,0.06)" : "#130F0A",
                border: activeDoc.z3_audit.audit.status === "UNSAT" ? "1px solid rgba(239,68,68,0.4)" : "1px solid rgba(231,189,100,0.22)",
              }}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="text-[12px] font-mono-tabular uppercase tracking-[0.12em]" style={{ color: activeDoc.z3_audit.audit.status === "UNSAT" ? "#fca5a5" : "#F0C66E" }}>
                  Zero-LLM Dynamic Z3 Audit
                </div>
                <span
                  className="text-[11.5px] font-mono-tabular font-semibold px-2 py-0.5"
                  style={
                    activeDoc.z3_audit.audit.status === "UNSAT"
                      ? { backgroundColor: "rgba(239,68,68,0.2)", color: "#fecaca", border: "1px solid #FF6B5B" }
                      : { backgroundColor: "rgba(231,189,100,0.16)", color: "#F7F2EA", border: "1px solid rgba(231,189,100,0.4)" }
                  }
                >
                  Z3: {activeDoc.z3_audit.audit.status}
                </span>
              </div>
              <div className="text-[12px]" style={{ color: "#CBC0B0" }}>
                {activeDoc.z3_audit.audit.summary}
              </div>
              {activeDoc.z3_audit.covenants.length > 0 && (
                <div className="space-y-1 text-[11.5px] font-mono-tabular">
                  {activeDoc.z3_audit.covenants.map((c) => (
                    <div key={c.var_name} className="p-1.5 flex items-center justify-between gap-2" style={{ backgroundColor: "#0C0906" }}>
                      <span style={{ color: "#F7F2EA" }}>{c.label} ({c.section_ref})</span>
                      <span style={{ color: "#F7F2EA" }}>
                        {c.base_value !== null && c.base_value !== c.amended_value ? `${c.base_value.toLocaleString()} → ` : ""}
                        <strong>{c.amended_value?.toLocaleString()}</strong> {c.unit}
                      </span>
                    </div>
                  ))}
                </div>
              )}
              {activeDoc.z3_audit.audit.unsat_core.length > 0 && (
                <div className="space-y-1 text-[11.5px] font-mono-tabular pt-1">
                  <div className="uppercase text-[11.5px]" style={{ color: "#FF6B5B" }}>Minimal Conflict Core (unsat_core)</div>
                  {activeDoc.z3_audit.audit.unsat_core.map((core) => (
                    <div key={core.constraint_id} className="p-1.5" style={{ backgroundColor: "#0C0906", borderLeft: "2px solid #FF6B5B", color: "#fecaca" }}>
                      {core.section_ref}: {core.label}
                    </div>
                  ))}
                </div>
              )}
              {activeDoc.z3_audit.non_formalizable_clauses.length > 0 && (
                <div className="text-[11.5px] font-mono-tabular pt-1" style={{ color: "#fde68a" }}>
                  NON_FORMALIZABLE: {activeDoc.z3_audit.non_formalizable_clauses.map((n) => n.term).join(", ")}
                </div>
              )}
            </div>
          ) : (
            br && (
              <div
                className="lg:col-span-6 p-3.5 space-y-2.5"
                style={{ backgroundColor: "#130F0A", border: "1px solid rgba(231,189,100,0.18)" }}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-[12px] font-mono-tabular uppercase tracking-[0.12em]" style={{ color: "#F0C66E" }}>
                      Stealth Blast-Radius · “{br.editedTerm}”
                    </div>
                    <div className="text-[11.5px] font-mono-tabular mt-0.5" style={{ color: "#A39686" }}>
                      {br.report.total_nodes} symbol nodes · {br.report.total_edges} edges · {br.shift.backend} classifier
                    </div>
                  </div>
                  <div className="text-right font-mono-tabular">
                    <div className="text-[11.5px] px-2 py-0.5 font-semibold" style={{ backgroundColor: "rgba(239,68,68,0.14)", color: "#fecaca", border: "1px solid rgba(239,68,68,0.38)" }}>
                      {br.shift.label}
                    </div>
                    <div className="text-[11.5px] mt-0.5" style={{ color: "#F7F2EA" }}>
                      Risk Score: {br.shift.stealth_risk_score.toFixed(1)}
                    </div>
                  </div>
                </div>
                <div className="space-y-1.5 max-h-[195px] overflow-y-auto rvm-scroll text-[12px]">
                  <div className="text-[11.5px] font-mono-tabular uppercase" style={{ color: "#fca5a5" }}>
                    1-Hop Direct Unmarked References ({br.report.direct_hits_1hop.length})
                  </div>
                  {br.report.direct_hits_1hop.slice(0, 5).map((h) => (
                    <div key={h.target_id} className="p-2" style={{ backgroundColor: "#0C0906", borderLeft: "2px solid #FF6B5B" }}>
                      <div className="font-mono-tabular font-semibold" style={{ color: "#F7F2EA" }}>{h.target_label}</div>
                      <div className="text-[11.5px] mt-0.5 line-clamp-2" style={{ color: "#CBC0B0" }}>{h.snippet}</div>
                    </div>
                  ))}
                </div>
              </div>
            )
          )}
        </div>
      )}
    </div>
  );
}
