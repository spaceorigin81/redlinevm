"""Native OOXML (.docx) Margin-Comment Annotator (pure lxml + zipfile).

Injects real Microsoft Word margin comments (`word/comments.xml`,
`<w:commentRangeStart>`, `<w:commentRangeEnd>`, `<w:commentReference>`, plus
updating `[Content_Types].xml` and `word/_rels/document.xml.rels`) directly onto
matching paragraphs while preserving original content and Track Changes intact.
"""

from __future__ import annotations

import io
import zipfile
from datetime import datetime, timezone
from typing import Any

from lxml import etree

W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
REL_NS = "http://schemas.openxmlformats.org/package/2006/relationships"
CT_NS = "http://schemas.openxmlformats.org/package/2006/content-types"
W = f"{{{W_NS}}}"
COMMENTS_REL_TYPE = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments"
COMMENTS_CONTENT_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"


def _paragraph_text(p_el: etree._Element) -> str:
    texts: list[str] = []
    for el in p_el.iter():
        if el.tag in (f"{W}t", f"{W}delText") and el.text:
            texts.append(el.text)
    return "".join(texts).strip()


def _ensure_comments_relationship(rels_bytes: bytes | None) -> bytes:
    if rels_bytes is None:
        root = etree.Element(f"{{{REL_NS}}}Relationships", nsmap={None: REL_NS})
    else:
        root = etree.fromstring(rels_bytes)
    for rel in root.findall(f"{{{REL_NS}}}Relationship"):
        if rel.get("Type") == COMMENTS_REL_TYPE:
            return etree.tostring(root, xml_declaration=True, encoding="UTF-8", standalone=True)
    existing_ids = {rel.get("Id") for rel in root.findall(f"{{{REL_NS}}}Relationship")}
    idx = 1
    while f"rIdRvm{idx}" in existing_ids:
        idx += 1
    etree.SubElement(
        root,
        f"{{{REL_NS}}}Relationship",
        Id=f"rIdRvm{idx}",
        Type=COMMENTS_REL_TYPE,
        Target="comments.xml",
    )
    return etree.tostring(root, xml_declaration=True, encoding="UTF-8", standalone=True)


def _ensure_content_type(ct_bytes: bytes) -> bytes:
    root = etree.fromstring(ct_bytes)
    for ov in root.findall(f"{{{CT_NS}}}Override"):
        if ov.get("PartName") == "/word/comments.xml":
            return etree.tostring(root, xml_declaration=True, encoding="UTF-8", standalone=True)
    etree.SubElement(
        root,
        f"{{{CT_NS}}}Override",
        PartName="/word/comments.xml",
        ContentType=COMMENTS_CONTENT_TYPE,
    )
    return etree.tostring(root, xml_declaration=True, encoding="UTF-8", standalone=True)


def _build_comment_element(cid: int, text: str, author: str, iso_date: str) -> etree._Element:
    c_el = etree.Element(
        f"{W}comment",
        attrib={
            f"{W}id": str(cid),
            f"{W}author": author,
            f"{W}date": iso_date,
            f"{W}initials": "RVM",
        },
    )
    p_el = etree.SubElement(c_el, f"{W}p")
    r_el = etree.SubElement(p_el, f"{W}r")
    t_el = etree.SubElement(r_el, f"{W}t")
    t_el.set("{http://www.w3.org/XML/1998/namespace}space", "preserve")
    t_el.text = text
    return c_el


