# Round-up

An example Worthnook app that saves a little with every purchase. Spend ₹342 on groceries and it moves ₹8 from Groceries to your savings category. It reads transactions and changes the plan, and nothing else. It moves money between categories, never between bank accounts.

You need [Bun](https://bun.sh) or Node.js 22 or later, and a Worthnook server. There is nothing to install.

1. In **Settings**, open **Apps** and choose **Add app**. Set **Transactions** to **Read** and **Plan** to **Read and change**. Leave the rest on **No access**.
2. In this folder, run this, paste the token and press Enter. It stays hidden, and out of your shell's history.

   ```sh
   stty -echo; read -r WORTHNOOK_TOKEN; stty echo; export WORTHNOOK_TOKEN
   ```

3. Put in your server's address, and name the savings category and what to round up to.

   ```sh
   export WORTHNOOK_URL=https://budget.example.com
   bun round-up.mjs "Vacation" 10
   ```

   The `10` is in whole units of your currency, such as rupees. Where 10 buys a lot, as with euros or dinars, use `1` or `0.5`.

The first run only notes the purchases you already have, in `round-up.json`. Each later run rounds up what is new in this budget month. Run it once a day. A purchase logged after the last run of a month is left out, and so is one in a category with too little left.

To take it all back, open **Settings**, **Apps**, **What it changed** and choose **Pause and undo everything**.
