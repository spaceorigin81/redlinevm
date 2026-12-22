"""Pillar 1A — Flattened PDF Vector-Intersection Redline Reconstructor (PyMuPDF).

Recovers DELETED (strikethrough) and INSERTED (double-underline or colored underline)
tokens from flattened PDFs where styling is drawn as raw vector paths/thin rects
rather than text attributes.
"""

from __future__ import annotations

import bisect
from dataclasses import dataclass
from pathlib import Path
from typing import Optional

import pymupdf

from .schema import RedlineMarkup, UnifiedRedlineDocument, build_unified_document


@dataclass(frozen=True)
class _HStroke:
    x0: float
    x1: float
    y: float
    color_kind: str  # "red" | "blue" | "neutral"
    source: str  # "line" | "rect"


def _classify_rgb(rgb: object) -> str:
    if not rgb or not isinstance(rgb, (tuple, list)) or len(rgb) < 3:
        return "neutral"
    r, g, b = float(rgb[0]), float(rgb[1]), float(rgb[2])
    if r >= 0.50 and r > g * 1.35 and r > b * 1.35:
        return "red"
    if b >= 0.40 and b > r * 1.25 and b >= g * 0.95:
        return "blue"
    return "neutral"


def _extract_horizontal_strokes(page: pymupdf.Page) -> list[_HStroke]:
    """Collect horizontal vector lines and thin filled rects from page.get_drawings()."""
    strokes: list[_HStroke] = []
    for d in page.get_drawings():
        stroke_color = _classify_rgb(d.get("color"))
        fill_color = _classify_rgb(d.get("fill"))
        for item in d.get("items", []):
            kind = item[0]
            if kind == "l":
                p1, p2 = item[1], item[2]
                dx = abs(float(p2.x) - float(p1.x))
                dy = abs(float(p2.y) - float(p1.y))
                if dx >= 2.0 and dy <= 1.8:
                    y_mid = (float(p1.y) + float(p2.y)) * 0.5
                    x0 = min(float(p1.x), float(p2.x))
                    x1 = max(float(p1.x), float(p2.x))
                    strokes.append(
                        _HStroke(
                            x0=x0,
                            x1=x1,
                            y=y_mid,
                            color_kind=stroke_color if stroke_color != "neutral" else fill_color,
                            source="line",
                        )
                    )
            elif kind == "re":
                rect = item[1]
                w = float(rect.x1) - float(rect.x0)
                h = float(rect.y1) - float(rect.y0)
                if w >= 2.0 and 0.1 <= h <= 2.6:
                    y_mid = (float(rect.y0) + float(rect.y1)) * 0.5
                    strokes.append(
                        _HStroke(
                            x0=float(rect.x0),
                            x1=float(rect.x1),
                            y=y_mid,
                            color_kind=fill_color if fill_color != "neutral" else stroke_color,
                            source="rect",
                        )
                    )
    # Sort by y for O(log m) vertical-band lookups
    strokes.sort(key=lambda s: s.y)
    return strokes


def _overlap_ratio(ax0: float, ax1: float, bx0: float, bx1: float) -> float:
    width = max(0.0, ax1 - ax0)
    if width <= 0.0:
        return 0.0
    ov = max(0.0, min(ax1, bx1) - max(ax0, bx0))
    return ov / width


def _classify_glyph(
    x0: float,
    y0: float,
    x1: float,
    y1: float,
    char_color_kind: str,
    strokes: list[_HStroke],
    stroke_ys: list[float],
) -> tuple[RedlineMarkup, str]:
    """Classify a single glyph bbox against nearby horizontal vector strokes."""
    h = max(1.0, y1 - y0)
    # Band 1: strikethrough crosses the middle 30%-70% vertical band of the glyph box
    mid_lo = y0 + 0.28 * h
    mid_hi = y0 + 0.72 * h
    # Band 2: underlines sit just below baseline / bbox bottom (allow slight ascender/descender slack)
    ul_lo = y1 - 0.18 * h
    ul_hi = y1 + max(6.0, 0.55 * h)

    lo_idx = bisect.bisect_left(stroke_ys, mid_lo)
    hi_idx = bisect.bisect_right(stroke_ys, ul_hi)

    has_strike = False
    strike_evidence = ""
    underline_ys: list[float] = []
    has_blue_underline = False

    for i in range(lo_idx, hi_idx):
        st = strokes[i]
        ratio = _overlap_ratio(x0, x1, st.x0, st.x1)
        if ratio < 0.40 and (min(x1, st.x1) - max(x0, st.x0)) < 1.8:
            continue
        if mid_lo <= st.y <= mid_hi:
            has_strike = True
            strike_evidence = f"pdf:vector-strike:{st.color_kind}-{st.source}"
            break
        if ul_lo <= st.y <= ul_hi:
            # Deduplicate nearly identical overlapping stroke segments
            if not any(abs(st.y - uy) < 0.45 for uy in underline_ys):
                underline_ys.append(st.y)
            if st.color_kind == "blue":
                has_blue_underline = True

    # DELETED always overrides INSERTED (matching CSS line-through precedence)
    if has_strike:
        return "DELETED", strike_evidence
    if len(underline_ys) >= 2:
        return "INSERTED", "pdf:vector-double-underline"
    if has_blue_underline:
        return "INSERTED", "pdf:vector-blue-underline"
    # Note: single black/neutral underline is intentionally UNCHANGED (defined terms/headings).
    if char_color_kind == "blue" and len(underline_ys) == 1:
        return "INSERTED", "pdf:blue-text+underline"
    return "UNCHANGED", "pdf:text"


