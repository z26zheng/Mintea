from io import StringIO
from pathlib import Path
import plistlib
import runpy
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
from xml.etree import ElementTree


script = runpy.run_path(str(Path(__file__).resolve().parents[1] / "scripts" / "check-native-projects.py"))
check_release = script["check_android_release"]


OPTIONAL_CAMERA = "".join(
    f'<uses-feature android:name="android.hardware.camera{suffix}" android:required="false"/>'
    for suffix in ("", ".autofocus", ".any")
)


def manifest(extra="", flags="", camera=True, network=True, backup="false", features=OPTIONAL_CAMERA):
    capture = '<uses-permission android:name="android.permission.CAMERA"/>' if camera else ""
    connectivity = '<uses-permission android:name="android.permission.ACCESS_NETWORK_STATE"/>' if network else ""
    return StringIO(
        '<manifest xmlns:android="http://schemas.android.com/apk/res/android" '
        'xmlns:tools="http://schemas.android.com/tools" package="com.mintea.app">'
        f'<application android:allowBackup="{backup}" {flags}/>'
        f'{capture}{connectivity}{features}{extra}</manifest>'
    )


class TestNativeDisplayNames(unittest.TestCase):
    def test_ios_display_and_bundle_names_are_mintea(self):
        check = script["check_ios_display_name"]
        names = {"CFBundleDisplayName": "Mintea", "CFBundleName": "Mintea"}
        check(names)
        check({**names, "CFBundleName": "$(PRODUCT_NAME)"})
        for key in names:
            with self.subTest(key=key), self.assertRaisesRegex(SystemExit, "iOS app display name"):
                check({**names, key: "mintea"})

    def test_ios_requires_the_scene_delegate_to_start_react_native(self):
        check = script["check_ios_application_scene"]
        info = {"UIApplicationSceneManifest": {"UISceneConfigurations": {
            "UIWindowSceneSessionRoleApplication": [{"UISceneDelegateClassName": "EXExpoAppSceneDelegate"}],
        }}}
        delegate = "class AppDelegate: ExpoAppDelegate, ExpoReactNativeFactoryProvider {}"
        check(info, delegate)
        with self.assertRaisesRegex(SystemExit, "Start React Native through the Expo scene delegate"):
            check(info, delegate + '\n    factory.startReactNative(withModuleName: "main", in: window)')

    def test_launcher_alias_resolves_its_target_before_inheriting_the_application_label(self):
        check = script["check_android_display_name"]
        ns = script["ANDROID"]
        with TemporaryDirectory() as directory:
            source = Path(directory)
            for activity_name, target in ((".Main", "com.mintea.app.Main"), ("com.mintea.app.Main", "Main"),
                                          ("Main", ".Main"), ("com.example.Main", "com.example.Main")):
                with self.subTest(activity=activity_name, target=target):
                    application = ElementTree.Element("application", {ns + "label": "Mintea"})
                    activity = ElementTree.SubElement(application, "activity", {ns + "name": activity_name})
                    alias = ElementTree.SubElement(application, "activity-alias", {
                        ns + "name": ".Shortcut", ns + "targetActivity": target})
                    launcher = ElementTree.SubElement(alias, "intent-filter")
                    ElementTree.SubElement(launcher, "action", {ns + "name": "android.intent.action.MAIN"})
                    ElementTree.SubElement(launcher, "category", {ns + "name": "android.intent.category.LAUNCHER"})
                    check(source, application)
                    activity.set(ns + "label", "Stale")
                    with self.assertRaisesRegex(SystemExit, "launcher label"):
                        check(source, application)
                    alias.set(ns + "label", "Mintea")
                    check(source, application)
                    del alias.attrib[ns + "label"]
                    activity.set(ns + "label", "@string/app_name")
                    with self.assertRaisesRegex(SystemExit, "default Android app_name"):
                        check(source, application)
                    for unknown in ("", ".Absent"):
                        alias.set(ns + "targetActivity", unknown)
                        with self.assertRaisesRegex(SystemExit, "target activity"):
                            check(source, application)
                    alias.set(ns + "targetActivity", target)
                    ElementTree.SubElement(application, "activity", {ns + "name": target})
                    with self.assertRaisesRegex(SystemExit, "target activity"):
                        check(source, application)

    def test_android_resolves_the_application_and_launcher_labels(self):
        check = script["check_android_display_name"]
        ns = script["ANDROID"]
        application = ElementTree.Element("application", {ns + "label": "@string/app_name"})
        activity = ElementTree.SubElement(application, "activity", {ns + "name": ".MainActivity"})
        launcher = ElementTree.SubElement(activity, "intent-filter")
        ElementTree.SubElement(launcher, "action", {ns + "name": "android.intent.action.MAIN"})
        ElementTree.SubElement(launcher, "category", {ns + "name": "android.intent.category.LAUNCHER"})

        with TemporaryDirectory() as directory:
            source = Path(directory)
            default = source / "res/values/strings.xml"
            localized = source / "res/values-fr/strings.xml"
            for path in (default, localized):
                path.parent.mkdir(parents=True)
            default.write_text('<resources><string name="app_name">Mintea</string></resources>')
            localized.write_text('<resources><item type="string" name="app_name">Mintea</item></resources>')
            check(source, application)

            for entry in (activity, launcher):
                entry.set(ns + "label", "Internal Name")
                with self.subTest(entry=entry.tag), self.assertRaisesRegex(SystemExit, "launcher label"):
                    check(source, application)
                del entry.attrib[ns + "label"]

            localized.write_text('<resources><item type="string" name="app_name">mintea</item></resources>')
            with self.assertRaisesRegex(SystemExit, "app_name string in every configuration"):
                check(source, application)
            localized.unlink()
            default.unlink()
            with self.assertRaisesRegex(SystemExit, "default Android app_name"):
                check(source, application)
            application.set(ns + "label", "Mintea")
            check(source, application)
            application.set(ns + "label", "Internal Name")
            with self.assertRaisesRegex(SystemExit, "application label"):
                check(source, application)


