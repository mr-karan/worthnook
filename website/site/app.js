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

const copy = document.querySelector("#copy");
if (copy && navigator.clipboard) {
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
