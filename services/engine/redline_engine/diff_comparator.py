"""Clean-vs-Clean 2-Document Silent-Edit Comparator.

Detects hidden edits between two clean contract versions (.pdf, .docx, .htm, .txt)
even when opposing counsel turns Track Changes off. Emits a standard UnifiedRedlineDocument
with DELETED / INSERTED / UNCHANGED spans and SHA-256 hashes of both source inputs.
"""

from __future__ import annotations

import difflib
import re
from html.parser import HTMLParser
from pathlib import Path
from typing import Optional

from .docx_ooxml import parse_docx_bytes
from .pdf_vector import parse_pdf_vector_bytes
from .schema import (
    UnifiedRedlineDocument,
    build_unified_document,
    normalize_canonical,
    sha256_hex,
)

_BLOCK_TAGS = {"p", "div", "tr", "td", "th", "li", "h1", "h2", "h3", "h4", "h5", "h6", "br"}
_SKIP_TAGS = {"script", "style", "head", "title"}


class _PlainHtmlExtractor(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self._skip = 0
        self.parts: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, Optional[str]]]) -> None:
        t = tag.lower()
        if t in _SKIP_TAGS:
            self._skip += 1
        elif t in _BLOCK_TAGS and self._skip == 0:
            self.parts.append("\n")

    def handle_endtag(self, tag: str) -> None:
        t = tag.lower()
        if t in _SKIP_TAGS and self._skip > 0:
            self._skip -= 1
        elif t in _BLOCK_TAGS and self._skip == 0:
            self.parts.append("\n")

    def handle_data(self, data: str) -> None:
        if self._skip == 0:
            self.parts.append(data)


def _extract_plain_text(raw_bytes: bytes, filename: str) -> tuple[str, int, str]:
    """Return (text, page_count, source_sha256) for .pdf, .docx, .htm/.html, or .txt."""
    lower = filename.lower()
    src_sha = sha256_hex(raw_bytes)
    if lower.endswith(".pdf"):
        doc = parse_pdf_vector_bytes(raw_bytes, doc_id=filename)
        # Prefer raw_text so clean PDFs compare every line identically
        return doc.raw_text, doc.page_count, src_sha
    if lower.endswith(".docx"):
        doc = parse_docx_bytes(raw_bytes, doc_id=filename)
        return doc.amended_text if doc.amended_text.strip() else doc.raw_text, doc.page_count, src_sha
    if lower.endswith(".htm") or lower.endswith(".html"):
        try:
            html = raw_bytes.decode("utf-8")
        except UnicodeDecodeError:
            html = raw_bytes.decode("cp1252", errors="replace")
        parser = _PlainHtmlExtractor()
        parser.feed(html)
        return "".join(parser.parts), 1, src_sha
    # Plain text / markdown fallback
    try:
        txt = raw_bytes.decode("utf-8")
    except UnicodeDecodeError:
        txt = raw_bytes.decode("cp1252", errors="replace")
    return txt, 1, src_sha


def _tokenize_words(text: str) -> list[str]:
    """Split normalized paragraphs into word/punctuation tokens preserving line breaks."""
    lines: list[str] = []
    for raw_line in text.splitlines():
        norm = normalize_canonical(raw_line)
        if norm:
            lines.append(norm)
    out: list[str] = []
    for i, line in enumerate(lines):
        # Keep word tokens, currency figures ($5,000,000), percentages (12%), and punctuation clean
        toks = re.findall(r"\$[0-9][0-9,]*(?:\.[0-9]+)?|\d+(?:\.\d+)?%|[A-Za-z0-9'\"§._/-]+|[^\s]", line)
        out.extend(toks)
        if i < len(lines) - 1:
            out.append("\n")
    return out


def _join_tokens(tokens: list[str]) -> str:
    if not tokens:
        return ""
    parts: list[str] = []
    no_space_before = {".", ",", ";", ":", ")", "]", "}", "%"}
    no_space_after = {"(", "[", "{", "\n"}
    for i, tok in enumerate(tokens):
        if tok == "\n":
            parts.append("\n")
            continue
        if i > 0 and tokens[i - 1] not in no_space_after and tok not in no_space_before:
            parts.append(" ")
        parts.append(tok)
    return "".join(parts)


