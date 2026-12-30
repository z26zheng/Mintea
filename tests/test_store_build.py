from datetime import datetime, timedelta, timezone
from hashlib import sha256
import json
import os
from pathlib import Path
import plistlib
import runpy
import subprocess
import sys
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
ASSOCIATED_DOMAINS = "com.apple.developer.associated-domains"
WALLET_PICKER = "com.apple.developer.financekit.transaction-picker"
WALLET_PICKER_MARKER = "MinteaWalletPickerEnabled"
PLAID_DOMAIN = "applinks:app.example.com"
PLAID_REDIRECT = "https://app.example.com/link/ios"
PLAID_PROVIDER_NAME = "com.plaid.internal.webview.PlaidFileProvider"
PLAID_PROVIDER = (
    '<meta-data android:name="com.plaid.link.react_native" android:value="13.7.0"/>'
    f'<provider android:name="{PLAID_PROVIDER_NAME}" android:authorities="{PACKAGE}.{PLAID_PROVIDER_NAME}" '
    'android:exported="false" android:grantUriPermissions="true">'
    '<meta-data android:name="android.support.FILE_PROVIDER_PATHS" android:resource="@xml/plaid_file_paths"/>'
    '</provider>'
)
PUSH_PROJECT = "01234567-89ab-4def-8123-0123456789ab"
PRIVACY_MANIFEST = "PrivacyInfo.xcprivacy"
FILESYSTEM_MANIFEST = Path("ExpoFileSystem_privacy.bundle") / PRIVACY_MANIFEST
LINKKIT_MANIFEST = Path("Frameworks/LinkKit.framework") / PRIVACY_MANIFEST
SDWEBIMAGE_MANIFEST = Path("SDWebImage.bundle") / PRIVACY_MANIFEST
SDWEBIMAGE_API = {
    "NSPrivacyAccessedAPIType": "NSPrivacyAccessedAPICategoryFileTimestamp",
    "NSPrivacyAccessedAPITypeReasons": ["C617.1"],
}
PRIVACY_API_ENTRY = {
    "NSPrivacyAccessedAPIType": "NSPrivacyAccessedAPICategoryUserDefaults",
    "NSPrivacyAccessedAPITypeReasons": ["CA92.1"],
}
PRIVACY_DATA_ENTRY = {
    "NSPrivacyCollectedDataType": "NSPrivacyCollectedDataTypeUserID",
    "NSPrivacyCollectedDataTypeLinked": True,
    "NSPrivacyCollectedDataTypeTracking": False,
    "NSPrivacyCollectedDataTypePurposes": ["NSPrivacyCollectedDataTypePurposeAppFunctionality"],
}
FILESYSTEM_APIS = [
    {"NSPrivacyAccessedAPIType": "NSPrivacyAccessedAPICategoryFileTimestamp",
     "NSPrivacyAccessedAPITypeReasons": ["0A2A.1", "3B52.1"]},
    {"NSPrivacyAccessedAPIType": "NSPrivacyAccessedAPICategoryDiskSpace",
     "NSPrivacyAccessedAPITypeReasons": ["E174.1", "85F4.1"]},
]
ANDROID_PUSH_SETTINGS = {
    "EXPO_PUBLIC_MINTEA_NATIVE_PUSH": "true",
    "EXPO_PUBLIC_MINTEA_PUSH_PROJECT_ID": PUSH_PROJECT,
}
FIREBASE_INITIALIZER = ('<provider android:name="com.google.firebase.provider.FirebaseInitProvider" '
                        f'android:authorities="{PACKAGE}.firebaseinitprovider"/>')
FIREBASE_LISTENER = ('<service android:name="expo.modules.notifications.service.ExpoFirebaseMessagingService">'
                     '<intent-filter><action android:name="com.google.firebase.MESSAGING_EVENT"/></intent-filter></service>')

LAUNCHER_INTENT = (
    '<intent-filter><action android:name="android.intent.action.MAIN"/>'
    '<category android:name="android.intent.category.LAUNCHER"/></intent-filter>'
)
CALLBACK_INTENT = (
    '<intent-filter><action android:name="android.intent.action.VIEW"/>'
    '<category android:name="android.intent.category.DEFAULT"/>'
    '<category android:name="android.intent.category.BROWSABLE"/>'
    f'<data android:scheme="{APP["scheme"]}"/></intent-filter>'
)


def android_activity(*, name=".MainActivity", flags='android:exported="true"',
                     launcher=LAUNCHER_INTENT, callback=CALLBACK_INTENT):
    return f'<activity android:name="{name}" {flags}>{launcher}{callback}</activity>'


def android_manifest(*, permission="", flags="", version=BUILD, package=PACKAGE,
                     activity=None, components=""):
    sdk = SDK["android"]
    permissions = "".join(
        f'<uses-permission android:name="{name}"/>' for name in script["REQUIRED_PERMISSIONS"]
    )
    if activity is None:
        activity = android_activity()
    return (
        '<manifest xmlns:android="http://schemas.android.com/apk/res/android" '
        f'package="{package}" android:versionName="{APP["version"]}" android:versionCode="{version}">'
        f'<uses-sdk android:minSdkVersion="{sdk["minSdkVersion"]}" android:targetSdkVersion="{sdk["targetSdkVersion"]}"/>'
        '<uses-feature android:name="android.hardware.camera" android:required="false"/>'
        '<uses-feature android:name="android.hardware.camera.autofocus" android:required="false"/>'
        '<uses-feature android:name="android.hardware.camera.any" android:required="false"/>'
        f'{permissions}{permission}<application android:allowBackup="false" {flags}>'
        f'{activity}{PLAID_PROVIDER}{components}</application></manifest>'
    )


def ios_info(identifier=IPHONE, *, widget=False):
    info = {
        "CFBundleIdentifier": identifier, "CFBundleShortVersionString": APP["version"], "CFBundleVersion": BUILD,
        "CFBundleDisplayName": APP["name"], "CFBundleName": APP["name"],
        "DTPlatformName": "iphoneos", "CFBundleSupportedPlatforms": ["iPhoneOS"],
        "DTXcode": "2600", "DTSDKName": "iphoneos26.0",
        "MinimumOSVersion": SDK["ios"]["deploymentTarget"], "UIDeviceFamily": [1, 2],
        "NSCameraUsageDescription": "Receipt camera", "NSPhotoLibraryUsageDescription": "Receipt selection",
        "NSFaceIDUsageDescription": "Device lock", "CFBundleURLTypes": [{"CFBundleURLSchemes": [APP["scheme"]]}],
        "NSAppTransportSecurity": {"NSAllowsArbitraryLoads": False, "NSAllowsLocalNetworking": False},
        "UIApplicationSceneManifest": {"UISceneConfigurations": {"UIWindowSceneSessionRoleApplication": [{
            "UISceneConfigurationName": "Default Configuration", "UISceneDelegateClassName": "EXExpoAppSceneDelegate",
        }]}},
    }
    if widget:
        for key in list(info):
            if key.endswith("UsageDescription") or key == "UIApplicationSceneManifest":
                del info[key]
        info["NSExtension"] = {"NSExtensionPointIdentifier": "com.apple.widgetkit-extension"}
        info["CFBundleDisplayName"] = "Mintea Widgets"
        info["CFBundleName"] = "MinteaWidgets"
    return info


def ios_profile(identifier=IPHONE):
    return {
        "Platform": ["iOS"], "TeamIdentifier": [TEAM],
        "Entitlements": {"application-identifier": f"{TEAM}.{identifier}", "beta-reports-active": True},
        "DeveloperCertificates": [b"test-distribution-certificate"],
        "ExpirationDate": datetime.now(timezone.utc) + timedelta(days=1),
    }


def ios_privacy_manifest(*, push=False, reasons=()):
    return {**script["expected_ios_store_privacy"](push), "NSPrivacyAccessedAPITypes": list(reasons)}


def write_ios_sdk_manifests(app):
    for source, contents in (
        (FILESYSTEM_MANIFEST, {"NSPrivacyAccessedAPITypes": FILESYSTEM_APIS, "NSPrivacyTracking": False,
                               "NSPrivacyTrackingDomains": [], "NSPrivacyCollectedDataTypes": []}),
        (LINKKIT_MANIFEST, {"NSPrivacyAccessedAPITypes": [PRIVACY_API_ENTRY],
                            "NSPrivacyCollectedDataTypes": [PRIVACY_DATA_ENTRY]}),
        (SDWEBIMAGE_MANIFEST, {"NSPrivacyAccessedAPITypes": [SDWEBIMAGE_API], "NSPrivacyTracking": False,
                               "NSPrivacyTrackingDomains": [], "NSPrivacyCollectedDataTypes": []}),
    ):
        (app / source).parent.mkdir(parents=True, exist_ok=True)
        (app / source).write_bytes(plistlib.dumps(contents, fmt=plistlib.FMT_BINARY))


