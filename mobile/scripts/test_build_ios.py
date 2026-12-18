"""Synthetic pipeline tests; no certificate, Apple account, Xcode or network required."""
from datetime import datetime, timedelta, timezone
from hashlib import sha1
from importlib.util import module_from_spec, spec_from_file_location
import json
from pathlib import Path
import plistlib
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import patch

spec = spec_from_file_location("build_ios", Path(__file__).with_name("build-ios.py"))
ios = module_from_spec(spec)
spec.loader.exec_module(ios)

BUNDLE, TEAM = "test.example.wemoney", "ABCD123456"
APP_ID, UUID = f"{TEAM}.{BUNDLE}", "11A11111-2222-4333-8444-555555555555"
CERT = b"synthetic distribution certificate"
PIN = sha1(CERT).hexdigest().upper()


def profile(**options):
    return {"UUID": UUID, "TeamIdentifier": [TEAM], "ApplicationIdentifierPrefix": [TEAM], "Platform": ["iOS"],
            "ExpirationDate": (datetime.now(timezone.utc) + timedelta(days=1)).replace(tzinfo=None),
            "Entitlements": {"application-identifier": APP_ID, "com.apple.developer.team-identifier": TEAM,
                             "get-task-allow": False}, "DeveloperCertificates": [CERT], **options}


def environment(path):
    return {"WE_IOS_TEAM_ID": TEAM, "WE_IOS_BUNDLE_ID": BUNDLE, "WE_IOS_VERSION": "1.0.1",
            "WE_IOS_BUILD_NUMBER": "2", "WE_IOS_SIGNING_PROFILE": str(path),
            "WE_IOS_SUPABASE_URL": "https://api.example.test",
            "WE_IOS_SUPABASE_PUBLISHABLE_KEY": "sb_publishable_fake",
            "WE_IOS_AUTH_CONFIRM_URL": "https://app.example.test/confirmed"}


