import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { screenTexture, type ScreenSource } from './media';

// All devices are procedural — no third-party models, no trademarks, MIT all
// the way down. Units are roughly decimetres (a laptop is 3 units wide).

export type DeviceKind = 'laptop' | 'phone' | 'tablet' | 'browser';
export type Finish = 'silver' | 'graphite' | 'midnight' | 'sand';

// Metal albedos (sRGB). Real aluminium is bright and slightly cool; the darker
// anodised finishes keep enough value for the strip-light highlights to read.
const FINISHES: Record<Finish, { body: string; dark: string }> = {
  silver: { body: '#d2d4d8', dark: '#1b1c1f' },
  graphite: { body: '#5d5f64', dark: '#121314' },
  midnight: { body: '#2f3440', dark: '#0d0e12' },
  sand: { body: '#cdb996', dark: '#1c1a17' },
};

export const FINISH_LIST = (Object.keys(FINISHES) as Finish[]).map((id) => ({
  id,
  name: id[0].toUpperCase() + id.slice(1),
  color: FINISHES[id].body,
}));

export function roundedRectShape(w: number, h: number, r: number) {
  const s = new THREE.Shape();
  const x = -w / 2;
  const y = -h / 2;
  r = Math.min(r, w / 2, h / 2);
  s.moveTo(x + r, y);
  s.lineTo(x + w - r, y);
  s.quadraticCurveTo(x + w, y, x + w, y + r);
  s.lineTo(x + w, y + h - r);
  s.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  s.lineTo(x + r, y + h);
  s.quadraticCurveTo(x, y + h, x, y + h - r);
  s.lineTo(x, y + r);
  s.quadraticCurveTo(x, y, x + r, y);
  return s;
}

/** Flat rounded-rect with 0..1 UVs across its bounds (ShapeGeometry UVs are in shape space). */
export function roundedPlane(w: number, h: number, r: number, segments = 10) {
  const g = new THREE.ShapeGeometry(roundedRectShape(w, h, r), segments);
  const pos = g.attributes.position;
  const uv = g.attributes.uv;
  for (let i = 0; i < pos.count; i++) {
    uv.setXY(i, pos.getX(i) / w + 0.5, pos.getY(i) / h + 0.5);
  }
  uv.needsUpdate = true;
  return g;
}

/**
 * A rounded slab. `unitUv` maps UVs 0..1 across the bounds (as on a box face) instead of
 * shape units: brushed-metal anisotropy takes its direction and stretch from the UVs,
 * and the laptop's aluminium was tuned on box faces.
 */
function extruded(w: number, h: number, r: number, depth: number, bevel: number, unitUv = false, curveSegments = 24, bevelSegments = 6) {
  const g = new THREE.ExtrudeGeometry(roundedRectShape(w - bevel * 2, h - bevel * 2, Math.max(0.001, r - bevel)), {
    depth,
    bevelEnabled: true,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelSegments,
    curveSegments,
  });
  if (unitUv) {
    const pos = g.attributes.position;
    const uv = g.attributes.uv;
    for (let i = 0; i < pos.count; i++) uv.setXY(i, pos.getX(i) / w + 0.5, pos.getY(i) / h + 0.5);
  }
  g.translate(0, 0, -depth / 2);
  return g;
}

function metal(color: string, roughness = 0.3) {
  // Bead-blasted aluminium: fully metallic, soft but defined reflections of the
  // studio strip lights. Anisotropy gives the faint brushed stretch.
  return new THREE.MeshPhysicalMaterial({
    color,
    metalness: 1,
    roughness,
    anisotropy: 0.25,
    clearcoat: 0.15,
    clearcoatRoughness: 0.35,
  });
}

