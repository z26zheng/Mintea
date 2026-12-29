"""Check Expo projects after prebuild, or a decoded release APK manifest."""

import argparse
import json
import os
import plistlib
import re
import subprocess
from pathlib import Path
from xml.etree import ElementTree
from xml.parsers.expat import ExpatError


APP = Path(__file__).resolve().parents[1] / "apps" / "mintea"
ANDROID = "{http://schemas.android.com/apk/res/android}"
TOOLS = "{http://schemas.android.com/tools}"
APP_NAME = "Mintea"
FINANCEKIT_ENTITLEMENT = "com.apple.developer.financekit"
WALLET_PICKER_ENTITLEMENT = f"{FINANCEKIT_ENTITLEMENT}.transaction-picker"
WALLET_PICKER_MARKER = "MinteaWalletPickerEnabled"
# The Android photo picker grants access to just the chosen receipt. Expo's
# screenshot listener can add gallery permissions even when no listener is used.
# Connection changes use ConnectivityManager. The optional network library
# method for reading Wi-Fi details is not part of the Mintea client.
BLOCKED_PERMISSIONS = (
    "ACCESS_WIFI_STATE", "MANAGE_EXTERNAL_STORAGE", "READ_EXTERNAL_STORAGE", "WRITE_EXTERNAL_STORAGE",
    "READ_MEDIA_AUDIO", "READ_MEDIA_IMAGES", "READ_MEDIA_VIDEO", "READ_MEDIA_VISUAL_USER_SELECTED",
    "READ_BASIC_PHONE_STATE", "RECORD_AUDIO", "SYSTEM_ALERT_WINDOW",
)
SHORTCUTS = {"add-transaction": "Add transaction", "activity": "Activity", "bills": "Bills"}


def require(condition, explanation):
    if not condition:
        raise SystemExit(f"Native project check failed. {explanation}")


def check_ios_display_name(info):
    require(
        info.get("CFBundleDisplayName") == APP_NAME
        and info.get("CFBundleName") in {APP_NAME, "$(PRODUCT_NAME)"},
        "Use Mintea as the iOS app display name and bundle name.",
    )


def check_ios_application_scene(info, delegate):
    scenes = info.get("UIApplicationSceneManifest", {}).get("UISceneConfigurations", {})
    sessions = scenes.get("UIWindowSceneSessionRoleApplication", [])
    require(
        any(item.get("UISceneDelegateClassName") == "EXExpoAppSceneDelegate" for item in sessions)
        and "ExpoReactNativeFactoryProvider" in delegate,
        "iOS 27 requires a scene delegate and a React Native factory. Check Expo scene support.",
    )
    require(
        re.search(r"\.\s*startReactNative\s*\(", delegate) is None,
        "Start React Native through the Expo scene delegate.",
    )


def expected_wallet_picker(env):
    switch = env.get("MINTEA_WALLET_PICKER") or "0"
    require(switch in {"0", "1"}, "Set MINTEA_WALLET_PICKER to 0 or 1.")
    return switch == "1"


def check_ios_wallet_picker_marker(info, enabled):
    if enabled:
        require(info.get(WALLET_PICKER_MARKER) is True, "Set the main iOS app's Wallet picker marker to Boolean true.")
    else:
        require(WALLET_PICKER_MARKER not in info, "Remove the Wallet picker marker from this iOS target.")
    require("NSFinancialDataUsageDescription" not in info, "Remove the direct FinanceKit usage description.")


