# Angel Mail for Mac

An Electron window around the web app (`main.mjs`), with what a browser can't do: sign-in handed back from the system browser through `sterlingmail://` links (the app also claims `angelmail://`, N.1c), downloads straight to ~/Downloads, a window that hides when closed (the red button and Cmd+W keep the page loaded, the Dock icon brings it back at once; Cmd+Q quits), Check for Updates… in the app menu (`update.mjs`, below), being the Mac's default email app (it declares `mailto:`; Settings → Inbox → Email links → Make default, or Mail → Settings → General → Default email reader; a clicked address opens a new email), one-click agent setup (`agents.mjs`) and Draft for me with Claude Code on this Mac (`claude-code.mjs`, copied in from `cli/`). Its own `package.json`; not part of the web build.

## Which server it opens

In this order (`server.mjs`, tested in `test/desktop.test.ts`):

1. `SM_URL` in the environment (`SM_URL=http://localhost:3410 npm start`).
2. `url.txt` beside `main.mjs` when run from source (`npm start`): one line with your server's address. It's git-ignored, so it is yours alone; copy `url.example.txt`. `npm run package` leaves it out, so a build never carries someone's own address; pin a build with `SM_URL` instead.
3. The server chosen in the first-run window, kept in the app's settings (`~/Library/Application Support/sterling-mail-desktop/server.json`): **Use Angel Mail** (the hosted service, `HOSTED_SERVER` in `server.mjs`, https://app.angelmail.io; `SM_HOSTED_URL` replaces it, `off` hides it) or the address of your own server. The window checks either by asking the server's `/api/health`; **Angel Mail → Change Server Address…** asks again.
4. Run from source with none of these: the local dev server, `http://localhost:3400`.

A build without `SM_URL` (the public download, the ones CI makes) opens the first-run window.

## Run and build

```bash
cd desktop
npm ci
npm start                 # from source
npm run package           # .app, .dmg and .zip (release.mjs)
```

