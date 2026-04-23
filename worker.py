"""
Nole Toolkit — Python Worker
Reads options from stdin as JSON, emits JSON events to stdout.
Event format: {"type": "log|progress|preview|item_done|finished|error", "payload": ...}
"""
from __future__ import annotations

import html
import json
import re
import requests
import shutil
import sys
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Optional
from urllib.parse import parse_qs, urlparse

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")

try:
    from yt_dlp import YoutubeDL
    from youtube_comment_downloader import SORT_BY_POPULAR, SORT_BY_RECENT, YoutubeCommentDownloader
except ImportError as e:
    sys.stdout.write(json.dumps({"type": "error", "payload": f"Missing dependency: {e}"}) + "\n")
    sys.stdout.flush()
    sys.exit(1)

# ─── Helpers ──────────────────────────────────────────────────────────────────

def emit(type_: str, payload):
    sys.stdout.write(json.dumps({"type": type_, "payload": payload}, ensure_ascii=False) + "\n")
    sys.stdout.flush()

def safe_filename(name: str, max_len: int = 180) -> str:
    name = re.sub(r'[\\/*?:"<>|]+', "_", name)
    name = re.sub(r"\s+", " ", name).strip(" .")
    return (name or "video")[:max_len].rstrip(" .")

def normalize_text(value) -> str:
    if value is None:
        return ""
    return str(value).replace("\r\n", "\n").replace("\r", "\n").strip()

def extract_video_id(url: str) -> str:
    try:
        parsed = urlparse(url)
        host = (parsed.hostname or "").lower()
        if host in {"youtu.be", "www.youtu.be"}:
            return parsed.path.strip("/") or "unknown"
        if "youtube.com" in host:
            qs = parse_qs(parsed.query)
            if qs.get("v"):
                return qs["v"][0]
    except Exception:
        pass
    return "unknown"

def dedupe_keep_order(items: list[str]) -> list[str]:
    seen = set()
    out = []
    for item in items:
        val = item.strip()
        if not val or val.startswith("#"):
            continue
        if val not in seen:
            seen.add(val)
            out.append(val)
    return out

def infer_parent_cid(cid: str) -> Optional[str]:
    return cid.rsplit(".", 1)[0] if "." in cid else None

def html_unescape_basic(text: str) -> str:
    return html.unescape(text.replace("&nbsp;", " "))

def normalize_line(text: str) -> str:
    text = re.sub(r"<[^>]+>", "", text)
    text = re.sub(r"\{\\an\d\}", "", text)
    text = html_unescape_basic(text)
    text = re.sub(r"\s+", " ", text).strip()
    return text

def export_extension(fmt: str) -> str:
    return "md" if (fmt or "").strip().lower() == "md" else "txt"

def markdown_inline(text: str) -> str:
    value = normalize_text(text) or "-"
    return (value.replace("\\", "\\\\").replace("`", "\\`")
            .replace("*", "\\*").replace("_", "\\_")
            .replace("[", "\\[").replace("]", "\\]"))

def markdown_table_cell(text: str) -> str:
    return markdown_inline(text).replace("|", "\\|")

def paragraphize_text(text: str, max_len: int = 650) -> str:
    text = re.sub(r"\s+", " ", normalize_text(text))
    if not text:
        return ""
    sentences = re.split(r"(?<=[.!?…])\s+", text)
    paragraphs: list[str] = []
    buf: list[str] = []
    current_len = 0
    for sentence in sentences:
        sentence = sentence.strip()
        if not sentence:
            continue
        projected = current_len + len(sentence) + (1 if buf else 0)
        if buf and projected > max_len:
            paragraphs.append(" ".join(buf).strip())
            buf = [sentence]
            current_len = len(sentence)
        else:
            buf.append(sentence)
            current_len = projected
    if buf:
        paragraphs.append(" ".join(buf).strip())
    return "\n\n".join(paragraphs).strip() + "\n"

