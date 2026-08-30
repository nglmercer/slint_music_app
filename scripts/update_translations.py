#!/usr/bin/env python3
"""Regenerate the gettext catalogs from the .slint sources.

Slint looks up every `@tr("…")` with the *enclosing component or global* as the
gettext message context, so a catalog built from context-less entries never
matches at runtime. This script extracts (context, msgid) pairs, refreshes
translations/slint_music_app.pot, merges the existing translations, and
compiles the .mo files.
"""
from __future__ import annotations

import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
UI_DIR = ROOT / "src" / "ui"
TRANSLATIONS = ROOT / "translations"
DOMAIN = "slint_music_app"
LOCALES = ("en", "es")

BLOCK_START = re.compile(r"\b(?:component|global)\s+([A-Za-z_][\w-]*)")
TR_CALL = re.compile(r'@tr\s*\(\s*"((?:[^"\\]|\\.)*)"')


def strip_comments(text: str) -> str:
    """Blank out comments while preserving offsets so spans stay aligned."""
    out = list(text)
    i, n = 0, len(text)
    in_string = False
    while i < n:
        char = text[i]
        if in_string:
            if char == "\\":
                i += 2
                continue
            if char == '"':
                in_string = False
        elif char == '"':
            in_string = True
        elif char == "/" and i + 1 < n and text[i + 1] == "/":
            while i < n and text[i] != "\n":
                out[i] = " "
                i += 1
            continue
        elif char == "/" and i + 1 < n and text[i + 1] == "*":
            while i < n and text[i : i + 2] != "*/":
                out[i] = " " if text[i] != "\n" else "\n"
                i += 1
            continue
        i += 1
    return "".join(out)


def extract(path: Path) -> list[tuple[str, str]]:
    """Return (context, msgid) for every @tr call in the file."""
    source = strip_comments(path.read_text(encoding="utf-8"))
    # Stack of (name, brace-depth-at-open) for the enclosing declarations.
    stack: list[tuple[str, int]] = []
    depth = 0
    pending: str | None = None
    found: list[tuple[str, str]] = []

    events: list[tuple[int, str, str]] = [
        (m.start(), "decl", m.group(1)) for m in BLOCK_START.finditer(source)
    ]
    events += [(m.start(), "tr", m.group(1)) for m in TR_CALL.finditer(source)]
    events += [(m.start(), "brace", m.group(0)) for m in re.finditer(r"[{}]", source)]
    events.sort()

    for _, kind, value in events:
        if kind == "decl":
            pending = value
        elif kind == "brace":
            if value == "{":
                depth += 1
                if pending is not None:
                    stack.append((pending, depth))
                    pending = None
            else:
                if stack and stack[-1][1] == depth:
                    stack.pop()
                depth -= 1
        else:
            found.append((stack[-1][0] if stack else "", value))
    return found


def po_escape(value: str) -> str:
    return value.replace("\\", "\\\\").replace('"', '\\"')


def load_translations(po_path: Path) -> dict[str, str]:
    """Read msgid -> msgstr, ignoring contexts (msgids are unique per string)."""
    if not po_path.is_file():
        return {}
    entries: dict[str, str] = {}
    msgid: str | None = None
    for raw in po_path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if line.startswith("msgid "):
            msgid = line[6:].strip().strip('"')
        elif line.startswith("msgstr ") and msgid is not None:
            msgstr = line[7:].strip().strip('"')
            if msgid and msgstr:
                entries.setdefault(msgid, msgstr)
            msgid = None
    return entries


def write_catalog(path: Path, header: str, pairs: list[tuple[str, str]], translations: dict[str, str]) -> None:
    lines = ['msgid ""', f'msgstr "{header}"', ""]
    for context, msgid in pairs:
        if context:
            lines.append(f'msgctxt "{po_escape(context)}"')
        lines.append(f'msgid "{po_escape(msgid)}"')
        lines.append(f'msgstr "{po_escape(translations.get(msgid, ""))}"')
        lines.append("")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("\n".join(lines), encoding="utf-8")


def main() -> int:
    pairs: list[tuple[str, str]] = []
    seen: set[tuple[str, str]] = set()
    for slint_file in sorted(UI_DIR.rglob("*.slint")):
        for context, msgid in extract(slint_file):
            key = (context, msgid)
            if key not in seen:
                seen.add(key)
                pairs.append(key)
    pairs.sort()

    if not pairs:
        print("no @tr strings found", file=sys.stderr)
        return 1

    write_catalog(
        TRANSLATIONS / f"{DOMAIN}.pot",
        r"Content-Type: text/plain; charset=UTF-8\n",
        pairs,
        {},
    )

    for locale in LOCALES:
        po_path = TRANSLATIONS / locale / "LC_MESSAGES" / f"{DOMAIN}.po"
        existing = load_translations(po_path)
        # English is the source language: fall back to the msgid itself.
        translations = {msgid: existing.get(msgid, msgid if locale == "en" else "") for _, msgid in pairs}
        write_catalog(
            po_path,
            f"Project-Id-Version: {DOMAIN}\\nContent-Type: text/plain; charset=UTF-8\\nLanguage: {locale}\\n",
            pairs,
            translations,
        )
        mo_path = po_path.with_suffix(".mo")
        subprocess.run(["msgfmt", "-o", str(mo_path), str(po_path)], check=True)
        missing = [msgid for _, msgid in pairs if not translations.get(msgid)]
        print(f"{locale}: {len(pairs)} entries, {len(missing)} untranslated")
        for msgid in dict.fromkeys(missing):
            print(f"  missing: {msgid}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
