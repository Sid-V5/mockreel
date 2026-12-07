---
name: mockreel
description: Render a 3D launch video of an app (a laptop, phone, tablet or browser window with a camera move, studio lighting and an optional title) from a URL, a screen recording, a screenshot or the built-in demo, using the Mockreel CLI. Use when the user asks for a launch video, promo clip, product teaser, a video for X, Product Hunt or an app store, a 3D device mockup, or "a video of my app".
---

# Mockreel

Mockreel puts a screen on a 3D device and renders a frame-exact video. It runs the
Mockreel studio in headless Chrome or Edge, renders every frame on the GPU and
encodes in the browser. No account, no API key, and nothing is uploaded.

## Requirements

- Node 20.19 or newer
- The Mockreel CLI. If `mockreel` isn't on the PATH, install it with `npm install -g github:sid-v5/mockreel` (the first install builds the renderer, about a minute)
- Google Chrome or Microsoft Edge (or Chromium: `npx playwright install chromium`)
- ffmpeg for `.avif`, `.gif`, `.mov` and animated `.webp` output or browser codec fallback (installed with Mockreel on most platforms)

For GitHub CI, use **sid-v5/mockreel@v1** to render sites, reels, recordings or stills. See the [GitHub Action examples](https://github.com/sid-v5/mockreel#github-action).

## Workflow

When announcing a feature, run `mockreel site <url> --style feature --plan feature.json -o feature.mp4`
for a floating window, cursor-led tour and end card. With a recording, use
`-d window -p focus -b iris` and place focus points on the important actions.
When launching a product, use the laptop/phone style: `mockreel site <url> --style product`
(the default) or choose `-d laptop` / `-d phone` for a single shot.
Review the video, edit the plan if needed, and replay with `mockreel reel launch.json -o revised.mp4`.
With the stdio MCP server (`npx -y github:sid-v5/mockreel mcp`), call `render_site` with `url`, `output` and optionally `style`.

For individual shots or a reel assembled from recordings, use the workflow below.

1. **Get the screen content.** In order of preference:
   - The user's running app. Start its dev server and pass the URL. Mockreel loads the
     page in a headless browser and records a smooth scroll. `--no-scroll` holds still;
     `--viewport 1280x800` changes the window (phones use 390x844).
   - A recording (`.mp4`, `.mov`, `.webm`) or a screenshot (`.png`, `.jpg`, `.webp`).
   - Nothing yet: `demo` shows a sample app, which is useful for previewing a shot.

2. **Render.**

   ```bash
   mockreel http://localhost:3000 -p keynote \
     -t "Introducing Acme" -s "Plan the week in one view" -o launch.mp4
   ```

   For 2 to 8 scenes, write a `reel.json` with a `scenes` array and an optional
   `transition` (`cut` or `dip`). Each scene has an `input` and can set `preset`,
   `device`, `bg`, `finish`, `title`, `subtitle` and `duration`. Run
   `mockreel reel reel.json -o launch.mp4`.

   Add `--music score.mp3 --sync beat` for music you have the rights to. In a reel, set `music.file` and `music.sync` to cut on beats or bars.

3. **Check the result before reporting success.** Render stills with the same flags
   and look at them:

   ```bash
   mockreel http://localhost:3000 -p keynote -t "Introducing Acme" -s "Plan the week in one view" -o check-1.png --at 2
   mockreel http://localhost:3000 -p keynote -t "Introducing Acme" -s "Plan the week in one view" -o check-2.png
   ```

   `--at` picks the moment in seconds; without it the still is half a second before
   the end. Confirm the screen shows the app (not a blank page, an error or a login
   wall), the title is readable and nothing important is cut off. Fix and re-render
   if not.

## Choosing options

| Goal | Flags |
| --- | --- |
| Classic launch video | `-p keynote -d laptop` |
| Announce a feature | `site <url> --style feature`, or `-d window -p glide -b iris` for a recording |
| Highlight a feature on screen | `--focus 2.4,0.72,0.3` pushes in at 2.4 s, 72% across and 30% down. Append scale and hold seconds or repeat the flag for another feature. |
| Dramatic opener | `-p reveal -b black` (lights come up on the device) |
| Product shot for a landing page | `-p hero -b white` |
| Web app | `-d browser -p float -b fog` (the address bar shows the page's host; change it with `--address`) |
| Mobile app | `-d phone -p flip` (a phone renders 9:16 unless you set `-a`) |
| Mobile app in a landscape post | `-d phone -a 16:9 -t "..."` (the title goes beside the phone) |
| Brand color backdrop | `-b "#1d3b2a"` (any hex color; titles turn dark on light colors) |
| Desktop and mobile together | `-p duo -b cobalt` |
| Cut into the raw footage | `-p dive` (ends with the screen filling the frame) |
| A full turn for a teaser | `-p turntable` |
| X or LinkedIn feed | `-a 16:9`, `-a 1:1` or `-a 4:5` |
| Reels, TikTok or Shorts | `-a 9:16` |
| Overlay for a video editor | `-b transparent -o clip.webm` (alpha) or `-o clip.mov` (ProRes 4444) |
| README or docs | `-o demo.avif` (smooth and small; use `-o demo.gif --size 960x540 --fps 20` where AVIF won't play) |
| Social image or thumbnail | `-o og.png --size 1200x630 --at 4` |

- Shots: `keynote` `reveal` `hero` `turntable` `flip` `dive` `float` `glide` `tilt` `focus` `duo` (`mockreel presets` describes each)
- Devices: `laptop` `phone` `tablet` `browser` `window`
- Backdrops: `graphite` (default) `black` `white` `fog` `sand` `butter` `sage` `cobalt` `red` `iris` `peach` `mist` `transparent`, or any `#rrggbb`
- Finishes: `silver` (default) `graphite` `midnight` `sand`
- Aspect: `16:9` (default; `9:16` for a phone) `9:16` `1:1` `4:5`. Quality: `720p` `1080p` (default) `1440p` `4k`, or `--size WxH`
- Title position: `--layout auto` (default) `above` `beside`. Long titles wrap and shrink to fit.
- Framing: `--zoom 0.8` to `1.25`. Pull back (below 1) if a check still shows the device touching an edge.
- `--fps` up to 120 (default 60). `--duration` in seconds (each shot has its own default)

All flags: `mockreel --help`.

## Tips

- Keep titles to two to five words and put the detail in the subtitle. Use the user's
  own words or the app's tagline; never invent product claims.
- For a file input with the browser device, set `--address` to the product's domain.
- If the page needs a login, ask for a recording or a screenshot of the logged-in state.
- For quick drafts use `-q 720p --fps 30 --sharp`. Final renders keep motion blur and depth of field (the default), which costs about 8x the render time.
- With a file or the demo as input, the same flags always give the same frames, so
  stills are a reliable preview of the video.