class Pipeline(unittest.TestCase):
    def test_preflight_has_no_preview_fallback(self):
        env = environment("/tmp/sample.mobileprovision")
        self.assertEqual(ios.identity_settings(env), (BUNDLE, TEAM, "1.0.1", "2"))
        for key in env:
            with self.subTest(key=key), self.assertRaises(ValueError):
                ios.identity_settings({**env, key: ""})
        for invalid in [ios.PREVIEW_ID, ios.PREVIEW_ID.upper(), "com.example.*", "not-a-bundle", "com.example. value"]:
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                ios.identity_settings({**env, "WE_IOS_BUNDLE_ID": invalid})

    def test_profile_requires_matching_ios_identity_and_distribution_method(self):
        self.assertEqual(ios.validate_profile(profile(), BUNDLE, TEAM, "app-store-connect"), (UUID, APP_ID, {PIN}))
        devices = profile(ProvisionedDevices=["device-fixture"])
        self.assertEqual(ios.validate_profile(devices, BUNDLE, TEAM, "release-testing")[0], UUID)
        for settings in [
            {"ProvisionsAllDevices": True}, {"UUID": "not-a-uuid"}, {"Platform": ["macOS"]},
            {"ExpirationDate": datetime(2000, 1, 1)}, {"TeamIdentifier": ["ZZZZ123456"]},
            {"ProvisionedDevices": ["device-fixture"]}, {"DeveloperCertificates": []},
            {"Entitlements": {**profile()["Entitlements"], "application-identifier": TEAM + ".*"}},
            {"Entitlements": {**profile()["Entitlements"], "get-task-allow": True}},
        ]:
            with self.subTest(settings=settings), self.assertRaises(ValueError):
                ios.validate_profile(profile(**settings), BUNDLE, TEAM, "app-store-connect")
        with self.assertRaises(ValueError):
            ios.validate_profile(profile(), BUNDLE, TEAM, "release-testing")
        identities = f'  1) {PIN} "Apple Distribution: Test Team ({TEAM})"\n'
        self.assertEqual(ios.choose_certificate(identities, {PIN}), PIN)
        with self.assertRaises(ValueError):
            ios.choose_certificate(identities.replace("Distribution", "Development"), {PIN})

    def test_arm64_simulator_is_not_accepted(self):
        with TemporaryDirectory() as work:
            exe = Path(work) / "App"
            exe.touch()
            with patch.object(ios, "run", side_effect=[b"arm64", b"  platform IOSSimulator\n"]):
                with self.assertRaisesRegex(ValueError, "simulator"):
                    ios.verify_macho(exe)
            with patch.object(ios, "run", side_effect=[b"x86_64 arm64"]):
                with self.assertRaisesRegex(ValueError, "arm64 only"):
                    ios.verify_macho(exe)
            with patch.object(ios, "run", side_effect=[b"arm64", b"  platform IOS\n"]):
                ios.verify_macho(exe)

    def test_owner_entry_point_exports_only_verified_ipa_and_ci_does_not_sign(self):
        with TemporaryDirectory() as work:
            work = Path(work)
            native = work / "native"
            native.mkdir()
            given = work / "test.mobileprovision"
            given.touch()
            trace = []

            def make_app(parent, bundle, signed):
                app = parent / "App.app"
                (app / "public").mkdir(parents=True)
                info = {"CFBundleIdentifier": bundle, "DTPlatformName": "iphoneos",
                        "CFBundleSupportedPlatforms": ["iPhoneOS"], "CFBundlePackageType": "APPL",
                        "CFBundleExecutable": "App", "CFBundleShortVersionString": "1.0.1", "CFBundleVersion": "2"}
                (app / "Info.plist").write_bytes(plistlib.dumps(info))
                (app / "capacitor.config.json").write_text(json.dumps({"appId": bundle}))
                (app / "public/index.html").touch()
                (app / "public/public-config.js").write_text(
                    'export default {"key":"sb_publishable_fake"};\n' if signed else "export default null;\n")
                (app / "App").touch()
                if signed:
                    (app / "embedded.mobileprovision").touch()

            def fake(*args, capture=False, env=None):
                trace.append(args)
                if args[:2] == ("xcrun", "--sdk"):
                    return b"26.2\n"
                if args[:2] == ("npm", "run"):
                    self.assertTrue(not any(key.startswith("WE_IOS_") for key in env) or env["WE_IOS_BUNDLE_ID"] == BUNDLE)
                    (native / "capacitor.config.json").write_text(json.dumps({"appId": ios.PREVIEW_ID}))
                if args[-1] == "archive":
                    self.assertIn("generic/platform=iOS", args)
                    self.assertIn("iphoneos", args)
                    self.assertIn("ARCHS=arm64", args)
                    archive = Path(args[args.index("-archivePath") + 1])
                    signed = "CODE_SIGNING_ALLOWED=NO" not in args
                    archive.mkdir()
                    (archive / "Info.plist").write_bytes(plistlib.dumps({}))
                    bundle = json.loads((native / "capacitor.config.json").read_text())["appId"]
                    self.assertEqual(bundle, BUNDLE if signed else ios.PREVIEW_ID)
                    make_app(archive / "Products/Applications", bundle, signed)
                if args[:2] == ("xcodebuild", "-exportArchive"):
                    options = plistlib.loads(Path(args[args.index("-exportOptionsPlist") + 1]).read_bytes())
                    self.assertEqual(options["destination"], "export")
                    self.assertEqual(options["method"], "app-store-connect")
                    self.assertEqual(options["provisioningProfiles"], {BUNDLE: UUID})
                    target = Path(args[args.index("-exportPath") + 1])
                    target.mkdir()
                    (target / "App.ipa").write_bytes(b"synthetic test IPA")
                if args[:2] == ("/usr/bin/security", "cms"):
                    return plistlib.dumps(profile())
                if args[:2] == ("/usr/bin/security", "find-identity"):
                    return f'1) {PIN} "Apple Distribution: Test Team ({TEAM})"'.encode()
                if args[:2] == ("xcrun", "lipo"):
                    return b"arm64"
                if args[:2] == ("xcrun", "vtool"):
                    return b"  platform IOS\n"
                if args[:3] == ("/usr/bin/codesign", "-d", "--entitlements"):
                    return plistlib.dumps(profile()["Entitlements"])
                if args[:3] == ("/usr/bin/codesign", "-d", "--extract-certificates"):
                    Path(args[3] + "0").write_bytes(CERT)
                if args[0] == "/usr/bin/ditto":
                    make_app(Path(args[-1]) / "Payload", BUNDLE, True)

            with patch.object(ios, "NATIVE", native), patch.object(ios, "run", side_effect=fake), \
                 patch.object(ios, "check_installed"), patch.object(ios.sys, "platform", "darwin"):
                preview_out = work / "preview"
                ios.build_ios(SimpleNamespace(command="unsigned", method=None, output=preview_out), environment(given))
                self.assertTrue((preview_out / "WeMoney.xcarchive").is_dir())
                self.assertTrue(all(call[0] not in ("/usr/bin/security", "/usr/bin/codesign") for call in trace))
                self.assertFalse(any("-exportArchive" in call for call in trace))
                signed_out = work / "signed"
                ios.build_ios(SimpleNamespace(command="signed", method="app-store-connect", output=signed_out),
                              environment(given))
                self.assertEqual((signed_out / "WeMoney.ipa").read_bytes(), b"synthetic test IPA")
                self.assertFalse(any("-allowProvisioningUpdates" in call or "upload" in call for call in trace))
                self.assertGreaterEqual(sum("--verify" in call for call in trace), 2)
                with self.assertRaisesRegex(ValueError, "new --output"):
                    ios.build_ios(SimpleNamespace(command="unsigned", method=None, output=preview_out), {})
