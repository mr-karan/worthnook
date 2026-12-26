// Builds the docs pages from website/docs/*.md into website/site/docs, plus llms.txt.
// The output is committed, because the deploy copies website/site as it is. check.ts fails when it is stale.
// Run from the repository root: just docs
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
const site = join(root, "website/site");
const read = (path: string) => readFileSync(join(root, path), "utf8");

/** Reading order. index.md is /docs/ and plan.md is /docs/plan/. */
const slugs = ["index", "plan", "log", "bills", "goals", "household", "agents", "self-hosting"];

/** Anchors of the old one-page guide. The matching link on the start page carries the id, and docs.js follows it. */
const moved: Record<string, string> = {
  payday: "/docs/plan/#plan-payday",
  "what-if": "/docs/plan/#try-a-purchase",
  goals: "/docs/goals/",
  bills: "/docs/bills/",
  reports: "/docs/goals/#review-a-month",
  "cash-flow": "/docs/bills/#check-cash-flow",
  reconcile: "/docs/log/#match-your-bank-statement",
  phone: "/docs/household/#install-it-on-a-phone",
  household: "/docs/household/",
  agents: "/docs/agents/",
  hosting: "/docs/self-hosting/",
  remote: "/docs/self-hosting/#open-it-from-other-devices",
};

interface Page { slug: string; url: string; title: string; summary: string; sections: { id: string; title: string }[]; markdown: string; html: string }

const urlOf = (slug: string) => slug === "index" ? "/docs/" : `/docs/${slug}/`;

/** CSS pixels of a 2x capture, so the page keeps its place while a picture loads. Empty until the media is there. */
function size(name: string): string {
  const file = join(site, "media", `${name}.webp`);
  if (!existsSync(file)) return "";
  const bytes = readFileSync(file);
  const kind = bytes.toString("latin1", 12, 16);
  const [width, height] = kind === "VP8X" ? [bytes.readUIntLE(24, 3) + 1, bytes.readUIntLE(27, 3) + 1]
    : kind === "VP8L" ? [(bytes.readUInt32LE(21) & 0x3fff) + 1, (bytes.readUInt32LE(21) >> 14 & 0x3fff) + 1]
    : [bytes.readUInt16LE(26) & 0x3fff, bytes.readUInt16LE(28) & 0x3fff];
  return ` width="${width / 2}" height="${height / 2}"`;
}

/** A still is an image, and a clip is an image that links to its .mp4. Both have a -dark twin. */
function picture(name: string, alt: string, clip: boolean): string {
  const label = Bun.escapeHTML(alt);
  return "<figure>" + ["", "-dark"].map(suffix => {
    const file = `/media/${name}${suffix}`;
    const shared = `class="${suffix ? "dark" : "light"}"${size(name + suffix)}`;
    return clip
      ? `<video ${shared} poster="${file}.webp" aria-label="${label}" controls muted loop playsinline preload="none"><source src="${file}.mp4" type="video/mp4"></video>`
      : `<img ${shared} src="${file}.webp" alt="${label}" loading="lazy">`;
  }).join("") + "</figure>";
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

function layout(page: Page, pages: Page[], assets: Record<"css" | "js" | "app", string>): string {
  const menu = `<ul>${pages.map(other => {
    if (other !== page) return `<li><a href="${other.url}">${other.title}</a></li>`;
    const sections = page.sections.map(s => `<li><a href="#${s.id}">${s.title}</a></li>`).join("");
    return `<li><a href="${page.url}" aria-current="page">${page.title}</a>${sections && `<ul>${sections}</ul>`}</li>`;
  }).join("\n")}</ul>`;
  const next = pages[pages.indexOf(page) + 1];
  const markdownUrl = page.slug === "index" ? "/docs/index.md" : `/docs/${page.slug}.md`;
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
    <link rel="stylesheet" href="/docs.css?v=${assets.css}">
    <script src="/app.js?v=${assets.app}" defer></script>
    <script src="/docs.js?v=${assets.js}" defer></script>
  </head>
  <body>
    <a class="skip" href="#main">Skip to content</a>
    <header>
      <a class="brand" href="/">Worthnook</a>
      <a href="/docs/">Docs</a>
      <a href="https://github.com/mr-karan/worthnook">GitHub</a>
      <a class="wide" href="https://demo.worthnook.app/app/login">Live demo</a>
      <button id="theme" hidden type="button" aria-label="Switch theme">
        <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path fill="currentColor" d="M12 3a9 9 0 0 0 0 18z"/></svg>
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
  </body>
</html>
`;
}

/** Every generated file, keyed by its path under website/site. */
export function buildDocs(): Map<string, string> {
  const pages = slugs.map(load);
  const hash = (path: string) => Bun.hash.crc32(read(path)).toString(16);
  const assets = {
    css: hash("website/site/docs.css"),
    js: hash("website/site/docs.js"),
    app: read("website/site/index.html").match(/\/app\.js\?v=(\w+)/)![1]!,
  };
  const start = pages[0]!;
  for (const [id, url] of Object.entries(moved)) {
    const link = `<a href="${url}">`;
    const at = start.html.lastIndexOf(link);
    if (at < 0) throw new Error(`index.md must link to ${url}, because /docs/#${id} leads there`);
    start.html = `${start.html.slice(0, at)}<a id="${id}" href="${url}">${start.html.slice(at + link.length)}`;
  }

  const files = new Map<string, string>();
  for (const page of pages) {
    files.set(`docs/${page.slug}.md`, page.markdown);
    files.set(page.slug === "index" ? "docs/index.html" : `docs/${page.slug}/index.html`, layout(page, pages, assets));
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
