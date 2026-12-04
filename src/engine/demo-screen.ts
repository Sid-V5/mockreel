// The demo app shown before anyone drops in a recording: "Weekday", a calendar.
// A cursor drags an event to another day, the way a real product demo would.
// Pure function of (size, t) so every export is deterministic.

const FONT = '"Archivo Variable", Archivo, "Helvetica Neue", Arial, sans-serif';

type Cal = 'product' | 'design' | 'launch' | 'research' | 'personal';
const CAL: Record<Cal, { fill: string; ink: string; dot: string; name: string }> = {
  product: { fill: '#dce7fb', ink: '#1d4ea3', dot: '#3b74d9', name: 'Product' },
  design: { fill: '#fde3d5', ink: '#a5421b', dot: '#e8743f', name: 'Design' },
  launch: { fill: '#fbeaa8', ink: '#735500', dot: '#d9a400', name: 'Launch' },
  research: { fill: '#e7e1fb', ink: '#4f34a3', dot: '#7a5ae0', name: 'Research' },
  personal: { fill: '#d9f0e0', ink: '#1c6a3a', dot: '#38a463', name: 'Personal' },
};

interface Ev {
  day: number; // 0 = Mon
  start: number; // hours
  end: number;
  title: string;
  cal: Cal;
}

const EVENTS: Ev[] = [
  { day: 0, start: 9, end: 10, title: 'Weekly planning', cal: 'product' },
  { day: 0, start: 13, end: 14.5, title: 'Design crit', cal: 'design' },
  { day: 1, start: 10, end: 11.5, title: 'User interviews', cal: 'research' },
  { day: 1, start: 15, end: 16, title: '1:1 with Sam', cal: 'personal' },
  { day: 2, start: 9.5, end: 10.5, title: 'Standup', cal: 'product' },
  { day: 2, start: 14, end: 15, title: 'Copy pass', cal: 'design' },
  { day: 3, start: 9, end: 10, title: 'Press briefing', cal: 'launch' },
  { day: 3, start: 16, end: 17, title: 'Climbing', cal: 'personal' },
  { day: 4, start: 10, end: 12, title: 'Launch day', cal: 'launch' },
  { day: 4, start: 15, end: 16.5, title: 'Retro', cal: 'product' },
  { day: 5, start: 11, end: 12.5, title: 'Brunch', cal: 'personal' },
];
// The event the cursor moves: Wed 11:00 → Thu 13:00.
const MOVED: Ev = { day: 2, start: 11, end: 12.5, title: 'Launch review', cal: 'launch' };
const MOVED_TO = { day: 3, start: 13 };

const clamp = (x: number) => Math.min(1, Math.max(0, x));
const win = (t: number, a: number, b: number) => clamp((t - a) / (b - a));
const ease = (x: number) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);
const out = (x: number) => 1 - Math.pow(1 - x, 3);
const lerp = (a: number, b: number, k: number) => a + (b - a) * k;

function rr(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

function text(ctx: CanvasRenderingContext2D, s: string, x: number, y: number, size: number, weight: number, color: string, align: CanvasTextAlign = 'left') {
  ctx.font = `${weight} ${size}px ${FONT}`;
  ctx.fillStyle = color;
  ctx.textAlign = align;
  ctx.fillText(s, x, y);
}

function cursor(ctx: CanvasRenderingContext2D, x: number, y: number, s: number, pressed: boolean) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(s * (pressed ? 0.92 : 1), s * (pressed ? 0.92 : 1));
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(0, 26);
  ctx.lineTo(6.5, 20);
  ctx.lineTo(11, 30);
  ctx.lineTo(15, 28.3);
  ctx.lineTo(10.6, 18.6);
  ctx.lineTo(19, 18.6);
  ctx.closePath();
  ctx.shadowColor = 'rgba(0,0,0,0.25)';
  ctx.shadowBlur = 6;
  ctx.shadowOffsetY = 2;
  ctx.fillStyle = '#111';
  ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.lineWidth = 2;
  ctx.strokeStyle = '#fff';
  ctx.stroke();
  ctx.restore();
}

