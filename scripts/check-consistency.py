#!/usr/bin/env python3
"""Checks that the files a release touches agree with one another.

- The version in .claude-plugin/plugin.json is the newest released section of CHANGELOG.md, and every
  released section carries an ISO date and appears once.
- README.md and README.pt-BR.md list the same Claude Code versions, in the same order, in their versions
  table, and its first row is the floor in the manifest's engines field.
- Every version hooks/register.tsx gates on (a `*_SINCE = [2, 1, N]` constant) has a row in that table.

Standard library only. Exits 1 with one line per problem.
"""
import json
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
VERSION = re.compile(r"\d+\.\d+\.\d+")


def read(name):
    return (ROOT / name).read_text(encoding="utf-8")


def table_versions(name):
    """The versions in the first cell of each row of the README's Claude Code versions table."""
    rows, inside = [], False
    for line in read(name).splitlines():
        if line.startswith("| Claude Code |"):
            inside = True
            continue
        if inside:
            if not line.startswith("|"):
                break
            cell = line.split("|")[1]
            if set(cell.strip()) <= set("-: "):
                continue
            rows.append(VERSION.findall(cell))
    return rows


def main():
    problems = []
    manifest = json.loads(read(".claude-plugin/plugin.json"))
    version = manifest["version"]

    sections = re.findall(r"^## \[([^\]]+)\](.*)$", read("CHANGELOG.md"), re.M)
    released = [(name, rest) for name, rest in sections if name != "Unreleased"]
    if not released:
        problems.append("CHANGELOG.md has no released section")
    elif released[0][0] != version:
        problems.append(f"plugin.json is {version}, but the newest CHANGELOG.md section is {released[0][0]}")
    seen = set()
    for name, rest in released:
        if not re.fullmatch(r" - \d{4}-\d{2}-\d{2}", rest):
            problems.append(f"CHANGELOG.md [{name}] has no ' - YYYY-MM-DD' date")
        if name in seen:
            problems.append(f"CHANGELOG.md has [{name}] twice")
        seen.add(name)

    en, pt = table_versions("README.md"), table_versions("README.pt-BR.md")
    if not en:
        problems.append("README.md has no Claude Code versions table")
    if en != pt:
        problems.append(f"the versions tables differ: README.md {en}, README.pt-BR.md {pt}")
    floor = re.match(r">=\s*(\S+)", manifest.get("engines", {}).get("claude-code", ""))
    if not floor:
        problems.append("plugin.json has no engines['claude-code'] floor")
    elif en and (not en[0] or en[0][0] != floor.group(1)):
        problems.append(f"the versions table starts at {en[0]}, not at the engines floor {floor.group(1)}")

    listed = {v for row in en for v in row}
    gates = {".".join(parts) for parts in re.findall(r"_SINCE = \[(\d+), (\d+), (\d+)\]", read("hooks/register.tsx"))}
    for gate in sorted(gates - listed, key=lambda v: [int(p) for p in v.split(".")]):
        problems.append(f"hooks/register.tsx gates on {gate}, which the versions table does not list")

    for problem in problems:
        print(problem, file=sys.stderr)
    if not problems:
        print(f"ok: {version}, {len(en)} versions rows, {len(gates)} gates")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
