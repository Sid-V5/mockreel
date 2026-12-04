import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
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
function extruded(w: number, h: number, r: number, depth: number, bevel: number, unitUv = false) {
  const g = new THREE.ExtrudeGeometry(roundedRectShape(w - bevel * 2, h - bevel * 2, Math.max(0.001, r - bevel)), {
    depth,
    bevelEnabled: true,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelSegments: 6,
    curveSegments: 24,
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
  return decodeSrgbMap(m);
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

function keyboardTexture(dark: string) {
  const c = document.createElement('canvas');
  c.width = 1024;
  c.height = 420;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = dark;
  ctx.fillRect(0, 0, c.width, c.height);
  const rows = [14, 14, 13, 12, 11];
  const kh = 62;
  const gap = 10;
  rows.forEach((n, r) => {
    const y = 18 + r * (kh + gap);
    const kw = (c.width - 36 - gap * (n - 1)) / n;
    for (let i = 0; i < n; i++) {
      ctx.fillStyle = '#0a0b0d';
      ctx.beginPath();
      ctx.roundRect(18 + i * (kw + gap), y, kw, kh, 8);
      ctx.fill();
    }
  });
  // space bar row
  const y = 18 + 5 * (kh + gap);
  ctx.fillStyle = '#0a0b0d';
  ctx.beginPath();
  ctx.roundRect(330, y, 364, kh - 14, 8);
  ctx.fill();
  const t = new THREE.CanvasTexture(c); // sRGB, decoded by decodeSrgbMap
  t.anisotropy = 8;
  return t;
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
  readonly half: [number, number] = [1.6, 1.15];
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

    const kb = new THREE.Mesh(
      roundedPlane(W * 0.86, D * 0.36, 0.03),
      decodeSrgbMap(new THREE.MeshStandardMaterial({ map: keyboardTexture(f.dark), roughness: 0.7, metalness: 0.2 })),
    );
    kb.rotation.x = -Math.PI / 2;
    kb.position.set(0, T + 0.001, -D * 0.17);
    this.add(kb);

    const pad = new THREE.Mesh(
      roundedPlane(W * 0.38, D * 0.3, 0.05),
      new THREE.MeshPhysicalMaterial({ color: f.body, metalness: 0.6, roughness: 0.18, clearcoat: 1 }),
    );
    pad.rotation.x = -Math.PI / 2;
    pad.position.set(0, T + 0.0012, D * 0.27);
    this.add(pad);

    // Lid pivots on the back edge of the base.
    this.lid.position.set(0, T, -D / 2 + 0.02);
    this.add(this.lid);
    const LH = 2.0;
    const LT = 0.035;
    // Corners concentric with the bezel's, so no aluminium shows past its rounded corners.
    const shell = new THREE.Mesh(extruded(W, LH, 0.11, LT - 0.02, 0.01, true), body);
    shell.position.set(0, LH / 2, -LT / 2);
    this.lid.add(shell);

    const bezel = new THREE.Mesh(roundedPlane(W - 0.02, LH - 0.02, 0.1), glassBlack());
    bezel.position.set(0, LH / 2, 0.001);
    this.lid.add(bezel);

    const sw = W - 0.16;
    const sh = sw / this.screenAspect;
    this.screen = new THREE.Mesh(roundedPlane(sw, sh, 0.05), screenMaterial());
    this.screen.position.set(0, LH / 2 + (LH - sh) / 2 - 0.09, 0.002);
    this.lid.add(this.screen);

    // Camera dot
    const cam = new THREE.Mesh(new THREE.CircleGeometry(0.012, 20), new THREE.MeshBasicMaterial({ color: '#1d2430' }));
    cam.position.set(0, LH - 0.045, 0.003);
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
    const bezel = phone ? 0.032 : 0.07;
    this.size = phone ? 0.9 : 1.3;
    this.half = phone ? [0.42, 0.84] : [1.04, 0.8];

    const frame = new THREE.Mesh(extruded(W, H, R, DEPTH * 0.6, DEPTH * 0.2), metal(f.body, 0.22));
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
      const btnMat = metal(f.body, 0.25);
      const b1 = new THREE.Mesh(new RoundedBoxGeometry(0.014, 0.22, 0.03, 2, 0.006), btnMat);
      b1.position.set(W / 2 + 0.004, 0.25, 0);
      const b2 = b1.clone();
      b2.position.set(-W / 2 - 0.004, 0.32, 0);
      const b3 = b1.clone();
      b3.scale.y = 0.6;
      b3.position.set(-W / 2 - 0.004, 0.1, 0);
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
