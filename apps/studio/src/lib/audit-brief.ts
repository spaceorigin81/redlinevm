export interface AuditBriefInput {
  docId: string;
  sourceFormat: string;
  docSha256: string;
  byteLength: number;
  pageCount: number;
  stats: {
    total_spans: number;
    deleted_spans: number;
    inserted_spans: number;
    unchanged_spans: number;
    comments?: number;
  };
  sampleDeleted: string[];
  sampleInserted: string[];
  z3Status?: string | undefined;
  z3Summary?: string | undefined;
  unsatCore?: Array<{ section_ref: string; label: string; verbatim_quote: string }> | undefined;
  repairs?: Array<{ strategy: string; adjustments: Record<string, { requested: number | string; nearest_valid: number | string; delta: number }> }> | undefined;
  nonFormalizable?: Array<{ term?: string; label?: string; section_ref: string; verbatim_quote: string }> | undefined;
}

function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function downloadAuditBriefHtml(input: AuditBriefInput): void {
  const now = new Date().toISOString();
  const coreHtml =
    input.unsatCore && input.unsatCore.length > 0
      ? `<h3>Minimal Conflict Core (Z3 unsat_core)</h3><ul>${input.unsatCore
          .map(
            (c) =>
              `<li><strong>${esc(c.section_ref)}</strong> — ${esc(c.label)}<br/><em>“${esc(c.verbatim_quote)}”</em></li>`,
          )
          .join("")}</ul>`
      : "";
  const repairHtml =
    input.repairs && input.repairs.length > 0
      ? `<h3>Counterfactual Repair (z3.Optimize)</h3><ul>${input.repairs
          .map((r) =>
            Object.entries(r.adjustments)
              .map(
                ([k, a]) =>
                  `<li><code>${esc(k)}</code>: ${esc(String(a.requested))} &rarr; <strong>${esc(String(a.nearest_valid))}</strong> (&Delta; ${esc(String(a.delta))})</li>`,
              )
              .join(""),
          )
          .join("")}</ul>`
      : "";
  const nfHtml =
    input.nonFormalizable && input.nonFormalizable.length > 0
      ? `<h3>NON_FORMALIZABLE Boundary (Requires Legal Review)</h3><ul>${input.nonFormalizable
          .map(
            (n) =>
              `<li><strong>${esc(n.term ?? n.label ?? "Subjective term")}</strong> (${esc(n.section_ref)}): “${esc(n.verbatim_quote)}”</li>`,
          )
          .join("")}</ul>`
      : "";

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<title>RedlineVM Verification Brief — ${esc(input.docId)}</title>
<style>
  body { font-family: Georgia, 'Times New Roman', serif; max-width: 820px; margin: 36px auto; padding: 0 24px; color: #16120e; line-height: 1.5; }
  h1 { font-size: 22px; border-bottom: 2px solid #b88937; padding-bottom: 8px; margin-bottom: 6px; }
  h2 { font-size: 15px; margin-top: 22px; border-bottom: 1px solid #d6cbb8; padding-bottom: 4px; text-transform: uppercase; letter-spacing: 0.06em; color: #5c4620; }
  .meta { font-family: ui-monospace, monospace; font-size: 11px; color: #555; margin-bottom: 18px; }
  .disclaimer { background: #f8f4ec; border-left: 3px solid #b88937; padding: 8px 12px; font-size: 12px; margin-bottom: 20px; }
  table { width: 100%; border-collapse: collapse; margin: 12px 0; font-family: ui-monospace, monospace; font-size: 12px; }
  th, td { border: 1px solid #dfd7c8; padding: 6px 8px; text-align: left; }
  th { background: #f4efe6; }
  .del { color: #b91c1c; text-decoration: line-through; }
  .ins { color: #7a5411; text-decoration: underline double #b88937; }
  .badge-unsat { display:inline-block; background:#fee2e2; color:#991b1b; padding:2px 8px; font-family:ui-monospace,monospace; font-size:12px; font-weight:700; }
  .badge-sat { display:inline-block; background:#fef3c7; color:#78350f; padding:2px 8px; font-family:ui-monospace,monospace; font-size:12px; font-weight:700; }
  @media print { body { margin: 16px; } }
</style>
</head>
<body>
  <h1>RedlineVM Deal Verification Brief</h1>
  <div class="meta">Document: ${esc(input.docId)} | Format: ${esc(input.sourceFormat)} | SHA-256: ${esc(input.docSha256)}<br/>Generated: ${esc(now)} | Pages: ${input.pageCount} | Bytes: ${input.byteLength.toLocaleString("en-US")}</div>
  <div class="disclaimer"><strong>Disclaimer:</strong> RedlineVM verifies quote provenance, redline view integrity (deleted vs. active text), and deterministic Decimal/Z3 arithmetic — not legal advice or enforceability.</div>
  <h2>1. Redline Integrity Summary</h2>
  <table>
    <tr><th>Total Spans</th><th>Deleted</th><th>Inserted</th><th>Unchanged</th></tr>
    <tr><td>${input.stats.total_spans}</td><td class="del">${input.stats.deleted_spans}</td><td class="ins">${input.stats.inserted_spans}</td><td>${input.stats.unchanged_spans}</td></tr>
  </table>
  <h2>2. Sample Extracted Changes</h2>
  <table>
    <tr><th>Stricken (DELETED — Excluded from Amended View)</th><th>Inserted (Active Amended View)</th></tr>
    <tr>
      <td>${input.sampleDeleted.slice(0, 6).map((s) => `<div class="del">${esc(s)}</div>`).join("") || "—"}</td>
      <td>${input.sampleInserted.slice(0, 6).map((s) => `<div class="ins">${esc(s)}</div>`).join("") || "—"}</td>
    </tr>
  </table>
  <h2>3. Formal Z3 Covenant Audit</h2>
  <p>Status: <span class="${input.z3Status === "UNSAT" ? "badge-unsat" : "badge-sat"}">Z3: ${esc(input.z3Status ?? "N/A")}</span> ${esc(input.z3Summary ?? "")}</p>
  ${coreHtml}
  ${repairHtml}
  ${nfHtml}
</body>
</html>`;

  const blob = new Blob([html], { type: "text/html;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `redlinevm_brief_${input.docId.replace(/[^a-zA-Z0-9._-]/g, "_")}.html`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
