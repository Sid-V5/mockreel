const clamp = value => Math.max(0, Math.min(1, value));

export const captureFps = fps => Math.min(60, fps);
export const captureCount = (duration, fps) => Math.max(1, Math.ceil(duration * fps - 1e-7));
export const clickFrame = (at, duration, fps) => Math.min(captureCount(duration, fps) - 1, Math.ceil(at * duration * fps));

export const captureDensity = (viewport, width, height, limit) => Math.min(limit, Math.max(1, width / viewport.width, height / viewport.height));

function progress(value) {
  const t = clamp(value), split = .33;
  const part = t < split ? t / split : (1 - t) / (1 - split);
  const travel = part ** 3 * (2 - part);
  return t < split ? split * travel : 1 - (1 - split) * travel;
}

export function sampleCursor(cursor, time, duration, click, out) {
  const phase = time / duration;
  const clickPhase = click / duration;
  const away = cursor.to && phase > .48;
  const startX = away ? cursor.x : .8, startY = away ? cursor.y : .84;
  const endX = away ? cursor.to.x : cursor.x, endY = away ? cursor.to.y : cursor.y;
  const k = away ? progress((phase - .48) / .38) : progress((phase - clickPhase * .14) / Math.max(.001, clickPhase * .65));
  const arc = 4 * k * (1 - k);
  out.x = clamp(startX + (endX - startX) * k + .08 * (endY - startY) * arc);
  out.y = clamp(startY + (endY - startY) * k - .12 * (endX - startX) * arc);
  out.age = time - click;
  out.alpha = cursor.to ? 1 - progress((phase - .96) / .04) : 1 - progress((out.age - .55) / .4);
  return out;
}
