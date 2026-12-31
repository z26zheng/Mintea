#!/usr/bin/env python3
"""Verify a Mintea Google Play AAB or iOS App Store archive before upload."""

import argparse
from datetime import datetime, timezone
from hashlib import sha256
from io import StringIO
import json
import os
from pathlib import Path, PurePosixPath
import plistlib
import re
import runpy
import shutil
import stat
import subprocess
import sys
from tempfile import TemporaryDirectory
from xml.etree import ElementTree
from xml.parsers.expat import ExpatError
from zipfile import BadZipFile, ZipFile

ROOT = Path(__file__).resolve().parent.parent
SCRIPTS = ROOT / "scripts"
APP = json.loads((ROOT / "apps/mintea/app.json").read_text())["expo"]
APP_NAME = "Mintea"
BUILD_PROPERTIES = dict(plugin for plugin in APP["plugins"] if isinstance(plugin, list))["expo-build-properties"]
ANDROID = "{http://schemas.android.com/apk/res/android}"
HERMES_MAGIC = bytes.fromhex("c61fbc03c103191f")
MINIMUM_IOS_STORE_SDK = 26
MINIMUM_XCODE_STORE_VERSION = 2600  # DTXcode encodes Xcode 26.0 as 2600.
ASSOCIATED_DOMAINS_ENTITLEMENT = "com.apple.developer.associated-domains"
FINANCEKIT_ENTITLEMENT = "com.apple.developer.financekit"
WALLET_PICKER_ENTITLEMENT = f"{FINANCEKIT_ENTITLEMENT}.transaction-picker"
WALLET_PICKER_MARKER = "MinteaWalletPickerEnabled"
IOS_PRIVACY_MANIFEST = "PrivacyInfo.xcprivacy"
# Xcode's NSPrivacyCollectedDataTypePurposesClass uses the raw identifiers,
# even for a vendor's embedded manifest. Display labels are not valid here.
IOS_PRIVACY_PURPOSES = {
    "NSPrivacyCollectedDataTypePurposeAnalytics",
    "NSPrivacyCollectedDataTypePurposeAppFunctionality",
    "NSPrivacyCollectedDataTypePurposeDeveloperAdvertising",
    "NSPrivacyCollectedDataTypePurposeOther",
    "NSPrivacyCollectedDataTypePurposeProductPersonalization",
    "NSPrivacyCollectedDataTypePurposeThirdPartyAdvertising",
}
# The locked SDKs ship in every iOS build, including existing-account-only
# builds. Neither the app's aggregated reasons nor another bundle can replace
# their own declarations. Review these expectations on dependency changes.
EXPO_FILESYSTEM_PRIVACY = Path("ExpoFileSystem_privacy.bundle") / IOS_PRIVACY_MANIFEST
LINKKIT_PRIVACY = Path("Frameworks/LinkKit.framework") / IOS_PRIVACY_MANIFEST
SDWEBIMAGE_PRIVACY = Path("SDWebImage.bundle") / IOS_PRIVACY_MANIFEST
IOS_SDK_REASONS = {
    EXPO_FILESYSTEM_PRIVACY: {
        "NSPrivacyAccessedAPICategoryFileTimestamp": ["0A2A.1", "3B52.1"],
        "NSPrivacyAccessedAPICategoryDiskSpace": ["85F4.1", "E174.1"],
    },
    LINKKIT_PRIVACY: {"NSPrivacyAccessedAPICategoryUserDefaults": ["CA92.1"]},
    SDWEBIMAGE_PRIVACY: {"NSPrivacyAccessedAPICategoryFileTimestamp": ["C617.1"]},
}
# SHA-256 of the upstream LICENSE or COPYING text at the three image Pod
# pins, with whitespace collapsed to allow for plist serialization.
IOS_IMAGE_LICENSE_DIGESTS = {
    "SDWebImage": "99458126ececeb6fa9bc956904b0bcd2a1e8309766f89a088ee0828ca708f1af",
    "SDWebImageWebPCoder": "1bddc1ce524cc7ea924cb8db6d58ce20ea636f35a4461edb242ad4e04e28a9a0",
    "libwebp": "652429988d8b219a15988e0e453a5824bc27dd658be2b332330409a5c69e4468",
}
POST_NOTIFICATIONS_PERMISSION = "android.permission.POST_NOTIFICATIONS"
PLAY_BILLING_PERMISSION = "com.android.vending.BILLING"

REQUIRED_PERMISSIONS = {
    "android.permission.ACCESS_NETWORK_STATE", "android.permission.CAMERA",
    "android.permission.INTERNET", "android.permission.USE_BIOMETRIC",
}
OPTIONAL_PERMISSIONS = {
    "android.permission.CHANGE_NETWORK_STATE", "android.permission.DETECT_SCREEN_CAPTURE",
    POST_NOTIFICATIONS_PERMISSION, PLAY_BILLING_PERMISSION, "android.permission.READ_APP_BADGE",
    "android.permission.RECEIVE_BOOT_COMPLETED",
    "android.permission.USE_FINGERPRINT", "android.permission.VIBRATE", "android.permission.WAKE_LOCK",
    "com.google.android.c2dm.permission.RECEIVE",
    "com.google.android.finsky.permission.BIND_GET_INSTALL_REFERRER_SERVICE",
    "com.sec.android.provider.badge.permission.READ", "com.sec.android.provider.badge.permission.WRITE",
    "com.htc.launcher.permission.READ_SETTINGS", "com.htc.launcher.permission.UPDATE_SHORTCUT",
    "com.sonyericsson.home.permission.BROADCAST_BADGE", "com.sonymobile.home.permission.PROVIDER_INSERT_BADGE",
    "com.anddoes.launcher.permission.UPDATE_COUNT", "com.majeur.launcher.permission.UPDATE_BADGE",
    "com.huawei.android.launcher.permission.CHANGE_BADGE", "com.huawei.android.launcher.permission.READ_SETTINGS",
    "com.huawei.android.launcher.permission.WRITE_SETTINGS", "com.oppo.launcher.permission.READ_SETTINGS",
    "com.oppo.launcher.permission.WRITE_SETTINGS", "me.everything.badger.permission.BADGE_COUNT_READ",
    "me.everything.badger.permission.BADGE_COUNT_WRITE",
}


