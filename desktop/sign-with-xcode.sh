#!/usr/bin/env bash
# Signs, notarizes and packs a Mac app built by `npm run package` with Xcode's cloud-managed
# Developer ID certificate (roadmap DIST.1). For a team whose Developer ID private key isn't on this
# Mac: Xcode signs with the certificate Apple keeps, through the Apple account signed in to Xcode
# (it must be the team's Account Holder, or an Admin the Account Holder allowed to use cloud-managed
# Developer ID certificates). With a Developer ID certificate in the keychain, use
# MAC_SIGN_IDENTITY with `npm run package` instead (README "Run and build").
#
#   DEVELOPMENT_TEAM=ABCDE12345 \
#   APPLE_API_KEY=~/.appstoreconnect/private_keys/AuthKey_XXXX.p8 APPLE_API_KEY_ID=XXXX APPLE_API_ISSUER=<uuid> \
#   desktop/sign-with-xcode.sh "<build dir>/Angel Mail-darwin-universal/Angel Mail.app" [out dir]
#
# Steps: an ad-hoc signature with the hardened runtime and Electron's entitlements (inside out),
# the app wrapped in an .xcarchive, `xcodebuild -exportArchive` with method developer-id (Xcode
# re-signs everything, keeping the entitlements), notarization of the app, stapling, a .dmg with an
# Applications link, notarization and stapling of the .dmg. Nothing secret is printed.
set -euo pipefail

APP_IN="${1:?the .app built by npm run package}"
OUT="${2:-$HOME/SterlingMail/build/mac-signed}"
here="$(cd "$(dirname "$0")" && pwd)"
TEAM="${DEVELOPMENT_TEAM:-}"
if [[ -z "$TEAM" && -f "$here/../ios/Local.xcconfig" ]]; then
  TEAM="$(grep -E '^DEVELOPMENT_TEAM' "$here/../ios/Local.xcconfig" | sed 's/.*= *//' | tr -d ' ')"
fi
[[ -n "$TEAM" ]] || { echo "Set DEVELOPMENT_TEAM (your Apple team id)." >&2; exit 2; }
: "${APPLE_API_KEY:?path to the App Store Connect .p8}" "${APPLE_API_KEY_ID:?}" "${APPLE_API_ISSUER:?}"

NAME="$(basename "$APP_IN" .app)"
INFO="$APP_IN/Contents/Info.plist"
BUNDLE_ID="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$INFO")"
VERSION="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$INFO")"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/sign-xcode.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT
mkdir -p "$OUT"

# 1. Ad-hoc signature with the hardened runtime and the entitlements Electron needs.
cat > "$WORK/entitlements.plist" <<'EOF'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>com.apple.security.cs.allow-jit</key><true/>
<key>com.apple.security.cs.allow-unsigned-executable-memory</key><true/>
<key>com.apple.security.cs.disable-library-validation</key><true/>
</dict></plist>
EOF
APP="$WORK/stage/$NAME.app"
mkdir -p "$WORK/stage"
ditto "$APP_IN" "$APP"
sign() { codesign --force --options runtime --timestamp=none --entitlements "$WORK/entitlements.plist" -s - "$1" >/dev/null 2>&1 || { echo "ad-hoc signing failed: $1" >&2; exit 1; }; }
while IFS= read -r -d '' f; do sign "$f"; done < <(find "$APP/Contents/Frameworks" \( -name '*.dylib' -o -name '*.node' \) -print0)
for f in "$APP/Contents/Frameworks/Electron Framework.framework/Versions/A/Helpers/"* "$APP/Contents/Frameworks/Squirrel.framework/Versions/A/Resources/ShipIt"; do [[ -f "$f" ]] && sign "$f"; done
for f in "$APP/Contents/Frameworks/"*.framework "$APP/Contents/Frameworks/"*.app; do sign "$f"; done
sign "$APP"
codesign --verify --deep --strict "$APP"

# 2. Wrap it as an Xcode archive and export it for Developer ID: Xcode signs with the team's certificate.
ARCHIVE="$WORK/$NAME.xcarchive"
mkdir -p "$ARCHIVE/Products/Applications"
ditto "$APP" "$ARCHIVE/Products/Applications/$NAME.app"
cat > "$ARCHIVE/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>ApplicationProperties</key><dict>
  <key>ApplicationPath</key><string>Applications/$NAME.app</string>
  <key>CFBundleIdentifier</key><string>$BUNDLE_ID</string>
  <key>CFBundleShortVersionString</key><string>$VERSION</string>
  <key>CFBundleVersion</key><string>$VERSION</string>
  <key>SigningIdentity</key><string>-</string>
  <key>Team</key><string>$TEAM</string>
</dict>
<key>ArchiveVersion</key><integer>2</integer>
<key>CreationDate</key><date>$(date -u +%Y-%m-%dT%H:%M:%SZ)</date>
<key>Name</key><string>$NAME</string>
<key>SchemeName</key><string>$NAME</string>
</dict></plist>
EOF
cat > "$WORK/export.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>method</key><string>developer-id</string>
<key>teamID</key><string>$TEAM</string>
<key>signingStyle</key><string>automatic</string>
<key>destination</key><string>export</string>
</dict></plist>
EOF
xcodebuild -exportArchive -archivePath "$ARCHIVE" -exportOptionsPlist "$WORK/export.plist" -exportPath "$WORK/export" -allowProvisioningUpdates >"$WORK/export.log" 2>&1 || { tail -20 "$WORK/export.log" >&2; exit 1; }
SIGNED="$WORK/export/$NAME.app"
codesign --verify --deep --strict "$SIGNED"

# 3. Notarize and staple the app.
notarize() { xcrun notarytool submit "$1" --key "$APPLE_API_KEY" --key-id "$APPLE_API_KEY_ID" --issuer "$APPLE_API_ISSUER" --wait --timeout 30m | grep -E 'status:' | tail -1; }
ditto -c -k --keepParent "$SIGNED" "$WORK/app.zip"
notarize "$WORK/app.zip" | grep -q Accepted || { echo "notarization of the app wasn't accepted" >&2; exit 1; }
xcrun stapler staple "$SIGNED" >/dev/null
spctl -a -t exec "$SIGNED"

# 4. The .dmg, notarized and stapled too.
STEM="${NAME// /-}-$VERSION"
mkdir -p "$WORK/dmg"
ditto "$SIGNED" "$WORK/dmg/$NAME.app"
ln -s /Applications "$WORK/dmg/Applications"
rm -f "$OUT/$STEM.dmg"
hdiutil create -volname "$NAME" -srcfolder "$WORK/dmg" -ov -format UDZO "$OUT/$STEM.dmg" >/dev/null
notarize "$OUT/$STEM.dmg" | grep -q Accepted || { echo "notarization of the .dmg wasn't accepted" >&2; exit 1; }
xcrun stapler staple "$OUT/$STEM.dmg" >/dev/null
ditto "$SIGNED" "$OUT/$NAME.app"
echo "$OUT/$STEM.dmg"
shasum -a 256 "$OUT/$STEM.dmg"
