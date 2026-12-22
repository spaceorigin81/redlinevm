"""Automated tests for RedlineVM v1.0 Master Upgrade modules & API routes."""

from __future__ import annotations

import io
import json
import zipfile
from pathlib import Path

from fastapi.testclient import TestClient
from lxml import etree

from redline_engine.api import app
from redline_engine.blackboard import mutate_blackboard_from_redline
from redline_engine.diff_comparator import compare_document_files
from redline_engine.docx_annotator import annotate_docx_with_findings
from redline_engine.docx_ooxml import parse_docx_file
from redline_engine.schema import build_unified_document
from redline_engine.z3_prover import audit_document_z3, prove_dynamic_scenario

ROOT = Path(__file__).resolve().parents[3]
EXAMPLES = ROOT / "examples"


def test_silent_edit_2doc_comparator_catches_hidden_msa_edits() -> None:
    doc, meta = compare_document_files(
        EXAMPLES / "saas_msa_v1_clean.docx",
        EXAMPLES / "saas_msa_v2_clean.docx",
    )
    assert meta["silent_edits_count"] >= 3
    assert "$5,000,000" in doc.base_text and "$5,000,000" not in doc.amended_text
    assert "$500,000" in doc.amended_text and "$500,000" not in doc.base_text
    assert "30 day cure period" in doc.base_text or "30" in doc.base_text
    assert "15" in doc.amended_text
    assert len(str(meta["v1_sha256"])) == 64
    assert len(str(meta["v2_sha256"])) == 64


def test_auto_covenants_and_z3_drafting_bug_on_saas_msa_and_lease() -> None:
    msa_doc = parse_docx_file(EXAMPLES / "saas_msa_redline.docx")
    msa_audit = audit_document_z3(msa_doc)
    assert msa_audit["has_v1_v2_deltas"] is True
    assert msa_audit["audit"]["status"] == "UNSAT"
    assert len(msa_audit["audit"]["unsat_core"]) >= 2
    assert len(msa_audit["audit"]["counterfactual_repairs"]) == 1
    nf_terms = {c["term"] for c in msa_audit["non_formalizable_clauses"]}
    assert "written consent" in nf_terms or "commercially reasonable efforts" in nf_terms

    lease_doc = parse_docx_file(EXAMPLES / "lease_fee_amendment.docx")
    lease_audit = audit_document_z3(lease_doc)
    assert lease_audit["audit"]["status"] == "SAT"
    # Test 18% billed rate against amended 12% statutory ceiling -> Z3 UNSAT + 12% repair!
    unsat = prove_dynamic_scenario(lease_audit["ir"], {"billed_rate_bps": 18})
    assert unsat.status == "UNSAT"
    adj = unsat.counterfactual_repairs[0]["adjustments"]
    assert adj["billed_rate_bps"]["nearest_valid"] == 1200


def test_docx_annotator_injects_valid_word_margin_comments() -> None:
    raw = (EXAMPLES / "saas_msa_redline.docx").read_bytes()
    annotated = annotate_docx_with_findings(
        raw,
        [
            {
                "severity": "UNSAT",
                "match_text": "Data Breach Sublimit",
                "comment": "Data breach sublimit ($1M) exceeds amended aggregate liability cap ($500K).",
            },
            {
                "severity": "MEDIUM",
                "match_text": "Confidential Information",
                "comment": "Stealth edit ripples into Indemnification (§6.01) and Survival (§8.01).",
            },
        ],
    )
    with zipfile.ZipFile(io.BytesIO(annotated), "r") as zf:
        names = set(zf.namelist())
        assert "word/comments.xml" in names
        assert "word/document.xml" in names
        assert "word/_rels/document.xml.rels" in names
        comments_root = etree.fromstring(zf.read("word/comments.xml"))
        doc_root = etree.fromstring(zf.read("word/document.xml"))
        rels_root = etree.fromstring(zf.read("word/_rels/document.xml.rels"))
        ct_root = etree.fromstring(zf.read("[Content_Types].xml"))
        w = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
        comment_els = comments_root.findall(f".//{w}comment")
        assert len(comment_els) == 2
        assert len(doc_root.findall(f".//{w}commentRangeStart")) == 2
        assert len(doc_root.findall(f".//{w}commentRangeEnd")) == 2
        assert len(doc_root.findall(f".//{w}commentReference")) == 2
        assert b"comments.xml" in etree.tostring(rels_root)
        assert b"wordprocessingml.comments+xml" in etree.tostring(ct_root)


