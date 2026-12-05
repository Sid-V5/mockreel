import * as THREE from 'three';
import type { FocusZoom } from '../../cli/focus.mjs';
import { clamp, lerp, range, smoother } from './motion';
import type { Shot } from './presets';

const PUSH = 0.6;
const RELEASE = 0.7;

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
  private point = new THREE.Vector3();
  private aim = new THREE.Vector3();
  private direction = new THREE.Vector3();
  private front = new THREE.Vector3();
  private right = new THREE.Vector3();

  sample(track: ReturnType<typeof focusTrack>, t: number) {
    let weight = 0;
    for (let i = 0; i < track.length; i++) {
      const z = track[i];
      if (t <= z.at) break;
      if (t >= z.end) continue;
      let w = smoother(range(t, z.at, z.at + PUSH));
      if (!z.handoff && t > z.release) w = 1 - smoother(range(t, z.release, z.end));
      if (w <= 0) continue;
      if (!weight || w === 1) {
        this.x = z.x;
        this.y = z.y;
        this.scale = z.scale;
        weight = w;
        continue;
      }
      weight = w + weight * (1 - w);
      const mix = w / weight;
      this.x = lerp(this.x, z.x, mix);
      this.y = lerp(this.y, z.y, mix);
      this.scale = lerp(this.scale, z.scale, mix);
    }
    return clamp(weight);
  }

  apply(shot: Shot, weight: number) {
    const device = shot.devices[0];
    const mesh = device.screenMesh;
    mesh.updateWorldMatrix(true, false);
    const frame = device.screenFrame();
    // A closed laptop faces into its keyboard. Ease into the move as its lid opens.
    if (device.kind === 'laptop') weight *= smoother(range(frame.normal.y, -0.82, -0.12));
    if (!weight) return 0;

    const { camera } = shot;
    const bounds = mesh.geometry.boundingBox!;
    this.point.set(lerp(bounds.min.x, bounds.max.x, this.x), lerp(bounds.max.y, bounds.min.y, this.y), 0).applyMatrix4(mesh.matrixWorld);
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
    camera.position.copy(this.aim).addScaledVector(this.direction, lerp(baseDistance, distance, weight));
    camera.position.y = Math.max(camera.near * 2, camera.position.y);
    camera.lookAt(this.aim);
    shot.focus.lerp(this.point, weight);
    return weight;
  }
}
