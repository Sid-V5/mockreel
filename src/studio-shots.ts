import type { DeviceKind } from './engine/devices';

// Each diagram follows the direction of its shot. These are CSS-animated
// schematics, so opening the picker needs no extra canvas or GPU render.
const paths: Record<string, string> = {
  keynote: 'M17 34C19 18 37 9 61 12L77 16',
  reveal: 'M48 38C44 31 46 20 58 7',
  hero: 'M12 30C19 6 65 5 84 26',
  turntable: 'M82 22C82 43 13 43 13 22S82 1 82 22Z',
  flip: 'M24 9C6 26 33 43 61 33L73 23',
  dive: 'M18 36L73 11',
  float: 'M13 31C30 35 32 8 53 11S68 26 84 16',
  glide: 'M13 25C32 15 58 20 84 18',
  tilt: 'M20 33Q31 10 77 12',
  focus: 'M76 32Q66 19 48 22',
  duo: 'M83 34C71 35 62 29 59 20',
};

export function shotDiagram(id: string) {
  const path = paths[id];
  return `<span class="shot-map" style="--path:path('${path}')">
    <svg viewBox="0 0 96 46" aria-hidden="true">
      <path class="shot-grid" d="M24 0v46M48 0v46M72 0v46M0 14h96M0 32h96"/>
      <rect class="shot-subject" x="${id === 'duo' ? 34 : 42}" y="17" width="12" height="11" rx="2"/>
      ${id === 'duo' ? '<rect class="shot-subject" x="50" y="19" width="6" height="9" rx="1"/>' : ''}
      <path class="shot-path" d="${path}"/>
      <circle class="shot-dot" r="2.7"/>
    </svg>
  </span>`;
}

const recommendations: Record<DeviceKind, string[]> = {
  laptop: ['keynote', 'hero', 'reveal', 'turntable', 'flip', 'dive', 'float', 'duo'],
  phone: ['hero', 'float', 'turntable', 'flip', 'dive', 'duo'],
  tablet: ['hero', 'float', 'turntable', 'flip', 'dive', 'duo'],
  browser: ['float', 'dive', 'hero', 'duo', 'glide', 'tilt', 'focus'],
  window: ['glide', 'tilt', 'focus', 'float', 'dive', 'hero'],
};

export function suggestedShots(device: DeviceKind) {
  return recommendations[device];
}