function glassBlack() {
  // Satin, not mirror: the screen beside it shows no reflection, so a sharp softbox
  // reflection on the bezel alone reads as a glitch rather than as glass.
  return new THREE.MeshPhysicalMaterial({
    color: '#050608',
    metalness: 0,
    roughness: 0.3,
    clearcoat: 0.3,
    clearcoatRoughness: 0.2,
    envMapIntensity: 0.3,
  });
}

/**
 * Position of the light glint that sweeps diagonally across every screen, from about
 * -0.3 (before the top-left corner) to 1.3 (past the bottom-right). Shots set it per
 * frame; anything outside that range is off.
 */
export const GLINT = { value: -9 };

function screenMaterial() {
  // Unlit content (true colours, no light glare) plus a faint additive
  // environment reflection so the glass still catches the studio as it moves.
  const m = new THREE.MeshBasicMaterial({
    color: '#ffffff',
    combine: THREE.AddOperation,
    reflectivity: 0.05,
  });
  m.envMap = Device.env;
  m.toneMapped = false;
  decodeSrgbMap(m);
  const decode = m.onBeforeCompile;
  m.onBeforeCompile = (shader, renderer) => {
    decode(shader, renderer);
    shader.uniforms.glint = GLINT;
    shader.fragmentShader = `uniform float glint;\n${shader.fragmentShader.replace(
      '#include <envmap_fragment>',
      `#include <envmap_fragment>
      #ifdef USE_MAP
        // A soft diagonal band of light, as when a studio light slides across glass.
        float along = (vMapUv.x + (1.0 - vMapUv.y) * 0.55) / 1.55;
        float band = exp(-pow((along - glint) / 0.05, 2.0));
        outgoingLight += vec3(0.16 * band);
      #endif`,
    )}`;
  };
  m.customProgramCacheKey = () => 'mockreel-screen';
  return m;
}

/**
 * Canvas and media textures are uploaded as plain RGBA8 and decoded from sRGB in the
 * shader, as three.js does for video. Chrome's SRGB8_ALPHA8 upload path is 20x slower:
 * about 110 ms for a 1920x1200 frame on a laptop GPU, against 5 ms.
 */
function decodeSrgbMap<M extends THREE.MeshBasicMaterial | THREE.MeshStandardMaterial>(m: M): M {
  m.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <map_fragment>',
      `#ifdef USE_MAP
        vec4 sampledDiffuseColor = sRGBTransferEOTF( texture2D( map, vMapUv ) );
        diffuseColor *= sampledDiffuseColor;
      #endif`,
    );
  };
  m.customProgramCacheKey = () => 'mockreel-srgb-map';
  return m;
}

/**
 * Laptop key caps as one merged geometry, laid out in key units like a real
 * keyboard: a short function row, the number row, three letter rows, and the
 * bottom row with the space bar and the inverted-T arrows. Top surfaces sit at y = 0.
 */
const capsCache = new Map<number, { geometry: THREE.BufferGeometry; depth: number }>();

/** Built once per width and shared by every laptop (all finishes, both GL contexts). */
function keyCaps(width: number) {
  let caps = capsCache.get(width);
  if (!caps) {
    caps = buildKeyCaps(width);
    caps.geometry.userData.shared = true; // never disposed with a device
    capsCache.set(width, caps);
  }
  return caps;
}

