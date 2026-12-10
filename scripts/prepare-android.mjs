#!/usr/bin/env node
/**
 * Deterministically patches the generated Tauri v2 Android project (`src-tauri/gen/android`)
 * after `tauri android init` so M1/M2/M3 permissions, `singleTask` launch mode, and
 * Android Share Sheet (`ACTION_SEND` / `ACTION_SEND_MULTIPLE`) intent filters are always
 * applied cleanly without committing bloated `src-tauri/gen/android` files to git.
 *
 * Usage:
 *   node scripts/prepare-android.mjs
 *   node scripts/prepare-android.mjs --self-test
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const DEFAULT_MANIFEST_PATH = path.join(
  REPO_ROOT,
  "src-tauri",
  "gen",
  "android",
  "app",
  "src",
  "main",
  "AndroidManifest.xml"
);

const REQUIRED_PERMISSIONS = [
  "android.permission.INTERNET",
  "android.permission.ACCESS_NETWORK_STATE",
  "android.permission.ACCESS_WIFI_STATE",
  "android.permission.CHANGE_WIFI_MULTICAST_STATE",
  "android.permission.CAMERA",
  "android.permission.USE_BIOMETRIC",
];

const CAMERA_FEATURE_TAG =
  '    <uses-feature android:name="android.hardware.camera" android:required="false" />';

// The barcode plugin declares camera.any with required defaulting to true.
// tools:replace keeps sideload installs working on phones and avoids a merger conflict.
const CAMERA_ANY_FEATURE_TAG =
  '    <uses-feature android:name="android.hardware.camera.any" android:required="false" tools:replace="android:required" />';

function hasExactAndroidName(xml, name) {
  const escaped = name.replace(/[.]/g, "\\.");
  return new RegExp(`android:name="${escaped}"(?![\\w.])`).test(xml);
}

function ensureToolsNamespace(xml) {
  if (xml.includes("xmlns:tools=")) return xml;
  return xml.replace(
    /<manifest\b([^>]*)>/,
    `<manifest$1 xmlns:tools="http://schemas.android.com/tools">`
  );
}

const SHARE_START_MARKER = "<!-- OPENBOX_SHARE_INTENT_FILTERS_START -->";
const SHARE_END_MARKER = "<!-- OPENBOX_SHARE_INTENT_FILTERS_END -->";

const SHARE_INTENT_FILTERS_BLOCK = `            ${SHARE_START_MARKER}
            <intent-filter>
                <action android:name="android.intent.action.SEND" />
                <category android:name="android.intent.category.DEFAULT" />
                <data android:mimeType="text/plain" />
            </intent-filter>
            <intent-filter>
                <action android:name="android.intent.action.SEND" />
                <category android:name="android.intent.category.DEFAULT" />
                <data android:mimeType="image/*" />
            </intent-filter>
            <intent-filter>
                <action android:name="android.intent.action.SEND" />
                <category android:name="android.intent.category.DEFAULT" />
                <data android:mimeType="*/*" />
            </intent-filter>
            <intent-filter>
                <action android:name="android.intent.action.SEND_MULTIPLE" />
                <category android:name="android.intent.category.DEFAULT" />
                <data android:mimeType="image/*" />
            </intent-filter>
            <intent-filter>
                <action android:name="android.intent.action.SEND_MULTIPLE" />
                <category android:name="android.intent.category.DEFAULT" />
                <data android:mimeType="*/*" />
            </intent-filter>
            ${SHARE_END_MARKER}`;

export function patchAndroidManifest(rawXml) {
  let xml = ensureToolsNamespace(rawXml);

  const cameraAnyRe =
    /<uses-feature\b[^>]*android:name="android\.hardware\.camera\.any"[^>]*\/?>/;
  const hadCameraAny = cameraAnyRe.test(xml);
  if (hadCameraAny) {
    xml = xml.replace(cameraAnyRe, CAMERA_ANY_FEATURE_TAG.trim());
  }

  // 1. Ensure all required <uses-permission> tags exist before <application
  const missingPermTags = REQUIRED_PERMISSIONS.filter(
    (perm) => !xml.includes(`android:name="${perm}"`)
  ).map((perm) => `    <uses-permission android:name="${perm}" />`);

  if (!hasExactAndroidName(xml, "android.hardware.camera")) {
    missingPermTags.push(CAMERA_FEATURE_TAG);
  }
  if (!hadCameraAny) {
    missingPermTags.push(CAMERA_ANY_FEATURE_TAG);
  }

  if (missingPermTags.length > 0) {
    const appIdx = xml.indexOf("<application");
    if (appIdx === -1) {
      throw new Error("AndroidManifest.xml is missing <application> tag");
    }
    const insertion = `${missingPermTags.join("\n")}\n\n    `;
    xml = xml.slice(0, appIdx) + insertion + xml.slice(appIdx);
  }

  // 2. Ensure MainActivity uses android:launchMode="singleTask" for hot-start onNewIntent
  const activityRegex = /<activity\b[^>]*android:name="[^"]*MainActivity"[^>]*>/s;
  const activityMatch = xml.match(activityRegex);
  if (!activityMatch) {
    throw new Error("AndroidManifest.xml is missing MainActivity <activity> declaration");
  }
  const originalTag = activityMatch[0];
  let updatedTag;
  if (/android:launchMode="[^"]*"/.test(originalTag)) {
    updatedTag = originalTag.replace(
      /android:launchMode="[^"]*"/,
      'android:launchMode="singleTask"'
    );
  } else {
    updatedTag = originalTag.replace(
      />$/,
      '\n            android:launchMode="singleTask">'
    );
  }
  xml = xml.replace(originalTag, updatedTag);

  // 3. Inject or refresh Share Sheet intent filters inside MainActivity
  const markerBlockRegex = new RegExp(
    `[ \\t]*${SHARE_START_MARKER}[\\s\\S]*?${SHARE_END_MARKER}`,
    "m"
  );
  if (markerBlockRegex.test(xml)) {
    xml = xml.replace(markerBlockRegex, SHARE_INTENT_FILTERS_BLOCK);
  } else {
    const updatedTagIndex = xml.indexOf(updatedTag);
    const closingActivityIdx = xml.indexOf("</activity>", updatedTagIndex);
    if (closingActivityIdx === -1) {
      throw new Error("AndroidManifest.xml is missing closing </activity> for MainActivity");
    }
    xml =
      xml.slice(0, closingActivityIdx) +
      `\n${SHARE_INTENT_FILTERS_BLOCK}\n        ` +
      xml.slice(closingActivityIdx);
  }

  return xml;
}

function runSelfTest() {
  const sample = `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <uses-permission android:name="android.permission.INTERNET" />

    <application
        android:icon="@mipmap/ic_launcher"
        android:label="@string/app_name"
        android:usesCleartextTraffic="\${usesCleartextTraffic}">
        <activity
            android:configChanges="orientation|keyboardHidden|keyboard|screenSize|locale|smallestScreenSize|screenLayout|uiMode"
            android:launchMode="singleTop"
            android:name=".MainActivity"
            android:exported="true">
            <intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>
        </activity>
    </application>
