# Bills and cash flow

**Bills** shows what is left to pay this month. **Covered** means the category holds enough money. It doesn't mean paid.

1. Choose **Add bill** and enter the amount, due date, account and category.
2. When you pay, choose **Mark paid**. This logs the payment for you.
3. If the app offers a charge you already logged, choose that one. **Record new payment** would count it twice.

[![Mark paid lowers what is left to pay](https://worthnook.app/media/bills.webp)](https://worthnook.app/media/bills.mp4)

If you log a charge with the bill's exact account, payee and amount, the bill counts as paid. **Recurring charges** lists prices that moved more than 5% and charges that stopped.

## Get alerts on your phone

Worthnook can message you on Telegram when:

- A bill or card payment is coming up or late. **Remind days before** on each bill sets how early.
- An account will run short in the next 14 days.
- A category is overspent, or you have assigned more than you have.

It checks every hour from 9am to 9pm and sends each alert once.

1. In Telegram, message **@BotFather**, send `/newbot` and copy the token.
2. Send your new bot any message. Then open `https://api.telegram.org/bot<token>/getUpdates` and copy the number after `"chat":{"id":`.
3. Add both to the `.env` file next to `docker-compose.yml`, then run `docker compose up -d --wait`.

```sh
WORTHNOOK_TELEGRAM_BOT_TOKEN=123456:your-token
WORTHNOOK_TELEGRAM_CHAT_ID=123456789
```

`docker compose logs worthnook` shows `alerts_ready` once the bot can reach you. Telegram can read these messages, which include names and amounts.

## Check cash flow

1. In **Accounts**, choose **Cash flow** and pick the account that pays.
2. Look for **First projected shortfall**. Income is left out until you include it.
3. Choose **Schedule income** to add your salary, then **Include expected income**. Log the deposit when it arrives.

![Cash flow for one account over 30 days](https://worthnook.app/media/cash-flow.webp)

Moving money between categories doesn't change a bank balance. To fix a shortfall, move money between accounts. Cash flow leaves out purchases and card payments you haven't entered.