function buildKeyCaps(width: number) {
  const u = width / 15;
  const gap = u * 0.13;
  const fnH = u * 0.58;
  const cap = 0.0045;
  const rows: number[][] = [
    Array(14).fill(15 / 14),
    [...Array(13).fill(1), 2],
    [1.5, ...Array(12).fill(1), 1.5],
    [1.75, ...Array(11).fill(1), 2.25],
    [2.25, ...Array(10).fill(1), 2.75],
    [1, 1, 1, 1.25, 5.5, 1.25, 1, 1, 1, 1],
  ];
  const depth = fnH + u * 5;
  const parts: THREE.BufferGeometry[] = [];
  const key = (x: number, z: number, w: number, d: number) => {
    const g = extruded(w - gap, d - gap, Math.min(0.014, (d - gap) / 3), cap, 0.0012, false, 3, 1).rotateX(-Math.PI / 2);
    g.translate(x + w / 2, -cap / 2 - 0.0012, z + d / 2);
    parts.push(g);
  };
  let z = -depth / 2;
  rows.forEach((row, r) => {
    const d = r === 0 ? fnH : u;
    let x = -width / 2;
    row.forEach((n, i) => {
      const w = n * u;
      if (r === 5 && i >= 7) {
        // Arrows: half-height left and right, up and down stacked in the middle.
        if (i === 8) {
          key(x, z, w, d / 2);
          key(x, z + d / 2, w, d / 2);
        } else if (i === 7 || i === 9) {
          key(x, z + d / 2, w, d / 2);
        }
      } else {
        key(x, z, w, d);
      }
      x += w;
    });
    z += d;
  });
  const merged = mergeGeometries(parts);
  parts.forEach((g) => g.dispose());
  return { geometry: merged, depth };
}

function urlBarTexture(url: string) {
  const c = document.createElement('canvas');
  c.width = 1024;
  c.height = 64;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#ebebea';
  ctx.beginPath();
  ctx.roundRect(0, 0, 1024, 64, 32);
  ctx.fill();
  ctx.font = '500 29px "Archivo Variable", Archivo, "Helvetica Neue", Arial, sans-serif';
  const lockW = 17;
  const gap = url ? 12 : 0;
  const x = 512 - (lockW + gap + ctx.measureText(url).width) / 2;
  // A drawn padlock rather than an emoji, so it looks the same on every OS.
  ctx.fillStyle = ctx.strokeStyle = '#6f6f6f';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.roundRect(x, 29, lockW, 14, 3);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(x + lockW / 2, 29, 5.5, Math.PI, 0);
  ctx.stroke();
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(url, x + lockW + gap, 33);
  const t = new THREE.CanvasTexture(c); // sRGB, decoded by decodeSrgbMap
  t.anisotropy = 8;
  return t;
}

export abstract class Device extends THREE.Group {
  /** Studio environment map used for screen-glass reflections (set by Stage). */
  static env: THREE.Texture | null = null;
  abstract readonly kind: DeviceKind;
  /** Width / height of the visible display. */
  abstract readonly screenAspect: number;
  protected screen!: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  get screenMesh() {
    return this.screen;
  }
  /** Rough bounding radius, used by presets to frame shots. */
  abstract readonly size: number;
  /** Half-extents (x, y) of the device as seen from the front, for tight framing. */
  abstract readonly half: [number, number];
  /** Portrait screens prefer the mobile layout of the demo UI. */
  get portrait() {
    return this.screenAspect < 1;
  }
  setMedia(src: ScreenSource) {
    const old = this.screen.material.map;
    const tex = screenTexture(src, this.screenAspect);
    this.screen.material.map = tex;
    this.screen.material.needsUpdate = true;
    if (old && old !== tex) old.dispose();
  }
  /**
   * Screen views are clones sharing one image Source. three.js only re-uploads
   * when the *clone's* version changes, so bump it whenever the source moved on.
   */
  refreshScreen() {
    const m = this.screen.material.map;
    if (m && m.userData.v !== m.source.version) {
      m.userData.v = m.source.version;
      m.version++;
    }
  }
  setOpen(_deg: number) {}
  /** Screen brightness, 0 (off: dark glass that still reflects the studio) to 1. */
  setPower(level: number) {
    this.screen.material.color.setScalar(level);
  }
  /** World-space centre, facing normal and size of the display. Call after updateMatrixWorld. */
  screenFrame() {
    const g = this.screen.geometry;
    if (!g.boundingBox) g.computeBoundingBox();
    const bb = g.boundingBox!;
    const m = this.screen.matrixWorld;
    const f = this.frame;
    bb.getCenter(f.centre).applyMatrix4(m);
    f.normal.set(0, 0, 1).transformDirection(m);
    const scale = f.scratch.setFromMatrixScale(m);
    f.width = (bb.max.x - bb.min.x) * scale.x;
    f.height = (bb.max.y - bb.min.y) * scale.y;
    f.aspect = f.width / f.height;
    return f;
  }
  private frame = {
    centre: new THREE.Vector3(),
    normal: new THREE.Vector3(),
    scratch: new THREE.Vector3(),
    width: 1,
    height: 1,
    aspect: 1,
  };
  castAll() {
    this.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) o.castShadow = true;
    });
  }
}

