// The launch film's stories, each in a phone's width. page.js runs first.
// launch.ts lists them, with the moments each clip marks and what the agent does between its parts.
const shot = file => browse.screenshot({ path: tmp + "/" + file + ".png", scale: "device" });
const settled = () => page.evaluate(() => document.fonts.ready.then(() => true));

// A weekend away, entered by the owner. In the film the agent tags the lot, adds one more bill and totals it.
const trip = [
  ["2026-12-11", "IndiGo", "Vacation", "HDFC Millennia", 9840],
  ["2026-12-11", "Uber", "Transport", "ICICI Coral", 890],
  ["2026-12-11", "Airbnb", "Vacation", "HDFC Millennia", 12600],
  ["2026-12-11", "Scooter rental", "Transport", "Cash", 800],
  ["2026-12-11", "Susegad Café", "Eating out", "ICICI Coral", 1450],
  ["2026-12-12", "Uber", "Transport", "ICICI Coral", 760],
  ["2026-12-12", "Anjuna flea market", "Shopping", "Cash", 1900],
  ["2026-12-12", "Grande Island scuba", "Vacation", "HDFC Millennia", 4500],
];
const away = ["tag", "add", "trip", "undo"].includes(name);

if (part === "prepare") {
  if (away) {
    const saved = await page.evaluate(async trip => {
      const read = async path => (await fetch("/api/v1/" + path)).json();
      const [{ accounts }, { categories }] = await Promise.all([read("accounts"), read("categories")]);
      const id = (rows, name) => rows.find(row => row.name === name).id;
      const replies = [];
      // The recorder's clock stands still, so a day's entries are listed by ID. These keep the last one entered on top.
      for (const [i, [date, payeeName, category, account, rupees]] of trip.entries()) {
        const reply = await fetch("/api/v1/transactions", { method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ id: "7a2b6c1e-0000-4000-8000-00000000000" + (i + 1), accountId: id(accounts, account), categoryId: id(categories, category), payeeName, amountCents: -rupees * 100, date }) });
        replies.push(reply.status);
      }
      return replies;
    }, trip);
    if (saved.some(status => status !== 201)) throw new Error("Could not enter the trip: " + saved);
  }
} else if (part === "ready") {
  // The last thing before a clip records. What the agent did in the meantime shows after a reload.
  if (away) {
    await page.reload();
    await page.waitForSelector("main h1");
    await settled();
    await hideScrollbars();
  }
  if (name === "tag" || name === "add") {
    await page.evaluate(() => [...document.querySelectorAll("main .sticky")].find(day => day.textContent.includes("Sat 12 Dec")).scrollIntoView({ block: "start" }));
  } else if (name === "goals") {
    await page.evaluate(() => document.querySelector('[aria-label="Monthly contribution for Vacation"]').scrollIntoView({ block: "center" }));
  }
  // A phone shows its scrollbar for a moment after the page loads.
  await wait(1500);
  await mark();
} else if (name === "plan") {
  await expectText("₹12,500");
  await wait(700);
  await mark.press(); // tap
  await mark("AFTER FUNDING"); // sheet
  await click(text("Plan this money"), 260);
  await expectText("AFTER FUNDING");
  await wait(1750);
  await mark.press(); // apply
  await mark("ALL MONEY ASSIGNED"); // done
  await click(text("Apply plan"), 320);
  await expectText("ALL MONEY ASSIGNED");
  await wait(2200);
} else if (name === "log") {
  await expectText("₹17,071");
  await wait(700);
  await mark.press(); // tap
  await click(page.getByRole("button", { name: "Log expense" }), 260);
  await wait(600);
  await click(input("#qa-amount"), 240);
  await page.keyboard.type("340", { delay: 120 });
  await mark(); // amount
  await wait(260);
  await click(input("#qa-payee"), 240);
  await page.keyboard.type("Swig", { delay: 105 });
  await wait(320);
  await mark("Remembered"); // remembered
  await click(page.getByRole("option", { name: "Swiggy" }), 260);
  await expectText("Remembered");
  await wait(1300);
  await mark.press(); // save
  await mark("16,731"); // saved
  await click(input("[role=dialog] button[type=submit]"), 320);
  await expectText("₹16,731");
  await wait(2400);
} else if (name === "what-if") {
  await expectText("₹17,071");
  await wait(700);
  await mark.press(); // tap
  await click(text("What if?"), 260);
  await wait(600);
  await click(input("[role=dialog] input"), 240);
  await page.keyboard.type("49999", { delay: 95 });
  await mark(); // price
  await wait(350);
  const choices = input("[role=dialog] select");
  await click(choices.nth(1), 300, "Shopping");
  await wait(600);
  await mark("About 210 days later"); // answer
  await click(choices.nth(2), 300, "Vacation · ₹60,000");
  await expectText("About 210 days later");
  await wait(2600);
} else if (name === "tag") {
  if (part === "clip") {
    await wait(900);
    await mark(); // asked
    await mark("\\bgoa\\b"); // tagged
  } else {
    await page.waitForFunction(() => (document.querySelector("main").innerText.match(/\bgoa\b/g) ?? []).length === 8, null, { timeout: 3000 });
    await wait(2600);
  }
} else if (name === "add") {
  if (part === "clip") {
    await wait(900);
    await mark(); // asked
    await mark("Baga Beach Shack"); // logged
  } else {
    await expectText("Baga Beach Shack");
    await wait(2200);
  }
} else if (name === "trip") {
  if (part === "clip") {
    await wait(900);
    await mark(); // asked
    await mark("Goa trip"); // saved
  } else if (part === "saved") {
    await page.waitForFunction(() => document.body.innerText.includes("Goa trip"), null, { timeout: 10000 });
    await wait(1100);
    await mark.press(); // tap
    await mark("NET SPENDING"); // report
    await click(text("Goa trip"), 300);
    await expectText("Merchants");
    await wait(2600);
  }
} else if (name === "undo") {
  await expectText("Tag transactions");
  await wait(900);
  await mark.press(); // tap
  await mark("Undone"); // undone
  await click(page.getByRole("button", { name: /^Undo: Tag transactions/ }), 300);
  await expectText("Undid: Tag transactions");
  await wait(2600);
} else if (name === "bills") {
  await expectText("₹3,828");
  await wait(800);
  await mark.press(); // tap
  await mark("2,649"); // paid
  await click(input('[aria-label="Mark ACT Fibernet paid"]'), 300);
  await expectText("₹2,649");
  await wait(2400);
} else if (name === "goals") {
  await wait(800);
  const monthly = input('[aria-label="Monthly contribution for Vacation"]');
  await mark.press(); // tap
  await mark("Funded by 1 Mar 2027"); // sooner
  await click(monthly, 300);
  await monthly.fill("14000");
  await expectText("Funded by 1 Mar 2027");
  await wait(2400);
} else if (name === "looks") {
  // The four themes, each in light and dark. The app reads both choices before it first paints.
  for (const look of ["original", "ledger", "soft", "plain"]) for (const shade of ["light", "dark"]) {
    await page.evaluate(({ look, shade }) => {
      localStorage.setItem("worthnook_look", look);
      localStorage.setItem("worthnook_theme", shade);
    }, { look, shade });
    await page.reload();
    await expectText("₹17,071");
    await settled();
    await wait(900);
    await shot(`looks-${look}-${shade}`);
  }
} else {
  await expectText("Choose a file");
  await wait(600);
  await shot(name);
}