def require(condition, message):
    if not condition:
        raise SystemExit(message)


def run(command, failure, *, input_data=None):
    try:
        return subprocess.run(command, check=True, capture_output=True, timeout=120, input=input_data)
    except (OSError, subprocess.CalledProcessError, subprocess.TimeoutExpired):
        raise SystemExit(failure) from None


def check_client_strings(strings, url, key):
    require(url.encode() in strings and key.encode() in strings,
            "The entry bundle is missing the production Supabase configuration.")
    hosted_projects = {value.rstrip(b"/") for value in strings
                       if re.fullmatch(rb"https://[a-z0-9]{20}\.supabase\.co/?", value)}
    require(hosted_projects == {url.rstrip("/").encode()}, "The bundle references a different Supabase project.")


def check_native_sign_in(config, platform, env):
    # AuthProvider reads the embedded scheme even when email is the only sign-in method.
    require(isinstance(config, dict) and config.get("scheme") == APP["scheme"],
            "The embedded Expo callback scheme must match the Mintea app scheme.")
    key, switch = {
        "android": ("androidGoogle", "EXPO_PUBLIC_MINTEA_ANDROID_GOOGLE_SIGN_IN"),
        "ios": ("iosGoogleAndApple", "EXPO_PUBLIC_MINTEA_IOS_GOOGLE_APPLE_SIGN_IN"),
    }[platform]
    expected = env.get(switch) or "false"
    require(expected in {"true", "false"}, "Set native sign-in switches to true or false.")
    settings = config.get("extra", {}).get("nativeSignIn", {})
    if platform == "ios":
        require(expected == "false" and settings.get(key, False) is not True,
                "Keep iOS store provider sign-in off until Apple token revocation is available on account deletion.")
    require(settings.get(key, False) is (expected == "true"),
            "The embedded Expo configuration has an unexpected native sign-in setting.")


def expected_ios_plaid_link(team):
    script = "process.stdout.write(JSON.stringify(require(process.argv[1]).configuredPlaidIosLink(process.env)));"
    result = run(["node", "-e", script, str(SCRIPTS / "plaid-ios-link.cjs")],
                 "Supply a valid MINTEA_PLAID_IOS_TEAM_ID and approved EXPO_PUBLIC_MINTEA_SITE_URL for iOS Plaid.")
    link = json.loads(result.stdout)
    require(link is None or link["teamId"] == team,
            "The Plaid iOS Team ID must match the approved Apple signing team.")
    return link


def check_ios_plaid_config(config, link):
    require(isinstance(config, dict), "Could not read the embedded iOS Expo configuration.")
    ios = config.get("ios", {})
    extra = config.get("extra", {})
    require(isinstance(ios, dict) and isinstance(extra, dict), "Could not read the embedded iOS Expo configuration.")
    if link is None:
        require("plaidIosLink" not in extra and "associatedDomains" not in ios,
                "The embedded Expo configuration unexpectedly enables iOS Plaid links.")
    else:
        require(ios.get("associatedDomains") == [link["associatedDomain"]]
                and extra.get("plaidIosLink") == link["redirectUri"],
                "The embedded Expo configuration does not match the approved iOS Plaid callback and domain.")


def check_store_contact_strings(strings, env):
    def hermes_string(value):
        if value.isascii():
            return (b"ASCII", value.encode())
        # Hermes prints UTF-16 string table entries as escaped little-endian bytes.
        return (b"UTF-16", "".join(f"\\x{byte:02X}" for byte in value.encode("utf-16-le")).encode())

    values = (env.get("EXPO_PUBLIC_MINTEA_PUBLISHER_NAME"), env.get("EXPO_PUBLIC_MINTEA_SUPPORT_EMAIL"))
    require(all(value and hermes_string(value) in strings for value in values),
            "The entry bundle is missing the expected publisher name and support email.")
    # Metro inlines the original spelling, including any trailing slash.
    # The store-target preflight has already validated the origin.
    site = env.get("EXPO_PUBLIC_MINTEA_SITE_URL")
    require(site and hermes_string(site) in strings, "The entry bundle is missing the configured Mintea website.")


def check_native_billing_strings(strings, platform, env):
    switch, pattern = {
        "ios": ("EXPO_PUBLIC_REVENUECAT_IOS_KEY", rb"appl_[A-Za-z0-9_-]+"),
        "android": ("EXPO_PUBLIC_REVENUECAT_ANDROID_KEY", rb"goog_[A-Za-z0-9_-]+"),
    }[platform]
    key = env.get(switch, "").encode()
    require(not key or re.fullmatch(pattern, key), f"Supply a RevenueCat public app key for {switch}, or omit it.")
    embedded = {value for value in strings if re.fullmatch(pattern, value)}
    require(embedded == ({key} if key else set()),
            "The entry bundle's RevenueCat public app key does not match the reviewed build.")
    return bool(key)


def check_bundle(data, url, key, target):
    require(data.startswith(HERMES_MAGIC), "Expected the release Hermes entry bundle.")
    platform = {"darwin": "osx-bin", "linux": "linux64-bin", "win32": "win64-bin"}.get(sys.platform)
    require(platform, "Unsupported platform for the Hermes bundle check.")
    binary = "hermesc.exe" if sys.platform == "win32" else "hermesc"
    hermes = ROOT / "node_modules/hermes-compiler/hermesc" / platform / binary
    with TemporaryDirectory(prefix="mintea-hermes-") as directory:
        bundle = Path(directory) / "entry.hbc"
        bundle.write_bytes(data)
        dump = run([str(hermes), "-b", "-dump-bytecode", str(bundle)],
                   "Could not inspect the release bytecode. Install the dependencies from the build's checkout.")
    _, _, table = dump.stdout.partition(b"Global String Table:\n")
    strings = set(re.findall(rb"^[si][0-9]+\[(ASCII|UTF-16), [^\]]+\](?: #[A-Fa-f0-9]+)?: ([^\r\n]+)$",
                             table.partition(b"\n\n")[0], re.M))
    ascii_strings = {value for encoding, value in strings if encoding == b"ASCII"}
    check_client_strings(ascii_strings, url, key)
    check_store_contact_strings(strings, os.environ)
    return check_native_billing_strings(ascii_strings, target, os.environ)


