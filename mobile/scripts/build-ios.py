"""Build an unsigned device archive, or sign and export a local IPA (never upload)."""
import argparse
from datetime import datetime, timezone
from hashlib import sha1, sha256
import json
import os
from pathlib import Path
import plistlib
import re
import shutil
import subprocess
import sys
import tempfile
from uuid import UUID

MOBILE = Path(__file__).resolve().parents[1]
NATIVE = MOBILE / "ios/App/App"
PROJECT = MOBILE / "ios/App/App.xcodeproj"
PREVIEW_ID = "com.wemoney.preview"
MODES = ("app-store-connect", "release-testing")
BACKEND = ("WE_IOS_SUPABASE_URL", "WE_IOS_SUPABASE_PUBLISHABLE_KEY", "WE_IOS_AUTH_CONFIRM_URL")


def require(ok, text):
    if not ok:
        raise ValueError(text)


def run(*args, capture=False, env=None):
    return subprocess.run(args, cwd=MOBILE, env=env, check=True, stdout=subprocess.PIPE if capture else None).stdout


def identity_settings(env):
    bundle = env.get("WE_IOS_BUNDLE_ID", "")
    team = env.get("WE_IOS_TEAM_ID", "")
    version = env.get("WE_IOS_VERSION", "")
    build = env.get("WE_IOS_BUILD_NUMBER", "")
    require(bool(re.fullmatch(r"[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+){2,}", bundle))
            and bundle.casefold() != PREVIEW_ID, "Set WE_IOS_BUNDLE_ID to the owner's explicit App ID, not the preview ID.")
    require(bool(re.fullmatch(r"[A-Z0-9]{10}", team)), "Set WE_IOS_TEAM_ID to the 10-character Apple Team ID.")
    require(bool(re.fullmatch(r"[1-9][0-9]*\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)", version)),
            "Set WE_IOS_VERSION to a numeric version such as 1.0.0.")
    require(bool(re.fullmatch(r"[1-9][0-9]{0,3}", build)), "Set WE_IOS_BUILD_NUMBER to a new integer from 1 to 9999.")
    require(all(env.get(name) for name in BACKEND), "Set all three WE_IOS backend variables for the isolated pilot project.")
    require(bool(env.get("WE_IOS_SIGNING_PROFILE")), "Set WE_IOS_SIGNING_PROFILE to the local .mobileprovision file.")
    return bundle, team, version, build


def decode_profile(path):
    require(path.is_file() and path.suffix == ".mobileprovision", "Provide a local .mobileprovision file.")
    return plistlib.loads(run("/usr/bin/security", "cms", "-D", "-i", str(path), capture=True))


def validate_profile(profile, bundle, team, method, now=None):
    now = now or datetime.now(timezone.utc)
    expires = profile.get("ExpirationDate")
    require(isinstance(expires, datetime) and expires.replace(tzinfo=timezone.utc) > now,
            "The provisioning profile is expired or has no expiry.")
    entitlements = profile.get("Entitlements", {})
    prefixes = profile.get("ApplicationIdentifierPrefix", [])
    app_identifier = entitlements.get("application-identifier")
    require(team in profile.get("TeamIdentifier", []) and "iOS" in profile.get("Platform", [])
            and entitlements.get("com.apple.developer.team-identifier") == team
            and any(app_identifier == f"{prefix}.{bundle}" for prefix in prefixes),
            "Profile is not for this exact iOS bundle ID and team (wildcards are not accepted).")
    require(entitlements.get("get-task-allow") is False and not profile.get("ProvisionsAllDevices"),
            "Use an Apple distribution profile, not a development or enterprise profile.")
    devices = profile.get("ProvisionedDevices", [])
    require((method == "release-testing" and isinstance(devices, list) and bool(devices))
            or (method == "app-store-connect" and not devices),
            "Use an Ad Hoc profile with registered devices for release-testing, or an App Store Connect profile for app-store-connect.")
    try:
        profile_uuid = str(UUID(profile["UUID"])).upper()
    except (KeyError, ValueError, TypeError, AttributeError) as error:
        raise ValueError("Invalid provisioning profile UUID.") from error
    certificates = profile.get("DeveloperCertificates", [])
    pins = {sha1(cert).hexdigest().upper() for cert in certificates if isinstance(cert, bytes)}
    require(bool(pins), "The provisioning profile has no distribution certificate.")
    return profile_uuid, app_identifier, pins


def choose_certificate(identities, profile_pins):
    valid = set(re.findall(r'^\s*\d+\)\s+([0-9A-Fa-f]{40})\s+"(?:Apple|iPhone) Distribution:[^"\n]+"\s*$',
                           identities, re.MULTILINE))
    matches = {pin.upper() for pin in valid} & profile_pins
    require(len(matches) == 1, "The Mac keychain must contain the profile's valid Apple Distribution certificate and private key.")
    return next(iter(matches))


