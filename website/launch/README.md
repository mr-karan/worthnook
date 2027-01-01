# The launch video

Every screen in it is a recording of the real web app at a phone's width, with sample data. The agent is real too: it sends its requests to the server over MCP, and the film takes its numbers from the server's replies.

1. Run `just film-launch` to record the clips into `data/dev/launch`. It needs what [recording the site](../capture/README.md) needs. `just film-launch bills` records one clip again.
2. Run `just launch-video`. It writes `data/dev/launch.mp4`, 1920 by 1080 with sound, and `launch-silent.mp4` beside it.

To work on one scene, add its name: `just launch-video what-if`. The video then holds that scene alone. The frames of the last cut stay in `data/dev/launch/work/frames`.

## Changing it

`scenes.ts` is the cut: each scene's length in beats, its words, its sounds and where its camera looks in a recording. Two beats are a second. `motion.ts` draws what a scene is made of.

The steps of each clip are in `../capture/launch.js`. A clip marks its moments, such as a tap or a total changing, and a scene reads when they happened from `clip.marks`. Time a tap or a ring by a mark, so it still lands after the clip is recorded again. The camera's numbers are places in the recording. Check them when a screen changes.

Keep every word true of the app. Where a scene says what the agent did, it reads the number from the agent's requests and replies, which are saved beside the clip.

## Sound

`sound.ts` works the whole soundtrack out from numbers: four chords, drums and a noise for each thing that happens. It uses no samples and no recordings, so there is nothing to license.

## Before you post it

Look at every scene from its first frame to its last, and listen to it once. Most people will see it with the sound off, so each scene has to make sense without it.

## Store pictures

Run `just film-phone`, then `just store-pictures`. It writes six framed pictures to `data/dev/store/light`, at Apple's size for a 6.9-inch iPhone.