def check_android_launcher(application, package):
    names = {".MainActivity", "MainActivity", f"{package}.MainActivity"}
    main_activities = [activity for activity in application.findall("activity")
                       if activity.get(ANDROID + "name") in names]
    require(len(main_activities) == 1, "The packaged Android launcher must declare one MainActivity.")
    launcher = main_activities[0]
    require(application.get(ANDROID + "enabled", "true") == "true"
            and launcher.get(ANDROID + "enabled", "true") == "true"
            and launcher.get(ANDROID + "exported") == "true"
            and not application.get(ANDROID + "permission") and not launcher.get(ANDROID + "permission"),
            "The packaged Android launcher must be enabled and exported without a permission requirement.")

    def matches(intent, action, categories):
        return (any(tag.get(ANDROID + "name") == "android.intent.action." + action for tag in intent.findall("action"))
                and {"android.intent.category." + category for category in categories}
                <= {tag.get(ANDROID + "name") for tag in intent.findall("category")})

    filters = launcher.findall("intent-filter")
    require(any(matches(intent, "MAIN", {"LAUNCHER"}) and not intent.findall("data") for intent in filters),
            "The packaged Android launcher is missing its MAIN and LAUNCHER intent filter.")

    # Hosts and MIME constraints on any data entry apply to the entire filter.
    # The scheme must receive the app's browser returns across hosts and paths.
    for intent in filters:
        data = intent.findall("data")
        if (matches(intent, "VIEW", {"DEFAULT", "BROWSABLE"})
                and any(tag.get(ANDROID + "scheme") == APP["scheme"] for tag in data)
                and all(tag.attrib.keys() <= {ANDROID + "scheme"} for tag in data)
                and intent.find("uri-relative-filter-group") is None):
            return
    require(False, "The packaged Android launcher is missing its browsable Mintea callback intent filter.")


def check_android_plaid(application, package):
    """Match the reviewed Link module and its one app-scoped image provider."""
    pinned = json.loads((ROOT / "apps/mintea/package.json").read_text())["dependencies"]["react-native-plaid-link-sdk"]
    versions = [entry.get(ANDROID + "value") for entry in application.findall("meta-data")
                if entry.get(ANDROID + "name") == "com.plaid.link.react_native"]
    require(versions == [pinned], "The AAB must contain the reviewed Plaid module version.")
    name = "com.plaid.internal.webview.PlaidFileProvider"
    authority = f"{package}.{name}"
    providers = [entry for entry in application.findall("provider") if entry.get(ANDROID + "name") == name
                 or authority in entry.get(ANDROID + "authorities", "").split(";")]
    require(len(providers) == 1, "Expected one Plaid image provider in the AAB.")
    provider = providers[0]
    require(provider.get(ANDROID + "name") == name and provider.get(ANDROID + "authorities") == authority
            and provider.get(ANDROID + "exported") == "false" and provider.get(ANDROID + "enabled", "true") == "true"
            and provider.get(ANDROID + "grantUriPermissions") == "true" and len(provider) == 1
            and provider[0].tag == "meta-data"
            and provider[0].get(ANDROID + "name") == "android.support.FILE_PROVIDER_PATHS"
            and provider[0].get(ANDROID + "resource") and ANDROID + "value" not in provider[0].attrib,
            "The Plaid image provider must be non-exported and scoped to this package.")


def check_android_manifest(manifest, build_number, *, push=False, billing=False):
    root = ElementTree.fromstring(manifest)
    package = APP["android"]["package"]
    require(root.get("package") == package, "Unexpected Android package name.")
    require(root.get(ANDROID + "versionName") == APP["version"], "Unexpected Android versionName.")
    require(root.get(ANDROID + "versionCode") == build_number, "Unexpected Android versionCode.")
    sdk = root.find("uses-sdk")
    expected_sdk = BUILD_PROPERTIES["android"]
    require(sdk is not None and sdk.get(ANDROID + "minSdkVersion") == str(expected_sdk["minSdkVersion"])
            and sdk.get(ANDROID + "targetSdkVersion") == str(expected_sdk["targetSdkVersion"]),
            "Unexpected Android SDK targets.")
    runpy.run_path(str(SCRIPTS / "check-native-projects.py"))["check_android_release"](StringIO(manifest))
    app = root.find("application")
    require(app.get(ANDROID + "testOnly", "false") == "false"
            and app.get(ANDROID + "networkSecurityConfig") is None,
            "Android store builds require the release network policy and a production application.")
    check_android_launcher(app, package)
    check_android_plaid(app, package)
    declarations = [tag for tag in root if tag.tag.startswith("uses-permission")]
    permissions = {tag.get(ANDROID + "name") for tag in declarations}
    allowed = REQUIRED_PERMISSIONS | OPTIONAL_PERMISSIONS | {f"{package}.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION"}
    require(REQUIRED_PERMISSIONS <= permissions, "The AAB is missing expected Android permissions.")
    require(permissions <= allowed, "Unexpected permission in the AAB manifest.")
    if billing:
        require(any(tag.tag in {"uses-permission", "uses-permission-sdk-23"}
                    and tag.get(ANDROID + "name") == PLAY_BILLING_PERMISSION
                    and ANDROID + "maxSdkVersion" not in tag.attrib for tag in declarations),
                "An Android build configured for Connect must declare the Play Billing permission.")
    notification_permissions = [tag for tag in declarations if tag.get(ANDROID + "name") == POST_NOTIFICATIONS_PERMISSION]
    if push:
        require(any(tag.tag in {"uses-permission", "uses-permission-sdk-23", "uses-permission-sdk-m"}
                    and ANDROID + "maxSdkVersion" not in tag.attrib for tag in notification_permissions),
                "Enabled Android store notifications require the notifications permission (uncapped POST_NOTIFICATIONS).")
        require(any(provider.get(ANDROID + "name") == "com.google.firebase.provider.FirebaseInitProvider"
                    and provider.get(ANDROID + "authorities") == f"{package}.firebaseinitprovider"
                    and provider.get(ANDROID + "enabled", "true") == "true" for provider in app.findall("provider")),
                "Enabled Android store notifications require the Firebase initializer in the AAB.")
        require(any(service.get(ANDROID + "name") == "expo.modules.notifications.service.ExpoFirebaseMessagingService"
                    and service.get(ANDROID + "enabled", "true") == "true"
                    and any(action.get(ANDROID + "name") == "com.google.firebase.MESSAGING_EVENT"
                            for action in service.findall("intent-filter/action")) for service in app.findall("service")),
                "Enabled Android store notifications require the Expo Firebase message service in the AAB.")
    else:
        require(not notification_permissions, "Android store builds with push off must omit POST_NOTIFICATIONS.")


