from hashlib import sha256
from html.parser import HTMLParser
from pathlib import Path
import re
import sys
from urllib.parse import parse_qs, unquote, urljoin, urlsplit


ROOT = Path(__file__).resolve().parents[1]


class References(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.urls: list[str] = []
        self.inline_events: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        for name, value in attrs:
            if value is None:
                continue
            if name in {"src", "href", "poster"}:
                self.urls.append(value)
            if name == "srcset":
                self.urls.extend(candidate.strip().split()[0] for candidate in value.split(","))
            if name.startswith("on"):
                self.inline_events.append(f"{tag}[{name}]")


def audit(site: Path) -> None:
    checked = 0
    errors: list[str] = []
    pages = list(site.rglob("*.html"))
    for page in [*pages, *site.rglob("*.css")]:
        content = page.read_text()
        if page.suffix == ".html":
            references = References()
            references.feed(content)
            urls = references.urls
            errors.extend(f"{page.relative_to(site)}: inline event {event}"
                          for event in references.inline_events)
        else:
            urls = re.findall(r"url\(\s*['\"]?([^)'\"\s]+)", content)
        base = f"https://audit.invalid/{page.relative_to(site)}"
        for url in urls:
            resolved = urlsplit(urljoin(base, url))
            if resolved.scheme not in {"http", "https"} or resolved.netloc != "audit.invalid":
                continue
            path = unquote(resolved.path).removeprefix("/")
            target = (site / path).resolve()
            if not target.is_relative_to(site.resolve()):
                errors.append(f"{page.relative_to(site)}: outside artifact {url}")
                continue
            if target.is_dir():
                target /= "index.html"
            if not target.is_file():
                errors.append(f"{page.relative_to(site)}: missing {url} -> {path}")
                continue
            version = parse_qs(resolved.query).get("v")
            if target.suffix in {".css", ".js"} and "_next/static" not in path and not re.search(r"\.[0-9a-f]{8,}\.", target.name):
                expected = sha256(target.read_bytes()).hexdigest()[:10]
                if version != [expected]:
                    errors.append(f"{page.relative_to(site)}: missing or stale asset hash for {url}")
            checked += 1
    if errors:
        raise ValueError("\n".join(errors))
    print(f"{site.name}: {len(pages)} HTML pages, {checked} local targets passed; "
          "all srcset candidates exist, custom asset hashes match, no inline event attributes")


def main() -> None:
    sites = sys.argv[1:] or ["site"]
    for name in sites:
        site = ROOT / name
        if not (site / "index.html").is_file():
            raise ValueError(f"Not a built site: {site}")
        audit(site)


if __name__ == "__main__":
    main()
