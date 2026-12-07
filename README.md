# Mockreel

Turn a screen recording into a 3D launch video. Put your app on a laptop, phone, tablet
or browser window, pick a camera move and export up to 4K at 120&nbsp;fps. It runs in your
browser or from the command line, and your files never leave your device.

[Open the studio](https://sid-v5.github.io/mockreel/), or install the command-line tool from GitHub:

```bash
npm install -g github:sid-v5/mockreel
mockreel demo
```

To try it without installing, run `npx github:sid-v5/mockreel demo`. The first install builds the renderer, which takes about a minute.

<picture>
  <source srcset="docs/hero.avif" type="image/avif">
  <img src="docs/hero.webp" width="880" alt="Five shots made with Mockreel: a laptop lit up in the dark, a laptop under the title Introducing Weekday, a laptop and a phone on blue, a phone beside its title on sand, and a browser window floating on gray">
</picture>

## Website to video

```bash
mockreel site https://yourapp.com -o launch.mp4
```

- Open on the site's hero and introduce it with its own title and description. The director picks a contrasting backdrop from the site's theme.
- Follow the cursor to the primary action, push the camera in, then ease between sections with a pause to read each one. The capture hides cookie banners and suppresses click actions.
- Show the responsive layout on a phone when it fits, then close on the title and URL. Dip between shots, or add `--music score.wav --sync beat` to place joins on the beat.

Save the shots with the first render, edit the JSON, and replay it against the live page:

```bash
mockreel site https://yourapp.com --plan launch.json -o launch.mp4
mockreel reel launch.json -o revised.mp4
```

| Website option | Effect | Default |
| --- | --- | --- |
| `--style` | `product` for a device launch or `feature` for a floating-window tour | `product` |
| `--length` | Target film length in seconds, from 6 to 60 | 16 |
| `--scenes` | Maximum scene count, from 3 to 5 | 5 |
| `--no-mobile` | Omit the optional phone scene | Check for responsive layout |
| `--no-cursor` | Omit the pointer and its click | Show a pointer when a hero action is visible |
| `--plan file.json` | Write an editable reel alongside the render | Print the plan |
| `--device`, `--preset`, `--bg`, `--title`, `--subtitle` | Set the opening shot, studio paper or opening copy | Laptop, theme-derived paper and page metadata |

Use the usual size, quality, fps, soundtrack and reel output options. A bare URL still makes a single scrolling shot.

Directed captures warm the page's fonts and images. Both types of URL capture
sample at the render frame rate, up to 60 fps; at higher output rates the shutter
can blend adjacent capture frames.
Page timers, animation-frame callbacks and CSS animations advance between samples, so
screenshot latency does not change their pace. If the timer clock is unavailable,
the CLI reports the fallback and continues sampling CSS and animation-frame callbacks.

### Feature videos

Run `mockreel site https://yourapp.com --style feature -o feature.mp4` to announce a feature. The film opens on a floating app window, follows the cursor to a visible action, scrolls to a section, then closes with the URL. For a recording, use `mockreel recording.mp4 -d window -p focus -b iris -o feature.mp4` and add `--focus` points for the actions you want to show. The Window title bar is on for websites and off for recordings by default.

## What you get

- **Five devices, modeled in code.** A laptop with real key caps and a hinge, a phone, a tablet, a browser window and a floating app window. Nothing to download or license.
- **Eleven camera moves.** Eight product shots plus Glide, Tilt and Focus for feature films.
- **Rendered like film.** Every exported frame averages 8 sub-frames: a 180° shutter smears fast edges, and a lens with real depth of field softens the backdrop while the screen stays crisp. Stills use 24. Pause the preview and it refines to the same quality.
- **Kinetic titles.** Words rise one by one from a masked line, the subtitle follows, and the camera keeps moving underneath.
- **Studio light.** Soft contact shadows, a glossy floor on dark paper, and solid, gradient, custom-color or transparent backdrops.
- **Made to fit.** Titles wrap and shrink to fit the frame, and sit beside a phone in a landscape video instead of above it. A phone starts in 9:16. Zoom the camera in or out of any shot.
- **Every format you post.** 16:9, 9:16, 1:1 and 4:5, from 720p to 4K, up to 120&nbsp;fps. MP4, WebM with transparency, ProRes 4444, animated AVIF for a README (a tenth the size of a GIF), GIF, or a PNG still.
- **Frame-exact export.** Each frame is rendered at its exact time, so a slow machine takes longer but never drops a frame.
- **Private.** No account, no upload, no watermark. The studio is a static page, and the command-line tool runs the same page on your machine.
- **Agent ready.** One command installs a skill that lets Claude Code make a launch video of the app you're building.

![The Mockreel studio: the stage with a laptop under the title Introducing Weekday, the shot list, the timeline and the inspector](docs/studio.png)

## Make a video in the browser

1. Open the [studio](https://sid-v5.github.io/mockreel/).
2. Drop a screen recording or a screenshot on the stage, or press <kbd>Ctrl</kbd> <kbd>O</kbd> (<kbd>⌘</kbd> <kbd>O</kbd> on a Mac).
3. Pick a device, a shot and a backdrop. Add a title if you want one.
4. Press Export, or <kbd>Ctrl</kbd> <kbd>E</kbd>.

Choose **Add scene** to copy the current scene, then change its recording, shot or backdrop. Drag scenes into order or press <kbd>Alt</kbd> + <kbd>←</kbd>/<kbd>→</kbd>, choose **Cut** or **Dip** under Format, and export up to eight scenes as one video.

In **Music**, choose or drop a local audio file, set its start and volume, and select **Beat** or **Bar** to snap cuts.

| Action | Keys |
| --- | --- |
| Play or pause | <kbd>Space</kbd> |
| Step one frame | <kbd>←</kbd> <kbd>→</kbd> |
| Step one second | <kbd>Shift</kbd> <kbd>←</kbd> <kbd>→</kbd> |
| Jump to the start or end | <kbd>Home</kbd> <kbd>End</kbd> |
| Pick a shot | <kbd>1</kbd> to <kbd>8</kbd> |
| Choose a file | <kbd>Ctrl</kbd> <kbd>O</kbd> |
| Export | <kbd>Ctrl</kbd> <kbd>E</kbd> |
| Show all shortcuts | <kbd>?</kbd> |
| Show performance stats | <kbd>&#96;</kbd> |

The preview needs WebGL 2. Export uses the browser's own video encoder (WebCodecs).
It's tested in Chrome and Edge; Safari and Firefox support the same APIs. If your
browser can't encode the format you picked, the studio tells you before you start.

## Make a video from the command line

```bash
mockreel demo
mockreel recording.mov -p duo -b cobalt -t "Introducing Northwind" -o launch.mp4
mockreel https://yourapp.com -d browser -p float -b white
mockreel screenshot.png -d phone -p flip -o reel.mp4
mockreel screenshot.png -d phone -a 16:9 -t "Weekday on the go" -b "#1d3b2a"
mockreel clip.mp4 -b transparent -o overlay.webm
```

Give it a URL instead of a file and it records the page for you, scrolling it smoothly
while the camera moves.

You need Node 20.19 or newer and Chrome or Edge (or run `npx playwright install chromium`).
The tool runs the studio in a headless browser, which decodes your input, renders on the
GPU and encodes with the hardware video encoder when there is one. ffmpeg, installed
alongside on most platforms, handles AVIF, GIF, MOV and animated WebP output, and serves
as a fallback when the browser cannot decode or encode a format.

| Option | Values | Default |
| --- | --- | --- |
| `-p`, `--preset` | `keynote` `reveal` `hero` `turntable` `flip` `dive` `float` `glide` `tilt` `focus` `duo` | `keynote`, or `glide` for `window` |
| `-d`, `--device` | `laptop` `phone` `tablet` `browser` `window` | `laptop` |
| `-b`, `--bg` | `graphite` `black` `white` `fog` `sand` `butter` `sage` `cobalt` `red` `iris` `peach` `mist` `transparent`, or a hex color | `graphite` |
| `-f`, `--finish` | `silver` `graphite` `midnight` `sand` | `silver` |
| `-t`, `--title` | Headline above the device | none |
| `-s`, `--subtitle` | Smaller line under the title | none |
| `--layout` | Where the title goes: `auto` `above` `beside` | `auto`: beside a phone in a landscape frame, otherwise above |
| `--zoom` | Camera framing, from `0.8` (wider) to `1.25` (closer) | `1` |
| `--focus` | `at,x,y[,scale[,hold]]` in seconds and normalized screen coordinates. Repeat for more points. | No zooms |
| `--address` | Address bar text for the browser device | the URL's host |
| `--title-bar`, `--no-title-bar` | Show or hide the Window's traffic lights | On for URLs, off for files and demo |
| `-a`, `--aspect` | `16:9` `9:16` `1:1` `4:5` | `16:9`, or `9:16` for a phone |
| `-q`, `--quality` | `720p` `1080p` `1440p` `4k` | `1080p` |
| `--size` | An exact size such as `1920x1080`, instead of aspect and quality | |
| `--fps` | 1 to 120 | 60 |
| `--music` | Local MP3, M4A/AAC, WAV, Ogg/Opus or FLAC file | none |
| `--music-start` | Seconds into the song | `0` |
| `--music-volume` | Gain from `0` to `1` | `1` |
| `--sync` | `off`, `beat` or `bar` | `bar` for reels with music, otherwise `off` |
| `--auto-start` | Advance the selected offset to the next downbeat | disabled |
| `--duration` | Length in seconds | the shot's length |
| `-o`, `--out` | `.mp4`, `.webm` (keeps transparency), `.mov` (ProRes 4444), `.avif` or `.gif` (animated, for a README), animated `.webp`, or `.png` for one frame | `mockreel-<shot>.mp4` |
| `--at` | The moment to save, for `.png` | half a second before the end |
| `--viewport` | Window size when recording a URL | `1440x900`, phone `390x844` |
| `--no-scroll` | Record a URL without scrolling | |
| `--browser` | Path to Chrome, Edge or Chromium | found automatically |
| `--sharp` | Skip motion blur and depth of field. About 8x faster, for drafts | |
| `--ffmpeg` | Encode with ffmpeg instead of the browser | |

## GitHub Action

Add one step to an `ubuntu-latest` job to film a public site or a server started by an earlier step.

```yaml
- uses: sid-v5/mockreel@v1
  id: mockreel
  with:
    mode: site
    url: https://yourapp.example
```

Use `reel` with `reel: launch.json`, `video` with `input: recording.mp4`, or `still` with a `url` or an `input` (recording, image, or `demo`). For a site, `style: feature` directs a window tour. `device` and `preset` set the opening shot.
The default is a 1280×720 MP4 at 30 fps, saved to `mockreel/<mode>.<ext>`. Set `format` to `webm` or `gif`, or use a matching extension in `output`. `still` mode makes a PNG. Use `steps.mockreel.outputs.path` in later steps and `steps.mockreel.outputs.still` when a PNG was made.

- [Release video](examples/workflows/release-video.yml) attaches the render to a published release with `release-asset: 'true'` and `contents: write`. Reruns replace a same-named asset. Repositories with immutable releases must attach assets before publication. [GitHub release settings](https://docs.github.com/en/repositories/releasing-projects-on-github/managing-releases-in-a-repository)
- [PR preview video](examples/workflows/pr-preview-video.yml) shows both a Vercel or Netlify GitHub deployment status and a local preview server with an inline Node readiness check. On `pull_request`, `comment-on-pr: 'true'` uses `pull-requests: write` to update one comment with links to the render and PNG still. Those links download ZIP artifacts and follow the repository's artifact retention and access settings. To embed a GIF in a public repo, set `preview-branch` to a new branch name and grant `contents: write`. Mockreel creates an orphan branch for the previews. Deployment status runs and the example's fork PR runs publish artifacts.
- [README hero](examples/workflows/readme-hero.yml) renders to `readme-hero: docs/hero.gif`, which takes precedence over `output`. The example workflow commits the GIF on a weekly schedule or manual run. Add it to your README and link back with `[Made with Mockreel](https://github.com/sid-v5/mockreel)`.

The action uses the runner's Chrome and installs ffmpeg when needed. It forces SwiftShader and uses `--sharp` to skip motion blur and depth of field. A local 6-second site film at 1280×720 and 30 fps took 26.6 seconds with software rendering. Capture time varies with the site and runner.

## Music

Use music you have the rights to. MP4 and MOV carry AAC audio, and WebM carries Opus.
GIF, AVIF and animated WebP stay silent. The soundtrack fades in when you start
partway through a song and fades out at the end. A short song leaves silence after it ends.

```bash
mockreel demo --music score.mp3 --music-start 12.5 --music-volume 0.8 --auto-start --sync bar -o launch.mp4
```

For a reel, put the soundtrack beside the JSON file and set `music` at the top level.

```json
{
  "music": { "file": "score.mp3", "start": 12.5, "volume": 0.8, "sync": "bar", "autoStart": true },
  "scenes": [{ "input": "demo", "duration": 5 }, { "input": "mobile.png", "duration": 4 }]
}
```

Beat and Bar place cuts or dip centers on the nearest feasible beat or downbeat.
A synced single shot ends on a downbeat. Auto start also aligns the opening frame
to a downbeat for whole bars. Share links keep the sync and offset settings. The
recipient supplies their own audio file.

## Focus zooms

At 2.4 seconds, push in on the feature 72% across and 30% down the visible screen:

```bash
mockreel demo -p keynote --focus 2.4,0.72,0.3 -o feature.mp4
```

The camera begins aiming just ahead of a 1-second push, holds for 1.6 seconds by
default, then eases back over 1.1 seconds. Scale defaults to 2.2× and accepts 1.5–4×. A hold
can be zero. Start each zoom before the clip ends. Overlapping zooms glide
directly between points. In the studio, scrub to the moment, choose **Add at
playhead** under **Focus**, then click the device screen or enter X and Y percentages.

## Reels

Make a single video from 2 to 8 scenes. Save a `reel.json` beside your media files.

```json
{
  "transition": "cut",
  "scenes": [
    { "input": "calendar.mp4", "preset": "keynote", "title": "Introducing Weekday", "duration": 6 },
    { "input": "mobile.png", "preset": "flip", "device": "phone", "bg": "sand", "duration": 5 },
    { "input": "demo", "preset": "duo", "bg": "cobalt", "duration": 4 }
  ]
}
```

```bash
mockreel reel reel.json -q 1080p --fps 30 -o launch.mp4
```

`input` is the only required scene field. Use a video, image, HTTP(S) page URL or `demo`.
Relative paths are resolved from the JSON file. Each scene accepts `preset`, `device`,
`bg`, `finish`, `title`, `subtitle`, `duration` in seconds and a scene-local `focus`
array such as `[{"at":2.4,"x":0.72,"y":0.3}]`. Omitted fields use the
single-shot defaults, which you can override with the corresponding CLI flags. The
first scene's device sets the default aspect for the whole reel.

A scene can also set `zoom` from 0.8 to 1.25 to leave room around a title or frame a tour more tightly.

For a directed URL scene, `capture.viewport` gives the browser width and height in CSS pixels.
Optional `stops` use scene fractions for `at` and document scroll offsets in pixels for `y`.
Repeat a position to hold it. A `cursor` uses viewport fractions for its tip and a scene fraction
for its click. The click generates a focus move after music sync sets the final scene length.

```json
{
  "input": "https://yourapp.com", "device": "browser", "duration": 6,
  "capture": {
    "viewport": { "width": 1280, "height": 800 },
    "stops": [{ "at": 0, "y": 0 }, { "at": 0.4, "y": 0 }, { "at": 0.72, "y": 740 }],
    "cursor": { "x": 0.32, "y": 0.56, "at": 0.2 }
  }
}
```

Omit `transition` for straight cuts, or use `"dip"` for an eight-frame fade on each side
of a join. Dips pass through the outgoing backdrop color, or fade alpha on transparent
scenes. Use WebM, MOV or animated WebP to keep alpha. Reels also export MP4, GIF and AVIF.

## Make a video with an agent

```bash
mockreel skill
```

This installs a skill in `~/.claude/skills/mockreel`. Then ask Claude Code for "a launch
video of this app". The skill tells it how to record your running app, which shot suits
what you're launching, and to check stills of the render before handing it over. To install
it for one project instead, pass the folder: `mockreel skill .claude/skills`.

Agents can also call `render_site`, `render_reel` and `render` through the local MCP server.
For Claude Code:

```bash
claude mcp add mockreel -- npx -y github:sid-v5/mockreel mcp
```

For Cursor, add this server to `.cursor/mcp.json`:

```json
{ "mcpServers": { "mockreel": { "command": "npx", "args": ["-y", "github:sid-v5/mockreel", "mcp"] } } }
```

## Shots

| Shot | What happens | Length |
| --- | --- | --- |
| `keynote` | The laptop sits closed, the lid opens, the screen powers on and the camera rises to meet it. Titles turn in from the side. | 6 s |
| `reveal` | The screen glows in the dark, the studio lights come up as the camera rises, then a glint crosses the glass. | 6 s |
| `hero` | A three-quarter arc around the device with a shallow focus, like a hand-held product shot. | 6 s |
| `turntable` | One full turn on the spot, easing in and out. | 6 s |
| `flip` | Turns from a rear three-quarter view to face you, then settles while the camera pushes in. | 5 s |
| `dive` | Flies into the screen until it fills the frame, ready to cut to your footage. | 5 s |
| `float` | A weightless tilt with a slow drift, made for landing pages. | 6 s |
| `glide` | A slight tilt settles into a flat window with a slow drift. | 6 s |
| `tilt` | A calm three-dimensional angle eases toward the front. | 6 s |
| `focus` | A nearly flat view for screen details and cursor-led zooms. | 6 s |
| `duo` | Your main device with a phone gliding in beside it, never touching it. | 6 s |

## Performance

The preview was tuned on an ordinary laptop with an Intel UHD integrated GPU.

- The stage appears about 0.6&nbsp;s after the page starts loading from a local server.
  The first load is about 175&nbsp;KB of compressed JavaScript; the video encoder loads
  later, while the page is idle.
- At 1.25x pixel density, playback runs at 100 to 130&nbsp;fps, with 95% of frames under
  12.3&nbsp;ms, including while you switch devices, shots and backdrops.
- On a 2x display, the studio times a few frames before the stage appears and starts at a
  density the GPU can hold, so playback never has to step down mid-shot. 95% of frames then
  take under 18.2&nbsp;ms, and none after the fade-in takes longer than 37&nbsp;ms.
- Export speed doesn't depend on the preview. A 6-second clip at 1080p and 60&nbsp;fps renders
  in about 12 seconds, and at 4K and 30&nbsp;fps in about 16, browser startup included.

How it gets there, and a script to measure it on your machine: [docs/performance.md](docs/performance.md).

## Questions

**Why TypeScript and WebGL, not Rust or a native app?**
The heavy work is rendering on the GPU and encoding video in hardware. A browser does both on
the same GPU and the same hardware encoder a native app would use, so a Rust core would only
speed up the code in between, which is not where the time goes. A browser also means a link
instead of an installer, and the command-line tool reuses the exact same renderer.

**Is anything uploaded?**
No. The studio is a static page with no backend and no analytics. Your files are read by your
browser, rendered on your GPU and encoded on your machine.

**Can I use the videos commercially?**
Yes. The code is MIT licensed, and the videos you make are yours, with no watermark. Weekday,
the app in the samples, is made up.

**How do I get a transparent video?**
Pick the transparent backdrop and export WebM, or run `mockreel clip.mp4 -b transparent -o clip.webm`.
For Final Cut Pro, Premiere Pro or DaVinci Resolve, `-o clip.mov` writes ProRes 4444 with alpha.

**What should I record?**
Any screen recording works: the screenshot toolbar on a Mac (<kbd>Shift</kbd> <kbd>⌘</kbd> <kbd>5</kbd>),
the Snipping Tool on Windows, or OBS. Or skip recording and give the command-line tool your
app's URL.

## Development

```bash
npm install
npm run dev        # the studio at http://localhost:5173
npm run typecheck
npm run build      # the static site in dist/, which the command-line tool uses
npm run media      # regenerates docs/hero.avif, docs/hero.webp and public/og.png
```

| Path | Contents |
| --- | --- |
| `src/engine` | The renderer: devices, shots, backdrops, light and export |
| `src/studio.ts` | The studio interface |
| `src/headless.ts` | The page the command-line tool drives |
| `cli/mockreel.mjs` | The command-line tool |
| `skills/mockreel` | The agent skill |

## Contributing

Shots are the easiest place to start. Each is a function in
[`src/engine/presets.ts`](src/engine/presets.ts) that places the devices and the camera for
a moment in time. If there's a camera move you want, open an issue with a reference video.
Before a pull request, run `npm run typecheck` and `npm run build`.

## License

MIT. Built with [three.js](https://threejs.org), [Mediabunny](https://mediabunny.dev) and the
[Archivo](https://fonts.google.com/specimen/Archivo) typeface.
