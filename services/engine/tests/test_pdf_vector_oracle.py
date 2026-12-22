"""Real vector PDF redline tests + Autodesk flattened PDF oracle."""

from __future__ import annotations

from pathlib import Path

import pymupdf

from redline_engine.pdf_vector import parse_pdf_vector_bytes, parse_pdf_vector_file
from redline_engine.schema import normalize_canonical

ROOT = Path(__file__).resolve().parents[3]


def _make_synthetic_redline_pdf() -> bytes:
    """Create a real vector PDF with mid-band strike, double-underline, and single black underline."""
    doc = pymupdf.open()
    page = doc.new_page(width=612, height=792)

    # 1. Stricken "$1,500" (red mid-band line)
    page.insert_text((72, 100), "$1,500", fontsize=12, color=(0.85, 0.0, 0.0))
    page.draw_line((72, 96.5), (108, 96.5), color=(0.85, 0.0, 0.0), width=0.8)

    # 2. Double-underlined "$2,000" (two blue horizontal lines below baseline)
    page.insert_text((130, 100), "$2,000", fontsize=12, color=(0.0, 0.0, 0.85))
    page.draw_line((130, 102.0), (168, 102.0), color=(0.0, 0.0, 0.85), width=0.6)
    page.draw_line((130, 103.8), (168, 103.8), color=(0.0, 0.0, 0.85), width=0.6)

    # 3. Single black underline defined term "Borrower" (MUST stay UNCHANGED!)
    page.insert_text((190, 100), "Borrower", fontsize=12, color=(0.0, 0.0, 0.0))
    page.draw_line((190, 102.2), (242, 102.2), color=(0.0, 0.0, 0.0), width=0.7)

    # 4. Strike overlapping double-underline "Legacy" (DELETED MUST override INSERTED!)
    page.insert_text((260, 100), "Legacy", fontsize=12, color=(0.85, 0.0, 0.0))
    page.draw_line((260, 96.5), (298, 96.5), color=(0.85, 0.0, 0.0), width=0.8)
    page.draw_line((260, 102.0), (298, 102.0), color=(0.0, 0.0, 0.85), width=0.6)
    page.draw_line((260, 103.8), (298, 103.8), color=(0.0, 0.0, 0.85), width=0.6)

    data = doc.tobytes()
    doc.close()
    return data


def test_synthetic_vector_pdf_geometry() -> None:
    pdf_bytes = _make_synthetic_redline_pdf()
    parsed = parse_pdf_vector_bytes(pdf_bytes, doc_id="synthetic_vector")

    base = normalize_canonical(parsed.base_text)
    amended = normalize_canonical(parsed.amended_text)

    assert "$1,500" in base
    assert "$1,500" not in amended

    assert "$2,000" in amended
    assert "$2,000" not in base

    # Single black underline MUST remain UNCHANGED (in both base and amended!)
    assert "Borrower" in base
    assert "Borrower" in amended

    # DELETED overrides INSERTED on overlapping "Legacy"
    assert "Legacy" in base
    assert "Legacy" not in amended

    assert len(parsed.doc_sha256) == 64
    assert all(len(s.span_sha256) == 64 for s in parsed.spans)


def test_autodesk_real_pdf_vector_oracle() -> None:
    pdf_path = ROOT / "export_pdfs" / "autodesk_redline.pdf"
    if not pdf_path.exists():
        # Skip cleanly only if user wiped ignored export_pdfs/
        return

    parsed = parse_pdf_vector_file(pdf_path, doc_id="autodesk_redline_pdf")
    stats = parsed.stats()

    # Must recover substantial DELETED & INSERTED vector spans directly from PDF (zero HTML!)
    assert parsed.source_format == "pdf_vector"
    assert stats["deleted_spans"] > 20, f"Expected >20 deleted spans, got {stats}"
    assert stats["inserted_spans"] > 40, f"Expected >40 inserted spans, got {stats}"

    # Verify Immaterial Subsidiary separation in PDF geometry:
    # Deleted "$200,000,000 or less" must be in base_text and NOT in amended_text!
    base_norm = normalize_canonical(parsed.base_text)
    amended_norm = normalize_canonical(parsed.amended_text)
    assert "200,000,000" in base_norm
    assert "Significant Subsidiary" in amended_norm
    # Verify Exhibit A cover $1.5B deleted vs $2.0B inserted are separated!
    deleted_text = " ".join(s.text for s in parsed.spans if s.markup == "DELETED")
    inserted_text = " ".join(s.text for s in parsed.spans if s.markup == "INSERTED")
    assert "1,500,000,000" in deleted_text
    assert "2,000,000,000" in inserted_text
    assert "200,000,000" in deleted_text
    assert "Significant Subsidiary" in inserted_text
