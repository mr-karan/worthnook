# Household and phone

One server holds one budget. Everyone you invite can see and edit all of it. Owners can also manage people and agents, and only they can change the month start, the timezone and the currency.

1. In **Settings**, open **Household** and choose **Invite member**.
2. Pick a role and how many days the link lasts.
3. Choose **Create invite link** and send it privately. The first person to use it joins.

![Settings, Household, with two people](https://worthnook.app/media/household.webp)

Removing a person ends their access and keeps their entries.

## See who logged what

Open a transaction and choose **Details** to see who logged it. When two or more people share the budget, **Activity** also has a **Logged by** filter, and a saved report can keep it.

Entries from an import, an app or an agent have no person. Neither do entries from before Worthnook kept this.

**Log expense** suggests recent payees from your own entries, not from what somebody else logged. Everything still shows in **Activity**, so a surprise is not hidden there.

## When somebody forgets their password

A recovery code always works: on the login page, choose **Forgot your password? Use a recovery code**. A member without one can ask an owner:

1. In **Settings**, open **Household** and choose **Create reset link** beside their name.
2. Send them the link privately. It works once, for one hour. A new link replaces the old one.
3. They open it, choose a new password and save the new recovery codes. That logs them out on every device, and their passkeys and old recovery codes stop working. They can add a passkey again after they log in.

Owners can't get a reset link. An owner uses a recovery code, a passkey, or [a new password set on the server](self-hosting.md#reset-a-lost-password).

## Log out another device

In **Settings**, open **Security**. **Logged-in devices** lists where you are logged in. Choose **Log out** beside one, or **Log out all other devices** to keep only this one. You see only your own devices.

## Sign in without a password

In **Settings**, open **Security** and choose **Add passkey**. Passkeys need HTTPS or `localhost`. Keep your recovery codes somewhere safe. If an owner loses every way in, [reset the password on the server](self-hosting.md#reset-a-lost-password).

## Install it on a phone

[Set up HTTPS](self-hosting.md#open-it-from-other-devices) first.

- **iPhone.** In Safari, tap **Share**, then **Add to Home Screen**.
- **Android.** In Chrome, open the menu and tap **Install app** or **Add to Home screen**.
- **Computer.** In Chrome or Edge, choose the install icon in the address bar.

## Look at your figures without the server

On a phone away from home, the server may be out of reach. Worthnook can keep an encrypted copy of your figures on the device for that.

1. Open Worthnook over HTTPS on the device, and [add a passkey](#sign-in-without-a-password).
2. In **Settings**, open **Security**. Under **Offline figures**, choose **Turn on** and confirm with your passkey.

The copy renews itself while you use the app. When the server can't be reached, choose **Open figures from** and the time, then confirm with your passkey. You can look at every page the app had loaded.

You can also log an expense. It waits on the device, encrypted, and is sent once the server can be reached and Worthnook is open. Your figures don't include it until then. If you closed the app in between, open it, choose **Send** and confirm with your passkey. Choose **expenses waiting** to see or delete them. Income, transfers, edits, bills and the plan still need the server.

A waiting expense is only on that device, and the browser can delete it. Safari does so when you don't open a site for seven days, unless it is on the Home Screen. Install the app first, and open it again soon.

- Only the passkey opens the copy. Some security keys and older devices can't do this, and Worthnook says so when you turn it on.
- Signing out on the device deletes the figures. So does ending its session from another device, but only once the device reaches the server again. Expenses that are still waiting stay locked until you sign in again.
- To delete the copy yourself, choose **Turn off and delete**.

## Change how it looks

In **Settings**, open **Appearance**. Choose light, dark or the same as your device, then one of four themes. The change is immediate and applies only to the browser you make it in.

[![A purchase logged on a phone](https://worthnook.app/media/phone-log.webp)](https://worthnook.app/media/phone-log.mp4)
