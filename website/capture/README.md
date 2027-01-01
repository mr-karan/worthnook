# Record the site

Run `just setup` once. Use Chrome with OpenCode Browse connected and a Nix installation that can build `nixpkgs#ffmpeg-headless`. Keep the Chrome window on a screen at 200% scale until it finishes: Browse captures at the scale of that screen. Browse needs a private working directory under `/private/tmp` on macOS, or `/tmp` on Linux.

Run `just capture-site` for every image and video, or `just capture-site what-if` for one story in both themes. The other stories are `hero`, `payday`, `bills`, `cash-flow`, `goals`, `reports`, `phone-log`, `agent`, `household` and `apps`.

Each desktop story also makes a still in a 390 by 844 phone window. Its name ends in `-sm`, and `just capture-site what-if-sm` takes only that one. `just capture-site plan` replaces the Plan pictures used by the README and the web app manifest.

The recipe builds the web app. Each recording starts a fresh local server with a disposable ledger under `data/dev/`. Only the recording process uses 16 December 2026. The agent writes to that ledger over MCP and saves the tool request and reply in `agent-transcript.json`.

Check the files in `website/site/media/` before committing. If a control or a sample amount changes, update the steps in `stories.js`. The desktop crop in `index.ts` assumes a 256 px sidebar. `website/site/clips.css` crops each capture to whole rows. Check those crops from the first frame to the last when a screen changes.

## The launch video's clips

`just film-launch` records the clips for [the launch video](../launch/README.md) the same way, into `data/dev/launch`. `just film-launch bills` records one. Their steps are in `launch.js`, and `launch.ts` lists the moments each clip marks. `page.js` has what both sets of steps share.
