"""Append a content hash to unhashed CSS and JS links in a built site.

Next.js files under _next/static carry a content hash and stay untouched.
Other CSS and JS keep their name across releases, so caches can pair new
HTML with old CSS. This rewrites each href/src to such a file as `name.css?v=<hash>`.

Usage: python3 scripts/version-assets.py <site_dir> [<site_dir> ...]
"""

import hashlib
import re
import sys
from pathlib import Path

HASHED_NAME = re.compile(r"\.[0-9a-f]{8,}\.")
LINK = re.compile(r'(?P<attr>(?:href|src)=")(?P<url>[^"?#]+\.(?:css|js))(?P<rest>[?#][^"]*)?(?P<end>")')


def version_site(site: Path) -> int:
    digests: dict[Path, str] = {}
    changed = 0
    for page in site.rglob("*.html"):
        text = page.read_text(encoding="utf-8")

        def stamp(match: re.Match[str]) -> str:
            url = match.group("url")
            if "://" in url or url.startswith("//") or "/_next/static/" in url or HASHED_NAME.search(url) or match.group("rest"):
                return match.group(0)
            if url.startswith("/"):
                target = site / url.lstrip("/")
            else:
                target = page.parent / url
            target = target.resolve()
            if not target.is_file():
                return match.group(0)
            if target not in digests:
                digests[target] = hashlib.sha256(target.read_bytes()).hexdigest()[:10]
            return f'{match.group("attr")}{url}?v={digests[target]}{match.group("end")}'

        updated = LINK.sub(stamp, text)
        if updated != text:
            page.write_text(updated, encoding="utf-8")
            changed += 1
    return changed


def main() -> None:
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    for arg in sys.argv[1:]:
        site = Path(arg)
        if not (site / "index.html").is_file():
            sys.exit(f"{site} is not a built site")
        print(f"{site}: versioned links in {version_site(site)} pages")


if __name__ == "__main__":
    main()
