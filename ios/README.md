# Angel Mail for iPhone

A native SwiftUI app (iOS 26) on the Angel Mail server's JSON API, with Google sign-in in the system sheet. The server it opens: a build pinned to one server (`SM_SERVER_URL`, below) opens that one; a build with it empty (the App Store's) asks on its first screen, **Use Angel Mail** (the hosted service, https://app.angelmail.io) or the address of your own server, checked against its `/api/health` (`API/ServerChoice.swift`, the same rules as the Mac app's `desktop/server.mjs`); the sign-in screen's **Change server** goes back to it. The Home Screen name is `CFBundleDisplayName` in `project.yml` ("Angel Mail"; the screens read it as `Brand.name`); the target (`SterlingMail`) and the bundle id keep their names (decided with the App Store listing, docs/RENAME-INTERNAL.md). Sign-in comes back through `sterlingmail://`, which the server sends; the app also claims `angelmail://` (N.1c), so the server can switch once installed builds have both. The inbox, conversations, composer, Remind Me, Schedule, inboxes and agent approvals are native; email bodies render in small web views, and the settings screens open the web app in a sheet. Server changes that keep the JSON the same need no new build; a change to the JSON (lib/types.ts) needs `API/Models.swift` changed too.

The row swipes are fixed: swipe left = Done, swipe right = Unsubscribe on any conversation with mail from someone else (`Views/SwipeToAct.swift`). `scripts/check-swipes.sh` runs before every build (`project.yml`) and in `npm test`, and stops the build if either swipe goes.

## Build it yourself

You need a Mac with Xcode 26 and [XcodeGen](https://github.com/yonaskolb/XcodeGen) (`brew install xcodegen`).

1. Copy your settings file and fill it in:

   ```bash
   cd ios
   cp Local.example.xcconfig Local.xcconfig
   ```

   | Setting | What |
   |---|---|
   | `DEVELOPMENT_TEAM` | Your Apple team id (Xcode → Settings → Accounts). Leave it empty for the simulator. |
   | `PRODUCT_BUNDLE_IDENTIFIER` | A bundle id of your own, such as `com.yourname.angelmail`. |
   | `SM_SERVER_URL` | Your server, written `https:/$()/mail.example.com` (in these files `//` starts a comment). Leave it empty (`SM_SERVER_URL =`) for a build that asks on its first screen, as the App Store build does. |

   `Local.xcconfig` is git-ignored, so your team and bundle id stay on your Mac. Without it the app builds with the defaults in `Config/App.xcconfig`: no team, `com.example.angelmail`, and a server on this Mac at `http://localhost:3400`.
2. Generate the project and open it:

   ```bash
   xcodegen generate
   open SterlingMail.xcodeproj
   ```

3. Pick an iPhone simulator and press Run. To try another server without rebuilding, add `-SMURL http://localhost:3400` under Product → Scheme → Edit Scheme → Run → Arguments.

From the command line (what CI and the roadmap agents run):

```bash
xcodebuild -project SterlingMail.xcodeproj -scheme SterlingMail -destination 'generic/platform=iOS Simulator' -derivedDataPath ~/SterlingMail/build/ios-dd build
```

Keep build output out of the repository folder (`-derivedDataPath`).

## Put it on your iPhone

**Straight from Xcode (quickest):**

1. Set `DEVELOPMENT_TEAM` in `Local.xcconfig`, plug the iPhone into the Mac with a cable (or same Wi-Fi after the first time), unlock it, and tap **Trust** if asked.
2. On the iPhone: Settings → Privacy & Security → **Developer Mode** → on, then restart it when asked.
3. In Xcode, choose the iPhone from the device menu at the top, then press **Run** (⌘R).
4. First launch only: if iOS says the developer is not trusted, open Settings → General → VPN & Device Management → the Apple Development profile → **Trust**.

A free Apple ID works, but the app stops opening after 7 days; with a paid developer account a build lasts a year. Run again from Xcode to refresh.

**TestFlight (installs over the air, updates like an App Store app; paid account):**

1. In App Store Connect → Apps → **+** → New App: iOS, your app's name, the bundle id from your `Local.xcconfig`, any SKU, user access Full.
2. In Xcode: set the device to *Any iOS Device (arm64)*, Product → **Archive**, then in the Organizer **Distribute App** → App Store Connect → Upload.
3. When the build shows in App Store Connect → TestFlight (about 10 minutes), add yourself as an internal tester. Install the **TestFlight** app on the iPhone and accept the invite.

Raise `CURRENT_PROJECT_VERSION` in `project.yml` (and run `xcodegen generate`) before each new upload.

## Default email app

The app opens `mailto:` links as a new email (`ComposeDraft.mailto`, the same rules as `lib/mailto.ts`): To, Cc, Bcc, subject and body are filled in, and nothing is sent until you press Send. Other apps and Safari send email links only to the app set under **Settings → Apps → Default Apps → Email**. Until this one is listed there, a tapped address opens Apple Mail, or Mail's account setup if Mail has no accounts (or the prompt to reinstall Mail if it was removed). For iOS to offer it in that list, Apple has to grant your team the **Default Email App** entitlement (`com.apple.developer.mail-client`) for your bundle id:

1. Ask Apple for it at https://developer.apple.com/contact/request/default-mail-client, signed in as your team's **Account Holder** (no other role can ask, and there is no API for it), naming your bundle id. Apple's requirements ([com.apple.developer.mail-client](https://developer.apple.com/documentation/bundleresources/entitlements/com.apple.developer.mail-client)): the app declares the `mailto:` scheme, can send to any valid address, and can receive from any sender. Keep a copy of what you sent and note the date: others report no confirmation page and weeks of waiting. If nothing comes, ask at developer.apple.com → Contact Us → Development and Technical → Entitlements.
2. Once granted, turn on **Default Mail App** for the App ID in Certificates, Identifiers & Profiles (the explicit App ID, under Capabilities or Capability Requests), then uncomment `CODE_SIGN_ENTITLEMENTS = Config/MailClient.entitlements` in `Local.xcconfig` and build again. Before the grant, leave it commented out: a device build that claims the entitlement can't be signed (a simulator build can). The grant covers development and App Store distribution, TestFlight included, but not ad hoc builds or Xcode Cloud's archive action, which exports one.
3. For TestFlight, raise `CURRENT_PROJECT_VERSION`, archive and upload as above. The new provisioning profile carries the entitlement once the App ID has the capability.
4. On the iPhone: Settings → Apps → Default Apps → Email → the app. From then on, tapping an email address on a website opens the composer with it filled in.

The grant is per bundle id: a fork with its own bundle id requests its own. Until it comes through, long-press an address, choose Copy, and paste it into the composer.
