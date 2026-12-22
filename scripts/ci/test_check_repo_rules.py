"""Tests for check_repo_rules.py: per rule one case that passes and one that fails."""

from __future__ import annotations

import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import check_repo_rules as c  # noqa: E402

A, M, D = "A", "M", "D"


def commit(subject: str, body: str = "") -> c.Commit:
    return c.Commit("deadbeefcafe", subject, body)


def chg(status: str, path: str) -> c.Change:
    return c.Change(status, path)


class ConventionalCommits(unittest.TestCase):
    def test_valid_title_and_commits_pass(self) -> None:
        out = c.check_conventional_commits("feat(api): add thing", [commit("fix: x"), commit("test(web)!: y")])
        self.assertEqual(out, [])

    def test_unknown_type_fails_and_names_commit(self) -> None:
        out = c.check_conventional_commits("feat: ok", [commit("Update stuff")])
        self.assertEqual(len(out), 1)
        self.assertIn("commit deadbeef", out[0].render())

    def test_title_without_type_fails(self) -> None:
        self.assertEqual(len(c.check_conventional_commits("add thing", [])), 1)

    def test_missing_space_after_colon_fails(self) -> None:
        self.assertEqual(len(c.check_conventional_commits("feat:x", [])), 1)

    def test_72_chars_passes_73_fails(self) -> None:
        ok = "fix: " + "a" * 67
        self.assertEqual(len(ok), 72)
        self.assertEqual(c.check_conventional_commits(ok, []), [])
        self.assertEqual(len(c.check_conventional_commits(ok + "a", [])), 1)


class ForbiddenPaths(unittest.TestCase):
    def test_normal_files_pass(self) -> None:
        self.assertEqual(c.check_forbidden_paths([chg(A, "api/src/x.py"), chg(A, ".env.example")]), [])

    def test_env_files_fail(self) -> None:
        for p in [".env", ".env.local", "infra/beta/.env.beta", "web/.env.production"]:
            self.assertEqual(len(c.check_forbidden_paths([chg(A, p)])), 1, p)

    def test_other_forbidden_paths_fail(self) -> None:
        for p in ["keys/a.pem", "pipeline/data/x.nc", "world.pmtiles", "web/public/a.pmtiles", "tiles/free.bin"]:
            self.assertEqual(len(c.check_forbidden_paths([chg(A, p)])), 1, p)

    def test_gitkeep_and_deletions_pass(self) -> None:
        self.assertEqual(c.check_forbidden_paths([chg(A, "tiles/.gitkeep"), chg(D, "keys/old.pem")]), [])

    def test_lookalikes_pass(self) -> None:
        self.assertEqual(c.check_forbidden_paths([chg(A, "web/src/lib/keys/x.ts"), chg(A, "docs/tiles/x.md")]), [])


class SecurityNote(unittest.TestCase):
    PAY = [chg(M, "api/src/wtg_api/routers/paddle_checkout.py")]

    def test_unrelated_diff_needs_no_note(self) -> None:
        self.assertEqual(c.check_security_note([chg(M, "web/src/lib/units.ts")], [commit("fix: x")]), [])

    def test_note_in_any_commit_body_passes(self) -> None:
        commits = [commit("fix: a"), commit("fix: b", "Why.\n\nSecurity implication: payments.\n")]
        self.assertEqual(c.check_security_note(self.PAY, commits), [])

    def test_missing_note_fails_for_each_area(self) -> None:
        for p in ["api/src/wtg_api/routers/auth.py", "api/src/wtg_api/services/signing.py",
                  "api/src/wtg_api/services/billing.py", "web/src/app/(auth)/login/page.tsx"]:
            out = c.check_security_note([chg(M, p)], [commit("fix: x", "No note here.")])
            self.assertEqual(len(out), 1, p)
            self.assertIn(p, out[0].where)

    def test_word_security_in_prose_is_not_a_paragraph(self) -> None:
        out = c.check_security_note(self.PAY, [commit("fix: x", "This improves security of the thing")])
        self.assertEqual(len(out), 1)


class Migrations(unittest.TestCase):
    OLD = "api/migrations/versions/0004_trip_share_token.py"

    def test_new_migration_passes(self) -> None:
        self.assertEqual(c.check_migrations([chg(A, "api/migrations/versions/0099_new.py")]), [])

    def test_modified_migration_fails(self) -> None:
        out = c.check_migrations([chg(M, self.OLD)])
        self.assertEqual(len(out), 1)
        self.assertIn(self.OLD, out[0].render())

    def test_deleted_migration_fails(self) -> None:
        self.assertEqual(len(c.check_migrations([chg(D, self.OLD)])), 1)

    def test_env_py_is_not_a_migration(self) -> None:
        self.assertEqual(c.check_migrations([chg(M, "api/migrations/env.py")]), [])


class RebuildPlan(unittest.TestCase):
    def test_untouched_passes(self) -> None:
        self.assertEqual(c.check_rebuild_plan([chg(M, "README.md")], set()), [])

    def test_change_without_label_fails(self) -> None:
        self.assertEqual(len(c.check_rebuild_plan([chg(M, "REBUILD_PLAN.md")], {"bug"})), 1)

    def test_change_with_label_passes(self) -> None:
        self.assertEqual(c.check_rebuild_plan([chg(M, "REBUILD_PLAN.md")], {"board-approved"}), [])