</manifest>
`;

  const once = patchAndroidManifest(sample);
  const twice = patchAndroidManifest(once);
  if (once !== twice) {
    throw new Error("patchAndroidManifest is not idempotent!");
  }
  for (const perm of REQUIRED_PERMISSIONS) {
    if (!once.includes(`android:name="${perm}"`)) {
      throw new Error(`Missing permission after patch: ${perm}`);
    }
  }
  if (!once.includes('android:launchMode="singleTask"')) {
    throw new Error("MainActivity launchMode was not updated to singleTask");
  }
  if (!once.includes('xmlns:tools="http://schemas.android.com/tools"')) {
    throw new Error("tools namespace was not added");
  }
  if (
    !hasExactAndroidName(once, "android.hardware.camera") ||
    !once.includes('android:name="android.hardware.camera.any"') ||
    !once.includes('android:required="false"') ||
    !once.includes('tools:replace="android:required"')
  ) {
    throw new Error("Camera features were not marked optional");
  }
  if (
    !once.includes("android.intent.action.SEND") ||
    !once.includes("android.intent.action.SEND_MULTIPLE")
  ) {
    throw new Error("Missing Share Sheet intent filters");
  }
  console.log("[prepare-android] self-test passed (idempotent & complete).");
}

function main() {
  if (process.argv.includes("--self-test")) {
    runSelfTest();
    return;
  }

  const manifestArgIdx = process.argv.indexOf("--manifest");
  const manifestPath =
    manifestArgIdx !== -1 && process.argv[manifestArgIdx + 1]
      ? path.resolve(process.argv[manifestArgIdx + 1])
      : DEFAULT_MANIFEST_PATH;

  if (!fs.existsSync(manifestPath)) {
    console.error(
      `[prepare-android] Manifest not found at ${manifestPath}. Run \`pnpm tauri android init\` first.`
    );
    process.exit(1);
  }

  const before = fs.readFileSync(manifestPath, "utf8");
  const after = patchAndroidManifest(before);
  if (after !== before) {
    fs.writeFileSync(manifestPath, after, "utf8");
    console.log(`[prepare-android] Patched ${manifestPath}`);
  } else {
    console.log(`[prepare-android] Already up to date: ${manifestPath}`);
  }
}

main();
