"""Check Expo projects after prebuild, or a decoded release APK manifest."""

import argparse
import plistlib
from pathlib import Path
from xml.etree import ElementTree


APP = Path(__file__).resolve().parents[1] / "apps" / "mintea"
ANDROID = "{http://schemas.android.com/apk/res/android}"
TOOLS = "{http://schemas.android.com/tools}"
# The Android photo picker grants access to just the chosen receipt. Expo's
# screenshot listener can add gallery permissions even when no listener is used.
# Connection changes use ConnectivityManager. The optional network library
# method for reading Wi-Fi details is not part of the Mintea client.
BLOCKED_PERMISSIONS = (
    "ACCESS_WIFI_STATE",
    "READ_EXTERNAL_STORAGE", "WRITE_EXTERNAL_STORAGE", "READ_MEDIA_IMAGES",
    "READ_MEDIA_VIDEO", "RECORD_AUDIO", "SYSTEM_ALERT_WINDOW",
)
SHORTCUTS = {"add-transaction": "Add transaction", "activity": "Activity", "bills": "Bills"}


def require(condition, explanation):
    if not condition:
        raise SystemExit(f"Native project check failed. {explanation}")


def check_ios():
    project = APP / "ios" / "Mintea"
    with (project / "Info.plist").open("rb") as source:
        info = plistlib.load(source)
    scenes = info.get("UIApplicationSceneManifest", {}).get("UISceneConfigurations", {})
    sessions = scenes.get("UIWindowSceneSessionRoleApplication", [])
    require(
        any(item.get("UISceneDelegateClassName") == "EXExpoAppSceneDelegate" for item in sessions)
        and "ExpoReactNativeFactoryProvider" in (project / "AppDelegate.swift").read_text(),
        "iOS 27 requires a scene delegate and a React Native factory. Check Expo scene support.",
    )
    require(
        any("mintea" in item.get("CFBundleURLSchemes", []) for item in info.get("CFBundleURLTypes", [])),
        "The mintea URL scheme is missing on iOS.",
    )
    shortcuts = info.get("UIApplicationShortcutItems", [])
    delegate = (project / "AppDelegate.swift").read_text()
    expected = {"mintea.home." + key: title for key, title in SHORTCUTS.items()}
    require(
        len(shortcuts) == len(expected) and {
            item.get("UIApplicationShortcutItemType"): item.get("UIApplicationShortcutItemTitle")
            for item in shortcuts
        } == expected,
        "Check iOS Home Screen shortcut labels and types.",
    )
    require(
        "performActionFor shortcutItem: UIApplicationShortcutItem" in delegate
        and all(f'case "mintea.home.{key}": action = "{key}"' in delegate for key in SHORTCUTS)
        and "mintea://quick-action/" in delegate,
        "AppDelegate must forward each iOS Home Screen action.",
    )
    for purpose in ("FaceID", "PhotoLibrary", "Camera"):
        require(info.get(f"NS{purpose}UsageDescription", "").strip(), f"Missing iOS {purpose} purpose.")
    require("NSMicrophoneUsageDescription" not in info, "Receipts do not use a microphone.")
    transport = info.get("NSAppTransportSecurity", {})
    require(not transport.get("NSAllowsArbitraryLoads"), "Keep iOS transport security enabled.")


def check_ios_widget():
    widget = APP / "ios/MinteaWidgets"
    with (widget / "Info.plist").open("rb") as source:
        info = plistlib.load(source)
    source = (widget / "MinteaWidget.swift").read_text()
    project = (APP / "ios/Mintea.xcodeproj/project.pbxproj").read_text()
    require(
        info.get("NSExtension", {}).get("NSExtensionPointIdentifier") == "com.apple.widgetkit-extension"
        and "MinteaWidgets.appex in Embed App Extensions" in project
        and "com.mintea.app.widgets" in project
        and (widget / "MinteaWidgetMark.png").is_file()
        and all(f'"mintea://quick-action/{key}"' in source for key in SHORTCUTS),
        "Embed the Mintea WidgetKit extension with its mark and launcher URLs.",
    )


def check_android_widget(application):
    source = APP / "android/app/src/main"
    targets = [entry for entry in application.findall("receiver")
               if entry.get(ANDROID + "name") == "com.mintea.app.MinteaHomeWidget"]
    require(
        len(targets) == 1 and targets[0].get(ANDROID + "exported") == "false"
        and any(item.get(ANDROID + "name") == "android.appwidget.action.APPWIDGET_UPDATE"
                for item in targets[0].findall("intent-filter/action"))
        and any(item.get(ANDROID + "name") == "android.appwidget.provider"
                and item.get(ANDROID + "resource") == "@xml/mintea_widget_info"
                for item in targets[0].findall("meta-data")),
        "Register a single non-exported Android widget receiver.",
    )
    info = ElementTree.parse(source / "res/xml/mintea_widget_info.xml").getroot()
    layout = ElementTree.parse(source / "res/layout/mintea_home_widget.xml")
    ids = {view.get(ANDROID + "id") for view in layout.iter()}
    receiver = (source / "java/com/mintea/app/MinteaHomeWidget.java").read_text()
    require(
        info.get(ANDROID + "initialLayout") == "@layout/mintea_home_widget"
        and info.get(ANDROID + "updatePeriodMillis") == "0"
        and "PendingIntent.FLAG_IMMUTABLE" in receiver
        and "com.mintea.app.MainActivity" in receiver,
        "Use a static Android widget with immutable intents to the signed-in workspace.",
    )
    for key in SHORTCUTS:
        name = "mintea_widget_" + key.replace("-", "_")
        require(
            "@+id/" + name in ids and f'R.id.{name}, "mintea://quick-action/{key}"' in receiver,
            f"Connect the Android widget tile for {key}.",
        )