function eventBlock(ctx: CanvasRenderingContext2D, ev: Ev, x: number, y: number, w: number, h: number, s: number, alpha = 1, lifted = 0) {
  const c = CAL[ev.cal];
  ctx.save();
  ctx.globalAlpha = alpha;
  if (lifted > 0) {
    ctx.shadowColor = `rgba(20,20,20,${0.22 * lifted})`;
    ctx.shadowBlur = 24 * s * lifted;
    ctx.shadowOffsetY = 10 * s * lifted;
  }
  rr(ctx, x, y, w, h, 9 * s);
  ctx.fillStyle = c.fill;
  ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  text(ctx, ev.title, x + 12 * s, y + 26 * s, 16 * s, 620, c.ink);
  if (h > 60 * s) text(ctx, fmtRange(ev.start, ev.end), x + 12 * s, y + 48 * s, 13.5 * s, 450, c.ink);
  ctx.restore();
}

function fmt(h: number) {
  const hh = Math.floor(h);
  const mm = Math.round((h - hh) * 60);
  const h12 = ((hh + 11) % 12) + 1;
  return `${h12}${mm ? ':' + String(mm).padStart(2, '0') : ''}`;
}
function fmtRange(a: number, b: number) {
  const am = (h: number) => (h < 12 ? 'AM' : 'PM');
  return am(a) === am(b) ? `${fmt(a)}–${fmt(b)} ${am(b)}` : `${fmt(a)} ${am(a)} – ${fmt(b)} ${am(b)}`;
}

// ---------------------------------------------------------------------------
// Rendering is split for speed: the calendar chrome and the settled events are
// painted once into cached layers, and each frame blits a layer and draws only
// what moves (about five text runs instead of a hundred). Frames whose moving
// parts are unchanged are skipped entirely, so the texture isn't re-uploaded.
// Output is pixel-identical to drawing everything from scratch.

/** All staggered events have landed by this time. */
const STAGGER_END = 0.35 + (EVENTS.length - 1) * 0.035;
/** End of the phone layout's own stagger. */
const PHONE_STAGGER_END = 0.5 + 4 * 0.07;
const NOW_HOUR = 11.6;

interface Grid {
  s: number;
  sw: number;
  mx: number;
  gx: number;
  gw: number;
  colW: number;
  top: number;
  rowH: number;
  evW: number;
}

const START_HOUR = 8;

function grid(w: number): Grid {
  const s = w / 1920;
  const sw = 300 * s;
  const mx = sw + 40 * s;
  const gx = mx + 56 * s;
  const gw = w - gx - 32 * s;
  const colW = gw / 7;
  return { s, sw, mx, gx, gw, colW, top: 182 * s, rowH: 96 * s, evW: colW - 12 * s };
}

const slot = (g: Grid, day: number, hr: number) => ({ x: g.gx + day * g.colW + 6 * g.s, y: g.top + (hr - START_HOUR) * g.rowH + 3 * g.s });

/** Animation state of everything that moves; equal keys mean identical frames. */
function frameKey(t: number, portrait: boolean) {
  const q = (x: number) => Math.round(x * 1000);
  if (portrait) return t < PHONE_STAGGER_END ? `s${q(t)}` : `c${q(win(t, 1.6, 2.0))}`;
  if (t < STAGGER_END) return `s${q(t)}`;
  return [
    win(t, 0.4, 0.75), // moved event appears
    win(t, 0.3, 1.2), // cursor approaches
    win(t, 1.25, 1.4), // press
    win(t, 1.4, 2.6), // drag
    win(t, 2.6, 2.78), // release
    win(t, 2.9, 3.8), // cursor leaves
    win(t, 2.85, 3.15), // toast in
    win(t, 5.6, 5.9), // toast out
  ]
    .map(q)
    .join(',');
}

export class DemoScreen {
  private chrome: HTMLCanvasElement | null = null;
  private settled: HTMLCanvasElement | null = null;
  private key = '';
  constructor(
    readonly w: number,
    readonly h: number,
  ) {}

