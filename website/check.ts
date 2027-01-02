// Checks the site and the public Markdown: every internal link, anchor and picture resolves,
// the docs pages match their sources, every server setting is documented,
// the CSS and script versions match across pages, and no page carries an inline script.
// Run from the repository root: bun website/check.ts
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

import { buildDocs } from "./build-docs.ts";

const root = resolve(import.meta.dir, "..");
const site = join(root, "website/site");
const media = join(site, "media");
const problems: string[] = [];
/** Pictures that pages use. They count as missing only once website/site/media exists. */
const awaited = new Set<string>();

const walk = (dir: string): string[] => readdirSync(dir).flatMap(name => {
  const path = join(dir, name);
  return statSync(path).isDirectory() ? walk(path) : [path];
});
const pages = walk(site).filter(path => path.endsWith(".html"));
const markdown = ["README.md", "CONTRIBUTING.md", "SECURITY.md", "CHANGELOG.md", "brand/README.md", "server/README.md", "server/MCP.md", "server/webapp/README.md",
  "website/site/install.md", "website/site/llms.txt", ...walk(join(site, "docs")).filter(path => path.endsWith(".md")).map(path => relative(root, path))];

const slug = (heading: string) => heading.trim().toLowerCase().replace(/[^\p{L}\p{N}\s-]/gu, "").replace(/\s/g, "-");
function anchors(file: string): Set<string> {
  const text = readFileSync(file, "utf8");
  if (file.endsWith(".html")) return new Set([...text.matchAll(/\sid="([^"]+)"/g)].map(m => m[1]!));
  return new Set([...text.matchAll(/^#{1,6} (.+)$/gm)].map(m => slug(m[1]!.replace(/`/g, ""))));
}

// Maps a link to a file in this checkout, or null for an external page nobody here controls.
function target(from: string, href: string): string | null {
  const site_ = href.match(/^https:\/\/worthnook\.app(\/[^#]*)?/);
  const repo = href.match(/^https:\/\/github\.com\/worthnook\/worthnook\/blob\/main\/([^#]+)/);
  if (site_) href = site_[1] ?? "/";
  else if (repo) return join(root, repo[1]!);
  else if (/^[a-z]+:/i.test(href)) return null;
  const path = href.split("#")[0]!.split("?")[0]!;
  if (!path) return from;
  const file = path.startsWith("/") ? join(site, path) : resolve(dirname(from), path);
  return path.endsWith("/") && file.startsWith(site) ? join(file, "index.html") : file;
}

function check(from: string, href: string) {
  const file = target(from, href);
  if (!file) return;
  const where = `${relative(root, from)} -> ${href}`;
  if (file.startsWith(media) && !existsSync(media)) return void awaited.add(relative(site, file));
  if (!existsSync(file)) return void problems.push(`missing file: ${where}`);
  const anchor = href.split("#")[1];
  if (anchor && /\.(html|md)$/.test(file) && !anchors(file).has(decodeURIComponent(anchor))) problems.push(`missing anchor: ${where}`);
}

const versions = new Map<string, Set<string>>();
for (const page of pages) {
  const text = readFileSync(page, "utf8");
  for (const [, href] of text.matchAll(/\s(?:href|src|srcset)="([^"]+)"/g)) check(page, href!);
  for (const [, clip] of text.matchAll(/\sdata-clip="([^"]+)"/g)) for (const theme of ["", "-dark"]) check(page, `/media/${clip}${theme}.mp4`);
  for (const [, asset, version] of text.matchAll(/\/(styles\.css|app\.js|clips\.css|clips\.js)\?v=(\d+)/g)) {
    versions.set(asset!, (versions.get(asset!) ?? new Set()).add(version!));
  }
  if (/<script(?![^>]*\ssrc=)[^>]*>/.test(text)) problems.push(`inline script: ${relative(root, page)}`);
}
for (const [asset, found] of versions) if (found.size > 1) problems.push(`${asset} versions differ: ${[...found].join(", ")}`);

for (const name of markdown) {
  const file = join(root, name);
  const text = readFileSync(file, "utf8");
  for (const [, href] of text.matchAll(/\]\(([^)\s]+)\)/g)) check(file, href!);
}

for (const file of walk(site).filter(path => path.endsWith(".css"))) {
  for (const [, href] of readFileSync(file, "utf8").matchAll(/url\("([^"]+)"\)/g)) check(file, href!);
}

const docs = buildDocs();
const onDisk = [...walk(join(site, "docs")), join(site, "llms.txt")].map(path => relative(site, path));
const stale = [...new Set([...docs.keys(), ...onDisk])]
  .filter(path => !onDisk.includes(path) || readFileSync(join(site, path), "utf8") !== docs.get(path));
if (stale.length) problems.push(`stale docs, run "just docs": ${stale.join(", ")}`);

// Set by the image build, not by a person.
const internal = ["WORTHNOOK_BUILD_REVISION"];
const settings = ["server/src/config.ts", "server/src/log.ts", "docker-compose.yml"]
  .flatMap(path => readFileSync(join(root, path), "utf8").match(/WORTHNOOK_[A-Z_]+/g) ?? []);
const documented: string[] = docs.get("docs/self-hosting.md")!.match(/WORTHNOOK_[A-Z_]+/g) ?? [];
for (const name of new Set(settings)) {
  if (!documented.includes(name) && !internal.includes(name)) problems.push(`undocumented setting: ${name}`);
}

if (awaited.size) console.log(`not checked, website/site/media does not exist yet:\n  ${[...awaited].sort().join("\n  ")}`);
console.log(problems.length ? problems.join("\n") : `ok: ${pages.length} pages and ${markdown.length} Markdown files`);
process.exit(problems.length ? 1 : 0);