def check_installed(profile_path, uuid):
    # Xcode has used two profile stores. No credentials or profiles are copied/installed by this script.
    known = [Path.home() / "Library/Developer/Xcode/UserData/Provisioning Profiles",
             Path.home() / "Library/MobileDevice/Provisioning Profiles"]
    digest = sha256(profile_path.read_bytes()).digest()
    require(any(candidate.is_file() and sha256(candidate.read_bytes()).digest() == digest
                for folder in known for candidate in folder.glob("*.mobileprovision")),
            f"Install the selected profile in Xcode first (profile UUID {uuid}).")


def archive_command(output, settings):
    return ("xcodebuild", "-project", str(PROJECT), "-scheme", "App", "-configuration", "Release",
            "-sdk", "iphoneos", "-destination", "generic/platform=iOS", "-archivePath",
            str(output / "WeMoney.xcarchive"), "-derivedDataPath", str(output / "DerivedData"),
            "ARCHS=arm64", "ONLY_ACTIVE_ARCH=NO", *settings, "archive")


def export_options(method, bundle, team, profile_uuid, certificate):
    return {"method": method, "destination": "export", "signingStyle": "manual", "teamID": team,
            "provisioningProfiles": {bundle: profile_uuid}, "signingCertificate": certificate,
            "manageAppVersionAndBuildNumber": False, "stripSwiftSymbols": True}


def verify_macho(executable):
    require(executable.is_file(), f"Missing executable: {executable.name}")
    arch = run("xcrun", "lipo", "-archs", str(executable), capture=True).decode().split()
    require(arch == ["arm64"], f"Expected arm64 only: {executable.name}")
    build = run("xcrun", "vtool", "-show-build", str(executable), capture=True).decode()
    platforms = re.findall(r"^\s*platform\s+(\S+)\s*$", build, re.MULTILINE)
    require(platforms and all(platform.upper() == "IOS" for platform in platforms),
            f"Expected iOS device Mach-O, not a simulator binary: {executable.name}")


def verify_bundle(app, bundle, *, version=None, build=None, unsigned=False):
    require(app.is_dir(), "App bundle missing.")
    meta = plistlib.loads((app / "Info.plist").read_bytes())
    require(meta.get("CFBundleIdentifier") == bundle and meta.get("CFBundlePackageType") == "APPL"
            and meta.get("DTPlatformName") == "iphoneos" and "iPhoneOS" in meta.get("CFBundleSupportedPlatforms", []),
            "Archive is not the expected iPhoneOS application and Bundle ID.")
    if version:
        require(meta.get("CFBundleShortVersionString") == version and meta.get("CFBundleVersion") == build,
                "Archive version or build number did not match the requested values.")
    config = json.loads((app / "capacitor.config.json").read_text())
    require(config.get("appId") == bundle and (app / "public/index.html").is_file(),
            "Native and packaged Capacitor Bundle IDs differ or web assets are missing.")
    bundled = (app / "public/public-config.js").read_text().strip()
    require((bundled == "export default null;") if unsigned else
            (bundled.startswith("export default {") and "sb_publishable_" in bundled),
            "Archive backend configuration does not match the selected (preview or pilot) mode.")
    main = meta.get("CFBundleExecutable", "")
    require(bool(main) and Path(main).name == main, "Invalid CFBundleExecutable.")
    verify_macho(app / main)
    require(not list((app / "PlugIns").glob("*.appex")), "App extensions need independent signing checks.")
    for framework in (app / "Frameworks").glob("*.framework"):
        verify_macho(framework / framework.stem)
    for library in (app / "Frameworks").glob("*.dylib"):
        verify_macho(library)
    if unsigned:
        require(not (app / "embedded.mobileprovision").exists() and not (app / "_CodeSignature/CodeResources").exists(),
                "The archive is unexpectedly signed or provisioned.")


def find_app(folder):
    apps = list(folder.glob("*.app"))
    require(len(apps) == 1, "Expected exactly one top-level application bundle.")
    return apps[0]


def verify_signed(app, bundle, team, app_identifier, method, uuid, certificate):
    profile = decode_profile(app / "embedded.mobileprovision")
    embedded_uuid, embedded_identifier, pins = validate_profile(profile, bundle, team, method)
    require((embedded_uuid, embedded_identifier) == (uuid, app_identifier) and certificate in pins,
            "Archived application did not embed the requested provisioning profile.")
    run("/usr/bin/codesign", "--verify", "--deep", "--strict", str(app))
    entitlements = plistlib.loads(run("/usr/bin/codesign", "-d", "--entitlements", ":-", str(app), capture=True))
    require(entitlements.get("application-identifier") == app_identifier
            and entitlements.get("com.apple.developer.team-identifier") == team
            and not entitlements.get("get-task-allow"), "Signature entitlements mismatch or allow debugging.")
    with tempfile.TemporaryDirectory(prefix="wemoney-cert-") as directory:
        prefix = str(Path(directory) / "cert-")
        run("/usr/bin/codesign", "-d", "--extract-certificates", prefix, str(app))
        require(sha1(Path(prefix + "0").read_bytes()).hexdigest().upper() == certificate,
                "Archive signature did not use the requested distribution certificate.")