def _int_rgb_to_kind(color_int: int) -> str:
    r = ((color_int >> 16) & 0xFF) / 255.0
    g = ((color_int >> 8) & 0xFF) / 255.0
    b = (color_int & 0xFF) / 255.0
    return _classify_rgb((r, g, b))


def parse_pdf_vector_bytes(
    raw_bytes: bytes,
    doc_id: str = "pdf_document",
    *,
    max_pages: Optional[int] = None,
) -> UnifiedRedlineDocument:
    """Reconstruct lossless Base vs. Amended views from a vector PDF using PyMuPDF."""
    pdf = pymupdf.open(stream=raw_bytes, filetype="pdf")
    raw_tokens: list[dict] = []
    warnings: list[str] = []

    total_pages = len(pdf)
    limit = min(total_pages, max_pages) if max_pages is not None else total_pages

    try:
        for page_idx in range(limit):
            page = pdf[page_idx]
            strokes = _extract_horizontal_strokes(page)
            stroke_ys = [s.y for s in strokes]
            rawdict = page.get_text("rawdict")
            page_num = page_idx + 1

            page_has_text = False
            for block in rawdict.get("blocks", []):
                if block.get("type") != 0:
                    continue
                for line in block.get("lines", []):
                    line_chars: list[dict] = []
                    for span in line.get("spans", []):
                        c_kind = _int_rgb_to_kind(int(span.get("color", 0)))
                        for ch in span.get("chars", []):
                            c = ch.get("c", "")
                            if not c:
                                continue
                            page_has_text = True
                            bx0, by0, bx1, by1 = (float(v) for v in ch["bbox"])
                            if c.isspace():
                                markup: RedlineMarkup = "UNCHANGED"
                                evidence = "pdf:ws"
                            else:
                                markup, evidence = _classify_glyph(
                                    bx0, by0, bx1, by1, c_kind, strokes, stroke_ys
                                )
                            line_chars.append(
                                {
                                    "c": c,
                                    "markup": markup,
                                    "evidence": evidence,
                                    "x0": bx0,
                                    "y0": by0,
                                    "x1": bx1,
                                    "y1": by1,
                                }
                            )

                    # Propagate markup across spaces strictly sandwiched between identical redline chars
                    for idx in range(1, len(line_chars) - 1):
                        if (
                            line_chars[idx]["c"].isspace()
                            and line_chars[idx - 1]["markup"] == line_chars[idx + 1]["markup"]
                            and line_chars[idx - 1]["markup"] != "UNCHANGED"
                        ):
                            line_chars[idx]["markup"] = line_chars[idx - 1]["markup"]
                            line_chars[idx]["evidence"] = line_chars[idx - 1]["evidence"]

                    # Merge contiguous chars on the same line sharing markup
                    buf_text: list[str] = []
                    cur_markup: Optional[RedlineMarkup] = None
                    cur_evidence = ""
                    cur_bbox: Optional[list[float]] = None

                    def flush() -> None:
                        nonlocal buf_text, cur_markup, cur_evidence, cur_bbox
                        if buf_text and cur_markup is not None and cur_bbox is not None:
                            raw_tokens.append(
                                {
                                    "text": "".join(buf_text),
                                    "markup": cur_markup,
                                    "evidence": cur_evidence,
                                    "page": page_num,
                                    "bbox": {
                                        "x0": cur_bbox[0],
                                        "y0": cur_bbox[1],
                                        "x1": cur_bbox[2],
                                        "y1": cur_bbox[3],
                                    },
                                }
                            )
                        buf_text = []
                        cur_markup = None
                        cur_evidence = ""
                        cur_bbox = None

                    for item in line_chars:
                        if cur_markup is None:
                            cur_markup = item["markup"]
                            cur_evidence = item["evidence"]
                            buf_text = [item["c"]]
                            cur_bbox = [item["x0"], item["y0"], item["x1"], item["y1"]]
                        elif item["markup"] == cur_markup:
                            buf_text.append(item["c"])
                            cur_bbox[0] = min(cur_bbox[0], item["x0"])
                            cur_bbox[1] = min(cur_bbox[1], item["y0"])
                            cur_bbox[2] = max(cur_bbox[2], item["x1"])
                            cur_bbox[3] = max(cur_bbox[3], item["y1"])
                        else:
                            flush()
                            cur_markup = item["markup"]
                            cur_evidence = item["evidence"]
                            buf_text = [item["c"]]
                            cur_bbox = [item["x0"], item["y0"], item["x1"], item["y1"]]
                    flush()

                    # Newline between lines
                    raw_tokens.append(
                        {
                            "text": "\n",
                            "markup": "UNCHANGED",
                            "evidence": "pdf:line-break",
                            "page": page_num,
                        }
                    )

            if not page_has_text:
                warnings.append(
                    f"Page {page_num} has no extractable text layer; route to scanned CV fallback (pdf_scanned_cv)."
                )
    finally:
        pdf.close()

    return build_unified_document(
        doc_id=doc_id,
        source_format="pdf_vector",
        raw_bytes=raw_bytes,
        raw_tokens=raw_tokens,
        page_count=limit,
        warnings=warnings,
    )


def parse_pdf_vector_file(
    path: str | Path,
    doc_id: Optional[str] = None,
    *,
    max_pages: Optional[int] = None,
) -> UnifiedRedlineDocument:
    p = Path(path)
    return parse_pdf_vector_bytes(
        p.read_bytes(), doc_id=doc_id or p.stem, max_pages=max_pages
    )
