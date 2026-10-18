"""Fail when the docs and the server's routes disagree.

The endpoint reference must list every served route and nothing else. Every
other page may name only served routes, written as `METHOD /api/v1/path`.

Usage: check-api-endpoints.py ROUTES_FILE
ROUTES_FILE holds one "METHOD /api/v1/path" per line, as
server/scripts/api-routes.ts prints them from the OpenAPI document.
"""
import re
import sys
from pathlib import Path

SITE = Path(__file__).resolve().parent.parent
DOCS = SITE / "content"
DOC = DOCS / "docs" / "api-endpoints.mdx"
PAGES = [*DOCS.rglob("*.mdx"), *(SITE / "app").rglob("*.tsx")]
MENTION = re.compile(r"`((?:GET|POST|PUT|PATCH|DELETE) /api/v1/[^`?\s]*)")


def normalise(route: str) -> str:
    method, path = route.split(" ", 1)
    path = re.sub(r"\{[^}]+\}|:[A-Za-z]+", "{}", path)
    return f"{method} {path}"


def is_served(route: str, served: set[str]) -> bool:
    """Match a concrete example path such as /currencies/JPY against /currencies/{}."""
    method, path = route.split(" ", 1)
    if path.endswith("*"):
        return any(r.startswith(f"{method} {path[:-1]}") for r in served)
    parts = path.split("/")
    for r in served:
        m, p = r.split(" ", 1)
        q = p.split("/")
        if m == method and len(q) == len(parts) and all(a == b or a == "{}" for a, b in zip(q, parts)):
            return True
    return False


def main() -> int:
    served = {normalise(line.split("\t")[0].strip().replace("/api/v1", "", 1))
              for line in Path(sys.argv[1]).read_text().splitlines() if " " in line}
    served = {r for r in served if not r.endswith(("/openapi.json", "/docs"))} | {"GET /openapi.json", "GET /docs"}
    documented = {normalise(m.group(1)) for m in re.finditer(r"^\| `((?:GET|POST|PUT|PATCH|DELETE) /[^`]+)`", DOC.read_text(), re.M)}
    missing = sorted(served - documented)
    stale = sorted(documented - served)
    for page in sorted(PAGES):
        for n, line in enumerate(page.read_text().splitlines(), 1):
            for m in MENTION.finditer(line):
                route = normalise(m.group(1).replace("/api/v1", "", 1))
                if not is_served(route, served):
                    stale.append(f"{route} ({page.relative_to(SITE)}:{n})")
    for route in missing:
        print(f"not documented: {route}")
    for route in stale:
        print(f"documented but not served: {route}")
    if missing or stale:
        return 1
    print(f"API endpoints passed: {len(served)} routes documented, none stale")
    return 0


if __name__ == "__main__":
    sys.exit(main())
