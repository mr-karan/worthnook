(() => {
  const root = document.documentElement;
  const THEME_KEY = "worthnook-site-theme";

  function applyTheme(choice) {
    if (choice === "light" || choice === "dark") {
      root.dataset.theme = choice;
    } else {
      delete root.dataset.theme;
    }
    const button = document.querySelector("[data-theme-toggle]");
    if (button) {
      const dark =
        choice === "dark" ||
        (!choice && window.matchMedia("(prefers-color-scheme: dark)").matches);
      button.setAttribute("aria-label", dark ? "Switch to light theme" : "Switch to dark theme");
      button.setAttribute("aria-pressed", String(dark));
      const label = button.querySelector("[data-theme-icon]");
      if (label) label.textContent = dark ? "☀" : "☾";
    }
  }

  try {
    applyTheme(localStorage.getItem(THEME_KEY));
  } catch {
    applyTheme(null);
  }

  const themeButton = document.querySelector("[data-theme-toggle]");
  if (themeButton) {
    themeButton.addEventListener("click", () => {
      const currentlyDark =
        root.dataset.theme === "dark" ||
        (!root.dataset.theme && window.matchMedia("(prefers-color-scheme: dark)").matches);
      const next = currentlyDark ? "light" : "dark";
      try {
        localStorage.setItem(THEME_KEY, next);
      } catch {
        // Ignore storage restrictions.
      }
      applyTheme(next);
    });
  }

  // Interactive hero stage tabs
  const tabs = Array.from(document.querySelectorAll("[data-stage-tab]"));
  const panels = Array.from(document.querySelectorAll("[data-stage-panel]"));
  const urlBar = document.querySelector("[data-stage-url]");
  const URL_MAP = {
    plan: "worthnook.mrkaran.dev/app/plan",
    bills: "worthnook.mrkaran.dev/app/bills",
    quicklog: "worthnook.mrkaran.dev/app/activity",
    ask: "worthnook.mrkaran.dev/app/ask",
  };

  function selectTab(name) {
    for (const tab of tabs) {
      const active = tab.dataset.stageTab === name;
      tab.setAttribute("aria-selected", String(active));
      tab.tabIndex = active ? 0 : -1;
    }
    for (const panel of panels) {
      panel.hidden = panel.dataset.stagePanel !== name;
    }
    if (urlBar && URL_MAP[name]) {
      urlBar.textContent = URL_MAP[name];
    }
  }

  for (const tab of tabs) {
    tab.addEventListener("click", () => selectTab(tab.dataset.stageTab));
    tab.addEventListener("keydown", (event) => {
      const index = tabs.indexOf(tab);
      if (event.key === "ArrowDown" || event.key === "ArrowRight") {
        event.preventDefault();
        const next = tabs[(index + 1) % tabs.length];
        next.focus();
        selectTab(next.dataset.stageTab);
      } else if (event.key === "ArrowUp" || event.key === "ArrowLeft") {
        event.preventDefault();
        const prev = tabs[(index - 1 + tabs.length) % tabs.length];
        prev.focus();
        selectTab(prev.dataset.stageTab);
      }
    });
  }

  // Interactive Quick Log samples inside the hero stage
  const QUICK_SAMPLES = {
    swiggy: {
      line: "swiggy 340 yesterday hdfc",
      amount: "-₹340",
      payee: "Swiggy",
      category: "Eating out",
      account: "HDFC Millennia",
      date: "Yesterday",
      source: "Payee memory matched Swiggy → Eating out (overrides model guess)",
    },
    act: {
      line: "act fibernet 1179 today millennia",
      amount: "-₹1,179",
      payee: "ACT Fibernet",
      category: "Internet & phone",
      account: "HDFC Millennia",
      date: "Today",
      source: "Payee memory matched ACT Fibernet → Internet & phone",
    },
    uber: {
      line: "uber 245 cash",
      amount: "-₹245",
      payee: "Uber",
      category: "Transport",
      account: "Cash",
      date: "Today",
      source: "Static merchant dictionary matched Uber → Transport",
    },
    salary: {
      line: "+145000 acme payroll savings",
      amount: "+₹1,45,000",
      payee: "Acme Corp payroll",
      category: "Salary (Ready to Assign)",
      account: "HDFC Savings",
      date: "Today",
      source: "Positive sign marks inflow to Ready to Assign",
    },
  };

  const sampleButtons = Array.from(document.querySelectorAll("[data-ql-sample]"));
  for (const btn of sampleButtons) {
    btn.addEventListener("click", () => {
      const data = QUICK_SAMPLES[btn.dataset.qlSample];
      if (!data) return;
      for (const other of sampleButtons) {
        other.setAttribute("aria-pressed", String(other === btn));
      }
      const set = (selector, text) => {
        const el = document.querySelector(selector);
        if (el) el.textContent = text;
      };
      set("[data-ql-line]", data.line);
      set("[data-ql-amount]", data.amount);
      set("[data-ql-payee]", data.payee);
      set("[data-ql-category]", data.category);
      set("[data-ql-account]", data.account);
      set("[data-ql-date]", data.date);
      set("[data-ql-source]", data.source);
    });
  }

  // Interactive "Mark paid" preview in the Bills section
  const billPayBtn = document.querySelector("[data-bill-toggle]");
  if (billPayBtn) {
    billPayBtn.addEventListener("click", () => {
      const paid = billPayBtn.dataset.paid === "true";
      const next = !paid;
      billPayBtn.dataset.paid = String(next);
      billPayBtn.textContent = next ? "Paid · Reset" : "Mark paid";
      const dueText = document.querySelector("[data-bill-act-sub]");
      if (dueText) {
        dueText.textContent = next
          ? "Booked to HDFC Millennia · next due next month"
          : "Due in 2 days · HDFC Millennia · Covered";
      }
      const totalDue = document.querySelector("[data-bills-remaining]");
      if (totalDue) {
        totalDue.textContent = next ? "₹4,148 left due" : "₹5,327 left due";
      }
    });
  }

  // Copy self-host snippet
  const copyBtn = document.querySelector("[data-copy-compose]");
  const codeBlock = document.querySelector("[data-compose-source]");
  if (copyBtn && codeBlock) {
    copyBtn.addEventListener("click", async () => {
      const text = codeBlock.textContent || "";
      try {
        await navigator.clipboard.writeText(text.trim() + "\n");
        copyBtn.textContent = "Copied";
        window.setTimeout(() => {
          copyBtn.textContent = "Copy";
        }, 1800);
      } catch {
        copyBtn.textContent = "Select to copy";
      }
    });
  }
})();
