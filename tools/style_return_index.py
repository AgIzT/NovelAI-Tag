"""Build the exact-match lookup used when a submission has no added character prompts.

Only a normalized prompt digest and eligible dictionary IDs go in the lookup.
Keep the normalization in sync with functions/_style-original.js and the review runner.
"""
import hashlib
import json
import re

BOOKS = ("artist_nai5_personal", "artist_nai45_personal")
DEFAULTS = {"masterpiece", "very aesthetic", "no text"}
DIRECTORY = "style_returns"


def normalized_tokens(text):
    text = re.sub(r"</?artist>", "", str(text or ""), flags=re.I)
    tokens = []
    for part in re.split(r"[,，\r\n]", text):
        tag = part.strip().lower().replace("_", " ").replace("\\(", "(").replace("\\)", ")")
        tag = re.sub(r"\s+", " ", tag).strip(" ,")
        if tag:
            tokens.append(re.sub(r" *: *", ":", tag))
    while len(tokens) >= 3 and set(tokens[-3:]) == DEFAULTS:
        del tokens[-3:]
    return tokens


def style_shards(books):
    shards = {f"{DIRECTORY}/{i:x}.json": {} for i in range(16)}
    for version, book_id in enumerate(BOOKS):
        book = books.get(book_id + ".json")
        if not book or book.get("id") != book_id or book.get("nsfw"):
            continue
        for row in book["entries"]:
            path = row.get("path") or []
            if not path or path[0] not in ("单画师词典", "画风组词典") or not row.get("id"):
                continue
            grades = {str(row.get(k) or "").lower() for k in ("rating", "level")}
            dirs = [str(p).lower() for p in path]
            if grades - {"", "safe", "general", "sfw", "nsfw", "restricted", "r18"}:
                continue
            if any("r18g" in p or "重口" in p for p in dirs):
                continue
            adult = bool(row.get("nsfw") or grades & {"nsfw", "restricted", "r18"} or "nsfw" in dirs)
            ref = [version, row["id"], int(adult)]
            variants = [row.get("tags"), *(im.get("rawTag") for im in row.get("images") or [] if isinstance(im, dict))]
            for text in variants:
                tokens = normalized_tokens(text)
                if not tokens:
                    continue
                data = json.dumps(tokens, ensure_ascii=False, separators=(",", ":")).encode()
                digest = hashlib.sha256(data).hexdigest()
                refs = shards[f"{DIRECTORY}/{digest[0]}.json"].setdefault(digest, [])
                if ref not in refs:
                    refs.append(ref)
    return shards