  /** Drop cached layers (e.g. once the real typeface has loaded). */
  invalidate() {
    this.chrome = this.settled = null;
    this.key = '';
  }

  /** Draw time t. Returns false, drawing nothing, when the frame would be identical to the last one. */
  draw(ctx: CanvasRenderingContext2D, t: number): boolean {
    const portrait = this.h > this.w;
    const key = frameKey(t, portrait);
    if (key === this.key) return false;
    this.key = key;
    if (portrait) {
      drawPhone(ctx, this.w, this.h, t);
      return true;
    }
    const g = grid(this.w);
    if (t >= STAGGER_END) {
      this.settled ??= this.layer(g, true);
      ctx.drawImage(this.settled, 0, 0);
    } else {
      this.chrome ??= this.layer(g, false);
      ctx.drawImage(this.chrome, 0, 0);
      drawEvents(ctx, g, t);
    }
    drawMoving(ctx, g, this.w, this.h, t);
    return true;
  }

  private layer(g: Grid, withEvents: boolean) {
    const c = document.createElement('canvas');
    c.width = this.w;
    c.height = this.h;
    const ctx = c.getContext('2d')!;
    drawChrome(ctx, g, this.w, this.h);
    if (withEvents) drawEvents(ctx, g, Infinity);
    return c;
  }
}

/** Uncached, for one-off frames. */
export function drawDemoScreen(ctx: CanvasRenderingContext2D, w: number, h: number, t: number) {
  new DemoScreen(w, h).draw(ctx, t);
}

function drawEvents(ctx: CanvasRenderingContext2D, g: Grid, t: number) {
  EVENTS.forEach((ev, i) => {
    const k = out(win(t, 0.05 + i * 0.035, 0.35 + i * 0.035));
    const p = slot(g, ev.day, ev.start);
    eventBlock(ctx, ev, p.x, p.y + (1 - k) * 10 * g.s, g.evW, (ev.end - ev.start) * g.rowH - 6 * g.s, g.s, k);
  });
}

