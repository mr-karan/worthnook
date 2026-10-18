import json
from pathlib import Path

DOCS = Path(__file__).resolve().parents[1] / "content" / "docs"


def listed(folder: Path) -> list[str]:
    """Return every page a folder's meta.json lists, as paths relative to content/docs."""
    meta = json.loads((folder / "meta.json").read_text())
    result: list[str] = []
    for entry in meta["pages"]:
        if not isinstance(entry, str):
            raise ValueError(f"{folder}: navigation entries must be strings")
        if entry.startswith("---") or entry == "...":
            continue
        child = folder / entry
        if child.is_dir():
            result.extend(listed(child))
        else:
            result.append(str(child.relative_to(DOCS)))
    return result


def main() -> None:
    paths = listed(DOCS)
    sources = {str(path.relative_to(DOCS).with_suffix("")) for path in DOCS.rglob("*.mdx")}
    if len(paths) != len(set(paths)):
        raise ValueError("A guide appears more than once in navigation")
    if set(paths) != sources:
        raise ValueError(f"Missing sources: {sorted(set(paths) - sources)}; "
                         f"Unlisted guides: {sorted(sources - set(paths))}")
    folders = {p.parent for p in DOCS.rglob("*.mdx")} | {DOCS}
    unlisted_meta = [str(f) for f in folders if not (f / "meta.json").is_file()]
    if unlisted_meta:
        raise ValueError(f"Folders without meta.json: {unlisted_meta}")
    print(f"Navigation passed: {len(paths)} guides, each listed once, all sources present")


if __name__ == "__main__":
    main()
