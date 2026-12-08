#!/usr/bin/env python3
"""
PersonalServer Rich Document & Archive Previewer
================================================
Pure Python standard-library parser for .docx, .pptx, .xlsx, .csv/.tsv,
.ipynb, .md, and .zip/.tar/.gz archives. Works offline and behind Cloudflare
Zero Trust without sending private files to third-party servers.
"""

import csv
import io
import json
import re
import tarfile
import zipfile
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any, Dict, List


SUPPORTED_RICH_EXTS = {
    ".docx", ".pptx", ".xlsx", ".csv", ".tsv",
    ".ipynb", ".md", ".markdown",
    ".zip", ".tar", ".gz", ".tgz",
}


def _strip_ns(tag: str) -> str:
    return tag.split("}", 1)[-1] if "}" in tag else tag


def _parse_docx(path: Path) -> Dict[str, Any]:
    blocks: List[Dict[str, Any]] = []
    word_count = 0
    with zipfile.ZipFile(path, "r") as zf:
        if "word/document.xml" not in zf.namelist():
            return {"kind": "docx", "blocks": [], "word_count": 0}
        root = ET.fromstring(zf.read("word/document.xml"))
        body = root.find(".//{http://schemas.openxmlformats.org/wordprocessingml/2006/main}body")
        if body is None:
            body = root
        for child in body:
            tag = _strip_ns(child.tag)
            if tag == "p":
                pstyle = ""
                ppr = child.find("{http://schemas.openxmlformats.org/wordprocessingml/2006/main}pPr")
                if ppr is not None:
                    ps = ppr.find("{http://schemas.openxmlformats.org/wordprocessingml/2006/main}pStyle")
                    if ps is not None:
                        pstyle = next((v for k, v in ps.attrib.items() if k.endswith("val")), "")
                texts = [
                    el.text for el in child.iter()
                    if _strip_ns(el.tag) == "t" and el.text
                ]
                line = "".join(texts).strip()
                if not line:
                    continue
                word_count += len(line.split())
                level = 0
                m = re.search(r"Heading(\d)", pstyle, re.IGNORECASE)
                if m:
                    level = min(4, max(1, int(m.group(1))))
                elif "Title" in pstyle:
                    level = 1
                blocks.append({"type": "heading" if level else "paragraph", "level": level, "text": line})
            elif tag == "tbl":
                rows: List[List[str]] = []
                for tr in child:
                    if _strip_ns(tr.tag) != "tr":
                        continue
                    row_cells: List[str] = []
                    for tc in tr:
                        if _strip_ns(tc.tag) != "tc":
                            continue
                        cell_txt = " ".join(
                            el.text.strip() for el in tc.iter()
                            if _strip_ns(el.tag) == "t" and el.text and el.text.strip()
                        )
                        row_cells.append(cell_txt)
                    if row_cells:
                        rows.append(row_cells)
                if rows:
                    blocks.append({"type": "table", "rows": rows[:100]})
            if len(blocks) >= 500:
                break
    return {"kind": "docx", "blocks": blocks, "word_count": word_count}


def _parse_pptx(path: Path) -> Dict[str, Any]:
    slides: List[Dict[str, Any]] = []
    with zipfile.ZipFile(path, "r") as zf:
        slide_names = [
            n for n in zf.namelist()
            if re.match(r"^ppt/slides/slide\d+\.xml$", n)
        ]
        slide_names.sort(key=lambda n: int(re.search(r"slide(\d+)\.xml$", n).group(1)))

        for idx, sname in enumerate(slide_names[:100], start=1):
            root = ET.fromstring(zf.read(sname))
            paragraphs: List[str] = []
            for p in root.iter():
                if _strip_ns(p.tag) == "p":
                    parts = [
                        t.text for t in p.iter()
                        if _strip_ns(t.tag) == "t" and t.text
                    ]
                    line = "".join(parts).strip()
                    if line:
                        paragraphs.append(line)
            title = paragraphs[0] if paragraphs else f"Slide {idx}"
            bullets = paragraphs[1:] if len(paragraphs) > 1 else []

            notes_text = ""
            notes_name = f"ppt/notesSlides/notesSlide{idx}.xml"
            if notes_name in zf.namelist():
                try:
                    nroot = ET.fromstring(zf.read(notes_name))
                    nparts = [
                        t.text.strip() for t in nroot.iter()
                        if _strip_ns(t.tag) == "t" and t.text and t.text.strip()
                    ]
                    # Filter out bare slide number at end of notes
                    notes_text = " ".join(nparts)
                except Exception:
                    pass

            slides.append({
                "index": idx,
                "title": title,
                "bullets": bullets,
                "notes": notes_text,
            })
    return {"kind": "pptx", "slides": slides, "total_slides": len(slides)}


def _col_to_index(ref: str) -> int:
    letters = "".join(ch for ch in ref if ch.isalpha()).upper()
    idx = 0
    for ch in letters:
        idx = idx * 26 + (ord(ch) - ord("A") + 1)
    return max(0, idx - 1)


