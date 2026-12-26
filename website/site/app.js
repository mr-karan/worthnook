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

if (navigator.clipboard) {
  for (const copy of document.querySelectorAll(".copy")) {
    const code = copy.parentElement.querySelector("code");
    copy.hidden = false;
    copy.setAttribute("aria-live", "polite");
    copy.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(code.textContent.trimEnd());
        copy.textContent = "Copied";
      } catch {
        getSelection()?.selectAllChildren(code);
        copy.textContent = "Selected";
      }
    });
  }
}