def compare_documents(
    v1_bytes: bytes,
    v1_name: str,
    v2_bytes: bytes,
    v2_name: str,
) -> tuple[UnifiedRedlineDocument, dict[str, object]]:
    """Diff two clean versions (any mix of .pdf/.docx/.htm/.txt) and detect silent edits."""
    v1_text, v1_pages, v1_sha = _extract_plain_text(v1_bytes, v1_name)
    v2_text, v2_pages, v2_sha = _extract_plain_text(v2_bytes, v2_name)

    t1 = _tokenize_words(v1_text)
    t2 = _tokenize_words(v2_text)
    sm = difflib.SequenceMatcher(None, t1, t2, autojunk=False)

    raw_tokens: list[dict] = []
    silent_edits_count = 0
    changed_hunks: list[dict[str, str]] = []

    for tag, i1, i2, j1, j2 in sm.get_opcodes():
        if tag == "equal":
            chunk = _join_tokens(t1[i1:i2])
            if chunk:
                raw_tokens.append({"text": chunk + " ", "markup": "UNCHANGED", "evidence": "diff:equal"})
        elif tag == "delete":
            d_text = _join_tokens(t1[i1:i2])
            if d_text.strip():
                silent_edits_count += 1
                changed_hunks.append({"kind": "DELETED", "v1": d_text, "v2": ""})
                raw_tokens.append({"text": d_text + " ", "markup": "DELETED", "evidence": "diff:silent-delete"})
        elif tag == "insert":
            i_text = _join_tokens(t2[j1:j2])
            if i_text.strip():
                silent_edits_count += 1
                changed_hunks.append({"kind": "INSERTED", "v1": "", "v2": i_text})
                raw_tokens.append({"text": i_text + " ", "markup": "INSERTED", "evidence": "diff:silent-insert"})
        elif tag == "replace":
            d_text = _join_tokens(t1[i1:i2])
            i_text = _join_tokens(t2[j1:j2])
            if d_text.strip() or i_text.strip():
                silent_edits_count += 1
                changed_hunks.append({"kind": "REPLACED", "v1": d_text, "v2": i_text})
            if d_text.strip():
                raw_tokens.append({"text": d_text + " ", "markup": "DELETED", "evidence": "diff:silent-delete"})
            if i_text.strip():
                raw_tokens.append({"text": i_text + " ", "markup": "INSERTED", "evidence": "diff:silent-insert"})

    combined_bytes = v1_bytes + b"\x00::DIFF::\x00" + v2_bytes
    fmt = "docx_ooxml" if v2_name.lower().endswith(".docx") else (
        "pdf_vector" if v2_name.lower().endswith(".pdf") else "html"
    )
    doc = build_unified_document(
        doc_id=f"{v1_name}_vs_{v2_name}",
        source_format=fmt,
        raw_bytes=combined_bytes,
        raw_tokens=raw_tokens,
        page_count=max(v1_pages, v2_pages),
        warnings=[
            f"2-Doc Silent-Edit Diff: v1={v1_name} ({v1_sha[:12]}), v2={v2_name} ({v2_sha[:12]}), silent_edits={silent_edits_count}."
        ],
    )
    meta: dict[str, object] = {
        "mode": "silent_edit_2doc_diff",
        "v1_name": v1_name,
        "v1_sha256": v1_sha,
        "v1_bytes": len(v1_bytes),
        "v2_name": v2_name,
        "v2_sha256": v2_sha,
        "v2_bytes": len(v2_bytes),
        "silent_edits_count": silent_edits_count,
        "changed_hunks": changed_hunks[:40],
    }
    return doc, meta


def compare_document_files(
    v1_path: str | Path,
    v2_path: str | Path,
) -> tuple[UnifiedRedlineDocument, dict[str, object]]:
    p1, p2 = Path(v1_path), Path(v2_path)
    return compare_documents(p1.read_bytes(), p1.name, p2.read_bytes(), p2.name)
