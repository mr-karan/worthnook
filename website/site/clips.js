// Clips and themed stills on the landing page and in the docs. app.js owns the theme and sets data-theme on the root.
const system = matchMedia("(prefers-color-scheme: dark)");
const narrow = matchMedia("(width < 40rem)");
const reduced = matchMedia("(prefers-reduced-motion: reduce)");
const page = document.documentElement;
const darkNow = () => page.dataset.theme ? page.dataset.theme === "dark" : system.matches;

const darkSources = [...document.querySelectorAll("source[media*='dark']")].map(source => [source, source.media]);
const clips = [...document.querySelectorAll("[data-clip]")].map(clip);

// <picture> follows the system theme by itself. A chosen theme has to be written into its media queries.
function paint() {
  for (const [source, media] of darkSources) {
    source.media = darkNow() ? media.replace(/( and )?\(prefers-color-scheme: dark\)/, "") || "all" : "not all";
  }
  for (const update of clips) update();
}
for (const query of [system, narrow, reduced]) query.addEventListener("change", paint);
new MutationObserver(paint).observe(page, { attributeFilter: ["data-theme"] });
paint();

// The still is the poster. A video is laid over it once it has a frame to show, so nothing is
// blank before it loads, without JavaScript, or when the file is missing.
function clip(section) {
  const name = section.dataset.clip;
  const title = section.querySelector("h1, h2, figcaption").textContent;
  const shot = section.querySelector(".shot");
  const button = document.querySelector("#pause").content.firstElementChild.cloneNode(true);
  // The hero's caption describes its clip, so it comes and goes with the control.
  const caption = section.querySelector(".caption");
  const control = caption ?? button;
  if (caption) caption.prepend(button);
  else (section.querySelector(".words") ?? section).append(button);
  const video = Object.assign(document.createElement("video"), { muted: true, loop: true, playsInline: true, preload: "none" });
  video.setAttribute("aria-hidden", "true");
  let seen = false;
  let wanted = !reduced.matches;

  function run() {
    button.dataset.state = wanted ? "playing" : "paused";
    button.setAttribute("aria-label", (wanted ? "Pause clip: " : "Play clip: ") + title);
    if (wanted && seen && !control.hidden) video.play().catch(() => {});
    else video.pause();
  }

  video.addEventListener("playing", () => video.classList.add("on"));
  video.addEventListener("error", () => { control.hidden = true; video.remove(); });
  button.addEventListener("click", () => { wanted = !wanted; run(); });
  reduced.addEventListener("change", () => { wanted = !reduced.matches; });
  new IntersectionObserver(([entry]) => { seen = entry.isIntersecting; run(); }, { threshold: 0.4 }).observe(shot);

  return function update() {
    // Phones show the phone screens as stills. Only the phone clip plays there.
    const plays = !narrow.matches || name === "phone-log";
    control.hidden = !plays;
    if (!plays) {
      video.pause();
      video.remove();
      return;
    }
    const src = `/media/${name}${darkNow() ? "-dark" : ""}.mp4`;
    if (video.getAttribute("src") !== src) {
      const { currentTime } = video;
      video.classList.remove("on");
      video.src = src;
      if (currentTime) video.addEventListener("loadedmetadata", () => { video.currentTime = currentTime; }, { once: true });
    }
    if (!video.isConnected) shot.append(video);
    if (reduced.matches) video.classList.remove("on");
    run();
  };
}
