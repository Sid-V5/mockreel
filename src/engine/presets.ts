import * as THREE from 'three';
import type { Device, DeviceKind } from './devices';
import { clamp, deg, easeInOutCubic, easeInOutSine, easeOutCubic, easeOutQuint, float, lerp, range, spring, springAt } from './motion';

export interface Shot {
  t: number; // seconds
  p: number; // 0..1 progress through the clip
  duration: number;
  devices: Device[];
  camera: THREE.PerspectiveCamera;
  /** Camera distance that frames a device (by its half-extents) or a sphere of `radius`. */
  fit(target: Device | number): number;
  /** Point the camera from spherical coords around `target`. */
  orbit(target: THREE.Vector3, azimuthDeg: number, elevationDeg: number, distance: number): void;
  /** Studio light level, 0 (dark) to 1. Screens stay lit. Reset to 1 every frame. */
  exposure: number;
  /** Progress of a light glint across the screens, 0 to 1; off outside that. Reset every frame. */
  glint: number;
}

export interface Preset {
  id: string;
  name: string;
  blurb: string;
  duration: number;
  /** A representative moment for the shot's thumbnail, as a fraction of the duration. */
  still: number;
  /** Which devices appear, given the user's main device. */
  cast(main: DeviceKind): DeviceKind[];
  apply(s: Shot): void;
}

// Scratch vectors: presets run every frame, so they never allocate.
const _focus = new THREE.Vector3();
const _target = new THREE.Vector3();
const _end = new THREE.Vector3();

function reset(d: Device) {
  d.position.set(0, 0, 0);
  d.rotation.set(0, 0, 0);
  d.scale.setScalar(1);
}

/** Where the camera should look: the visual centre of a device, following its height. */
function focus(d: Device, out = _focus) {
  return d.kind === 'laptop' ? out.set(0, 0.85 + d.position.y, -0.3) : out.set(0, d.position.y, 0);
}

/** Resting height. Laptops sit on the paper; slates hover so their shadow reads. */
function lift(d: Device) {
  return d.kind === 'laptop' ? 0 : d.kind === 'browser' ? 1.3 : 1.05;
}