# Use the OpenStep project parser installed by Expo. plutil's OpenStep conversion
# is unavailable on the Linux prebuild check, and a text search cannot bind a file to a target.
IOS_ENTITLEMENT_CONFIGURATIONS = r"""
const [file, workspace] = process.argv.slice(1);
const xcode = require(require.resolve('xcode', { paths: [workspace] }));
const project = xcode.project(file).parseSync();
const objects = project.hash.project.objects;
const unquote = value => typeof value === 'string' ? value.replace(/^"(.*)"$/, '$1') : value;
const configs = id => objects.XCConfigurationList[id].buildConfigurations.map(
  reference => objects.XCBuildConfiguration[typeof reference === 'string' ? reference : reference.value],
);
const settings = ({ buildSettings }) => {
  const entries = Object.entries(buildSettings).map(([key, value]) => [unquote(key), value]);
  if (entries.some(([key]) => key.startsWith('CODE_SIGN_ENTITLEMENTS['))) {
    throw new Error('Conditional signing paths are unexpected in the generated project');
  }
  return unquote(entries.find(([key]) => key === 'CODE_SIGN_ENTITLEMENTS')?.[1]) ?? null;
};
const inherited = new Map(configs(project.getFirstProject().firstProject.buildConfigurationList).map(
  config => [unquote(config.name), settings(config)],
));
const effective = config => {
  const path = settings(config);
  const selected = path === null || path === '$(inherited)' ? inherited.get(unquote(config.name)) : path;
  return selected === '' ? null : selected ?? null;
};
const targets = Object.values(objects.PBXNativeTarget).filter(target => target?.isa === 'PBXNativeTarget');
process.stdout.write(JSON.stringify(targets.map(target => ({
  name: unquote(target.name),
  product: unquote(target.productType),
  entitlements: configs(target.buildConfigurationList).map(effective),
}))));
"""


def ios_entitlement_configurations(ios):
    try:
        result = subprocess.run(
            ["node", "-e", IOS_ENTITLEMENT_CONFIGURATIONS, str(ios / "Mintea.xcodeproj/project.pbxproj"), str(ios.parent)],
            check=True, capture_output=True, text=True, timeout=15,
        )
        return json.loads(result.stdout)
    except (OSError, subprocess.SubprocessError, ValueError):
        raise SystemExit("Native project check failed. Could not inspect generated iOS entitlement settings.") from None


def check_ios_wallet_picker_entitlements(ios, enabled):
    targets = ios_entitlement_configurations(ios)
    require(isinstance(targets, list) and all(isinstance(target, dict) for target in targets),
            "Could not identify generated iOS targets for Wallet picker verification.")
    main_targets = [target for target in targets if target.get("name") == "Mintea"
                    and target.get("product") == "com.apple.product-type.application"]
    require(len(main_targets) == 1, "Expected one main Mintea iOS target for Wallet picker verification.")
    for target in targets:
        expected = enabled and target is main_targets[0]
        configurations = target.get("entitlements")
        require(isinstance(configurations, list) and configurations,
                "Expected iOS signing configurations for Wallet picker verification.")
        for path in configurations:
            entitlements = {}
            if path is not None:
                require(isinstance(path, str) and "$" not in path and "\0" not in path and "\\" not in path,
                        "Use a concrete generated iOS entitlements file path.")
                relative = Path(path)
                file = (ios / relative).resolve()
                require(not relative.is_absolute() and file.is_relative_to(ios.resolve())
                        and file.suffix == ".entitlements" and file.is_file(),
                        "Use an existing entitlements file inside the generated iOS project.")
                try:
                    with file.open("rb") as source:
                        entitlements = plistlib.load(source)
                except (OSError, ValueError, ExpatError, plistlib.InvalidFileException):
                    raise SystemExit("Native project check failed. Could not read generated iOS entitlements.") from None
                require(isinstance(entitlements, dict), "Expected a generated iOS entitlements dictionary.")
            financekit = {key for key in entitlements
                          if key == FINANCEKIT_ENTITLEMENT or key.startswith(FINANCEKIT_ENTITLEMENT + ".")}
            require(financekit <= {WALLET_PICKER_ENTITLEMENT}, "Remove unexpected FinanceKit capabilities from the iOS target.")
            if expected:
                require(entitlements.get(WALLET_PICKER_ENTITLEMENT) is True,
                        "Set the main iOS app's Wallet picker entitlement to Boolean true in every configuration.")
            else:
                require(WALLET_PICKER_ENTITLEMENT not in entitlements, "Remove the Wallet picker entitlement from this iOS target.")


def check_ios(*, wallet_picker=False):
    project = APP / "ios" / "Mintea"
    with (project / "Info.plist").open("rb") as source:
        info = plistlib.load(source)
    delegate = (project / "AppDelegate.swift").read_text()
    check_ios_display_name(info)
    check_ios_application_scene(info, delegate)
    check_ios_wallet_picker_marker(info, wallet_picker)
    require(
        any("mintea" in item.get("CFBundleURLSchemes", []) for item in info.get("CFBundleURLTypes", [])),
        "The mintea URL scheme is missing on iOS.",
    )
    shortcuts = info.get("UIApplicationShortcutItems", [])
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
    check_ios_wallet_picker_marker(info, False)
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