`npm run package` writes `Angel Mail-darwin-<arch>/Angel Mail.app`, `Angel-Mail-<version>-<arch>.dmg` and `.zip` to `~/SterlingMail/build` (that folder's `release-notes.md` says whether it was signed). Settings, all optional:

| Env | What |
|---|---|
| `SM_BUILD_DIR` | Where the build goes (default `~/SterlingMail/build`). |
| `SM_ARCH` | `arm64`, `x64` or `universal` (default: this Mac's). |
| `SM_VERSION` | Version to stamp (default `package.json`'s; a `desktop-v` or `v` prefix is dropped). |
| `SM_BUNDLE_ID` | Bundle id (default `dev.angel.mail`, the App Store record's, shared with the iPhone app; builds before 2026-11-09 used `dev.sterlingai.mail`, docs/RENAME-INTERNAL.md). A fork sets its own. |
| `SM_URL` | Bake one server into the build (no first-run window). A local `url.txt` never goes in. |
| `SM_HOSTED_URL` | The hosted service the first-run window offers (default https://app.angelmail.io), or `off`. Read when the app runs. |
| `SM_UPDATE_URL` | Bake the update feed into the build instead of `update-url.txt` (below). |
| `MAC_SIGN_IDENTITY` | A Developer ID Application identity in your keychain, e.g. `Developer ID Application: Example LLC (ABCDE12345)`. Without it the build is unsigned. |
| `APPLE_API_KEY`, `APPLE_API_KEY_ID`, `APPLE_API_ISSUER` | Notarize with an App Store Connect API key (path to the `.p8`, its key id, the issuer id). |
| `APPLE_ID`, `APPLE_APP_PASSWORD`, `APPLE_TEAM_ID` | Or notarize with an Apple ID and an app-specific password. |

Signed and notarized: the app is signed with the hardened runtime and notarized (stapled), then the .dmg is signed, notarized and stapled too. Signed only: Gatekeeper still warns on other Macs. Unsigned: macOS refuses to open it until you right-click → Open (or allow it in System Settings → Privacy & Security); fine for your own Mac.

## Signing with Xcode's cloud-managed certificate

When the team's Developer ID private key isn't on this Mac (Angel Mail's own builds, DIST.1), `sign-with-xcode.sh` signs a build made by `npm run package` (without `MAC_SIGN_IDENTITY`) through Xcode instead: an ad-hoc signature with the hardened runtime and Electron's entitlements, the app wrapped in an `.xcarchive`, `xcodebuild -exportArchive` with method `developer-id` (Xcode re-signs everything with the certificate Apple keeps for the team, through the Apple account signed in to Xcode: the Account Holder, or an Admin allowed cloud-managed Developer ID certificates), then notarization and stapling of the app and of a new `.dmg`:

```bash
DEVELOPMENT_TEAM=ABCDE12345 \
APPLE_API_KEY=~/.appstoreconnect/private_keys/AuthKey_XXXX.p8 APPLE_API_KEY_ID=XXXX APPLE_API_ISSUER=<issuer id> \
desktop/sign-with-xcode.sh "$HOME/SterlingMail/build/Angel Mail-darwin-universal/Angel Mail.app"
```

`DEVELOPMENT_TEAM` falls back to `ios/Local.xcconfig`. The signed `.dmg` and `.app` land in `~/SterlingMail/build/mac-signed`. The official download is at angelmail.io/download.

## Updates (Check for Updates…)

**Angel Mail → Check for Updates…** reads the update feed, and when it names a newer version it downloads that build's .zip, checks it, and puts it in place of the installed app: right away with **Restart Now**, or the next time the app quits with **Later**. The menu item says where it is ("Downloading Update… 40%", then "Restart to Update to 0.2.0…"). Nothing checks by itself. The web app itself needs none of this: it comes from the server, so a deploy reaches the Mac app on its next load. Updates are only for the Mac wrapper (`desktop/`).

What it trusts: the feed only over https; the .zip only when its size and SHA-256 match the feed; the app inside only when it has the same bundle id and the feed's version, and, when the installed app is signed by a team, a valid signature from the same team. The new copy is unzipped beside the app (`.angel-mail-update` in its folder) and swapped in with two renames while the app quits, so a failed download never touches the installed app. It refuses to update a copy running straight from Downloads or a .dmg (move it to Applications first), or one in a folder this user can't write to.

Where it looks: `SM_UPDATE_URL`, else `update-url.txt` beside `main.mjs` (git-ignored, one line; baked into published builds). A build with neither says it can't update itself.

### Publishing an update

One command, from a checkout that contains `origin/main` (it refuses otherwise, so an update never takes away merged work):

```bash
cd desktop
# 1. raise "version" in package.json (it refuses a version that is already out)
# 2. the public Blob store's read-write token (Vercel → Storage → the store → .env.local)
BLOB_READ_WRITE_TOKEN=… \
APPLE_API_KEY=~/.appstoreconnect/private_keys/AuthKey_XXXX.p8 APPLE_API_KEY_ID=XXXX APPLE_API_ISSUER=<issuer id> \
npm run publish-update -- --notes "What changed"
```

It builds a universal app with the feed's address baked in (`release.mjs`), signs and notarizes it through Xcode (`sign-with-xcode.sh`, below; the team from `DEVELOPMENT_TEAM` or `ios/Local.xcconfig`; `MAC_SIGN_IDENTITY` signs in `release.mjs` instead), then uploads to the public download store: `mac/Angel-Mail-<version>-universal.zip` (what Check for Updates… downloads), `mac/Angel-Mail-<version>.dmg` and the same .dmg as `mac/Angel-Mail.dmg` (always the newest: point your download link there once, and new people always get the newest), and last the feed `mac/latest.json` (cached 60 s), so a Mac that checks after that finds it. The first run against a store writes an empty feed to learn its address and saves it in `update-url.txt`.

It refuses an unsigned build for the store (installed copies are signed and would refuse it; `--unsigned` overrides) and a build signed by another team than the feed's `team`. Without Blob, `--to <folder>` writes the .zip and `latest.json` into a folder you serve yourself; give its address as `SM_UPDATE_URL` (http works on localhost, for trying it). `SM_ARCH=arm64` publishes one arch instead of universal; the same version again for another arch adds that file to the feed.

The feed:

```json
{ "version": "0.2.0", "notes": "What changed", "commit": "abc1234", "published": "2026-12-02T18:00:00Z", "team": "ABCDE12345",
  "files": { "universal": { "url": "https://…/mac/Angel-Mail-0.2.0-universal.zip", "sha256": "…", "size": 247301900 } } }
```

A file's `url` may be relative to the feed. A Mac takes the file for its own arch, else `universal`.

Builds made before Check for Updates existed (0.1.0, the first public download) have to be replaced by hand once.


## Releases (GitHub Actions)

`.github/workflows/desktop-release.yml` builds a universal app on `macos-latest`. Push a tag `desktop-v<version>` (e.g. `desktop-v0.2.0`) and it attaches the .dmg and .zip to a **draft** release of that name, to publish by hand once tried; run it from the Actions tab for a build without a release (the files are in the run's artifacts). macOS minutes cost ten times Linux's on a private repository, so it only runs when asked.

Repository secrets it reads (Settings → Secrets and variables → Actions). None are needed for an unsigned build; with only the certificate it signs without notarizing.

| Secret | What |
|---|---|
| `MAC_CERT_P12_BASE64` | The Developer ID Application certificate with its private key, exported from Keychain Access as .p12, then `base64 -i cert.p12 \| pbcopy`. |
| `MAC_CERT_PASSWORD` | The password given when exporting the .p12. |
| `APPLE_API_KEY_BASE64` | App Store Connect → Users and Access → Integrations → Team Keys: a key with the Developer role; the downloaded `AuthKey_<id>.p8`, base64 encoded. |
| `APPLE_API_KEY_ID` | That key's id. |
| `APPLE_API_ISSUER` | The issuer id shown above the keys. |
| `APPLE_ID` | Instead of the API key: the Apple ID of the developer account. |
| `APPLE_APP_PASSWORD` | An app-specific password for it (appleid.apple.com → Sign-In and Security). |
| `APPLE_TEAM_ID` | The team id (developer.apple.com → Membership details). |

The certificate is imported into a keychain made for the run and deleted afterwards; the API key is written to the runner's temp folder only.
