// Executed by Browse inside the tab's relay. Only the pointer is added to the page.
const wait = ms => page.waitForTimeout(ms);
const poster = () => browse.screenshot({ path: tmp + "/poster.png", scale: "device" });
const text = label => page.getByText(label, { exact: true }).first();
const input = selector => page.locator(selector);
const expectText = label => page.waitForFunction(s => document.body.innerText.includes(s), label, { timeout: 3000 });

async function cursor(x, y, duration, click) {
  await page.evaluate(async ({x, y, duration, click}) => {
    let point = document.getElementById("demo-pointer");
    if (!point) {
      point = document.createElement("div");
      point.id = "demo-pointer";
      Object.assign(point.style, { position: "fixed", left: "0", top: "0", pointerEvents: "none", zIndex: "2147483647" });
      point.innerHTML = '<svg width="25" height="30" viewBox="0 0 25 30"><path fill="#172325" stroke="white" stroke-width="2" stroke-linejoin="round" d="M2 2L3 24L9 18L14 28L19 25L14 16L23 15Z"/></svg>';
      document.documentElement.append(point);
    }
    const transform = "translate(" + x + "px," + y + "px)";
    if (duration) await point.animate([{transform:point.style.transform}, {transform}],
      {duration, easing:"cubic-bezier(.42,0,.23,1)"}).finished;
    point.style.transform = transform;
    if (click) {
      const ring = document.createElement("div");
      Object.assign(ring.style, { position:"absolute", left:"-20px", top:"-20px", width:"40px", height:"40px",
        border:"3px solid #0ca991", borderRadius:"50%" });
      point.prepend(ring);
      ring.animate([{transform:"scale(.25)", opacity:1}, {transform:"scale(1.35)", opacity:0}], 420).finished.then(() => ring.remove());
    }
  }, {x, y, duration, click});
}

async function click(target, duration = 620, option) {
  const box = await target.boundingBox();
  if (!box) throw new Error("Missing control");
  const x = Math.round(box.x + box.width / 2), y = Math.round(box.y + box.height / 2);
  await cursor(x, y, duration, true);
  if (option) await target.selectOption({ label: option });
  else await page.mouse.click(x, y);
}

if (part === "still") {
  if (name === "cash-flow") {
    await page.selectOption('[aria-label="Account"]', { label: "HDFC Savings" });
    await wait(350);
    await page.selectOption('[aria-label="Expected income"]', "all");
    await page.click("main h1");
    await wait(450);
  }
  await expectText({ reports: "₹25,000", household: "Mira Rao", "cash-flow": "Index fund SIP" }[name]);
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
  await wait(950);
  await click(text("Plan payday"));
  await wait(390);
  await cursor(684, 250, 520);
  await wait(430);
  await poster();
  await click(text("Apply plan"), 850);
  await page.waitForSelector('[data-slot="ready-to-assign"][data-state=zero]');
  await wait(380);
  await cursor(450, 170, 740);
  await wait(1200);
} else if (name === "what-if") {
  await cursor(720, 170, 0);
  await wait(520);
  await click(text("What if?"));
  await wait(410);
  await click(input('[role=dialog] input'));
  await page.keyboard.type("9000", {delay: 130});
  await wait(300);
  const choices = input('[role=dialog] select');
  await click(choices.nth(1), 620, "Eating out");
  await wait(870);
  await click(choices.nth(2), 600, "Vacation · ₹60,000");
  await expectText("About 15 days later");
  await wait(400);
  await cursor(687, 520, 700);
  await wait(500);
  await poster();
  await wait(1050);
} else if (name === "bills") {
  await cursor(482, 171, 0);
  await wait(900);
  await click(input('[aria-label="Mark ACT Fibernet paid"]'), 980);
  await expectText("₹2,649");
  await wait(420);
  await cursor(482, 171, 980);
  await wait(350);
  await poster();
  await wait(910);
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
  await page.waitForFunction(() => document.querySelector('[aria-label="Activity register"]').innerText.includes("Swiggy") &&
    document.querySelector('[aria-label="Activity register"]').innerText.includes("₹340"));
  await wait(700);
  await poster();
  await wait(900);
}