def check_android_shortcuts(application):
    source = APP / "android/app/src/main"
    package = "com.mintea.app"
    target = package + ".MinteaHomeShortcutActivity"
    activities = {entry.get(ANDROID + "name"): entry for entry in application.findall("activity")}
    launcher = activities.get(".MainActivity")
    require(
        launcher is not None
        and any(item.get(ANDROID + "name") == "android.intent.category.LAUNCHER"
                for item in launcher.findall("intent-filter/category"))
        and any(item.get(ANDROID + "name") == "android.app.shortcuts"
                and item.get(ANDROID + "resource") == "@xml/mintea_shortcuts"
                for item in launcher.findall("meta-data")),
        "Declare the shortcut resource on the Android launcher activity.",
    )
    require(
        target in activities
        and activities[target].get(ANDROID + "exported") == "true"
        and activities[target].get(ANDROID + "excludeFromRecents") == "true"
        and activities[target].get(ANDROID + "taskAffinity") == package + ".home.shortcuts",
        "Keep the Android shortcut activity separate from the active Mintea task.",
    )
    forwarder = (source / "java/com/mintea/app/MinteaHomeShortcutActivity.java").read_text()
    require(f'"{package}.MainActivity"' in forwarder, "Forward shortcuts to the main activity.")
    labels = {
        entry.get("name"): entry.text
        for entry in ElementTree.parse(source / "res/values/mintea_shortcut_labels.xml").findall("string")
    }
    shortcuts = ElementTree.parse(source / "res/xml/mintea_shortcuts.xml").findall("shortcut")
    require(
        sorted(entry.get(ANDROID + "shortcutId", "") for entry in shortcuts) == sorted(SHORTCUTS),
        "Check Android launcher shortcut IDs.",
    )
    for entry in shortcuts:
        key = entry.get(ANDROID + "shortcutId")
        intent = entry.find("intent")
        url = "mintea://quick-action/" + key
        name = "mintea_shortcut_" + key.replace("-", "_")
        require(
            entry.get(ANDROID + "enabled") == "true"
            and entry.get(ANDROID + "shortcutShortLabel") == "@string/" + name
            and labels.get(name) == SHORTCUTS[key]
            and entry.get(ANDROID + "icon") == "@drawable/" + name
            and ElementTree.parse(source / f"res/drawable/{name}.xml").getroot().tag == "vector"
            and intent is not None
            and intent.get(ANDROID + "targetPackage") == package
            and intent.get(ANDROID + "targetClass") == target
            and intent.get(ANDROID + "action") == "android.intent.action.VIEW"
            and intent.get(ANDROID + "data") == url
            and f'"{url}".equals(url)' in forwarder,
            f"Check Android shortcut resources and target for {key}.",
        )


def check_android():
    manifest = ElementTree.parse(APP / "android/app/src/main/AndroidManifest.xml")
    application = manifest.find("application")
    activity = (APP / "android/app/src/main/java/com/mintea/app/MainActivity.kt").read_text()
    require(
        activity.count("setRecentsScreenshotEnabled(false)") == 1
        and "if (android.os.Build.VERSION.SDK_INT >= 33) setRecentsScreenshotEnabled(false)" in activity,
        "Suppress Android 13+ Recents snapshots during launch, sign-in and normal use.",
    )
    require(
        application is not None and application.get(ANDROID + "allowBackup") == "false",
        "Disable Android app backup for financial data.",
    )
    require(
        any(item.get(ANDROID + "scheme") == "mintea" for item in manifest.findall(".//intent-filter/data")),
        "The mintea URL scheme is missing on Android.",
    )
    check_android_shortcuts(application)
    check_android_widget(application)
    blocked = {
        entry.get(ANDROID + "name") for entry in manifest.findall("uses-permission")
        if entry.get(TOOLS + "node") == "remove"
    }
    # The app manifest must remove permissions even when requested by a dependency.
    for name in BLOCKED_PERMISSIONS:
        require("android.permission." + name in blocked, f"Android must remove {name} from the merged manifest.")


def check_android_release(path):
    root = ElementTree.parse(path).getroot()
    require(root.get("package") == "com.mintea.app", "Expected the Mintea Android release manifest.")
    application = root.find("application")
    require(application is not None and application.get(ANDROID + "allowBackup") == "false",
            "Disable Android app backup in the packaged application.")
    for flag in ("debuggable", "usesCleartextTraffic"):
        require(application.get(ANDROID + flag, "false") == "false", f"Do not enable {flag} for release.")
    permissions = {
        entry.get(ANDROID + "name") for entry in root
        if entry.tag in ("uses-permission", "uses-permission-sdk-23", "uses-permission-sdk-m")
    }
    for name in BLOCKED_PERMISSIONS:
        require("android.permission." + name not in permissions,
                f"Remove {name} from the packaged application.")
    require("android.permission.ACCESS_NETWORK_STATE" in permissions,
            "Keep network status available for reconnect checks.")
    require("android.permission.CAMERA" in permissions, "Keep receipt capture available in the packaged application.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--release-manifest", type=Path, help="XML produced by apkanalyzer manifest print")
    args = parser.parse_args()
    if args.release_manifest:
        check_android_release(args.release_manifest)
        print("Checked backup, debugging, network and media permissions in the Android release manifest.")
    else:
        check_ios()
        check_ios_widget()
        check_android()
        print("Expo generated scene startup, deep links, Home Screen shortcuts and widgets, platform privacy settings and permission exclusions.")
