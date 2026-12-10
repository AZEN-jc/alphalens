#!/usr/bin/env python3
"""Build AlphaLens single-file HTML from index_alphalens_v3.html + analytics.js + live.js + analysis_data.json."""
import json
import re
import subprocess
from pathlib import Path

BASE = Path(__file__).resolve().parent
SRC = BASE / "index_alphalens_v3.html"
ROOT_INDEX = BASE / "index.html"
DATA = BASE / "analysis_data.json"
ANCHOR = "/*__ALPHALENS_DATA__*/"
INLINE_SCRIPTS = [
    ('<script src="analytics.js"></script>', "analytics.js"),
    ('<script src="live.js"></script>', "live.js"),
]
_RE_SCRIPT_BLOCK = re.compile(r"<script\b[^>]*>[\s\S]*?</script>", flags=re.IGNORECASE)
_RE_SCRIPT_SRC = re.compile(r"<script\b[^>]*\bsrc\s*=", flags=re.IGNORECASE)
_RE_EXT_TAG = re.compile(
    r"<(?:link|img|iframe|source|audio|video)\b[^>]*\b(?:src|href)\s*=\s*['\"]?(?:https?:|//)[^'\"\s>]*",
    flags=re.IGNORECASE,
)
_RE_EXT_STYLESHEET = re.compile(
    r"<link\b[^>]*\brel\s*=\s*['\"]?stylesheet['\"]?[^>]*\bhref\s*=",
    flags=re.IGNORECASE,
)
_RE_STYLE_BLOCK = re.compile(r"<style\b[^>]*>([\s\S]*?)</style>", flags=re.IGNORECASE)
_RE_CSS_IMPORT = re.compile(r"@import\s+[^;\n]+", flags=re.IGNORECASE)
_RE_CSS_EXT_URL = re.compile(r"url\(\s*['\"]?(?:https?:|//)[^)'\"]*['\"]?\s*\)", flags=re.IGNORECASE)


def safe_inline_js(code: str) -> str:
    return code.replace("</script>", "<\\/script>").replace("</SCRIPT>", "<\\/SCRIPT>")


def find_external_assets(html: str) -> list[str]:
    """Return un-inlined or external CDN asset references in built HTML."""
    violations = _RE_SCRIPT_SRC.findall(html)
    no_scripts = _RE_SCRIPT_BLOCK.sub("", html)
    violations.extend(_RE_EXT_TAG.findall(no_scripts))
    violations.extend(_RE_EXT_STYLESHEET.findall(no_scripts))
    for css in _RE_STYLE_BLOCK.findall(no_scripts):
        violations.extend(_RE_CSS_IMPORT.findall(css))
        violations.extend(_RE_CSS_EXT_URL.findall(css))
    return violations


def render_single_file(base: Path = BASE) -> tuple[str, dict, int]:
    payload = json.loads((base / DATA.name).read_text(encoding="utf-8"))
    blob = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).replace("</", "<\\/")
    src_path = base / SRC.name
    html = src_path.read_text(encoding="utf-8")
    for tag, filename in INLINE_SCRIPTS:
        if html.count(tag) != 1:
            raise SystemExit(f"FATAL: {tag!r} appears {html.count(tag)} times in {src_path.name}, expected 1")
        js_code = safe_inline_js((base / filename).read_text(encoding="utf-8"))
        html = html.replace(tag, f'<script data-inline="{filename}">\n{js_code}\n</script>', 1)
    if html.count(ANCHOR) != 1:
        raise SystemExit(f"FATAL: anchor {ANCHOR!r} appears {html.count(ANCHOR)} times, expected 1")
    return html.replace(ANCHOR, blob, 1), payload, len(blob)


def main():
    html, payload, blob_len = render_single_file(BASE)
    ext_assets = find_external_assets(html)
    if ext_assets:
        raise SystemExit(
            f"FATAL: external/un-inlined assets remain: {ext_assets[:5]}. "
            f"Fix: inline the asset into {SRC.name} or remove the external reference."
        )
    scripts = re.findall(r"<script\b[^>]*>([\s\S]*?)</script>", html)
    if len(scripts) < 3:
        raise SystemExit(f"FATAL: expected >=3 inline scripts, found {len(scripts)}")
    chk = BASE / "__v3_syntax_check.js"
    try:
        for idx, code in enumerate(scripts, 1):
            chk.write_text(code, encoding="utf-8")
            r = subprocess.run(["node", "--check", str(chk)], capture_output=True, text=True)
            if r.returncode != 0:
                raise SystemExit(f"FATAL inline JS syntax (block #{idx}):\n{r.stderr[:1000]}")
    finally:
        chk.unlink(missing_ok=True)
    ROOT_INDEX.write_text(html, encoding="utf-8")
    print(f"wrote {ROOT_INDEX.name} ({ROOT_INDEX.stat().st_size} bytes)")
    print(
        f"  assets={len(payload.get('assets', {}))} dividends={len(payload.get('dividends', {}))} "
        f"presets={len(payload.get('presets', []))} payload={blob_len}B inlineScripts={len(scripts)}"
    )


if __name__ == "__main__":
    main()
