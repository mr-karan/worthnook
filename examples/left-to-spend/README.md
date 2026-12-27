# Left to spend

An example Worthnook app for a screen on the wall. It shows what is left in each category and changes when someone at home logs a purchase. It reads the plan and nothing else.

It is one web page with nothing to install.

1. In **Settings**, open **Apps** and choose **Add app**. Set **Plan** to **Read** and leave the rest on **No access**.
2. Download [`index.html`](index.html) and open it in a browser.
3. Enter your server's address and the token, then choose the categories to show.

The page doesn't save the token, so it asks again after a reload. The address bar keeps the server and the group you chose.

If you put the page on a web server, use HTTPS for both that server and Worthnook. A browser stops an HTTPS page from reading an HTTP one.

The [apps guide](https://worthnook.app/docs/apps/) covers access, amounts and live changes.
