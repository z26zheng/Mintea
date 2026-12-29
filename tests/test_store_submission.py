import argparse
import contextlib
import io
import hashlib
import json
import os
from pathlib import Path
import runpy
import subprocess
import unittest
from unittest.mock import patch
import warnings
from tempfile import TemporaryDirectory
from zipfile import ZipFile


ROOT = Path(__file__).resolve().parents[1]
SCRIPT = runpy.run_path(str(ROOT / "scripts/check-store-submission.py"))
PROJECT = "71a3f060-43d2-4cb5-8af2-ca25643bddb6"
OTHER_PROJECT = "f7228bba-a3de-43f1-8fd9-f49248f50fc3"
BUILD_ID = "564672e9-22a1-4642-aeb0-c02a8019c0d3"
MOBILE_REVISION = "cd" * 20
REVISION = "ab" * 20
PUBLISHER = "Fixture Orchard Publishing LLC"
SUPPORT = "support@bank.example.com"
ORIGIN = "https://bank.example.com"
PUBLIC_PUBLISHER_ENV = {
    "EXPO_PUBLIC_MINTEA_PUBLISHER_NAME": PUBLISHER,
    "EXPO_PUBLIC_MINTEA_SUPPORT_EMAIL": SUPPORT,
    "EXPO_PUBLIC_MINTEA_SITE_URL": ORIGIN,
}
IOS_PLAID_ENV = {
    "MINTEA_PLAID_IOS_TEAM_ID": "ABCD123456",
    "EXPO_PUBLIC_MINTEA_SITE_URL": "https://bank.example.com",
}
IOS_PLAID_EXTRA = {"plaidIosLink": "https://bank.example.com/link/ios"}
ANDROID_PLAID_PACKAGE = "com.mintea.app"
ENTRIES = {
    "android": "base/assets/app.config",
    "ios": "Payload/Mintea.app/EXConstants.bundle/app.config",
}
STORE_SITE_CHECK = ["node", "scripts/check-client-export.mjs", "store-site", "--revision", REVISION]
IOS_STORE_SITE_CHECK = [*STORE_SITE_CHECK, "--ios-bank-return"]


