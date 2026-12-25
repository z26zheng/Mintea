from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import runpy
from types import SimpleNamespace
import unittest
from unittest.mock import patch
from tempfile import TemporaryDirectory
from zipfile import ZipFile

script = runpy.run_path(str(Path(__file__).resolve().parents[1] / "scripts" / "check-store-build.py"))
APP = script["APP"]
SDK = script["BUILD_PROPERTIES"]
PACKAGE = APP["android"]["package"]
IPHONE = APP["ios"]["bundleIdentifier"]
TEAM = "ABCD123456"
BUILD = "8"


def android_manifest(*, permission="", flags="", version=BUILD, package=PACKAGE):
    sdk = SDK["android"]
    permissions = "".join(
        f'<uses-permission android:name="{name}"/>' for name in script["REQUIRED_PERMISSIONS"]
    )
    return (
        '<manifest xmlns:android="http://schemas.android.com/apk/res/android" '
        f'package="{package}" android:versionName="{APP["version"]}" android:versionCode="{version}">'
        f'<uses-sdk android:minSdkVersion="{sdk["minSdkVersion"]}" android:targetSdkVersion="{sdk["targetSdkVersion"]}"/>'
        f'{permissions}{permission}<application android:allowBackup="false" {flags}/></manifest>'
    )


def ios_info(identifier=IPHONE):
    return {
        "CFBundleIdentifier": identifier, "CFBundleShortVersionString": APP["version"], "CFBundleVersion": BUILD,
        "DTPlatformName": "iphoneos", "CFBundleSupportedPlatforms": ["iPhoneOS"],
        "DTXcode": "2600", "DTSDKName": "iphoneos26.0",
        "MinimumOSVersion": SDK["ios"]["deploymentTarget"], "UIDeviceFamily": [1, 2],
        "NSCameraUsageDescription": "Receipt camera", "NSPhotoLibraryUsageDescription": "Receipt selection",
        "NSFaceIDUsageDescription": "Device lock", "CFBundleURLTypes": [{"CFBundleURLSchemes": [APP["scheme"]]}],
        "NSAppTransportSecurity": {"NSAllowsArbitraryLoads": False, "NSAllowsLocalNetworking": False},
    }


