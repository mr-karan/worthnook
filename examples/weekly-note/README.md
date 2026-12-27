# Weekly note

An example Worthnook app that tells you what you spent in the last seven days, how that compares with the seven before, and where most of it went. It reads reports and nothing else.

You need [Bun](https://bun.sh) or Node.js 22 or later, and a Worthnook server. There is nothing to install.

1. In **Settings**, open **Apps** and choose **Add app**. Set **Reports** to **Read** and leave the rest on **No access**.
2. In this folder, run this, paste the token and press Enter. It stays hidden, and out of your shell's history.

   ```sh
   stty -echo; read -r WORTHNOOK_TOKEN; stty echo; export WORTHNOOK_TOKEN
   ```

3. Put in your server's address and run the app. It prints the note.

   ```sh
   export WORTHNOOK_URL=https://budget.example.com
   bun weekly-note.mjs
   ```

4. To get it on your phone, set `NTFY_URL` to a topic on your own [ntfy](https://ntfy.sh) server, such as `https://ntfy.example.com/budget`. Then run the app once a week from cron or a systemd timer.

On the public ntfy.sh server, anyone who guesses the topic's name can read the note.
