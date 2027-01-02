# Household

One server holds one budget. Everyone you invite sees and edits all of it. Owners can also manage people, imports, agents, apps and server settings, and only owners can change the month start, timezone and currency.

1. Open **Settings > Household** and choose **Invite member**.
2. Pick a role and how many days the link lasts.
3. Choose **Create invite link** and send it privately. The first person to use it joins.

![Settings, Household, with two people](https://worthnook.app/media/household.webp)

Removing a person ends their access and keeps their entries. To put Worthnook on a phone, see [Use Worthnook on a phone](phone.md).

## See who logged what

Open a transaction and choose **Details** to see who logged it. When two or more people share the budget, **Activity** adds a **Logged by** filter, which saved reports can also keep.

Entries from imports, apps, agents, or older versions have no person. **Log expense** suggests recent payees from your own entries only (everything still appears in **Activity**).

## When somebody forgets their password

A recovery code always works: on the login page, choose **Forgot your password? Use a recovery code**.

A member without one can ask an owner:

1. Open **Settings > Household** and choose **Create reset link** beside their name.
2. Send the link privately. It works once, for one hour, and a new link replaces the old one.
3. They open it, set a new password and save their new recovery codes. This logs them out everywhere and invalidates their passkeys and old recovery codes; they can add a passkey again after signing in.

Owners cannot get a reset link. An owner uses a recovery code, a passkey, or [a password reset on the server](self-hosting.md#reset-a-lost-password).

## Sign in without a password

Open **Settings > Security** and choose **Add passkey**. Passkeys require HTTPS or `localhost`. Keep your recovery codes somewhere safe; if an owner loses every way in, [reset the password on the server](self-hosting.md#reset-a-lost-password).

## Log out another device

Open **Settings > Security**. **Logged-in devices** lists your sessions. Choose **Log out** beside one, or **Log out all other devices** to keep only the current one. You see only your own devices.

## Look at your figures without the server

In a browser away from home, Worthnook can keep an encrypted copy of your figures on the device. (For the native phone app, see [Offline figures on the phone](phone.md#what-the-phone-app-adds).)

1. Open Worthnook over HTTPS on the device and [add a passkey](#sign-in-without-a-password).
2. Open **Settings > Security**. Under **Offline figures**, choose **Turn on** and confirm with your passkey.

The copy updates as you browse. When the server is unreachable, choose **Open figures from** and confirm with your passkey to view every page the app had loaded.

You can also log an expense offline. It waits on the device, encrypted, and sends once the server answers while Worthnook is open (your figures exclude it until then). If you closed the app in between, open it, choose **Send** and confirm with your passkey. Choose **expenses waiting** to view or delete them. Income, transfers, edits, bills and the plan still need the server.

A waiting expense lives only on that device, and Safari deletes site storage after seven days of not opening a site unless it is added to the Home Screen. [Add it to your Home Screen](phone.md#add-to-your-home-screen) first, and open it again soon.

- Only your passkey unlocks the copy (some security keys and older devices cannot do this; Worthnook tells you when turning it on).
- Signing out deletes the copy. Ending the session from another device deletes it once this device reaches the server again; waiting expenses stay locked until you sign in again.
- To delete the copy yourself, choose **Turn off and delete**.

## Change how it looks

Open **Settings > Appearance**. Pick **Same as device**, **Light** or **Dark**, then choose one of four themes: **Original**, **Notebook**, **Soft** or **Plain**. The choice saves immediately in that browser only.
