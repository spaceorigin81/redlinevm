"""Pillar 4B — Local-First MCP Tool Interface.

Exposes RedlineVM's 5 core tools to Claude Desktop, Cursor, or custom enterprise agents:
  1. reconstruct_redline
  2. trace_stealth_blast_radius
  3. prove_scenario_z3
  4. find_contract_contradictions
  5. tombstone_blackboard

Pure Python handlers work everywhere; FastMCP server boots automatically when `mcp` is installed.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

from .blackboard import StatefulBlackboard, mutate_blackboard_from_redline
from .contract_ir import ContractIR
from .diff_comparator import compare_document_files
from .docx_ooxml import parse_docx_file
from .nli_shift import classify_legal_shift
from .pdf_vector import parse_pdf_vector_file
from .symbol_graph import build_symbol_graph
from .z3_prover import audit_document_z3, build_itt_amendment1_ir, find_contract_contradictions, prove_scenario

_BLACKBOARD = StatefulBlackboard()

MCP_TOOL_NAMES = (
    "reconstruct_redline",
    "compare_clean_documents",
    "trace_stealth_blast_radius",
    "audit_contract_z3",
    "prove_scenario_z3",
    "find_contract_contradictions",
    "tombstone_blackboard",
    "mutate_blackboard_from_redline",
)


def tool_reconstruct_redline(file_path: str, max_pages: int | None = None) -> dict[str, Any]:
    p = Path(file_path)
    ext = p.suffix.lower()
    if ext == ".pdf":
        doc = parse_pdf_vector_file(p, max_pages=max_pages)
    elif ext == ".docx":
        doc = parse_docx_file(p)
    else:
        raise ValueError(f"Unsupported format '{ext}'. Expected .pdf or .docx")
    return {
        "doc_id": doc.doc_id,
        "source_format": doc.source_format,
        "doc_sha256": doc.doc_sha256,
        "page_count": doc.page_count,
        "stats": doc.stats(),
        "warnings": doc.warnings,
        "base_preview": doc.base_text[:600],
        "amended_preview": doc.amended_text[:600],
    }


def tool_trace_stealth_blast_radius(
    text: str,
    edited_term: str,
    base_clause: str = "",
    amended_clause: str = "",
    max_hops: int = 2,
) -> dict[str, Any]:
    sg = build_symbol_graph(text)
    report = sg.trace_blast_radius(edited_term, max_hops=max_hops)
    shift = None
    if base_clause or amended_clause:
        fanout = len(report.direct_hits_1hop) + len(report.indirect_hits_2hop)
        shift = classify_legal_shift(base_clause, amended_clause, downstream_fanout=fanout).model_dump()
    return {
        "blast_radius": report.model_dump(),
        "shift_classification": shift,
    }


def tool_prove_scenario_z3(
    ir_dict: dict[str, Any] | None = None,
    scenario: dict[str, Any] | None = None,
) -> dict[str, Any]:
    ir = ContractIR(**ir_dict) if ir_dict else build_itt_amendment1_ir()
    return prove_scenario(ir, scenario=scenario, compute_counterfactuals=True).model_dump()


def tool_find_contract_contradictions(ir_dict: dict[str, Any] | None = None) -> dict[str, Any]:
    ir = ContractIR(**ir_dict) if ir_dict else build_itt_amendment1_ir()
    return find_contract_contradictions(ir).model_dump()


def tool_tombstone_blackboard(
    register_entries: list[dict[str, Any]] | None = None,
    mutated_ids: list[str] | None = None,
) -> dict[str, Any]:
    for item in register_entries or []:
        _BLACKBOARD.put(
            item["clause_id"],
            version=int(item.get("version", 1)),
            value=item.get("value"),
            depends_on=list(item.get("depends_on", [])),
        )
    report = _BLACKBOARD.apply_amendment(list(mutated_ids or [])) if mutated_ids else None
    return {
        "report": report.model_dump() if report else None,
        "snapshot": _BLACKBOARD.snapshot(),
    }


def tool_compare_clean_documents(v1_path: str, v2_path: str) -> dict[str, Any]:
    doc, meta = compare_document_files(v1_path, v2_path)
    return {
        "meta": meta,
        "doc_id": doc.doc_id,
        "doc_sha256": doc.doc_sha256,
        "stats": doc.stats(),
        "base_preview": doc.base_text[:600],
        "amended_preview": doc.amended_text[:600],
    }


def tool_audit_contract_z3(file_path: str) -> dict[str, Any]:
    p = Path(file_path)
    doc = parse_pdf_vector_file(p) if p.suffix.lower() == ".pdf" else parse_docx_file(p)
    return audit_document_z3(doc)


def tool_mutate_blackboard_from_redline(
    blackboard_json: dict[str, Any],
    file_path: str,
) -> dict[str, Any]:
    p = Path(file_path)
    doc = parse_pdf_vector_file(p) if p.suffix.lower() == ".pdf" else parse_docx_file(p)
    mutated, metrics = mutate_blackboard_from_redline(blackboard_json, doc)
    return {"blackboard": mutated, "metrics": metrics}


def create_fastmcp_server() -> Any:
    """Instantiate MCPServer (mcp>=2) or FastMCP (mcp<2) when optional `mcp` package is installed."""
    server_cls: Any = None
    try:
        from mcp.server.mcpserver import MCPServer

        server_cls = MCPServer
    except ImportError:
        try:
            from mcp.server.fastmcp import FastMCP

            server_cls = FastMCP
        except ImportError as exc:
            raise RuntimeError(
                "MCP server requires optional `mcp` package (pip install mcp)."
            ) from exc

    server = server_cls("redlinevm-engine")
    server.tool()(tool_reconstruct_redline)
    server.tool()(tool_compare_clean_documents)
    server.tool()(tool_trace_stealth_blast_radius)
    server.tool()(tool_audit_contract_z3)
    server.tool()(tool_prove_scenario_z3)
    server.tool()(tool_find_contract_contradictions)
    server.tool()(tool_tombstone_blackboard)
    server.tool()(tool_mutate_blackboard_from_redline)
    return server


if __name__ == "__main__":
    create_fastmcp_server().run()