function drawChrome(ctx: CanvasRenderingContext2D, g: Grid, w: number, h: number) {
  const { s, sw, mx, gx, gw, colW, top, rowH } = g;
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);

  // ---- sidebar
  ctx.fillStyle = '#f6f6f5';
  ctx.fillRect(0, 0, sw, h);
  ctx.fillStyle = '#e9e9e7';
  ctx.fillRect(sw - 1 * s, 0, 1 * s, h);
  rr(ctx, 32 * s, 36 * s, 30 * s, 30 * s, 8 * s);
  ctx.fillStyle = '#141414';
  ctx.fill();
  text(ctx, 'W', 47 * s, 58 * s, 18 * s, 700, '#fff', 'center');
  text(ctx, 'Weekday', 74 * s, 58 * s, 21 * s, 650, '#141414');

  rr(ctx, 32 * s, 96 * s, 236 * s, 46 * s, 10 * s);
  ctx.fillStyle = '#141414';
  ctx.fill();
  text(ctx, '+   New event', 150 * s, 125 * s, 16 * s, 560, '#fff', 'center');

  text(ctx, 'December 2026', 34 * s, 196 * s, 16 * s, 620, '#141414');
  const letters = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];
  const cell = 33 * s;
  letters.forEach((l, i) => text(ctx, l, 50 * s + i * cell, 230 * s, 12.5 * s, 500, '#8a8a86', 'center'));
  for (let d = 1; d <= 31; d++) {
    const idx = d; // Dec 1 2026 is a Tuesday → column 1
    const col = idx % 7;
    const row = Math.floor(idx / 7);
    const cx = 50 * s + col * cell;
    const cy = 262 * s + row * 32 * s;
    if (d === 9) {
      ctx.fillStyle = '#141414';
      ctx.beginPath();
      ctx.arc(cx, cy - 5 * s, 14 * s, 0, Math.PI * 2);
      ctx.fill();
    } else if (d >= 7 && d <= 13) {
      ctx.fillStyle = '#ebebe8';
      ctx.beginPath();
      ctx.arc(cx, cy - 5 * s, 14 * s, 0, Math.PI * 2);
      ctx.fill();
    }
    text(ctx, String(d), cx, cy, 13.5 * s, d === 9 ? 650 : 450, d === 9 ? '#fff' : '#3a3a38', 'center');
  }

  text(ctx, 'Calendars', 34 * s, 470 * s, 13.5 * s, 560, '#8a8a86');
  (Object.keys(CAL) as Cal[]).forEach((k, i) => {
    const y = 508 * s + i * 38 * s;
    rr(ctx, 34 * s, y - 14 * s, 16 * s, 16 * s, 4 * s);
    ctx.fillStyle = CAL[k].dot;
    ctx.fill();
    text(ctx, CAL[k].name, 62 * s, y, 16 * s, 470, '#2c2c2a');
  });

  // ---- header
  text(ctx, 'December 2026', mx, 74 * s, 34 * s, 700, '#141414');
  const segX = w - 40 * s - 270 * s;
  rr(ctx, segX, 44 * s, 270 * s, 42 * s, 10 * s);
  ctx.fillStyle = '#f1f1ef';
  ctx.fill();
  rr(ctx, segX + 92 * s, 48 * s, 86 * s, 34 * s, 8 * s);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ['Day', 'Week', 'Month'].forEach((l, i) => text(ctx, l, segX + 47 * s + i * 90 * s, 71 * s, 15 * s, i === 1 ? 620 : 480, i === 1 ? '#141414' : '#6d6d69', 'center'));
  rr(ctx, segX - 110 * s, 44 * s, 90 * s, 42 * s, 10 * s);
  ctx.strokeStyle = '#e2e2df';
  ctx.lineWidth = 1.5 * s;
  ctx.stroke();
  text(ctx, 'Today', segX - 65 * s, 71 * s, 15 * s, 540, '#141414', 'center');

  // ---- week grid
  const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  days.forEach((d, i) => {
    const cx = gx + i * colW + 14 * s;
    text(ctx, d, cx, 140 * s, 14 * s, 500, '#8a8a86');
    const n = 7 + i;
    if (n === 9) {
      ctx.fillStyle = '#141414';
      ctx.beginPath();
      ctx.arc(cx + 50 * s, 134 * s, 17 * s, 0, Math.PI * 2);
      ctx.fill();
    }
    text(ctx, String(n), cx + 50 * s, 141 * s, 18 * s, 640, n === 9 ? '#fff' : '#141414', 'center');
  });
  ctx.fillStyle = '#ededeb';
  ctx.fillRect(mx, top - 12 * s, w - mx, 1 * s);
  for (let i = 0; i <= 11; i++) {
    const y = top + i * rowH;
    ctx.fillStyle = '#f0f0ee';
    ctx.fillRect(gx, y, gw, 1 * s);
    const hr = START_HOUR + i;
    text(ctx, `${((hr + 11) % 12) + 1} ${hr < 12 ? 'AM' : 'PM'}`, gx - 12 * s, y + 5 * s, 12.5 * s, 450, '#9a9a96', 'right');
  }
  for (let i = 1; i < 7; i++) {
    ctx.fillStyle = '#f3f3f1';
    ctx.fillRect(gx + i * colW, top - 12 * s, 1 * s, h - top);
  }
}

