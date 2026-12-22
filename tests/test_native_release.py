from io import StringIO
from pathlib import Path
import runpy
import unittest


script = runpy.run_path(str(Path(__file__).resolve().parents[1] / "scripts" / "check-native-projects.py"))
check_release = script["check_android_release"]


def manifest(extra="", flags="", camera=True, network=True, backup="false"):
    capture = '<uses-permission android:name="android.permission.CAMERA"/>' if camera else ""
    connectivity = '<uses-permission android:name="android.permission.ACCESS_NETWORK_STATE"/>' if network else ""
    return StringIO(
        '<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="com.mintea.app">'
        f'<application android:allowBackup="{backup}" {flags}/>'
        f'{capture}{connectivity}{extra}</manifest>'
    )


class TestAndroidRelease(unittest.TestCase):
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
            "ACCESS_WIFI_STATE", "READ_EXTERNAL_STORAGE", "WRITE_EXTERNAL_STORAGE", "RECORD_AUDIO",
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
