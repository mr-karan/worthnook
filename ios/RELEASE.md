# Run Worthnook on iPhone

The SwiftUI app, widget and share extension target iOS 26. The shared Swift package has no external dependencies. Use Xcode 26 or later and install an iOS Simulator runtime.

## Try the app with sample data

From the repository root, install the [server dependencies](../server/README.md) and run the simulator test.

```sh
ios/scripts/run-uitest.sh
```

This starts a temporary server on port 18999 and uses the WorthnookShell simulator. It signs in, logs an expense, checks Activity, pays a bill and relaunches the app. The server and its disposable ledger go away when the test exits.

For the capture test, run `WORTHNOOK_TEST_CAPTURE=1 ios/scripts/run-uitest.sh` on the dedicated simulator. It adds a fictional café receipt to Photos, checks the ₹252 draft and cancels Nearby and Voice without losing the amount. The test declines any location or microphone prompt.

For interactive use, open [Worthnook.xcodeproj](Worthnook.xcodeproj) and run the Worthnook scheme. Enter your own server’s URL and sign in with the owner account. A physical iPhone needs a reachable server. Release builds expect HTTPS.

| Check | Command |
| --- | --- |
| Swift package tests | `just ios-test` |
| App and extension builds | `just ios-build` |
| Server integration with a fresh ledger | `just ios-integration` |

## What leaves the phone

- **Receipt** reads a selected photo using Apple Vision. Check the suggested total and payee. An unclear total leaves the form for you to complete.
- **Nearby** asks for location when tapped and searches Apple Maps. Picking a name fills the payee. No coordinates go into the ledger.
- **Voice** records up to 15 seconds, transcribes locally and discards the recording. A language download may be needed. Try “150 at Blue Tokai”.
- **Save** sends the reviewed fields to the configured server. Quick Log text can also go to that server’s model when AI is enabled. Photos and recordings stay out of that request.

Verify these flows on a physical iPhone before release, including refusal of location and microphone access, app lock, sharing, widgets and reminder delivery.

## Signing and distribution

For your own build, set the signing team for all targets. Forks need matching bundle identifiers, App Group and Keychain group across the project, entitlements, property lists and [AppGroup.swift](WorthnookKit/Sources/WorthnookKit/AppGroup.swift). Check references with `rg 'dev\.mrkaran\.worthnook' ios`.

TestFlight and App Store distribution require an Apple Developer Program membership. Bump the build number across targets, archive the Worthnook scheme for a device and validate it in Xcode Organizer. Follow [Apple’s distribution guide](https://developer.apple.com/documentation/xcode/distributing-your-app-for-beta-testing-and-releases) for upload and beta testing.

Before external review, verify the privacy manifests and export compliance, provide support and privacy URLs, and use a separate demo server with synthetic data for review.
