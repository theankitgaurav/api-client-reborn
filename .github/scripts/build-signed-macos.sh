#!/usr/bin/env bash
set -euo pipefail

mode="${1:?Specify rehearsal or production}"
shift
case "$mode" in
  rehearsal) [[ "$#" == 0 ]] ;;
  production)
    [[ "${GITHUB_EVENT_NAME:-}" == push && "${GITHUB_REF:-}" == refs/tags/v* ]]
    [[ "$#" == 3 && "$1" == build && "$2" == --target && "$3" == "$TARGET" ]]
    : "${TAURI_SIGNING_PRIVATE_KEY:?Set the existing production updater key}"
    ;;
  *) echo "Unknown signing mode" >&2; exit 1 ;;
esac

: "${RUNNER_TEMP:?}" "${TARGET:?}" "${EXPECTED_ARCH:?}"
: "${APPLE_CERTIFICATE:?Set the certificate in the macos-signing environment}"
: "${APPLE_CERTIFICATE_PASSWORD:?Set the certificate password in the macos-signing environment}"
: "${APPLE_SIGNING_IDENTITY:?Set the Developer ID Application identity}"
: "${APPLE_API_KEY:?Set the App Store Connect Team key ID}"
: "${APPLE_API_ISSUER:?Set the App Store Connect issuer ID}"
: "${APPLE_API_PRIVATE_KEY_BASE64:?Set the App Store Connect Team key}"
expected_identity="$(node .github/scripts/validate-release.mjs --normalize-developer-id)"
readonly expected_identity
export APPLE_SIGNING_IDENTITY="$expected_identity"
[[ "$(uname -m)" == "$EXPECTED_ARCH" ]]
umask 077

tmp="$(mktemp -d "$RUNNER_TEMP/acr-notary.XXXXXX")"
mount_dir="$tmp/dmg"
mounted=false
cleanup() {
  # Remove credential files even if the mounted image cannot be ejected.
  rm -f "$tmp/notary.p8" "$tmp/rehearsal-updater.key" "$tmp/rehearsal-updater.key.pub"
  if [[ "$mounted" == true ]]; then
    hdiutil detach "$mount_dir" >&2 || return
  fi
  rm -rf "$tmp"
}
trap cleanup EXIT
export APPLE_API_KEY_PATH="$tmp/notary.p8"
# Decode without printing either form of the secret or keeping it in the workspace.
printf '%s' "$APPLE_API_PRIVATE_KEY_BASE64" | base64 -D > "$APPLE_API_KEY_PATH"
unset APPLE_API_PRIVATE_KEY_BASE64

config="$tmp/signing-tauri.json"
if [[ "$mode" == rehearsal ]]; then
  key="$tmp/rehearsal-updater.key"
  # The rehearsal cannot sign production updates or use the production feed.
  export TAURI_SIGNING_PRIVATE_KEY_PASSWORD=rehearsal-only
  npm run tauri signer generate -- --ci -w "$key" -p "$TAURI_SIGNING_PRIVATE_KEY_PASSWORD" >/dev/null
  export TAURI_SIGNING_PRIVATE_KEY="$(cat "$key")"
  node --input-type=module -e '
    import { readFileSync, writeFileSync } from "node:fs";
    const [key, config] = process.argv.slice(1);
    writeFileSync(config, JSON.stringify({
      bundle: { macOS: { signingIdentity: process.env.APPLE_SIGNING_IDENTITY } },
      plugins: { updater: {
        pubkey: readFileSync(key, "utf8").trim(),
        endpoints: ["https://example.invalid/latest.json"]
      }}
    }));
  ' "$key.pub" "$config"
else
  # Override only the ad-hoc identity in the checked-in config.
  # Keep the production updater public key, endpoint and private key unchanged.
  node --input-type=module -e '
    import { writeFileSync } from "node:fs";
    writeFileSync(process.argv[1], JSON.stringify({
      bundle: { macOS: { signingIdentity: process.env.APPLE_SIGNING_IDENTITY } }
    }));
  ' "$config"
fi
bundle="src-tauri/target/$TARGET/release/bundle"
source .github/scripts/macos-bundle-retry.sh
build_macos_with_retry "$bundle" "$tmp/build.log" --target "$TARGET" --bundles app,dmg --config "$config"
unset APPLE_CERTIFICATE APPLE_CERTIFICATE_PASSWORD TAURI_SIGNING_PRIVATE_KEY TAURI_SIGNING_PRIVATE_KEY_PASSWORD

shopt -s nullglob
images=("$bundle/dmg/"*.dmg)
archives=("$bundle/macos/"*.app.tar.gz)
[[ "${#images[@]}" == 1 && "${#archives[@]}" == 1 ]]
image="${images[0]}"
archive="${archives[0]}"
test -s "$archive.sig"
codesign --verify --strict --verbose=2 "$image"

# Tauri notarizes/staples the app before bundling. Notarize and staple the outer DMG too.
xcrun notarytool submit "$image" --key "$APPLE_API_KEY_PATH" --key-id "$APPLE_API_KEY" \
  --issuer "$APPLE_API_ISSUER" --wait --timeout 60m --output-format json > "$tmp/notary-result.json"
node -e '
  const r = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"));
  if (r.status !== "Accepted") throw Error("DMG notarization: " + r.status + " (submission " + r.id + ")");
' "$tmp/notary-result.json"
xcrun stapler staple "$image"
xcrun stapler validate "$image"

verify_app() {
  local app="$1" arch
  codesign --verify --deep --strict --verbose=2 "$app"
  node .github/scripts/validate-release.mjs --verify-developer-id "$app" "$expected_identity"
  xcrun stapler validate "$app"
  spctl --assess --type execute -vv "$app"
  arch="$(lipo -archs "$app/Contents/MacOS/api_client_reborn")"
  [[ "$arch" == "$EXPECTED_ARCH" ]]
}

mkdir "$mount_dir" "$tmp/update"
hdiutil attach -readonly -nobrowse -mountpoint "$mount_dir" "$image"
mounted=true
verify_app "$mount_dir/API Client Reborn.app"
# This is the archive just built above, not an external input.
tar -xzf "$archive" -C "$tmp/update"
verify_app "$tmp/update/API Client Reborn.app"

{
  printf '### Notarized %s: %s\n\n' "$mode" "$EXPECTED_ARCH"
  shasum -a 256 "$image" "$archive"
} | tee -a "$GITHUB_STEP_SUMMARY"
