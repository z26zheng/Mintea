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
# Independently reviewed publisher, role contact and canonical origin. This
# checksum detects a typo shared by both store and build settings. It is
# neither a credential nor proof of signing authority. See STORE_SUBMISSION.
PUBLIC_IDENTITY = json.loads((ROOT / "scripts/production-identity.json").read_text(encoding="utf-8"))
EAS_ID = re.compile(r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}", re.I | re.ASCII)
GIT_REVISION = re.compile(r"(?:[a-f0-9]{40}|[a-f0-9]{64})")
SHA256 = re.compile(r"[a-f0-9]{64}", re.I | re.ASCII)
IOS_CONFIG = re.compile(r"Payload/[^/]+\.app/EXConstants\.bundle/app\.config")
BACKEND_PROBE = """
import { ready } from './scripts/verify-production-readiness.mjs';
const env = { ...process.env, VERCEL_GIT_COMMIT_SHA: '', GITHUB_SHA: process.argv[1] };
const plaidCallbacks = process.argv[2] === undefined ? undefined : JSON.parse(process.argv[2]);
if (!await ready(env, undefined, plaidCallbacks)) process.exitCode = 1;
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


def check_publisher(env):
    # The public site and signed bundle can agree on the same misspelling.
    verified = env.get("MINTEA_VERIFIED_PUBLISHER_NAME", "")
    if not verified.strip():
        raise ValueError("Set MINTEA_VERIFIED_PUBLISHER_NAME to the verified legal name from the store account.")
    if verified != verified.strip() or verified != env.get("EXPO_PUBLIC_MINTEA_PUBLISHER_NAME"):
        raise ValueError("The public publisher must exactly match the verified legal name from the store account.")

    email = env.get("EXPO_PUBLIC_MINTEA_SUPPORT_EMAIL", "")
    origin = env.get("EXPO_PUBLIC_MINTEA_SITE_URL", "").removesuffix("/")
    values = (verified, email, origin)
    if (origin != PUBLIC_IDENTITY["origin"]
            or any(not value or "\n" in value or "\r" in value for value in values)
            or hashlib.sha256("\n".join(values).encode("utf-8")).hexdigest() != PUBLIC_IDENTITY["sha256"]):
        raise ValueError("Check the publisher, support email and site against the approved Mintea release identity.")


def artifact_digest(artifact):
    digest = hashlib.sha256()
    with artifact.open("rb") as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def verify_artifact_digest(artifact, digest):
    if artifact_digest(artifact) != digest:
        raise ValueError("The upload file changed during verification. Check the current file again.")


def run_check(command, env, failure, timeout):
    try:
        subprocess.run(command, cwd=ROOT, env=env, timeout=timeout, check=True, capture_output=True)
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

    check_publisher(env)
    # This local comparison needs no extra setting in Expo, the site or the probes.
    env = {key: value for key, value in env.items() if key != "MINTEA_VERIFIED_PUBLISHER_NAME"}
    digest = artifact_digest(artifact)
    if args.artifact_sha256 is not None and digest != args.artifact_sha256.lower():
        raise ValueError("The upload file SHA-256 does not match the recorded candidate.")
    extra = verify_eas_build(artifact, args.platform, env.get("MINTEA_EAS_PROJECT_ID", ""),
                             args.eas_build_id, args.mobile_revision)
    ios_bank_return = args.platform == "ios" and "plaidIosLink" in extra
    if args.platform == "ios" and ios_bank_return != bool(env.get("MINTEA_PLAID_IOS_TEAM_ID")):
        raise ValueError("Match MINTEA_PLAID_IOS_TEAM_ID to the IPA's iOS bank return settings.")
    command = [sys.executable, "scripts/check-store-build.py", args.platform, str(artifact),
               "--build-number", args.build_number]
    if args.bundletool:
        command.extend(["--bundletool", str(args.bundletool.resolve())])
    run(command, env, "Signed package validation failed. Run scripts/check-store-build.py with the same inputs for details.", 600)
    run(["node", "scripts/check-store-listings.mjs"], env,
        "Store listing validation failed. Run scripts/check-store-listings.mjs for details.", 30)
    verify_artifact_digest(artifact, digest)
    # The production website and backend are promoted from the same revision.
    site_command = ["node", "scripts/check-client-export.mjs", "store-site", "--revision", args.backend_revision]
    if ios_bank_return:
        site_command.append("--ios-bank-return")
    run(site_command, env,
        f"The published store pages could not be verified. Run {' '.join(site_command)} for details.", 20)
    if ios_bank_return:
        run(["node", "scripts/plaid-ios-association.mjs"], env,
            "The published Apple association could not be verified. Run scripts/plaid-ios-association.mjs for details.", 20)
    backend_command = ["node", "--input-type=module", "-e", BACKEND_PROBE, args.backend_revision]
    backend_failure = "The approved production backend revision could not be verified. Check the release and public Supabase configuration."
    if ios_bank_return:
        # The package check already matched this signed value to the approved site and Apple team.
        backend_command.append(json.dumps({"plaidIosLink": extra["plaidIosLink"]}))
        backend_failure = ("The approved production backend revision or iOS Plaid callback could not be verified. "
                           "Check the release, public Supabase configuration and PLAID_IOS_REDIRECT_URI.")
    if args.platform == "android":
        # The package check already matched the signed manifest to this package ID.
        package = json.loads((ROOT / "apps/mintea/app.json").read_text(encoding="utf-8"))["expo"]["android"]["package"]
        backend_command.append(json.dumps({"plaidAndroidPackage": package}))
        backend_failure = ("The approved production backend revision or Android Plaid package could not be verified. "
                           "Check the release, public Supabase configuration and PLAID_ANDROID_PACKAGE_NAME.")
    run(backend_command, env, backend_failure, 45)
    verify_artifact_digest(artifact, digest)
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