def check_native_simplefin(config, env):
    switch = env.get("MINTEA_NATIVE_SIMPLEFIN", "false")
    require(switch in {"true", "false"}, "Set MINTEA_NATIVE_SIMPLEFIN to true or false.")
    extra = config.get("extra", {})
    require(isinstance(extra, dict) and extra.get("nativeSimplefin", False) is (switch == "true"),
            "The embedded SimpleFIN setting does not match the reviewed native build.")


def check_native_push_config(config, env):
    switch = env.get("EXPO_PUBLIC_MINTEA_NATIVE_PUSH") or "false"
    require(switch in {"true", "false"}, "Set EXPO_PUBLIC_MINTEA_NATIVE_PUSH to true or false.")
    extra = config.get("extra", {})
    if switch == "false":
        require("nativePushProjectId" not in extra, "The embedded Expo configuration unexpectedly enables native push.")
        return False
    project = env.get("EXPO_PUBLIC_MINTEA_PUSH_PROJECT_ID", "")
    require(re.fullmatch(r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}", project, re.I)
            and extra.get("nativePushProjectId") == project and extra.get("eas", {}).get("projectId") == project,
            "The embedded Expo configuration does not enable push with the approved EAS project.")
    return True


def check_android_firebase(bundle, bundletool, package):
    script = """
const { readAndroidFirebaseConfig } = require(process.argv[1]);
const config = readAndroidFirebaseConfig(process.env.MINTEA_PUSH_GOOGLE_SERVICES_FILE, process.argv[2], process.argv[3]);
process.stdout.write([config.senderId, config.projectId, config.appId, config.apiKeyDigest].join('\\n') + '\\n');
"""
    settings = run(["node", "-e", script, str(SCRIPTS / "android-firebase.cjs"), package, str(ROOT / "apps/mintea")],
                   "Supply the approved Android Firebase configuration in MINTEA_PUSH_GOOGLE_SERVICES_FILE.")
    run(["java", "--class-path", str(bundletool), str(SCRIPTS / "release/VerifyFirebaseResources.java"), str(bundle), package],
        "The AAB must contain Firebase resources matching the approved Android configuration.", input_data=settings.stdout)


def check_android(bundle, bundletool, build_number, url, key):
    fingerprint = os.environ.get("MINTEA_ANDROID_UPLOAD_SHA256", "").replace(":", "").lower()
    require(re.fullmatch(r"[0-9a-f]{64}", fingerprint), "Supply the approved Play upload SHA-256 fingerprint.")
    require(bundle.suffix == ".aab" and bundle.is_file(), "Supply the production AAB.")
    require(bundletool and bundletool.is_file(), "Supply the Android bundletool all-in-one JAR with --bundletool.")
    require(re.fullmatch(r"[1-9][0-9]{0,9}", build_number) and int(build_number) <= 2_100_000_000,
            "Supply the expected Android versionCode within the Play limit.")
    receipt_package = runpy.run_path(str(SCRIPTS / "check-android-receipts.py"))
    with ZipFile(bundle) as archive:
        names = archive.namelist()
        require(len(names) == len(set(names)), "The AAB contains duplicate entries.")
        manifests = {name for name in names if name.endswith("/manifest/AndroidManifest.xml")}
        require(manifests == {"base/manifest/AndroidManifest.xml"}, "Expected only the Mintea base module.")
        run(["java", str(SCRIPTS / "release/VerifyBundleSigner.java"), str(bundle), fingerprint],
            "The AAB must be fully signed by the approved, current Android upload certificate.")
        embedded_config = json.loads(archive.read("base/assets/app.config"))
        check_native_sign_in(embedded_config, "android", os.environ)
        check_native_simplefin(embedded_config, os.environ)
        push = check_native_push_config(embedded_config, os.environ)
        billing = check_bundle(archive.read("base/assets/index.android.bundle"), url, key, "android")
    command = ["java", "-jar", str(bundletool)]
    bundle_arg = f"--bundle={bundle}"
    run([*command, "validate", bundle_arg], "bundletool rejected the AAB.")
    manifest = run([*command, "dump", "manifest", bundle_arg], "Could not read the base AAB manifest.")
    check_android_manifest(manifest.stdout.decode(), build_number, push=push, billing=billing)
    run(["java", "--class-path", str(bundletool), str(SCRIPTS / "release/VerifyPlaidFilePaths.java"),
         str(bundle), APP["android"]["package"]],
        "The AAB must limit Plaid image sharing to the reviewed cache directory.")
    run(["java", "--class-path", str(bundletool), str(SCRIPTS / "release/VerifyAndroidLabels.java"),
         str(bundle), APP["android"]["package"], APP_NAME],
        "The AAB must use the Mintea application and launcher labels in every configuration.")
    if push:
        check_android_firebase(bundle, bundletool, APP["android"]["package"])
    config = run([*command, "dump", "config", bundle_arg], "Could not read the AAB configuration.")
    alignment = json.loads(config.stdout).get("optimizations", {}).get("uncompressNativeLibraries", {})
    require(alignment.get("alignment") == "PAGE_ALIGNMENT_16K", "The AAB must request 16 KiB native ZIP alignment.")
    receipt_package["check_package"](bundle)


