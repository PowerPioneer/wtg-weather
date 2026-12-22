#!/usr/bin/env python3
"""Check a pull request against the machine-checkable repo rules.

Standard library only; no secrets, no network. Compares HEAD with the
merge-base of ``origin/main`` and prints one message per broken rule, naming
the file or commit and the CLAUDE.md article. Exit code 1 when anything fails.

Usage (CI sets the env vars, see .github/workflows/ci.yml):

    python3 scripts/ci/check_repo_rules.py --base origin/main --head <sha> \
        --title "$PR_TITLE" --labels "$PR_LABELS"
"""

from __future__ import annotations

import argparse
import re
import subprocess
import sys
from dataclasses import dataclass
from pathlib import PurePosixPath

CONVENTIONAL = re.compile(r"^(feat|fix|refactor|chore|docs|test)(\([^)\s]+\))?!?: \S")
MAX_SUBJECT = 72

# Rule 2. Patterns are matched against the repo-relative path of an added file.
FORBIDDEN_PATHS: list[tuple[re.Pattern[str], str]] = [
    (re.compile(r"(^|/)\.env[^/]*$"), "een .env-bestand"),
    (re.compile(r"^keys/"), "keys/"),
    (re.compile(r"^pipeline/data/"), "pipeline/data/"),
    (re.compile(r"\.pmtiles$"), "een .pmtiles-archief"),
    (re.compile(r"^tiles/"), "tiles/"),
]
FORBIDDEN_EXCEPTIONS = {".env.example", "tiles/.gitkeep"}

# Rule 3. Paths named in api/CLAUDE.md (Architecture: Auth, Paddle, Tile
# signing, Entitlements) and infra/CLAUDE.md (Tile signing at the edge).
SECURITY_PATHS = re.compile(
    r"^(api/src/wtg_api/(routers/(auth|paddle|paddle_checkout|billing|tiles|invites)\.py"
    r"|services/(sessions|signing|paddle|billing|entitlements|invites)\.py"
    r"|middleware/session\.py|deps\.py)"
    r"|web/src/app/\(auth\)/|web/src/lib/paddle\.ts$"
    r"|infra/caddy/|Caddyfile$)"
)
SECURITY_PARAGRAPH = re.compile(r"^\s*(security|beveiliging)\b[^\n]*:", re.IGNORECASE | re.MULTILINE)

MIGRATIONS = re.compile(r"^api/migrations/versions/[^/]+\.py$")
BOARD_LABEL = "board-approved"
PROTECTED_PLAN = "REBUILD_PLAN.md"

# Rule 6. A new source file needs a test file. Python: a ``test_<stem>.py``
# anywhere in the same project (api/ keeps its tests in api/tests/). Web: a
# ``<stem>.test.ts(x)`` next to the file.
PY_ROOTS = ("api/", "pipeline/")
PY_SKIP_DIRS = {"tests", "migrations", "models", "schemas", "templates", "demo", "docs", "scripts"}
PY_SKIP_NAMES = {"__init__.py", "__main__.py", "conftest.py", "config.py", "db.py", "setup.py"}
WEB_ROOT = "web/src/"
WEB_SKIP_DIRS = {"types", "ui"}  # components/ui is copy-paste shadcn
WEB_SKIP_STEMS = {
    "index", "layout", "loading", "error", "global-error", "not-found", "template",
    "types", "config", "opengraph-image", "instrumentation", "middleware",
}
WEB_EXTS = {".ts", ".tsx"}

LOCAL_STORAGE = re.compile(r"\blocalStorage\b")
COMMENT_LINE = re.compile(r"^\s*(//|/\*|\*|#)")


@dataclass(frozen=True)
class Commit:
    sha: str
    subject: str
    body: str


@dataclass(frozen=True)
class Change:
    status: str  # A, M, D
    path: str


@dataclass(frozen=True)
class Violation:
    rule: str
    where: str
    message: str

    def render(self) -> str:
        return f"[regel {self.rule}] {self.where}: {self.message}"