def build_ios(args, env):
    require(sys.platform == "darwin", "Xcode builds and IPA export require macOS.")
    preview = args.command == "unsigned"
    require(args.method is None if preview else args.method in MODES,
            "Choose --method app-store-connect or release-testing for a signed IPA only.")
    output = args.output.resolve()
    require(not output.exists(), "Use a new --output directory; no existing artifacts are overwritten.")
    run("xcodebuild", "-version")
    sdk = run("xcrun", "--sdk", "iphoneos", "--show-sdk-version", capture=True).decode().strip()
    require(sdk.split(".")[0].isdigit() and int(sdk.split(".")[0]) >= 26, "Use Xcode with iOS 26 SDK or newer.")
    if preview:
        bundle, version, build = PREVIEW_ID, None, None
        sync_env = {key: value for key, value in env.items() if not key.startswith("WE_IOS_")}
        settings = ("CODE_SIGNING_ALLOWED=NO", "CODE_SIGNING_REQUIRED=NO")
    else:
        bundle, team, version, build = identity_settings(env)
        profile_path = Path(env["WE_IOS_SIGNING_PROFILE"]).expanduser().resolve()
        uuid, app_identifier, pins = validate_profile(decode_profile(profile_path), bundle, team, args.method)
        check_installed(profile_path, uuid)
        certificate = choose_certificate(run("/usr/bin/security", "find-identity", "-v", "-p", "codesigning",
                                             capture=True).decode(), pins)
        settings = (f"WE_IOS_APP_ID={bundle}", f"WE_IOS_RELEASE_VERSION={version}", f"WE_IOS_RELEASE_BUILD={build}",
                    "WE_IOS_SIGN_STYLE=Manual", f"WE_IOS_SIGN_TEAM={team}",
                    f"WE_IOS_SIGN_PROFILE_UUID={uuid}", f"WE_IOS_SIGN_CERTIFICATE={certificate}")
        sync_env = env
    # npm ci --ignore-scripts is a separate, explicit owner/CI step.
    run("npm", "run", "sync:ios", env=sync_env)
    if not preview:
        # Update only Capacitor's ignored generated native resource, never the tracked preview config.
        generated = NATIVE / "capacitor.config.json"
        config = json.loads(generated.read_text())
        config["appId"] = bundle
        generated.write_text(json.dumps(config, ensure_ascii=False) + "\n")
    output.mkdir(parents=True, mode=0o700, exist_ok=False)
    archive = output / "WeMoney.xcarchive"
    run(*archive_command(output, settings))
    require((archive / "Info.plist").is_file(), "No Xcode archive created.")
    app = find_app(archive / "Products/Applications")
    verify_bundle(app, bundle, version=version, build=build, unsigned=preview)
    if preview:
        print(f"Unsigned arm64 iPhoneOS archive: {archive}")
        return
    verify_signed(app, bundle, team, app_identifier, args.method, uuid, certificate)
    with tempfile.TemporaryDirectory(prefix="wemoney-ipa-") as directory:
        temp = Path(directory)
        options = temp / "ExportOptions.plist"
        options.write_bytes(plistlib.dumps(export_options(args.method, bundle, team, uuid, certificate)))
        run("xcodebuild", "-exportArchive", "-archivePath", str(archive),
            "-exportOptionsPlist", str(options), "-exportPath", str(temp / "export"))
        ipas = list((temp / "export").glob("*.ipa"))
        require(len(ipas) == 1, "Xcode did not export exactly one IPA.")
        run("/usr/bin/ditto", "-x", "-k", str(ipas[0]), str(temp / "verify"))
        exported = find_app(temp / "verify/Payload")
        verify_bundle(exported, bundle, version=version, build=build)
        verify_signed(exported, bundle, team, app_identifier, args.method, uuid, certificate)
        # Deliver only after verifying the exported signature and platform; not a publish action.
        with (output / "WeMoney.ipa").open("xb") as final:
            with ipas[0].open("rb") as source:
                shutil.copyfileobj(source, final)
    print(f"Verified signed export (not uploaded): {output / 'WeMoney.ipa'}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=("unsigned", "signed"))
    parser.add_argument("--output", type=Path, required=True, help="New directory for output (outside the repo recommended).")
    parser.add_argument("--method", choices=MODES, help="Required for signed IPA; always export-only.")
    try:
        build_ios(parser.parse_args(), os.environ.copy())
    except (ValueError, KeyError, OSError, subprocess.CalledProcessError) as error:
        detail = f"{error.cmd[0]} failed with status {error.returncode}." if isinstance(
            error, subprocess.CalledProcessError) else str(error)
        sys.exit(f"iOS build stopped: {detail}")
