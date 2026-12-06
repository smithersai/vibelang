"""Require one reviewed SHA-256 for every source file in the audit scope."""
import hashlib
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
TSC = "typescript/tsc/internal/"
PATTERNS = ["packages/compiler/register.mjs", TSC + "vibelangmapper/emit.go",
            TSC + "vibelangmapper/names.go", TSC + "vibelang/sql_parser.go",
            TSC + "vibelang/sql_expr_parser.go", TSC + "fswatch/fsevents_darwin*"]


def inventory():
    files = set()
    for pattern in PATTERNS:
        found = {p for p in ROOT.glob(pattern) if p.is_file() and not p.name.endswith("_test.go")}
        if not found:
            raise ValueError(f"no audit sources for {pattern}")
        files.update(found)
    return {p.relative_to(ROOT).as_posix(): hashlib.sha256(p.read_bytes()).hexdigest()
            for p in sorted(files)}


def main():
    rows = re.findall(r"^- `([^`]+)` `([0-9a-f]{64})`$", (ROOT / "SAFETY.md").read_text(), re.M)
    expected = inventory()
    if len(rows) != len(dict(rows)):
        raise SystemExit("duplicate safety audit entry")
    actual = dict(rows)
    for path in sorted(actual.keys() | expected.keys()):
        if actual.get(path) != expected.get(path):
            raise SystemExit(f"safety audit drift: {path}")
    print(f"{len(rows)} reviewed source files, zero drift")


if __name__ == "__main__":
    main()