def check_android_launcher(source, application):
    require(
        application is not None
        and application.get(ANDROID + "icon") == "@mipmap/ic_launcher"
        and application.get(ANDROID + "roundIcon") == "@mipmap/ic_launcher_round",
        "Declare both Mintea launcher icon references.",
    )
    resources = source / "res"
    color = ElementTree.parse(resources / "values/colors.xml").find("color[@name='iconBackground']")
    require(color is not None and (color.text or "").upper() == "#0E5C4A", "Keep the Mintea green launcher background.")

    for api in (26, 33):
        expected = [
            ("background", "@color/iconBackground"),
            ("foreground", "@drawable/ic_launcher_foreground"),
        ]
        if api == 33:
            expected.append(("monochrome", "@drawable/ic_launcher_monochrome"))
        for icon in ("ic_launcher", "ic_launcher_round"):
            path = resources / f"mipmap-anydpi-v{api}" / f"{icon}.xml"
            require(path.is_file(), f"Generate {path.parent.name}/{path.name}.")
            drawable = ElementTree.parse(path).getroot()
            require(
                drawable.tag == "adaptive-icon"
                and [(layer.tag, layer.get(ANDROID + "drawable")) for layer in drawable] == expected,
                f"Use the Mintea adaptive layers for {path.parent.name}/{path.name}.",
            )

    for name, edge_colors in (
        ("foreground", ["#FFFFFF", "#BFF6E3"]),
        ("monochrome", ["#FFFFFF", "#FFFFFF"]),
    ):
        path = resources / "drawable" / f"ic_launcher_{name}.xml"
        require(path.is_file(), f"Generate the Mintea {name} vector.")
        vector = ElementTree.parse(path).getroot()
        require(
            vector.tag == "vector"
            and all(vector.get(ANDROID + dimension) == "108dp" for dimension in ("width", "height"))
            and all(vector.get(ANDROID + dimension) == "108" for dimension in ("viewportWidth", "viewportHeight"))
            and [child.tag for child in vector] == ["group"],
            f"Use a transparent 108dp canvas for the {name} vector.",
        )
        group = vector[0]
        require(
            [child.tag for child in group] == ["path", "path"]
            and all(node.get(ANDROID + "pathData") and node.get(ANDROID + "fillColor") == "#00000000" for node in group)
            and [node.get(ANDROID + "strokeColor") for node in group] == edge_colors,
            f"Draw only the Mintea monogram and leaf in the {name} vector.",
        )

def check_android_display_name(source, application):
    label = ANDROID + "label"
    resource = "@string/app_name"
    allowed_labels = {APP_NAME, resource}
    app_label = application.get(label)
    require(app_label in allowed_labels, "Use Mintea as the Android application label.")

    def qualified_name(name):
        # Match the namespace used by the Android project and the AAB check.
        if not name:
            return None
        if name.startswith("."):
            return "com.mintea.app" + name
        return name if "." in name else "com.mintea.app." + name

    activities = application.findall("activity")
    launcher_labels = {app_label}
    for component in activities + application.findall("activity-alias"):
        for intent in component.findall("intent-filter"):
            if (intent.find(f"action[@{ANDROID}name='android.intent.action.MAIN']") is not None
                    and intent.find(f"category[@{ANDROID}name='android.intent.category.LAUNCHER']") is not None):
                # An alias can override its target's label. An unlabeled
                # alias inherits the target even if only the alias launches.
                if component.tag == "activity-alias" and label not in component.attrib:
                    target = qualified_name(component.get(ANDROID + "targetActivity"))
                    matches = [activity for activity in activities
                               if qualified_name(activity.get(ANDROID + "name")) == target]
                    require(target and len(matches) == 1, "Resolve one target activity for the Android launcher alias.")
                    component_label = matches[0].get(label, app_label)
                else:
                    component_label = component.get(label, app_label)
                launcher_labels.update((component_label, intent.get(label, component_label)))
    require(launcher_labels <= allowed_labels, "Use Mintea for the Android launcher label.")
    if resource not in launcher_labels:
        return

    default_names = 0
    for path in (source / "res").glob("values*/*.xml"):
        values = ElementTree.parse(path)
        names = values.findall("string[@name='app_name']") + values.findall("item[@name='app_name'][@type='string']")
        for entry in names:
            require("".join(entry.itertext()) == APP_NAME,
                    "Use Mintea for Android's app_name string in every configuration.")
            if path.parent.name == "values":
                default_names += 1
    require(default_names == 1, "Define one default Android app_name string for Mintea.")


