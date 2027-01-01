# The launch video

Every screen in it is a recording of the real app with sample data. `scenes.json` has the words and the order for the cut with the phone app, and `scenes-web.json` for the one with only the web app.

1. Run `just film-phone` to record the phone clips. The desktop clips come from `website/site/media`.
2. Run `just launch-video`. It writes `data/dev/launch.mp4`, 1920 by 1080 and without sound.

For the web cut, skip the first step and run `just launch-video scenes-web.json`. To work on one scene, add its name: `just launch-video scenes.json what-if`.

Look at every scene from its first frame to its last before you post it. Use the web cut until people can install the phone app.

## Store pictures

Run `just film-phone`, then `just store-pictures`. It writes six framed pictures to `data/dev/store/light`, at Apple's size for a 6.9-inch iPhone.
