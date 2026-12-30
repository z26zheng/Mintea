#!/usr/bin/env python3
"""Check the local mobile source before an EAS production build. Never start a build."""

import argparse
import json
import os
from pathlib import Path
import runpy
import subprocess


ROOT = Path(__file__).resolve().parents[1]
# Submission and pre-build checks must agree about the commit and hidden index flags.
submission = runpy.run_path(str(ROOT / "scripts/check-store-submission.py"))
REQUIRED = (*submission["MOBILE_FILES"], "apps/mintea/eas.json", "apps/mintea/app.config.js",
            "package.json", "package-lock.json", "apps/mintea/package.json", ".gitignore", "apps/mintea/.gitignore",
            "scripts/check-store-source.py", "scripts/check-store-submission.py")
# app.config.js selects the privacy manifest by platform and records provenance
# only for a production cloud worker. Keep those inputs under EAS control.
OVERRIDES = {"GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_CONFIG",
             "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "EAS_NO_VCS",
             "EAS_BUILD", "EAS_BUILD_PLATFORM", "EAS_BUILD_PROFILE", "EAS_BUILD_RUNNER",
             "EAS_BUILD_ID", "EAS_BUILD_PROJECT_ID", "EAS_BUILD_GIT_COMMIT_HASH"}


def has_overrides(settings):
    # Include Git's counted key/value pairs, command parameters and file
    # selectors. The release identity variables don't change source selection.
    return any(key in OVERRIDES or key.startswith("GIT_CONFIG_") for key in settings)


def profile_settings_match(profile, project):
    settings = profile.get("env", {})
    return (isinstance(settings, dict) and not has_overrides(settings)
            and settings.get("MINTEA_EAS_PROJECT_ID", project) == project
            and profile.get("withoutCredentials", False) is False and "config" not in profile)


def check_profile(app, project):
    try:
        config = json.loads((app / "app.json").read_text(encoding="utf-8"))["expo"]
        binding = config.get("extra", {}).get("eas", {}).get("projectId", project)
        valid = (config["name"] == "Mintea" and config["slug"] == "mintea" and binding == project
                 and config["ios"]["bundleIdentifier"] == config["android"]["package"] == "com.mintea.app")
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        valid = False
    if not valid:
        raise ValueError("Check the Mintea app identifiers and the Expo project binding.")

    try:
        eas = json.loads((app / "eas.json").read_text(encoding="utf-8"))
        base = eas["build"]["base"]
        prod = eas["build"]["production"]
        # A platform-specific build command or signing override inherited
        # from another profile would not be visible in production alone.
        valid = (eas["cli"]["appVersionSource"] == "remote" and prod["extends"] == "base"
                 and all(profile_settings_match(profile, project) for profile in (base, prod))
                 and not {"extends", "android", "ios"}.intersection(base)
                 and prod["distribution"] == "store" and prod["credentialsSource"] == "remote"
                 and prod["channel"] == prod["environment"] == "production"
                 and prod["developmentClient"] is False and prod["env"]["MINTEA_STORE_BUILD"] == "1"
                 and prod["android"] == {"buildType": "app-bundle", "autoIncrement": "versionCode"}
                 and prod["ios"] == {"simulator": False, "buildConfiguration": "Release", "autoIncrement": "buildNumber"}
                 and prod["ios"]["simulator"] is False)
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        valid = False
    if not valid:
        raise ValueError("Review the production EAS profile, remote signing and store configuration.")


def check_build_directory(source, app, revision, env):
    # EAS starts Git in the app directory with the operator's configuration.
    # A nested .git can be invisible to the parent checkout's status check.
    try:
        root, head = subprocess.run(
            ["git", "rev-parse", "--show-toplevel", "HEAD^{commit}"], cwd=app,
            env={**env, "GIT_NO_LAZY_FETCH": "1", "GIT_TERMINAL_PROMPT": "0"},
            timeout=15, capture_output=True, check=True,
        ).stdout.splitlines()
        matches = source.samefile(os.fsdecode(root)) and head == revision.encode("ascii")
    except (OSError, ValueError, subprocess.SubprocessError):
        matches = False
    if not matches:
        raise ValueError("The app build directory must resolve to the same approved checkout and revision.")


def check_source(root, revision, env):
    if not submission["GIT_REVISION"].fullmatch(revision):
        raise ValueError("Supply the full approved mobile revision.")
    if not submission["EAS_ID"].fullmatch(env.get("MINTEA_EAS_PROJECT_ID", "")):
        raise ValueError("Set MINTEA_EAS_PROJECT_ID to the approved Expo project UUID.")
    if has_overrides(env):
        raise ValueError("Use a normal checkout with no Git configuration, repository, index or EAS worker overrides.")

    try:
        source = submission["approved_checkout"](root, revision, "mobile", REQUIRED)
    except ValueError:
        # Only the submission tool accepts a separate --mobile-checkout.
        raise ValueError("Run this script in a clean, complete checkout at the approved mobile revision. "
                         "Check for missing files or hidden index changes.") from None
    app = source / "apps/mintea"
    check_build_directory(source, app, revision, env)
    # EAS gives .easignore precedence over .gitignore. A private Git exclude
    # can also leave a file invisible to git status but visible to the uploader.
    if any(os.path.lexists(folder / ".easignore") for folder in (source, app)):
        raise ValueError("Review the EAS upload rules before replacing the project Git ignore files.")
    git = submission["source_git"]
    try:
        if git(source, "ls-files", "--others", "--directory", "--no-empty-directory",
               "--exclude-per-directory=.gitignore", "-z"):
            raise ValueError("Local files outside the project ignore rules may be uploaded. Use a fresh checkout.")
        tracked = git(source, "ls-files", "--cached", "-z").split(b"\0")
        if any(name.lower().rsplit(b"/", 1)[-1] == b"credentials.json" or
               name.lower().endswith((b".jks", b".keystore", b".p12", b".p8", b".key", b".mobileprovision"))
               for name in tracked):
            raise ValueError("Remove signing files from the source and review their exposure before uploading.")
        if git(source, "ls-files", "--cached", "--ignored", "--exclude-per-directory=.gitignore", "-z"):
            raise ValueError("The project ignore rules exclude tracked source. Review the upload contents.")
    except (OSError, subprocess.SubprocessError):
        raise ValueError("Could not check the project upload rules.") from None

    check_profile(app, env["MINTEA_EAS_PROJECT_ID"])


def main():
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--mobile-revision", action=submission["SingleValue"], required=True)
    args = parser.parse_args()
    try:
        check_source(ROOT, args.mobile_revision, os.environ)
    except ValueError as error:
        raise SystemExit(str(error)) from None
    print(f"Local production source checks passed for {args.mobile_revision}.")
    print("Verify the EAS account, project, environment, signing credentials and quota separately.")


if __name__ == "__main__":
    main()
