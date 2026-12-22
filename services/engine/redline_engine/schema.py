"""Shared canonical data contracts matching @redlinevm/core TypeScript types."""

from __future__ import annotations

import hashlib
import re
import unicodedata
from typing import Literal, Optional

from pydantic import BaseModel, Field

RedlineMarkup = Literal["UNCHANGED", "INSERTED", "DELETED"]
DocumentView = Literal["base", "amended", "raw"]
SourceFormat = Literal["pdf_vector", "pdf_scanned_cv", "docx_ooxml", "html"]

_CURLY_MAP = str.maketrans(
    {
        "\u2018": "'",
        "\u2019": "'",
        "\u201c": '"',
        "\u201d": '"',
        "\u2013": "-",
        "\u2014": "-",
        "\u00a0": " ",
        "\u202f": " ",
        "\u2007": " ",
        "\u200b": "",
    }
)
_WS_RE = re.compile(r"\s+")


def normalize_canonical(text: str) -> str:
    """Isomorphic twin of packages/core/src/normalize.ts normalizeCanonical()."""
    nfc = unicodedata.normalize("NFC", text)
    ascii_norm = nfc.translate(_CURLY_MAP)
    return _WS_RE.sub(" ", ascii_norm).strip()


def sha256_hex(data: bytes | str) -> str:
    """Return lowercase SHA-256 hex digest."""
    raw = data.encode("utf-8") if isinstance(data, str) else data
    return hashlib.sha256(raw).hexdigest()


class BBox(BaseModel):
    """PDF page coordinate bounding box (points, top-left origin)."""

    x0: float
    y0: float
    x1: float
    y1: float


class DocumentComment(BaseModel):
    """Review comment extracted from OOXML word/comments.xml."""

    comment_id: str
    author: Optional[str] = None
    date: Optional[str] = None
    text: str
    anchor_char_start: Optional[int] = None
    anchor_char_end: Optional[int] = None
    anchor_quote: Optional[str] = None


class UnifiedSpan(BaseModel):
    """Byte/coordinate-pinned span compatible with @redlinevm/core SourceSpan."""

    text: str
    markup: RedlineMarkup
    raw_start: int
    raw_end: int
    base_start: Optional[int] = None
    base_end: Optional[int] = None
    amended_start: Optional[int] = None
    amended_end: Optional[int] = None
    page: Optional[int] = None
    bbox: Optional[BBox] = None
    evidence: str = "plain"
    author: Optional[str] = None
    date: Optional[str] = None
    span_sha256: str


class UnifiedRedlineDocument(BaseModel):
    """Unified output produced by every Pillar 1 reconstructor."""

    doc_id: str
    source_format: SourceFormat
    doc_sha256: str
    byte_length: int
    page_count: int = 1
    raw_text: str
    base_text: str
    amended_text: str
    spans: list[UnifiedSpan] = Field(default_factory=list)
    comments: list[DocumentComment] = Field(default_factory=list)
    warnings: list[str] = Field(default_factory=list)

    def stats(self) -> dict[str, int]:
        deleted = sum(1 for s in self.spans if s.markup == "DELETED")
        inserted = sum(1 for s in self.spans if s.markup == "INSERTED")
        unchanged = sum(1 for s in self.spans if s.markup == "UNCHANGED")
        return {
            "total_spans": len(self.spans),
            "deleted_spans": deleted,
            "inserted_spans": inserted,
            "unchanged_spans": unchanged,
            "comments": len(self.comments),
        }


def build_unified_document(
    *,
    doc_id: str,
    source_format: SourceFormat,
    raw_bytes: bytes,
    raw_tokens: list[dict],
    page_count: int = 1,
    comments: list[DocumentComment] | None = None,
    warnings: list[str] | None = None,
) -> UnifiedRedlineDocument:
    """Assemble raw/base/amended views with exact offsets and SHA-256 span hashes."""
    raw_parts: list[str] = []
    base_parts: list[str] = []
    amended_parts: list[str] = []
    raw_pos = 0
    base_pos = 0
    amended_pos = 0
    spans: list[UnifiedSpan] = []

    for tok in raw_tokens:
        text: str = tok["text"]
        if not text:
            continue
        markup: RedlineMarkup = tok["markup"]
        raw_start = raw_pos
        raw_parts.append(text)
        raw_pos += len(text)
        raw_end = raw_pos

        b_start: Optional[int] = None
        b_end: Optional[int] = None
        a_start: Optional[int] = None
        a_end: Optional[int] = None

        if markup != "INSERTED":
            b_start = base_pos
            base_parts.append(text)
            base_pos += len(text)
            b_end = base_pos

        if markup != "DELETED":
            a_start = amended_pos
            amended_parts.append(text)
            amended_pos += len(text)
            a_end = amended_pos

        page = tok.get("page")
        bbox_val = tok.get("bbox")
        bbox = BBox(**bbox_val) if isinstance(bbox_val, dict) else bbox_val
        evidence = tok.get("evidence", "plain")
        hash_payload = f"{source_format}|{page}|{markup}|{evidence}|{text}"
        if bbox is not None:
            hash_payload += f"|{bbox.x0:.1f},{bbox.y0:.1f},{bbox.x1:.1f},{bbox.y1:.1f}"
        spans.append(
            UnifiedSpan(
                text=text,
                markup=markup,
                raw_start=raw_start,
                raw_end=raw_end,
                base_start=b_start,
                base_end=b_end,
                amended_start=a_start,
                amended_end=a_end,
                page=page,
                bbox=bbox,
                evidence=evidence,
                author=tok.get("author"),
                date=tok.get("date"),
                span_sha256=sha256_hex(hash_payload),
            )
        )

    return UnifiedRedlineDocument(
        doc_id=doc_id,
        source_format=source_format,
        doc_sha256=sha256_hex(raw_bytes),
        byte_length=len(raw_bytes),
        page_count=page_count,
        raw_text="".join(raw_parts),
        base_text="".join(base_parts),
        amended_text="".join(amended_parts),
        spans=spans,
        comments=comments or [],
        warnings=warnings or [],
    )
