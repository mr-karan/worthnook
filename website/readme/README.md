# Render the README pictures

Run `just readme-pictures` from the repository root with Bun, Nix and the captures below. It replaces the four WebPs in this directory. Blender Cycles renders at 1920 pixels wide on the CPU. On Apple silicon the recipe verifies and unpacks Blender 4.5.9 LTS in `data/dev/renders`. Elsewhere it uses Blender from Nixpkgs.

## Refresh the screens

The laptop uses the full [Overview](../site/media/hero.webp), [dark Overview](../site/media/hero-dark.webp) and [Plan](../../server/webapp/public/screenshots/plan-wide.png) captures already in Git. To replace them, follow [Record the site](../capture/README.md) and run `just capture-site hero` and `just capture-site plan`. Review the other files those commands produce before committing.

The phone uses the Flutter app’s simulator screenshots under `mobile/build/phone`. After [setting up Flutter](../../mobile/README.md), boot a dedicated iPhone simulator named WorthnookScratch. Run these commands in order. They share ports and reset the app on that simulator.

```sh
just setup
export SIMULATOR=WorthnookScratch
just film-phone
just film-phone dark
just test-phone places
just readme-pictures
```

Both capture tools run against throwaway ledgers. The receipt uses the [same sample](../../mobile/integration_test/receipts/paper.png) the phone reads in the test. The screens use the entire capture at its original aspect ratio. To reframe a detail, move the camera in [scene.py](scene.py).

## Models

The unbranded laptop, phone, paper and coffee cup are original geometry built by [scene.py](scene.py) under the repository’s [AGPL-3.0-only license](../../LICENSE). No external models or textures are needed. [Shop and bank logos](../../server/webapp/public/brands/NOTICE.md) in the app belong to their owners.
