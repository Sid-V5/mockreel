// Backdrops are physical seamless paper sweeps, lit by the studio lights —
// the way product photographers shoot. `null` colour means a transparent render.

export interface Backdrop {
  id: string;
  name: string;
  /** Paper colour (sRGB), or null for a transparent background. */
  color: string | null;
  /** Light papers get dark titles. */
  light: boolean;
  /** Strength of the floor's reflection of the devices: a glossy studio floor. */
  gloss: number;
  glow?: string;
}

export const BACKDROPS: Backdrop[] = [
  { id: 'graphite', name: 'Graphite', color: '#252b37', light: false, gloss: 0.12 },
  { id: 'black', name: 'Black', color: '#16171a', light: false, gloss: 0.16 },
  { id: 'white', name: 'White', color: '#ececea', light: true, gloss: 0 },
  { id: 'fog', name: 'Fog', color: '#b8bcc0', light: true, gloss: 0 },
  { id: 'sand', name: 'Sand', color: '#d1c3ad', light: true, gloss: 0 },
  { id: 'butter', name: 'Butter', color: '#e8c55a', light: true, gloss: 0 },
  { id: 'sage', name: 'Sage', color: '#8fa287', light: true, gloss: 0 },
  { id: 'cobalt', name: 'Cobalt', color: '#2f498e', light: false, gloss: 0.10 },
  { id: 'red', name: 'Red', color: '#b3332b', light: false, gloss: 0.14 },
  { id: 'iris', name: 'Iris', color: '#9caae5', light: true, gloss: 0, glow: '#eee2ff' },
  { id: 'peach', name: 'Peach', color: '#e8a797', light: true, gloss: 0, glow: '#fff0d7' },
  { id: 'mist', name: 'Mist', color: '#a9b8c0', light: true, gloss: 0, glow: '#f4f6f6' },
  { id: 'transparent', name: 'Transparent', color: null, light: false, gloss: 0 },
];

export const DEFAULT_BACKDROP = 'graphite';

export function backdropSwatch({ color, glow }: Backdrop) {
  return glow ? `radial-gradient(ellipse at 32% 12%, ${glow}, ${color})` : color;
}

/** Any colour as a backdrop: `#rrggbb`. */
export const isCustomColor = (id: string) => /^#[0-9a-f]{6}$/i.test(id);

const custom = new Map<string, Backdrop>();

/** A paper in any colour. Titles flip to dark on light papers; dark papers get a glossy floor. */
function customBackdrop(hex: string): Backdrop {
  const lin = (i: number) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const lum = 0.2126 * lin(1) + 0.7152 * lin(3) + 0.0722 * lin(5);
  const id = hex.toLowerCase();
  return { id, name: id.toUpperCase(), color: id, light: lum > 0.2, gloss: lum < 0.03 ? 0.28 : lum < 0.2 ? 0.16 : 0 };
}

export function getBackdrop(id: string): Backdrop {
  const b = BACKDROPS.find((x) => x.id === id);
  if (b) return b;
  if (!isCustomColor(id)) return BACKDROPS[0];
  let c = custom.get(id);
  if (!c) {
    if (custom.size > 64) custom.clear(); // dragging through a colour picker makes many
    custom.set(id, (c = customBackdrop(id)));
  }
  return c;
}
