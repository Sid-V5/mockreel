# Performance

The goal: at least 60 fps in the preview on an ordinary laptop, no hitch when you switch
anything, and frame-exact export however slow the machine is.

## Setup

- A laptop with an Intel UHD integrated GPU, Windows 11, headless Chrome 158 (ANGLE on Direct3D 11).
- The production build served locally, in a 1440×900 window.
- `npm run bench` drives the real interface with clicks: 5 s of playback, then a device,
  shot, backdrop, finish and aspect change every 1.2 s, then 4 s more of playback. It records
  every animation frame and every long task.

Headless Chrome isn't synced to a display, so frame intervals come in steps of about 6 ms.
Read the numbers as how long frames take. Any frame under 16.7 ms makes a 60 Hz refresh.

## Results

| | 1.25x density | 2x density |
| --- | --- | --- |
| Stage visible after navigation | 0.65 s | 0.83 s |
| Slowest frame while it fades in | 30 ms | 30 ms |
| Median frame, playing and switching | 6 to 12 ms | 6 to 12 ms |
| 95th percentile frame | 12.3 ms or less | 18.2 ms or less |
| Long tasks after the stage appears | none | none |

| Export, command-line tool, browser startup included | Time |
| --- | --- |
| 6 s at 1080p, 60 fps (360 frames) | 11.5 s |
| 6 s at 4K, 30 fps (180 frames) | 16.2 s |

## What made the difference

- **Texture uploads.** Uploading a 1920×1200 frame as an sRGB texture took 107 to 139 ms in
  Chrome here; plain RGBA8 takes about 5 ms. Screens upload as RGBA8 and the shader decodes sRGB.
- **Shaders compile before the first frame.** `compileAsync` uses `KHR_parallel_shader_compile`.
  Passes outside the scene graph (the contact shadow's depth pass and two blur passes) are
  compiled explicitly, with the exact state they draw with.
- **No synchronous error checks in production.** three.js checks every shader after linking by
  default, which waits on the GPU. That's on only in development.
- **Devices are built while the page is idle** and kept in a small cache, so a switch is a
  lookup instead of a 9 to 21 ms build and a compile.
- **Startup is staggered.** The stage compiles and draws its first frame while invisible, then
  fades in. The encoder probe, which can stall the GPU while it wakes the hardware encoder, waits
  until you point at Export or change an output setting.
- **The right resolution from the first frame.** On a dense display, the studio times a few
  frames before the stage appears and starts at a density the GPU can hold. After that, a
  governor watches frame times. It steps down only when the typical frame misses the budget or
  one in ten runs late, and it rarely steps up, because each resize reallocates the multisampled
  buffer, a hitch of about 50 ms.
- **No preserved drawing buffer.** Thumbnails and export read pixels in the same task as the
  draw, so the browser can skip a copy every frame.
- **Less to load.** About 175 KB of compressed JavaScript at first. The video encoder library
  loads when it's needed.

One known blip: when the shot thumbnails start rendering during the fade-in, their renderer's
first GL calls can delay one frame to about 40 ms.

## Reproduce

```bash
npm run build
npm run preview
npm run bench                            # in a second terminal
npm run bench -- http://localhost:4173/ 2 # at 2x density
```

In the studio, press <kbd>&#96;</kbd> for live frame times and render size.