def _parse_xlsx(path: Path) -> Dict[str, Any]:
    sheets: List[Dict[str, Any]] = []
    with zipfile.ZipFile(path, "r") as zf:
        shared_strings: List[str] = []
        if "xl/sharedStrings.xml" in zf.namelist():
            sroot = ET.fromstring(zf.read("xl/sharedStrings.xml"))
            for si in sroot:
                if _strip_ns(si.tag) == "si":
                    txt = "".join(
                        t.text for t in si.iter()
                        if _strip_ns(t.tag) == "t" and t.text
                    )
                    shared_strings.append(txt)

        sheet_names_map: List[str] = []
        if "xl/workbook.xml" in zf.namelist():
            wb = ET.fromstring(zf.read("xl/workbook.xml"))
            for sh in wb.iter():
                if _strip_ns(sh.tag) == "sheet":
                    sheet_names_map.append(sh.attrib.get("name", f"Sheet {len(sheet_names_map) + 1}"))

        sheet_files = [
            n for n in zf.namelist()
            if re.match(r"^xl/worksheets/sheet\d+\.xml$", n)
        ]
        sheet_files.sort(key=lambda n: int(re.search(r"sheet(\d+)\.xml$", n).group(1)))

        for idx, sf in enumerate(sheet_files[:15]):
            sroot = ET.fromstring(zf.read(sf))
            rows: List[List[str]] = []
            max_cols = 0
            for row_el in sroot.iter():
                if _strip_ns(row_el.tag) != "row":
                    continue
                row_vals: Dict[int, str] = {}
                for c in row_el:
                    if _strip_ns(c.tag) != "c":
                        continue
                    ref = c.attrib.get("r", "")
                    col_idx = _col_to_index(ref) if ref else len(row_vals)
                    ctype = c.attrib.get("t", "")
                    val = ""
                    v_el = next((ch for ch in c if _strip_ns(ch.tag) == "v"), None)
                    if ctype == "s" and v_el is not None and v_el.text and v_el.text.isdigit():
                        si = int(v_el.text)
                        val = shared_strings[si] if si < len(shared_strings) else ""
                    elif ctype == "inlineStr":
                        val = "".join(t.text for t in c.iter() if _strip_ns(t.tag) == "t" and t.text)
                    elif v_el is not None and v_el.text is not None:
                        val = v_el.text
                    row_vals[col_idx] = val
                    max_cols = max(max_cols, col_idx + 1)
                if row_vals:
                    row_list = [row_vals.get(i, "") for i in range(min(max_cols, 40))]
                    rows.append(row_list)
                if len(rows) >= 200:
                    break
            # Normalize row lengths
            norm_cols = min(max_cols, 40)
            norm_rows = [r + [""] * (norm_cols - len(r)) for r in rows]
            sheets.append({
                "name": sheet_names_map[idx] if idx < len(sheet_names_map) else f"Sheet {idx + 1}",
                "rows": norm_rows,
            })
    return {"kind": "xlsx", "sheets": sheets}


def _parse_csv(path: Path, delimiter: str = ",") -> Dict[str, Any]:
    raw = path.read_text(encoding="utf-8", errors="replace")
    reader = csv.reader(io.StringIO(raw), delimiter=delimiter)
    rows: List[List[str]] = []
    for row in reader:
        rows.append(row[:40])
        if len(rows) >= 250:
            break
    return {"kind": "xlsx", "sheets": [{"name": path.name, "rows": rows}]}


def _parse_archive(path: Path) -> Dict[str, Any]:
    entries: List[Dict[str, Any]] = []
    ext = path.suffix.lower()
    if ext == ".zip":
        with zipfile.ZipFile(path, "r") as zf:
            for info in zf.infolist()[:300]:
                entries.append({
                    "name": info.filename,
                    "is_dir": info.is_dir(),
                    "size_bytes": info.file_size,
                })
    else:
        with tarfile.open(path, "r:*") as tf:
            for member in tf.getmembers()[:300]:
                entries.append({
                    "name": member.name,
                    "is_dir": member.isdir(),
                    "size_bytes": member.size,
                })
    return {"kind": "archive", "entries": entries, "total_entries": len(entries)}


def _parse_ipynb(path: Path) -> Dict[str, Any]:
    nb = json.loads(path.read_text(encoding="utf-8", errors="replace"))
    cells: List[Dict[str, Any]] = []
    for c in nb.get("cells", [])[:150]:
        src = c.get("source", [])
        text = "".join(src) if isinstance(src, list) else str(src)
        cells.append({
            "cell_type": c.get("cell_type", "code"),
            "source": text,
        })
    return {"kind": "ipynb", "cells": cells}


def render_rich_preview_json(target_file: Path) -> Dict[str, Any]:
    """Parses a supported document/spreadsheet/presentation/archive into structured preview JSON."""
    ext = target_file.suffix.lower()
    if ext == ".docx":
        return _parse_docx(target_file)
    if ext == ".pptx":
        return _parse_pptx(target_file)
    if ext == ".xlsx":
        return _parse_xlsx(target_file)
    if ext == ".csv":
        return _parse_csv(target_file, ",")
    if ext == ".tsv":
        return _parse_csv(target_file, "\t")
    if ext in (".zip", ".tar", ".gz", ".tgz"):
        return _parse_archive(target_file)
    if ext == ".ipynb":
        return _parse_ipynb(target_file)
    if ext in (".md", ".markdown"):
        return {"kind": "markdown", "text": target_file.read_text(encoding="utf-8", errors="replace")[:200000]}
    raise ValueError(f"Unsupported rich preview format: {ext}")