/** The dragged event, the now line, the cursor and the toast. */
function drawMoving(ctx: CanvasRenderingContext2D, g: Grid, w: number, h: number, t: number) {
  const { s, sw, gx, colW, top, rowH, evW } = g;
  // ---- drag interaction
  const from = slot(g, MOVED.day, MOVED.start);
  const to = slot(g, MOVED_TO.day, MOVED_TO.start);
  const evH = (MOVED.end - MOVED.start) * rowH - 6 * s;
  const grab = { x: from.x + evW * 0.55, y: from.y + 22 * s };
  const press = win(t, 1.25, 1.4);
  const drag = ease(win(t, 1.4, 2.6));
  const release = win(t, 2.6, 2.78);
  const lifted = press * (1 - release);
  const appear = out(win(t, 0.4, 0.75));
  const bx = lerp(from.x, to.x, drag);
  const by = lerp(from.y, to.y, drag);
  if (drag > 0 && release < 1) {
    // ghost of the original slot
    ctx.save();
    ctx.setLineDash([6 * s, 5 * s]);
    ctx.strokeStyle = '#d9a400';
    ctx.lineWidth = 1.5 * s;
    rr(ctx, from.x, from.y, evW, evH, 9 * s);
    ctx.stroke();
    ctx.restore();
  }
  ctx.save();
  if (lifted > 0) {
    ctx.translate(bx + evW / 2, by + evH / 2);
    ctx.scale(1 + 0.025 * lifted, 1 + 0.025 * lifted);
    ctx.translate(-(bx + evW / 2), -(by + evH / 2));
  }
  eventBlock(ctx, MOVED, bx, by, evW, evH, s, appear, lifted);
  ctx.restore();

  // now line (Wednesday column), drawn over events like a real calendar
  const ny = top + (NOW_HOUR - START_HOUR) * rowH;
  const nx = gx + 2 * colW;
  ctx.fillStyle = '#e5484d';
  ctx.fillRect(nx, ny - 1 * s, colW, 2 * s);
  ctx.beginPath();
  ctx.arc(nx, ny, 5 * s, 0, Math.PI * 2);
  ctx.fill();

  // cursor path: approach → drag → leave
  const approach = ease(win(t, 0.3, 1.2));
  const leave = ease(win(t, 2.9, 3.8));
  const c0 = { x: w * 0.78, y: h * 0.86 };
  const c3 = { x: w * 0.9, y: h * 0.95 };
  let cx = lerp(c0.x, grab.x, approach);
  let cy = lerp(c0.y, grab.y, approach);
  if (drag > 0) {
    cx = grab.x + (to.x - from.x) * drag;
    cy = grab.y + (to.y - from.y) * drag;
  }
  if (leave > 0) {
    cx = lerp(grab.x + (to.x - from.x), c3.x, leave);
    cy = lerp(grab.y + (to.y - from.y), c3.y, leave);
  }
  cursor(ctx, cx, cy, 1.25 * s, lifted > 0.5);

  // confirmation toast
  const toast = out(win(t, 2.85, 3.15)) * (1 - win(t, 5.6, 5.9));
  if (toast > 0) {
    const tw = 430 * s;
    const th = 56 * s;
    const tx = (sw + w) / 2 - tw / 2;
    const ty = h - 96 * s + (1 - toast) * 16 * s;
    ctx.save();
    ctx.globalAlpha = toast;
    ctx.shadowColor = 'rgba(0,0,0,0.18)';
    ctx.shadowBlur = 24 * s;
    ctx.shadowOffsetY = 8 * s;
    rr(ctx, tx, ty, tw, th, 12 * s);
    ctx.fillStyle = '#141414';
    ctx.fill();
    ctx.shadowColor = 'transparent';
    text(ctx, 'Launch review moved to Thu, 1:00 PM', tx + 22 * s, ty + 35 * s, 16 * s, 520, '#fff');
    text(ctx, 'Undo', tx + tw - 22 * s, ty + 35 * s, 16 * s, 620, '#f3c94b', 'right');
    ctx.restore();
  }
}

