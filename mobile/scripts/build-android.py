"""Build and validate a Play AAB. Signed exports stay local; there is no upload."""
import argparse
import base64
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import shutil
import subprocess as sp
import sys
import tempfile
from urllib.parse import urlparse
import xml.etree.ElementTree as ET
import zipfile

MOBILE = Path(__file__).resolve().parents[1]
ROOT = MOBILE.parent
ANDROID = MOBILE / "android"
ASSETS = ANDROID / "app/src/main/assets"
AAB = ANDROID / "app/build/outputs/bundle/release/app-release.aab"
NS = "{http://schemas.android.com/apk/res/android}"
PREVIEW = ("com.wemoney.preview", "1", "0.1.0")
BUNDLETOOL_VERSION = "1.18.3"
BUNDLETOOL_SHA256 = "a099cfa1543f55593bc2ed16a70a7c67fe54b1747bb7301f37fdfd6d91028e29"
BACKEND = ("WE_IOS_SUPABASE_URL", "WE_IOS_SUPABASE_PUBLISHABLE_KEY", "WE_IOS_AUTH_CONFIRM_URL")
STORE = "WE_ANDROID_UPLOAD_KEYSTORE"
ALIAS = "WE_ANDROID_UPLOAD_ALIAS"
STORE_PASSWORD = "WE_ANDROID_UPLOAD_STORE_PASSWORD"
KEY_PASSWORD = "WE_ANDROID_UPLOAD_KEY_PASSWORD"
ADS_MARKERS = ("com.google.android.gms.ads", "com.google.android.ump",
               "com.google.android.gms.permission.AD_ID", "ca-app-pub-3940256099942544")
CONFIG_KEYS = {"url", "key", "confirmationUrl"}


def require(ok, message):
    if not ok:
        raise ValueError(message)


def run(*args, cwd=MOBILE, env=None, capture=False, clean_log=False):
    return sp.run(args, cwd=cwd, env=env, check=True, stdout=sp.PIPE if capture else None,
                  stderr=sp.PIPE if clean_log else None).stdout


def identity(env):
    app_id = env.get("WE_ANDROID_APPLICATION_ID", "")
    code = env.get("WE_ANDROID_VERSION_CODE", "")
    name = env.get("WE_ANDROID_VERSION_NAME", "")
    require(re.fullmatch(r"[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)+", app_id) and
            not app_id.startswith(("com.example.", "org.example.")) and
            app_id not in ("com.example", "org.example") and not {"preview", "adsdemo"}.intersection(app_id.split(".")),
            "Set WE_ANDROID_APPLICATION_ID to the owner's permanent Play package, not a preview/sample.")
    require(re.fullmatch(r"[1-9][0-9]{0,9}", code) and int(code) <= 2100000000,
            "Set WE_ANDROID_VERSION_CODE to a new integer from 1 to 2100000000.")
    require(re.fullmatch(r"[0-9]{1,6}\.[0-9]{1,6}\.[0-9]{1,6}", name),
            "Set WE_ANDROID_VERSION_NAME to a numeric version such as 1.0.0.")
    return app_id, code, name


def backend_config(content):
    match = re.fullmatch(r"export default (.+);", content.strip())
    require(match is not None, "Missing or unexpected public-config.js.")
    config = json.loads(match[1])
    if config is not None:
        require(isinstance(config, dict) and set(config) == CONFIG_KEYS, "Invalid public backend configuration.")
        require(re.fullmatch(r"sb_publishable_[\w-]+", config.get("key", "")), "Only a public publishable key is allowed.")
        for item in ("url", "confirmationUrl"):
            uri = urlparse(config.get(item, ""))
            require(uri.scheme == "https" and uri.hostname and not uri.username and not uri.password
                    and not uri.fragment and uri.hostname not in ("localhost", "127.0.0.1", "::1"),
                    "Backend and confirmation links must be external HTTPS.")
    return config


