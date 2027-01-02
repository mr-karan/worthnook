import server from "../package.json" with { type: "json" };
import webapp from "../webapp/package.json" with { type: "json" };

const version = server.version;
const tag = process.argv[2];
const compose = Bun.YAML.parse(await Bun.file("docker-compose.yml").text()) as {
  services: { worthnook: { image: string } };
};
const image = compose.services.worthnook.image;
if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version) ||
    webapp.version !== version || image !== "ghcr.io/worthnook/worthnook:" + version ||
    (tag !== undefined && tag !== "v" + version)) {
  throw new Error(`Version mismatch: server ${version}, webapp ${webapp.version}, image ${image}, tag ${tag ?? "(unset)"}`);
}

if (tag !== undefined) {
  const sections = (await Bun.file("CHANGELOG.md").text()).split(/^## /m);
  const section = sections.find(s => s.startsWith(`[${version}]`));
  const notes = section?.split("\n").slice(1).join("\n").trim();
  if (!notes) throw new Error(`Missing CHANGELOG.md notes for [${version}]`);
  console.log(notes);
}
