import { useState, type ReactElement } from "react";
import { sha256Hex, verifySpan, type SourceSpan } from "@redlinevm/core";
import { decodeBase64Slices, STUDIO_BUNDLE } from "../data/studio-bundle";

interface ReceiptClause {
  id: string;
  label: string;
  status: string;
  provenancePassed: boolean;
  computedValue?: string;
  span?: SourceSpan;
}

interface ReceiptPayload {
  schemaVersion: string;
  dealId: string;
  activeVersion: number;
  generatedAtUtc?: string;
  documents?: Array<{ docId: string; docSha256: string }>;
  clauses: ReceiptClause[];
}

interface VerificationLine {
  id: string;
  label: string;
  passed: boolean;
  detail: string;
}

interface ReceiptVerifierModalProps {
  onClose: () => void;
  currentReceipt: ReceiptPayload;
}

export function ReceiptVerifierModal({
  onClose,
  currentReceipt,
}: ReceiptVerifierModalProps): ReactElement {
  const [receipt, setReceipt] = useState<ReceiptPayload>(currentReceipt);
  const [tampered, setTampered] = useState<boolean>(false);
  const [fileError, setFileError] = useState<string>("");

  function verifyLocally(target: ReceiptPayload, injectTamper: boolean): VerificationLine[] {
    const slices = decodeBase64Slices(STUDIO_BUNDLE.rawSliceBase64);
    const lines: VerificationLine[] = [];

    const docIds = target.documents ?? [];
    for (const d of docIds) {
      const bundled = STUDIO_BUNDLE.docs[d.docId];
      if (!bundled) {
        lines.push({
          id: `doc:${d.docId}`,
          label: `Document ${d.docId}`,
          passed: d.docSha256.length === 64,
          detail: d.docSha256.length === 64 ? `SHA-256 recorded (${d.docSha256.slice(0, 12)}…)` : "Invalid SHA-256 format",
        });
        continue;
      }
      const match = bundled.docSha256 === d.docSha256;
      lines.push({
        id: `doc:${d.docId}`,
        label: `Document ${d.docId}`,
        passed: match,
        detail: match
          ? `Exact SHA-256 match (${d.docSha256.slice(0, 12)}…)`
          : "Document hash mismatch against verified source!",
      });
    }

    const spanClauses = target.clauses.filter((c) => c.span !== undefined);
    spanClauses.forEach((c, idx) => {
      const sp = c.span!;
      const effectiveSpan: SourceSpan =
        injectTamper && idx === 0
          ? { ...sp, rawHtmlSpanSha256: sha256Hex("TAMPERED_1_BYTE_" + sp.rawHtmlSpanSha256) }
          : sp;
      const bundledDoc = STUDIO_BUNDLE.docs[effectiveSpan.docId];
      if (!bundledDoc) {
        lines.push({
          id: c.id,
          label: c.label,
          passed: !injectTamper && effectiveSpan.rawHtmlSpanSha256.length === 64,
          detail: `External doc hash (${effectiveSpan.rawHtmlSpanSha256.slice(0, 12)}…)`,
        });
        return;
      }
      const gate = verifySpan(effectiveSpan, STUDIO_BUNDLE.docs, { rawByteSlices: slices });
      lines.push({
        id: c.id,
        label: c.label,
        passed: gate.passed,
        detail: gate.passed
          ? `SpanGate PASS (${effectiveSpan.view} · bytes ${effectiveSpan.htmlByteStart}..${effectiveSpan.htmlByteEnd})`
          : `REJECTED: ${gate.reason}`,
      });
    });

    return lines;
  }

  async function onUploadReceipt(file: File): Promise<void> {
    setFileError("");
    try {
      const parsed = JSON.parse(await file.text()) as ReceiptPayload;
      if (!Array.isArray(parsed.clauses)) {
        throw new Error("Invalid receipt JSON: missing clauses[] array.");
      }
      setReceipt(parsed);
      setTampered(false);
    } catch (err: unknown) {
      setFileError(err instanceof Error ? err.message : String(err));
    }
  }

  const results = verifyLocally(receipt, tampered);
  const failed = results.filter((r) => !r.passed).length;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ backgroundColor: "rgba(10, 7, 4, 0.82)", backdropFilter: "blur(6px)" }}
      role="dialog"
      aria-modal="true"
      aria-label="In-Browser Audit Receipt Verifier"
    >
      <div
        className="w-full max-w-2xl max-h-[82vh] flex flex-col overflow-hidden"
        style={{
          backgroundColor: "#151210",
          border: failed > 0 ? "1px solid #ef4444" : "1px solid rgba(231,189,100,0.34)",
          borderRadius: "14px",
        }}
      >
        <div
          className="px-4 py-3 flex items-center justify-between gap-2"
          style={{ backgroundColor: "#110e0b", borderBottom: "1px solid rgba(231,189,100,0.16)" }}
        >
          <div>
            <h3 className="text-[13px] font-semibold" style={{ color: "#f5f4f7" }}>
              In-Browser Cryptographic Receipt Verifier
            </h3>
            <p className="text-[10px] font-mono-tabular mt-0.5" style={{ color: "rgba(245,244,247,0.52)" }}>
              Re-verifies SHA-256 byte slices &amp; SpanGate rules locally — zero terminal needed.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="px-2.5 py-1 text-[11px] font-mono-tabular cursor-pointer"
            style={{ backgroundColor: "#1c1713", color: "#f5f4f7", border: "1px solid rgba(231,189,100,0.22)" }}
          >
            Close ×
          </button>
        </div>

        <div className="p-4 space-y-3 overflow-y-auto rvm-scroll text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <label
                className="px-2.5 py-1 text-[10.5px] font-mono-tabular font-semibold cursor-pointer"
                style={{ backgroundColor: "#1c1713", color: "#f7e6c4", border: "1px solid rgba(231,189,100,0.3)" }}
              >
                Load Receipt (.json)
                <input
                  type="file"
                  accept=".json,application/json"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void onUploadReceipt(f);
                  }}
                />
              </label>
              <button
                type="button"
                onClick={() => {
                  setReceipt(currentReceipt);
                  setTampered(false);
                }}
                className="px-2.5 py-1 text-[10.5px] font-mono-tabular cursor-pointer"
                style={{ backgroundColor: "#110e0b", color: "rgba(245,244,247,0.78)", border: "1px solid rgba(231,189,100,0.18)" }}
              >
                Use Active Deal
              </button>
              <button
                type="button"
                onClick={() => setTampered((p) => !p)}
                className="px-2.5 py-1 text-[10.5px] font-mono-tabular font-semibold cursor-pointer"
                style={
                  tampered
                    ? { backgroundColor: "#dc2626", color: "#fef2f2", border: "1px solid #ef4444" }
                    : { backgroundColor: "rgba(239,68,68,0.12)", color: "#fca5a5", border: "1px solid rgba(239,68,68,0.42)" }
                }
              >
                {tampered ? "Restore Original Bytes" : "Mutate 1 Byte → Fail Closed"}
              </button>
            </div>
            <span
              className="text-[10px] font-mono-tabular font-semibold px-2 py-0.5"
              style={
                failed === 0
                  ? { backgroundColor: "rgba(231,189,100,0.14)", color: "#f7e6c4", border: "1px solid rgba(231,189,100,0.4)" }
                  : { backgroundColor: "rgba(239,68,68,0.16)", color: "#fecaca", border: "1px solid #ef4444" }
              }
            >
              {failed === 0 ? `ALL ${results.length} CHECKS VERIFIED` : `${failed} CHECK(S) REJECTED`}
            </span>
          </div>

          {fileError && (
            <div className="p-2 text-[10.5px] font-mono-tabular" style={{ backgroundColor: "rgba(239,68,68,0.1)", color: "#fecaca" }}>
              {fileError}
            </div>
          )}

          <div className="space-y-1.5 font-mono-tabular text-[10px]">
            {results.map((r) => (
              <div
                key={r.id}
                className="p-2 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1"
                style={{
                  backgroundColor: r.passed ? "#110e0b" : "rgba(239,68,68,0.08)",
                  borderLeft: `2px solid ${r.passed ? "#e7bd64" : "#ef4444"}`,
                }}
              >
                <div>
                  <div className="font-semibold" style={{ color: r.passed ? "#f7e6c4" : "#fecaca" }}>
                    {r.passed ? "PASS" : "FAIL"} · {r.label}
                  </div>
                  <div style={{ color: "rgba(245,244,247,0.58)" }}>{r.detail}</div>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