class TestStoreBuild(unittest.TestCase):
    def test_native_sign_in_must_match_the_embedded_platform_configuration(self):
        check = script["check_native_sign_in"]
        switch = "EXPO_PUBLIC_MINTEA_ANDROID_GOOGLE_SIGN_IN"
        config = {"extra": {"nativeSignIn": {"androidGoogle": True, "iosGoogleAndApple": True}}}
        check({}, "android", {})
        check(config, "android", {switch: "true"})
        with self.assertRaisesRegex(SystemExit, "unexpected native sign-in setting"):
            check(config, "android", {switch: "false"})
        with self.assertRaisesRegex(SystemExit, "unexpected native sign-in setting"):
            check({}, "android", {switch: "true"})

    def test_ios_store_rejects_social_sign_in_even_if_it_matches_environment(self):
        check = script["check_native_sign_in"]
        switch = "EXPO_PUBLIC_MINTEA_IOS_GOOGLE_APPLE_SIGN_IN"
        config = {"extra": {"nativeSignIn": {"iosGoogleAndApple": True}}}
        check({}, "ios", {})
        check({}, "ios", {switch: "false"})
        for embedded, env in ((config, {switch: "true"}), (config, {}), ({}, {switch: "true"})):
            with self.subTest(embedded=embedded, env=env), self.assertRaisesRegex(SystemExit, "Apple token revocation"):
                check(embedded, "ios", env)

    def test_store_bundle_checks_the_exact_publisher_support_email_and_site(self):
        check = script["check_store_contact_strings"]
        domain = "https://app.example.com/"
        env = {"EXPO_PUBLIC_MINTEA_PUBLISHER_NAME": "金融 Co", "EXPO_PUBLIC_MINTEA_SUPPORT_EMAIL": "help@example.test",
               "EXPO_PUBLIC_MINTEA_SITE_URL": domain}
        publisher = (b"UTF-16", rb"\xD1\x91\x8D\x87\x20\x00\x43\x00\x6F\x00")
        email = (b"ASCII", b"help@example.test")
        site = (b"ASCII", domain.encode())
        check({publisher, email, site}, env)
        with self.assertRaisesRegex(SystemExit, "configured Mintea website"):
            check({publisher, email, site}, {**env, "EXPO_PUBLIC_MINTEA_SITE_URL": ""})
        with self.assertRaisesRegex(SystemExit, "configured Mintea website"):
            check({publisher, email}, env)
        for other in ("https://mintea-seven.vercel.app", domain + "unexpected", "https://app.example.com.evil.test"):
            with self.subTest(host=other), self.assertRaisesRegex(SystemExit, "configured Mintea website"):
                check({publisher, email, (b"ASCII", other.encode())}, env)
        check({(b"ASCII", b"Mintea Fixture"), email, site}, {**env, "EXPO_PUBLIC_MINTEA_PUBLISHER_NAME": "Mintea Fixture"})
        for strings in ({publisher}, {email}, {publisher, (b"ASCII", b"old@example.test")}):
            with self.subTest(strings=strings), self.assertRaisesRegex(SystemExit, "publisher name and support email"):
                check(strings, env)

    def test_android_accepts_reviewed_manifest_and_rejects_other_settings(self):
        check = script["check_android_manifest"]
        check(android_manifest(), BUILD)
        for manifest, message in (
            (android_manifest(package="com.example.demo"), "package"),
            (android_manifest(version="7"), "versionCode"),
            (android_manifest(permission='<uses-permission android:name="android.permission.ACCESS_FINE_LOCATION"/>'),
             "Unexpected permission"),
            (android_manifest(permission='<uses-permission-sdk-23 android:name="android.permission.READ_MEDIA_IMAGES"/>'),
             "READ_MEDIA_IMAGES"),
            (android_manifest(flags='android:testOnly="true"'), "release network policy"),
            (android_manifest(flags='android:networkSecurityConfig="@xml/loopback"'), "release network policy"),
        ):
            with self.subTest(message=message), self.assertRaisesRegex(SystemExit, message):
                check(manifest, BUILD)

    def test_bundle_requires_release_bytecode_and_expected_client(self):
        check = script["check_client_strings"]
        project = json.loads((script["SCRIPTS"] / "production-supabase.json").read_text())["projectRef"]
        url = f"https://{project}.supabase.co"
        key = "sb_publishable_store_verifier_fixture"
        valid = {url.encode(), key.encode()}
        check(valid, url, key)
        for strings, message in (
            (set(), "missing the production"),
            ({b"http://127.0.0.1:54321", key.encode()}, "missing the production"),
            ({url.encode() + b".example.test", key.encode()}, "missing the production"),
            (valid | {url.replace(project, "x" * len(project)).encode()}, "different Supabase project"),
        ):
            with self.subTest(message=message), self.assertRaisesRegex(SystemExit, message):
                check(strings, url, key)
        with self.assertRaisesRegex(SystemExit, "Hermes"):
            script["check_bundle"](b"plain bundle", url, key)

    def test_ios_checks_the_bundle_id_version_settings_and_usage(self):
        check = script["check_ios_info"]
        check(ios_info(), IPHONE, BUILD, False)
        for changes, message in (
            ({"DTPlatformName": "iphonesimulator"}, "device iOS"),
            ({"CFBundleVersion": "7"}, "iOS build number"),
            ({"NSMicrophoneUsageDescription": "Device microphone"}, "Unexpected iOS permission"),
            ({"NSCameraUsageDescription": ""}, "Missing iOS usage"),
            ({"NSAppTransportSecurity": {"NSAllowsLocalNetworking": True}}, "Transport Security"),
            ({"NSAppTransportSecurity": {}}, "Transport Security"),
        ):
            with self.subTest(changes=changes), self.assertRaisesRegex(SystemExit, message):
                check({**ios_info(), **changes}, IPHONE, BUILD, False)
        widget = {**{key: value for key, value in ios_info(f"{IPHONE}.widgets").items()
                     if not key.endswith("UsageDescription")},
                  "NSExtension": {"NSExtensionPointIdentifier": "com.apple.widgetkit-extension"}}
        check(widget, f"{IPHONE}.widgets", BUILD, True)
        with self.assertRaisesRegex(SystemExit, "iOS build number"):
            check({**widget, "CFBundleVersion": "1"}, f"{IPHONE}.widgets", BUILD, True)

    def test_ios_entitlements_reject_debug_other_teams_and_development_push(self):
        check = script["check_ios_entitlements"]
        app_id = f"{TEAM}.{IPHONE}"
        entitlements = {"application-identifier": app_id, "com.apple.developer.team-identifier": TEAM}
        check(entitlements, TEAM, IPHONE, False)
        check({**entitlements, "aps-environment": "production"}, TEAM, IPHONE, True)
        for changes, message in (
            ({"get-task-allow": True}, "debugging"),
            ({"com.apple.developer.team-identifier": "ZZZZ123456"}, "signing identity"),
            ({"aps-environment": "development"}, "push entitlement"),
            ({"keychain-access-groups": [f"{TEAM}.*"]}, "Keychain"),
            ({"com.apple.security.application-groups": ["group.fixture"]}, "unreviewed entitlements"),
        ):
            with self.subTest(changes=changes), self.assertRaisesRegex(SystemExit, message):
                check({**entitlements, **changes}, TEAM, IPHONE, False)

    def test_ios_info_requires_supported_xcode_and_device_sdk_for_app_and_widget(self):
        check = script["check_ios_info"]
        for widget in (False, True):
            bundle_info = ios_info(f"{IPHONE}.widgets" if widget else IPHONE)
            if widget:
                for field in list(bundle_info):
                    if field.endswith("UsageDescription"):
                        del bundle_info[field]
                bundle_info["NSExtension"] = {"NSExtensionPointIdentifier": "com.apple.widgetkit-extension"}
            for xcode, sdk in (("2600", "iphoneos26.0"), ("2700", "iphoneos27.0.1")):
                check({**bundle_info, "DTXcode": xcode, "DTSDKName": sdk},
                      bundle_info["CFBundleIdentifier"], BUILD, widget)
            for changes, message in (
                ({"DTXcode": "1640"}, "Xcode 26"),
                ({"DTXcode": ""}, "Xcode 26"),
                ({"DTSDKName": "iphoneos18.5"}, "iOS 26 device SDK"),
                ({"DTSDKName": "iphonesimulator26.0"}, "iOS 26 device SDK"),
                ({"DTSDKName": ""}, "iOS 26 device SDK"),
            ):
                with self.subTest(widget=widget, changes=changes), self.assertRaisesRegex(SystemExit, message):
                    check({**bundle_info, **changes}, bundle_info["CFBundleIdentifier"], BUILD, widget)

    def test_ios_linker_sdk_is_checked_for_every_executable_slice(self):
        check = script["check_ios_executable"]
        executable = Path("Mintea")
        build = b"Load command 9\n      cmd LC_BUILD_VERSION\n platform IOS\n    minos 16.0\n      sdk 26.0\n"
        for second_slice in (
            build.replace(b"26.0", b"18.5"),
            build.replace(b"platform IOS", b"platform IOSSIMULATOR"),
            b"",
        ):
            outputs = iter([b"arm64 arm64e\n", build, second_slice])
            with self.subTest(second_slice=second_slice), patch.dict(check.__globals__, {
                "run": lambda *_: SimpleNamespace(stdout=next(outputs)),
            }):
                with self.assertRaisesRegex(SystemExit, "arm64e executable must use the iOS 26 device SDK"):
                    check(executable)
        outputs = iter([b"arm64 arm64e\n", build, build.replace(b"26.0", b"27.1")])
        with patch.dict(check.__globals__, {"run": lambda *_: SimpleNamespace(stdout=next(outputs))}):
            check(executable)

    def test_ios_profile_rejects_adhoc_development_wrong_bundle_and_expiry(self):
        check = script["check_profile"]
        entitlements = {"application-identifier": f"{TEAM}.{IPHONE}", "beta-reports-active": True}
        profile = {
            "Platform": ["iOS"], "TeamIdentifier": [TEAM], "Entitlements": entitlements,
            "DeveloperCertificates": [b"test-distribution-certificate"],
            "ExpirationDate": datetime.now(timezone.utc) + timedelta(days=1),
        }
        check(profile, TEAM, IPHONE, False, b"test-distribution-certificate")
        for changes, message in (
            ({"ProvisionedDevices": ["test-device"]}, "App Store provisioning"),
            ({"ProvisionsAllDevices": True}, "App Store provisioning"),
            ({"ExpirationDate": datetime.now(timezone.utc) - timedelta(days=1)}, "unexpired"),
            ({"DeveloperCertificates": []}, "signing certificate"),
            ({"Entitlements": {**entitlements, "get-task-allow": True}}, "App Store provisioning"),
            ({"Entitlements": {**entitlements, "application-identifier": f"{TEAM}.other"}}, "match the bundle"),
        ):
            with self.subTest(changes=changes), self.assertRaisesRegex(SystemExit, message):
                check({**profile, **changes}, TEAM, IPHONE, False, b"test-distribution-certificate")

    def test_ipa_extractor_rejects_paths_outside_the_archive(self):
        with TemporaryDirectory() as temp:
            directory = Path(temp)
            package = directory / "sample.ipa"
            with ZipFile(package, "w") as ipa:
                ipa.writestr("Payload/../../escape", "fixture")
            with self.assertRaisesRegex(SystemExit, "Unsafe"):
                script["extract_ipa"](package, directory)


if __name__ == "__main__":
    unittest.main()
