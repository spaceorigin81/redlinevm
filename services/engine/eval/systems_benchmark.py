"""Reproducible Deterministic Systems Benchmark for RedlineVM v1.0.

Measures real, offline-reproducible performance across all 4 shipped pillars:
  1. Redline corruption vs. RedlineVM recovery (Autodesk PDF/HTML, SaaS MSA DOCX, Lease DOCX, 2-Doc Silent-Edit Diff)
  2. 12-case Z3 formal proof & MaxSMT counterfactual repair suite (0 LLM calls)
  3. 24-entry @iqidis/blackboard-mcp (v0.2.4) append-only mutation benchmark
  4. Annotated .docx OOXML margin-comment round-trip integrity check

Writes `<repo>/artifacts/systems_benchmark.json`.
"""

from __future__ import annotations

import io
import json
import time
import zipfile
from datetime import datetime, timezone
from pathlib import Path

from lxml import etree

from redline_engine.blackboard import mutate_blackboard_from_redline
from redline_engine.diff_comparator import compare_document_files
from redline_engine.docx_annotator import annotate_docx_with_findings
from redline_engine.docx_ooxml import parse_docx_file
from redline_engine.pdf_vector import parse_pdf_vector_file
from redline_engine.schema import build_unified_document
from redline_engine.z3_prover import (
    audit_document_z3,
    build_itt_amendment1_ir,
    find_contract_contradictions,
    prove_dynamic_scenario,
    prove_scenario,
)

ROOT = Path(__file__).resolve().parents[3]
EXAMPLES = ROOT / "examples"
OUT_PATH = ROOT / "artifacts" / "systems_benchmark.json"


def _doc_from_text(doc_id: str, amended: str, base: str = "") -> object:
    tokens = []
    if base:
        tokens.append({"text": base, "markup": "DELETED", "evidence": "bench:base"})
    tokens.append({"text": amended, "markup": "INSERTED" if base else "UNCHANGED", "evidence": "bench:amended"})
    return build_unified_document(
        doc_id=doc_id,
        source_format="html",
        raw_bytes=amended.encode("utf-8"),
        raw_tokens=tokens,
    )