def overlap_words(left: str, right: str, max_window: int = 24) -> int:
    left_words = left.split()
    right_words = right.split()
    max_size = min(len(left_words), len(right_words), max_window)
    for size in range(max_size, 0, -1):
        if [w.lower() for w in left_words[-size:]] == [w.lower() for w in right_words[:size]]:
            return size
    return 0

def merge_caption_segments(segments: list[str]) -> str:
    merged: list[str] = []
    for segment in segments:
        line = normalize_line(segment)
        if not line:
            continue
        if not merged:
            merged.append(line)
            continue
        prev = merged[-1]
        if line == prev or line in prev:
            continue
        overlap = overlap_words(prev, line)
        if overlap:
            tail = " ".join(line.split()[overlap:]).strip()
            if tail:
                merged[-1] = f"{prev} {tail}".strip()
            continue
        if prev.endswith((".", "!", "?", "…")):
            merged.append(line)
        else:
            merged[-1] = f"{prev} {line}".strip()
    return paragraphize_text(" ".join(merged))

def format_upload_date(value) -> str:
    raw = normalize_text(value)
    if re.fullmatch(r"\d{8}", raw):
        return f"{raw[:4]}-{raw[4:6]}-{raw[6:]}"
    return raw or "-"

def format_views(value) -> str:
    try:
        return f"{int(value or 0):,}".replace(",", " ")
    except Exception:
        return "0"

def subtitle_source_label(source: str) -> str:
    return "manual subtitles" if source == "manual" else "automatic captions"

def comment_meta_parts(item: dict) -> list[str]:
    parts = [normalize_text(item.get("author")) or "-"]
    votes = normalize_text(item.get("votes"))
    if votes and votes != "0":
        parts.append(f"👍 {votes}")
    if item.get("heart"):
        parts.append("❤️")
    time_text = normalize_text(item.get("time"))
    if time_text:
        parts.append(time_text)
    return parts

def quote_markdown(text: str, depth: int = 1) -> str:
    prefix = ">" * max(depth, 1)
    lines = (normalize_text(text) or "-").splitlines() or ["-"]
    return "\n".join(prefix if not line.strip() else f"{prefix} {line}" for line in lines)

def quote_plain(text: str, indent: str = "> ") -> str:
    lines = (normalize_text(text) or "-").splitlines() or ["-"]
    return "\n".join(indent if not line.strip() else f"{indent}{line}" for line in lines)

# ─── Subtitle parsers ─────────────────────────────────────────────────────────

LANG_PREFERENCE = ["ru", "ru-RU", "ru-ru", "ru-orig", "en", "en-US", "en-us"]
EXT_PREFERENCE  = ["json3", "srv3", "vtt", "ttml", "srv2", "srv1"]

def parse_json3_to_segments(content: str) -> list[str]:
    data = json.loads(content)
    lines = []
    for event in data.get("events", []):
        segs = event.get("segs")
        if not segs:
            continue
        parts = [seg.get("utf8", "").replace("\n", " ").strip() for seg in segs]
        parts = [p for p in parts if p]
        if parts:
            lines.append(" ".join(parts))
    return lines

def parse_vtt_to_segments(content: str) -> list[str]:
    ts_patterns = [
        r"^\d+$",
        r"^\d{2}:\d{2}:\d{2}[.,]\d{3}\s*-->\s*\d{2}:\d{2}:\d{2}[.,]\d{3}",
        r"^\d{2}:\d{2}[.:]\d{2,3}\s*-->\s*\d{2}:\d{2}[.:]\d{2,3}",
    ]
    lines = []
    for raw in content.splitlines():
        line = raw.strip()
        if not line:
            lines.append("")
            continue
        if line == "WEBVTT" or line.startswith(("NOTE", "Kind:", "Language:")):
            continue
        if any(re.match(p, line) for p in ts_patterns):
            continue
        lines.append(line)
    return lines

