# Shipping the iPhone app to TestFlight and the App Store

Status: blocked on step 1. The project signs with the free Personal Team
`W5U4AARFF7`, which can install from Xcode but cannot upload a build.

Bundle IDs: `dev.mrkaran.worthnook` (app), `.widgets`, `.share`. App Group:
`group.dev.mrkaran.worthnook`.

## Steps for the account owner

1. **Join the Apple Developer Program.** developer.apple.com/account, then
   Membership details. If it offers Enroll, enroll as an Individual
   ($99 a year, two-factor authentication, identity check). Approval usually
   takes a day or two.
2. **Accept the agreements.** App Store Connect, Business: accept the Free
   Apps agreement. Paid Apps is not needed.
3. **Add the account to Xcode.** Xcode, Settings, Accounts: add the Apple ID
   and check that the paid team appears.
4. **Note the Team ID.** The 10 characters on the Membership page. It is not
   a secret.
5. **Create the app record.** App Store Connect, Apps, New App: platform iOS,
   name (use "Worthnook Budget" if "Worthnook" is taken), primary language
   English, bundle ID `dev.mrkaran.worthnook`, any SKU.

## Steps an agent can do once it has the Team ID

1. Replace `W5U4AARFF7` with the new Team ID on every target in
   `ios/Worthnook.xcodeproj/project.pbxproj`, keeping automatic signing, so
   Xcode registers the bundle IDs and the App Group.
2. Bump `CURRENT_PROJECT_VERSION`, archive the `Worthnook` scheme for
   `generic/platform=iOS`, and upload with Xcode Organizer or
   `xcodebuild -exportArchive` (method `app-store-connect`).
3. In TestFlight, add the build to an internal group with the owner's Apple
   ID. Internal testing needs no Beta App Review.

## Before external TestFlight or App Store review

- Fill in App Privacy in App Store Connect. The app collects nothing for the
  developer; it talks only to the server the person enters. The privacy
  manifests (`PrivacyInfo.xcprivacy` per binary) declare UserDefaults and
  file timestamp reads.
- Export compliance is declared in `Worthnook-Release-Info.plist`
  (`ITSAppUsesNonExemptEncryption = NO`, HTTPS only).
- Review needs a server to sign in to: give the demo server
  (`https://demo.worthnook.app`) and its demo login in the review notes.
- Screenshots at 6.9" and 6.5", plus a support URL
  (`https://worthnook.app/docs/iphone/`) and a privacy policy URL.
- Update the lines that say the app is Xcode install only:
  `AGENTS.md` (Components table) and `website/content/docs/iphone.mdx`.
