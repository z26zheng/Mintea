#!/usr/bin/env python3
"""Exercise Mintea's Android labels and Plaid file paths on temporary unsigned AABs."""

import argparse
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
from zipfile import ZipFile

CHECKER = Path(__file__).resolve().parent / "release/VerifyAndroidLabels.java"
PATH_CHECKER = CHECKER.with_name("VerifyPlaidFilePaths.java")
PLAID_CACHE = '<cache-path name="plaid_images" path="plaid-sdk/images/"/>'
PACKAGE = "com.example.minteatest"
LABEL = "@string/app_name"


def run(*parts):
    subprocess.run(parts, check=True, stdout=subprocess.DEVNULL)


def fixture(folder, tools, bundletool, *, app=LABEL, activity=None, alias=None, intent=None, translated="Mintea",
            paths=None, target="plaid_file_paths", override=None):
    def label(value):
        return f' android:label="{value}"' if value is not None else ""

    launcher = f"""
      <intent-filter{label(intent)}>
        <action android:name="android.intent.action.MAIN"/>
        <category android:name="android.intent.category.LAUNCHER"/>
      </intent-filter>"""
    components = f"""
      <activity android:name=".Main" android:exported="true"{label(activity)}>
        {launcher if alias is None else ""}
      </activity>
      <activity android:name=".Help" android:label="Help" android:exported="false"/>"""
    if alias is not None:
        components += f"""
      <activity-alias android:name=".Shortcut" android:targetActivity="{PACKAGE}.Main"
                      android:exported="true"{label(alias or None)}>{launcher}</activity-alias>"""
    if paths is not None:
        provider = "com.plaid.internal.webview.PlaidFileProvider"
        components += f"""
          <provider android:name="{provider}" android:authorities="{PACKAGE}.{provider}"
                    android:exported="false" android:grantUriPermissions="true">
            <meta-data android:name="android.support.FILE_PROVIDER_PATHS" android:resource="@xml/{target}"/>
          </provider>"""
        for directory, name, content in [("xml", "plaid_file_paths", paths), ("xml", "other", PLAID_CACHE),
                                         ("xml-v31", "plaid_file_paths", override)]:
            if content is not None:
                file = folder / "res" / directory / f"{name}.xml"
                file.parent.mkdir(parents=True, exist_ok=True)
                file.write_text(f"<paths>{content}</paths>")
    manifest = folder / "AndroidManifest.xml"
    manifest.write_text(f"""<manifest xmlns:android="http://schemas.android.com/apk/res/android"
        package="{PACKAGE}" android:versionCode="1" android:versionName="1.0">
      <uses-sdk android:minSdkVersion="26" android:targetSdkVersion="36"/>
      <application android:hasCode="false"{label(app)}>{components}</application>
    </manifest>""")
    for directory, name in [("values", "Mintea"), ("values-fr", translated)]:
        file = folder / "res" / directory / "strings.xml"
        file.parent.mkdir(parents=True)
        file.write_text(f'<resources><string name="app_name">{name}</string>'
                        '<string name="alias_name">@string/app_name</string></resources>')
    aapt, android = tools
    run(aapt, "compile", "--dir", folder / "res", "-o", folder / "compiled.zip")
    run(aapt, "link", "--proto-format", "-I", android, "--manifest", manifest,
        "-o", folder / "resources.apk", folder / "compiled.zip")
    with ZipFile(folder / "resources.apk") as apk, ZipFile(folder / "base.zip", "w") as module:
        module.writestr("manifest/AndroidManifest.xml", apk.read("AndroidManifest.xml"))
        module.writestr("resources.pb", apk.read("resources.pb"))
        for name in apk.namelist():
            if name.startswith("res/"):
                module.writestr(name, apk.read(name))
    bundle = folder / "fixture.aab"
    run("java", "-jar", bundletool, "build-bundle", f"--modules={folder / 'base.zip'}", f"--output={bundle}")
    return bundle


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--sdk", type=Path, required=True)
    parser.add_argument("--bundletool", type=Path, required=True)
    args = parser.parse_args()
    tools = (args.sdk / "build-tools/36.0.0/aapt2", args.sdk / "platforms/android-36/android.jar")
    for file in (*tools, args.bundletool):
        if not file.is_file():
            parser.error(f"Required Android build input missing: {file}")
    cases = [
        ("resource and inherited launcher", True, {}),
        ("literal and nested resource", True, dict(app="Mintea", activity="@string/alias_name")),
        ("alias inherits activity", True, dict(activity=LABEL, alias="")),
        ("alias replaces a non-launcher name", True, dict(activity="Help", alias=LABEL)),
        ("application", False, dict(app="Stale", activity=LABEL)),
        ("translated resource", False, dict(translated="Stale")),
        ("launcher", False, dict(activity="Stale")),
        ("alias target", False, dict(activity="Stale", alias="")),
        ("alias", False, dict(alias="Stale")),
        ("intent filter", False, dict(intent="Stale")),
    ]
    for name, valid, options in cases:
        with TemporaryDirectory(prefix="mintea-label-") as directory:
            bundle = fixture(Path(directory), tools, args.bundletool, **options)
            result = subprocess.run(["java", "--class-path", args.bundletool, CHECKER, bundle, PACKAGE, "Mintea"],
                                    stderr=subprocess.PIPE, text=True)
            if result.returncode != (0 if valid else 1) or (not valid and "Mintea application" not in result.stderr):
                raise SystemExit(f"Unexpected Android label result for {name}. {result.stderr}")
            print(f"Verified {name}")

    for name, valid, options in [
        ("image cache", True, dict(paths=PLAID_CACHE)),
        ("missing provider", False, {}),
        ("different resource", False, dict(paths=PLAID_CACHE, target="other")),
        ("broader cache", False, dict(paths=PLAID_CACHE.replace("plaid-sdk/images/", "."))),
        ("alternate directory", False, dict(paths=PLAID_CACHE.replace("cache-path", "files-path"))),
        ("additional directory", False, dict(paths=PLAID_CACHE + '<files-path name="other" path="."/>')),
        ("platform override", False, dict(paths=PLAID_CACHE, override=PLAID_CACHE.replace("plaid-sdk/images/", "."))),
    ]:
        with TemporaryDirectory(prefix="mintea-paths-") as directory:
            bundle = fixture(Path(directory), tools, args.bundletool, **options)
            result = subprocess.run(["java", "--class-path", args.bundletool, PATH_CHECKER, bundle, PACKAGE],
                                    stderr=subprocess.PIPE, text=True)
            if result.returncode != (0 if valid else 1) or (not valid and "Plaid provider" not in result.stderr):
                raise SystemExit(f"Unexpected Android file path result for {name}. {result.stderr}")
            print(f"Verified Plaid {name}")


if __name__ == "__main__":
    main()