class TestNativeWalletPicker(unittest.TestCase):
    marker = "MinteaWalletPickerEnabled"
    entitlement = "com.apple.developer.financekit.transaction-picker"

    def test_opt_in_and_generated_plist_marker_require_exact_values(self):
        switch = script["expected_wallet_picker"]
        self.assertFalse(switch({}))
        self.assertFalse(switch({"MINTEA_WALLET_PICKER": "0"}))
        self.assertTrue(switch({"MINTEA_WALLET_PICKER": "1"}))
        with self.assertRaisesRegex(SystemExit, "0 or 1"):
            switch({"MINTEA_WALLET_PICKER": "true"})

        check = script["check_ios_wallet_picker_marker"]
        check({}, False)
        check({self.marker: True}, True)
        with self.assertRaisesRegex(SystemExit, "Boolean true"):
            check({}, True)
        for value in (True, False, 1, "true"):
            with self.subTest(value=value), self.assertRaisesRegex(SystemExit, "Remove the Wallet picker marker"):
                check({self.marker: value}, False)
        for value in (False, 1, "true"):
            with self.subTest(value=value), self.assertRaisesRegex(SystemExit, "Boolean true"):
                check({self.marker: value}, True)
        with self.assertRaisesRegex(SystemExit, "direct FinanceKit usage description"):
            check({self.marker: True, "NSFinancialDataUsageDescription": "Fixture"}, True)

    def test_picker_entitlements_are_main_only_in_every_generated_configuration(self):
        check = script["check_ios_wallet_picker_entitlements"]
        with TemporaryDirectory() as directory:
            ios = Path(directory)
            files = [ios / name for name in ("MainDebug.entitlements", "MainRelease.entitlements", "Widget.entitlements")]
            debug, release, widget = files
            targets = [
                {"name": "Mintea", "product": "com.apple.product-type.application", "entitlements": [debug.name, release.name]},
                {"name": "MinteaWidgets", "product": "com.apple.product-type.app-extension", "entitlements": [widget.name]},
            ]

            def write(path, entitlement=None):
                existing = {"aps-environment": "development", "com.apple.developer.associated-domains": ["applinks:fixture.test"]}
                path.write_bytes(plistlib.dumps({**existing, **(entitlement or {})}))

            with patch.dict(check.__globals__, {"ios_entitlement_configurations": lambda _: targets}):
                for file in files:
                    write(file)
                check(ios, False)
                write(debug, {self.entitlement: True})
                with self.assertRaisesRegex(SystemExit, "Remove the Wallet picker entitlement"):
                    check(ios, False)
                with self.assertRaisesRegex(SystemExit, "every configuration"):
                    check(ios, True)
                for value in (True, False, 1, "true"):
                    write(release, {self.entitlement: value})
                    if value is True:
                        check(ios, True)
                    else:
                        with self.subTest(value=value), self.assertRaisesRegex(SystemExit, "Boolean true"):
                            check(ios, True)
                write(release, {self.entitlement: True})
                write(widget, {self.entitlement: True})
                with self.assertRaisesRegex(SystemExit, "Remove the Wallet picker entitlement"):
                    check(ios, True)
                write(widget)
                for key in ("com.apple.developer.financekit", "com.apple.developer.financekit.extra"):
                    write(release, {self.entitlement: True, key: ["financial-data"]})
                    with self.subTest(key=key), self.assertRaisesRegex(SystemExit, "unexpected FinanceKit capabilities"):
                        check(ios, True)
                # A valid entitlement file elsewhere cannot satisfy the signing configuration.
                write(release, {self.entitlement: True})
                targets[0]["entitlements"] = [debug.name, None]
                with self.assertRaisesRegex(SystemExit, "every configuration"):
                    check(ios, True)
                targets[0]["entitlements"] = [debug.name, "../Outside.entitlements"]
                with self.assertRaisesRegex(SystemExit, "inside the generated iOS project"):
                    check(ios, True)