def is_supported_ios_sdk(version):
    release = re.fullmatch(r"([0-9]+)(?:\.[0-9]+){0,2}", version)
    return release is not None and int(release[1]) >= MINIMUM_IOS_STORE_SDK


def expected_wallet_picker(env):
    switch = env.get("MINTEA_WALLET_PICKER") or "0"
    require(switch in {"0", "1"}, "Set MINTEA_WALLET_PICKER to 0 or 1.")
    return switch == "1"


def check_ios_info(info, identifier, build_number, widget, *, wallet_picker=False):
    require(info.get("CFBundleIdentifier") == identifier, "Unexpected iOS bundle identifier.")
    require(info.get("CFBundleShortVersionString") == APP["version"], "Unexpected iOS marketing version.")
    require(info.get("CFBundleVersion") == build_number, "Unexpected iOS build number.")
    require(info.get("DTPlatformName") == "iphoneos" and info.get("CFBundleSupportedPlatforms") == ["iPhoneOS"],
            "Expected a device iOS build.")
    xcode = str(info.get("DTXcode", ""))
    require(re.fullmatch(r"[0-9]{4,}", xcode) and int(xcode) >= MINIMUM_XCODE_STORE_VERSION,
            "App Store uploads require Xcode 26 or later.")
    sdk = info.get("DTSDKName", "")
    require(isinstance(sdk, str) and sdk.startswith("iphoneos") and is_supported_ios_sdk(sdk.removeprefix("iphoneos")),
            "App Store uploads require the iOS 26 device SDK or later.")
    require(info.get("MinimumOSVersion") == BUILD_PROPERTIES["ios"]["deploymentTarget"], "Unexpected minimum iOS version.")
    devices = [1, 2] if APP["ios"]["supportsTablet"] else [1]
    require(info.get("UIDeviceFamily") == devices, "Unexpected iOS device family.")
    if wallet_picker and not widget:
        require(info.get(WALLET_PICKER_MARKER) is True, "The iOS app must have a Boolean Wallet picker marker set to true.")
    else:
        require(WALLET_PICKER_MARKER not in info, "Unexpected Wallet picker marker on the iOS bundle.")
    require("NSFinancialDataUsageDescription" not in info, "Unexpected direct FinanceKit usage description.")
    usage_keys = {key for key in info if key.startswith("NS") and key.endswith("UsageDescription")}
    if widget:
        require(info.get("NSExtension", {}).get("NSExtensionPointIdentifier") == "com.apple.widgetkit-extension",
                "Expected the Mintea WidgetKit extension.")
        require(not usage_keys, "Unexpected permission descriptions on the iOS widget.")
        return
    require(info.get("CFBundleDisplayName") == info.get("CFBundleName") == APP_NAME,
            "The signed iOS app display name and bundle name must match Mintea.")
    scene_manifest = info.get("UIApplicationSceneManifest")
    scenes = scene_manifest.get("UISceneConfigurations") if isinstance(scene_manifest, dict) else None
    application_scenes = scenes.get("UIWindowSceneSessionRoleApplication") if isinstance(scenes, dict) else None
    require(isinstance(application_scenes, list) and len(application_scenes) == 1
            and isinstance(application_scenes[0], dict)
            and application_scenes[0].get("UISceneConfigurationName") == "Default Configuration"
            and application_scenes[0].get("UISceneDelegateClassName") == "EXExpoAppSceneDelegate",
            "The signed iOS app must use the default Expo application scene delegate.")
    purposes = {"NSCameraUsageDescription", "NSPhotoLibraryUsageDescription", "NSFaceIDUsageDescription"}
    for usage in purposes:
        require(isinstance(info.get(usage), str) and info[usage].strip(), f"Missing iOS usage description {usage}.")
    require(usage_keys == purposes and "NSBonjourServices" not in info,
            "Unexpected iOS permission descriptions.")
    transport = info.get("NSAppTransportSecurity", {})
    require(set(transport) == {"NSAllowsArbitraryLoads", "NSAllowsLocalNetworking"}
            and all(value is False for value in transport.values()),
            "The iOS store build must use App Transport Security without exceptions.")
    require(any(APP["scheme"] in item.get("CFBundleURLSchemes", []) for item in info.get("CFBundleURLTypes", [])),
            "The Mintea deep-link scheme is missing on iOS.")


def check_ios_localized_names(app):
    # The main bundle can override Info.plist with its own InfoPlist.strings.
    # Extensions and frameworks have their own bundles and names.
    paths = sorted(app.glob("*.lproj/InfoPlist.strings"))
    base_strings = app / "InfoPlist.strings"
    if base_strings.is_file():
        paths.insert(0, base_strings)
    for path in paths:
        source = path.relative_to(app)
        data = path.read_bytes()
        try:
            names = plistlib.loads(data)
        except (plistlib.InvalidFileException, ExpatError):
            # plutil also understands legacy OpenStep .strings, including UTF-16.
            converted = run(["plutil", "-convert", "xml1", "-o", "-", "--", str(path)],
                            f"Could not read the iOS app localization {source}.")
            names = plistlib.loads(converted.stdout)
        require(isinstance(names, dict), f"Expected an iOS app localization dictionary in {source}.")
        for key in ("CFBundleDisplayName", "CFBundleName"):
            require(names.get(key, APP_NAME) == APP_NAME,
                    f"The localized iOS app name must match Mintea ({source}, {key}).")


def expected_ios_store_privacy(push):
    source = ROOT / "apps/mintea/plugins/iosStorePrivacy.cjs"
    script = """
const manifest = require(process.argv[1])({ EXPO_PUBLIC_MINTEA_NATIVE_PUSH: process.argv[2] });
process.stdout.write(JSON.stringify(manifest));
"""
    result = run(["node", "-e", script, str(source), "true" if push else "false"],
                 "Could not read Mintea's expected iOS privacy declarations from the source checkout.")
    return json.loads(result.stdout)


