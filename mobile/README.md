# Worthnook on iOS and Android

A Flutter app for the things you do away from a desk: log a purchase or scan its receipt, see what a category has left and where you spent, set targets, follow goals, keep up with bills, ask about your money, and get reminders. Imports, saved reports and household settings stay on the web, and **Settings** links to them.

It talks to your own server over the same REST API as the web app. The server does every calculation. The app shows its figures and never works one out.

## Run it

You need Flutter 3.50.3. For an iPhone or its simulator you also need Xcode and CocoaPods, and for Android the Android SDK and Java 21.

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
| Scan receipts, save and see places, and schedule reminders | `just test-phone places` |
| Edit bills, targets, categories, tags and accounts, see goals and spending, and ask | `just test-phone edit` |
| Record the clips and pictures | `just film-phone`, or `just film-phone dark` |

The last four need a booted simulator, `just setup`, and ports 18991 and 18992. They start two throwaway servers with sample data and leave your own alone. Set `SIMULATOR` to a name if more than one is running. What they record goes to `mobile/build/phone`.

## What it keeps on the phone

- The login, in the iOS Keychain or behind a key in the Android Keystore. Neither is backed up.
- Your choices, such as the appearance and the evening check-in.
- With **Reminders** on, the text of the next ones, in the phone's own notification store. With the app's lock on, they leave out amounts. Logging out deletes them.
- Figures only after someone turns on **Offline figures**. Then it keeps the last figures it read, and an expense that could not be sent. Turning this on also turns on the lock, and turning off the lock deletes the copy.

## What leaves the phone

- **Scan a receipt** reads the photo on the phone. Only its text goes to your server, and from there to the AI provider if the assistant is on. The photo is never sent or kept.
- **Save where I spend** is off by default. When it is on, an expense you log for today keeps where you are. Its name comes from Apple or Google, which see the coordinates.
- The map's tiles come from [OpenFreeMap](https://openfreemap.org), which sees the area you look at but not your entries.

Your server writes the reminders and the app schedules them on the phone each time it is opened, so nothing goes through Apple's or Google's push service. A reminder can be out of date if something changed since you last opened the app.

For a store build, set `BYPASS_PERMISSION_LOCATION_ALWAYS=1`, because the app never asks for your location in the background.

## Where things are

- `lib/core`: the API client, what is kept, and the ledger as the server sends it.
- `lib/screens`: one file for each tab, the log sheet, and onboarding.
- `lib/theme.dart`: the colors of the web app's Original look. Change them in [original.css](../server/webapp/src/original.css) first. Only the tints behind category icons are the phone's own.
- `assets/brands` and `assets/brands.json`: links to the logos and names that the server and the web app use.
- `assets/art/valley.png`: [valley.svg](../server/webapp/src/assets/valley.svg) at 1860 px wide.