def parse_ttml_to_segments(content: str) -> list[str]:
    raw = re.sub(r"</p>", "\n\n", content, flags=re.I)
    raw = re.sub(r"<br\s*/?>", "\n", raw, flags=re.I)
    raw = re.sub(r"<[^>]+>", "", raw)
    raw = html_unescape_basic(raw)
    return [line.strip() for line in raw.splitlines() if line.strip()]

def parse_caption_content(content: str, ext: str) -> str:
    ext = (ext or "").lower()
    if ext == "json3":
        return merge_caption_segments(parse_json3_to_segments(content))
    if ext in {"vtt", "srv3", "srv2", "srv1"}:
        return merge_caption_segments(parse_vtt_to_segments(content))
    if ext == "ttml":
        return merge_caption_segments(parse_ttml_to_segments(content))
    return merge_caption_segments(parse_vtt_to_segments(content))

# ─── Core logic ───────────────────────────────────────────────────────────────

@dataclass
class SubtitlePayload:
    text: str
    language: str
    source: str
    ext: str

def format_duration(value) -> str:
    try:
        value = int(value or 0)
    except Exception:
        return "-"
    h = value // 3600
    m = (value % 3600) // 60
    s = value % 60
    return f"{h}:{m:02d}:{s:02d}" if h else f"{m}:{s:02d}"

def get_video_info(url: str) -> dict:
    ydl_opts = {
        "skip_download": True,
        "quiet": True,
        "no_warnings": True,
        "noplaylist": True,
    }
    node_path = shutil.which("node")
    if node_path:
        ydl_opts["js_runtimes"] = {"node": {"path": node_path}}
    with YoutubeDL(ydl_opts) as ydl:
        info = ydl.extract_info(url, download=False)
    return info or {}

def fetch_comments(url: str, sort_mode: int, max_items: Optional[int], request_sleep: float) -> list[dict]:
    downloader = YoutubeCommentDownloader()
    items = []
    iterator = downloader.get_comments_from_url(url, sort_by=sort_mode, language="ru", sleep=request_sleep)
    if iterator is None:
        return items
    for idx, item in enumerate(iterator, start=1):
        cid = normalize_text(item.get("cid"))
        is_reply = bool(item.get("reply", False)) or ("." in cid)
        row = {
            "cid": cid,
            "parent_cid": infer_parent_cid(cid),
            "type": "reply" if is_reply else "comment",
            "author": normalize_text(item.get("author")) or "-",
            "votes": normalize_text(item.get("votes")),
            "heart": bool(item.get("heart", False)),
            "time": normalize_text(item.get("time")),
            "text": normalize_text(item.get("text")) or "-",
        }
        items.append(row)
        if max_items is not None and idx >= max_items:
            break
    return items

def _caption_candidates(info: dict):
    automatic = info.get("automatic_captions") or {}
    subtitles  = info.get("subtitles") or {}
    source_items = [("manual", subtitles, 0), ("automatic", automatic, 1)]
    candidates = []
    order = 0

    def lang_rank(lang):
        n = (lang or "").strip().lower()
        for i, p in enumerate(LANG_PREFERENCE):
            if n == p.lower():
                return (0, i)
        if n.startswith("ru"):
            return (1, 0)
        if n.startswith("en"):
            return (2, 0)
        return (3, 0)

    def track_rank(track):
        ext = (track.get("ext") or "").lower()
        try:
            return EXT_PREFERENCE.index(ext)
        except ValueError:
            return len(EXT_PREFERENCE)

    for source_name, pool, source_rank in source_items:
        for lang, tracks in pool.items():
            for track in sorted(tracks, key=track_rank):
                if track.get("url"):
                    candidates.append((lang_rank(lang), source_rank, order, lang, source_name, track))
                    order += 1
    return sorted(candidates, key=lambda x: (x[0], x[1], x[2]))