def verify_bundle(bundle, bundle_cli, expected, config):
    run(*bundle_cli, "validate", f"--bundle={bundle}", capture=True)
    manifest = run(*bundle_cli, "dump", "manifest", f"--bundle={bundle}", "--module=base", capture=True)
    root = ET.fromstring(manifest)
    actual = (root.get("package"), root.get(NS+"versionCode"), root.get(NS+"versionName"))
    require(actual == expected, "AAB applicationId, versionCode or versionName did not match the requested release.")
    sdk = root.find("uses-sdk")
    target = sdk.get(NS+"targetSdkVersion", "") if sdk is not None else ""
    require(target.isascii() and target.isdigit() and int(target) >= 36, "Google Play mobile target API must be at least 36.")
    app = root.find("application")
    require(app is not None and app.get(NS+"debuggable", "false") == "false"
            and app.get(NS+"testOnly", "false") == "false", "Debuggable/test-only bundles cannot be exported.")
    manifest_text = manifest.decode()
    require(not any(marker in manifest_text for marker in ADS_MARKERS), "A release bundle contains sample ads, consent SDK or AD_ID.")
    with zipfile.ZipFile(bundle) as archive:
        names = archive.namelist()
        require("base/manifest/AndroidManifest.xml" in names and "base/dex/classes.dex" in names,
                "The archive does not contain a compiled Android base module.")
        require(not any(name.endswith(".so") for name in names),
                "Native libraries appeared: verify 16 KB page support before exporting this release.")
        bundled_capacitor = json.loads(archive.read("base/assets/capacitor.config.json"))
        bundled_web = backend_config(archive.read("base/assets/public/public-config.js").decode())
        require(bundled_capacitor.get("appId") == expected[0] and bundled_web == config,
                "Native App ID or bundled backend does not match the build inputs.")
        for name in names:
            if re.fullmatch(r"base/dex/classes[0-9]*\.dex", name):
                dex = archive.read(name)
                require(not any(marker in dex for marker in (b"Lcom/google/android/gms/ads/", b"Lcom/google/android/ump/",
                                                            b"ca-app-pub-3940256099942544")),
                        "A compiled release class contains the ads demo or its SDK.")
        signed = tuple(name for name in names if re.fullmatch(r"META-INF/[^/]+\.(?:SF|RSA|DSA|EC)", name, re.I))
    print(f"Validated AAB: {actual[0]}, version {actual[2]} ({actual[1]}), target API {target}; no native .so or sample ads.")
    return signed


def verify_signature(bundle, jdk, expected_cert, env):
    verification = run(str(jdk / "jarsigner"), "-J-Duser.language=en", "-J-Duser.country=US",
                       "-verify", str(bundle), env=env, capture=True, clean_log=True).decode()
    require("jar verified." in verification and "unsigned entries" not in verification.lower(),
            "The AAB signature is missing, invalid or does not cover the packaged content.")
    printed = run(str(jdk / "keytool"), "-printcert", "-rfc", "-jarfile", str(bundle),
                  env=env, capture=True, clean_log=True)
    cert = re.search(rb"-----BEGIN CERTIFICATE-----\s*(.*?)\s*-----END CERTIFICATE-----", printed, re.S)
    require(cert and base64.b64decode(cert[1]) == expected_cert,
            "The AAB was not signed by the selected upload certificate.")