def check_ios_privacy_manifests(app, *, push):
    def nonblank_string(value):
        return isinstance(value, str) and bool(value) and value == value.strip()

    # The reviewed CocoaPods route links these from source. An old Expo
    # framework can survive a stale build alongside the new resource bundle.
    for framework in app.rglob("*.framework"):
        require(framework.stem not in {"ExpoImageManipulator", "SDWebImage", "SDWebImageWebPCoder"},
                f"Unexpected precompiled image framework {framework.relative_to(app)}. Use a clean iOS prebuild.")

    main_manifest = app / IOS_PRIVACY_MANIFEST
    # A literal glob can return the requested spelling on case-insensitive
    # volumes. Inspect the actual resource names that will be archived.
    manifests = sorted(path for path in app.rglob("*.xcprivacy") if path.name == IOS_PRIVACY_MANIFEST)
    require(main_manifest in manifests and main_manifest.is_file() and not main_manifest.is_symlink(),
            "The main iOS app bundle must contain its own PrivacyInfo.xcprivacy manifest.")
    expected = expected_ios_store_privacy(push)
    type_key = "NSPrivacyCollectedDataType"
    for path in manifests:
        source = path.relative_to(app)
        require(path.is_file() and not path.is_symlink(),
                f"Expected a regular iOS privacy manifest file at {source}.")
        try:
            manifest = plistlib.loads(path.read_bytes())
        except (OSError, ValueError, ExpatError):
            raise SystemExit(f"Could not read the iOS privacy manifest {source}.") from None
        require(isinstance(manifest, dict), f"The iOS privacy manifest {source} must be a plist dictionary.")

        require(isinstance(manifest.get("NSPrivacyTracking", False), bool),
                f"NSPrivacyTracking must be a Boolean in {source}.")
        domains = manifest.get("NSPrivacyTrackingDomains", [])
        require(isinstance(domains, list) and all(nonblank_string(domain) for domain in domains),
                f"NSPrivacyTrackingDomains must be an array of strings in {source}.")

        data_types = manifest.get("NSPrivacyCollectedDataTypes", [])
        require(isinstance(data_types, list), f"NSPrivacyCollectedDataTypes must be an array in {source}.")
        for entry in data_types:
            require(isinstance(entry, dict) and nonblank_string(entry.get(type_key))
                    and isinstance(entry.get("NSPrivacyCollectedDataTypeLinked"), bool)
                    and isinstance(entry.get("NSPrivacyCollectedDataTypeTracking"), bool),
                    f"Malformed collected data declaration in {source}.")
            purposes = entry.get("NSPrivacyCollectedDataTypePurposes")
            require(isinstance(purposes, list) and purposes and all(
                isinstance(purpose, str) and purpose in IOS_PRIVACY_PURPOSES for purpose in purposes
            ), f"A collected data declaration is missing valid purposes in {source}.")

        if path == main_manifest:
            require(manifest.get("NSPrivacyTracking") is expected["NSPrivacyTracking"]
                    and domains == expected.get("NSPrivacyTrackingDomains", []),
                    "The main iOS privacy manifest tracking declarations do not match the Mintea store configuration.")
            expected_types = expected["NSPrivacyCollectedDataTypes"]
            require(sorted(data_types, key=lambda entry: entry[type_key]) ==
                    sorted(expected_types, key=lambda entry: entry[type_key]),
                    "The main iOS privacy manifest collected data declarations do not match the Mintea store configuration.")

        apis = manifest.get("NSPrivacyAccessedAPITypes", [])
        require(isinstance(apis, list), f"NSPrivacyAccessedAPITypes must be an array in {source}.")
        for entry in apis:
            category = entry.get("NSPrivacyAccessedAPIType") if isinstance(entry, dict) else None
            require(isinstance(category, str) and re.fullmatch(r"NSPrivacyAccessedAPICategory[A-Za-z0-9]+", category),
                    f"Malformed required-reason API category in {source}.")
            reasons = entry.get("NSPrivacyAccessedAPITypeReasons")
            require(isinstance(reasons, list) and reasons and all(
                isinstance(reason, str) and re.fullmatch(r"[A-Z0-9]{4}\.[0-9]+", reason) for reason in reasons
            ), f"Missing or malformed required-reason API codes in {source}.")

        if source in IOS_SDK_REASONS:
            approved = IOS_SDK_REASONS[source]
            declared = {
                entry["NSPrivacyAccessedAPIType"]: sorted(entry["NSPrivacyAccessedAPITypeReasons"])
                for entry in apis
            }
            require(len(apis) == len(approved) and declared == approved,
                    f"Missing or changed required-reason API declarations in {source}.")
            collected = [{
                "NSPrivacyCollectedDataType": "NSPrivacyCollectedDataTypeUserID",
                "NSPrivacyCollectedDataTypeLinked": True,
                "NSPrivacyCollectedDataTypeTracking": False,
                "NSPrivacyCollectedDataTypePurposes": ["NSPrivacyCollectedDataTypePurposeAppFunctionality"],
            }] if source == LINKKIT_PRIVACY else []
            require(not manifest.get("NSPrivacyTracking", False) and not domains and data_types == collected,
                    f"Unexpected SDK tracking or collected data declarations in {source}.")

    for source in IOS_SDK_REASONS:
        require((app / source) in manifests, f"The Mintea iOS build must include {source}.")