def check_conventional_commits(title: str | None, commits: list[Commit]) -> list[Violation]:
    out: list[Violation] = []
    subjects = ([("PR-titel", title)] if title is not None else []) + [
        (f"commit {c.sha[:8]}", c.subject) for c in commits
    ]
    art = "CLAUDE.md § Hard rules / .claude/rules/commit-style.md"
    for where, subject in subjects:
        if not CONVENTIONAL.match(subject):
            out.append(Violation("1 conventional commits", where,
                f"'{subject}' begint niet met feat|fix|refactor|chore|docs|test (optioneel met scope) ({art})"))
        if len(subject) > MAX_SUBJECT:
            out.append(Violation("1 conventional commits", where,
                f"onderwerp is {len(subject)} tekens, maximaal {MAX_SUBJECT} ({art})"))
    return out


def check_forbidden_paths(changes: list[Change]) -> list[Violation]:
    out: list[Violation] = []
    for ch in changes:
        if ch.status == "D" or ch.path in FORBIDDEN_EXCEPTIONS:
            continue
        for pattern, label in FORBIDDEN_PATHS:
            if pattern.search(ch.path):
                out.append(Violation("2 verboden paden", ch.path,
                    f"{label} mag nooit worden gecommit (CLAUDE.md § Hard rules; secrets, tiles en pipeline-data blijven buiten git)"))
                break
    return out


def check_security_note(changes: list[Change], commits: list[Commit]) -> list[Violation]:
    touched = [c.path for c in changes if SECURITY_PATHS.search(c.path)]
    if not touched:
        return []
    if any(SECURITY_PARAGRAPH.search(c.body) for c in commits):
        return []
    shown = ", ".join(touched[:3]) + (f" (+{len(touched) - 3})" if len(touched) > 3 else "")
    return [Violation("3 security-notitie", shown,
        "raakt auth, betalingen of tile signing, maar geen enkele commit-body heeft een paragraaf "
        "die begint met 'Security:' (CLAUDE.md § Hard rules; api/CLAUDE.md § Architecture; "
        "infra/CLAUDE.md § Tile signing at the edge)")]


def check_migrations(changes: list[Change]) -> list[Violation]:
    return [
        Violation("4 migraties forward-only", ch.path,
            f"bestaande migratie is {'verwijderd' if ch.status == 'D' else 'gewijzigd'}; "
            "maak een nieuwe migratie (api/CLAUDE.md § Migrations: never edit a migration after it's merged)")
        for ch in changes
        if MIGRATIONS.match(ch.path) and ch.status in {"M", "D"}
    ]


def check_rebuild_plan(changes: list[Change], labels: set[str]) -> list[Violation]:
    if BOARD_LABEL in labels:
        return []
    if any(ch.path == PROTECTED_PLAN for ch in changes):
        return [Violation("5 REBUILD_PLAN.md", PROTECTED_PLAN,
            f"gewijzigd zonder label '{BOARD_LABEL}' (dat zet alleen Joep; CLAUDE.md § Hard rules / wtg-repo-rules)")]
    return []


def expected_test(path: str) -> tuple[str, str] | None:
    """Return (kind, name) of the test a new source file needs, or None if exempt."""
    p = PurePosixPath(path)
    if p.suffix == ".py" and path.startswith(PY_ROOTS):
        if p.name in PY_SKIP_NAMES or p.name.startswith("test_") or PY_SKIP_DIRS & set(p.parts[1:-1]):
            return None
        return ("py", f"test_{p.stem}.py")
    if path.startswith(WEB_ROOT) and p.suffix in WEB_EXTS:
        if p.name.endswith(".d.ts") or ".test." in p.name or p.stem in WEB_SKIP_STEMS:
            return None
        if WEB_SKIP_DIRS & set(p.parts[:-1]):
            return None
        return ("web", p.stem)
    return None