class TestAndroidRelease(unittest.TestCase):
    def test_generated_manifest_requires_explicitly_optional_camera_features(self):
        check = script["check_android_camera_features"]
        names = ("android.hardware.camera", "android.hardware.camera.autofocus", "android.hardware.camera.any")
        declarations = [f'<uses-feature android:name="{name}" android:required="false" tools:node="replace"/>' for name in names]

        def check_features(features):
            check(ElementTree.parse(manifest(features="".join(features))).getroot())

        check_features(declarations + ['<uses-feature android:name="android.hardware.usb.host"/>'])
        for index, name in enumerate(names):
            entry = declarations[index]
            others = declarations[:index] + declarations[index + 1:]
            with self.subTest(name=name):
                for broken in (
                    others,
                    [*declarations, entry],
                    [*others, entry.replace('required="false"', 'required="true"')],
                    [*others, entry.replace('tools:node="replace"', '')],
                ):
                    with self.assertRaisesRegex(SystemExit, name):
                        check_features(broken)
        with self.assertRaisesRegex(SystemExit, "android.hardware.camera.front"):
            check_features(declarations + ['<uses-feature android:name="android.hardware.camera.front"/>'])

    def test_packaged_camera_support_does_not_restrict_installation(self):
        check_release(manifest())
        for features in (
            "",
            OPTIONAL_CAMERA.replace('required="false"', 'required="true"', 1),
            OPTIONAL_CAMERA + '<uses-feature android:name="android.hardware.camera.front"/>',
            OPTIONAL_CAMERA + '<uses-feature android:name="android.hardware.camera.any" android:required="true"/>',
        ):
            with self.subTest(features=features), self.assertRaisesRegex(SystemExit, "android.hardware.camera"):
                check_release(manifest(features=features))

    def test_camera_and_lock_can_work_without_gallery_access(self):
        check_release(manifest('<uses-permission android:name="android.permission.DETECT_SCREEN_CAPTURE"/>'))
        with self.assertRaisesRegex(SystemExit, "receipt capture"):
            check_release(manifest(camera=False))

    def test_reconnect_works_without_reading_wifi_details(self):
        check_release(manifest())
        with self.assertRaisesRegex(SystemExit, "network status"):
            check_release(manifest(network=False))

    def test_rejects_library_permissions_including_sdk_limited_entries(self):
        for name in (
            "ACCESS_WIFI_STATE", "READ_BASIC_PHONE_STATE", "READ_EXTERNAL_STORAGE", "WRITE_EXTERNAL_STORAGE", "RECORD_AUDIO",
            "READ_MEDIA_IMAGES", "READ_MEDIA_VIDEO", "SYSTEM_ALERT_WINDOW",
        ):
            for key in ("uses-permission", "uses-permission-sdk-23", "uses-permission-sdk-m"):
                with self.subTest(name=name, key=key), self.assertRaisesRegex(SystemExit, name):
                    check_release(manifest(f'<{key} android:name="android.permission.{name}" android:maxSdkVersion="33"/>'))

    def test_rejects_backup_debugging_or_global_cleartext_access(self):
        with self.assertRaisesRegex(SystemExit, "backup"):
            check_release(manifest(backup="true"))
        for name in ("debuggable", "usesCleartextTraffic"):
            with self.subTest(flag=name), self.assertRaisesRegex(SystemExit, name):
                check_release(manifest(flags=f'android:{name}="true"'))
