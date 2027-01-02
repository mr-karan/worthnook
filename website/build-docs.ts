// Builds the docs pages from website/docs/*.md into website/site/docs, plus llms.txt.
// The output is committed, because the deploy copies website/site as it is. check.ts fails when it is stale.
// Run from the repository root: just docs
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
const site = join(root, "website/site");
const read = (path: string) => readFileSync(join(root, path), "utf8");

/** Reading order. index.md is /docs/ and plan.md is /docs/plan/. */
const slugs = ["index", "plan", "log", "accounts", "import", "bills", "goals", "phone", "household", "agents", "apps", "self-hosting"];

/** Anchors of the old one-page guide. The matching link on the start page carries the id, and docs.js follows it. */
const moved: Record<string, string> = {
  payday: "/docs/plan/#plan-payday",
  "what-if": "/docs/plan/#try-a-purchase",
  goals: "/docs/goals/",
  bills: "/docs/bills/",
  reports: "/docs/goals/#review-a-month",
  "cash-flow": "/docs/bills/#check-cash-flow",
  reconcile: "/docs/log/#match-your-bank-statement",
  phone: "/docs/phone/",
  household: "/docs/household/",
  agents: "/docs/agents/",
  hosting: "/docs/self-hosting/",
  remote: "/docs/self-hosting/#open-it-from-other-devices",
};

/** Anchors moved off another docs page. The matching link on that page carries the id, and docs.js follows it. */
const movedFrom: Record<string, Record<string, string>> = {
  household: { "install-it-on-a-phone": "/docs/phone/" },
};

interface Page { slug: string; url: string; title: string; summary: string; sections: { id: string; title: string }[]; markdown: string; html: string }

const urlOf = (slug: string) => slug === "index" ? "/docs/" : `/docs/${slug}/`;

/** The part of each capture that shows, and its phone crop, come from clips.css. A phone clip is the same file at every width. */
const crops: Record<string, string> = { hero: "hero-shot", "phone-log": "phone" };

/** A still is an image, and a clip is an image that links to its .mp4. Both have -dark twins. */
function picture(name: string, alt: string, clip: boolean): string {
  const label = Bun.escapeHTML(alt);
  const small = name === "phone-log" ? "" : `<source media="(width < 40rem) and (prefers-color-scheme: dark)" srcset="/media/${name}-sm-dark.webp"><source media="(width < 40rem)" srcset="/media/${name}-sm.webp">`;
  return `<figure${clip ? ` data-clip="${name}"` : ""}><div class="shot ${crops[name] ?? name}"><picture>${small}`
    + `<source media="(prefers-color-scheme: dark)" srcset="/media/${name}-dark.webp"><img src="/media/${name}.webp" alt="" loading="lazy"></picture></div>`
    + `<figcaption>${label}</figcaption></figure>`;
}

function render(markdown: string): string {
  const source = markdown
    .replace(/^\[!\[(.+)\]\(\S+\/media\/(\S+)\.webp\)\]\(\S+\.mp4\)$/gm, (_, alt, name) => picture(name, alt, true))
    .replace(/^!\[(.+)\]\(\S+\/media\/(\S+)\.webp\)$/gm, (_, alt, name) => picture(name, alt, false));
  return Bun.markdown.html(source, { headings: { ids: true } })
    .replace(/ href="([a-z-]+)\.md(#[^"]*)?"/g, (_, slug, anchor = "") => ` href="${urlOf(slug)}${anchor}"`)
    .replaceAll(' href="https://worthnook.app/', ' href="/')
    .replace(/<pre>[\s\S]*?<\/pre>/g, block => `<div class="copyable">${block}<button class="copy" type="button" hidden>Copy</button></div>`)
    // On a phone each variable becomes a block, so its default needs a label.
    .replace(/<table>\s*<thead>\s*<tr><th>Variable[\s\S]*?<\/table>/g, table => table
      .replace("<table>", '<table class="variables">')
      .replace(/<tr><td>(.*?)<\/td><td>/g, '<tr><td>$1</td><td data-label="Default">'));
}

function load(slug: string): Page {
  const version = (JSON.parse(read("server/package.json")) as { version: string }).version;
  const markdown = read(`website/docs/${slug}.md`)
    .replaceAll("{{version}}", version).replaceAll("{{minor}}", version.split(".").slice(0, 2).join("."));
  const html = render(markdown);
  const text = (fragment: string) => fragment.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
  return {
    slug, url: urlOf(slug), markdown, html,
    title: text(html.match(/<h1[^>]*>(.*?)<\/h1>/)![1]!),
    summary: text(html.match(/<p>([\s\S]*?)<\/p>/)![1]!),
    sections: [...html.matchAll(/<h2 id="([^"]+)">(.*?)<\/h2>/g)].map(m => ({ id: m[1]!, title: text(m[2]!) })),
  };
}