def check_tests_next_to_source(changes: list[Change], tree: set[str]) -> list[Violation]:
    by_name: dict[str, set[str]] = {}
    for f in tree:
        by_name.setdefault(PurePosixPath(f).name, set()).add(f)
    out: list[Violation] = []
    for ch in changes:
        if ch.status != "A":
            continue
        exp = expected_test(ch.path)
        if exp is None:
            continue
        kind, name = exp
        if kind == "py":
            root = ch.path.split("/", 1)[0] + "/"
            found = any(f.startswith(root) for f in by_name.get(name, ()))
            hint = name
        else:
            directory = str(PurePosixPath(ch.path).parent)
            found = any((f"{directory}/{name}.test{e}" in tree) for e in (".ts", ".tsx"))
            hint = f"{name}.test.ts(x)"
        if not found:
            out.append(Violation("6 tests naast de bron", ch.path,
                f"nieuw bronbestand zonder {hint} (CLAUDE.md § Conventions: foo.py -> test_foo.py, Foo.tsx -> Foo.test.tsx; "
                "uitzonderingen staan in scripts/ci/check_repo_rules.py)"))
    return out


def check_local_storage(added_lines: dict[str, list[str]]) -> list[Violation]:
    out: list[Violation] = []
    for path, lines in added_lines.items():
        if not path.startswith(WEB_ROOT) or ".test." in path:
            continue
        if any(LOCAL_STORAGE.search(l) and not COMMENT_LINE.match(l) for l in lines):
            out.append(Violation("7 localStorage", path,
                "nieuw gebruik van localStorage; voorkeuren horen daar niet (web/CLAUDE.md § Rules: no localStorage for preferences)"))
    return out


def run_checks(
    *, title: str | None, commits: list[Commit], changes: list[Change], labels: set[str],
    tree: set[str], added_lines: dict[str, list[str]],
) -> list[Violation]:
    return [
        *check_conventional_commits(title, commits),
        *check_forbidden_paths(changes),
        *check_security_note(changes, commits),
        *check_migrations(changes),
        *check_rebuild_plan(changes, labels),
        *check_tests_next_to_source(changes, tree),
        *check_local_storage(added_lines),
    ]


# ---- git plumbing -----------------------------------------------------------

def git(*args: str) -> str:
    return subprocess.run(["git", *args], check=True, capture_output=True, text=True).stdout


def collect(base: str, head: str) -> tuple[list[Commit], list[Change], set[str], dict[str, list[str]]]:
    mb = git("merge-base", base, head).strip()
    commits = []
    for rec in git("log", "--no-merges", "--format=%H%x00%s%x00%b%x1e", f"{mb}..{head}").split("\x1e"):
        if rec.strip():
            sha, subject, body = rec.lstrip("\n").split("\x00", 2)
            commits.append(Commit(sha, subject, body))
    changes = []
    parts = git("diff", "--name-status", "--no-renames", "-z", mb, head).split("\x00")
    for i in range(0, len(parts) - 1, 2):
        changes.append(Change(parts[i][0], parts[i + 1]))
    tree = set(git("ls-tree", "-r", "--name-only", head).splitlines())
    added: dict[str, list[str]] = {}
    for ch in changes:
        if ch.status in {"A", "M"} and ch.path.startswith(WEB_ROOT):
            diff = git("diff", "-U0", "--no-renames", mb, head, "--", ch.path)
            added[ch.path] = [l[1:] for l in diff.splitlines() if l.startswith("+") and not l.startswith("+++")]
    return commits, changes, tree, added


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--base", default="origin/main")
    ap.add_argument("--head", default="HEAD")
    ap.add_argument("--title", default=None, help="PR title; omitted = only commits are checked")
    ap.add_argument("--labels", default="", help="comma-separated PR labels")
    args = ap.parse_args(argv)
    commits, changes, tree, added = collect(args.base, args.head)
    labels = {l.strip() for l in args.labels.split(",") if l.strip()}
    violations = run_checks(title=args.title, commits=commits, changes=changes,
                            labels=labels, tree=tree, added_lines=added)
    if violations:
        print(f"repo-rules: {len(violations)} overtreding(en)\n")
        for v in violations:
            print(f"  - {v.render()}")
        return 1
    print(f"repo-rules: ok ({len(commits)} commits, {len(changes)} bestanden gecontroleerd)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