def fetch_subtitles_payload(info: dict) -> Optional[SubtitlePayload]:
    headers = {"User-Agent": "Mozilla/5.0", "Accept-Language": "ru,en;q=0.9"}
    for _, _, _, lang, source_name, track in _caption_candidates(info):
        try:
            r = requests.get(track["url"], headers=headers, timeout=60)
            r.raise_for_status()
            ext = (track.get("ext") or "").lower()
            text = parse_caption_content(r.text, ext)
            if text.strip():
                return SubtitlePayload(text=text, language=lang, source=source_name, ext=ext or "unknown")
        except Exception:
            continue
    return None

def video_metadata(url: str, info: dict) -> list[tuple[str, str]]:
    return [
        ("Video ID",    info.get("id") or extract_video_id(url)),
        ("URL",         url),
        ("Title",       info.get("title") or "-"),
        ("Channel",     info.get("channel") or info.get("uploader") or "-"),
        ("Upload date", format_upload_date(info.get("upload_date"))),
        ("Duration",    format_duration(info.get("duration"))),
        ("Views",       format_views(info.get("view_count"))),
    ]

def group_comment_threads(comments):
    threads, orphans = [], []
    roots_by_cid = {}
    last_root = None
    for item in comments:
        if item["type"] == "comment":
            thread = {**item, "replies_items": []}
            threads.append(thread)
            if item.get("cid"):
                roots_by_cid[item["cid"]] = thread
            last_root = thread
            continue
        parent = roots_by_cid.get(item.get("parent_cid") or "")
        if parent is None and last_root is not None:
            parent = last_root
        if parent is None:
            orphans.append(item)
        else:
            parent["replies_items"].append(item)
    return threads, orphans

def render_signature(item: dict, markdown: bool) -> str:
    parts = comment_meta_parts(item)
    if markdown:
        parts = [markdown_inline(p) for p in parts]
    return " · ".join(parts)

def build_comments_export(url: str, info: dict, comments: list[dict], fmt: str) -> str:
    n_comments = sum(1 for x in comments if x["type"] == "comment")
    n_replies   = sum(1 for x in comments if x["type"] == "reply")
    metadata = video_metadata(url, info) + [
        ("Total items", str(len(comments))),
        ("Comments",    str(n_comments)),
        ("Replies",     str(n_replies)),
    ]
    threads, orphans = group_comment_threads(comments)

    if export_extension(fmt) == "md":
        title_md = markdown_inline(info.get("title") or extract_video_id(url))
        lines = [f"# {title_md}", ""]
        for label, value in metadata:
            rendered = value if label == "URL" else markdown_inline(value)
            lines.append(f"- **{label}:** {rendered}")
        lines.extend(["", "## Discussion", ""])
        if not comments:
            lines.append("_No comments found._")
            return "\n".join(lines).rstrip() + "\n"
        blocks = []
        for thread in threads:
            block_lines = [render_signature(thread, True), "", normalize_text(thread.get("text")) or "-"]
            for reply in thread["replies_items"]:
                reply_body = "\n".join([render_signature(reply, True), "", normalize_text(reply.get("text")) or "-"])
                block_lines.extend(["", quote_markdown(reply_body)])
            blocks.append("\n".join(block_lines).rstrip())
        if orphans:
            orphan_lines = ["### Replies Without Parent", ""]
            for reply in orphans:
                reply_body = "\n".join([render_signature(reply, True), "", normalize_text(reply.get("text")) or "-"])
                orphan_lines.extend([quote_markdown(reply_body), ""])
            blocks.append("\n".join(orphan_lines).rstrip())
        lines.append("\n\n---\n\n".join(blocks))
        return "\n".join(lines).rstrip() + "\n"

    lines = [f"{label.upper()}: {value}" for label, value in metadata]
    lines.extend(["", "DISCUSSION", ""])
    if not comments:
        lines.append("No comments found.")
        return "\n".join(lines).rstrip() + "\n"
    blocks = []
    for thread in threads:
        block_lines = [render_signature(thread, False), normalize_text(thread.get("text")) or "-"]
        for reply in thread["replies_items"]:
            reply_body = "\n".join([render_signature(reply, False), normalize_text(reply.get("text")) or "-"])
            block_lines.extend(["", quote_plain(reply_body)])
        blocks.append("\n".join(block_lines).rstrip())
    if orphans:
        orphan_lines = ["REPLIES WITHOUT PARENT"]
        for reply in orphans:
            reply_body = "\n".join([render_signature(reply, False), normalize_text(reply.get("text")) or "-"])
            orphan_lines.extend(["", quote_plain(reply_body)])
        blocks.append("\n".join(orphan_lines).rstrip())
    lines.append("\n\n" + ("\n\n" + ("-" * 80) + "\n\n").join(blocks))
    return "\n".join(lines).rstrip() + "\n"

