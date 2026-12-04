// Backdrops are physical seamless paper sweeps, lit by the studio lights —
// the way product photographers shoot. `null` colour means a transparent render.

export interface Backdrop {
  id: string;
  name: string;
  /** Paper colour (sRGB), or null for a transparent background. */
  color: string | null;
  /** Light papers get dark titles. */
  light: boolean;
}

export const BACKDROPS: Backdrop[] = [
  { id: 'graphite', name: 'Graphite', color: '#3b3b3b', light: false },
  { id: 'black', name: 'Black', color: '#141414', light: false },
  { id: 'white', name: 'White', color: '#ececea', light: true },
  { id: 'fog', name: 'Fog', color: '#b8bcc0', light: true },
  { id: 'sand', name: 'Sand', color: '#cbbda5', light: true },
  { id: 'butter', name: 'Butter', color: '#e8c55a', light: true },
  { id: 'sage', name: 'Sage', color: '#8fa287', light: true },
  { id: 'cobalt', name: 'Cobalt', color: '#2d4ea6', light: false },
  { id: 'red', name: 'Red', color: '#b3332b', light: false },
  { id: 'transparent', name: 'Transparent', color: null, light: false },
];

export const DEFAULT_BACKDROP = 'graphite';

export const getBackdrop = (id: string) => BACKDROPS.find((b) => b.id === id) ?? BACKDROPS[0];
