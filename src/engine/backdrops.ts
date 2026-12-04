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
}

export const BACKDROPS: Backdrop[] = [
  { id: 'graphite', name: 'Graphite', color: '#333334', light: false, gloss: 0.22 },
  { id: 'black', name: 'Black', color: '#121212', light: false, gloss: 0.3 },
  { id: 'white', name: 'White', color: '#ececea', light: true, gloss: 0 },
  { id: 'fog', name: 'Fog', color: '#b8bcc0', light: true, gloss: 0 },
  { id: 'sand', name: 'Sand', color: '#cbbda5', light: true, gloss: 0 },
  { id: 'butter', name: 'Butter', color: '#e8c55a', light: true, gloss: 0 },
  { id: 'sage', name: 'Sage', color: '#8fa287', light: true, gloss: 0 },
  { id: 'cobalt', name: 'Cobalt', color: '#2d4ea6', light: false, gloss: 0.16 },
  { id: 'red', name: 'Red', color: '#b3332b', light: false, gloss: 0.14 },
  { id: 'transparent', name: 'Transparent', color: null, light: false, gloss: 0 },
];

export const DEFAULT_BACKDROP = 'graphite';

export const getBackdrop = (id: string) => BACKDROPS.find((b) => b.id === id) ?? BACKDROPS[0];
