# Bill calendar

An example Worthnook app. It writes the next due date of each active bill to `bills.ics`, which any calendar can open. It reads bills and the ledger's currency, and nothing else.

You need [Bun](https://bun.sh) and a Worthnook server.

1. In **Settings**, open **Apps** and choose **Add app**. Set **Bills** to **Read** and leave the rest on **No access**.
2. In this folder, run this, paste the token and press Enter. It stays hidden, and out of your shell's history.

   ```sh
   stty -echo; read -r WORTHNOOK_TOKEN; stty echo; export WORTHNOOK_TOKEN
   ```

3. Put in your server's address and run the app.

   ```sh
   export WORTHNOOK_URL=https://budget.example.com
   bun install && bun run start
   ```

4. Import `bills.ics` into your calendar. Run it again after a bill is paid or changed.

## Make your own

Copy this folder. `bun run types` writes `worthnook.d.ts` from your server, so your editor knows every request. The [apps guide](https://worthnook.app/docs/apps/) covers access, amounts and live changes.