def check_ios_acknowledgements(app):
    settings = app / "Settings.bundle"
    require(settings in app.iterdir() and settings.is_dir() and not settings.is_symlink(),
            "Missing iOS Settings.bundle.")

    def entries(filename):
        source = settings / filename
        require(source in settings.iterdir() and source.is_file() and not source.is_symlink(),
                f"Missing regular iOS Settings resource {filename}.")
        try:
            contents = plistlib.loads(source.read_bytes())
        except (OSError, ValueError, ExpatError):
            raise SystemExit(f"Could not read iOS Settings resource {filename}.") from None
        items = contents.get("PreferenceSpecifiers") if isinstance(contents, dict) else None
        require(isinstance(items, list) and all(isinstance(item, dict) for item in items),
                f"Expected iOS Settings entries in {filename}.")
        require(not re.search(r"/(?:Users|Volumes|private/var|var/folders|home|tmp)/|@mintea-ai\.app\b",
                              str(contents), re.I),
                f"Remove build paths or Mintea contacts from {filename}.")
        return items

    panes = [item for item in entries("Root.plist") if item.get("File") in ("MinteaPods", "MinteaPods.plist")]
    require(panes == [{"Type": "PSChildPaneSpecifier", "Title": "Acknowledgements", "File": "MinteaPods"}],
            "Expected one link to the iOS Acknowledgements pane.")
    notices = entries("MinteaPods.plist")
    require(all(item.get("Type") == "PSGroupSpecifier" for item in notices),
            "The iOS Acknowledgements pane must contain only read-only groups.")
    for name, digest in IOS_IMAGE_LICENSE_DIGESTS.items():
        texts = [item.get("FooterText") for item in notices if item.get("Title") == name]
        require(len(texts) == 1 and isinstance(texts[0], str)
                and sha256(" ".join(texts[0].split()).encode()).hexdigest() == digest,
                f"Missing or changed iOS acknowledgement for {name}. Review the pinned upstream license.")


def check_financekit_entitlements(entitlements, wallet_picker, source):
    financekit = {key for key in entitlements
                  if key == FINANCEKIT_ENTITLEMENT or key.startswith(FINANCEKIT_ENTITLEMENT + ".")}
    require(financekit <= {WALLET_PICKER_ENTITLEMENT}, f"Unexpected FinanceKit capability in {source}.")
    if wallet_picker:
        require(entitlements.get(WALLET_PICKER_ENTITLEMENT) is True,
                f"Expected a Boolean Wallet picker entitlement set to true in {source}.")
    else:
        require(WALLET_PICKER_ENTITLEMENT not in entitlements, f"Unexpected Wallet picker entitlement in {source}.")


def check_ios_entitlements(entitlements, team, identifier, push, *, plaid_domain=None, wallet_picker=False):
    app_id = f"{team}.{identifier}"
    require(entitlements.get("application-identifier") == app_id
            and entitlements.get("com.apple.developer.team-identifier") == team,
            "Unexpected iOS signing identity.")
    require(entitlements.get("get-task-allow", False) is False, "The iOS app must not allow debugging.")
    require(entitlements.get("aps-environment") == ("production" if push else None),
            "Unexpected iOS push entitlement.")
    require(set(entitlements.get("keychain-access-groups", [])) <= {app_id, "com.apple.token"},
            "Unexpected iOS Keychain access group.")
    allowed = {"application-identifier", "com.apple.developer.team-identifier", "get-task-allow",
               "aps-environment", "beta-reports-active", "keychain-access-groups"}
    if plaid_domain is None:
        require(ASSOCIATED_DOMAINS_ENTITLEMENT not in entitlements,
                "Unexpected Associated Domains entitlement on the iOS bundle.")
    else:
        require(entitlements.get(ASSOCIATED_DOMAINS_ENTITLEMENT) == [plaid_domain],
                "The signed iOS app must claim exactly the approved Plaid Associated Domain.")
        allowed.add(ASSOCIATED_DOMAINS_ENTITLEMENT)
    wallet_picker = wallet_picker and identifier == APP["ios"]["bundleIdentifier"]
    check_financekit_entitlements(entitlements, wallet_picker, "the signed iOS bundle")
    if wallet_picker:
        allowed.add(WALLET_PICKER_ENTITLEMENT)
    require(set(entitlements) <= allowed, "The iOS app has unreviewed entitlements.")


def check_profile(profile, team, identifier, push, signing_certificate, *, plaid_domain=None, wallet_picker=False):
    profile_entitlements = profile.get("Entitlements", {})
    expires = profile.get("ExpirationDate")
    require(profile.get("TeamIdentifier") == [team] and profile_entitlements.get("application-identifier") == f"{team}.{identifier}",
            "The Apple provisioning profile does not match the bundle and team.")
    require(signing_certificate in profile.get("DeveloperCertificates", []),
            "The signing certificate is missing from the Apple provisioning profile.")
    require("iOS" in profile.get("Platform", []) and
            "ProvisionedDevices" not in profile and not profile.get("ProvisionsAllDevices", False)
            and profile_entitlements.get("get-task-allow", False) is False
            and profile_entitlements.get("beta-reports-active") is True
            and isinstance(expires, datetime) and expires.replace(tzinfo=timezone.utc) > datetime.now(timezone.utc),
            "Expected an unexpired App Store provisioning profile.")
    if push:
        require(profile_entitlements.get("aps-environment") == "production",
                "The Apple provisioning profile must allow production push.")
    check_financekit_entitlements(profile_entitlements, wallet_picker and identifier == APP["ios"]["bundleIdentifier"],
                                  "the Apple provisioning profile")
    if plaid_domain is None:
        require(ASSOCIATED_DOMAINS_ENTITLEMENT not in profile_entitlements,
                "Unexpected Associated Domains authorization in the Apple provisioning profile.")
    else:
        domains = profile_entitlements.get(ASSOCIATED_DOMAINS_ENTITLEMENT)
        # A profile's wildcard authorizes the domain without broadening the app's signed entitlement.
        require(isinstance(domains, list) and all(isinstance(domain, str) for domain in domains)
                and (domains == ["*"] or plaid_domain in domains),
                "The Apple provisioning profile must authorize the approved Plaid Associated Domain.")


def check_ios_executable(executable):
    failure = "Could not inspect the SDK in the signed iOS executable."
    architectures = run(["xcrun", "lipo", "-archs", str(executable)], failure).stdout.decode().split()
    require(architectures, failure)
    for arch in architectures:
        metadata = run(["xcrun", "vtool", "-arch", arch, "-show-build", str(executable)], failure).stdout.decode()
        platform = re.findall(r"^[ \t]*platform[ \t]+(\S+)[ \t]*$", metadata, re.M)
        sdk = re.findall(r"^[ \t]*sdk[ \t]+(\S+)[ \t]*$", metadata, re.M)
        require(platform == ["IOS"] and len(sdk) == 1 and is_supported_ios_sdk(sdk[0]),
                f"The {executable.name} {arch} executable must use the iOS 26 device SDK or later.")


