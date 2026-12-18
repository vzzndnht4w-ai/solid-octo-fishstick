"""Release gate tests with synthetic metadata; a real AAB is compiled separately."""
from importlib.util import module_from_spec, spec_from_file_location
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import zipfile

spec = spec_from_file_location("build_android", Path(__file__).with_name("build-android.py"))
android = module_from_spec(spec)
spec.loader.exec_module(android)

IDENTITY = ("se.wemoney.synthetic", "7", "1.0.0")
ENV = dict(zip(("WE_ANDROID_APPLICATION_ID", "WE_ANDROID_VERSION_CODE", "WE_ANDROID_VERSION_NAME"), IDENTITY))
BACKEND = {"url": "https://api.example.test", "key": "sb_publishable_sample",
           "confirmationUrl": "https://app.example.test/confirmed"}


class PlayBundle(unittest.TestCase):
    def manifest(self, *, code="7", api="36", debuggable="false", extra=""):
        return f"""<manifest xmlns:android="http://schemas.android.com/apk/res/android"
          package="{IDENTITY[0]}" android:versionCode="{code}" android:versionName="1.0.0">
          <uses-sdk android:minSdkVersion="24" android:targetSdkVersion="{api}" />
          <application android:debuggable="{debuggable}">{extra}</application>
        </manifest>""".encode()

    def fixture(self, path, *, app_id=None, dex=b"example", config=BACKEND, extra=None):
        with zipfile.ZipFile(path, "w") as archive:
            archive.writestr("base/manifest/AndroidManifest.xml", "fixture")
            archive.writestr("base/dex/classes.dex", dex)
            archive.writestr("base/assets/public/public-config.js", f"export default {json.dumps(config)};")
            archive.writestr("base/assets/capacitor.config.json", json.dumps({"appId": app_id or IDENTITY[0]}))
            if extra:
                archive.writestr(extra, b"fixture")

    def test_identity_fails_closed(self):
        self.assertEqual(android.identity(ENV), IDENTITY)
        for settings in [
            {"WE_ANDROID_APPLICATION_ID": ""}, {"WE_ANDROID_APPLICATION_ID": "com.wemoney.preview"},
            {"WE_ANDROID_APPLICATION_ID": "com.example"}, {"WE_ANDROID_APPLICATION_ID": "org.foo.adsdemo"},
            {"WE_ANDROID_APPLICATION_ID": "se.foo.preview.play"}, {"WE_ANDROID_APPLICATION_ID": "se.Foo*"},
            {"WE_ANDROID_VERSION_CODE": "0"}, {"WE_ANDROID_VERSION_CODE": "2100000001"},
            {"WE_ANDROID_VERSION_NAME": ""}, {"WE_ANDROID_VERSION_NAME": "1.0;foo"},
        ]:
            with self.subTest(settings=settings), self.assertRaises(ValueError):
                android.identity({**ENV, **settings})

    def test_public_backend_not_secrets_or_partial(self):
        self.assertEqual(android.backend_config(f"export default {json.dumps(BACKEND)};"), BACKEND)
        self.assertIsNone(android.backend_config("export default null;"))
        for bad in [{**BACKEND, "key": "sb_secret_sample"}, {"url": BACKEND["url"]},
                    {**BACKEND, "url": "http://api.example.test"}, {**BACKEND, "url": "https://localhost"}]:
            with self.subTest(settings=bad), self.assertRaises(ValueError):
                android.backend_config(f"export default {json.dumps(bad)};")

    def test_bundle_rejects_bad_metadata_and_packaged_ads(self):
        with tempfile.TemporaryDirectory() as work:
            path = Path(work) / "sample.aab"
            self.fixture(path)
            with patch.object(android, "run", side_effect=[None, self.manifest()]) as commands:
                self.assertEqual(android.verify_bundle(path, ("java", "-jar", "fixture"), IDENTITY, BACKEND), ())
                self.assertIn("validate", commands.call_args_list[0].args)
            for manifest in [self.manifest(code="8"), self.manifest(api="35"), self.manifest(debuggable="true"),
                             self.manifest(extra='<meta-data android:name="com.google.android.gms.ads.APPLICATION_ID" />')]:
                with patch.object(android, "run", side_effect=[None, manifest]), self.assertRaises(ValueError):
                    android.verify_bundle(path, (), IDENTITY, BACKEND)
            for keywords in [{"dex": b"Lcom/google/android/ump/"}, {"app_id": "com.wemoney.preview"}, {"config": None},
                             {"extra": "base/lib/arm64-v8a/libnative.so"}]:
                self.fixture(path, **keywords)
                with patch.object(android, "run", side_effect=[None, self.manifest()]), self.assertRaises(ValueError):
                    android.verify_bundle(path, (), IDENTITY, BACKEND)
