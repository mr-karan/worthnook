# Worthnook on iOS and Android

A Flutter app for the things you do away from a desk: log a purchase, see what a category has left, try a price, and mark a bill paid. Reports, goals, imports and household settings stay on the web, and **Settings** links to them.

It talks to your own server over the same REST API as the web app. The server does every calculation. The app shows its figures and never works one out.

## Run it

You need Flutter 3.50.3. For an iPhone or its simulator you also need Xcode and CocoaPods, and for Android the Android SDK.

```sh
cd mobile
flutter run
```

Choose **Try the demo**, or connect to a server. `http://` works only for addresses on your home network or Tailscale.

## Check a change

| What | Command |
| --- | --- |
| Lints and unit tests | `just check-mobile` |
| Sign in, log, plan, pay and undo, then set up an empty server, on an iPhone simulator | `just test-phone` |
| Record the clips and pictures | `just film-phone`, or `just film-phone dark` |

The last two need a booted simulator, `just setup`, and ports 18991 and 18992. They start two throwaway servers with sample data and leave your own alone. Set `SIMULATOR` to a name if more than one is running. What they record goes to `mobile/build/phone`.

## What it keeps on the phone

- The login, in the iOS Keychain or behind a key in the Android Keystore. Neither is backed up.
- Nothing else until someone turns on **Offline figures**. Then it keeps the last figures it read, and an expense that could not be sent. Turning this on also turns on the lock, and turning off the lock deletes the copy.

## Where things are

- `lib/core`: the API client, what is kept, and the ledger as the server sends it.
- `lib/screens`: one file for each tab, the log sheet, and onboarding.
- `lib/theme.dart`: the colors of the web app's Original look. Change them in [original.css](../server/webapp/src/original.css) first.
- `assets/art/valley.png`: [valley.svg](../server/webapp/src/assets/valley.svg) at 1860 px wide.