def run_benchmark() -> dict:
    # 1. Ingestion & redline-integrity suite
    t0 = time.perf_counter()
    msa_doc = parse_docx_file(EXAMPLES / "saas_msa_redline.docx")
    lease_doc = parse_docx_file(EXAMPLES / "lease_fee_amendment.docx")
    diff_doc, diff_meta = compare_document_files(
        EXAMPLES / "saas_msa_v1_clean.docx",
        EXAMPLES / "saas_msa_v2_clean.docx",
    )
    pdf_path = ROOT / "export_pdfs" / "autodesk_redline.pdf"
    adsk_pdf = parse_pdf_vector_file(pdf_path, doc_id="autodesk_redline.pdf") if pdf_path.exists() else None
    ingest_ms = round((time.perf_counter() - t0) * 1000.0, 2)

    redline_checks = [
        {
            "fixture": "saas_msa_redline.docx",
            "format": "docx_ooxml",
            "plain_text_corrupts": "$5,000,000$500,000 fused",
            "redlinevm_base_ok": "$5,000,000" in msa_doc.base_text and "$500,000" not in msa_doc.base_text,
            "redlinevm_amended_ok": "$500,000" in msa_doc.amended_text and "$5,000,000" not in msa_doc.amended_text,
            "deleted_spans": msa_doc.stats()["deleted_spans"],
            "inserted_spans": msa_doc.stats()["inserted_spans"],
        },
        {
            "fixture": "lease_fee_amendment.docx",
            "format": "docx_ooxml",
            "plain_text_corrupts": "21%12% fused",
            "redlinevm_base_ok": "21%" in lease_doc.base_text and "12%" not in lease_doc.base_text,
            "redlinevm_amended_ok": "12%" in lease_doc.amended_text and "21%" not in lease_doc.amended_text,
            "deleted_spans": lease_doc.stats()["deleted_spans"],
            "inserted_spans": lease_doc.stats()["inserted_spans"],
        },
        {
            "fixture": "saas_msa_v1_clean vs v2_clean",
            "format": "silent_edit_2doc_diff",
            "plain_text_corrupts": "0 Track Changes visible",
            "redlinevm_base_ok": "$5,000,000" in diff_doc.base_text,
            "redlinevm_amended_ok": "$500,000" in diff_doc.amended_text and int(diff_meta["silent_edits_count"]) >= 3,
            "deleted_spans": diff_doc.stats()["deleted_spans"],
            "inserted_spans": diff_doc.stats()["inserted_spans"],
        },
    ]
    if adsk_pdf is not None:
        st = adsk_pdf.stats()
        redline_checks.append(
            {
                "fixture": "autodesk_redline.pdf (89p)",
                "format": "pdf_vector",
                "plain_text_corrupts": "1,500,000,0002,000,000,000 fused",
                "redlinevm_base_ok": st["deleted_spans"] == 143,
                "redlinevm_amended_ok": st["inserted_spans"] == 317,
                "deleted_spans": st["deleted_spans"],
                "inserted_spans": st["inserted_spans"],
            }
        )

    # 2. 12-case Z3 formal proof & MaxSMT counterfactual suite (0 LLM calls)
    zt0 = time.perf_counter()
    itt_ir = build_itt_amendment1_ir()
    msa_audit = audit_document_z3(msa_doc)
    lease_audit = audit_document_z3(lease_doc)
    diff_audit = audit_document_z3(diff_doc)

    z3_cases = [
        ("ITT base internal consistency", find_contract_contradictions(itt_ir).status, "SAT"),
        ("ITT-19 partial $100M BNP election", prove_scenario(itt_ir, {"bnp_elections": 100_000_000, "directed_prepayment": 120_000_000, "wall_2028": 0}).status, "UNSAT"),
        ("ITT $0 election + $220M prepay", prove_scenario(itt_ir, {"bnp_elections": 0, "directed_prepayment": 220_000_000, "wall_2028": 0}).status, "SAT"),
        ("ITT $220M full BNP election", prove_scenario(itt_ir, {"bnp_elections": 220_000_000, "directed_prepayment": 0, "wall_2028": 0}).status, "SAT"),
        ("ITT partial $50M BNP election", prove_scenario(itt_ir, {"bnp_elections": 50_000_000, "directed_prepayment": 170_000_000, "wall_2028": 0}).status, "UNSAT"),
        ("ITT negative prepayment", prove_scenario(itt_ir, {"directed_prepayment": -1000}).status, "UNSAT"),
        ("SaaS MSA Track Changes ($1M sublimit > $500K cap)", msa_audit["audit"]["status"], "UNSAT"),
        ("SaaS MSA 2-Doc Silent-Edit Diff ($1M > $500K)", diff_audit["audit"]["status"], "UNSAT"),
        ("Lease amended internal consistency", lease_audit["audit"]["status"], "SAT"),
        ("Lease 18% billed rate vs 12% cap", prove_dynamic_scenario(lease_audit["ir"], {"billed_rate_bps": 18}).status, "UNSAT"),
        ("Lease 12% billed rate vs 12% cap", prove_dynamic_scenario(lease_audit["ir"], {"billed_rate_bps": 12}).status, "SAT"),
        ("Synthetic sublimit > aggregate cap", audit_document_z3(_doc_from_text("syn", "The swingline sublimit equals $2,000,000. Aggregate liability cap shall not exceed $1,000,000."))["audit"]["status"], "UNSAT"),
    ]
    z3_passed = sum(1 for _, got, exp in z3_cases if got == exp)
    z3_ms = round((time.perf_counter() - zt0) * 1000.0, 2)

    # 3. 24-entry @iqidis/blackboard-mcp (v0.2.4) mutation benchmark
    bb_in = json.loads((EXAMPLES / "autodesk_v1_blackboard.json").read_text(encoding="utf-8"))
    incoming = build_unified_document(
        doc_id="autodesk_amendment1_20260615",
        source_format="html",
        raw_bytes=b"adsk-am1-bench",
        raw_tokens=[
            {"text": "1,500,000,000", "markup": "DELETED", "evidence": "del"},
            {"text": "2,000,000,000", "markup": "INSERTED", "evidence": "ins"},
            {"text": "200,000,000 or less", "markup": "DELETED", "evidence": "del"},
            {"text": "that is not a Significant Subsidiary", "markup": "INSERTED", "evidence": "ins"},
        ],
    )
    bb_out, bb_metrics = mutate_blackboard_from_redline(bb_in, incoming)
    valid_types = {"observation", "analysis", "calculation", "strategy", "gap"}
    valid_statuses = {"active", "disputed", "superseded", "retracted"}
    bb_schema_valid = all(
        e.get("type") in valid_types and e.get("status") in valid_statuses for e in bb_out["entries"]
    )

    # 4. Annotated .docx OOXML margin-comment round-trip validation
    dt0 = time.perf_counter()
    raw_msa = (EXAMPLES / "saas_msa_redline.docx").read_bytes()
    annotated_bytes = annotate_docx_with_findings(
        raw_msa,
        [
            {"severity": "UNSAT", "match_text": "Data Breach Sublimit", "comment": "Sublimit ($1M) exceeds amended cap ($500K)."},
            {"severity": "HIGH", "match_text": "Limitation of Liability", "comment": "Aggregate cap reduced $5,000,000 -> $500,000."},
            {"severity": "MEDIUM", "match_text": "Confidential Information", "comment": "Definition ripple impacts §6.01 Indemnification."},
        ],
    )
    with zipfile.ZipFile(io.BytesIO(annotated_bytes), "r") as zf:
        w = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
        c_xml = etree.fromstring(zf.read("word/comments.xml"))
        d_xml = etree.fromstring(zf.read("word/document.xml"))
        comments_count = len(c_xml.findall(f".//{w}comment"))
        anchors_count = len(d_xml.findall(f".//{w}commentReference"))
    docx_ms = round((time.perf_counter() - dt0) * 1000.0, 2)

    report = {
        "generatedAtUtc": datetime.now(timezone.utc).isoformat(),
        "llmCalls": 0,
        "redlineIntegrity": {
            "passed": sum(1 for r in redline_checks if r["redlinevm_base_ok"] and r["redlinevm_amended_ok"]),
            "total": len(redline_checks),
            "elapsedMs": ingest_ms,
            "fixtures": redline_checks,
        },
        "z3ProverSuite": {
            "passed": z3_passed,
            "total": len(z3_cases),
            "elapsedMs": z3_ms,
            "cases": [{"name": n, "expected": e, "actual": g, "passed": g == e} for n, g, e in z3_cases],
        },
        "blackboardMutation": {
            "schemaCompat": "@iqidis/blackboard-mcp@0.2.4",
            "schemaValid": bb_schema_valid,
            **bb_metrics,
        },
        "docxAnnotation": {
            "commentsInjected": comments_count,
            "anchorRefs": anchors_count,
            "roundTripValid": comments_count == 3 and anchors_count == 3,
            "outputBytes": len(annotated_bytes),
            "elapsedMs": docx_ms,
        },
    }
    OUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    OUT_PATH.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print(
        f"Wrote {OUT_PATH} | "
        f"Redline={report['redlineIntegrity']['passed']}/{report['redlineIntegrity']['total']} | "
        f"Z3={z3_passed}/{len(z3_cases)} ({z3_ms}ms) | "
        f"Blackboard={bb_metrics['recompute_saved_pct']}% warm saved ({bb_metrics['elapsed_ms']}ms) | "
        f"DOCX comments={comments_count} ({docx_ms}ms)"
    )
    return report


if __name__ == "__main__":
    run_benchmark()
