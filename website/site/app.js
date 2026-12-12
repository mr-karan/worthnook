const theme = document.querySelector("#theme");
const preference = matchMedia("(prefers-color-scheme: dark)");
const root = document.documentElement;
const key = "worthnook-site-theme";

const isDark = () => root.dataset.theme ? root.dataset.theme === "dark" : preference.matches;

function labelTheme() {
  theme.setAttribute("aria-label", isDark() ? "Switch to light theme" : "Switch to dark theme");
}

try {
  const saved = localStorage.getItem(key);
  if (saved === "light" || saved === "dark") root.dataset.theme = saved;
} catch { /* The system theme works without storage. */ }

theme.hidden = false;
labelTheme();
preference.addEventListener("change", labelTheme);
theme.addEventListener("click", () => {
  root.dataset.theme = isDark() ? "light" : "dark";
  labelTheme();
  try { localStorage.setItem(key, root.dataset.theme); } catch { /* Use this page only. */ }
});

const money = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 });
const log = document.querySelector("#log");
log.parentElement.hidden = false;
log.addEventListener("click", () => {
  const logged = log.closest(".ledger").classList.toggle("logged");
  const lunch = logged ? 340 : 0;
  const dining = 2160 - lunch;
  document.querySelector("#available").textContent = money.format(dining);
  document.querySelector("#total").textContent = money.format(8240 - lunch);
  document.querySelector("#result").textContent = money.format(dining) + " left for eating out";
  document.querySelector("#dinner-start").textContent = money.format(dining);
  document.querySelector("#dinner-left").textContent = money.format(dining - 679);
  log.textContent = logged ? "Undo" : "Log lunch";
});

const copy = document.querySelector("#copy");
if (navigator.clipboard) {
  copy.hidden = false;
  copy.addEventListener("click", async () => {
    const command = document.querySelector(".command code");
    try {
      await navigator.clipboard.writeText(command.textContent);
      copy.textContent = "Copied";
    } catch {
      getSelection()?.selectAllChildren(command);
      copy.textContent = "Selected";
    }
  });
}
