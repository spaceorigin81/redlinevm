"""Unified Python CLI for RedlineVM v1.0.

Usage:
  python -m redline_engine.cli reconstruct <file.pdf|file.docx>
  python -m redline_engine.cli compare <v1> <v2>
  python -m redline_engine.cli prove <file.pdf|file.docx>
  python -m redline_engine.cli annotate-docx <input.docx> <output.docx>
  python -m redline_engine.cli mutate-blackboard <state.json> <redline_file> <output.json>
  python -m redline_engine.cli mcp
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

from .blackboard import mutate_blackboard_from_redline
from .diff_comparator import compare_document_files
from .docx_annotator import annotate_docx_with_findings
from .docx_ooxml import parse_docx_file
from .mcp_server import create_fastmcp_server
from .pdf_vector import parse_pdf_vector_file
from .symbol_graph import build_symbol_graph
from .z3_prover import audit_document_z3


def _load_doc(path_str: str):
    p = Path(path_str)
    if p.suffix.lower() == ".pdf":
        return parse_pdf_vector_file(p)
    if p.suffix.lower() == ".docx":
        return parse_docx_file(p)
    raise SystemExit(f"Unsupported format '{p.suffix}'. Use .pdf or .docx.")


def main() -> None:
    parser = argparse.ArgumentParser(prog="redline-engine", description="RedlineVM v1.0 Python CLI")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_rec = sub.add_parser("reconstruct", help="Parse flattened PDF or OOXML .docx redline")
    p_rec.add_argument("file")

    p_cmp = sub.add_parser("compare", help="Clean-vs-clean 2-document silent-edit diff")
    p_cmp.add_argument("v1")
    p_cmp.add_argument("v2")

    p_prv = sub.add_parser("prove", help="Auto-extract covenants and run Z3 audit")
    p_prv.add_argument("file")

    p_ann = sub.add_parser("annotate-docx", help="Inject Word margin comments from RedlineVM findings")
    p_ann.add_argument("input_docx")
    p_ann.add_argument("output_docx")

    p_mut = sub.add_parser("mutate-blackboard", help="Mutate @iqidis/blackboard-mcp state.json append-only")
    p_mut.add_argument("state_json")
    p_mut.add_argument("redline_file")
    p_mut.add_argument("output_json")

    sub.add_parser("mcp", help="Start local FastMCP stdio server")

    args = parser.parse_args()

    if args.cmd == "reconstruct":
        doc = _load_doc(args.file)
        print(json.dumps({"doc_id": doc.doc_id, "doc_sha256": doc.doc_sha256, "stats": doc.stats(), "warnings": doc.warnings}, indent=2))
    elif args.cmd == "compare":
        doc, meta = compare_document_files(args.v1, args.v2)
        print(json.dumps({"meta": meta, "stats": doc.stats()}, indent=2))
    elif args.cmd == "prove":
        doc = _load_doc(args.file)
        print(json.dumps(audit_document_z3(doc), indent=2))
    elif args.cmd == "annotate-docx":
        in_p = Path(args.input_docx)
        raw = in_p.read_bytes()
        doc = parse_docx_file(in_p)
        audit_res = audit_document_z3(doc)
        findings: list[dict[str, str]] = []
        if audit_res["audit"]["status"] == "UNSAT":
            for core in audit_res["audit"]["unsat_core"]:
                findings.append(
                    {
                        "severity": "UNSAT",
                        "match_text": core["verbatim_quote"][:40],
                        "comment": f"Z3 UNSAT conflict ({core['section_ref']}): {core['label']}",
                    }
                )
        for cov in audit_res["covenants"]:
            if cov.get("base_value") is not None and cov.get("base_value") != cov.get("amended_value"):
                findings.append(
                    {
                        "severity": "HIGH",
                        "match_text": cov["verbatim_quote"][:40],
                        "comment": f"Value changed {cov['base_value']} -> {cov['amended_value']} ({cov['unit']}).",
                    }
                )
        if not findings:
            findings.append({"severity": "INFO", "match_text": "", "comment": "RedlineVM Z3 audit: internally consistent (SAT)."})
        sg = build_symbol_graph(doc.amended_text)
        for term in list(sg.definitions.keys())[:3]:
            label = term.replace("TERM:", "")
            rep = sg.trace_blast_radius(label, max_hops=1)
            if rep.direct_hits_1hop:
                findings.append(
                    {
                        "severity": "MEDIUM",
                        "match_text": label,
                        "comment": f"Defined term '{label}' referenced in {len(rep.direct_hits_1hop)} downstream section(s).",
                    }
                )
        out_bytes = annotate_docx_with_findings(raw, findings)
        Path(args.output_docx).write_bytes(out_bytes)
        print(f"Wrote {args.output_docx} ({len(out_bytes)} bytes, {len(findings)} Word comments).")
    elif args.cmd == "mutate-blackboard":
        bb_in = json.loads(Path(args.state_json).read_text(encoding="utf-8"))
        doc = _load_doc(args.redline_file)
        bb_out, metrics = mutate_blackboard_from_redline(bb_in, doc)
        Path(args.output_json).write_text(json.dumps(bb_out, indent=2) + "\n", encoding="utf-8")
        print(json.dumps(metrics, indent=2))
    elif args.cmd == "mcp":
        create_fastmcp_server().run()


if __name__ == "__main__":
    main()
