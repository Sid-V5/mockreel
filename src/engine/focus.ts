import * as THREE from 'three';
import type { FocusZoom } from '../../cli/focus.mjs';
import { clamp, damped, lerp, range, smoother } from './motion';
import type { Shot } from './presets';

const PUSH = 1;
const AIM = 0.88;
const RELEASE = 1.1;

/** Keep following the outgoing point under the next push until the handoff is complete. */
export function focusTrack(zooms: FocusZoom[]) {
  return zooms.map((zoom, i) => {
    const release = zoom.at + PUSH + zoom.hold;
    const next = zooms[i + 1];
    const handoff = next && next.at < release + RELEASE;
    return { ...zoom, release, end: handoff ? next.at + PUSH : release + RELEASE, handoff };
  });
}

export class FocusMove {
  private x = 0;
  private y = 0;
  private scale = 1;
  private dolly = 0;
  private point = new THREE.Vector3();
  private aim = new THREE.Vector3();
  private direction = new THREE.Vector3();
  private front = new THREE.Vector3();
  private right = new THREE.Vector3();

  sample(track: ReturnType<typeof focusTrack>, t: number) {
    let weight = 0;
    let dolly = 0;
    let scale = 0;
    for (let i = 0; i < track.length; i++) {
      const z = track[i];
      if (t <= z.at) break;
      if (t >= z.end) continue;
      const release = !z.handoff && t > z.release;
      const w = release ? 1 - damped(range(t, z.release, z.end)) : damped(range(t, z.at, z.at + AIM));
      const push = release ? w : damped(range(t, z.at, z.at + PUSH));
      dolly = lerp(dolly, 1, push);
      scale = lerp(scale, z.scale, push);
      if (w <= 0) continue;
      if (!weight || w === 1) {
        this.x = z.x;
        this.y = z.y;
        weight = w;
        continue;
      }
      weight = w + weight * (1 - w);
      const mix = w / weight;
      this.x = lerp(this.x, z.x, mix);
      this.y = lerp(this.y, z.y, mix);
    }
    this.dolly = dolly;
    this.scale = dolly ? scale / dolly : 1;
    return clamp(weight);
  }

  apply(shot: Shot, weight: number, follow?: { x: number; y: number }) {
    const device = shot.devices[0];
    const mesh = device.screenMesh;
    mesh.updateWorldMatrix(true, false);
    const frame = device.screenFrame();
    // A closed laptop faces into its keyboard. Ease into the move as its lid opens.
    const gate = device.kind === 'laptop' ? smoother(range(frame.normal.y, -0.82, -0.12)) : 1;
    weight *= gate;
    if (!weight) return 0;

    const { camera } = shot;
    const bounds = mesh.geometry.boundingBox!;
    this.point.set(lerp(bounds.min.x, bounds.max.x, follow?.x ?? this.x), lerp(bounds.max.y, bounds.min.y, follow?.y ?? this.y), 0).applyMatrix4(mesh.matrixWorld);
    const baseDistance = camera.position.distanceTo(shot.focus);
    camera.getWorldDirection(this.direction);
    const depth = this.aim.subVectors(this.point, camera.position).dot(this.direction);
    const nearLimit = Math.max(camera.near * 6, device.size * 0.28);
    const distance = Math.max(nearLimit, depth / this.scale);
    this.aim.copy(camera.position).addScaledVector(this.direction, baseDistance).lerp(this.point, weight);
    this.direction.negate();
    this.right.setFromMatrixColumn(mesh.matrixWorld, 0).normalize();
    this.front.copy(frame.normal).addScaledVector(this.right, 0.065 + 0.018 * Math.sin(shot.t * 0.95)).normalize();
    // Move around the device on a radius. A straight chord through a turning
    // screen can put the lens inside the case halfway through a transition.
    const opposition = clamp(-this.direction.dot(this.front));
    this.direction.lerp(this.front, weight);
    this.direction.y += 4 * weight * (1 - weight) * opposition;
    this.direction.normalize();
    camera.position.copy(this.aim).addScaledVector(this.direction, lerp(baseDistance, distance, this.dolly * gate));
    camera.position.y = Math.max(camera.near * 2, camera.position.y);
    camera.lookAt(this.aim);
    shot.focus.lerp(this.point, weight);
    return weight;
  }
}
