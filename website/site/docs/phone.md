# Use Worthnook on a phone

There are two ways. Start with the first, because it takes a minute.

- **Add the web app to your Home Screen.** Nothing to build. It does everything Worthnook does. Your server needs HTTPS.
- **Install the phone app.** You build it on your own computer. It adds receipt scanning, a map of where you spend, reminders and a Face ID or passcode lock.

## Add to your Home Screen

The quick way, with nothing to build. [Set up HTTPS](self-hosting.md#open-it-from-other-devices) first, then open your server in the phone's browser.

- **iPhone or iPad.** In Safari, tap **Share**, then **Add to Home Screen**.
- **Android.** In Chrome, open the menu and tap **Install app** or **Add to Home screen**.
- **Computer.** In Chrome or Edge, choose the install icon in the address bar.

From there you can also turn on [browser notifications](bills.md#get-alerts-on-your-phone) and [Offline figures](household.md#look-at-your-figures-without-the-server).

[![A purchase logged on a phone](https://worthnook.app/media/phone-log.webp)](https://worthnook.app/media/phone-log.mp4)

## Install the phone app

> The phone app isn't in the App Store or Google Play, and there is no download. You build it on your own computer and install it over a cable.

### 1. Get your computer ready

Install Git, [Flutter 3.50.3](https://docs.flutter.dev/install), [Bun](https://bun.sh) and [just](https://just.systems). Then, for your phone:

- **iPhone.** You need a Mac with Xcode and [CocoaPods](https://cocoapods.org). In **Xcode > Settings > Accounts**, add your Apple account. Then choose **Manage Certificates** and add an **Apple Development** certificate.
- **Android.** Install [Android Studio](https://developer.android.com/studio) on a Mac or a Linux computer. It brings the Android SDK and Java.

Run `flutter doctor`. It says what is still missing.

### 2. Get your phone ready

Plug the phone in with a cable and unlock it.

- **iPhone.** Tap **Trust**. Then turn on **Settings > Privacy & Security > Developer Mode** and let the phone restart.
- **Android.** In **Settings > About phone**, tap **Build number** seven times. Then turn on **USB debugging** in **Developer options** and tap **Allow** when the phone asks.

### 3. Install

```sh
git clone https://github.com/worthnook/worthnook && cd worthnook
just install-phone
```

This builds the app, installs it and opens it. The first build takes a few minutes. If more than one phone is plugged in, add the name of the one you want:

```sh
just install-phone "Asha's iPhone"
```

With a free Apple account, the app stops opening after 7 days and you install it again. With a paid Apple Developer account, it lasts a year.

## Connect to your server

1. Open the phone app and tap **Connect to my server** (or **Try the demo** first).
2. Enter your server address. The server must be reachable from the phone: use `https://` over the internet, or `http://` only on your home network or Tailscale.
3. Sign in with your username and password. Each person signs in with their own login from **Settings > Household** on the web.

If you only have a passkey, log in on the web and set a password in **Settings > Security** first.

## What the phone app adds

Log and edit purchases, see what each category has left, keep up with bills, set targets, follow goals and ask about your money. Imports, saved reports and household settings stay on the web. **Open on the web** in **Settings** takes you there.

- **Scan a receipt.** Tap **Log**, then **Scan a receipt**. Take a photo or choose a screenshot. The phone reads the text itself and never sends or keeps the photo. The text goes to your server, and to your AI provider if the assistant is on.

These are off until you turn them on in **Settings**:

- **Bills and loose ends.** Reminds you before a bill is due, on the day, and the day after if it is still unpaid. It also warns before an account runs short.
- **Evening check-in.** Asks in the evening if you logged nothing that day.
- **Offline figures.** Shows the last figures, and keeps a new expense until your server can be reached. It needs the app's lock, and turning the lock off deletes the copy.
- **Save where I spend.** Saves where you are when you log an expense dated today, and shows your places on a map. The map comes from OpenFreeMap, which sees the area you look at but not your entries.

When you turn reminders on, a sample shows at once. The phone schedules the reminders each time you open the app, so nothing goes through Apple or Google. While the lock is on, they leave out amounts.

## Update the phone app

Plug your phone in, unlock it, and run:

```sh
git pull
just install-phone
```

Your login and settings stay. Don't delete the app first.

## If something goes wrong

- **iPhone says "Untrusted Developer".** Open **Settings > General > VPN & Device Management** on the phone, tap your Apple account and trust it.
- **The iPhone app stopped opening.** With a free Apple account this happens after 7 days. Plug the phone in and run `just install-phone` again.
- **The phone isn't found.** Unlock it and go through [Get your phone ready](#2-get-your-phone-ready) again. Some cables only charge, so try another one.
- **Developer Mode isn't in the iPhone's settings.** Open Xcode while the phone is plugged in, then look again.
- **The Android phone refuses the app.** It was probably built on another computer. Remove Worthnook from the phone and run `just install-phone` again. You then log in again.
- **The app can't reach your server.** Check that the address opens in the phone's browser first. Use `https://` away from home; `http://` works only on your home network or Tailscale. See [Open it from other devices](self-hosting.md#open-it-from-other-devices).