def build(args, env):
    signed = args.command == "signed"
    output = args.output.resolve()
    require(not output.exists(), "Use a new --output directory; no existing artifacts are overwritten.")
    bundletool = args.bundletool.resolve()
    require(bundletool.is_file() and sha256(bundletool.read_bytes()).hexdigest() == BUNDLETOOL_SHA256,
            f"Use the official pinned bundletool-all-{BUNDLETOOL_VERSION}.jar (SHA-256 mismatch).")
    require(env.get("JAVA_HOME"), "Set JAVA_HOME to JDK 21.")
    jdk = Path(env["JAVA_HOME"]).resolve() / "bin"
    require(all((jdk / tool).is_file() for tool in ("java", "jar", "jarsigner", "keytool")), "A full JDK 21 is required.")
    sdk = env.get("ANDROID_HOME") or env.get("ANDROID_SDK_ROOT")
    require(sdk and (Path(sdk) / "platforms/android-36/android.jar").is_file() and
            (Path(sdk) / "build-tools/35.0.0/aapt2").is_file(),
            "Install Android SDK Platform 36 and Build Tools 35.0.0 and set ANDROID_HOME.")
    require((MOBILE / "node_modules/@capacitor/android").is_dir(), "Run npm ci --ignore-scripts in mobile first.")
    require(sha256((ANDROID / "gradle/wrapper/gradle-wrapper.jar").read_bytes()).hexdigest() ==
            "7d3a4ac4de1c32b59bc6a4eb8ecb8e612ccd0cf1ae1e99f66902da64df296172", "Gradle wrapper JAR checksum mismatch.")
    java_version = run(str(jdk / "java"), "--version", capture=True).decode()
    require(re.search(r"^openjdk 21(?:[. ]|$)|^java 21(?:[. ]|$)", java_version, re.M), "Use JDK 21.")
    # JAVA_HOME must point to a JDK, and Gradle independently compiles targeting Java 21.
    build_env = {key: value for key, value in env.items() if not key.startswith(("WE_ANDROID_", "ORG_GRADLE_PROJECT_we"))}
    build_env.update(JAVA_HOME=str(jdk.parent), ANDROID_HOME=str(Path(sdk).resolve()))
    settings = ["-PweAdsPreview=false"]
    if signed:
        expected = identity(env)
        require(env.get("WE_ADS_PREVIEW", "false") in ("", "false", "0")
                and env.get("ORG_GRADLE_PROJECT_weAdsPreview", "false") == "false",
                "Sample ads are not supported in a signed AAB.")
        require(all(env.get(name) for name in BACKEND), "Set all three public mobile backend variables before signing.")
        require(all(env.get(name) for name in (STORE, ALIAS, STORE_PASSWORD, KEY_PASSWORD)),
                "Set the local upload keystore, alias and both password variables.")
        keystore = Path(env[STORE]).expanduser().resolve()
        alias = env[ALIAS]
        require(keystore.is_file() and not keystore.is_relative_to(ROOT), "Keep the upload keystore outside the source checkout.")
        require(re.fullmatch(r"[A-Za-z0-9_.-]+", alias) and not alias.startswith("-"), "Invalid upload key alias.")
        certificate = run(str(jdk / "keytool"), "-exportcert", "-keystore", str(keystore),
                          "-storepass:env", STORE_PASSWORD, "-alias", alias, env=env, capture=True, clean_log=True)
        require(bool(certificate), "Could not read the selected upload certificate.")
        settings += [f"-PwePlayApplicationId={expected[0]}", f"-PwePlayVersionCode={expected[1]}",
                     f"-PwePlayVersionName={expected[2]}"]
    else:
        expected = PREVIEW
        for key in BACKEND:
            build_env.pop(key, None)
    if args.offline:
        settings.append("--offline")
    run("npm", "run", "sync:android", env=build_env)
    native = ASSETS / "capacitor.config.json"
    native_config = json.loads(native.read_text())
    native_config["appId"] = expected[0]
    native.write_text(json.dumps(native_config, ensure_ascii=False) + "\n")
    config = backend_config((ASSETS / "public/public-config.js").read_text())
    require((config is not None) == signed, "Signing needs a configured backend; unsigned CI must remain backend-free.")

    run("./gradlew", "--no-daemon", *settings, ":app:bundleRelease", cwd=ANDROID, env=build_env)
    require(AAB.is_file(), "Gradle did not produce app-release.aab.")
    bundle_cli = (str(jdk / "java"), "-jar", str(bundletool))
    require(not verify_bundle(AAB, bundle_cli, expected, config), "Gradle intermediate should be unsigned.")
    with tempfile.TemporaryDirectory(prefix="wemoney-play-") as work:
        source = AAB
        if signed:
            source = Path(work) / "WeMoney-play.aab"
            run(str(jdk / "jarsigner"), "-J-Duser.language=en", "-J-Duser.country=US",
                "-keystore", str(keystore), "-storepass:env", STORE_PASSWORD, "-keypass:env", KEY_PASSWORD,
                "-signedjar", str(source), str(AAB), alias, env=env, capture=True, clean_log=True)
            signs = verify_bundle(source, bundle_cli, expected, config)
            require(sum(name.upper().endswith(".SF") for name in signs) == 1 and len(signs) == 2,
                    "Expected one complete AAB upload signature.")
            verify_signature(source, jdk, certificate, env)
        output.mkdir(parents=True, mode=0o700, exist_ok=False)
        final = output / ("WeMoney-play.aab" if signed else "WeMoney-unsigned.aab")
        with final.open("xb") as dest, source.open("rb") as stream:
            shutil.copyfileobj(stream, dest)
    print(f"Exported {'signed' if signed else 'unsigned'} AAB (not uploaded): {final}")
    print(f"SHA-256: {sha256(final.read_bytes()).hexdigest()}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=("unsigned", "signed"))
    parser.add_argument("--output", type=Path, required=True, help="New local output directory.")
    parser.add_argument("--bundletool", type=Path, required=True, help=f"Official bundletool-all-{BUNDLETOOL_VERSION}.jar.")
    parser.add_argument("--offline", action="store_true", help="Use cached Gradle dependencies only.")
    try:
        build(parser.parse_args(), os.environ.copy())
    except (ValueError, KeyError, OSError, ET.ParseError, zipfile.BadZipFile, sp.CalledProcessError) as error:
        detail = f"{Path(error.cmd[0]).name} failed with status {error.returncode}." if isinstance(
            error, sp.CalledProcessError) else str(error)
        sys.exit(f"Android build stopped: {detail}")
