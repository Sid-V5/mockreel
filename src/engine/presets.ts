import * as THREE from 'three';
import type { Device, DeviceKind } from './devices';
import { damped, deg, drift, easeInOutSine, easeOutCubic, float, glide, lerp, range, smoother } from './motion';

export interface Shot {
  t: number; // seconds
  p: number; // 0..1 progress through the clip
  duration: number;
  devices: Device[];
  camera: THREE.PerspectiveCamera;
  /** Camera distance that frames a device (by its half-extents) or a sphere of `radius`. */
  fit(target: Device | number): number;
  /** Point the camera from spherical coords around `target`, and focus the lens on it. */
  orbit(target: THREE.Vector3, azimuthDeg: number, elevationDeg: number, distance: number): void;
  /** Where the lens is focused (set by orbit). Depth of field blurs what's nearer or farther. */
  focus: THREE.Vector3;
  /** Lens aperture, relative: 1 is the default shallow focus, 0 keeps everything sharp. Reset every frame. */
  aperture: number;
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

/*
 * Choreography rules, borrowed from product film work:
 *  - One main move and one supporting move per shot. The camera never stops dead:
 *    it glides through the whole clip, so the last frame still has life in it.
 *  - Device moves finish early and settle without bouncing; the camera carries on.
 *  - Moves overlap: each begins before the last one ends.
 *  - Nothing passes through the paper or through another device.
 */

function reset(d: Device) {
  d.position.set(0, 0, 0);
  d.rotation.set(0, 0, 0);
  d.scale.setScalar(1);
  d.setPower(1);
  d.setOpen(108);
}

/** Where the camera should look: the visual centre of a device, following its height. */
function focus(d: Device, out = _focus) {
  if (d.kind === 'laptop') return out.set(d.position.x, 0.85 + d.position.y, d.position.z - 0.3);
  return out.set(d.position.x, d.position.y, d.position.z);
}

/** Resting height. Laptops sit on the paper; slates hover so their shadow reads. */
function lift(d: Device) {
  return d.kind === 'laptop' ? 0 : d.kind === 'browser' ? 1.3 : 1.05;
}

/** A barely-there handheld sway, in degrees. Applied after the camera is aimed. */
function settleEdges(s: Shot) {
  return smoother(range(Math.min(s.t, s.duration - s.t), 0, .65));
}

function handheld(s: Shot, amount: number) {
  amount *= settleEdges(s);
  s.camera.rotateY(deg(drift(s.t * 0.8, 1) * amount));
  s.camera.rotateX(deg(drift(s.t * 0.8, 2) * amount * 0.6));
}

/** The screen powers on: a quick rise with a soft tail, like a panel's backlight. */
const powerOn = (t: number, at: number) => easeOutCubic(range(t, at, at + 0.7));

export const PRESETS: Preset[] = [
  {
    id: 'keynote',
    name: 'Keynote',
    blurb: 'The lid opens and the screen powers on as the camera arcs in.',
    duration: 6,
    still: 0.8,
    cast: (m) => [m],
    apply(s) {
      const d = s.devices[0];
      reset(d);
      const k = glide(s.p, 0.25);
      if (d.kind === 'laptop') {
        // A hand-paced open: eases out of closed, eases into the stop.
        d.rotation.y = lerp(deg(-24), deg(-6), easeInOutSine(s.p));
        const open = smoother(range(s.t, 0.12, 1.85));
        d.setOpen(lerp(0, 108, open));
        d.setPower(powerOn(s.t, 0.78));
        // The camera tilts up with the lid: aimed at the closed laptop, then at the screen.
        const aim = focus(d);
        aim.y = lerp(0.3, aim.y, smoother(range(s.t, 0.2, 2.6)));
        s.orbit(aim, lerp(-30, 7, k), lerp(26, 9, k), s.fit(d) * lerp(1.3, 0.97, k));
      } else {
        // Slates turn in from edge-on, the screen dark until it faces the camera.
        d.position.y = lift(d);
        const turn = damped(range(s.t, 0.2, 2.6));
        d.rotation.y = lerp(deg(-82), deg(-10), turn);
        d.rotation.x = lerp(deg(8), deg(-4), turn);
        d.setPower(powerOn(s.t, 0.20));
        s.orbit(focus(d), lerp(-16, 6, k), lerp(16, 7, k), s.fit(d) * lerp(1.22, 0.98, k));
      }
      s.glint = easeInOutSine(range(s.t, 2.9, 4.0));
    },
  },
  {
    id: 'reveal',
    name: 'Reveal',
    blurb: 'The screen glows in the dark, the lights come up as the camera rises, then a glint crosses the glass.',
    duration: 6,
    still: 0.85,
    cast: (m) => [m],
    apply(s) {
      const d = s.devices[0];
      reset(d);
      d.position.y = lift(d) + (d.kind === 'laptop' ? 0 : float(s.t, 0.015, 0.8) * settleEdges(s));
      d.rotation.y = lerp(deg(-34), deg(-14), glide(range(s.t, 0, 5), 0.2));
      if (d.kind !== 'laptop') d.rotation.x = deg(-6);
      // The screen glows in the dark first; the studio fades up around it.
      s.exposure = smoother(range(s.t, 0.4, 2.8));
      s.glint = easeInOutSine(range(s.t, 3.1, 4.3));
      const k = glide(s.p, 0.35);
      // A pedestal move: the camera rises from below the device's eye line.
      s.orbit(focus(d), lerp(-8, 12, k), lerp(1, 15, k), s.fit(d) * lerp(0.94, 1.1, k));
      handheld(s, 0.12);
    },
  },
  {
    id: 'hero',
    name: 'Hero arc',
    blurb: 'A three-quarter product shot: the camera arcs around the device with shallow focus.',
    duration: 6,
    still: 0.55,
    cast: (m) => [m],
    apply(s) {
      const d = s.devices[0];
      reset(d);
      d.position.y = lift(d) + (d.kind === 'laptop' ? 0 : float(s.t, 0.02, 0.9) * settleEdges(s));
      d.rotation.y = deg(-22);
      if (d.kind !== 'laptop') d.rotation.x = deg(-8);
      // Constant-feeling arc: sine in and out over the whole clip.
      const k = easeInOutSine(s.p);
      s.orbit(focus(d), lerp(-40, 22, k), lerp(15, 10, k), s.fit(d) * lerp(1.12, 1.0, k));
      s.aperture = 1.4;
      handheld(s, 0.08);
    },
  },
  {
    id: 'turntable',
    name: 'Turntable',
    blurb: 'One full turn on the spot, easing in and out, as the camera eases closer.',
    duration: 6,
    still: 0.36,
    cast: (m) => [m],
    apply(s) {
      const d = s.devices[0];
      reset(d);
      d.position.y = lift(d);
      d.rotation.y = deg(26 - 360 * (0.18 * glide(s.p) + 0.82 * smoother(range(s.p, 0.03, 0.46))));
      s.orbit(focus(d), 0, lerp(18, 13, easeInOutSine(s.p)), s.fit(d) * lerp(1.2, 1.08, easeInOutSine(s.p)));
    },
  },
  {
    id: 'flip',
    name: 'Flip',
    blurb: 'Turns from a rear three-quarter view to the screen, then pushes in.',
    duration: 5,
    still: 0.5,
    cast: (m) => [m],
    apply(s) {
      const d = s.devices[0];
      reset(d);
      // A shallow rear three-quarter catches the strip, then the panel turns into view.
      const flip = smoother(range(s.t, 0.03, 1.42));
      const base = d.kind === 'laptop' ? 0 : -8;
      d.rotation.y = deg(lerp(133, base, flip));
      if (d.kind === 'laptop') {
        d.setOpen(lerp(85, 108, flip));
      } else {
        // Slates rise a little through the turn and settle back: weight, not a hinge.
        d.position.y = lift(d) + Math.sin(Math.PI * flip) * 0.12;
        // The wide browser window tilts less, so its corner clears the paper.
        d.rotation.z = deg(lerp(d.kind === 'browser' ? -5 : -10, 0, flip));
      }
      const push = glide(range(s.t, 1.3, s.duration), 0.3);
      s.orbit(focus(d), lerp(4, -7, push), lerp(9, 4, push), s.fit(d) * lerp(1.16, 0.86, push));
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
      const k = smoother(range(s.t, s.duration * .12, s.duration * .96));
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
      // The screen ends flat and in focus.
      s.aperture = 1 - k;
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
      const edges = settleEdges(s);
      d.position.y = (d.kind === 'laptop' ? 0.55 : lift(d) + (d.kind === 'browser' ? 0.06 : 0)) + float(s.t, 0.045, 0.9) * edges;
      const settle = damped(range(s.t, 0, 2.4));
      d.rotation.set(deg(lerp(-34, -18, settle)), deg(lerp(38, 22, settle)) + float(s.t, deg(1.5), 0.6) * edges, deg(lerp(8, 3, settle)));
      if (d.kind === 'laptop') d.rotation.x = deg(lerp(-10, 0, settle));
      const k = easeInOutSine(s.p);
      s.orbit(focus(d), lerp(5, -5, k), lerp(14, 8, k), s.fit(d) * lerp(1.18, 1.0, k));
      handheld(s, 0.1);
    },
  },
  {
    id: 'glide', name: 'Glide', blurb: 'Settles into a flat window with a slow drift.', duration: 6, still: .58,
    cast: (main) => [main],
    apply(s) {
      const device = s.devices[0];
      reset(device);
      device.position.y = lift(device);
      const entry = damped(range(s.p, 0, .72));
      device.rotation.set(deg(lerp(-6, 0, entry)), deg(lerp(13, 0, entry)), deg(lerp(-3.5, 0, entry)));
      s.orbit(focus(device), lerp(-3, 1.2, smoother(s.p)), 0, s.fit(device) * lerp(1.1, 1, entry));
      s.aperture = .3;
    },
  },
  {
    id: 'tilt', name: 'Tilt', blurb: 'A calm three-dimensional angle eases toward the front.', duration: 6, still: .32,
    cast: (main) => [main],
    apply(s) {
      const device = s.devices[0];
      reset(device);
      device.position.y = lift(device);
      const turn = smoother(s.p);
      device.rotation.set(deg(lerp(-10, -1, turn)), deg(lerp(-21, -2, turn)), deg(lerp(4, 0, turn)));
      s.orbit(focus(device), lerp(3, 0, turn), lerp(3, 0, turn), s.fit(device) * lerp(1.05, 1, turn));
      s.aperture = .45;
    },
  },
  {
    id: 'focus', name: 'Focus', blurb: 'A nearly flat view that leaves room for cursor-led close-ups.', duration: 6, still: .5,
    cast: (main) => [main],
    apply(s) {
      const device = s.devices[0];
      reset(device);
      device.position.y = lift(device);
      s.orbit(focus(device), lerp(-1.2, 1.2, smoother(s.p)), .8, s.fit(device));
      s.aperture = .22;
    },
  },
  {
    // Last on purpose: it is the only shot with two devices, so thumbnails
    // rebuild the cast once instead of twice.
    id: 'duo',
    name: 'Duo',
    blurb: 'Your main device, with a phone gliding in to stand beside it.',
    duration: 6,
    still: 0.75,
    cast: (m) => (m === 'phone' ? ['laptop', 'phone'] : [m, 'phone']),
    apply(s) {
      const [a, b] = s.devices;
      reset(a);
      reset(b);
      a.position.set(-0.55, lift(a), 0);
      a.rotation.y = deg(-16);
      if (a.kind !== 'laptop') a.rotation.x = deg(-4);
      // The phone stands on the paper in front of the laptop's right corner, clear of
      // it (checked against every frame), and glides in along the floor.
      const pin = glide(range(s.t, 0.06, 2.15), 0.23);
      const rest = -b.framingParts[0].box.min.y + 0.003;
      b.position.set(lerp(2.45, 1.60, pin), rest, lerp(0.95, 0.65, pin));
      b.rotation.y = lerp(deg(-34), deg(-17), pin);
      const k = glide(s.p, 0.3);
      s.orbit(
        _target.set(0.6, 0.78 + (a.kind === 'laptop' ? 0 : a.position.y * 0.35), 0.35),
        lerp(-24, 5, k),
        lerp(16, 9, k),
        s.fit(a) * lerp(1.25, 1.06, k),
      );
      s.glint = easeInOutSine(range(s.t, 3.0, 4.1));
    },
  },
];

export const getPreset = (id: string) => PRESETS.find((p) => p.id === id) ?? PRESETS[0];
