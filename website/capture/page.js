// Executed by Browse inside the tab's relay, before stories.js or launch.js. The pointer is the only thing a site story adds to the page.
const wait = ms => page.waitForTimeout(ms);
const poster = () => browse.screenshot({ path: tmp + "/poster.png", scale: "device" });
const text = label => page.getByText(label, { exact: true }).first();
const input = selector => page.locator(selector);
const expectText = label => page.waitForFunction(s => document.body.innerText.includes(s), label, { timeout: 3000 });

// A phone has no pointer. Its clip shows only the tap.
const touch = mobile;
async function cursor(x, y, duration, click) {
  if (part === "still") return;
  await page.evaluate(async ({x, y, duration, click, touch}) => {
    let point = document.getElementById("demo-pointer");
    if (!point) {
      point = document.createElement("div");
      point.id = "demo-pointer";
      Object.assign(point.style, { position: "fixed", left: "0", top: "0", pointerEvents: "none", zIndex: "2147483647" });
      if (!touch) point.innerHTML = '<svg width="25" height="30" viewBox="0 0 25 30"><path fill="#172325" stroke="white" stroke-width="2" stroke-linejoin="round" d="M2 2L3 24L9 18L14 28L19 25L14 16L23 15Z"/></svg>';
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
  }, {x, y, duration, click, touch});
}

async function click(target, duration = 620, option) {
  const box = await target.boundingBox();
  if (!box) throw new Error("Missing control");
  const x = Math.round(box.x + box.width / 2), y = Math.round(box.y + box.height / 2);
  await cursor(x, y, duration, true);
  if (option) await target.selectOption({ label: option });
  else await page.mouse.click(x, y);
}

// Linux and Windows draw a scrollbar that takes room from the page. macOS and phones do not. A reload brings it back.
const hideScrollbars = () => page.evaluate(() => {
  const sheet = new CSSStyleSheet();
  sheet.replaceSync("* { scrollbar-width: none !important; } ::-webkit-scrollbar { display: none; }");
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
});
await hideScrollbars();

// The launch film times its cut by this square. Each moment gives it the next of eight colors, and launch.ts reads
// the frame where that happened and paints the square out. With [shows], the moment is when the page first shows that pattern.
// mark.press() makes it the next press on the page. Ask for both before the click(): asked for after it, a moment comes a few frames late.
const mark = (shows, press = false) => page.evaluate(({ shows, press }) => {
  const next = () => {
    let square = document.getElementById("demo-mark");
    if (!square) {
      square = document.createElement("div");
      square.id = "demo-mark";
      Object.assign(square.style, { position: "fixed", left: "2px", top: "2px", width: "8px", height: "8px", pointerEvents: "none", zIndex: "2147483647" });
      document.documentElement.append(square);
    }
    const count = Number(square.dataset.count ?? -1) + 1;
    square.dataset.count = count;
    square.style.background = `rgb(${count & 4 ? 255 : 0}, ${count & 2 ? 255 : 0}, ${count & 1 ? 255 : 0})`;
  };
  if (press) return addEventListener("pointerdown", next, { capture: true, once: true });
  const pattern = new RegExp(shows), seen = () => pattern.test(document.body.innerText);
  if (!shows || seen()) return next();
  const watcher = new MutationObserver(() => {
    if (!seen()) return;
    watcher.disconnect();
    next();
  });
  watcher.observe(document.body, { subtree: true, childList: true, characterData: true });
}, { shows: shows ?? "", press });
mark.press = () => mark("", true);