export class Laptop extends Device {
  readonly kind = 'laptop';
  readonly screenAspect = 16 / 10;
  readonly size = 1.8;
  readonly half: [number, number] = [1.6, 1.12];
  readonly lid = new THREE.Group();

  constructor(finish: Finish = 'silver') {
    super();
    const f = FINISHES[finish];
    const W = 3.0;
    const D = 2.08;
    const T = 0.075;
    const body = metal(f.body);

    // Rounded corners in plan view, like the real thing; the extrusion runs along y.
    const base = new THREE.Mesh(extruded(W, D, 0.1, T - 0.03, 0.015, true).rotateX(-Math.PI / 2), body);
    base.position.y = T / 2;
    this.add(base);

    // Keyboard: a dark deck with real caps that catch the light.
    const keys = keyCaps(W * 0.8);
    const deckZ = -D * 0.155;
    const deck = new THREE.Mesh(
      roundedPlane(W * 0.82, keys.depth + W * 0.02, 0.03),
      new THREE.MeshStandardMaterial({ color: f.dark, roughness: 0.85, metalness: 0 }),
    );
    deck.rotation.x = -Math.PI / 2;
    deck.position.set(0, T + 0.0006, deckZ);
    this.add(deck);
    const caps = new THREE.Mesh(keys.geometry, new THREE.MeshStandardMaterial({ color: '#111215', roughness: 0.48, metalness: 0 }));
    caps.position.set(0, T + 0.0052, deckZ);
    this.add(caps);

    // Trackpad: a satin glass slab with a fine groove around it.
    const pz = D * 0.265;
    const groove = new THREE.Mesh(roundedPlane(W * 0.4 + 0.01, D * 0.3 + 0.01, 0.055), new THREE.MeshStandardMaterial({ color: f.dark, roughness: 0.6 }));
    groove.rotation.x = -Math.PI / 2;
    groove.position.set(0, T + 0.0005, pz);
    const pad = new THREE.Mesh(
      roundedPlane(W * 0.4, D * 0.3, 0.05),
      new THREE.MeshPhysicalMaterial({ color: f.body, metalness: 1, roughness: 0.44 }),
    );
    pad.rotation.x = -Math.PI / 2;
    pad.position.set(0, T + 0.001, pz);
    this.add(groove, pad);

    // Hinge barrel along the back edge, in a darker anodised finish.
    const hinge = new THREE.Mesh(
      new THREE.CylinderGeometry(0.036, 0.036, W * 0.8, 32).rotateZ(Math.PI / 2),
      new THREE.MeshPhysicalMaterial({ color: f.dark, metalness: 1, roughness: 0.35 }),
    );
    hinge.position.set(0, T * 0.62, -D / 2 + 0.04);
    this.add(hinge);

    // Lid pivots on the hinge, a little above the deck so it closes over the keys.
    this.lid.position.set(0, T + 0.007, -D / 2 + 0.03);
    this.add(this.lid);
    const sw = W - 0.11;
    const sh = sw / this.screenAspect;
    const chin = 0.075;
    const LH = sh + chin + 0.055;
    const LT = 0.035;
    const shell = new THREE.Mesh(extruded(W, LH, 0.11, LT - 0.02, 0.01, true), body);
    shell.position.set(0, LH / 2, -LT / 2);
    this.lid.add(shell);

    // Black glass to within a hair of the edge, so only a fine aluminium rim shows.
    const bezel = new THREE.Mesh(roundedPlane(W - 0.008, LH - 0.008, 0.105), glassBlack());
    bezel.position.set(0, LH / 2, 0.001);
    this.lid.add(bezel);

    this.screen = new THREE.Mesh(roundedPlane(sw, sh, 0.035), screenMaterial());
    this.screen.position.set(0, chin + sh / 2, 0.002);
    this.lid.add(this.screen);

    const cam = new THREE.Mesh(new THREE.CircleGeometry(0.011, 20), new THREE.MeshBasicMaterial({ color: '#1d2430' }));
    cam.position.set(0, LH - 0.0275, 0.003);
    this.lid.add(cam);

    this.castAll();
    this.setOpen(108);
  }
  /** Angle between base and lid, 0 = closed. */
  setOpen(deg: number) {
    this.lid.rotation.x = THREE.MathUtils.degToRad(90 - deg);
  }
}