class StoreSubmissionTest(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.directory = Path(directory.name).resolve()
        self.calls = []
        self.mobile = self.directory / "approved mobile"
        self.backend = self.directory / "approved backend"
        fixture = hashlib.sha256(f"{PUBLISHER}\n{SUPPORT}\n{ORIGIN}".encode()).hexdigest()
        self.sources = {
            self.mobile: {"revision": MOBILE_REVISION, "files": SCRIPT["MOBILE_FILES"]},
            self.backend: {"revision": REVISION, "files": (*SCRIPT["BACKEND_FILES"], "scripts/plaid-ios-association.mjs")},
        }
        identity = json.dumps({"origin": ORIGIN, "sha256": fixture})
        for checkout, source in self.sources.items():
            for name in source["files"]:
                path = checkout / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text(identity if name == SCRIPT["IDENTITY_FILE"] else "", encoding="utf-8")
        (self.mobile / "apps/mintea/app.json").write_text(
            json.dumps({"expo": {"android": {"package": ANDROID_PLAID_PACKAGE}, "version": "0.1.0"}}), encoding="utf-8")
        (self.backend / "apps/mintea").mkdir(parents=True)
        (self.backend / "apps/mintea/app.json").write_text(
            json.dumps({"expo": {"android": {"package": "com.mintea.next"}, "version": "0.2.0"}}), encoding="utf-8")
        approved = patch.dict(SCRIPT["approved_checkout"].__globals__, source_git=self.inspect_source)
        approved.start()
        self.addCleanup(approved.stop)

    def inspect_source(self, checkout, *arguments):
        source = self.sources.get(checkout)
        if source is None or source.get("unavailable"):
            raise subprocess.CalledProcessError(128, "git")
        if arguments[0] == "rev-parse":
            return os.fsencode(source.get("root", checkout)) + b"\n" + source["revision"].encode() + b"\n"
        if arguments[0] == "status":
            return source.get("status", b"")
        self.assertEqual(arguments, ("ls-files", "-v", "-z"))
        return source.get("index", b"".join(b"H " + os.fsencode(file) + b"\0" for file in source["files"]))

    def package(self, platform, embedded=PROJECT, extra=None, app_name="Mintea"):
        file = self.directory / ("mintea.aab" if platform == "android" else "mintea.ipa")
        embedded_extra = {
            "eas": {"projectId": embedded},
            "storeBuild": {"id": BUILD_ID, "revision": MOBILE_REVISION},
            **(extra or {}),
        }
        with ZipFile(file, "w") as archive:
            archive.writestr(ENTRIES[platform], json.dumps({"name": app_name, "extra": embedded_extra}))
        return file

    def verify(self, platform, artifact, *, project=PROJECT, revision=REVISION, run=None, bundletool=True, env=None,
               verified_publisher=PUBLISHER, build_id=BUILD_ID, mobile_revision=MOBILE_REVISION, digest=None,
               mobile_checkout=None, backend_checkout=None):
        def record(command, env, failure, timeout, *, cwd):
            self.calls.append((command, env, cwd))
        args = argparse.Namespace(platform=platform, artifact=artifact, build_number="17",
                                  bundletool=self.directory / "bundletool.jar" if platform == "android" and bundletool else None,
                                  backend_revision=revision, eas_build_id=build_id, mobile_revision=mobile_revision,
                                  mobile_checkout=mobile_checkout or self.mobile, backend_checkout=backend_checkout or self.backend,
                                  artifact_sha256=digest)
        settings = {"MINTEA_EAS_PROJECT_ID": project, **PUBLIC_PUBLISHER_ENV, **(env or {})}
        if verified_publisher is not None:
            settings["MINTEA_VERIFIED_PUBLISHER_NAME"] = verified_publisher
        return SCRIPT["check_submission"](args, settings, run=run or record)

    def test_submission_cli_rejects_ambiguous_approval_inputs(self):
        parse = SCRIPT["parse_arguments"]
        args = ["android", "mintea.aab", "--build-number", "17", "--eas-build-id", BUILD_ID,
                "--mobile-revision", MOBILE_REVISION, "--backend-revision", REVISION,
                "--mobile-checkout", str(self.mobile), "--backend-checkout", str(self.backend),
                "--bundletool", "bundletool.jar"]
        parsed = parse(args)
        self.assertEqual(parsed.backend_revision, REVISION)
        self.assertEqual(parsed.mobile_revision, MOBILE_REVISION)
        self.assertEqual(parsed.mobile_checkout, self.mobile)
        self.assertEqual(parsed.backend_checkout, self.backend)
        self.assertEqual(parsed.eas_build_id, BUILD_ID)
        self.assertIsNone(parsed.artifact_sha256)
        sha256 = "f" * 64
        for invalid in (
            [*args, "--backend-revision=" + "f" * 40],
            [*args, "--build-number", "18"],
            [*args, "--bundletool", "other.jar"],
            [*args, "--eas-build-id", OTHER_PROJECT],
            [*args, "--mobile-revision", REVISION],
            [*args, "--mobile-checkout", str(self.backend)],
            [*args, "--backend-checkout=" + str(self.mobile)],
            [*args, "--artifact-sha256", sha256, "--artifact-sha256", sha256],
            ["--backend" if arg == "--backend-revision" else arg for arg in args],
        ):
            with self.subTest(arguments=invalid), contextlib.redirect_stderr(io.StringIO()):
                with self.assertRaises(SystemExit) as error:
                    parse(invalid)
                self.assertEqual(error.exception.code, 2)

    def test_requires_the_exact_approved_build_and_mobile_revision_on_both_platforms(self):
        for platform in ENTRIES:
            with self.subTest(platform=platform):
                artifact = self.package(platform)
                for approval, message in (
                    ({"build_id": "short"}, "approved production EAS build UUID"),
                    ({"build_id": OTHER_PROJECT}, "does not match the approved EAS build ID"),
                    ({"mobile_revision": "abcdef0"}, "approved full mobile source revision"),
                    ({"mobile_revision": REVISION}, "does not match the approved mobile source revision"),
                ):
                    with self.subTest(approval=approval), self.assertRaisesRegex(ValueError, message):
                        self.verify(platform, artifact, **approval)
                artifact = self.package(platform, extra={"storeBuild": None})
                with self.assertRaisesRegex(ValueError, "missing its production EAS build and source metadata"):
                    self.verify(platform, artifact)
        self.assertEqual(self.calls, [])

    def test_recheck_compares_the_independently_recorded_digest_before_running_checks(self):
        artifact = self.package("ios")
        initial_digest = self.verify("ios", artifact)
        self.assertEqual(self.verify("ios", artifact, digest=initial_digest.upper()), initial_digest)
        self.calls.clear()
        # The same project, build ID and source revision can describe different bytes.
        with ZipFile(artifact, "a") as archive:
            archive.writestr("changed-entry", b"different candidate")
        with self.assertRaisesRegex(ValueError, "does not match the recorded candidate"):
            self.verify("ios", artifact, digest=initial_digest)
        with self.assertRaisesRegex(ValueError, "64 hexadecimal digits"):
            self.verify("ios", artifact, digest=initial_digest[:-1])
        self.assertEqual(self.calls, [])

    def test_held_submission_rejects_enabled_native_features_before_running_checks(self):
        for platform in ENTRIES:
            for extra, env, message in (
                ({"nativePushProjectId": PROJECT}, {}, "native push off"),
                ({}, {"EXPO_PUBLIC_MINTEA_NATIVE_PUSH": "true"}, "native push off"),
                ({"nativePushProjectId": PROJECT}, {"EXPO_PUBLIC_MINTEA_NATIVE_PUSH": "true"}, "native push off"),
                ({"nativeSimplefin": True}, {}, "native SimpleFIN off"),
                ({}, {"MINTEA_NATIVE_SIMPLEFIN": "true"}, "native SimpleFIN off"),
                ({"nativeSimplefin": True}, {"MINTEA_NATIVE_SIMPLEFIN": "true"}, "native SimpleFIN off"),
                ({"nativeSimplefin": "false"}, {}, "native SimpleFIN off"),
                ({}, {"MINTEA_WALLET_PICKER": "1"}, "Wallet transaction picker off"),
            ):
                with self.subTest(platform=platform, extra=extra, env=env):
                    with self.assertRaisesRegex(ValueError, message):
                        self.verify(platform, self.package(platform, extra=extra), env=env)
        self.assertEqual(self.calls, [])

    def test_held_submission_passes_off_settings_and_existing_billing_configuration(self):
        for platform, billing_key in (("ios", "IOS"), ("android", "ANDROID")):
            with self.subTest(platform=platform):
                self.calls.clear()
                env = {
                    "EXPO_PUBLIC_MINTEA_ANDROID_GOOGLE_SIGN_IN": "false",
                    "EXPO_PUBLIC_MINTEA_IOS_GOOGLE_APPLE_SIGN_IN": "false",
                    "EXPO_PUBLIC_MINTEA_NATIVE_PUSH": "false",
                    "MINTEA_NATIVE_SIMPLEFIN": "false",
                    "MINTEA_WALLET_PICKER": "0",
                    f"EXPO_PUBLIC_REVENUECAT_{billing_key}_KEY": "appl_fixture" if platform == "ios" else "goog_fixture",
                    "EXPO_PUBLIC_MINTEA_CONNECT": "true",
                }
                self.verify(platform, self.package(platform, extra={
                    "nativeSignIn": {"androidGoogle": False, "iosGoogleAndApple": False},
                    "nativeSimplefin": False,
                }), env=env)
                command, child, _ = self.calls[0]
                self.assertEqual(command[1], "scripts/check-store-build.py")
                self.assertEqual({key: child[key] for key in env}, env)

    def test_held_submission_rejects_native_google_in_the_package_or_verification_settings(self):
        for platform in ENTRIES:
            for setting, variable in (
                ("androidGoogle", "EXPO_PUBLIC_MINTEA_ANDROID_GOOGLE_SIGN_IN"),
                ("iosGoogleAndApple", "EXPO_PUBLIC_MINTEA_IOS_GOOGLE_APPLE_SIGN_IN"),
            ):
                enabled = {"nativeSignIn": {setting: True}}
                for extra, env in (
                    (enabled, {}),
                    (enabled, {variable: "false"}),
                    (enabled, {variable: "true"}),
                    ({}, {variable: "true"}),
                    ({}, {variable: "False"}),
                    ({"nativeSignIn": {setting: "false"}}, {}),
                    ({"nativeSignIn": {setting: 0}}, {}),
                    ({"nativeSignIn": None}, {}),
                ):
                    with self.subTest(platform=platform, setting=setting, extra=extra, env=env):
                        with self.assertRaisesRegex(ValueError, "requires Google sign-in off"):
                            self.verify(platform, self.package(platform, extra=extra), env=env)
        self.assertEqual(self.calls, [])

    def test_exact_project_and_file_for_both_platforms(self):
        for platform in ENTRIES:
            with self.subTest(platform=platform):
                artifact = self.package(platform)
                self.calls.clear()
                digest = self.verify(platform, artifact)
                self.assertEqual(digest, hashlib.sha256(artifact.read_bytes()).hexdigest())
                self.assertEqual(len(self.calls), 4)
                (verify, _, _), (listings, _, _), (site, _, _), (backend, _, _) = self.calls
                self.assertEqual([cwd for _, _, cwd in self.calls], [self.mobile, self.mobile, self.backend, self.backend])
                for _, child_env, _ in self.calls:
                    self.assertEqual(child_env, {"MINTEA_EAS_PROJECT_ID": PROJECT, **PUBLIC_PUBLISHER_ENV})
                self.assertEqual(verify[1:6], ["scripts/check-store-build.py", platform, str(artifact.resolve()), "--build-number", "17"])
                self.assertEqual(verify[6:], ["--bundletool", str(self.directory.resolve() / "bundletool.jar")]
                                 if platform == "android" else [])
                self.assertEqual(listings, ["node", "scripts/check-store-listings.mjs"])
                self.assertEqual(site, STORE_SITE_CHECK)
                if platform == "android":
                    self.assertEqual(backend[-2], REVISION)
                    self.assertEqual(json.loads(backend[-1]), {"plaidAndroidPackage": ANDROID_PLAID_PACKAGE})
                else:
                    self.assertEqual(backend[-1], REVISION)

    def test_local_subprocesses_use_older_package_inputs_and_newer_backend_contract(self):
        mobile_app = self.mobile / "apps/mintea/app.json"
        mobile_app.write_text(json.dumps({"expo": {"android": {"package": "com.mintea.mobilefixture"}, "version": "0.1.0"}}),
                              encoding="utf-8")
        (self.mobile / "scripts/check-store-build.py").write_text("""
import json
from pathlib import Path
assert json.loads(Path('apps/mintea/app.json').read_text())['expo']['version'] == '0.1.0'
""", encoding="utf-8")
        (self.mobile / "scripts/check-store-listings.mjs").write_text("""
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
assert.equal(JSON.parse(readFileSync('apps/mintea/app.json', 'utf8')).expo.version, '0.1.0');
""", encoding="utf-8")
        (self.backend / "scripts/check-client-export.mjs").write_text(f"""
import assert from 'node:assert/strict';
import {{ readFileSync }} from 'node:fs';
assert.deepEqual(process.argv.slice(2), ['store-site', '--revision', '{REVISION}']);
assert.equal(JSON.parse(readFileSync('apps/mintea/app.json', 'utf8')).expo.version, '0.2.0');
""", encoding="utf-8")
        (self.backend / "scripts/verify-production-readiness.mjs").write_text(f"""
import assert from 'node:assert/strict';
export async function readyForDistribution(env, request, callbacks) {{
  assert.equal(env.GITHUB_SHA, '{REVISION}');
  assert.deepEqual(callbacks, {{ plaidAndroidPackage: 'com.mintea.mobilefixture' }});
  assert.equal(request, undefined);
  return true;
}}
""", encoding="utf-8")
        artifact = self.package("android")
        digest = self.verify("android", artifact, run=SCRIPT["run_check"],
                             env={"PATH": os.environ["PATH"], "PYTHONDONTWRITEBYTECODE": "1"})
        self.assertEqual(digest, hashlib.sha256(artifact.read_bytes()).hexdigest())
        # A previously approved checkout with only the old release marker
        # cannot supply the mandatory current-settings decision.
        (self.backend / "scripts/verify-production-readiness.mjs").write_text(
            "export async function ready() { return true; }", encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "backend"):
            self.verify("android", artifact, run=SCRIPT["run_check"],
                        env={"PATH": os.environ["PATH"], "PYTHONDONTWRITEBYTECODE": "1"})

    def test_app_name_and_verified_publisher_are_independent_on_both_platforms(self):
        for platform in ENTRIES:
            for name in (PUBLISHER, "Mintea Preview", None):
                with self.subTest(platform=platform, name=name), self.assertRaisesRegex(ValueError, "embedded Expo app name"):
                    self.verify(platform, self.package(platform, app_name=name))
        self.assertEqual(self.calls, [])

    def test_checkout_roles_reject_wrong_missing_dirty_or_ambiguous_sources_before_checks(self):
        artifact = self.package("android")
        with self.assertRaisesRegex(ValueError, "--mobile-checkout.*approved mobile revision"):
            self.verify("android", artifact, mobile_checkout=self.backend)
        with self.assertRaisesRegex(ValueError, "--backend-checkout.*approved backend revision"):
            self.verify("android", artifact, backend_checkout=self.mobile)
        with self.assertRaisesRegex(ValueError, "approved backend source checkout"):
            self.verify("android", artifact, backend_checkout=self.directory / "missing")
        for override, message in (
            ({"root": self.directory}, "approved backend revision"),
            ({"unavailable": True}, "approved backend source checkout"),
            ({"status": b" M scripts/verify-production-readiness.mjs\0"}, "clean, complete checkout"),
            ({"status": b"?? scripts/stale-release.mjs\0"}, "clean, complete checkout"),
            ({"index": b"h scripts/verify-production-readiness.mjs\0"}, "hidden index changes"),
            ({"index": b"S scripts/check-client-export.mjs\0"}, "hidden index changes"),
        ):
            with self.subTest(override=override), patch.dict(self.sources[self.backend], override):
                with self.assertRaisesRegex(ValueError, message):
                    self.verify("android", artifact)
        with patch.dict(self.sources[self.backend], files=tuple(file for file in self.sources[self.backend]["files"]
                                                            if file != "scripts/verify-production-readiness.mjs")):
            with self.assertRaisesRegex(ValueError, "--backend-checkout is missing required tracked release checks"):
                self.verify("android", artifact)
        (self.backend / "scripts/verify-production-readiness.mjs").unlink()
        with self.assertRaisesRegex(ValueError, "--backend-checkout is missing required tracked release checks"):
            self.verify("android", artifact)
        self.assertFalse(self.calls)

    def test_same_revision_can_reuse_the_verifier_checkout(self):
        verify = SCRIPT["approved_checkout"]
        with patch.dict(verify.__globals__, ROOT=self.mobile):
            self.assertEqual(verify(None, MOBILE_REVISION, "mobile", SCRIPT["MOBILE_FILES"]), self.mobile)
            with self.assertRaisesRegex(ValueError, "--backend-checkout.*approved backend revision"):
                verify(None, REVISION, "backend", SCRIPT["BACKEND_FILES"])

    def test_publisher_identity_is_required_at_both_pinned_revisions(self):
        (self.backend / SCRIPT["IDENTITY_FILE"]).write_text(json.dumps({"origin": ORIGIN, "sha256": "a" * 64}), encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "approved Mintea release identity"):
            self.verify("ios", self.package("ios"))
        self.assertFalse(self.calls)

    def test_requires_the_verified_legal_publisher_before_running_any_checks(self):
        for platform in ENTRIES:
            artifact = self.package(platform)
            for missing in (None, "", "   "):
                with self.subTest(platform=platform, verified=missing):
                    with self.assertRaisesRegex(ValueError, "Set MINTEA_VERIFIED_PUBLISHER_NAME"):
                        self.verify(platform, artifact, verified_publisher=missing)
            for verified, public in (
                (PUBLISHER, "Fixture Orchard Publishing Inc."),
                (PUBLISHER, "Fixture Orchard Press LLC"),
                (PUBLISHER, "Fixture  Orchard Publishing LLC"),
                (PUBLISHER, " " + PUBLISHER),
                (PUBLISHER + " ", PUBLISHER + " "),
                (PUBLISHER, ""),
            ):
                with self.subTest(platform=platform, verified=verified, public=public):
                    with self.assertRaisesRegex(ValueError, "must exactly match the verified legal name") as error:
                        self.verify(platform, artifact, verified_publisher=verified,
                                    env={"EXPO_PUBLIC_MINTEA_PUBLISHER_NAME": public})
                    self.assertNotIn(PUBLISHER, str(error.exception))
        self.assertEqual(self.calls, [])

    def test_matching_typos_and_unapproved_contact_or_host_do_not_reach_a_remote_check(self):
        for platform in ENTRIES:
            artifact = self.package(platform)
            for field, value in (
                ("EXPO_PUBLIC_MINTEA_PUBLISHER_NAME", "Fixture Orchard Publishing Inc."),
                ("EXPO_PUBLIC_MINTEA_SUPPORT_EMAIL", "personal@bank.example.com"),
                ("EXPO_PUBLIC_MINTEA_SUPPORT_EMAIL", ""),
                ("EXPO_PUBLIC_MINTEA_SITE_URL", "https://bank.example.com.other.test"),
                ("EXPO_PUBLIC_MINTEA_SITE_URL", ORIGIN + "//"),
                ("EXPO_PUBLIC_MINTEA_SITE_URL", ORIGIN + "/help"),
            ):
                with self.subTest(platform=platform, field=field):
                    verified = value if field == "EXPO_PUBLIC_MINTEA_PUBLISHER_NAME" else PUBLISHER
                    with self.assertRaisesRegex(ValueError, "approved Mintea release identity") as error:
                        self.verify(platform, artifact, env={field: value}, verified_publisher=verified)
                    if value:
                        self.assertNotIn(value, str(error.exception))
        self.assertEqual(self.calls, [])
        self.verify("ios", self.package("ios"), env={"EXPO_PUBLIC_MINTEA_SITE_URL": ORIGIN + "/"})

    def test_fails_before_running_subprocesses_with_invalid_approval_or_archive(self):
        for platform in ENTRIES:
            with self.subTest(platform=platform):
                artifact = self.package(platform)
                with self.assertRaisesRegex(ValueError, "approved full production backend revision"):
                    self.verify(platform, artifact, revision="short")
                with self.assertRaisesRegex(ValueError, "approved EAS project UUID"):
                    self.verify(platform, artifact, project="")
                with self.assertRaisesRegex(ValueError, "does not match the approved EAS project"):
                    self.verify(platform, artifact, project=OTHER_PROJECT)
                with ZipFile(artifact, "w") as archive:
                    archive.writestr(ENTRIES[platform], "{}")
                with self.assertRaisesRegex(ValueError, "missing a readable EAS project binding"):
                    self.verify(platform, artifact)
                with ZipFile(artifact, "a") as archive, warnings.catch_warnings():
                    warnings.simplefilter("ignore", UserWarning)
                    archive.writestr(ENTRIES[platform], "{}")
                with self.assertRaisesRegex(ValueError, "one embedded Expo configuration"):
                    self.verify(platform, artifact)
        with self.assertRaisesRegex(ValueError, "exact signed AAB or IPA"):
            self.verify("ios", self.package("android"))
        with self.assertRaisesRegex(ValueError, "bundletool all-in-one JAR"):
            self.verify("android", self.package("android"), bundletool=False)
        self.assertEqual(self.calls, [])

    def test_checks_the_published_bank_return_and_association_only_for_an_opted_in_ios_upload(self):
        artifact = self.package("ios", extra=IOS_PLAID_EXTRA)
        self.assertEqual(self.verify("ios", artifact, env=IOS_PLAID_ENV), hashlib.sha256(artifact.read_bytes()).hexdigest())
        self.assertEqual(len(self.calls), 5)
        site, _, site_dir = self.calls[2]
        association, settings, association_dir = self.calls[3]
        backend, _, backend_dir = self.calls[4]
        self.assertEqual((site_dir, association_dir, backend_dir), (self.backend,) * 3)
        self.assertEqual(site, IOS_STORE_SITE_CHECK)
        self.assertEqual(association, ["node", "scripts/plaid-ios-association.mjs"])
        self.assertEqual(settings, {"MINTEA_EAS_PROJECT_ID": PROJECT, **PUBLIC_PUBLISHER_ENV, **IOS_PLAID_ENV})
        self.assertEqual(backend[-2], REVISION)
        self.assertEqual(json.loads(backend[-1]), IOS_PLAID_EXTRA)

        self.calls.clear()
        self.verify("android", self.package("android", extra=IOS_PLAID_EXTRA), env=IOS_PLAID_ENV)
        self.assertEqual(len(self.calls), 4)
        self.assertEqual(self.calls[2][0], STORE_SITE_CHECK)
        self.assertEqual(self.calls[3][0][-2], REVISION)
        self.assertEqual(json.loads(self.calls[3][0][-1]), {"plaidAndroidPackage": ANDROID_PLAID_PACKAGE})
        self.assertNotIn(association, [command for command, _, _ in self.calls])

    def test_rejects_mismatched_ios_opt_in_before_running_any_checks(self):
        for extra, env in ((IOS_PLAID_EXTRA, None), (None, IOS_PLAID_ENV), (IOS_PLAID_EXTRA, {"MINTEA_PLAID_IOS_TEAM_ID": ""})):
            with self.subTest(extra=extra, env=env), self.assertRaisesRegex(ValueError, "Match MINTEA_PLAID_IOS_TEAM_ID"):
                self.verify("ios", self.package("ios", extra=extra), env=env)
        self.assertEqual(self.calls, [])

    def test_failed_published_association_stops_before_probing_the_backend(self):
        def fail_association(command, env, failure, timeout, *, cwd):
            self.calls.append(command)
            if command == ["node", "scripts/plaid-ios-association.mjs"]:
                raise ValueError(failure)

        artifact = self.package("ios", extra=IOS_PLAID_EXTRA)
        with self.assertRaisesRegex(ValueError, "published Apple association could not be verified"):
            self.verify("ios", artifact, env=IOS_PLAID_ENV, run=fail_association)
        self.assertEqual(len(self.calls), 4)
        self.assertEqual(self.calls[-1], ["node", "scripts/plaid-ios-association.mjs"])

    def test_failed_published_site_stops_before_other_remote_checks(self):
        def fail_site(command, env, failure, timeout, *, cwd):
            self.calls.append(command)
            if command == IOS_STORE_SITE_CHECK:
                raise ValueError(failure)

        artifact = self.package("ios", extra=IOS_PLAID_EXTRA)
        with self.assertRaisesRegex(ValueError, f"published store pages could not be verified.*--revision {REVISION}"):
            self.verify("ios", artifact, env=IOS_PLAID_ENV, run=fail_site)
        self.assertEqual(len(self.calls), 3)
        self.assertEqual(self.calls[-1], IOS_STORE_SITE_CHECK)

    def test_local_validation_failure_stops_checks_and_artifact_changes_are_rejected(self):
        artifact = self.package("ios")

        def failing(command, *_, cwd):
            self.calls.append(command)
            raise ValueError("signed verifier failed")

        with self.assertRaisesRegex(ValueError, "signed verifier failed"):
            self.verify("ios", artifact, run=failing)
        self.assertEqual(len(self.calls), 1)

        def replace_during_backend(command, *_, cwd):
            if command[0] == "node" and "-e" in command:
                self.package("ios", OTHER_PROJECT)

        with self.assertRaisesRegex(ValueError, "upload file changed"):
            self.verify("ios", artifact, run=replace_during_backend)

    def test_mutated_upload_file_never_reaches_published_checks(self):
        def replace_during_local_validation(command, *_, cwd):
            self.calls.append(command)
            if "scripts/check-store-build.py" in command:
                self.package("ios", OTHER_PROJECT, extra=IOS_PLAID_EXTRA)

        artifact = self.package("ios", extra=IOS_PLAID_EXTRA)
        with self.assertRaisesRegex(ValueError, "upload file changed"):
            self.verify("ios", artifact, env=IOS_PLAID_ENV, run=replace_during_local_validation)
        self.assertEqual(len(self.calls), 2)
        self.assertEqual(self.calls[-1], ["node", "scripts/check-store-listings.mjs"])

    def test_checkout_change_stops_before_using_the_wrong_backend_contract(self):
        def advance_during_site_check(command, *_, cwd):
            self.calls.append(command)
            if command == STORE_SITE_CHECK:
                self.sources[cwd]["revision"] = "e" * 40

        with self.assertRaisesRegex(ValueError, "--backend-checkout.*approved backend revision"):
            self.verify("ios", self.package("ios"), run=advance_during_site_check)
        self.assertEqual(len(self.calls), 3)
        self.assertEqual(self.calls[-1], STORE_SITE_CHECK)

    def test_backend_probe_checks_native_bank_returns_and_revision_on_the_plaid_worker(self):
        fixture = """
import assert from 'node:assert/strict';
import { clientFunctions, connectFunctions, origin, release } from './scripts/verify-production-readiness.mjs';
const seen = new Set();
const probes = [];
let releaseChecks = 0;
let distributionChecks = 0;
globalThis.fetch = async (input, options) => {
  const url = new URL(input);
  assert.equal(url.origin, origin);
  assert.equal(options.redirect, 'error');
  const expected = release + '@' + process.argv[1];
  if (url.pathname === '/rest/v1/rpc/mintea_release_version') {
    assert.equal(options.headers.apikey, process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY);
    releaseChecks++;
    return Response.json(expected);
  }
  if (options.method === 'GET') {
    assert.equal(options.credentials, 'omit');
    assert.deepEqual(options.headers, { apikey: process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY });
    if (url.pathname === '/rest/v1/rpc/mintea_distribution_version') {
      assert.equal(releaseChecks, 2);
      assert.equal(options.cache, 'no-store');
      distributionChecks++;
      return Response.json(process.env.FIXTURE_DRIFT ? null : expected);
    }
    if (url.pathname === '/auth/v1/settings') {
      return Response.json({ disable_signup: !process.env.FIXTURE_SIGNUP_OPEN, mailer_autoconfirm: false,
        external: { email: true, anonymous_users: false } });
    }
    assert.ok(['/rest/v1/rpc/mintea_signup_open', '/rest/v1/rpc/mintea_registration_available'].includes(url.pathname));
    return Response.json(false);
  }
  const worker = url.pathname.split('/').at(-1);
  if (options.method === 'POST') {
    assert.ok(connectFunctions.includes(worker));
    assert.equal(options.credentials, 'omit');
    assert.equal(options.body, '{}');
    const auth = options.headers.authorization;
    if (auth !== undefined) {
      assert.equal(worker, 'connect-billing-webhook');
      assert.equal(auth, 'Bearer mintea-release-probe-invalid');
    }
    probes.push(worker);
    return new Response(null, { status: 401 });
  }
  assert.equal(options.method, 'OPTIONS');
  assert.equal(options.headers, undefined);
  assert.equal(options.body, undefined);
  seen.add(worker);
  const revision = worker === process.env.FIXTURE_STALE_WORKER ? release : expected;
  const headers = new Headers({ 'x-mintea-release': revision });
  if (worker === process.env.FIXTURE_PLAID_WORKER && process.env.FIXTURE_PLAID_HEADER) {
    headers.set(process.env.FIXTURE_PLAID_HEADER_NAME, process.env.FIXTURE_PLAID_HEADER);
  }
  return new Response(null, { headers });
};
process.on('exit', () => {
  const finalProbe = process.env.FIXTURE_STATUS === '0' || Boolean(process.env.FIXTURE_DRIFT);
  assert.equal(releaseChecks, finalProbe ? 2 : 1);
  assert.equal(distributionChecks, finalProbe ? 1 : 0);
  assert.deepEqual(seen, new Set(clientFunctions));
  assert.deepEqual(probes.sort(), [...connectFunctions, 'connect-billing-webhook'].sort());
});
"""
        project = json.loads((ROOT / "scripts/production-supabase.json").read_text())["projectRef"]
        env = {
            "PATH": os.environ["PATH"], "EXPO_PUBLIC_SUPABASE_URL": f"https://{project}.supabase.co",
            "EXPO_PUBLIC_SUPABASE_ANON_KEY": "sb_publishable_fixture", "VERCEL_GIT_COMMIT_SHA": "cd" * 20,
        }
        callback = IOS_PLAID_EXTRA["plaidIosLink"]
        for scenario, expectations, header, header_worker, stale_worker, expected_status in (
            ("matching callback", IOS_PLAID_EXTRA, callback, "plaid-link-token", "", 0),
            ("signup open", IOS_PLAID_EXTRA, callback, "plaid-link-token", "", 1),
            ("iOS setting changed", IOS_PLAID_EXTRA, callback, "plaid-link-token", "", 1),
            ("Android setting changed", {"plaidAndroidPackage": ANDROID_PLAID_PACKAGE},
             ANDROID_PLAID_PACKAGE, "plaid-link-token", "", 1),
            ("different origin", IOS_PLAID_EXTRA, "https://other.example.com/link/ios", "plaid-link-token", "", 1),
            ("different URL", IOS_PLAID_EXTRA, callback + "/", "plaid-link-token", "", 1),
            ("disabled callback", IOS_PLAID_EXTRA, "disabled", "plaid-link-token", "", 1),
            ("missing header", IOS_PLAID_EXTRA, "", "plaid-link-token", "", 1),
            ("header on the wrong worker", IOS_PLAID_EXTRA, callback, "plaid-sync", "", 1),
            ("stale worker", IOS_PLAID_EXTRA, callback, "plaid-link-token", "plaid-link-token", 1),
            ("no opted-in callback with enabled worker", {}, callback, "plaid-link-token", "", 0),
            ("no opted-in callback with disabled worker", {}, "disabled", "plaid-link-token", "", 0),
            ("no opted-in callback with missing header", {}, "", "plaid-link-token", "", 0),
            ("no opted-in callback with stale worker", {}, "", "plaid-link-token", "plaid-link-token", 1),
            ("matching Android package", {"plaidAndroidPackage": ANDROID_PLAID_PACKAGE},
             ANDROID_PLAID_PACKAGE, "plaid-link-token", "", 0),
            ("wrong Android package", {"plaidAndroidPackage": ANDROID_PLAID_PACKAGE},
             "com.other.app", "plaid-link-token", "", 1),
            ("missing Android package", {"plaidAndroidPackage": ANDROID_PLAID_PACKAGE},
             "", "plaid-link-token", "", 1),
            ("Android package on the wrong worker", {"plaidAndroidPackage": ANDROID_PLAID_PACKAGE},
             ANDROID_PLAID_PACKAGE, "plaid-sync", "", 1),
        ):
            with self.subTest(scenario=scenario):
                args = [json.dumps(expectations)] if expectations else []
                header_name = "x-mintea-plaid-android" if "plaidAndroidPackage" in expectations else "x-mintea-plaid-ios"
                result = subprocess.run(
                    ["node", "--input-type=module", "-e", fixture + SCRIPT["BACKEND_PROBE"], REVISION, *args],
                    cwd=ROOT, env={
                        **env, "FIXTURE_PLAID_WORKER": header_worker, "FIXTURE_PLAID_HEADER": header,
                        "FIXTURE_SIGNUP_OPEN": "1" if scenario == "signup open" else "",
                        "FIXTURE_DRIFT": "1" if scenario.endswith("setting changed") else "",
                        "FIXTURE_PLAID_HEADER_NAME": header_name,
                        "FIXTURE_STALE_WORKER": stale_worker, "FIXTURE_STATUS": str(expected_status),
                    }, capture_output=True, text=True, timeout=10,
                )
                self.assertEqual(result.returncode, expected_status, result.stderr)
                self.assertEqual(result.stderr, "")


if __name__ == "__main__":
    unittest.main()
