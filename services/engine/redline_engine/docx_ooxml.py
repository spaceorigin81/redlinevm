"""Pillar 1B — Native OOXML (.docx) Track Changes & Comments Reconstructor.

Parses word/document.xml (<w:del>, <w:ins>, <w:moveFrom>, <w:moveTo>, w:author, w:date)
and anchors word/comments.xml directly to raw character offsets.
"""

from __future__ import annotations

import io
import zipfile
from pathlib import Path
from typing import Optional

from lxml import etree

from .schema import (
    DocumentComment,
    RedlineMarkup,
    UnifiedRedlineDocument,
    build_unified_document,
)

W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
W = f"{{{W_NS}}}"


def _local(tag: object) -> str:
    if not isinstance(tag, str):
        return ""
    if "}" in tag:
        return tag.split("}", 1)[1]
    return tag


def _parse_comments_xml(zf: zipfile.ZipFile) -> dict[str, tuple[Optional[str], Optional[str], str]]:
    """Return map comment_id -> (author, date, plain_text)."""
    if "word/comments.xml" not in zf.namelist():
        return {}
    xml_bytes = zf.read("word/comments.xml")
    root = etree.fromstring(xml_bytes)
    out: dict[str, tuple[Optional[str], Optional[str], str]] = {}
    for comment_el in root.findall(f".//{W}comment"):
        cid = comment_el.get(f"{W}id")
        if cid is None:
            continue
        author = comment_el.get(f"{W}author")
        date = comment_el.get(f"{W}date")
        texts = [t.text or "" for t in comment_el.findall(f".//{W}t")]
        out[cid] = (author, date, "".join(texts).strip())
    return out


def parse_docx_bytes(raw_bytes: bytes, doc_id: str = "docx_document") -> UnifiedRedlineDocument:
    """Parse a .docx OOXML archive into lossless Base vs. Amended views + anchored comments."""
    raw_tokens: list[dict] = []
    warnings: list[str] = []
    comments_out: list[DocumentComment] = []

    with zipfile.ZipFile(io.BytesIO(raw_bytes), "r") as zf:
        if "word/document.xml" not in zf.namelist():
            raise ValueError("Invalid .docx archive: missing word/document.xml")

        comment_defs = _parse_comments_xml(zf)
        doc_xml = zf.read("word/document.xml")
        root = etree.fromstring(doc_xml)

        raw_pos = 0
        open_comments: dict[str, int] = {}
        comment_ranges: dict[str, tuple[int, int]] = {}

        def emit(
            text: str,
            markup: RedlineMarkup,
            evidence: str,
            author: Optional[str] = None,
            date: Optional[str] = None,
        ) -> None:
            nonlocal raw_pos
            if not text:
                return
            raw_tokens.append(
                {
                    "text": text,
                    "markup": markup,
                    "evidence": evidence,
                    "author": author,
                    "date": date,
                }
            )
            raw_pos += len(text)

        def walk(
            node: etree._Element,
            markup: RedlineMarkup,
            evidence: str,
            author: Optional[str],
            date: Optional[str],
        ) -> None:
            tag = _local(node.tag)
            cur_markup = markup
            cur_evidence = evidence
            cur_author = author
            cur_date = date

            if tag == "commentRangeStart":
                cid = node.get(f"{W}id")
                if cid is not None:
                    open_comments[cid] = raw_pos
                return
            if tag == "commentRangeEnd":
                cid = node.get(f"{W}id")
                if cid is not None and cid in open_comments:
                    comment_ranges[cid] = (open_comments.pop(cid), raw_pos)
                return

            if tag in ("del", "moveFrom"):
                # DELETED always overrides INSERTED so stricken text can never leak into amended view.
                cur_markup = "DELETED"
                cur_evidence = f"ooxml:w:{tag}"
                cur_author = node.get(f"{W}author") or cur_author
                cur_date = node.get(f"{W}date") or cur_date
            elif tag in ("ins", "moveTo"):
                if cur_markup != "DELETED":
                    cur_markup = "INSERTED"
                    cur_evidence = f"ooxml:w:{tag}"
                cur_author = node.get(f"{W}author") or cur_author
                cur_date = node.get(f"{W}date") or cur_date
            elif tag == "r":
                # Check run properties for strikethrough (<w:strike/> or <w:dstrike/>)
                rpr = node.find(f"{W}rPr")
                if rpr is not None:
                    strike = rpr.find(f"{W}strike")
                    dstrike = rpr.find(f"{W}dstrike")
                    if (strike is not None and strike.get(f"{W}val") not in ("0", "false")) or (
                        dstrike is not None and dstrike.get(f"{W}val") not in ("0", "false")
                    ):
                        cur_markup = "DELETED"
                        cur_evidence = "ooxml:w:strike"
            elif tag == "t" or tag == "delText":
                emit(node.text or "", cur_markup, cur_evidence, cur_author, cur_date)
                return
            elif tag == "tab":
                emit("\t", cur_markup, cur_evidence, cur_author, cur_date)
                return
            elif tag == "br":
                emit("\n", cur_markup, cur_evidence, cur_author, cur_date)
                return

            for child in node:
                walk(child, cur_markup, cur_evidence, cur_author, cur_date)

            if tag == "p":
                emit("\n", "UNCHANGED", "ooxml:paragraph-break", None, None)

        body = root.find(f"{W}body")
        if body is None:
            warnings.append("Document missing <w:body> element.")
        else:
            walk(body, "UNCHANGED", "ooxml:text", None, None)

        doc = build_unified_document(
            doc_id=doc_id,
            source_format="docx_ooxml",
            raw_bytes=raw_bytes,
            raw_tokens=raw_tokens,
            page_count=1,
            warnings=warnings,
        )

        # Anchor comments directly to raw_text character offsets
        for cid, (c_author, c_date, c_text) in comment_defs.items():
            rng = comment_ranges.get(cid)
            if rng is not None:
                cs, ce = rng
                comments_out.append(
                    DocumentComment(
                        comment_id=cid,
                        author=c_author,
                        date=c_date,
                        text=c_text,
                        anchor_char_start=cs,
                        anchor_char_end=ce,
                        anchor_quote=doc.raw_text[cs:ce],
                    )
                )
            else:
                comments_out.append(
                    DocumentComment(
                        comment_id=cid,
                        author=c_author,
                        date=c_date,
                        text=c_text,
                    )
                )
        doc.comments = comments_out
        return doc


def parse_docx_file(path: str | Path, doc_id: Optional[str] = None) -> UnifiedRedlineDocument:
    p = Path(path)
    return parse_docx_bytes(p.read_bytes(), doc_id=doc_id or p.stem)