def check_android_camera_features(manifest, *, merged=False):
    features = manifest.findall("uses-feature")
    for name in ("android.hardware.camera", "android.hardware.camera.autofocus", "android.hardware.camera.any"):
        entries = [entry for entry in features if entry.get(ANDROID + "name") == name]
        require(len(entries) == 1 and entries[0].get(ANDROID + "required") == "false",
                f"Declare {name} optional so Mintea works without camera hardware.")
        # The Android merger consumes tools:node before packaging the AAB.
        if not merged:
            require(entries[0].get(TOOLS + "node") == "replace",
                    f"Replace any library declaration of {name} in the generated Android project.")
    for feature in features:
        name = feature.get(ANDROID + "name", "")
        if name.startswith("android.hardware.camera."):
            require(feature.get(ANDROID + "required") == "false", f"Do not require {name} for Android installation.")


def check_android():
    source = APP / "android/app/src/main"
    gradle = (APP / "android/app/build.gradle").read_text()
    require(
        "tasks.withType(com.facebook.react.tasks.BundleHermesCTask).configureEach {\n"
        "    outputs.upToDateWhen { false }\n}" in gradle,
        "Recheck the Expo client settings when rebuilding a previously bundled Android app.",
    )
    manifest = ElementTree.parse(source / "AndroidManifest.xml")
    application = manifest.find("application")
    check_android_camera_features(manifest.getroot())
    activity = (source / "java/com/mintea/app/MainActivity.kt").read_text()
    require(
        activity.count("setRecentsScreenshotEnabled(false)") == 1
        and "if (android.os.Build.VERSION.SDK_INT >= 33) setRecentsScreenshotEnabled(false)" in activity,
        "Suppress Android 13+ Recents snapshots during launch, sign-in and normal use.",
    )
    require(
        all(callback in activity for callback in (
            "override fun onUserLeaveHint()", "override fun onPause()", "override fun onResume()",
            "override fun onWindowFocusChanged(", "override fun onTopResumedActivityChanged(",
        ))
        and "WindowInspector.getGlobalWindowViews()" in activity
        and 0 <= activity.find("it.setBounds(0, 0, root.width, root.height)") < activity.find("root.overlay.add(it)")
        and "root.overlay.remove(it)" in activity and "root.invalidate()" in activity
        and "FLAG_SECURE" not in activity,
        "Cover the live Android Recents task and its dialogs without disabling foreground screenshots.",
    )
    require(
        application is not None and application.get(ANDROID + "allowBackup") == "false",
        "Disable Android app backup for financial data.",
    )
    require(
        any(item.get(ANDROID + "scheme") == "mintea" for item in manifest.findall(".//intent-filter/data")),
        "The mintea URL scheme is missing on Android.",
    )
    check_android_display_name(source, application)
    check_android_launcher(source, application)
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
    check_android_camera_features(root, merged=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--release-manifest", type=Path, help="XML produced by apkanalyzer manifest print")
    mode.add_argument("--android-launcher", type=Path, help="Android app/src/main directory to check only launcher icons")
    args = parser.parse_args()
    if args.android_launcher:
        manifest = ElementTree.parse(args.android_launcher / "AndroidManifest.xml")
        check_android_launcher(args.android_launcher, manifest.find("application"))
        print("Checked the Android adaptive launcher and themed icon resources.")
    elif args.release_manifest:
        check_android_release(args.release_manifest)
        print("Checked backup, debugging, network and media permissions in the Android release manifest.")
    else:
        wallet_picker = expected_wallet_picker(os.environ)
        check_ios(wallet_picker=wallet_picker)
        check_ios_widget()
        check_ios_wallet_picker_entitlements(APP / "ios", wallet_picker)
        check_android()
        print("Checked generated Mintea display names, scene startup, deep links, Home Screen shortcuts, widgets, launcher icons, privacy settings and permissions.")