function drawPhone(ctx: CanvasRenderingContext2D, w: number, h: number, t: number) {
  const s = w / 640;
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);

  text(ctx, '9:41', 56 * s, 62 * s, 24 * s, 620, '#141414');
  ctx.fillStyle = '#141414';
  for (let i = 0; i < 4; i++) ctx.fillRect(w - 150 * s + i * 9 * s, 52 * s - i * 4 * s, 6 * s, 10 * s + i * 4 * s);
  rr(ctx, w - 100 * s, 44 * s, 44 * s, 20 * s, 6 * s);
  ctx.fill();

  text(ctx, 'Wednesday', 40 * s, 178 * s, 24 * s, 500, '#8a8a86');
  text(ctx, 'December 9', 40 * s, 230 * s, 50 * s, 700, '#141414');

  const letters = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];
  const cw = (w - 80 * s) / 7;
  letters.forEach((l, i) => {
    const cx = 40 * s + cw * i + cw / 2;
    text(ctx, l, cx, 298 * s, 18 * s, 500, '#8a8a86', 'center');
    if (i === 2) {
      ctx.fillStyle = '#141414';
      ctx.beginPath();
      ctx.arc(cx, 336 * s, 26 * s, 0, Math.PI * 2);
      ctx.fill();
    }
    text(ctx, String(7 + i), cx, 344 * s, 22 * s, 620, i === 2 ? '#fff' : '#141414', 'center');
  });

  const items: { time: string; title: string; cal: Cal; done?: boolean }[] = [
    { time: '9:30', title: 'Standup', cal: 'product' },
    { time: '11:00', title: 'Launch review', cal: 'launch' },
    { time: '2:00', title: 'Copy pass', cal: 'design' },
    { time: '4:00', title: 'Ship checklist', cal: 'launch' },
    { time: '6:30', title: 'Climbing', cal: 'personal' },
  ];
  const check = out(win(t, 1.6, 2.0));
  items.forEach((it, i) => {
    const k = out(win(t, 0.1 + i * 0.07, 0.5 + i * 0.07));
    const y = 412 * s + i * 160 * s + (1 - k) * 24 * s;
    if (y > h - 220 * s) return;
    ctx.save();
    ctx.globalAlpha = k;
    rr(ctx, 32 * s, y, w - 64 * s, 136 * s, 22 * s);
    ctx.fillStyle = CAL[it.cal].fill;
    ctx.fill();
    text(ctx, it.time, 64 * s, y + 58 * s, 22 * s, 600, CAL[it.cal].ink);
    text(ctx, i === 0 || i === 1 ? 'AM' : 'PM', 64 * s, y + 90 * s, 17 * s, 500, CAL[it.cal].ink);
    text(ctx, it.title, 170 * s, y + 76 * s, 28 * s, 640, CAL[it.cal].ink);
    // checkbox; the standup gets ticked off
    const bx = w - 104 * s;
    const by = y + 46 * s;
    rr(ctx, bx, by, 44 * s, 44 * s, 22 * s);
    ctx.lineWidth = 3 * s;
    ctx.strokeStyle = CAL[it.cal].ink;
    ctx.globalAlpha = k * 0.55;
    ctx.stroke();
    ctx.globalAlpha = k;
    if (i === 0 && check > 0) {
      ctx.fillStyle = CAL[it.cal].ink;
      ctx.beginPath();
      ctx.arc(bx + 22 * s, by + 22 * s, 22 * s * check, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 4 * s;
      ctx.beginPath();
      ctx.moveTo(bx + 12 * s, by + 23 * s);
      ctx.lineTo(bx + 12 * s + 7 * s * check, by + 23 * s + 7 * s * check);
      if (check > 0.5) ctx.lineTo(bx + 19 * s + 14 * s * (check - 0.5) * 2, by + 30 * s - 16 * s * (check - 0.5) * 2);
      ctx.stroke();
    }
    ctx.restore();
  });

  // tab bar
  ctx.fillStyle = '#f6f6f5';
  ctx.fillRect(0, h - 150 * s, w, 150 * s);
  ctx.fillStyle = '#e9e9e7';
  ctx.fillRect(0, h - 150 * s, w, 1 * s);
  ['Today', 'Week', 'Search', 'You'].forEach((l, i) => {
    const cx = w * (0.125 + i * 0.25);
    const active = i === 0;
    rr(ctx, cx - 16 * s, h - 122 * s, 32 * s, 32 * s, 9 * s);
    ctx.fillStyle = active ? '#141414' : '#c4c4c0';
    ctx.fill();
    text(ctx, l, cx, h - 64 * s, 18 * s, active ? 620 : 480, active ? '#141414' : '#8a8a86', 'center');
  });
  rr(ctx, w / 2 - 90 * s, h - 22 * s, 180 * s, 8 * s, 4 * s);
  ctx.fillStyle = '#141414';
  ctx.fill();
}
