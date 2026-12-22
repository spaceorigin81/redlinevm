"""Generate real verified Python engine snapshots into artifacts/engine_snapshots.json.

Consumed by scripts/build-studio-bundle.ts so Cloudflare/Vite builds stay 100% Node-only
while providing genuine offline fallback snapshots when the live FastAPI engine is offline.
"""

from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path

from redline_engine.blackboard import StatefulBlackboard, mutate_blackboard_from_redline
from redline_engine.contract_ir import ContractIR, IRConstraint
from redline_engine.diff_comparator import compare_document_files
from redline_engine.docx_ooxml import parse_docx_file
from redline_engine.nli_shift import classify_legal_shift
from redline_engine.pdf_vector import parse_pdf_vector_file
from redline_engine.schema import build_unified_document
from redline_engine.symbol_graph import build_symbol_graph
from redline_engine.z3_prover import (
    audit_document_z3,
    build_itt_amendment1_ir,
    find_contract_contradictions,
    iso_to_epoch_day,
    prove_dynamic_scenario,
    prove_scenario,
)

ROOT = Path(__file__).resolve().parents[3]
OUT_PATH = ROOT / "artifacts" / "engine_snapshots.json"


def main() -> None:
    # 1. Real 89-page Autodesk flattened PDF vector-intersection oracle
    pdf_path = ROOT / "export_pdfs" / "autodesk_redline.pdf"
    adsk_pdf = parse_pdf_vector_file(pdf_path, doc_id="autodesk_redline.pdf")
    adsk_stats = adsk_pdf.stats()
    sample_deleted = [
        s.text.strip() for s in adsk_pdf.spans if s.markup == "DELETED" and len(s.text.strip()) >= 4
    ][:10]
    sample_inserted = [
        s.text.strip() for s in adsk_pdf.spans if s.markup == "INSERTED" and len(s.text.strip()) >= 4
    ][:10]

    # 2. Real Stealth Blast-Radius on Autodesk amended_text ("Immaterial Subsidiary")
    sg = build_symbol_graph(adsk_pdf.amended_text)
    br = sg.trace_blast_radius("Immaterial Subsidiary", max_hops=2, max_hits_per_hop=8)
    fanout = len(br.direct_hits_1hop) + len(br.indirect_hits_2hop)
    shift = classify_legal_shift(
        "of the Borrower having assets with a book value of $200,000,000 or less",
        "that is not a Significant Subsidiary",
        downstream_fanout=fanout,
    )

    # 3. Real Z3 proofs for ITT-19 (BNP Paribas all-or-nothing rule) + buggy sublimit drafting bug
    itt_ir = build_itt_amendment1_ir()
    itt_base_sat = find_contract_contradictions(itt_ir)
    itt_unsat_100 = prove_scenario(
        itt_ir,
        scenario={"bnp_elections": 100_000_000, "directed_prepayment": 120_000_000, "wall_2028": 0},
    )
    itt_sat_0 = prove_scenario(
        itt_ir,
        scenario={"bnp_elections": 0, "directed_prepayment": 220_000_000, "wall_2028": 0},
    )
    itt_sat_220 = prove_scenario(
        itt_ir,
        scenario={"bnp_elections": 220_000_000, "directed_prepayment": 0, "wall_2028": 0},
    )

    buggy_ir = ContractIR(
        deal_id="drafting_bug_sublimit_exceeds_cap",
        version=2,
        variables={
            "cap": "int",
            "sublimit": "int",
            "notice_day": "date_day",
            "maturity_day": "date_day",
        },
        constraints=[
            IRConstraint(
                id="c_cap",
                kind="EQUALITY",
                label="Aggregate Facility Cap ($1.0B)",
                section_ref="§1.01",
                verbatim_quote="Aggregate Commitments equal $1,000,000,000.",
                vars=["cap"],
                constant=1_000_000_000,
            ),
            IRConstraint(
                id="c_sub",
                kind="EQUALITY",
                label="Swingline Sublimit ($1.5B)",
                section_ref="§2.04",
                verbatim_quote="Sublimit equals $1,500,000,000.",
                vars=["sublimit"],
                constant=1_500_000_000,
            ),
            IRConstraint(
                id="c_sub_cap",
                kind="SUBLIMIT_OF",
                label="Sublimit must not exceed Aggregate Cap",
                section_ref="§2.04",
                verbatim_quote="part of, and not in addition to, the Commitments",
                vars=["sublimit"],
                target_var="cap",
            ),
            IRConstraint(
                id="c_notice",
                kind="EQUALITY",
                label="Notice date",
                section_ref="§2.01",
                verbatim_quote="2028-01-01",
                vars=["notice_day"],
                constant=iso_to_epoch_day("2028-01-01"),
            ),
            IRConstraint(
                id="c_mat",
                kind="EQUALITY",
                label="Maturity date",
                section_ref="§1.01",
                verbatim_quote="2028-06-01",
                vars=["maturity_day"],
                constant=iso_to_epoch_day("2028-06-01"),
            ),
        ],
    )
    bug_scan = find_contract_contradictions(buggy_ir)

    # 4. Stateful Blackboard Tombstoner trace (Autodesk v1 -> v2)
    bb = StatefulBlackboard()
    bb.put("adsk_commitment", version=1, value="$1,500,000,000")
    bb.put("adsk_immaterial_sub", version=1, value="$200M book value")
    bb.put("adsk_facility_fee_365", version=1, value="$1,520,833.33", depends_on=["adsk_commitment"])
    bb.put("adsk_annual_budget", version=1, value="$1,520,833.33", depends_on=["adsk_facility_fee_365"])
    bb.put("adsk_event_of_default_503", version=1, value="Uses Immaterial Subsidiary", depends_on=["adsk_immaterial_sub"])
    bb.put("adsk_day_count_360", version=1, value="actual/360 (§2.12(b))")
    bb.put("adsk_rating_grid", version=1, value="0.050%–0.125% (§1.01)")
    bb.put("adsk_governing_law", version=1, value="New York")
    bb.put("adsk_agent_bank", version=1, value="Citibank, N.A.")
    bb.put("adsk_notice_mechanics", version=1, value="Standard §9.02")

    before_snapshot = bb.snapshot()
    tb_report = bb.apply_amendment(
        ["adsk_commitment", "adsk_immaterial_sub"],
        reason="Amendment No. 1 (June 15, 2026) overrode v1 definition and cap",
    )
    after_snapshot = bb.snapshot()
    total_nodes = len(after_snapshot)
    recompute_savings_pct = round((len(tb_report.warm_preserved_ids) / total_nodes) * 100, 1)

    # 5. Real v1.0 fixture snapshots (SaaS MSA .docx, Lease .docx, 2-Doc Silent-Edit Diff, @iqidis/blackboard-mcp 24-entry mutator)
    examples_dir = ROOT / "examples"
    msa_doc = parse_docx_file(examples_dir / "saas_msa_redline.docx", doc_id="saas_msa_redline.docx")
    msa_audit = audit_document_z3(msa_doc)
    lease_doc = parse_docx_file(examples_dir / "lease_fee_amendment.docx", doc_id="lease_fee_amendment.docx")
    lease_audit = audit_document_z3(lease_doc)
    lease_18_unsat = prove_dynamic_scenario(lease_audit["ir"], {"billed_rate_bps": 18}).model_dump()
    diff_doc, diff_meta = compare_document_files(
        examples_dir / "saas_msa_v1_clean.docx",
        examples_dir / "saas_msa_v2_clean.docx",
    )
    diff_audit = audit_document_z3(diff_doc)

    bb_v1_raw = json.loads((examples_dir / "autodesk_v1_blackboard.json").read_text(encoding="utf-8"))
    incoming_adsk = build_unified_document(
        doc_id="autodesk_amendment1_20260615",
        source_format="html",
        raw_bytes=b"autodesk_am1_snapshot",
        raw_tokens=[
            {"text": "1,500,000,000", "markup": "DELETED", "evidence": "del"},
            {"text": "2,000,000,000", "markup": "INSERTED", "evidence": "ins"},
            {"text": "200,000,000 or less", "markup": "DELETED", "evidence": "del"},
            {"text": "that is not a Significant Subsidiary", "markup": "INSERTED", "evidence": "ins"},
        ],
    )
    bb_mutated, bb_metrics = mutate_blackboard_from_redline(bb_v1_raw, incoming_adsk)

    payload = {
        "generatedAtUtc": datetime.now(timezone.utc).isoformat(),
        "autodeskPdfOracle": {
            "docId": adsk_pdf.doc_id,
            "sourceFormat": adsk_pdf.source_format,
            "docSha256": adsk_pdf.doc_sha256,
            "byteLength": adsk_pdf.byte_length,
            "pageCount": adsk_pdf.page_count,
            "stats": adsk_stats,
            "sampleDeleted": sample_deleted,
            "sampleInserted": sample_inserted,
            "warnings": adsk_pdf.warnings,
        },
        "stealthBlastRadius": {
            "editedTerm": "Immaterial Subsidiary",
            "report": br.model_dump(),
            "shift": shift.model_dump(),
        },
        "z3Proofs": {
            "ittBaseCheck": itt_base_sat.model_dump(),
            "ittPartial100mUnsat": itt_unsat_100.model_dump(),
            "ittZeroExtSat": itt_sat_0.model_dump(),
            "ittFull220mSat": itt_sat_220.model_dump(),
            "draftingBugScan": bug_scan.model_dump(),
        },
        "blackboardTrace": {
            "beforeSnapshot": before_snapshot,
            "report": tb_report.model_dump(),
            "afterSnapshot": after_snapshot,
            "totalNodes": total_nodes,
            "recomputeSavingsPct": recompute_savings_pct,
        },
        "v1Presets": {
            "saasMsa": {
                "docId": msa_doc.doc_id,
                "docSha256": msa_doc.doc_sha256,
                "stats": msa_doc.stats(),
                "sampleDeleted": [s.text.strip() for s in msa_doc.spans if s.markup == "DELETED" and s.text.strip()][:6],
                "sampleInserted": [s.text.strip() for s in msa_doc.spans if s.markup == "INSERTED" and s.text.strip()][:6],
                "z3Audit": msa_audit,
            },
            "leaseFee": {
                "docId": lease_doc.doc_id,
                "docSha256": lease_doc.doc_sha256,
                "stats": lease_doc.stats(),
                "sampleDeleted": [s.text.strip() for s in lease_doc.spans if s.markup == "DELETED" and s.text.strip()][:6],
                "sampleInserted": [s.text.strip() for s in lease_doc.spans if s.markup == "INSERTED" and s.text.strip()][:6],
                "z3Audit": lease_audit,
                "rate18Unsat": lease_18_unsat,
            },
            "silentEditDiff": {
                "docId": diff_doc.doc_id,
                "docSha256": diff_doc.doc_sha256,
                "stats": diff_doc.stats(),
                "meta": diff_meta,
                "sampleDeleted": [s.text.strip() for s in diff_doc.spans if s.markup == "DELETED" and s.text.strip()][:6],
                "sampleInserted": [s.text.strip() for s in diff_doc.spans if s.markup == "INSERTED" and s.text.strip()][:6],
                "z3Audit": diff_audit,
            },
        },
        "iqidisBlackboard": {
            "before": bb_v1_raw,
            "after": bb_mutated,
            "metrics": bb_metrics,
        },
    }

    OUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    OUT_PATH.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
    print(
        f"Wrote {OUT_PATH} ({OUT_PATH.stat().st_size} bytes) | "
        f"PDF DEL={adsk_stats['deleted_spans']} INS={adsk_stats['inserted_spans']} | "
        f"Blast fanout={fanout} score={shift.stealth_risk_score} | "
        f"Blackboard warm savings={recompute_savings_pct}%"
    )


if __name__ == "__main__":
    main()
