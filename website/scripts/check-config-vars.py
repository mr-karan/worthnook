"""Fail when the Configuration page and the server's environment variables disagree.

Usage: check-config-vars.py
Every WORTHNOOK_* variable the server reads must be documented, and every
variable the page documents must be one the server reads.
"""
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SOURCE = ROOT / "server" / "src"
PAGE = ROOT / "website" / "content" / "docs" / "configuration.mdx"
# Set by the image build, never by an operator.
INTERNAL = {"WORTHNOOK_BUILD_REVISION"}
READ = re.compile(r'"(WORTHNOOK_[A-Z0-9_]+)"|process\.env\.(WORTHNOOK_[A-Z0-9_]+)')


def main() -> int:
    read = set()
    for path in SOURCE.rglob("*.ts"):
        if path.name.endswith(".test.ts"):
            continue
        for match in READ.finditer(path.read_text()):
            read.add(match.group(1) or match.group(2))
    read -= INTERNAL
    documented = set(re.findall(r"^\| `(WORTHNOOK_[A-Z0-9_]+)`", PAGE.read_text(), re.M))
    missing = sorted(read - documented)
    stale = sorted(documented - read)
    for name in missing:
        print(f"not documented: {name}")
    for name in stale:
        print(f"documented but not read: {name}")
    if missing or stale:
        return 1
    print(f"Configuration passed: {len(read)} variables documented, none stale")
    return 0


if __name__ == "__main__":
    sys.exit(main())
