#!/usr/bin/env python3
"""Validate the exact AAB or IPA and probe release readiness before submission."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
from zipfile import BadZipFile, ZipFile


ROOT = Path(__file__).resolve().parent.parent
IDENTITY_FILE = "scripts/production-identity.json"
MOBILE_FILES = (IDENTITY_FILE, "apps/mintea/app.json", "scripts/check-store-build.py",
                "scripts/check-store-listings.mjs", "scripts/check-client-export.mjs")
BACKEND_FILES = (IDENTITY_FILE, "scripts/check-client-export.mjs", "scripts/verify-production-readiness.mjs",
                 "scripts/release/public-metadata.mjs", "scripts/optional-email-withdrawal-page.mjs",
                 "supabase/functions/_shared/withdrawalPaths.mjs", "supabase/functions/_shared/publicSender.mjs",
                 "scripts/production-supabase.json")
EAS_ID = re.compile(r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}", re.I | re.ASCII)
GIT_REVISION = re.compile(r"(?:[a-f0-9]{40}|[a-f0-9]{64})")
SHA256 = re.compile(r"[a-f0-9]{64}", re.I | re.ASCII)
IOS_CONFIG = re.compile(r"Payload/[^/]+\.app/EXConstants\.bundle/app\.config")
BACKEND_PROBE = """
import { readyForDistribution } from './scripts/verify-production-readiness.mjs';
const env = { ...process.env, VERCEL_GIT_COMMIT_SHA: '', GITHUB_SHA: process.argv[1] };
const plaidCallbacks = process.argv[2] === undefined ? undefined : JSON.parse(process.argv[2]);
if (!await readyForDistribution(env, undefined, plaidCallbacks)) process.exitCode = 1;
"""


def verify_eas_build(artifact, platform, project_id, build_id, revision):
    if not EAS_ID.fullmatch(project_id):
        raise ValueError("Set MINTEA_EAS_PROJECT_ID to the approved EAS project UUID.")

    try:
        with ZipFile(artifact) as archive:
            configs = [name for name in archive.namelist() if (
                name == "base/assets/app.config" if platform == "android" else IOS_CONFIG.fullmatch(name)
            )]
            if len(configs) != 1:
                raise ValueError("Expected one embedded Expo configuration in the upload file.")
            config = json.loads(archive.read(configs[0]))
        extra = config["extra"]
        embedded = extra["eas"]["projectId"]
    except (BadZipFile, json.JSONDecodeError, KeyError, TypeError, UnicodeError):
        raise ValueError("The upload file is missing a readable EAS project binding.") from None
    if embedded != project_id:
        raise ValueError("The upload file does not match the approved EAS project.")
    if config.get("name") != "Mintea":
        raise ValueError("The embedded Expo app name must match the Mintea store listings.")
    store_build = extra.get("storeBuild")
    if not isinstance(store_build, dict):
        raise ValueError("The upload file is missing its production EAS build and source metadata.")
    if store_build.get("id") != build_id:
        raise ValueError("The upload file does not match the approved EAS build ID.")
    if store_build.get("revision") != revision:
        raise ValueError("The upload file does not match the approved mobile source revision.")
    return extra


def check_held_store_features(extra, env):
    # The generic signed-package check follows the supplied settings. For this
    # submission, those settings must select the closed launch configuration.
    native_sign_in = extra.get("nativeSignIn", {})
    if (not isinstance(native_sign_in, dict)
            or native_sign_in.get("androidGoogle", False) is not False
            or native_sign_in.get("iosGoogleAndApple", False) is not False
            or (env.get("EXPO_PUBLIC_MINTEA_ANDROID_GOOGLE_SIGN_IN") or "false") != "false"
            or (env.get("EXPO_PUBLIC_MINTEA_IOS_GOOGLE_APPLE_SIGN_IN") or "false") != "false"):
        raise ValueError("The held store release requires Google sign-in off in the package and verification settings.")
    if "nativePushProjectId" in extra or (env.get("EXPO_PUBLIC_MINTEA_NATIVE_PUSH") or "false") != "false":
        raise ValueError("The held store release requires native push off in the package and verification settings.")
    if extra.get("nativeSimplefin", False) is not False or env.get("MINTEA_NATIVE_SIMPLEFIN", "false") != "false":
        raise ValueError("The held store release requires native SimpleFIN off in the package and verification settings.")
    if (env.get("MINTEA_WALLET_PICKER") or "0") != "0":
        raise ValueError("The held store release requires the Wallet transaction picker off.")


def check_publisher(env, source):
    # The public site and signed bundle can agree on the same misspelling.
    verified = env.get("MINTEA_VERIFIED_PUBLISHER_NAME", "")
    if not verified.strip():
        raise ValueError("Set MINTEA_VERIFIED_PUBLISHER_NAME to the verified legal name from the store account.")
    if verified != verified.strip() or verified != env.get("EXPO_PUBLIC_MINTEA_PUBLISHER_NAME"):
        raise ValueError("The public publisher must exactly match the verified legal name from the store account.")

    email = env.get("EXPO_PUBLIC_MINTEA_SUPPORT_EMAIL", "")
    origin = env.get("EXPO_PUBLIC_MINTEA_SITE_URL", "").removesuffix("/")
    values = (verified, email, origin)
    try:
        identity = json.loads((source / IDENTITY_FILE).read_text(encoding="utf-8"))
        approved_origin, approved_digest = identity["origin"], identity["sha256"]
    except (OSError, ValueError, KeyError, TypeError):
        raise ValueError("Could not read the approved Mintea release identity from the pinned checkout.") from None
    if (origin != approved_origin
            or any(not value or "\n" in value or "\r" in value for value in values)
            or hashlib.sha256("\n".join(values).encode("utf-8")).hexdigest() != approved_digest):
        raise ValueError("Check the publisher, support email and site against the approved Mintea release identity.")


def source_git(source, *arguments):
    # A caller's Git environment can redirect repository, index or object reads.
    env = {"PATH": os.environ.get("PATH", os.defpath), "GIT_NO_LAZY_FETCH": "1", "GIT_TERMINAL_PROMPT": "0"}
    return subprocess.run(["git", "--no-optional-locks", "--no-replace-objects", "-c", "core.fsmonitor=false",
                           "-C", str(source), *arguments], env=env, timeout=15, capture_output=True, check=True).stdout


def approved_checkout(checkout, revision, role, required_files):
    option = f"--{role}-checkout"
    try:
        source = (checkout or ROOT).resolve(strict=True)
        root, head = source_git(source, "rev-parse", "--show-toplevel", "HEAD^{commit}").splitlines()
        actual_root = Path(os.fsdecode(root)).resolve(strict=True)
    except (OSError, RuntimeError, ValueError, subprocess.SubprocessError):
        raise ValueError(f"Supply the root of the approved {role} source checkout with {option}.") from None
    if actual_root != source or head != revision.encode("ascii"):
        raise ValueError(f"{option} must point to the root of a checkout at the approved {role} revision.")
    try:
        status = source_git(source, "status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignore-submodules=none")
        index = source_git(source, "ls-files", "-v", "-z")
    except (OSError, subprocess.SubprocessError):
        raise ValueError(f"Could not verify the source in {option}.") from None
    index_entries = index.split(b"\0")
    if status or any(entry[:1] == b"S" or entry[:1].islower() for entry in index_entries):
        raise ValueError(f"{option} must be a clean, complete checkout with no hidden index changes.")
    tracked = {entry[2:] for entry in index_entries}
    for file in required_files:
        path = source / file
        if os.fsencode(file) not in tracked or not path.is_file() or path.resolve() != path:
            raise ValueError(f"{option} is missing required tracked release checks or configuration.")
    return source


def artifact_digest(artifact):
    digest = hashlib.sha256()
    with artifact.open("rb") as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def verify_artifact_digest(artifact, digest):
    if artifact_digest(artifact) != digest:
        raise ValueError("The upload file changed during verification. Check the current file again.")


def run_check(command, env, failure, timeout, *, cwd):
    try:
        subprocess.run(command, cwd=cwd, env=env, timeout=timeout, check=True, capture_output=True)
    except (OSError, subprocess.CalledProcessError, subprocess.TimeoutExpired):
        raise ValueError(failure) from None


def check_submission(args, env, run=run_check):
    if not EAS_ID.fullmatch(args.eas_build_id):
        raise ValueError("Supply the approved production EAS build UUID.")
    if not GIT_REVISION.fullmatch(args.mobile_revision):
        raise ValueError("Supply the approved full mobile source revision.")
    if not GIT_REVISION.fullmatch(args.backend_revision):
        raise ValueError("Supply the approved full production backend revision.")
    if args.artifact_sha256 is not None and not SHA256.fullmatch(args.artifact_sha256):
        raise ValueError("Supply the recorded upload file SHA-256 as 64 hexadecimal digits.")
    artifact = args.artifact.resolve()
    if not artifact.is_file() or artifact.suffix != {"android": ".aab", "ios": ".ipa"}[args.platform]:
        raise ValueError("Supply the exact signed AAB or IPA that will be submitted.")
    if args.platform == "android" and not args.bundletool:
        raise ValueError("Supply the bundletool all-in-one JAR with --bundletool.")

    digest = artifact_digest(artifact)
    if args.artifact_sha256 is not None and digest != args.artifact_sha256.lower():
        raise ValueError("The upload file SHA-256 does not match the recorded candidate.")
    extra = verify_eas_build(artifact, args.platform, env.get("MINTEA_EAS_PROJECT_ID", ""),
                             args.eas_build_id, args.mobile_revision)
    check_held_store_features(extra, env)
    ios_bank_return = args.platform == "ios" and "plaidIosLink" in extra
    if args.platform == "ios" and ios_bank_return != bool(env.get("MINTEA_PLAID_IOS_TEAM_ID")):
        raise ValueError("Match MINTEA_PLAID_IOS_TEAM_ID to the IPA's iOS bank return settings.")

    backend_files = (*BACKEND_FILES, "scripts/plaid-ios-association.mjs") if ios_bank_return else BACKEND_FILES
    mobile = approved_checkout(args.mobile_checkout, args.mobile_revision, "mobile", MOBILE_FILES)
    backend = approved_checkout(args.backend_checkout, args.backend_revision, "backend", backend_files)
    check_publisher(env, mobile)
    if backend != mobile:
        check_publisher(env, backend)
    if args.platform == "android":
        try:
            config = json.loads((mobile / "apps/mintea/app.json").read_text(encoding="utf-8"))
            android_package = config["expo"]["android"]["package"]
        except (OSError, ValueError, KeyError, TypeError):
            raise ValueError("Could not read the Android package ID from the pinned mobile checkout.") from None
        if not isinstance(android_package, str) or not android_package:
            raise ValueError("Could not read the Android package ID from the pinned mobile checkout.")
    # This local comparison needs no extra setting in Expo, the site or the probes.
    env = {key: value for key, value in env.items() if key != "MINTEA_VERIFIED_PUBLISHER_NAME"}

    command = [sys.executable, "scripts/check-store-build.py", args.platform, str(artifact),
               "--build-number", args.build_number]
    if args.bundletool:
        command.extend(["--bundletool", str(args.bundletool.resolve())])
    run(command, env, "Signed package validation failed. Run scripts/check-store-build.py from the mobile checkout for details.",
        600, cwd=mobile)
    run(["node", "scripts/check-store-listings.mjs"], env,
        "Store listing validation failed. Run scripts/check-store-listings.mjs from the mobile checkout for details.",
        30, cwd=mobile)
    verify_artifact_digest(artifact, digest)
    approved_checkout(mobile, args.mobile_revision, "mobile", MOBILE_FILES)
    approved_checkout(backend, args.backend_revision, "backend", backend_files)
    # The production website and backend are promoted from the same revision.
    site_command = ["node", "scripts/check-client-export.mjs", "store-site", "--revision", args.backend_revision]
    if ios_bank_return:
        site_command.append("--ios-bank-return")
    run(site_command, env,
        f"The published store pages could not be verified. Run {' '.join(site_command)} from the backend checkout for details.",
        20, cwd=backend)
    if ios_bank_return:
        approved_checkout(backend, args.backend_revision, "backend", backend_files)
        run(["node", "scripts/plaid-ios-association.mjs"], env,
            "The published Apple association could not be verified. Run scripts/plaid-ios-association.mjs from the backend checkout for details.",
            20, cwd=backend)
    backend_command = ["node", "--input-type=module", "-e", BACKEND_PROBE, args.backend_revision]
    backend_failure = "The approved production backend revision could not be verified. Check the release and public Supabase configuration."
    if ios_bank_return:
        # The package check already matched this signed value to the approved site and Apple team.
        backend_command.append(json.dumps({"plaidIosLink": extra["plaidIosLink"]}))
        backend_failure = ("The approved production backend revision or iOS Plaid callback could not be verified. "
                           "Check the release, public Supabase configuration and PLAID_IOS_REDIRECT_URI.")
    if args.platform == "android":
        # The package check already matched the signed manifest to this package ID.
        backend_command.append(json.dumps({"plaidAndroidPackage": android_package}))
        backend_failure = ("The approved production backend revision or Android Plaid package could not be verified. "
                           "Check the release, public Supabase configuration and PLAID_ANDROID_PACKAGE_NAME.")
    approved_checkout(backend, args.backend_revision, "backend", backend_files)
    run(backend_command, env, backend_failure, 45, cwd=backend)
    verify_artifact_digest(artifact, digest)
    approved_checkout(mobile, args.mobile_revision, "mobile", MOBILE_FILES)
    approved_checkout(backend, args.backend_revision, "backend", backend_files)
    return digest


class SingleValue(argparse.Action):
    """Reject ambiguous approval inputs before checking a package or making requests."""

    def __call__(self, parser, namespace, values, option_string=None):
        if getattr(namespace, self.dest) is not None:
            raise argparse.ArgumentError(self, "supply this option only once")
        setattr(namespace, self.dest, values)


def parse_arguments(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("platform", choices=("android", "ios"))
    parser.add_argument("artifact", type=Path, help="Exact signed AAB or IPA to submit")
    parser.add_argument("--build-number", action=SingleValue, required=True, help="Expected EAS build number or Android versionCode")
    parser.add_argument("--eas-build-id", action=SingleValue, required=True, help="Approved EAS production build UUID")
    parser.add_argument("--mobile-revision", action=SingleValue, required=True, help="Approved full Git revision of the mobile source")
    parser.add_argument("--backend-revision", action=SingleValue, required=True, help="Approved full Git revision of the production backend and website")
    parser.add_argument("--mobile-checkout", action=SingleValue, type=Path, help="Clean checkout at the approved mobile revision")
    parser.add_argument("--backend-checkout", action=SingleValue, type=Path, help="Clean checkout at the approved backend revision")
    parser.add_argument("--artifact-sha256", action=SingleValue, help="Previously recorded SHA-256 of the approved upload file")
    parser.add_argument("--bundletool", action=SingleValue, type=Path, help="Android bundletool all-in-one JAR")
    return parser.parse_args(argv)


def main():
    args = parse_arguments()
    try:
        digest = check_submission(args, os.environ)
    except OSError:
        raise SystemExit("Could not read the upload file.") from None
    except ValueError as error:
        raise SystemExit(str(error)) from None
    print(f"Verified {args.platform} build {args.build_number} for EAS build {args.eas_build_id}.")
    print(f"Mobile source revision: {args.mobile_revision}")
    print(f"Website and backend revision: {args.backend_revision}")
    print(f"Upload file SHA-256: {digest}")


if __name__ == "__main__":
    main()
