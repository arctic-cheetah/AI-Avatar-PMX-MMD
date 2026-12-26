// The contact response is additive to the selected speech gesture (#391).
// Snapshot only the bones touched, after VPD blending. Restore before the
// next frame so a moving pose stays live and repeated taps never add drift.
import * as THREE from "three";
import { counterShoulder } from "./shoulder-lift.js";

const position = bone => bone.getWorldPosition(new THREE.Vector3());

export class PokeMotion {
  constructor(skeleton) {
    this.skeleton = skeleton;
    this.saved = new Map();
    this.active = false;
  }

  start({ region, side }, gesture) {
    this.active = true;
    this.time = 0;
    this.region = region;
    this.side = side;
    this.gesture = gesture;
  }

  restore() {
    for (const [bone, rotation] of this.saved) bone.quaternion.copy(rotation);
    this.saved.clear();
  }

  apply(delta, cameraPosition) {
    if (!this.active) return;
    this.time += delta;
    const pat = this.region === "crown";
    const peak = pat ? 0.32 : 0.18;
    const end = pat ? 1.16 : 0.86;
    if (this.time >= end) {
      this.active = false;
      return;
    }
    const t = this.time;
    const w = t < peak ? THREE.MathUtils.smoothstep(t, 0, peak) : 1 - THREE.MathUtils.smoothstep(t, peak, end);
    if (!w) return;
    const bone = name => this.skeleton.getBoneByName(name);
    const save = b => this.saved.set(b, b.quaternion.clone());
    const rotate = (b, x, y = 0, z = 0) => {
      save(b);
      const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(x*w, y*w, z*w, "YXZ"));
      b.quaternion.multiply(q);
      return q;
    };
    const { side, gesture } = this;
    const sign = side === "左" ? 1 : -1;
    const head = bone("頭");
    const torso = bone("上半身2") ?? bone("上半身");
    const lift = angle => {
      const shoulder = bone(side+"肩"), arm = bone(side+"腕");
      const q = rotate(shoulder, 0, 0, sign * angle);
      save(arm);
      counterShoulder(shoulder, arm, q);
    };
    switch (this.region) {
      case "underarm":
        lift(gesture === "shrug-both" ? 0.105 : 0.21);
        rotate(torso, 0, 0, -sign * 0.035);
        break;
      case "shoulder":
        rotate(head, 0, sign * 0.15);
        rotate(torso, 0, sign * 0.045);
        break;
      case "cheek":
        // Leave room for the shake to swing across the initial recoil.
        rotate(head, -0.035, -sign * (gesture === "shake-no" ? 0.11 : 0.17));
        break;
      case "nose":
        rotate(head, -0.14);
        rotate(torso, -0.035);
        break;
      case "crown":
        rotate(head, gesture === "nod-yes" ? 0.07 : 0.13);
        break;
      case "chest":
        rotate(torso, -0.085);
        break;
      case "hand":
      case "arm": {
        const palm = this.region === "hand";
        if (palm) lift(0.12);
        // Bend from the current forearm toward the viewer, or draw the
        // upper arm back in torso space, even with the camera orbiting.
        const pivot = bone(side + (palm ? "ひじ" : "腕"));
        const wrist = position(bone(side+"手首"));
        const from = wrist.clone().sub(position(pivot));
        const offset = palm ? cameraPosition.clone().sub(wrist).normalize().multiplyScalar(0.48)
          : torso.getWorldDirection(new THREE.Vector3()).multiplyScalar(-0.46);
        if (palm) offset.y += 0.22;
        const to = from.clone().add(offset).normalize();
        const q = new THREE.Quaternion().setFromUnitVectors(from.normalize(), to);
        const parent = pivot.parent.getWorldQuaternion(new THREE.Quaternion());
        q.premultiply(parent.clone().invert()).multiply(parent);
        save(pivot);
        pivot.quaternion.premultiply(new THREE.Quaternion().slerp(q, w));
        break;
      }
      default:
        rotate(torso, -0.045, 0.065);
    }
  }
}