function layout(page: Page, pages: Page[], assets: Record<"css" | "js" | "app" | "clips" | "clipStyles", string>, pause: string): string {
  const menu = `<ul>${pages.map(other => {
    if (other !== page) return `<li><a href="${other.url}">${other.title}</a></li>`;
    const sections = page.sections.map(s => `<li><a href="#${s.id}">${s.title}</a></li>`).join("");
    return `<li><a href="${page.url}" aria-current="page">${page.title}</a>${sections && `<ul>${sections}</ul>`}</li>`;
  }).join("\n")}</ul>`;
  const next = pages[pages.indexOf(page) + 1];
  const markdownUrl = `/docs/${page.slug}.md`;
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="color-scheme" content="light dark">
    <title>${page.title} · Worthnook docs</title>
    <meta name="description" content="${page.summary}">
    <link rel="canonical" href="https://worthnook.app${page.url}">
    <link rel="alternate" type="text/markdown" href="${markdownUrl}">
    <link rel="icon" type="image/svg+xml" href="/favicon.svg">
    <link rel="stylesheet" href="/clips.css?v=${assets.clipStyles}">
    <link rel="stylesheet" href="/docs.css?v=${assets.css}">
    <script src="/app.js?v=${assets.app}" defer></script>
    <script src="/clips.js?v=${assets.clips}" defer></script>
    <script src="/docs.js?v=${assets.js}" defer></script>
  </head>
  <body>
    <a class="skip" href="#main">Skip to content</a>
    <header>
      <a class="brand" href="/">Worthnook</a>
      <a href="/docs/">Docs</a>
      <a href="https://github.com/worthnook/worthnook">GitHub</a>
      <button id="theme" hidden type="button" aria-label="Switch theme">
        <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8"/><path fill="currentColor" d="M12 4a8 8 0 0 0 0 16z"/></svg>
      </button>
    </header>
    <details class="menu">
      <summary>All docs pages</summary>
      <nav aria-label="Docs pages">${menu}</nav>
    </details>
    <div class="page">
      <nav class="side" aria-label="Docs" id="contents">${menu}</nav>
      <main id="main">
        <article id="start">
${page.html.trim()}
        </article>
        <p class="after">${next ? `<a href="${next.url}">Next: ${next.title}</a>` : ""}<a href="${markdownUrl}">This page as Markdown</a></p>
      </main>
    </div>
    ${pause}
  </body>
</html>
`;
}

/** Every generated file, keyed by its path under website/site. */
export function buildDocs(): Map<string, string> {
  const pages = slugs.map(load);
  const landing = read("website/site/index.html");
  // Both parts of the site load these, so they carry the version the landing page gives them.
  const shared = (file: string) => landing.match(new RegExp(`/${file.replace(".", "\\.")}\\?v=(\\w+)`))![1]!;
  const hash = (path: string) => Bun.hash.crc32(read(path)).toString(16);
  const assets = {
    css: hash("website/site/docs.css"),
    js: hash("website/site/docs.js"),
    app: shared("app.js"), clips: shared("clips.js"), clipStyles: shared("clips.css"),
  };
  const pause = landing.match(/<template id="pause">.*<\/template>/)![0];
  const start = pages[0]!;
  for (const [id, url] of Object.entries(moved)) {
    const link = `<a href="${url}">`;
    const at = start.html.lastIndexOf(link);
    if (at < 0) throw new Error(`index.md must link to ${url}, because /docs/#${id} leads there`);
    start.html = `${start.html.slice(0, at)}<a id="${id}" href="${url}">${start.html.slice(at + link.length)}`;
  }
  for (const [slug, anchors] of Object.entries(movedFrom)) {
    const page = pages.find(p => p.slug === slug)!;
    for (const [id, url] of Object.entries(anchors)) {
      const link = `<a href="${url}">`;
      const at = page.html.lastIndexOf(link);
      if (at < 0) throw new Error(`${slug}.md must link to ${url}, because /docs/${slug}/#${id} leads there`);
      page.html = `${page.html.slice(0, at)}<a id="${id}" href="${url}">${page.html.slice(at + link.length)}`;
    }
  }

  const files = new Map<string, string>();
  for (const page of pages) {
    files.set(`docs/${page.slug}.md`, page.markdown);
    files.set(page.slug === "index" ? "docs/index.html" : `docs/${page.slug}/index.html`, layout(page, pages, assets, pause));
  }
  files.set("llms.txt", read("website/docs/llms.txt").replace("{{pages}}", pages.map(page =>
    `- [${page.title}](https://worthnook.app/docs/${page.slug}.md): ${page.slug === "index" ? page.summary : page.sections.map(s => s.title).join(", ")}`).join("\n")));
  return files;
}

if (import.meta.main) {
  const files = buildDocs();
  rmSync(join(site, "docs"), { recursive: true, force: true });
  for (const [path, content] of files) {
    mkdirSync(dirname(join(site, path)), { recursive: true });
    writeFileSync(join(site, path), content);
  }
  console.log(`wrote ${files.size} files to website/site`);
}
