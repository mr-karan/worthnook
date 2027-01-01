// The site's stories. page.js runs first and gives them the pointer.
if (part === "prepare") {
  if (name === "apps") {
    // Typing in the token field would open the browser's password manager over the page.
    await page.evaluate(token => {
      document.querySelector("#server").value = location.origin;
      document.querySelector("#token").value = token;
      document.querySelector("#connect").requestSubmit();
    }, token);
    await expectText("Groceries");
    await input("#group").selectOption({ label: "Everyday" });
    await page.evaluate(() => document.activeElement.blur());
    await wait(300);
  } else if (name === "bills") {
    // One bill due soon and one later. Paying the first moves each card up by one place, so one crop suits both states.
    await input('[aria-label="Mark Bescom paid"]').click();
    await expectText("₹1,828");
    await page.reload();
    await expectText("₹1,828");
    await wait(500);
  } else if (name === "what-if") {
    await text("What if?").click();
    await input("[role=dialog] input").fill("8000");
    const choices = input("[role=dialog] select");
    await choices.nth(1).selectOption({ label: "Eating out" });
    await choices.nth(2).selectOption({ label: "Emergency fund · ₹3,09,355" });
    await expectText("takes money from the Emergency fund goal");
    // The dialog shrinks while it checks a new price. Hold its height so the page behind stays covered in the clip.
    if (!mobile) await page.evaluate(() => { const dialog = document.querySelector("[role=dialog]"); dialog.style.minHeight = dialog.offsetHeight + "px"; });
    await wait(600);
  }
  // A phone shows its scrollbar for a moment after the page loads.
  if (mobile) await wait(1500);
} else if (["plan", "cash-flow", "reports", "household", "apps"].includes(name)) {
  if (name === "cash-flow") {
    await page.selectOption('[aria-label="Account"]', { label: "HDFC Savings" });
    await page.click("main h1");
    await wait(450);
  }
  await expectText({ plan: "₹12,500", reports: "₹25,000", household: "Mira Rao", apps: "Eating out", "cash-flow": "Index fund SIP" }[name]);
  await poster();
} else if (name === "hero" && part === "still") {
  await expectText("₹17,071");
  await poster();
} else if (name === "hero" || name === "phone-log") {
  const phone = name === "phone-log";
  await expectText("₹17,071");
  if (!phone) await poster();
  await cursor(phone ? 174 : 517, phone ? 205 : 210, 0);
  await wait(850);
  await click(page.getByRole("button", { name: "Log expense" }), 760);
  await wait(520);
  await click(input("#qa-amount"), 580);
  await page.keyboard.type("340", {delay: 145});
  await wait(320);
  await click(input("#qa-payee"));
  await page.keyboard.type("Swig", {delay: 110});
  await wait(340);
  await click(page.getByRole("option", {name:"Swiggy"}), 440);
  await wait(350);
  await click(input("#qa-category"));
  await wait(330);
  await page.keyboard.type("eat", {delay: 100});
  await wait(360);
  await click(page.getByRole("option", {name:/Eating out/}), 420);
  await wait(600);
  if (phone) await poster();
  await click(input('[role=dialog] button[type=submit]'), 770);
  await expectText("₹16,731");
  await wait(460);
  await cursor(phone ? 174 : 517, phone ? 205 : 210, 780);
  await wait(1050);
} else if (name === "payday") {
  await cursor(450, 170, 0);
  await poster();
  if (mobile) return;
  await wait(950);
  await click(text("Plan this money"));
  await wait(390);
  await cursor(684, 250, 520);
  await wait(430);
  await click(text("Apply plan"), 850);
  await page.waitForSelector('[data-slot="ready-to-assign"][data-state=zero]');
  await wait(380);
  await cursor(450, 170, 740);
  await wait(1200);
} else if (name === "what-if") {
  await cursor(720, 520, 0);
  await wait(900);
  await click(input("[role=dialog] input"));
  await page.keyboard.press("Home");
  await page.keyboard.press("Shift+ArrowRight");
  await wait(250);
  await page.keyboard.type("9");
  await wait(900);
  await click(input("[role=dialog] select").nth(2), 600, "Vacation · ₹60,000");
  await expectText("About 15 days later");
  await wait(400);
  await cursor(687, 520, 700);
  await wait(500);
  await poster();
  await wait(1050);
} else if (name === "bills") {
  await cursor(482, 171, 0);
  await expectText("Netflix");
  await poster();
  if (mobile) return;
  await wait(900);
  await click(input('[aria-label="Mark ACT Fibernet paid"]'), 980);
  await expectText("₹61,897 paid");
  await wait(420);
  await cursor(482, 171, 980);
  await wait(1260);
} else if (name === "goals") {
  await cursor(984, 312, 0);
  await wait(1150);
  const monthly = input('[aria-label="Monthly contribution for Vacation"]');
  await click(monthly);
  await monthly.fill("14000");
  await expectText("Funded by 1 Mar 2027");
  await wait(450);
  await cursor(984, 312, 640);
  await wait(480);
  await poster();
  await wait(900);
} else if (name === "agent") {
  await page.waitForFunction(() => /Swiggy[^]*₹340/.test(document.querySelector("main").innerText));
  await wait(700);
  await poster();
  await wait(900);
}
