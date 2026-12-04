// Deterministic motion helpers. Everything in Mockreel is a pure function of
// time, so a frame rendered in the browser preview, the in-browser exporter and
// the headless CLI is pixel-identical.

export const clamp = (x: number, a = 0, b = 1) => Math.min(b, Math.max(a, x));
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const deg = (d: number) => (d * Math.PI) / 180;

/** Normalised progress of t through the window [a, b]. */
export const range = (t: number, a: number, b: number) => clamp((t - a) / (b - a));

export const easeInOutCubic = (t: number) =>
  t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
export const easeOutCubic = (t: number) => 1 - Math.pow(1 - t, 3);
export const easeOutQuint = (t: number) => 1 - Math.pow(1 - t, 5);
export const easeInOutSine = (t: number) => -(Math.cos(Math.PI * t) - 1) / 2;
export const easeOutExpo = (t: number) => (t >= 1 ? 1 : 1 - Math.pow(2, -10 * t));

/**
 * Closed-form critically/under-damped spring step response (0 → 1).
 * `stiffness` and `damping` feel like the usual UI spring parameters.
 */
export function spring(t: number, stiffness = 170, damping = 22, mass = 1): number {
  if (t <= 0) return 0;
  const w0 = Math.sqrt(stiffness / mass);
  const zeta = damping / (2 * Math.sqrt(stiffness * mass));
  if (zeta < 1) {
    const wd = w0 * Math.sqrt(1 - zeta * zeta);
    return 1 - Math.exp(-zeta * w0 * t) * (Math.cos(wd * t) + ((zeta * w0) / wd) * Math.sin(wd * t));
  }
  return 1 - Math.exp(-w0 * t) * (1 + w0 * t);
}

/** Spring that starts at `start` seconds. */
export const springAt = (t: number, start: number, stiffness?: number, damping?: number) =>
  spring(t - start, stiffness, damping);

/** Gentle deterministic idle float. */
export const float = (t: number, amp = 0.02, speed = 1) => Math.sin(t * speed * 1.3) * amp;