def write_ios_acknowledgements(app):
    folder = app / "Settings.bundle"
    folder.mkdir(exist_ok=True)
    pane = {"Type": "PSChildPaneSpecifier", "Title": "Acknowledgements", "File": "MinteaPods"}
    root = {"PreferenceSpecifiers": [{"Type": "PSGroupSpecifier", "Title": "Other settings"}, pane]}
    (folder / "Root.plist").write_bytes(plistlib.dumps(root))
    titles = ["SDWebImage", "SDWebImageWebPCoder", "libwebp"]
    notices = [{"Type": "PSGroupSpecifier", "Title": name, "FooterText": f"Fixture\n  {name}"} for name in titles]
    (folder / "MinteaPods.plist").write_bytes(plistlib.dumps({"PreferenceSpecifiers": notices}, fmt=plistlib.FMT_BINARY))
    return {name: sha256(f"Fixture {name}".encode()).hexdigest() for name in titles}


class TestStoreBuild(unittest.TestCase):
    def test_native_sign_in_must_match_the_embedded_platform_configuration(self):
        check = script["check_native_sign_in"]
        switch = "EXPO_PUBLIC_MINTEA_ANDROID_GOOGLE_SIGN_IN"
        base = {"scheme": APP["scheme"]}
        config = {**base, "extra": {"nativeSignIn": {"androidGoogle": True, "iosGoogleAndApple": True}}}
        check(base, "android", {})
        check(config, "android", {switch: "true"})
        with self.assertRaisesRegex(SystemExit, "unexpected native sign-in setting"):
            check(config, "android", {switch: "false"})
        with self.assertRaisesRegex(SystemExit, "unexpected native sign-in setting"):
            check(base, "android", {switch: "true"})

    def test_ios_store_rejects_social_sign_in_even_if_it_matches_environment(self):
        check = script["check_native_sign_in"]
        switch = "EXPO_PUBLIC_MINTEA_IOS_GOOGLE_APPLE_SIGN_IN"
        base = {"scheme": APP["scheme"]}
        config = {**base, "extra": {"nativeSignIn": {"iosGoogleAndApple": True}}}
        check(base, "ios", {})
        check(base, "ios", {switch: "false"})
        for embedded, env in ((config, {switch: "true"}), (config, {}), (base, {switch: "true"})):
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
            (android_manifest().replace('camera.autofocus" android:required="false"', 'camera.autofocus" android:required="true"'),
             "android.hardware.camera.autofocus"),
            (android_manifest(permission='<uses-permission android:name="android.permission.ACCESS_FINE_LOCATION"/>'),
             "Unexpected permission"),
            (android_manifest(permission='<uses-permission-sdk-23 android:name="android.permission.READ_MEDIA_IMAGES"/>'),
             "READ_MEDIA_IMAGES"),
            (android_manifest(flags='android:testOnly="true"'), "release network policy"),
            (android_manifest(flags='android:networkSecurityConfig="@xml/loopback"'), "release network policy"),
        ):
            with self.subTest(message=message), self.assertRaisesRegex(SystemExit, message):
                check(manifest, BUILD)

    def test_play_billing_permission_is_required_when_configured(self):
        check = script["check_android_manifest"]
        billing = '<uses-permission android:name="com.android.vending.BILLING"/>'
        check(android_manifest(permission=billing), BUILD)
        check(android_manifest(permission=billing), BUILD, billing=True)
        for permission in ("", billing.replace("/>", ' android:maxSdkVersion="32"/>')):
            with self.subTest(permission=permission), self.assertRaisesRegex(SystemExit, "Play Billing permission"):
                check(android_manifest(permission=permission), BUILD, billing=True)

    def test_android_requires_an_exported_launcher_with_the_browser_callback(self):
        check = script["check_android_manifest"]
        check(android_manifest(activity=android_activity(name=f"{PACKAGE}.MainActivity"),
                               components=android_activity(name=".OptionalActivity", launcher="", callback="")), BUILD)
        for activity, flags in (
            ("", ""),
            (android_activity(), 'android:enabled="false"'),
            (android_activity(flags=""), ""),
            (android_activity(flags='android:exported="false"'), ""),
            (android_activity(flags='android:exported="true" android:enabled="false"'), ""),
            (android_activity(flags='android:exported="true" android:permission="com.mintea.private"'), ""),
            (android_activity(), 'android:permission="com.mintea.private"'),
            (android_activity(launcher=""), ""),
            (android_activity(callback=""), ""),
            (android_activity(callback="") + android_activity(name=".OtherActivity", launcher=""), ""),
            (android_activity(callback=CALLBACK_INTENT.replace("android.intent.action.VIEW", "android.intent.action.MAIN")), ""),
            (android_activity(callback=CALLBACK_INTENT.replace('<category android:name="android.intent.category.DEFAULT"/>', '')), ""),
            (android_activity(callback=CALLBACK_INTENT.replace('<category android:name="android.intent.category.BROWSABLE"/>', '')), ""),
            (android_activity(callback=CALLBACK_INTENT.replace(f'android:scheme="{APP["scheme"]}"', 'android:scheme="other"')), ""),
            (android_activity(callback=CALLBACK_INTENT.replace('</intent-filter>', '<data android:host="quick-action"/></intent-filter>')), ""),
            (android_activity(callback=CALLBACK_INTENT.replace('</intent-filter>', '<data android:mimeType="text/plain"/></intent-filter>')), ""),
            (android_activity(callback=CALLBACK_INTENT.replace('<data ', '</intent-filter><intent-filter><data ')), ""),
        ):
            with self.subTest(activity=activity, flags=flags), self.assertRaisesRegex(SystemExit, "launcher|callback"):
                check(android_manifest(activity=activity, flags=flags), BUILD)

    def test_android_reviews_plaid_provider_and_rejects_the_old_phone_permission(self):
        check = script["check_android_manifest"]
        for tag in ("uses-permission", "uses-permission-sdk-23"):
            with self.subTest(tag=tag), self.assertRaisesRegex(SystemExit, "READ_BASIC_PHONE_STATE"):
                check(android_manifest(permission=f'<{tag} android:name="android.permission.READ_BASIC_PHONE_STATE"/>'), BUILD)
        for changed in (
            "", PLAID_PROVIDER * 2, PLAID_PROVIDER.replace("13.7.0", "13.0.3"),
            PLAID_PROVIDER.replace('exported="false"', 'exported="true"'),
            PLAID_PROVIDER.replace('android:exported="false"', ''),
            PLAID_PROVIDER.replace('grantUriPermissions="true"', 'grantUriPermissions="false"'),
            PLAID_PROVIDER.replace(PACKAGE + ".", "another.app."),
            PLAID_PROVIDER.replace('authorities="', 'authorities="another.app;'),
            PLAID_PROVIDER.replace("android.support.FILE_PROVIDER_PATHS", "another.key"),
            PLAID_PROVIDER.replace('android:resource=', 'android:value='),
            PLAID_PROVIDER.replace('</provider>', '<grant-uri-permission android:pathPrefix="/"/></provider>'),
            PLAID_PROVIDER + f'<provider android:name="Other" android:authorities="{PACKAGE}.{PLAID_PROVIDER_NAME}"/>',
        ):
            with self.subTest(changed=changed), self.assertRaisesRegex(SystemExit, "Plaid"):
                check(android_manifest().replace(PLAID_PROVIDER, changed), BUILD)

    def test_android_checks_packaged_labels_and_plaid_paths_when_push_is_disabled(self):
        check = script["check_android"]
        with TemporaryDirectory() as directory:
            bundle = Path(directory) / "fixture.aab"
            bundletool = Path(directory) / "bundletool.jar"
            bundletool.touch()
            def write_bundle(config):
                with ZipFile(bundle, "w") as archive:
                    archive.writestr("base/manifest/AndroidManifest.xml", b"fixture")
                    archive.writestr("base/assets/app.config", json.dumps({"name": APP["name"], **config}))
                    archive.writestr("base/assets/index.android.bundle", b"fixture")
                    archive.writestr("base/lib/arm64-v8a/libthirdparty.so", b"checked by check_package")
            checked = []

            def run(command, _):
                if command[1:2] == ["--class-path"] and command[3].endswith("/VerifyPlaidFilePaths.java"):
                    self.assertEqual(command[2:], [
                        str(bundletool), str(script["SCRIPTS"] / "release/VerifyPlaidFilePaths.java"), str(bundle), PACKAGE,
                    ])
                    checked.append("Plaid images")
                elif command[1:2] == ["--class-path"]:
                    self.assertEqual(command[2:], [
                        str(bundletool), str(script["SCRIPTS"] / "release/VerifyAndroidLabels.java"),
                        str(bundle), PACKAGE, "Mintea",
                    ])
                    checked.append("labels")
                elif command[3:5] == ["dump", "manifest"]:
                    return SimpleNamespace(stdout=android_manifest(flags='android:label="Mintea"').encode())
                elif command[3:5] == ["dump", "config"]:
                    return SimpleNamespace(stdout=json.dumps({"optimizations": {
                        "uncompressNativeLibraries": {"alignment": "PAGE_ALIGNMENT_16K"},
                    }}).encode())

            read_script = runpy.run_path

            def check_package(package):
                self.assertEqual(package, bundle)
                checked.append("native libraries")

            def read_receipt_or_manifest(path):
                if Path(path).name == "check-android-receipts.py":
                    return {"check_package": check_package}
                return read_script(path)

            with patch.dict(os.environ, {"MINTEA_ANDROID_UPLOAD_SHA256": "a" * 64}, clear=True), patch.dict(check.__globals__, {
                "run": run, "runpy": SimpleNamespace(run_path=read_receipt_or_manifest),
                "check_bundle": lambda data, url, key, target: self.assertEqual((data, target), (b"fixture", "android")),
            }):
                write_bundle({"scheme": APP["scheme"]})
                check(bundle, bundletool, BUILD, "https://example.test", "fixture")
                for config in ({}, {"scheme": "other"}, {"scheme": ["other", APP["scheme"]]}):
                    write_bundle(config)
                    with self.subTest(config=config), self.assertRaisesRegex(SystemExit, "embedded Expo callback scheme"):
                        check(bundle, bundletool, BUILD, "https://example.test", "fixture")
            self.assertEqual(checked, ["Plaid images", "labels", "native libraries"])

    def test_simplefin_is_off_by_default_and_matches_reviewed_native_build(self):
        check = script["check_native_simplefin"]
        enabled = {"MINTEA_NATIVE_SIMPLEFIN": "true"}
        opt_in = {"extra": {"nativeSimplefin": True}}
        check({}, {})
        check({"extra": {"nativeSimplefin": False}}, {"MINTEA_NATIVE_SIMPLEFIN": "false"})
        check(opt_in, enabled)
        for embedded, env in (
            (opt_in, {}), ({}, enabled), (opt_in, {"MINTEA_NATIVE_SIMPLEFIN": "yes"}),
            ({"extra": {"nativeSimplefin": "true"}}, enabled),
            ({"extra": {"nativeSimplefin": 1}}, enabled),
            ({"extra": {"nativeSimplefin": None}}, {}),
        ):
            with self.subTest(embedded=embedded, env=env), self.assertRaisesRegex(SystemExit, "(?i)simplefin"):
                check(embedded, env)

    def test_native_push_matches_the_reviewed_project_and_requires_packaged_android_registrations(self):
        check_config = script["check_native_push_config"]
        config = {"extra": {"nativePushProjectId": PUSH_PROJECT, "eas": {"projectId": PUSH_PROJECT}}}
        self.assertTrue(check_config(config, ANDROID_PUSH_SETTINGS))
        self.assertFalse(check_config({"extra": {"eas": {"projectId": PUSH_PROJECT}}}, {}))
        for embedded, settings in (
            (config, {}), ({}, ANDROID_PUSH_SETTINGS),
            ({"extra": {**config["extra"], "eas": {"projectId": "wrong"}}}, ANDROID_PUSH_SETTINGS),
        ):
            with self.assertRaises(SystemExit):
                check_config(embedded, settings)

        check = script["check_android_manifest"]
        permission = '<uses-permission android:name="android.permission.POST_NOTIFICATIONS"/>'
        initializer = FIREBASE_INITIALIZER
        listener = FIREBASE_LISTENER
        check(android_manifest(permission=permission, components=initializer + listener), BUILD, push=True)
        for manifest, error in (
            (android_manifest(components=initializer + listener), "notifications permission"),
            (android_manifest(permission=permission, components=listener), "Firebase initializer"),
            (android_manifest(permission=permission, components=initializer), "Firebase message service"),
            (android_manifest(permission=permission, components=initializer.replace(PACKAGE, "com.example.wrong") + listener),
             "Firebase initializer"),
        ):
            with self.subTest(error=error), self.assertRaisesRegex(SystemExit, error):
                check(manifest, BUILD, push=True)

    def test_android_push_permission_must_be_uncapped_and_absent_when_disabled(self):
        check = script["check_android_manifest"]
        components = FIREBASE_INITIALIZER + FIREBASE_LISTENER
        for tag in ("uses-permission", "uses-permission-sdk-23", "uses-permission-sdk-m"):
            uncapped = f'<{tag} android:name="android.permission.POST_NOTIFICATIONS"/>'
            capped = uncapped.replace("/>", ' android:maxSdkVersion="32"/>')
            unrelated = f'<{tag} android:name="android.permission.VIBRATE" android:maxSdkVersion="32"/>'
            check(android_manifest(permission=uncapped + unrelated, components=components), BUILD, push=True)
            check(android_manifest(permission=unrelated), BUILD, push=False)
            with self.subTest(tag=tag, push=True), self.assertRaisesRegex(SystemExit, "uncapped"):
                check(android_manifest(permission=capped, components=components), BUILD, push=True)
            for permission in (uncapped, capped):
                with self.subTest(permission=permission, push=False), self.assertRaisesRegex(SystemExit, "POST_NOTIFICATIONS"):
                    check(android_manifest(permission=permission), BUILD, push=False)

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
            script["check_bundle"](b"plain bundle", url, key, "ios")

    def test_bundle_revenuecat_key_matches_the_reviewed_platform(self):
        check = script["check_native_billing_strings"]
        for platform, name, key in (
            ("ios", "EXPO_PUBLIC_REVENUECAT_IOS_KEY", "appl_mintea_fixture"),
            ("android", "EXPO_PUBLIC_REVENUECAT_ANDROID_KEY", "goog_mintea_fixture"),
        ):
            with self.subTest(platform=platform):
                self.assertFalse(check({b"unrelated"}, platform, {}))
                self.assertFalse(check({b"unrelated"}, platform, {"EXPO_PUBLIC_MINTEA_CONNECT": "true"}))
                self.assertTrue(check({key.encode()}, platform, {name: key}))
                for strings, env in (
                    (set(), {name: key}),
                    ({key.encode()}, {}),
                    ({(key + "_other").encode()}, {name: key}),
                    ({key.encode(), (key + "_other").encode()}, {name: key}),
                ):
                    with self.assertRaisesRegex(SystemExit, "does not match"):
                        check(strings, platform, env)
                with self.assertRaisesRegex(SystemExit, "public app key"):
                    check(set(), platform, {name: "sk_fixture"})

    def test_ios_checks_the_bundle_id_version_settings_and_usage(self):
        check = script["check_ios_info"]
        check(ios_info(), IPHONE, BUILD, False)
        for changes, message in (
            ({"DTPlatformName": "iphonesimulator"}, "device iOS"),
            ({"CFBundleVersion": "7"}, "iOS build number"),
            ({"CFBundleDisplayName": "mintea"}, "app display name"),
            ({"CFBundleName": "Internal Name"}, "app display name"),
            ({"CFBundleName": "$(PRODUCT_NAME)"}, "app display name"),
            ({"NSMicrophoneUsageDescription": "Device microphone"}, "Unexpected iOS permission"),
            ({"NSCameraUsageDescription": ""}, "Missing iOS usage"),
            ({"NSAppTransportSecurity": {"NSAllowsLocalNetworking": True}}, "Transport Security"),
            ({"NSAppTransportSecurity": {}}, "Transport Security"),
            ({"UIApplicationSceneManifest": {}}, "default Expo application scene delegate"),
        ):
            with self.subTest(changes=changes), self.assertRaisesRegex(SystemExit, message):
                check({**ios_info(), **changes}, IPHONE, BUILD, False)
        widget = ios_info(f"{IPHONE}.widgets", widget=True)
        check(widget, f"{IPHONE}.widgets", BUILD, True)
        with self.assertRaisesRegex(SystemExit, "iOS build number"):
            check({**widget, "CFBundleVersion": "1"}, f"{IPHONE}.widgets", BUILD, True)

    def test_ios_rejects_wrong_or_ambiguous_application_scene_configuration(self):
        check = script["check_ios_info"]
        info = ios_info()
        manifest = info.pop("UIApplicationSceneManifest")
        with self.assertRaisesRegex(SystemExit, "default Expo application scene delegate"):
            check(info, IPHONE, BUILD, False)
        configurations = manifest["UISceneConfigurations"]["UIWindowSceneSessionRoleApplication"]
        expected = configurations[0]
        for replacement in (
            [{**expected, "UISceneConfigurationName": "Secondary"}],
            [{**expected, "UISceneDelegateClassName": "SomeOtherDelegate"}],
            [expected, {**expected, "UISceneDelegateClassName": "SomeOtherDelegate"}],
        ):
            configurations[:] = replacement
            with self.assertRaisesRegex(SystemExit, "default Expo application scene delegate"):
                check({**info, "UIApplicationSceneManifest": manifest}, IPHONE, BUILD, False)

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

    def test_ios_wallet_picker_requires_boolean_app_marker_entitlement_and_profile(self):
        check_info = script["check_ios_info"]
        check_entitlements = script["check_ios_entitlements"]
        check_profile = script["check_profile"]
        identity = {"application-identifier": f"{TEAM}.{IPHONE}", "com.apple.developer.team-identifier": TEAM}
        certificate = b"test-distribution-certificate"

        def profile_with(value):
            profile = ios_profile()
            profile["Entitlements"][WALLET_PICKER] = value
            return profile

        check_info({**ios_info(), WALLET_PICKER_MARKER: True}, IPHONE, BUILD, False, wallet_picker=True)
        check_entitlements({**identity, WALLET_PICKER: True, ASSOCIATED_DOMAINS: [PLAID_DOMAIN],
                            "aps-environment": "production"}, TEAM, IPHONE, True,
                           wallet_picker=True, plaid_domain=PLAID_DOMAIN)
        check_profile(profile_with(True), TEAM, IPHONE, False, certificate, wallet_picker=True)
        with self.assertRaisesRegex(SystemExit, "Boolean Wallet picker marker"):
            check_info(ios_info(), IPHONE, BUILD, False, wallet_picker=True)
        with self.assertRaisesRegex(SystemExit, "Boolean Wallet picker entitlement"):
            check_entitlements(identity, TEAM, IPHONE, False, wallet_picker=True)
        with self.assertRaisesRegex(SystemExit, "Boolean Wallet picker entitlement"):
            check_profile(ios_profile(), TEAM, IPHONE, False, certificate, wallet_picker=True)
        for value in (False, 1, "true", [True]):
            with self.subTest(value=value):
                with self.assertRaisesRegex(SystemExit, "Boolean Wallet picker marker"):
                    check_info({**ios_info(), WALLET_PICKER_MARKER: value}, IPHONE, BUILD, False, wallet_picker=True)
                with self.assertRaisesRegex(SystemExit, "Boolean Wallet picker entitlement"):
                    check_entitlements({**identity, WALLET_PICKER: value}, TEAM, IPHONE, False, wallet_picker=True)
                with self.assertRaisesRegex(SystemExit, "Boolean Wallet picker entitlement"):
                    check_profile(profile_with(value), TEAM, IPHONE, False, certificate, wallet_picker=True)

    def test_ios_wallet_picker_rejects_widget_default_and_direct_financekit(self):
        check_info = script["check_ios_info"]
        check_entitlements = script["check_ios_entitlements"]
        check_profile = script["check_profile"]
        certificate = b"test-distribution-certificate"
        for widget in (False, True):
            identifier = f"{IPHONE}.widgets" if widget else IPHONE
            entitlements = {"application-identifier": f"{TEAM}.{identifier}", "com.apple.developer.team-identifier": TEAM}
            profile = ios_profile(identifier)
            with self.subTest(widget=widget):
                check_info(ios_info(identifier, widget=widget), identifier, BUILD, widget)
                check_entitlements(entitlements, TEAM, identifier, False)
                check_profile(profile, TEAM, identifier, False, certificate)
                with self.assertRaisesRegex(SystemExit, "Unexpected Wallet picker marker"):
                    check_info({**ios_info(identifier, widget=widget), WALLET_PICKER_MARKER: False},
                               identifier, BUILD, widget, wallet_picker=widget)
                with self.assertRaisesRegex(SystemExit, "Unexpected Wallet picker entitlement"):
                    check_entitlements({**entitlements, WALLET_PICKER: True}, TEAM, identifier, False, wallet_picker=widget)
                profile["Entitlements"][WALLET_PICKER] = True
                with self.assertRaisesRegex(SystemExit, "Unexpected Wallet picker entitlement"):
                    check_profile(profile, TEAM, identifier, False, certificate, wallet_picker=widget)
                with self.assertRaisesRegex(SystemExit, "direct FinanceKit usage description"):
                    check_info({**ios_info(identifier, widget=widget), "NSFinancialDataUsageDescription": "Fixture"},
                               identifier, BUILD, widget)
                for key in ("com.apple.developer.financekit", "com.apple.developer.financekit.background-delivery"):
                    with self.assertRaisesRegex(SystemExit, "Unexpected FinanceKit capability"):
                        check_entitlements({**entitlements, key: ["financial-data"]}, TEAM, identifier, False)
                    profile["Entitlements"][key] = ["financial-data"]
                    with self.assertRaisesRegex(SystemExit, "Unexpected FinanceKit capability"):
                        check_profile(profile, TEAM, identifier, False, certificate)

    @unittest.skipUnless(sys.platform == "darwin", "Requires Apple's codesign")
    def test_ios_apple_anchor_accepts_apple_code_and_rejects_an_intact_ad_hoc_signature(self):
        check = script["check_apple_signature"]
        check(Path("/usr/bin/true"))
        with TemporaryDirectory() as directory:
            fixture = Path(directory) / "control"
            fixture.write_text("#!/bin/sh\nexit 0\n")
            fixture.chmod(0o700)
            # An ad hoc signature needs no account or signing identity.
            subprocess.run(["codesign", "--sign", "-", "--timestamp=none", str(fixture)],
                           check=True, capture_output=True, timeout=30)
            subprocess.run(["codesign", "--verify", "--deep", "--strict", str(fixture)],
                           check=True, capture_output=True, timeout=30)
            with self.assertRaisesRegex(SystemExit, "Apple signing authority"):
                check(fixture)

    def test_ios_product_reads_xml_entitlements_for_app_and_widget(self):
        check = script["check_ios_product"]
        for name, identifier, widget in (("Mintea.app", IPHONE, False),
                                         ("MinteaWidget.appex", f"{IPHONE}.widgets", True)):
            with self.subTest(name=name), TemporaryDirectory() as directory:
                product = Path(directory) / name
                product.mkdir()
                info = {**ios_info(identifier, widget=widget), "CFBundleExecutable": product.stem}
                (product / "Info.plist").write_bytes(plistlib.dumps(info))
                localized = product / "fr.lproj/InfoPlist.strings"
                localized.parent.mkdir()
                localized.write_bytes(plistlib.dumps({"CFBundleDisplayName": info["CFBundleDisplayName"]},
                                                     fmt=plistlib.FMT_BINARY))
                if not widget:
                    for bundle in ("PlugIns/MinteaWidget.appex", "Frameworks/ReceiptText.framework"):
                        nested = product / bundle / "fr.lproj/InfoPlist.strings"
                        nested.parent.mkdir(parents=True)
                        nested.write_bytes(plistlib.dumps({"CFBundleDisplayName": nested.parent.parent.stem}))
                entitlements = {"application-identifier": f"{TEAM}.{identifier}",
                                "com.apple.developer.team-identifier": TEAM}
                profile = ios_profile(identifier)
                distribution = b"Authority=Apple Distribution: Fixture\n"
                authority = distribution
                verified = []

                def run(command, _):
                    if command[:2] == ["codesign", "--verify"]:
                        self.assertEqual(command[2:], ["--deep", "--strict", "-R", "=anchor apple generic", str(product)])
                        verified.append(product)
                        return SimpleNamespace()
                    if command[:2] == ["codesign", "--display"]:
                        prefix = next(arg.split("=", 1)[1] for arg in command if arg.startswith("--extract-certificates="))
                        Path(prefix + "0").write_bytes(profile["DeveloperCertificates"][0])
                        # Current codesign defaults to abstract text unless XML is requested.
                        output = plistlib.dumps(entitlements) if "--xml" in command else b"[Dict]\n"
                        return SimpleNamespace(stdout=output, stderr=authority)
                    if command[:2] == ["security", "cms"]:
                        return SimpleNamespace(stdout=plistlib.dumps(profile))
                    self.fail(f"Unexpected verification command: {command[:2]}")

                with patch.dict(os.environ, {"EXPO_PUBLIC_MINTEA_NATIVE_PUSH": "false"}), patch.dict(check.__globals__, {
                    "run": run,
                    "check_ios_executable": lambda path: self.assertEqual(path, product / product.stem),
                }):
                    check(product, identifier, BUILD, TEAM, widget=widget)
                    self.assertEqual(verified, [product])
                    authority = b"Authority=Apple Development: Fixture\n"
                    with self.assertRaisesRegex(SystemExit, "Apple distribution certificate"):
                        check(product, identifier, BUILD, TEAM, widget=widget)
                    authority = distribution
                    if not widget:
                        for key in ("CFBundleDisplayName", "CFBundleName"):
                            localized.write_bytes(plistlib.dumps({key: "Old name"}, fmt=plistlib.FMT_BINARY))
                            with self.subTest(key=key), self.assertRaisesRegex(
                                SystemExit, rf"localized iOS app name must match Mintea .*{key}"
                            ):
                                check(product, identifier, BUILD, TEAM)

    @unittest.skipUnless(sys.platform == "darwin", "Requires Apple's plutil for OpenStep strings")
    def test_ios_localized_names_read_utf16_openstep_strings(self):
        check = script["check_ios_localized_names"]
        with TemporaryDirectory() as directory:
            app = Path(directory)
            localized = app / "Base.lproj/InfoPlist.strings"
            localized.parent.mkdir()
            localized.write_bytes('"NSCameraUsageDescription" = "Appareil photo";\n'.encode("utf-16"))
            base = app / "InfoPlist.strings"
            base.write_bytes('"CFBundleName" = "Mintea";\n'.encode("utf-16"))
            check(app)
            base.write_bytes('"CFBundleName" = "Old name";\n'.encode("utf-16"))
            with self.assertRaisesRegex(SystemExit, "localized iOS app name must match Mintea .*CFBundleName"):
                check(app)

    def test_ios_autolinked_sdks_supply_the_reviewed_privacy_manifests(self):
        # Exercise the installed packages on CI without requiring Xcode or a signed archive.
        workspace = Path(__file__).resolve().parents[1] / "apps/mintea"
        result = json.loads(subprocess.check_output([
            "node", "--eval", "require('expo/bin/autolinking')", "expo-modules-autolinking",
            "resolve", "--platform", "apple", "--json",
        ], cwd=workspace, timeout=30))
        self.assertIn("expo-file-system", result["configuration"]["buildFromSource"])
        self.assertIn("expo-image-manipulator", result["configuration"]["buildFromSource"])
        pods = {pod["podName"]: Path(pod["podspecDir"]) for module in result["modules"] for pod in module["pods"]}
        # Match the two Expo pins, and keep CocoaPods' transitive codec
        # reproducible. The real SDWebImage resource arrives during pod install.
        spm = json.loads((pods["ExpoImageManipulator"].parent / "spm.config.json").read_text())
        product = next(p for p in spm["products"] if p["podName"] == "ExpoImageManipulator")
        versions = {p["productName"]: p["version"]["exact"] for p in product["spmPackages"]}
        self.assertEqual(versions, {"SDWebImage": "5.21.1", "SDWebImageWebPCoder": "0.14.6"})
        pins = {**versions, "libwebp": "1.6.0"}
        self.assertCountEqual([p for p in SDK["ios"]["extraPods"] if p["name"] in pins],
                              [{"name": name, "version": version} for name, version in pins.items()])
        files = pods["ExpoFileSystem"] / PRIVACY_MANIFEST
        kit = pods["ReactNativePlaidLinkSdk"] / "Frameworks/LinkKit.xcframework"
        slices = plistlib.loads((kit / "Info.plist").read_bytes())["AvailableLibraries"]
        self.assertEqual({lib.get("SupportedPlatformVariant", "device") for lib in slices}, {"device", "simulator"})
        with TemporaryDirectory() as directory:
            app = Path(directory) / "Mintea.app"
            write_ios_sdk_manifests(app)
            (app / PRIVACY_MANIFEST).write_bytes(plistlib.dumps(ios_privacy_manifest()))
            (app / FILESYSTEM_MANIFEST).write_bytes(files.read_bytes())
            for lib in slices:
                with self.subTest(library=lib["LibraryIdentifier"]):
                    source = kit / lib["LibraryIdentifier"] / lib["LibraryPath"] / PRIVACY_MANIFEST
                    (app / LINKKIT_MANIFEST).write_bytes(source.read_bytes())
                    script["check_ios_privacy_manifests"](app, push=False)

    def test_ios_privacy_requires_each_sdk_manifest_in_its_own_bundle(self):
        check = script["check_ios_privacy_manifests"]
        for source in (FILESYSTEM_MANIFEST, LINKKIT_MANIFEST, SDWEBIMAGE_MANIFEST):
            with self.subTest(source=source), TemporaryDirectory() as directory:
                app = Path(directory) / "Mintea.app"
                write_ios_sdk_manifests(app)
                # CocoaPods merges these reasons into the app too.
                main = ios_privacy_manifest(reasons=[*FILESYSTEM_APIS, PRIVACY_API_ENTRY, SDWEBIMAGE_API])
                (app / PRIVACY_MANIFEST).write_bytes(plistlib.dumps(main))
                check(app, push=False)

                sdk = app / source
                other = app / "Other.bundle" / PRIVACY_MANIFEST
                other.parent.mkdir()
                sdk.rename(other)
                with self.assertRaisesRegex(SystemExit, "must include") as error:
                    check(app, push=False)
                self.assertIn(str(source), str(error.exception))
                sdk.symlink_to(other)
                with self.assertRaisesRegex(SystemExit, "regular iOS privacy manifest"):
                    check(app, push=False)
                sdk.unlink()
                sdk.parent.rmdir()
                with self.assertRaisesRegex(SystemExit, "must include"):
                    check(app, push=False)
                sdk.parent.symlink_to(other.parent, target_is_directory=True)
                with self.assertRaisesRegex(SystemExit, "must include"):
                    check(app, push=False)

                sdk.parent.unlink()
                sdk.parent.mkdir()
                for data, problem in ((b"", "Could not read"), (plistlib.dumps({}), "required-reason API declarations")):
                    sdk.write_bytes(data)
                    with self.assertRaisesRegex(SystemExit, problem):
                        check(app, push=False)

    def test_ios_privacy_rejects_stale_image_frameworks_even_with_the_source_resource(self):
        check = script["check_ios_privacy_manifests"]
        with TemporaryDirectory() as directory:
            app = Path(directory) / "Mintea.app"
            write_ios_sdk_manifests(app)
            (app / PRIVACY_MANIFEST).write_bytes(plistlib.dumps(ios_privacy_manifest()))
            for name in ("ExpoImageManipulator", "SDWebImage", "SDWebImageWebPCoder"):
                framework = app / "Frameworks" / f"{name}.framework"
                framework.mkdir()
                with self.subTest(framework=name), self.assertRaisesRegex(SystemExit, "precompiled image framework"):
                    check(app, push=False)
                framework.rmdir()
            check(app, push=False)

    def test_ios_acknowledgements_require_the_link_and_complete_read_only_notices(self):
        check = script["check_ios_acknowledgements"]
        with TemporaryDirectory() as directory:
            app = Path(directory)
            digests = write_ios_acknowledgements(app)
            self.assertEqual(digests.keys(), script["IOS_IMAGE_LICENSE_DIGESTS"].keys())
            root = app / "Settings.bundle/Root.plist"
            child = root.with_name("MinteaPods.plist")
            with patch.dict(check.__globals__, {"IOS_IMAGE_LICENSE_DIGESTS": digests}):
                check(app)
                for file in (root, child):
                    data = file.read_bytes()
                    file.unlink()
                    with self.assertRaisesRegex(SystemExit, "Missing regular"):
                        check(app)
                    file.symlink_to(child if file == root else root)
                    with self.assertRaisesRegex(SystemExit, "Missing regular"):
                        check(app)
                    file.unlink()
                    file.write_bytes(b"broken")
                    with self.assertRaisesRegex(SystemExit, "Could not read"):
                        check(app)
                    file.write_bytes(plistlib.dumps({"PreferenceSpecifiers": {}}))
                    with self.assertRaisesRegex(SystemExit, "Expected iOS Settings entries"):
                        check(app)
                    file.write_bytes(data)
                pane = plistlib.loads(root.read_bytes())["PreferenceSpecifiers"][-1]
                for entries in ([], [pane, pane], [{**pane, "File": "MinteaPods.plist"}]):
                    root.write_bytes(plistlib.dumps({"PreferenceSpecifiers": entries}))
                    with self.assertRaisesRegex(SystemExit, "one link"):
                        check(app)
                write_ios_acknowledgements(app)
                notices = plistlib.loads(child.read_bytes())["PreferenceSpecifiers"]
                for notice in notices:
                    rest = [other for other in notices if other != notice]
                    for entries in (rest, [notice, *notices], [*rest, {**notice, "FooterText": "Truncated"}]):
                        child.write_bytes(plistlib.dumps({"PreferenceSpecifiers": entries}))
                        with self.subTest(name=notice["Title"]), self.assertRaisesRegex(SystemExit, notice["Title"]):
                            check(app)
                for extra, problem in (({"Type": "PSToggleSwitchSpecifier"}, "read-only"),
                                       ({"Title": "/Users/fixture/Build"}, "build paths"),
                                       ({"FooterText": "fixture@mintea-ai.app"}, "Mintea contacts")):
                    child.write_bytes(plistlib.dumps({"PreferenceSpecifiers": [*notices, extra]}))
                    with self.assertRaisesRegex(SystemExit, problem):
                        check(app)

    def test_ios_privacy_rejects_changed_sdk_reasons_and_data_practices(self):
        check = script["check_ios_privacy_manifests"]
        with TemporaryDirectory() as directory:
            app = Path(directory) / "Mintea.app"
            write_ios_sdk_manifests(app)
            (app / PRIVACY_MANIFEST).write_bytes(plistlib.dumps(ios_privacy_manifest()))
            timestamp, disk = FILESYSTEM_APIS
            for source, overrides, message in (
                (FILESYSTEM_MANIFEST, {"NSPrivacyAccessedAPITypes": []}, "required-reason API declarations"),
                (FILESYSTEM_MANIFEST, {"NSPrivacyAccessedAPITypes": [disk]}, "required-reason API declarations"),
                (FILESYSTEM_MANIFEST, {"NSPrivacyAccessedAPITypes": [
                    timestamp, {**disk, "NSPrivacyAccessedAPITypeReasons": ["E174.1"]},
                ]}, "required-reason API declarations"),
                (FILESYSTEM_MANIFEST, {"NSPrivacyAccessedAPITypes": [timestamp, disk, disk]}, "required-reason API declarations"),
                (FILESYSTEM_MANIFEST, {"NSPrivacyTracking": True}, "SDK tracking"),
                (FILESYSTEM_MANIFEST, {"NSPrivacyCollectedDataTypes": [PRIVACY_DATA_ENTRY]}, "SDK tracking"),
                (SDWEBIMAGE_MANIFEST, {"NSPrivacyAccessedAPITypes": [timestamp]}, "required-reason API declarations"),
                (SDWEBIMAGE_MANIFEST, {"NSPrivacyTracking": True}, "SDK tracking"),
                (SDWEBIMAGE_MANIFEST, {"NSPrivacyCollectedDataTypes": [PRIVACY_DATA_ENTRY]}, "SDK tracking"),
                (LINKKIT_MANIFEST, {"NSPrivacyAccessedAPITypes": [disk]}, "required-reason API declarations"),
                (LINKKIT_MANIFEST, {"NSPrivacyCollectedDataTypes": []}, "SDK tracking"),
                (LINKKIT_MANIFEST, {"NSPrivacyTrackingDomains": ["tracker.example.test"]}, "SDK tracking"),
                (LINKKIT_MANIFEST, {"NSPrivacyCollectedDataTypes": [
                    {**PRIVACY_DATA_ENTRY, "NSPrivacyCollectedDataTypePurposes": ["User Identifier"]},
                ]}, "missing valid purposes"),
            ):
                write_ios_sdk_manifests(app)
                sdk = app / source
                sdk.write_bytes(plistlib.dumps({**plistlib.loads(sdk.read_bytes()), **overrides}))
                with self.subTest(source=source, overrides=overrides), self.assertRaisesRegex(SystemExit, message) as error:
                    check(app, push=False)
                self.assertIn(str(source), str(error.exception))

    def test_ios_privacy_purposes_use_exact_apple_identifiers_in_nested_manifests(self):
        check = script["check_ios_privacy_manifests"]
        with TemporaryDirectory() as directory:
            app = Path(directory) / "Mintea.app"
            write_ios_sdk_manifests(app)
            (app / PRIVACY_MANIFEST).write_bytes(plistlib.dumps(ios_privacy_manifest()))
            vendor = app / "Frameworks" / "Vendor.framework" / PRIVACY_MANIFEST
            vendor.parent.mkdir()
            approved = ["NSPrivacyCollectedDataTypePurpose" + name for name in (
                "Analytics", "AppFunctionality", "DeveloperAdvertising", "Other",
                "ProductPersonalization", "ThirdPartyAdvertising",
            )]

            def declare(purposes):
                vendor.write_bytes(plistlib.dumps({"NSPrivacyCollectedDataTypes": [
                    {**PRIVACY_DATA_ENTRY, "NSPrivacyCollectedDataTypePurposes": purposes},
                ]}, fmt=plistlib.FMT_BINARY))

            declare(approved)
            check(app, push=False)
            for value in ("User Identifier", "App Functionality", "NSPrivacyCollectedDataTypePurposeFixture",
                          approved[0].lower(), approved[0] + " ", {}, 1):
                declare([approved[0], value])
                with self.subTest(value=value), self.assertRaisesRegex(SystemExit, "missing valid purposes") as error:
                    check(app, push=False)
                self.assertIn("Vendor.framework", str(error.exception))

    def test_ios_privacy_requires_matching_collection_in_the_main_bundle(self):
        check = script["check_ios_privacy_manifests"]
        with TemporaryDirectory() as directory:
            app = Path(directory) / "Mintea.app"
            sdk = app / "Frameworks" / "Vendor.framework" / PRIVACY_MANIFEST
            sdk.parent.mkdir(parents=True)
            write_ios_sdk_manifests(app)
            valid = ios_privacy_manifest(reasons=[PRIVACY_API_ENTRY])
            sdk.write_bytes(plistlib.dumps(valid, fmt=plistlib.FMT_BINARY))
            with self.assertRaisesRegex(SystemExit, "main iOS app bundle must contain its own PrivacyInfo"):
                check(app, push=False)

            main = app / PRIVACY_MANIFEST
            misplaced = app / "privacyinfo.xcprivacy"
            misplaced.write_bytes(plistlib.dumps(valid))
            with self.assertRaisesRegex(SystemExit, "main iOS app bundle must contain its own PrivacyInfo"):
                check(app, push=False)
            misplaced.unlink()
            main.symlink_to(sdk.relative_to(app))
            with self.assertRaisesRegex(SystemExit, "main iOS app bundle must contain its own PrivacyInfo"):
                check(app, push=False)
            main.unlink()

            main.write_bytes(b"malformed plist")
            with self.assertRaisesRegex(SystemExit, "Could not read the iOS privacy manifest PrivacyInfo"):
                check(app, push=False)

            types = valid["NSPrivacyCollectedDataTypes"]
            # Owners can save a private label on an existing bank even with new Link enrollment off.
            without_phone = [entry for entry in types
                             if entry["NSPrivacyCollectedDataType"] != "NSPrivacyCollectedDataTypePhoneNumber"]
            self.assertEqual(len(without_phone), len(types) - 1)
            first = types[0]
            mismatch = "main iOS privacy manifest collected data declarations"
            for contents, problem in (
                (None, mismatch),
                ([], mismatch),
                ({}, "NSPrivacyCollectedDataTypes must be an array"),
                ([{**first, "NSPrivacyCollectedDataTypeLinked": 1}, *types[1:]], "Malformed collected data"),
                ([{**first, "NSPrivacyCollectedDataTypeLinked": False}, *types[1:]], mismatch),
                ([{**first, "NSPrivacyCollectedDataTypeTracking": True}, *types[1:]], mismatch),
                ([{**first, "NSPrivacyCollectedDataTypePurposes": ["NSPrivacyCollectedDataTypePurposeOther"]},
                  *types[1:]], mismatch),
                (types[1:], mismatch),
                (without_phone, mismatch),
                ([*types, first], mismatch),
                ([*types, PRIVACY_DATA_ENTRY], mismatch),
            ):
                fixture = {**valid, "NSPrivacyCollectedDataTypes": contents}
                if contents is None:
                    del fixture["NSPrivacyCollectedDataTypes"]
                main.write_bytes(plistlib.dumps(fixture))
                with self.subTest(contents=contents), self.assertRaisesRegex(SystemExit, problem):
                    check(app, push=False)

            for overrides in ({"NSPrivacyTracking": True}, {"NSPrivacyTrackingDomains": ["tracker.example.test"]}):
                main.write_bytes(plistlib.dumps({**valid, **overrides}))
                with self.subTest(overrides=overrides), self.assertRaisesRegex(SystemExit, "tracking declarations"):
                    check(app, push=False)

            main.write_bytes(plistlib.dumps({**valid, "NSPrivacyCollectedDataTypes": list(reversed(types))}))
            check(app, push=False)

    def test_ios_privacy_manifests_reject_invalid_nested_declarations(self):
        check = script["check_ios_privacy_manifests"]
        with TemporaryDirectory() as directory:
            app = Path(directory) / "Mintea.app"
            widget = app / "PlugIns" / "MinteaWidget.appex"
            widget.mkdir(parents=True)
            write_ios_sdk_manifests(app)
            (app / PRIVACY_MANIFEST).write_bytes(plistlib.dumps(ios_privacy_manifest(reasons=[PRIVACY_API_ENTRY])))
            manifest = widget / PRIVACY_MANIFEST
            for data, problem in (
                (b"invalid", "Could not read"),
                (plistlib.dumps([]), "must be a plist dictionary"),
                (plistlib.dumps({"NSPrivacyTracking": 1}), "must be a Boolean"),
                (plistlib.dumps({"NSPrivacyTrackingDomains": [""]}), "must be an array of strings"),
                (plistlib.dumps({"NSPrivacyCollectedDataTypes": {}}), "must be an array"),
                (plistlib.dumps({"NSPrivacyCollectedDataTypes": [{}]}), "Malformed collected data"),
                (plistlib.dumps({"NSPrivacyCollectedDataTypes": [
                    {**PRIVACY_DATA_ENTRY, "NSPrivacyCollectedDataTypePurposes": []},
                ]}), "missing valid purposes"),
                (plistlib.dumps({"NSPrivacyAccessedAPITypes": {}}), "must be an array"),
                (plistlib.dumps({"NSPrivacyAccessedAPITypes": [{}]}), "Malformed required-reason API category"),
            ):
                manifest.write_bytes(data)
                with self.subTest(problem=problem), self.assertRaisesRegex(SystemExit, problem) as error:
                    check(app, push=False)
                self.assertIn(str(manifest.relative_to(app)), str(error.exception))

            for reasons in ([], "", ["invalid"], ["ABCD.1", 1]):
                manifest.write_bytes(plistlib.dumps({"NSPrivacyAccessedAPITypes": [
                    {**PRIVACY_API_ENTRY, "NSPrivacyAccessedAPITypeReasons": reasons},
                ]}, fmt=plistlib.FMT_BINARY))
                with self.subTest(reasons=reasons), self.assertRaisesRegex(
                    SystemExit, "Missing or malformed required-reason API codes"
                ):
                    check(app, push=False)

    def test_ios_plaid_expected_link_uses_the_shared_config_and_approved_signing_team(self):
        check = script["expected_ios_plaid_link"]
        env = {"PATH": os.environ["PATH"], "EXPO_PUBLIC_MINTEA_SITE_URL": "https://app.example.com/"}
        with patch.dict(os.environ, env, clear=True):
            self.assertIsNone(check(TEAM))
        with patch.dict(os.environ, {**env, "MINTEA_PLAID_IOS_TEAM_ID": TEAM}, clear=True):
            self.assertEqual(check(TEAM), {
                "teamId": TEAM, "origin": "https://app.example.com",
                "associatedDomain": PLAID_DOMAIN, "redirectUri": PLAID_REDIRECT,
            })
            with self.assertRaisesRegex(SystemExit, "match the approved Apple signing team"):
                check("ZZZZ123456")
        for changes in (
            {"MINTEA_PLAID_IOS_TEAM_ID": "abcd123456"},
            {"EXPO_PUBLIC_MINTEA_SITE_URL": "https://mintea-seven.vercel.app"},
            {"EXPO_PUBLIC_MINTEA_SITE_URL": "https://app.example.com:443"},
            {"EXPO_PUBLIC_MINTEA_SITE_URL": ""},
        ):
            with (
                self.subTest(changes=changes),
                patch.dict(os.environ, {**env, "MINTEA_PLAID_IOS_TEAM_ID": TEAM, **changes}, clear=True),
                self.assertRaisesRegex(SystemExit, "MINTEA_PLAID_IOS_TEAM_ID and approved EXPO_PUBLIC_MINTEA_SITE_URL"),
            ):
                check(TEAM)

    def test_ios_plaid_requires_the_exact_public_expo_configuration(self):
        check = script["check_ios_plaid_config"]
        link = {"associatedDomain": PLAID_DOMAIN, "redirectUri": PLAID_REDIRECT}
        config = {"ios": {"associatedDomains": [PLAID_DOMAIN]}, "extra": {"plaidIosLink": PLAID_REDIRECT}}
        check(config, link)
        check({"ios": {}, "extra": {"eas": {"projectId": "fixture"}}}, None)
        for altered in (
            {},
            {**config, "ios": {"associatedDomains": [PLAID_DOMAIN, "applinks:other.example.com"]}},
            {**config, "ios": {"associatedDomains": [PLAID_REDIRECT]}},
            {**config, "extra": {"plaidIosLink": None}},
            {**config, "extra": {"plaidIosLink": "https://other.example.com/link/ios"}},
            {**config, "extra": {"plaidIosLink": "https://app.example.com/link/oauth"}},
            {**config, "extra": {"plaidIosLink": PLAID_REDIRECT + "?oauth_state_id=fixture"}},
        ):
            with self.subTest(altered=altered), self.assertRaisesRegex(SystemExit, "approved iOS Plaid callback"):
                check(altered, link)
        for altered in (config, {"ios": {"associatedDomains": []}}, {"extra": {"plaidIosLink": None}}):
            with self.subTest(altered=altered), self.assertRaisesRegex(SystemExit, "unexpectedly enables iOS Plaid"):
                check(altered, None)
        with self.assertRaisesRegex(SystemExit, "embedded iOS Expo configuration"):
            check({"ios": None}, link)

    def test_ios_plaid_requires_only_the_approved_signed_domain_on_the_main_app(self):
        check = script["check_ios_entitlements"]
        identity = {"application-identifier": f"{TEAM}.{IPHONE}", "com.apple.developer.team-identifier": TEAM}
        check({**identity, ASSOCIATED_DOMAINS: [PLAID_DOMAIN]}, TEAM, IPHONE, False, plaid_domain=PLAID_DOMAIN)
        with self.assertRaisesRegex(SystemExit, "exactly the approved Plaid Associated Domain"):
            check(identity, TEAM, IPHONE, False, plaid_domain=PLAID_DOMAIN)
        for domains in ([], [PLAID_DOMAIN, PLAID_DOMAIN], [PLAID_DOMAIN, "applinks:other.example.com"],
                        ["applinks:*.example.com"], ["*"], [PLAID_DOMAIN + "?mode=developer"], PLAID_DOMAIN):
            with self.subTest(domains=domains), self.assertRaisesRegex(SystemExit, "exactly the approved Plaid Associated Domain"):
                check({**identity, ASSOCIATED_DOMAINS: domains}, TEAM, IPHONE, False, plaid_domain=PLAID_DOMAIN)
        for identifier in (IPHONE, f"{IPHONE}.widgets"):
            with self.subTest(identifier=identifier), self.assertRaisesRegex(SystemExit, "Unexpected Associated Domains"):
                check({**identity, "application-identifier": f"{TEAM}.{identifier}", ASSOCIATED_DOMAINS: [PLAID_DOMAIN]},
                      TEAM, identifier, False)

    def test_ios_plaid_provisioning_profile_must_authorize_the_signed_domain(self):
        check = script["check_profile"]
        certificate = b"test-distribution-certificate"
        profile = ios_profile()
        with self.assertRaisesRegex(SystemExit, "must authorize the approved Plaid Associated Domain"):
            check(profile, TEAM, IPHONE, False, certificate, plaid_domain=PLAID_DOMAIN)
        for domains in ([PLAID_DOMAIN], ["*"], [PLAID_DOMAIN, "applinks:other.example.com"]):
            with self.subTest(domains=domains):
                authorized = {**profile, "Entitlements": {**profile["Entitlements"], ASSOCIATED_DOMAINS: domains}}
                check(authorized, TEAM, IPHONE, False, certificate, plaid_domain=PLAID_DOMAIN)
        for domains in ([], [None, PLAID_DOMAIN], ["applinks:other.example.com"], ["applinks:*.example.com"], "*"):
            with self.subTest(domains=domains), self.assertRaisesRegex(SystemExit, "must authorize the approved Plaid Associated Domain"):
                unauthorized = {**profile, "Entitlements": {**profile["Entitlements"], ASSOCIATED_DOMAINS: domains}}
                check(unauthorized, TEAM, IPHONE, False, certificate, plaid_domain=PLAID_DOMAIN)
        for identifier in (IPHONE, f"{IPHONE}.widgets"):
            with self.subTest(identifier=identifier), self.assertRaisesRegex(SystemExit, "Unexpected Associated Domains"):
                disabled = ios_profile(identifier)
                disabled["Entitlements"][ASSOCIATED_DOMAINS] = ["*"]
                check(disabled, TEAM, identifier, False, certificate)

    def test_ios_app_checks_plaid_configuration_and_passes_expected_domain_only_to_main_product(self):
        check = script["check_ios_app"]
        with TemporaryDirectory() as directory:
            app = Path(directory) / "Mintea.app"
            widget = app / "PlugIns" / "MinteaWidget.appex"
            widget.mkdir(parents=True)
            constants = app / "EXConstants.bundle"
            constants.mkdir()
            config = constants / "app.config"
            (app / "main.jsbundle").write_bytes(b"fixture")
            manifest = app / PRIVACY_MANIFEST
            write_ios_sdk_manifests(app)
            manifest.write_bytes(plistlib.dumps(ios_privacy_manifest(reasons=[PRIVACY_API_ENTRY])))
            link = {"associatedDomain": PLAID_DOMAIN, "redirectUri": PLAID_REDIRECT}
            plaid_config = {"ios": {"associatedDomains": [PLAID_DOMAIN]}, "extra": {"plaidIosLink": PLAID_REDIRECT}}
            config.write_text(json.dumps({**plaid_config, "scheme": APP["scheme"]}))
            calls = []
            env = {"PATH": os.environ.get("PATH", os.defpath), "MINTEA_IOS_TEAM_ID": TEAM}
            with patch.dict(os.environ, env, clear=True), patch.dict(check.__globals__, {
                "expected_ios_plaid_link": lambda team: link,
                "IOS_IMAGE_LICENSE_DIGESTS": write_ios_acknowledgements(app),
                "check_ios_product": lambda *args, **kwargs: calls.append((args, kwargs)),
                "check_bundle": lambda *_: None,
            }):
                check(app, BUILD, "fixture-url", "fixture-key")
                self.assertEqual(calls, [
                    ((app, IPHONE, BUILD, TEAM), {"plaid_domain": PLAID_DOMAIN, "wallet_picker": False}),
                    ((widget, f"{IPHONE}.widgets", BUILD, TEAM), {"widget": True}),
                ])
                calls.clear()
                with patch.dict(os.environ, {"MINTEA_WALLET_PICKER": "1"}):
                    check(app, BUILD, "fixture-url", "fixture-key")
                self.assertEqual(calls, [
                    ((app, IPHONE, BUILD, TEAM), {"plaid_domain": PLAID_DOMAIN, "wallet_picker": True}),
                    ((widget, f"{IPHONE}.widgets", BUILD, TEAM), {"widget": True}),
                ])
                with patch.dict(os.environ, {"MINTEA_WALLET_PICKER": "true"}), self.assertRaisesRegex(SystemExit, "0 or 1"):
                    check(app, BUILD, "fixture-url", "fixture-key")
                for callback in ({}, {"scheme": "other"}, {"scheme": None}):
                    config.write_text(json.dumps({**plaid_config, **callback}))
                    with self.subTest(callback=callback), self.assertRaisesRegex(SystemExit, "embedded Expo callback scheme"):
                        check(app, BUILD, "fixture-url", "fixture-key")
                config.write_text(json.dumps({"scheme": APP["scheme"]}))
                with self.assertRaisesRegex(SystemExit, "approved iOS Plaid callback"):
                    check(app, BUILD, "fixture-url", "fixture-key")
                config.write_text(json.dumps({**plaid_config, "scheme": APP["scheme"]}))
                manifest.unlink()
                with self.assertRaisesRegex(SystemExit, "main iOS app bundle must contain its own PrivacyInfo"):
                    check(app, BUILD, "fixture-url", "fixture-key")

    def test_ios_app_requires_device_id_only_for_verified_push_configuration(self):
        check = script["check_ios_app"]
        with TemporaryDirectory() as directory:
            app = Path(directory) / "Mintea.app"
            (app / "PlugIns" / "MinteaWidget.appex").mkdir(parents=True)
            constants = app / "EXConstants.bundle"
            constants.mkdir()
            config = constants / "app.config"
            (app / "main.jsbundle").write_bytes(b"fixture")
            manifest = app / PRIVACY_MANIFEST
            write_ios_sdk_manifests(app)
            off = ios_privacy_manifest(reasons=[PRIVACY_API_ENTRY])
            on = ios_privacy_manifest(push=True, reasons=[PRIVACY_API_ENTRY])
            device_ids = [entry for entry in on["NSPrivacyCollectedDataTypes"]
                          if entry["NSPrivacyCollectedDataType"] == "NSPrivacyCollectedDataTypeDeviceID"]
            self.assertEqual(len(device_ids), 1)
            self.assertNotIn(device_ids[0], off["NSPrivacyCollectedDataTypes"])
            base_env = {"PATH": os.environ.get("PATH", os.defpath), "MINTEA_IOS_TEAM_ID": TEAM}
            push_env = {**base_env, "EXPO_PUBLIC_MINTEA_NATIVE_PUSH": "true", "EXPO_PUBLIC_MINTEA_PUSH_PROJECT_ID": PUSH_PROJECT}
            push_config = {"nativePushProjectId": PUSH_PROJECT, "eas": {"projectId": PUSH_PROJECT}}
            with patch.dict(check.__globals__, {"IOS_IMAGE_LICENSE_DIGESTS": write_ios_acknowledgements(app),
                                                "check_ios_product": lambda *args, **kwargs: None,
                                                "check_bundle": lambda *_: None}):
                for enabled, extra, env in ((False, {}, base_env), (True, push_config, push_env)):
                    config.write_text(json.dumps({"scheme": APP["scheme"], "extra": extra}))
                    with self.subTest(enabled=enabled), patch.dict(os.environ, env, clear=True):
                        matching, other = (on, off) if enabled else (off, on)
                        manifest.write_bytes(plistlib.dumps(matching))
                        check(app, BUILD, "fixture-url", "fixture-key")
                        manifest.write_bytes(plistlib.dumps(other))
                        with self.assertRaisesRegex(SystemExit, "main iOS privacy manifest collected data declarations"):
                            check(app, BUILD, "fixture-url", "fixture-key")

    def test_ios_info_requires_supported_xcode_and_device_sdk_for_app_and_widget(self):
        check = script["check_ios_info"]
        for widget in (False, True):
            bundle_info = ios_info(f"{IPHONE}.widgets" if widget else IPHONE, widget=widget)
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
        profile = ios_profile()
        entitlements = profile["Entitlements"]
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