class TestsNextToSource(unittest.TestCase):
    def check(self, added: str, tree: set[str]) -> list[c.Violation]:
        return c.check_tests_next_to_source([chg(A, added)], tree | {added})

    def test_python_with_test_in_api_tests_passes(self) -> None:
        self.assertEqual(self.check("api/src/wtg_api/services/foo.py", {"api/tests/test_foo.py"}), [])

    def test_python_without_test_fails(self) -> None:
        out = self.check("api/src/wtg_api/services/foo.py", {"api/tests/test_bar.py"})
        self.assertEqual(len(out), 1)
        self.assertIn("test_foo.py", out[0].message)

    def test_python_test_in_other_project_does_not_count(self) -> None:
        self.assertEqual(len(self.check("pipeline/src/wtg_pipeline/foo.py", {"api/tests/test_foo.py"})), 1)

    def test_python_allowlist(self) -> None:
        for p in ["api/src/wtg_api/__init__.py", "api/src/wtg_api/config.py", "api/src/wtg_api/models/user.py",
                  "api/src/wtg_api/schemas/trip.py", "api/migrations/versions/0100_x.py", "api/tests/test_new.py"]:
            self.assertEqual(self.check(p, set()), [], p)

    def test_web_with_sibling_test_passes(self) -> None:
        self.assertEqual(self.check("web/src/components/Foo.tsx", {"web/src/components/Foo.test.tsx"}), [])
        self.assertEqual(self.check("web/src/lib/units.ts", {"web/src/lib/units.test.ts"}), [])

    def test_web_without_sibling_test_fails(self) -> None:
        self.assertEqual(len(self.check("web/src/components/Foo.tsx", {"web/src/other/Foo.test.tsx"})), 1)

    def test_web_allowlist(self) -> None:
        for p in ["web/src/app/layout.tsx", "web/src/lib/index.ts", "web/src/types/trip.ts", "web/src/types.d.ts",
                  "web/src/components/ui/button.tsx", "web/src/app/loading.tsx", "web/src/app/Foo.test.tsx",
                  "web/src/app/globals.css"]:
            self.assertEqual(self.check(p, set()), [], p)

    def test_modified_file_is_not_checked(self) -> None:
        self.assertEqual(c.check_tests_next_to_source([chg(M, "api/src/wtg_api/x.py")], set()), [])


class LocalStorage(unittest.TestCase):
    def test_no_use_passes(self) -> None:
        self.assertEqual(c.check_local_storage({"web/src/lib/a.ts": ["const x = 1;"]}), [])

    def test_new_use_fails(self) -> None:
        out = c.check_local_storage({"web/src/lib/a.ts": ["window.localStorage.setItem('u', v);"]})
        self.assertEqual(len(out), 1)
        self.assertIn("web/src/lib/a.ts", out[0].render())

    def test_comments_and_tests_pass(self) -> None:
        added = {"web/src/lib/a.ts": [" * localStorage is out", "// no localStorage"],
                 "web/src/lib/a.test.ts": ["expect(localStorage.length).toBe(0)"]}
        self.assertEqual(c.check_local_storage(added), [])

    def test_outside_web_src_is_ignored(self) -> None:
        self.assertEqual(c.check_local_storage({"docs/x.md": ["localStorage"]}), [])


class EndToEnd(unittest.TestCase):
    """Real git repo: main plus a feature branch, through main()."""

    def sh(self, cwd: Path, *args: str) -> str:
        return subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@example.com", *args],
                              cwd=cwd, check=True, capture_output=True, text=True).stdout

    def run_main(self, repo: Path, *extra: str) -> int:
        import contextlib, io, os
        old = os.getcwd()
        os.chdir(repo)
        try:
            with contextlib.redirect_stdout(io.StringIO()):
                return c.main(["--base", "main", "--head", "HEAD", *extra])
        finally:
            os.chdir(old)

    def make_repo(self) -> Path:
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        repo = Path(tmp.name)
        self.sh(repo, "init", "-q", "-b", "main")
        (repo / "REBUILD_PLAN.md").write_text("plan\n")
        self.sh(repo, "add", "-A")
        self.sh(repo, "commit", "-q", "-m", "chore: init")
        self.sh(repo, "checkout", "-q", "-b", "feature")
        return repo

    def test_clean_branch_passes(self) -> None:
        repo = self.make_repo()
        (repo / "README.md").write_text("x\n")
        self.sh(repo, "add", "-A")
        self.sh(repo, "commit", "-q", "-m", "docs: readme")
        self.assertEqual(self.run_main(repo, "--title", "docs: readme"), 0)

    def test_bad_branch_fails_and_label_unlocks_only_plan(self) -> None:
        repo = self.make_repo()
        (repo / "REBUILD_PLAN.md").write_text("changed\n")
        (repo / ".env").write_text("A=1\n")
        self.sh(repo, "add", "-A")
        self.sh(repo, "commit", "-q", "-m", "Edit things")
        self.assertEqual(self.run_main(repo, "--title", "feat: ok"), 1)
        self.assertEqual(self.run_main(repo, "--title", "feat: ok", "--labels", "board-approved"), 1)  # .env + subject remain


if __name__ == "__main__":
    unittest.main()
