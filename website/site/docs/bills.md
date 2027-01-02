# Bills and cash flow

**Bills** lists what is left to pay this month, plus bills due in the next 7 days even if they fall in next month. **Covered** means the category holds enough money (not that it is paid). **Plan is short** means your accounts hold less than your categories, so the money may not be there.

1. Choose **Add bill** and enter the amount, due date, account and category.
2. When you pay, choose **Mark paid**. This only records the payment; Worthnook never pays a bill or touches your bank.
3. If Worthnook offers a charge you already logged, pick that one (**Record new payment** would count it twice).

[![Mark paid lowers what is left to pay](https://worthnook.app/media/bills.webp)](https://worthnook.app/media/bills.mp4)

- **One-time bill.** Set **Repeats** to **Once**.
- **Loan or fixed contract.** Fill in **Ends on**; nothing falls due after that date.
- **Skip a payment.** Choose **⋯** beside **Mark paid**, then **Skip this one**. No payment is recorded and the bill moves to its next date.
- **Marked paid by mistake?** Choose **Undo** in the message, or delete the payment in **Activity**. Deleting a bill's latest payment makes it due again on its old date (unless you edited or skipped the bill since).
- **Auto-matching and recurring charges.** Logging a charge with a bill's exact account, payee and amount marks it paid. **Recurring charges** flags prices that changed more than 5%, stopped charges, and monthly charges not yet tracked as bills (**Add as bill** or **Ignore** on this device).

## Get alerts on your phone

Worthnook can alert you when:

- A bill or card payment is coming up or late (**Remind days before** on each bill sets how early).
- An account will run short in the next 14 days.
- A category is overspent, or you assigned more than you have.

The server checks hourly from 9am to 9pm and sends each alert once.

If you use the native phone app, turn on on-device reminders in its **Settings** instead (no push server required). See [What the phone app adds](phone.md#what-the-phone-app-adds).

For browser notifications:

1. Open Worthnook over HTTPS on the phone. On an iPhone or iPad, first tap **Share**, choose **Add to Home Screen**, and open it from there.
2. Open **Settings > Alerts**. Under **Notifications on this device**, choose **Turn on** and allow notifications. A test arrives.

Tapping a notification opens the relevant screen, and the app icon shows the open alert count where supported. Each person turns notifications on per device. Signing out or not opening Worthnook for 30 days stops them on that device; after restoring a backup, open Worthnook once on each device to resume them.

Notifications travel through your browser maker's push service (so the server needs internet access). Each message is encrypted for your device. To hide names and amounts on the lock screen, adjust notification previews in your phone's settings.

### Use Telegram as well

1. In Telegram, message **@BotFather**, send `/newbot` and copy the token.
2. Send your new bot any message so it can write back.
3. Open **Settings > Alerts**. Under **Telegram**, turn on **Send alerts**, paste the token and choose **Save and test**.

Leave **Chat ID** empty to use the chat that last wrote to the bot, or enter a group's ID. Telegram can read these messages, which include names and amounts.

## Check cash flow

1. In **Accounts**, choose **Cash flow** and pick the paying account.
2. Look for **First projected shortfall**. Income stays out until you include it.
3. Choose **Schedule income** to add your salary, then select **Include expected income**. Log the deposit when it arrives.

![Cash flow for one account over 30 days](https://worthnook.app/media/cash-flow.webp)

Moving money between categories does not change a bank balance; fix a shortfall by moving money between accounts. Cash flow leaves out purchases and card payments you haven't entered.
