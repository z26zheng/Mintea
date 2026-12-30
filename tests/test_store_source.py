import json
import os
from pathlib import Path
import runpy
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest


ROOT = Path(__file__).resolve().parents[1]
SOURCE = runpy.run_path(str(ROOT / "scripts/check-store-source.py"))
PROJECT = "11111111-2222-4333-8444-555555555555"
ENV = {"MINTEA_EAS_PROJECT_ID": PROJECT}


class StoreSourceTest(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.home = Path(folder.name).resolve()
        self.root = self.home / "fictional mobile checkout"
        self.root.mkdir()
        self.env = {"PATH": os.environ.get("PATH", os.defpath), "HOME": str(self.home),
                    "GIT_AUTHOR_NAME": "Fixture", "GIT_COMMITTER_NAME": "Fixture",
                    "GIT_AUTHOR_EMAIL": "fixture@example.test", "GIT_COMMITTER_EMAIL": "fixture@example.test"}
        self.git("init", "--quiet")
        for relative in SOURCE["REQUIRED"]:
            target = self.root / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            if relative in (".gitignore", "apps/mintea/.gitignore", "apps/mintea/eas.json", "apps/mintea/app.json",
                            "scripts/check-store-source.py", "scripts/check-store-submission.py"):
                shutil.copyfile(ROOT / relative, target)
            else:
                target.write_text("{}", encoding="utf-8")
        self.revision = self.commit()

    def git(self, *args):
        return subprocess.run(["git", *args], cwd=self.root, env=self.env, check=True,
                              capture_output=True, text=True, timeout=15).stdout.strip()

    def commit(self):
        self.git("add", ".")
        self.git("commit", "--quiet", "-m", "Fictional source")
        return self.git("rev-parse", "HEAD")

    def check(self, revision=None, **env):
        SOURCE["check_source"](self.root, revision or self.revision, {**ENV, **env})

    def test_only_the_reviewed_source_with_a_project_is_accepted(self):
        self.check()
        for bad in ("a" * 40, self.revision[:8], "HEAD"):
            with self.subTest(bad=bad), self.assertRaisesRegex(ValueError, "approved"):
                self.check(bad)
        for bad in ("", "other", PROJECT + "\n"):
            with self.subTest(project=bad), self.assertRaisesRegex(ValueError, "project"):
                self.check(MINTEA_EAS_PROJECT_ID=bad)
        for name in ("GIT_DIR", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_WORK_TREE", "EAS_NO_VCS",
                     "EAS_BUILD", "EAS_BUILD_RUNNER", "EAS_BUILD_PROFILE", "EAS_BUILD_PLATFORM",
                     "EAS_BUILD_ID", "EAS_BUILD_PROJECT_ID", "EAS_BUILD_GIT_COMMIT_HASH"):
            with self.subTest(name=name), self.assertRaisesRegex(ValueError, "overrides"):
                self.check(**{name: "fixture"})

    def test_private_git_excludes_do_not_hide_upload_contents(self):
        extra = self.root / "apps/mintea/operator-draft"
        (self.root / ".git/info/exclude").write_text("operator-draft\n", encoding="utf-8")
        extra.write_text("example", encoding="utf-8")
        self.assertEqual(self.git("status", "--porcelain"), "")
        with self.assertRaisesRegex(ValueError, "outside the project"):
            self.check()
        extra.unlink()
        self.check()

    def test_uploader_cannot_inherit_git_configuration_overrides(self):
        other = self.home / "different workspace"
        other.mkdir()
        overrides = {"GIT_CONFIG_COUNT": "1", "GIT_CONFIG_KEY_0": "core.worktree",
                     "GIT_CONFIG_VALUE_0": str(other)}
        result = subprocess.run(["git", "config", "--get", "core.worktree"], cwd=self.root / "apps/mintea",
                                env={**self.env, **overrides}, capture_output=True, check=True, text=True, timeout=15)
        self.assertEqual(result.stdout.strip(), str(other))
        command = subprocess.run([sys.executable, "scripts/check-store-source.py", "--mobile-revision", self.revision],
                                 cwd=self.root, env={**self.env, **ENV, **overrides},
                                 capture_output=True, text=True, timeout=20)
        self.assertNotEqual(command.returncode, 0)
        self.assertIn("overrides", command.stderr)
        self.assertNotIn(str(other), command.stdout + command.stderr)
        for key in (*overrides, "GIT_CONFIG", "GIT_CONFIG_PARAMETERS", "GIT_CONFIG_GLOBAL", "GIT_CONFIG_SYSTEM",
                    "GIT_CONFIG_NOSYSTEM", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES"):
            with self.subTest(key=key), self.assertRaisesRegex(ValueError, "overrides"):
                self.check(**{key: "fixture"})
        self.check(GIT_AUTHOR_NAME="Test Release", GIT_COMMITTER_NAME="Test Release",
                   GIT_AUTHOR_EMAIL="git@example.test", GIT_COMMITTER_EMAIL="git@example.test")

    def test_build_directory_cannot_select_a_nested_git_checkout(self):
        app = self.root / "apps/mintea"
        self.git("init", "--quiet", str(app))
        self.git("-C", str(app), "add", ".")
        self.git("-C", str(app), "commit", "--quiet", "-m", "Unrelated fixture")
        self.assertEqual(self.git("status", "--porcelain"), "")
        self.assertEqual(Path(self.git("-C", str(app), "rev-parse", "--show-toplevel")).resolve(), app)
        with self.assertRaisesRegex(ValueError, "build directory"):
            self.check()

    def test_index_and_worktree_drift(self):
        config = "apps/mintea/app.json"
        path = self.root / config
        for flag in ("assume-unchanged", "skip-worktree"):
            with self.subTest(flag=flag):
                self.git("update-index", "--" + flag, config)
                path.write_text("{}", encoding="utf-8")
                self.assertEqual(self.git("status", "--porcelain"), "")
                with self.assertRaisesRegex(ValueError, "hidden index"):
                    self.check()
                self.git("update-index", "--no-" + flag, config)
                self.git("restore", config)
        scratch = self.root / "untracked"
        scratch.touch()
        with self.assertRaisesRegex(ValueError, "clean"):
            self.check()
        scratch.unlink()
        path.write_text("{}", encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "clean"):
            self.check()
        self.git("add", config)
        with self.assertRaisesRegex(ValueError, "clean"):
            self.check()

    def test_signing_names_ignored_even_at_the_repository_root(self):
        for directory in ("", "apps/mintea/"):
            for name in ("upload.jks", "upload.keystore", "credentials.json"):
                path = directory + name
                self.assertEqual(self.git("check-ignore", path), path)
        # A tracked placeholder cannot be hidden from the check by removing
        # an ignore rule or changing the file extension's case.
        for name in ("credentials.json", "upload.KEYSTORE"):
            with self.subTest(name=name):
                path = self.root / "apps/mintea" / name
                path.touch()
                self.git("add", "-f", path.relative_to(self.root).as_posix())
                revision = self.commit()
                with self.assertRaisesRegex(ValueError, "signing files"):
                    self.check(revision)
                path.unlink()

    def test_upload_ignore_rules_cannot_drop_tracked_files_or_change_silently(self):
        for folder in (self.root, self.root / "apps/mintea"):
            with self.subTest(directory=folder.name):
                path = folder / ".easignore"
                path.touch()
                with self.assertRaisesRegex(ValueError, "EAS upload rules"):
                    self.check(self.commit())
                path.unlink()
        with (self.root / ".gitignore").open("a", encoding="utf-8") as rules:
            rules.write("\n/apps/mintea/app.json\n")
        with self.assertRaisesRegex(ValueError, "exclude tracked"):
            self.check(self.commit())

    def test_existing_project_and_both_store_ids(self):
        config = self.root / "apps/mintea/app.json"
        app = json.loads(config.read_text(encoding="utf-8"))
        app["expo"]["extra"] = {"eas": {"projectId": PROJECT}}
        config.write_text(json.dumps(app), encoding="utf-8")
        revision = self.commit()
        self.check(revision)
        with self.assertRaisesRegex(ValueError, "project binding"):
            self.check(revision, MINTEA_EAS_PROJECT_ID="88888888" + PROJECT[8:])
        for os_name, key in (("ios", "bundleIdentifier"), ("android", "package")):
            with self.subTest(platform=os_name):
                app["expo"][os_name][key] = "com.example.fixture"
                config.write_text(json.dumps(app), encoding="utf-8")
                with self.assertRaisesRegex(ValueError, "identifiers"):
                    self.check(self.commit())
                app["expo"][os_name][key] = "com.mintea.app"

    def test_production_build_cannot_inherit_or_select_alternate_signing_or_artifact_types(self):
        path = self.root / "apps/mintea/eas.json"
        baseline = path.read_text(encoding="utf-8")
        for profile, key, alternate in (
            ("production", "channel", "preview"), ("production", "environment", "preview"),
            ("production", "distribution", "internal"), ("production", "credentialsSource", "local"),
            ("production", "developmentClient", True), ("production", "withoutCredentials", True),
            ("production", "env", {}), ("production", "ios", {"simulator": True}),
            ("production", "env", {"MINTEA_STORE_BUILD": "1", "EAS_BUILD_GIT_COMMIT_HASH": "a" * 40}),
            ("base", "env", {"EAS_BUILD_PLATFORM": "android"}),
            ("production", "env", {"MINTEA_STORE_BUILD": "1", "EAS_BUILD_PROFILE": "preview"}),
            ("base", "env", {"GIT_CONFIG_PARAMETERS": "fixture"}),
            ("production", "env", {"MINTEA_STORE_BUILD": "1", "GIT_CONFIG_COUNT": "1",
                                    "GIT_CONFIG_KEY_0": "core.worktree", "GIT_CONFIG_VALUE_0": "fixture"}),
            ("base", "env", {"MINTEA_EAS_PROJECT_ID": "88888888" + PROJECT[8:]}),
            ("production", "android", {"buildType": "apk"}),
            ("base", "android", {"gradleCommand": ":app:assembleDebug"}),
            ("base", "extends", "development"), ("base", "config", "other.yml"),
        ):
            with self.subTest(profile=profile, key=key):
                settings = json.loads(baseline)
                settings["build"][profile][key] = alternate
                path.write_text(json.dumps(settings), encoding="utf-8")
                with self.assertRaisesRegex(ValueError, "EAS profile"):
                    self.check(self.commit())

    def test_command_line_in_the_pinned_tree(self):
        def run(*args):
            return subprocess.run([sys.executable, "scripts/check-store-source.py", *args], cwd=self.root,
                                  env={**self.env, **ENV}, capture_output=True, text=True, timeout=20)
        args = ["--mobile-revision", self.revision]
        for invalid in ([], args * 2, ["--mobile-rev", self.revision], ["--mobile-revision", "HEAD"]):
            with self.subTest(args=invalid):
                result = run(*invalid)
                self.assertNotEqual(result.returncode, 0)
                self.assertNotIn("Traceback", result.stderr)
        result = run(*args)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn(self.revision, result.stdout)
        self.assertNotIn(PROJECT, result.stdout)
        wrong_commit = run("--mobile-revision", "a" * 40)
        self.assertNotEqual(wrong_commit.returncode, 0)
        self.assertIn("approved mobile revision", wrong_commit.stderr)
        self.assertNotIn("--mobile-checkout", wrong_commit.stderr)
        (self.root / "do-not-log-this-file").touch()
        result = run(*args)
        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn("do-not-log-this-file", result.stderr)