export const PRESETS: Preset[] = [
  {
    id: 'keynote',
    name: 'Keynote',
    blurb: 'Settles onto the paper, the lid opens, the camera pushes in.',
    duration: 6,
    still: 0.8,
    cast: (m) => [m],
    apply(s) {
      const d = s.devices[0];
      reset(d);
      // Critically damped: lands without bouncing through the floor.
      const drop = spring(s.t, 70, 17);
      const turn = springAt(s.t, 0.1, 40, 13);
      d.position.y = lift(d) + lerp(1.1, 0, drop);
      d.rotation.y = lerp(deg(-38), deg(-8), turn);
      if (d.kind === 'laptop') d.setOpen(lerp(0, 108, springAt(s.t, 0.55, 55, 11)));
      else d.rotation.x = lerp(deg(40), deg(-4), turn);
      const push = easeInOutSine(range(s.t, 0, s.duration));
      const rise = easeOutCubic(range(s.t, 0, s.duration * 0.6));
      s.orbit(focus(d), lerp(-14, 6, push), lerp(24, 9, rise), s.fit(d) * lerp(1.28, 0.98, push));
      s.glint = easeInOutSine(range(s.t, 2.6, 3.7));
    },
  },
  {
    id: 'reveal',
    name: 'Reveal',
    blurb: 'Lights come up on the device as the camera rises, then a glint crosses the screen.',
    duration: 6,
    still: 0.85,
    cast: (m) => [m],
    apply(s) {
      const d = s.devices[0];
      reset(d);
      d.position.y = lift(d) + (d.kind === 'laptop' ? 0 : float(s.t, 0.02, 0.8));
      d.rotation.y = lerp(deg(-30), deg(-14), easeOutCubic(range(s.t, 0, 4.5)));
      if (d.kind !== 'laptop') d.rotation.x = deg(-6);
      // The screen glows in the dark first; the studio fades up around it.
      s.exposure = easeInOutSine(range(s.t, 0.3, 2.6));
      s.glint = easeInOutSine(range(s.t, 3.0, 4.2));
      const k = easeInOutCubic(range(s.t, 0, s.duration));
      s.orbit(focus(d), lerp(-6, 12, k), lerp(3, 15, k), s.fit(d) * lerp(0.98, 1.12, k));
    },
  },
  {
    id: 'hero',
    name: 'Hero tilt',
    blurb: 'A three-quarter product shot with a slow parallax orbit.',
    duration: 6,
    still: 0.55,
    cast: (m) => [m],
    apply(s) {
      const d = s.devices[0];
      reset(d);
      d.position.y = lift(d) + (d.kind === 'laptop' ? 0 : float(s.t, 0.03, 1.1));
      d.rotation.y = deg(-24) + float(s.t, deg(2), 0.7);
      if (d.kind !== 'laptop') d.rotation.x = deg(-10);
      const settle = easeOutQuint(range(s.t, 0, 1.2));
      const k = easeInOutSine(s.p);
      s.orbit(focus(d), lerp(-30, 14, k), lerp(20, 12, k), s.fit(d) * lerp(1.35, 1.05, settle));
    },
  },
  {
    id: 'turntable',
    name: 'Turntable',
    blurb: 'One full turn on the spot, easing in and out.',
    duration: 6,
    still: 0.36,
    cast: (m) => [m],
    apply(s) {
      const d = s.devices[0];
      reset(d);
      d.position.y = lift(d);
      d.rotation.y = deg(-360) * (1 - easeInOutCubic(s.p));
      s.orbit(focus(d), 0, 14, s.fit(d) * 1.12);
    },
  },
  {
    id: 'flip',
    name: 'Flip',
    blurb: 'Starts facing away, flips around, then pushes in.',
    duration: 5,
    still: 0.5,
    cast: (m) => [m],
    apply(s) {
      const d = s.devices[0];
      reset(d);
      d.position.y = lift(d);
      const flip = springAt(s.t, 0.35, 90, 12);
      if (d.kind === 'laptop') {
        d.rotation.y = lerp(deg(180), deg(0), flip);
        d.setOpen(lerp(85, 108, flip));
      } else {
        d.rotation.y = lerp(deg(-180), deg(-6), flip);
        d.rotation.z = lerp(deg(-12), 0, flip);
      }
      const push = easeInOutCubic(range(s.t, 1.4, s.duration));
      s.orbit(focus(d), lerp(0, -6, push), lerp(8, 4, push), s.fit(d) * lerp(1.15, 0.86, push));
    },
  },
  {
    id: 'dive',
    name: 'Dive in',
    blurb: 'Flies into the screen until it fills the frame, ready to cut to your footage.',
    duration: 5,
    still: 0.45,
    cast: (m) => [m],
    apply(s) {
      const d = s.devices[0];
      reset(d);
      d.position.y = lift(d);
      d.rotation.y = deg(-6);
      if (d.kind === 'laptop') d.setOpen(100);
      d.updateMatrixWorld(true);
      const scr = d.screenFrame();
      const k = easeInOutCubic(range(s.t, 0.6, s.duration - 0.2));
      // Start wide on the device, end square-on to the screen.
      _target.copy(focus(d)).lerp(scr.centre, k);
      // Overfill slightly so no bezel peeks in on the final frame.
      const fill = s.camera.aspect >= scr.aspect ? scr.width / s.camera.aspect / 2 : scr.height / 2;
      const endDist = (fill / Math.tan(THREE.MathUtils.degToRad(s.camera.fov / 2))) * 0.97;
      const dist = lerp(s.fit(d) * 1.25, endDist, easeOutCubic(k));
      _end.copy(scr.centre).addScaledVector(scr.normal, dist);
      s.orbit(_target, lerp(-32, 0, k), lerp(22, 0, k), dist);
      s.camera.position.lerp(_end, k * k);
      s.camera.lookAt(_target);
    },
  },
  {
    id: 'float',
    name: 'Float',
    blurb: 'A weightless tilt with a slow drift, made for landing pages.',
    duration: 6,
    still: 0.5,
    cast: (m) => [m],
    apply(s) {
      const d = s.devices[0];
      reset(d);
      // Laptops float too, so the tilt never clips the paper.
      d.position.y = (d.kind === 'laptop' ? 0.5 : lift(d)) + float(s.t, 0.05, 0.9);
      const settle = easeOutQuint(range(s.t, 0, 2));
      d.rotation.set(deg(lerp(-30, -18, settle)), deg(lerp(34, 22, settle)) + float(s.t, deg(1.5), 0.6), deg(lerp(6, 3, settle)));
      if (d.kind === 'laptop') d.rotation.x = deg(lerp(-8, 0, settle));
      const k = clamp(s.p);
      s.orbit(focus(d), lerp(4, -4, k), lerp(14, 8, k), s.fit(d) * lerp(1.18, 1.0, easeInOutSine(k)));
    },
  },
  {
    // Last on purpose: it is the only shot with two devices, so thumbnails
    // rebuild the cast once instead of twice.
    id: 'duo',
    name: 'Duo',
    blurb: 'Your main device with a phone sliding in front of it.',
    duration: 6,
    still: 0.75,
    cast: (m) => (m === 'phone' ? ['laptop', 'phone'] : [m, 'phone']),
    apply(s) {
      const [a, b] = s.devices;
      reset(a);
      reset(b);
      a.position.set(-0.35, lift(a), 0);
      a.rotation.y = deg(-14);
      const pin = springAt(s.t, 0.5, 70, 11);
      b.position.set(lerp(3.2, 1.25, pin), lerp(0.5, 0.86, pin) + float(s.t, 0.02), lerp(1.6, 0.9, pin));
      b.rotation.y = lerp(deg(-60), deg(-18), pin);
      b.rotation.x = deg(-4);
      const k = easeInOutSine(s.p);
      s.orbit(_target.set(0.25, 0.8 + (a.kind === 'laptop' ? 0 : a.position.y * 0.5), 0.1), lerp(-22, 4, k), lerp(18, 10, k), s.fit(2.25) * lerp(1.15, 1.0, k));
    },
  },
];

export const getPreset = (id: string) => PRESETS.find((p) => p.id === id) ?? PRESETS[0];
