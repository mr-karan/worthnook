# Record the site

Run `just setup` once. Use Chrome with OpenCode Browse connected and a Nix installation that can build `nixpkgs#ffmpeg-headless`. Browse needs a private working directory under `/private/tmp`.

Run `just capture-site` for every image and video, or `just capture-site what-if` for one story in both themes. The other names are `hero`, `payday`, `bills`, `cash-flow`, `goals`, `reports`, `phone-log`, `agent` and `household`.

The recipe builds the web app. Each recording starts a fresh local server with a disposable ledger under `data/dev/`. Only the recording process uses 16 December 2026. The agent writes to that ledger over MCP and saves the tool request and reply in `agent-transcript.json`.

Check the files in `website/site/media/` before committing. If a control or a sample amount changes, update the steps in `stories.js`. The desktop crop in `index.ts` assumes a 256 px sidebar.