def build_subtitles_export(url: str, info: dict, payload: SubtitlePayload, fmt: str) -> str:
    metadata = video_metadata(url, info) + [
        ("Subtitle language", payload.language),
        ("Subtitle source",   subtitle_source_label(payload.source)),
        ("Subtitle format",   payload.ext),
    ]
    if export_extension(fmt) == "md":
        lines = [f"# {markdown_inline(info.get('title') or extract_video_id(url))}", ""]
        for label, value in metadata:
            rendered = value if label == "URL" else markdown_inline(value)
            lines.append(f"- **{label}:** {rendered}")
        lines.extend(["", "## Transcript", "", payload.text.strip()])
        return "\n".join(lines).rstrip() + "\n"
    lines = [f"{label.upper()}: {value}" for label, value in metadata]
    lines.extend(["", "TRANSCRIPT:", payload.text.strip()])
    return "\n".join(lines).rstrip() + "\n"

def write_summary(rows, output_dir: Path, fmt: str):
    ext = export_extension(fmt)
    summary_path = output_dir / f"summary.{ext}"
    total_items = total_comments = total_replies = 0
    if ext == "md":
        lines = ["# Export Summary", "", "| Title | URL | Total | Comments | Replies |",
                 "| --- | --- | ---: | ---: | ---: |"]
        for url, n_all, n_comments, n_replies, title in rows:
            lines.append("| " + " | ".join([
                markdown_table_cell(title), markdown_table_cell(url),
                str(n_all), str(n_comments), str(n_replies)
            ]) + " |")
            total_items += n_all; total_comments += n_comments; total_replies += n_replies
        lines.extend(["", f"- **Total items:** {total_items}",
                       f"- **Comments:** {total_comments}", f"- **Replies:** {total_replies}"])
        summary_path.write_text("\n".join(lines).rstrip() + "\n", encoding="utf-8", newline="\n")
        return
    lines = ["TITLE\tURL\tTOTAL\tCOMMENTS\tREPLIES"]
    for url, n_all, n_comments, n_replies, title in rows:
        lines.append(f"{title}\t{url}\t{n_all}\t{n_comments}\t{n_replies}")
        total_items += n_all; total_comments += n_comments; total_replies += n_replies
    lines.extend(["", f"TOTAL\t-\t{total_items}\t{total_comments}\t{total_replies}"])
    summary_path.write_text("\n".join(lines), encoding="utf-8", newline="\n")

# ─── Main entry point ─────────────────────────────────────────────────────────