class Slate extends Device {
  readonly kind: DeviceKind;
  readonly screenAspect: number;
  readonly size: number;
  readonly half: [number, number];

  constructor(kind: 'phone' | 'tablet', finish: Finish) {
    super();
    this.kind = kind;
    const f = FINISHES[finish];
    const phone = kind === 'phone';
    const W = phone ? 0.78 : 2.0;
    const H = phone ? 1.62 : 1.5;
    const R = phone ? 0.13 : 0.11;
    const DEPTH = phone ? 0.075 : 0.055;
    const bezel = phone ? 0.028 : 0.07;
    this.size = phone ? 0.9 : 1.3;
    this.half = phone ? [0.42, 0.84] : [1.04, 0.8];

    // Rougher than the laptop: a broad sheen keeps the edge reading as metal from the front.
    const frame = new THREE.Mesh(extruded(W, H, R, DEPTH * 0.6, DEPTH * 0.2), metal(f.body, 0.38));
    this.add(frame);

    const glass = new THREE.Mesh(roundedPlane(W - 0.006, H - 0.006, R - 0.004, 16), glassBlack());
    glass.position.z = DEPTH / 2 + 0.0005;
    this.add(glass);

    const sw = W - bezel * 2;
    const sh = H - bezel * 2;
    this.screenAspect = sw / sh;
    this.screen = new THREE.Mesh(roundedPlane(sw, sh, R - bezel * 0.8, 16), screenMaterial());
    this.screen.position.z = DEPTH / 2 + 0.001;
    this.add(this.screen);

    if (phone) {
      const pill = new THREE.Mesh(roundedPlane(0.2, 0.06, 0.03), new THREE.MeshBasicMaterial({ color: '#000000' }));
      pill.position.set(0, H / 2 - bezel - 0.06, DEPTH / 2 + 0.0015);
      this.add(pill);
      // side buttons
      // Buttons sit almost flush with the frame: only their rounded sides show.
      const btnMat = metal(f.body, 0.3);
      const b1 = new THREE.Mesh(new RoundedBoxGeometry(0.012, 0.2, 0.022, 3, 0.005), btnMat);
      b1.position.set(W / 2 + 0.001, 0.25, 0);
      const b2 = b1.clone();
      b2.position.set(-W / 2 - 0.001, 0.33, 0);
      const b3 = b1.clone();
      b3.position.set(-W / 2 - 0.001, 0.1, 0);
      this.add(b1, b2, b3);
      // rear camera plateau
      const back = new THREE.Group();
      back.position.set(-W / 2 + 0.24, H / 2 - 0.24, -DEPTH / 2 - 0.006);
      const plate = new THREE.Mesh(
        new RoundedBoxGeometry(0.36, 0.36, 0.02, 4, 0.008),
        new THREE.MeshPhysicalMaterial({ color: f.body, metalness: 0.3, roughness: 0.15, clearcoat: 1 }),
      );
      back.add(plate);
      const lensMat = new THREE.MeshPhysicalMaterial({ color: '#07080a', metalness: 0.2, roughness: 0.05, clearcoat: 1 });
      const ringMat = metal(f.body, 0.2);
      [
        [-0.085, 0.085],
        [-0.085, -0.085],
        [0.085, 0],
      ].forEach(([x, y]) => {
        const ring = new THREE.Mesh(new THREE.CylinderGeometry(0.068, 0.068, 0.03, 40), ringMat);
        ring.rotation.x = Math.PI / 2;
        ring.position.set(x, y, -0.015);
        const lens = new THREE.Mesh(new THREE.CircleGeometry(0.052, 40), lensMat);
        lens.position.set(x, y, -0.031);
        lens.rotation.y = Math.PI;
        back.add(ring, lens);
      });
      this.add(back);
    } else {
      const cam = new THREE.Mesh(new THREE.CircleGeometry(0.012, 20), new THREE.MeshBasicMaterial({ color: '#1d2430' }));
      cam.position.set(0, H / 2 - bezel / 2, DEPTH / 2 + 0.0015);
      this.add(cam);
    }
    this.castAll();
  }
}