def test_native_iqidis_blackboard_v024_append_only_mutation() -> None:
    bb_in = json.loads((EXAMPLES / "autodesk_v1_blackboard.json").read_text(encoding="utf-8"))
    incoming = build_unified_document(
        doc_id="autodesk_amendment1_20260615",
        source_format="html",
        raw_bytes=b"mock-am1",
        raw_tokens=[
            {"text": "1,500,000,000", "markup": "DELETED", "evidence": "del"},
            {"text": "2,000,000,000", "markup": "INSERTED", "evidence": "ins"},
            {"text": "200,000,000 or less", "markup": "DELETED", "evidence": "del"},
            {"text": "that is not a Significant Subsidiary", "markup": "INSERTED", "evidence": "ins"},
        ],
    )
    bb_out, metrics = mutate_blackboard_from_redline(bb_in, incoming)
    # Schema validation against @iqidis/blackboard-mcp@0.2.4 enums
    valid_types = {"observation", "analysis", "calculation", "strategy", "gap"}
    valid_statuses = {"active", "disputed", "superseded", "retracted"}
    for e in bb_out["entries"]:
        assert e["type"] in valid_types
        assert e["status"] in valid_statuses
    assert metrics["superseded"] == 2
    assert metrics["cascaded_stale"] >= 4
    assert metrics["recompute_saved_pct"] > 50.0
    assert bb_out["iteration"] == 2
    # Append-only history preserved (24 original + 2 appended v2 = 26)
    assert len(bb_out["entries"]) == 26
    assert any(s["status"] == "open" and s["priority"] == "critical" for s in bb_out["signals"])


def test_v1_fastapi_endpoints_end_to_end() -> None:
    client = TestClient(app)
    h = client.get("/health")
    assert h.status_code == 200
    assert h.json()["capabilities"]["blackboard_mcp_schema"] == "0.2.4"

    # /compare
    v1_b = (EXAMPLES / "saas_msa_v1_clean.docx").read_bytes()
    v2_b = (EXAMPLES / "saas_msa_v2_clean.docx").read_bytes()
    c_res = client.post(
        "/compare",
        files={
            "v1": ("v1.docx", v1_b, "application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
            "v2": ("v2.docx", v2_b, "application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
        },
    )
    assert c_res.status_code == 200
    assert c_res.json()["z3_audit"]["audit"]["status"] == "UNSAT"

    # /prove/dynamic
    p_res = client.post(
        "/prove/dynamic",
        json={
            "text": "Past-due rent accrues late-fee interest at an annual rate not to exceed 12% per annum.",
            "proposed_values": {"billed_rate_bps": 18},
        },
    )
    assert p_res.status_code == 200
    assert p_res.json()["scenario_proof"]["status"] == "UNSAT"

    # /annotate-docx
    msa_b = (EXAMPLES / "saas_msa_redline.docx").read_bytes()
    a_res = client.post(
        "/annotate-docx",
        files={"file": ("saas_msa_redline.docx", msa_b, "application/vnd.openxmlformats-officedocument.wordprocessingml.document")},
    )
    assert a_res.status_code == 200
    assert "wordprocessingml.document" in a_res.headers["content-type"]

    # /blackboard/mutate
    bb_b = (EXAMPLES / "autodesk_v1_blackboard.json").read_bytes()
    m_res = client.post(
        "/blackboard/mutate",
        files={"blackboard_file": ("bb.json", bb_b, "application/json")},
        data={
            "deleted_texts_json": json.dumps(["1,500,000,000", "200,000,000 or less"]),
            "inserted_texts_json": json.dumps(["2,000,000,000", "that is not a Significant Subsidiary"]),
        },
    )
    assert m_res.status_code == 200
    assert m_res.json()["metrics"]["superseded"] == 2