def annotate_docx_with_findings(
    docx_bytes: bytes,
    findings: list[dict[str, Any]],
    *,
    author: str = "RedlineVM Compiler",
) -> bytes:
    """Inject real Word margin comments into a .docx archive anchored to matching paragraphs.

    Each item in `findings` accepts:
      - `match_text`: substring to anchor onto a paragraph (falls back to first body paragraph)
      - `comment`: margin comment text
      - `severity`: optional tag ("UNSAT" | "HIGH" | "MEDIUM" | "INFO")
    """
    iso_now = datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")
    out_buf = io.BytesIO()

    with zipfile.ZipFile(io.BytesIO(docx_bytes), "r") as zin:
        names = zin.namelist()
        if "word/document.xml" not in names:
            raise ValueError("Invalid .docx archive: missing word/document.xml")

        doc_root = etree.fromstring(zin.read("word/document.xml"))
        body = doc_root.find(f"{W}body")
        if body is None:
            raise ValueError("Invalid .docx archive: missing <w:body>")

        paragraphs = body.findall(f".//{W}p")
        if not paragraphs:
            raise ValueError("Cannot annotate .docx with zero paragraphs.")

        if "word/comments.xml" in names:
            comments_root = etree.fromstring(zin.read("word/comments.xml"))
        else:
            comments_root = etree.Element(f"{W}comments", nsmap={"w": W_NS})

        max_id = -1
        for existing in comments_root.findall(f"{W}comment"):
            raw_id = existing.get(f"{W}id")
            if raw_id is not None and raw_id.isdigit():
                max_id = max(max_id, int(raw_id))

        for item in findings:
            comment_body = str(item.get("comment") or "").strip()
            if not comment_body:
                continue
            sev = str(item.get("severity") or "INFO").upper()
            match_q = str(item.get("match_text") or "").strip().lower()
            prefix = f"[RedlineVM · {sev}] "
            full_text = comment_body if comment_body.startswith("[RedlineVM") else prefix + comment_body

            # Find best matching paragraph
            target_p = paragraphs[0]
            if match_q:
                # Prefer shortest paragraph containing match_q so anchors stay surgical
                candidates = [p for p in paragraphs if match_q in _paragraph_text(p).lower()]
                if not candidates:
                    # Fallback on token overlap
                    tokens = [t for t in match_q.split() if len(t) >= 4][:4]
                    if tokens:
                        candidates = [
                            p for p in paragraphs
                            if sum(1 for tok in tokens if tok in _paragraph_text(p).lower()) >= max(1, len(tokens) // 2)
                        ]
                if candidates:
                    target_p = min(candidates, key=lambda p: len(_paragraph_text(p)) or 999999)

            max_id += 1
            cid = max_id
            comments_root.append(_build_comment_element(cid, full_text, author, iso_now))

            # Insert commentRangeStart / commentRangeEnd / commentReference cleanly around runs
            start_el = etree.Element(f"{W}commentRangeStart", attrib={f"{W}id": str(cid)})
            end_el = etree.Element(f"{W}commentRangeEnd", attrib={f"{W}id": str(cid)})
            ref_r = etree.Element(f"{W}r")
            ref_rpr = etree.SubElement(ref_r, f"{W}rPr")
            etree.SubElement(ref_rpr, f"{W}rStyle", attrib={f"{W}val": "CommentReference"})
            etree.SubElement(ref_r, f"{W}commentReference", attrib={f"{W}id": str(cid)})

            insert_idx = 1 if (len(target_p) > 0 and target_p[0].tag == f"{W}pPr") else 0
            target_p.insert(insert_idx, start_el)
            target_p.append(end_el)
            target_p.append(ref_r)

        new_doc_xml = etree.tostring(doc_root, xml_declaration=True, encoding="UTF-8", standalone=True)
        new_comments_xml = etree.tostring(comments_root, xml_declaration=True, encoding="UTF-8", standalone=True)
        rels_bytes = zin.read("word/_rels/document.xml.rels") if "word/_rels/document.xml.rels" in names else None
        new_rels_xml = _ensure_comments_relationship(rels_bytes)
        new_ct_xml = _ensure_content_type(zin.read("[Content_Types].xml")) if "[Content_Types].xml" in names else None

        with zipfile.ZipFile(out_buf, "w", compression=zipfile.ZIP_DEFLATED) as zout:
            for info in zin.infolist():
                fn = info.filename
                if fn == "word/document.xml":
                    zout.writestr(info, new_doc_xml)
                elif fn == "word/comments.xml":
                    zout.writestr(info, new_comments_xml)
                elif fn == "word/_rels/document.xml.rels":
                    zout.writestr(info, new_rels_xml)
                elif fn == "[Content_Types].xml" and new_ct_xml is not None:
                    zout.writestr(info, new_ct_xml)
                else:
                    zout.writestr(info, zin.read(fn))

            if "word/comments.xml" not in names:
                zout.writestr("word/comments.xml", new_comments_xml)
            if "word/_rels/document.xml.rels" not in names:
                zout.writestr("word/_rels/document.xml.rels", new_rels_xml)

    return out_buf.getvalue()