export class Phone extends Slate {
  constructor(finish: Finish = 'silver') {
    super('phone', finish);
  }
}
export class Tablet extends Slate {
  constructor(finish: Finish = 'silver') {
    super('tablet', finish);
  }
}

export class BrowserWindow extends Device {
  readonly kind = 'browser';
  readonly screenAspect = 16 / 10;
  readonly size = 1.8;
  readonly half: [number, number] = [1.68, 1.12];

  constructor(finish: Finish = 'silver', url = 'yourapp.com') {
    super();
    const darkChrome = finish === 'midnight' || finish === 'graphite';
    const W = 3.2;
    const bar = 0.17;
    const sh = W / this.screenAspect;
    const H = sh + bar;
    // Matte, like a real app window. A clearcoat's grazing-angle reflection drew a
    // sub-pixel dark rim along the rounded edges that aliased into dashes.
    const chrome = new THREE.MeshStandardMaterial({
      color: darkChrome ? '#1e1e1e' : '#f3f3f2',
      roughness: 0.6,
      metalness: 0,
    });
    const panel = new THREE.Mesh(new RoundedBoxGeometry(W, H, 0.04, 4, 0.02), chrome);
    this.add(panel);

    const dots = ['#ff5f57', '#febc2e', '#28c840'];
    dots.forEach((c, i) => {
      const d = new THREE.Mesh(new THREE.CircleGeometry(0.022, 24), new THREE.MeshBasicMaterial({ color: c }));
      d.position.set(-W / 2 + 0.1 + i * 0.07, H / 2 - bar / 2, 0.0205);
      this.add(d);
    });
    const urlTex = urlBarTexture(url);
    const urlBar = new THREE.Mesh(roundedPlane(1.3, 0.085, 0.04), decodeSrgbMap(new THREE.MeshBasicMaterial({ map: urlTex, transparent: true })));
    urlBar.position.set(0, H / 2 - bar / 2, 0.0205);
    if (darkChrome) (urlBar.material as THREE.MeshBasicMaterial).color.set('#5e5e5e');
    this.add(urlBar);

    this.screen = new THREE.Mesh(roundedPlane(W - 0.02, sh - 0.01, 0.018), screenMaterial());
    this.screen.position.set(0, -bar / 2, 0.0206);
    this.add(this.screen);
    this.castAll();
  }
}

export function makeDevice(kind: DeviceKind, finish: Finish, url?: string): Device {
  switch (kind) {
    case 'laptop':
      return new Laptop(finish);
    case 'phone':
      return new Phone(finish);
    case 'tablet':
      return new Tablet(finish);
    case 'browser':
      return new BrowserWindow(finish, url);
  }
}