def main():
    raw = sys.stdin.read()
    opts = json.loads(raw)

    urls               = opts["urls"]
    fmt                = opts.get("format", "md")
    sort_key           = opts.get("sort", "recent")
    max_items          = opts.get("limit") or None
    request_sleep      = opts.get("requestSleep", 20) / 1000.0
    between_sleep      = opts.get("betweenSleep", 500) / 1000.0
    output_dir_str     = opts.get("outdir", "./exports")
    export_comments    = opts.get("exportComments", True)
    export_subtitles   = opts.get("exportSubtitles", True)
    write_master       = opts.get("writeMaster", True)
    write_summary_flag = opts.get("writeSummary", True)

    sort_mode = SORT_BY_RECENT if sort_key == "recent" else SORT_BY_POPULAR

    output_dir = Path(output_dir_str).resolve()
    output_dir.mkdir(parents=True, exist_ok=True)
    comments_dir  = output_dir / "comments"
    subtitles_dir = output_dir / "subtitles"
    if export_comments:
        comments_dir.mkdir(exist_ok=True)
    if export_subtitles:
        subtitles_dir.mkdir(exist_ok=True)

    emit("log", f"[OUT] {output_dir}")

    file_ext = export_extension(fmt)
    master_blocks = []
    summary_rows  = []
    total_comments = total_replies = processed = 0
    first_preview_sent = False

    for idx, url in enumerate(urls, start=1):
        emit("progress", {
            "index": idx - 1,
            "current": idx - 1,
            "total": len(urls),
            "url": url,
            "stage": "started",
            "text": f"Processing {idx}/{len(urls)}..."
        })
        emit("log", f"[OPEN] {url}")

        try:
            info  = get_video_info(url)
            title = safe_filename(info.get("title") or extract_video_id(url))

            comments_doc = subtitles_doc = ""
            comments_path = subtitles_path = None
            cur_comments = cur_replies = 0

            if export_comments:
                comments = fetch_comments(url, sort_mode, max_items, request_sleep)
                comments_doc = build_comments_export(url, info, comments, fmt)
                comments_path = comments_dir / f"{title}.{file_ext}"
                comments_path.write_text(comments_doc, encoding="utf-8", newline="\n")
                cur_comments = sum(1 for x in comments if x["type"] == "comment")
                cur_replies  = sum(1 for x in comments if x["type"] == "reply")
                if write_master:
                    master_blocks.append(comments_doc)

            if export_subtitles:
                payload = fetch_subtitles_payload(info)
                if payload and payload.text.strip():
                    subtitles_doc = build_subtitles_export(url, info, payload, fmt)
                    subtitles_path = subtitles_dir / f"{title}.{file_ext}"
                    subtitles_path.write_text(subtitles_doc, encoding="utf-8", newline="\n")
                else:
                    emit("log", f"[WARN] Subtitles not found: {url}")

            total_comments += cur_comments
            total_replies  += cur_replies
            processed += 1
            summary_rows.append((url, cur_comments + cur_replies, cur_comments, cur_replies, title))

            if not first_preview_sent:
                preview = comments_doc or subtitles_doc or f"TITLE: {title}\nURL: {url}\n"
                emit("preview", preview)
                first_preview_sent = True

            emit("item_done", {
                "index": idx - 1,
                "url": url, "title": title,
                "comments": cur_comments, "replies": cur_replies,
                "comments_file": str(comments_path) if comments_path else "",
                "subtitles_file": str(subtitles_path) if subtitles_path else "",
            })
            emit("progress", {
                "index": idx - 1,
                "current": idx,
                "total": len(urls),
                "url": url,
                "stage": "completed",
                "text": f"Processed {idx}/{len(urls)}"
            })
            emit("log", f"[OK] {title} | comments={cur_comments}, replies={cur_replies}")

        except Exception as e:
            emit("item_error", {
                "index": idx - 1,
                "url": url,
                "message": f"{type(e).__name__}: {e}",
            })
            emit("log", f"[ERR] {url} | {type(e).__name__}: {e}")

        if idx < len(urls):
            time.sleep(between_sleep)

    sep = "\n\n---\n\n" if file_ext == "md" else "\n\n"
    if write_master and master_blocks:
        master_path = output_dir / f"all_comments.{file_ext}"
        master_path.write_text(sep.join(master_blocks).rstrip() + "\n", encoding="utf-8", newline="\n")

    if write_summary_flag and summary_rows:
        write_summary(summary_rows, output_dir, fmt)

    emit("progress", {
        "current": len(urls),
        "total": len(urls),
        "stage": "finished",
        "text": "Done"
    })
    emit("finished", {"processed": processed, "comments": total_comments, "replies": total_replies})

if __name__ == "__main__":
    main()
