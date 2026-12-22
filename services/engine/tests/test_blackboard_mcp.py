"""Tests for Pillar 5 Stateful Blackboard Tombstoner, MCP handlers, and FastAPI."""

from __future__ import annotations

import io
import zipfile

from fastapi.testclient import TestClient

from redline_engine.api import app
from redline_engine.blackboard import StatefulBlackboard
from redline_engine.mcp_server import (
    MCP_TOOL_NAMES,
    tool_find_contract_contradictions,
    tool_prove_scenario_z3,
    tool_tombstone_blackboard,
    tool_trace_stealth_blast_radius,
)


def test_blackboard_surgical_tombstone_and_warm_memory() -> None:
    bb = StatefulBlackboard()
    bb.put("commitment", version=1, value=1_500_000_000)
    bb.put("facility_fee", version=1, value=1_520_833.33, depends_on=["commitment"])
    bb.put("annual_budget", version=1, value=1_520_833.33, depends_on=["facility_fee"])
    bb.put("governing_law", version=1, value="New York")

    report = bb.apply_amendment(["commitment"], reason="Raised to $2.0B")
    assert report.tombstoned_ids == ["commitment"]
    assert report.cascaded_stale_ids == ["annual_budget", "facility_fee"]
    assert report.warm_preserved_ids == ["governing_law"]


def test_mcp_tool_handlers() -> None:
    assert len(MCP_TOOL_NAMES) == 5
    sat = tool_find_contract_contradictions()
    assert sat["status"] == "SAT"
    unsat = tool_prove_scenario_z3(
        scenario={"bnp_elections": 100_000_000, "directed_prepayment": 120_000_000, "wall_2028": 0}
    )
    assert unsat["status"] == "UNSAT"

    br = tool_trace_stealth_blast_radius(
        text='SECTION 1.01. "Sub" means X.\nSECTION 2.01. Each Sub shall comply.',
        edited_term="Sub",
        base_clause="$200,000,000 or less",
        amended_clause="not a Significant Subsidiary",
    )
    assert br["shift_classification"]["label"] == "MUTUALLY_EXCLUSIVE"

    tb = tool_tombstone_blackboard(
        register_entries=[
            {"clause_id": "a", "version": 1, "value": 1},
            {"clause_id": "b", "version": 1, "value": 2, "depends_on": ["a"]},
        ],
        mutated_ids=["a"],
    )
    assert tb["report"]["cascaded_stale_ids"] == ["b"]


def test_fastapi_endpoints() -> None:
    client = TestClient(app)
    health = client.get("/health")
    assert health.status_code == 200
    hbody = health.json()
    assert hbody["status"] == "ok"
    assert hbody["capabilities"]["pdf_vector"] is True
    assert hbody["capabilities"]["z3_solver"] is True
    assert hbody["capabilities"]["docx_ooxml"] is True
    assert hbody["capabilities"]["blackboard"] is True

    tb_res = client.post(
        "/blackboard/tombstone",
        json={
            "register_entries": [
                {"clause_id": "cap", "version": 1, "value": 1500},
                {"clause_id": "fee", "version": 1, "value": 15, "depends_on": ["cap"]},
            ],
            "mutated_ids": ["cap"],
        },
    )
    assert tb_res.status_code == 200
    assert tb_res.json()["report"]["cascaded_stale_ids"] == ["fee"]

    # Upload real in-memory .docx
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr(
            "word/document.xml",
            '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
            '<w:body><w:p><w:del><w:r><w:delText>OLD</w:delText></w:r></w:del>'
            '<w:ins><w:r><w:t>NEW</w:t></w:r></w:ins></w:p></w:body></w:document>',
        )
    r = client.post(
        "/reconstruct",
        files={"file": ("test.docx", buf.getvalue(), "application/vnd.openxmlformats-officedocument.wordprocessingml.document")},
    )
    assert r.status_code == 200
    body = r.json()
    assert "OLD" in body["base_text"] and "OLD" not in body["amended_text"]
    assert "NEW" in body["amended_text"] and "NEW" not in body["base_text"]

    p = client.post(
        "/prove",
        json={"scenario": {"bnp_elections": 100_000_000, "directed_prepayment": 120_000_000, "wall_2028": 0}},
    )
    assert p.status_code == 200
    assert p.json()["status"] == "UNSAT"

    c = client.post("/contradictions")
    assert c.status_code == 200
    assert c.json()["status"] == "SAT"


def test_cors_allows_nested_workers_and_pages_subdomains() -> None:
    client = TestClient(app)
    for origin in [
        "https://redlinevm.spaceorigin81.workers.dev",
        "https://preview.redlinevm.pages.dev",
        "https://redlinevm.pages.dev",
        "http://localhost:5173",
    ]:
        res = client.get("/health", headers={"Origin": origin})
        assert res.status_code == 200
        assert res.headers.get("access-control-allow-origin") == origin

    blocked = client.get("/health", headers={"Origin": "https://evil.example.com"})
    assert blocked.status_code == 200
    assert "access-control-allow-origin" not in blocked.headers
