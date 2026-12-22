"""Tests for native OOXML .docx Track Changes & comments.xml reconstruction."""

from __future__ import annotations

import io
import zipfile

from redline_engine.docx_ooxml import parse_docx_bytes
from redline_engine.schema import normalize_canonical


def _make_sample_docx() -> bytes:
    doc_xml = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p>
      <w:r><w:t>Aggregate Commitments equal </w:t></w:r>
      <w:commentRangeStart w:id="1"/>
      <w:del w:id="2" w:author="Counsel A" w:date="2026-06-15T10:00:00Z">
        <w:r><w:delText>$1,500,000,000</w:delText></w:r>
      </w:del>
      <w:ins w:id="3" w:author="Counsel B" w:date="2026-06-15T11:30:00Z">
        <w:r><w:t>$2,000,000,000</w:t></w:r>
      </w:ins>
      <w:commentRangeEnd w:id="1"/>
      <w:r><w:t>.</w:t></w:r>
    </w:p>
    <w:p>
      <w:moveFrom w:id="4" w:author="Counsel A"><w:r><w:delText>Old location clause.</w:delText></w:r></w:moveFrom>
      <w:moveTo w:id="5" w:author="Counsel B"><w:r><w:t>Relocated clause.</w:t></w:r></w:moveTo>
    </w:p>
  </w:body>
</w:document>"""
    comments_xml = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:comment w:id="1" w:author="Partner Review" w:date="2026-06-15T12:00:00Z">
    <w:p><w:r><w:t>Confirm board approval for +$500M commitment lift.</w:t></w:r></w:p>
  </w:comment>
</w:comments>"""

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("word/document.xml", doc_xml)
        zf.writestr("word/comments.xml", comments_xml)
    return buf.getvalue()


def test_docx_track_changes_moves_and_comments() -> None:
    parsed = parse_docx_bytes(_make_sample_docx(), doc_id="sample_msa")

    assert parsed.source_format == "docx_ooxml"
    base = normalize_canonical(parsed.base_text)
    amended = normalize_canonical(parsed.amended_text)

    assert "$1,500,000,000" in base
    assert "$1,500,000,000" not in amended
    assert "$2,000,000,000" in amended
    assert "$2,000,000,000" not in base

    assert "Old location clause." in base
    assert "Old location clause." not in amended
    assert "Relocated clause." in amended
    assert "Relocated clause." not in base

    # Author & date preserved on tracked changes
    del_spans = [s for s in parsed.spans if s.markup == "DELETED"]
    ins_spans = [s for s in parsed.spans if s.markup == "INSERTED"]
    assert any(s.author == "Counsel A" and s.date == "2026-06-15T10:00:00Z" for s in del_spans)
    assert any(s.author == "Counsel B" and s.date == "2026-06-15T11:30:00Z" for s in ins_spans)

    # Comment anchored directly to raw character offsets
    assert len(parsed.comments) == 1
    c = parsed.comments[0]
    assert c.author == "Partner Review"
    assert "board approval" in c.text
    assert c.anchor_quote is not None
    assert "$1,500,000,000" in c.anchor_quote
    assert "$2,000,000,000" in c.anchor_quote
