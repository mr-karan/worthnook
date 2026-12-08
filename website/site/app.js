(() => {
  "use strict";

  const root = document.documentElement;
  root.classList.add("js");

  const $ = (selector, scope = document) => scope.querySelector(selector);
  const $$ = (selector, scope = document) => Array.from(scope.querySelectorAll(selector));
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const canObserve = "IntersectionObserver" in window;
  const wait = (ms) => new Promise((resolve) => window.setTimeout(resolve, ms));

  const inr = new Intl.NumberFormat("en-IN");
  const money = (amount) => (amount < 0 ? "−₹" : "₹") + inr.format(Math.abs(amount));

  /** Swap text and replay the short rise that marks a changed figure. */
  function setText(el, text) {
    if (!el || el.textContent === text) return;
    el.textContent = text;
    el.classList.remove("tick");
    void el.offsetWidth;
    el.classList.add("tick");
  }

  function setTone(el, tone) {
    if (!el) return;
    if (tone) el.dataset.tone = tone;
    else delete el.dataset.tone;
  }

  function icon(name, className) {
    const NS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("class", className);
    svg.setAttribute("aria-hidden", "true");
    const use = document.createElementNS(NS, "use");
    use.setAttribute("href", `#i-${name}`);
    svg.append(use);
    return svg;
  }

  // ---------- Theme ----------
  const THEME_KEY = "worthnook-site-theme";
  const systemDark = window.matchMedia("(prefers-color-scheme: dark)");
  const themeButton = $("[data-theme-toggle]");

  const isDark = () => (root.dataset.theme ? root.dataset.theme === "dark" : systemDark.matches);

  function labelThemeButton() {
    if (!themeButton) return;
    themeButton.setAttribute("aria-label", isDark() ? "Switch to light theme" : "Switch to dark theme");
  }

  try {
    const saved = localStorage.getItem(THEME_KEY);
    if (saved === "light" || saved === "dark") root.dataset.theme = saved;
  } catch {
    // Storage can be blocked. The system theme still applies.
  }
  labelThemeButton();
  systemDark.addEventListener("change", labelThemeButton);

  if (themeButton) {
    themeButton.addEventListener("click", () => {
      const next = isDark() ? "light" : "dark";
      root.dataset.theme = next;
      try {
        localStorage.setItem(THEME_KEY, next);
      } catch {
        // The choice lasts for this page view only.
      }
      labelThemeButton();
    });
  }

  // ---------- Mobile menu ----------
  const menuToggle = $("[data-menu-toggle]");
  const menuPanel = $("[data-menu-panel]");

  if (menuToggle && menuPanel) {
    const setMenu = (open) => {
      menuToggle.setAttribute("aria-expanded", String(open));
      menuToggle.setAttribute("aria-label", open ? "Close menu" : "Open menu");
      menuPanel.classList.toggle("is-open", open);
      menuPanel.inert = !open;
      document.body.classList.toggle("menu-open", open);
    };

    menuToggle.addEventListener("click", () => {
      setMenu(menuToggle.getAttribute("aria-expanded") !== "true");
    });
    menuPanel.addEventListener("click", (event) => {
      if (event.target.closest("a")) setMenu(false);
    });
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && menuToggle.getAttribute("aria-expanded") === "true") {
        setMenu(false);
        menuToggle.focus();
      }
    });
    window.matchMedia("(min-width: 960px)").addEventListener("change", (event) => {
      if (event.matches) setMenu(false);
    });
  }

  // ---------- Current section in the nav ----------
  const navLinks = $$(".nav-link[href^='#']");
  if (canObserve && navLinks.length) {
    const visible = new Set();
    const spy = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) visible.add(entry.target.id);
          else visible.delete(entry.target.id);
        }
        for (const link of navLinks) {
          if (visible.has(link.hash.slice(1))) link.setAttribute("aria-current", "location");
          else link.removeAttribute("aria-current");
        }
      },
      { rootMargin: "-45% 0px -50% 0px" },
    );
    for (const link of navLinks) {
      const section = document.getElementById(link.hash.slice(1));
      if (section) spy.observe(section);
    }
  }

  // ---------- Scroll reveals, once each ----------
  const revealTargets = $$("[data-reveal]");
  if (!canObserve) {
    for (const el of revealTargets) el.classList.add("is-in");
  } else {
    const revealer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          entry.target.classList.add("is-in");
          revealer.unobserve(entry.target);
        }
      },
      { rootMargin: "0px 0px -8% 0px", threshold: 0.08 },
    );
    for (const el of revealTargets) revealer.observe(el);
  }

  // ---------- Tagline: words light up one at a time as a line sweeps them ----------
  const tagline = $("[data-tagline]");
  if (tagline) {
    const sentence = tagline.textContent.trim().split(/\s+/);
    const spoken = document.createElement("span");
    spoken.className = "sr-only";
    spoken.textContent = sentence.join(" ");
    const shown = document.createElement("span");
    shown.setAttribute("aria-hidden", "true");
    const words = sentence.map((text, index) => {
      const word = document.createElement("span");
      word.className = "word";
      word.textContent = text;
      if (index) shown.append(" ");
      shown.append(word);
      return word;
    });
    tagline.replaceChildren(spoken, shown);

    if (reduceMotion.matches || !canObserve) {
      for (const word of words) word.classList.add("is-on");
    } else {
      // Each word gets a mark: its line's top, plus how far along the line it sits.
      // A word lights when the trigger line passes its mark, so a line fills left to right.
      // PACE stretches the sweep, so the sentence takes longer than its own height to read in.
      const PACE = 1.5;
      let marks = [];
      const measure = () => {
        const box = tagline.getBoundingClientRect();
        const width = box.width || 1;
        marks = words.map((word) => {
          const rect = word.getBoundingClientRect();
          return (rect.top - box.top + ((rect.left - box.left) / width) * rect.height) * PACE;
        });
      };

      let queued = false;
      const paint = () => {
        queued = false;
        const line = window.innerHeight * 0.7 - tagline.getBoundingClientRect().top;
        words.forEach((word, index) => word.classList.toggle("is-on", marks[index] < line));
      };
      const onScroll = () => {
        if (queued) return;
        queued = true;
        window.requestAnimationFrame(paint);
      };

      new IntersectionObserver(
        ([entry]) => {
          if (entry.isIntersecting) window.addEventListener("scroll", onScroll, { passive: true });
          else window.removeEventListener("scroll", onScroll);
          onScroll();
        },
        { rootMargin: "25% 0px 25% 0px" },
      ).observe(tagline);

      new ResizeObserver(() => {
        measure();
        onScroll();
      }).observe(tagline);
      if (document.fonts) document.fonts.ready.then(measure);
      measure();
      paint();
    }
  }

  // ---------- Hero preview tabs ----------
  const tabs = $$("[data-stage-tab]");
  const panels = $$("[data-stage-panel]");
  const urlBar = $("[data-stage-url]");

  function selectTab(name) {
    for (const tab of tabs) {
      const active = tab.dataset.stageTab === name;
      tab.setAttribute("aria-selected", String(active));
      tab.tabIndex = active ? 0 : -1;
    }
    for (const panel of panels) panel.hidden = panel.dataset.stagePanel !== name;
    if (urlBar) urlBar.textContent = `nook.tail8f3c.ts.net/app/${name}`;
  }

  tabs.forEach((tab, index) => {
    tab.addEventListener("click", () => selectTab(tab.dataset.stageTab));
    tab.addEventListener("keydown", (event) => {
      const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[event.key];
      let next = null;
      if (step) next = tabs[(index + step + tabs.length) % tabs.length];
      else if (event.key === "Home") next = tabs[0];
      else if (event.key === "End") next = tabs[tabs.length - 1];
      if (!next) return;
      event.preventDefault();
      next.focus();
      selectTab(next.dataset.stageTab);
    });
  });

  // ---------- Envelopes: covered card spend moves into the payment envelope ----------
  const flow = $("[data-flow]");
  if (flow) {
    const START = { groceries: 5417, eating: 1198, payment: 14826, owed: 14826 };
    const BUYS = {
      a: { amount: 653, envelope: "groceries" },
      b: { amount: 1836, envelope: "eating" },
    };
    const chosen = { a: false, b: false };
    const value = (key) => $(`[data-flow-value="${key}"]`, flow);
    const pill = $("[data-flow-pill]", flow);
    const link = $(".flow-link", flow);

    const render = () => {
      const state = { ...START };
      let moved = 0;
      let gap = 0;
      for (const [key, buy] of Object.entries(BUYS)) {
        if (!chosen[key]) continue;
        const covered = Math.min(buy.amount, Math.max(state[buy.envelope], 0));
        state[buy.envelope] -= buy.amount;
        state.payment += covered;
        state.owed += buy.amount;
        moved += covered;
        gap += buy.amount - covered;
      }

      setText(value("groceries"), money(state.groceries));
      setText(value("eating"), money(state.eating));
      setTone(value("eating"), state.eating < 0 ? "bad" : null);
      setText(value("payment"), money(state.payment));
      setText(value("owed"), money(state.owed));
      setText(value("gap"), money(gap));
      setTone(value("gap"), gap > 0 ? "bad" : null);

      setText(pill, gap > 0 ? `${money(gap)} not covered` : "Fully covered");
      setTone(pill, gap > 0 ? "bad" : "good");

      link.classList.toggle("is-moving", moved > 0);
      setText(
        $("[data-flow-moved]", flow),
        moved > 0 ? `${money(moved)} moved to the payment envelope` : "Covered card spend moves down",
      );

      let status = "The payment envelope holds exactly what the card is owed. Pick a purchase to see it move.";
      if (gap > 0) {
        status = `Eating out held ₹1,198, so only that much moved. The other ${money(gap)} stays visible as card debt until you fund it.`;
      } else if (moved > 0) {
        status = `Groceries had the money, so ${money(moved)} followed the purchase into the payment envelope. No new debt.`;
      }
      setText($("[data-flow-status]", flow), status);
    };

    for (const button of $$("[data-flow-buy]", flow)) {
      button.addEventListener("click", () => {
        const key = button.dataset.flowBuy;
        chosen[key] = !chosen[key];
        button.setAttribute("aria-pressed", String(chosen[key]));
        render();
      });
    }
  }

  // ---------- Bills: coverage check, cover a shortfall, mark paid ----------
  const billsCard = $("[data-bills]");
  if (billsCard) {
    const BILLS = {
      act: { name: "ACT Fibernet", amount: 1179, due: "Due in 2 days", envelope: "Internet and phone", account: "HDFC Millennia", next: "1 month" },
      bescom: { name: "BESCOM electricity", amount: 2086, due: "Due in 5 days", envelope: "Utilities", account: "HDFC Savings", next: "1 month" },
      netflix: { name: "Netflix", amount: 649, due: "Due in 12 days", envelope: "Subscriptions", account: "HDFC Millennia", next: "1 month" },
      cult: { name: "Cult.fit", amount: 1499, due: "Due in 19 days", envelope: "Fitness", account: "HDFC Millennia", next: "3 months", short: 487, holds: 1012 },
    };
    const rows = $$("[data-bill]", billsCard);
    const log = $("[data-bills-log-text]", billsCard);

    const renderRow = (row) => {
      const bill = BILLS[row.dataset.bill];
      const state = row.dataset.state;
      const pill = $("[data-bill-pill]", row);
      const action = $("[data-bill-action]", row);
      const sub = $("[data-bill-sub]", row);
      if (state === "short") {
        setText(pill, `${money(bill.short)} short`);
        setTone(pill, "warn");
        action.textContent = `Cover ${money(bill.short)}`;
        sub.textContent = `${bill.due} · ${bill.envelope} holds ${money(bill.holds)}`;
      } else if (state === "paid") {
        setText(pill, "Paid");
        setTone(pill, null);
        action.textContent = "Undo";
        sub.textContent = `Booked to ${bill.account} · next due in ${bill.next}`;
      } else {
        setText(pill, "Covered");
        setTone(pill, "good");
        action.textContent = "Mark paid";
        sub.textContent = `${bill.due} · ${bill.envelope}`;
      }
    };

    const renderTotal = () => {
      const due = rows
        .filter((row) => row.dataset.state !== "paid")
        .reduce((sum, row) => sum + BILLS[row.dataset.bill].amount, 0);
      setText($("[data-bills-total]", billsCard), money(due));
    };

    for (const row of rows) {
      $("[data-bill-action]", row).addEventListener("click", () => {
        const bill = BILLS[row.dataset.bill];
        const state = row.dataset.state;
        if (state === "short") {
          row.dataset.state = "covered";
          setText(log, `Moved ${money(bill.short)} from Ready to Assign into ${bill.envelope}. ${bill.name} is now covered.`);
        } else if (state === "covered") {
          row.dataset.state = "paid";
          setText(log, `Booked ${money(-bill.amount)} to ${bill.account} from ${bill.envelope}. Next due in ${bill.next}.`);
        } else {
          row.dataset.state = "covered";
          setText(log, `Removed the booking. ${bill.name} is due again.`);
        }
        renderRow(row);
        renderTotal();
      });
    }
  }

  // ---------- Quick Log: who picked the envelope ----------
  const quicklog = $("[data-quicklog]");
  if (quicklog) {
    const SAMPLES = {
      memory: {
        line: "swiggy 342 yesterday hdfc",
        amount: "−₹342",
        payee: "Swiggy",
        envelope: "Eating out",
        account: "HDFC Millennia",
        date: "Yesterday",
        rungs: {
          memory: ["used", "Used", "good", "Swiggy was last saved to Eating out"],
          dictionary: ["idle", "Not needed", null, "Knows Swiggy as food delivery"],
          model: ["outranked", "Outranked", null, "Guessed Groceries"],
        },
      },
      dictionary: {
        line: "uber 245 cash",
        amount: "−₹245",
        payee: "Uber",
        envelope: "Transport",
        account: "Cash",
        date: "Today",
        rungs: {
          memory: ["idle", "No match", null, "You have not saved Uber before"],
          dictionary: ["used", "Used", "good", "Knows Uber as transport"],
          model: ["outranked", "Outranked", null, "Guessed Travel"],
        },
      },
      model: {
        line: "sharma tailors 870 savings",
        amount: "−₹870",
        payee: "Sharma Tailors",
        envelope: "Clothing",
        account: "HDFC Savings",
        date: "Today",
        rungs: {
          memory: ["idle", "No match", null, "You have not saved Sharma Tailors before"],
          dictionary: ["idle", "No match", null, "Not a known merchant"],
          model: ["used", "Check it", "warn", "Suggested Clothing. Save it once and memory takes over"],
        },
      },
    };
    const buttons = $$("[data-ql-sample]", quicklog);

    for (const button of buttons) {
      button.addEventListener("click", () => {
        const sample = SAMPLES[button.dataset.qlSample];
        if (!sample) return;
        for (const other of buttons) other.setAttribute("aria-pressed", String(other === button));
        for (const key of ["line", "amount", "payee", "envelope", "account", "date"]) {
          setText($(`[data-ql="${key}"]`, quicklog), sample[key]);
        }
        for (const [key, [state, label, tone, detail]] of Object.entries(sample.rungs)) {
          $(`[data-ql-rung="${key}"]`, quicklog).dataset.state = state;
          const pill = $(`[data-ql-pill="${key}"]`, quicklog);
          setText(pill, label);
          setTone(pill, tone);
          setText($(`[data-ql="${key}"]`, quicklog), detail);
        }
      });
    }
  }

  // ---------- Ask: grounded answers streaming in ----------
  const ask = $("[data-ask]");
  if (ask) {
    const ANSWERS = {
      eating: {
        question: "Where did eating out go last month?",
        tools: ["Spending breakdown"],
        answer:
          "You spent ₹5,842 on Eating out last month across 9 transactions. Swiggy was the largest payee at ₹2,417, then Third Wave at ₹1,563 and Truffles at ₹1,289. That left ₹158 in the envelope.",
        done: "Read only · 0 changes made",
      },
      bills: {
        question: "Are my bills covered this month?",
        tools: ["Bills summary", "Budget plan"],
        answer:
          "Four bills are due in the next 30 days, ₹5,413 in total. Three are covered. Cult.fit needs ₹1,499 and Fitness holds ₹1,012, so it is ₹487 short.",
        done: "Read only · 0 changes made",
      },
      write: {
        question: "Move ₹487 into Fitness for me.",
        tools: [],
        answer:
          "I can't move money. Ask can only read your ledger. Open Plan and move ₹487 from Ready to Assign into Fitness, and Cult.fit will be covered.",
        done: "Declined · Ask cannot edit your ledger",
      },
    };
    const thread = $("[data-ask-thread]", ask);
    const question = $("[data-ask-question]", ask);
    const frames = $("[data-ask-frames]", ask);
    const buttons = $$("[data-ask-sample]", ask);
    let run = 0;

    const KIND_LABEL = { tool: "Checked", delta: "Answer", done: "Status" };

    const frame = (kind, body) => {
      const row = document.createElement("div");
      row.className = "sse";
      row.dataset.kind = kind;
      const label = document.createElement("span");
      label.className = "sse-kind caption-4";
      label.textContent = KIND_LABEL[kind] ?? kind;
      row.append(label, body);
      frames.append(row);
      return row;
    };

    const text = (tag, className, content = "") => {
      const el = document.createElement(tag);
      el.className = className;
      el.textContent = content;
      return el;
    };

    async function play(key) {
      const item = ANSWERS[key];
      if (!item) return;
      const mine = ++run;
      const instant = reduceMotion.matches;
      thread.setAttribute("aria-busy", "true");
      setText(question, item.question);
      frames.replaceChildren();

      for (const tool of item.tools) {
        const row = frame("tool", text("span", "sse-body caption-1", tool));
        const skeleton = text("span", "sse-wait");
        row.append(skeleton);
        if (!instant) await wait(520);
        if (mine !== run) return;
        skeleton.replaceWith(icon("check-circle-fill", "icon icon-16 good"));
      }

      const reply = text("p", "sse-body body-6");
      frame("delta", reply);
      if (instant) {
        reply.textContent = item.answer;
      } else {
        for (const word of item.answer.split(" ")) {
          reply.textContent += (reply.textContent ? " " : "") + word;
          await wait(34);
          if (mine !== run) return;
        }
      }

      frame("done", text("span", "sse-body caption-2 muted", item.done));
      thread.setAttribute("aria-busy", "false");
    }

    for (const button of buttons) {
      button.addEventListener("click", () => {
        for (const other of buttons) other.setAttribute("aria-pressed", String(other === button));
        play(button.dataset.askSample);
      });
    }

    // Replay the first answer once, when the card scrolls into view.
    if (canObserve && !reduceMotion.matches) {
      const once = new IntersectionObserver(
        ([entry]) => {
          if (!entry.isIntersecting) return;
          once.disconnect();
          play("eating");
        },
        { threshold: 0.5 },
      );
      once.observe(thread);
    }
  }

  // ---------- Copy buttons ----------
  for (const button of $$("[data-copy]")) {
    const label = $("[data-copy-label]", button);
    const idleLabel = label ? label.textContent : button.getAttribute("aria-label");
    let timer = 0;

    const say = (message, copied) => {
      if (label) label.textContent = message;
      else button.setAttribute("aria-label", message);
      button.classList.toggle("is-copied", copied);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (label) label.textContent = idleLabel;
        else button.setAttribute("aria-label", idleLabel);
        button.classList.remove("is-copied");
      }, 1800);
    };

    button.addEventListener("click", async () => {
      const source = $(button.dataset.copy);
      if (!source) return;
      const raw = source.textContent.trim();
      try {
        await navigator.clipboard.writeText(raw.includes("\n") ? `${raw}\n` : raw);
        say("Copied", true);
      } catch {
        // No clipboard access. Select the text so the keyboard shortcut works.
        const range = document.createRange();
        range.selectNodeContents(source);
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        say("Selected, now copy", false);
      }
    });
  }

  // ---------- 404: show the path that was asked for ----------
  const lostPath = $("[data-lost-path]");
  if (lostPath) {
    const path = window.location.pathname;
    lostPath.textContent = path.length > 40 ? `${path.slice(0, 39)}…` : path;
  }
})();