def check_apple_signature(product):
    # Without the leading "=", codesign reads -R as a filename.
    run(["codesign", "--verify", "--deep", "--strict", "-R", "=anchor apple generic", str(product)],
        "The iOS signature must verify with Apple signing authority.")


def check_ios_product(product, identifier, build_number, team, widget=False, *, plaid_domain=None, wallet_picker=False):
    info = plistlib.loads((product / "Info.plist").read_bytes())
    wallet_picker = wallet_picker and not widget
    check_ios_info(info, identifier, build_number, widget, wallet_picker=wallet_picker)
    check_apple_signature(product)
    if not widget:
        check_ios_localized_names(product)
    executable = info.get("CFBundleExecutable", "")
    require(isinstance(executable, str) and executable not in {"", ".", ".."} and "/" not in executable,
            "Could not identify the signed iOS executable.")
    check_ios_executable(product / executable)
    with TemporaryDirectory(prefix="mintea-cert-") as directory:
        prefix = Path(directory) / "signer"
        signature = run(["codesign", "--display", "--verbose=4", "--xml", "--entitlements", "-",
                         f"--extract-certificates={prefix}", str(product)],
                        "Could not read the signed iOS entitlements and public signing certificate.")
        certificate = prefix.with_name("signer0").read_bytes()
    require(re.search(rb"^Authority=(Apple Distribution|iPhone Distribution):", signature.stderr, re.M),
            "The iOS build must use an Apple distribution certificate.")
    push = not widget and os.environ.get("EXPO_PUBLIC_MINTEA_NATIVE_PUSH") == "true"
    check_ios_entitlements(plistlib.loads(signature.stdout), team, identifier, push,
                          plaid_domain=plaid_domain, wallet_picker=wallet_picker)
    profile = run(["security", "cms", "-D", "-i", str(product / "embedded.mobileprovision")],
                  "Could not decode the embedded Apple provisioning profile.")
    check_profile(plistlib.loads(profile.stdout), team, identifier, push, certificate,
                  plaid_domain=plaid_domain, wallet_picker=wallet_picker)


def check_ios_app(app, build_number, url, key):
    team = os.environ.get("MINTEA_IOS_TEAM_ID", "")
    require(re.fullmatch(r"[A-Z0-9]{10}", team), "Supply the approved Apple Developer Team ID.")
    require(re.fullmatch(r"[1-9][0-9]*(?:\.[0-9]+){0,2}", build_number), "Supply the expected iOS build number.")
    plaid_link = expected_ios_plaid_link(team)
    identifier = APP["ios"]["bundleIdentifier"]
    plaid_domain = plaid_link["associatedDomain"] if plaid_link else None
    check_ios_product(app, identifier, build_number, team, plaid_domain=plaid_domain,
                      wallet_picker=expected_wallet_picker(os.environ))
    extensions = list((app / "PlugIns").glob("*.appex"))
    require(len(extensions) == 1, "Expected one iOS app extension.")
    check_ios_product(extensions[0], f"{identifier}.widgets", build_number, team, widget=True)
    config = json.loads((app / "EXConstants.bundle" / "app.config").read_bytes())
    check_ios_plaid_config(config, plaid_link)
    check_native_sign_in(config, "ios", os.environ)
    check_native_simplefin(config, os.environ)
    push = check_native_push_config(config, os.environ)
    check_ios_privacy_manifests(app, push=push)
    check_ios_acknowledgements(app)
    check_bundle((app / "main.jsbundle").read_bytes(), url, key, "ios")


def extract_ipa(package, directory):
    with ZipFile(package) as archive:
        seen = set()
        for entry in archive.infolist():
            path = PurePosixPath(entry.filename)
            mode = entry.external_attr >> 16
            require(not path.is_absolute() and ".." not in path.parts and path not in seen
                    and not stat.S_ISLNK(mode), "Unsafe or duplicate IPA archive entry.")
            seen.add(path)
            if path.parts[0] != "Payload" or entry.is_dir():
                continue
            destination = directory / path
            destination.parent.mkdir(parents=True, exist_ok=True)
            with archive.open(entry) as source, destination.open("xb") as target:
                shutil.copyfileobj(source, target)
            destination.chmod(0o600 | (mode & 0o111))


def check_ios(archive, build_number, url, key):
    if archive.suffix == ".ipa" and archive.is_file():
        with TemporaryDirectory(prefix="mintea-store-") as directory:
            root = Path(directory)
            extract_ipa(archive, root)
            apps = list((root / "Payload").glob("*.app"))
            require(len(apps) == 1, "Expected one iOS app in the IPA.")
            check_ios_app(apps[0], build_number, url, key)
        return
    require(archive.suffix == ".xcarchive" and archive.is_dir(), "Supply the production xcarchive or IPA.")
    apps = list((archive / "Products/Applications").glob("*.app"))
    require(len(apps) == 1, "Expected one iOS app in the archive.")
    check_ios_app(apps[0], build_number, url, key)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("platform", choices=("android", "ios"))
    parser.add_argument("artifact", type=Path)
    parser.add_argument("--build-number", required=True, help="Expected EAS build number or Android versionCode")
    parser.add_argument("--bundletool", type=Path, help="Path to the all-in-one Android bundletool JAR")
    args = parser.parse_args()
    run(["node", str(SCRIPTS / "check-client-export.mjs"), "store-target"],
        "Supply the production public Supabase configuration, custom site origin, and publisher contact used in the store build.")
    url, key = (os.environ[name] for name in ("EXPO_PUBLIC_SUPABASE_URL", "EXPO_PUBLIC_SUPABASE_ANON_KEY"))
    if args.platform == "android":
        check_android(args.artifact, args.bundletool, args.build_number, url, key)
    else:
        check_ios(args.artifact, args.build_number, url, key)
    print(f"Verified {args.platform} store package for Mintea {APP['version']} build {args.build_number}.")


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, TypeError, KeyError, IndexError, BadZipFile, plistlib.InvalidFileException, ElementTree.ParseError):
        raise SystemExit("The store artifact or its required metadata could not be read.") from None
