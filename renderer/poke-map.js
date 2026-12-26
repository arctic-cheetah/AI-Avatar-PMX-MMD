// #391. The same table supplies the bridge's fixed lines and the renderer's draws.
import * as THREE from "three";
import rows from "./pokes.json" with { type: "json" };

export const POKES = rows;

export function pickGesture(region, draw = Math.random()) {
  let end = 0;
  for (const [action, percent] of Object.entries(POKES[region].gestures)) {
    end += percent;
    if (draw < end / 100) return action;
  }
  throw new RangeError("Invalid poke draw or weights");
}

// The front triangle owns the hit. Interpolate its four PMX skin weights
// per vertex at the contact itself, including along a wrist or sleeve seam.
function surfaceBone(mesh, { face, barycoord }) {
  const { skinIndex, skinWeight } = mesh.geometry.attributes;
  const weights = new Map();
  for (const [i, share] of [[face.a, barycoord.x], [face.b, barycoord.y], [face.c, barycoord.z]]) {
    for (let j = 0; j < 4; j++) {
      const id = skinIndex.getComponent(i, j);
      const weight = skinWeight.getComponent(i, j) * share;
      weights.set(id, (weights.get(id) ?? 0) + weight);
    }
  }
  const [id] = [...weights].sort((a, b) => b[1] - a[1])[0];
  return mesh.skeleton.bones[id].name;
}

const other = { region: "other", side: null };
const sideOf = x => x > 0 ? "左" : "右";

// Dimensions in this PMX's bone-local units, +Z forward, +X her left.
export function classifyContact(get, bone, point) {
  if (/^[左右](手首|[親人中薬小]指)/.test(bone)) return { region: "hand", side: bone[0] };
  if (/^(頭|Ctr_Hat|Ctr_[BLRFT]_Hair)/.test(bone) && get("頭")) {
    const { x, y, z } = get("頭").worldToLocal(point.clone());
    if (y > 1.37 && Math.abs(x) < 1.24) return { region: "crown", side: null };
    if (bone !== "頭" || z < 0.58) return other;
    if (Math.abs(x) <= 0.18 && y > 0.24 && y < 0.65 && z > 0.97) return { region: "nose", side: null };
    if (Math.abs(x) > 0.18 && Math.abs(x) < 0.84 && y > 0.05 && y < 0.67) {
      return { region: "cheek", side: sideOf(x) };
    }
    return other;
  }

  const arm = /^[左右](腕|ひじ|手捩)/.test(bone);
  const body = /^(上半身|[左右](肩|胸)|首)/.test(bone);
  const torso = get("上半身2") ?? get("上半身");
  if (torso && (body || /^[左右]腕$/.test(bone))) {
    const local = torso.worldToLocal(point.clone());
    const side = arm ? bone[0] : sideOf(local.x);
    const joint = get(side + "腕");
    if (joint) {
      const offset = local.clone().sub(torso.worldToLocal(joint.getWorldPosition(new THREE.Vector3())));
      const outward = offset.x * (side === "左" ? 1 : -1);
      if (outward > -0.68 && outward < 0.65 && offset.y > -0.22 && offset.length() < 0.86) {
        return { region: "shoulder", side };
      }
      // Only the torso side of the crease, never the arm lying over it.
      if (body && outward > -0.64 && outward < 0.22 && offset.y <= -0.22 &&
          offset.y > -1.19 && Math.abs(offset.z) < 1.32) return { region: "underarm", side };
    }
    if (body && local.y > 0 && local.y < 2.48 && local.z > 0.18 && Math.abs(local.x) < 1.58) {
      return { region: "chest", side: null };
    }
  }
  return arm ? { region: "arm", side: bone[0] } : other;
}

// Three's CPU raycast doesn't discard transparent texels. Sample just the
// texel hit, avoiding a retained CPU copy of each full-size texture.
let pixel;
function visible(material, uv) {
  if (!material.visible || !material.opacity || !material.depthTest) return false;
  const map = material.map;
  if (!uv || !map?.image?.width || (!material.transparent && !material.alphaTest)) return true;
  pixel ??= document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  const { x, y } = map.transformUv(uv.clone());
  const { width, height } = map.image;
  pixel.clearRect(0, 0, 1, 1);
  pixel.drawImage(map.image, Math.floor(x * (width - 1)), Math.floor(y * (height - 1)), 1, 1, 0, 0, 1, 1);
  const alpha = pixel.getImageData(0, 0, 1, 1).data[3] / 255 * material.opacity;
  return alpha > 0 && alpha >= material.alphaTest;
}

export function pickContact(mesh, camera, ndc) {
  if (!mesh.visible) return null;
  const ray = new THREE.Raycaster(undefined, undefined, camera.near, camera.far);
  ray.setFromCamera(ndc, camera);
  for (const hit of ray.intersectObject(mesh, false)) {
    const material = Array.isArray(mesh.material) ? mesh.material[hit.face.materialIndex] : mesh.material;
    if (visible(material, hit.uv)) {
      return classifyContact(name => mesh.skeleton.getBoneByName(name), surfaceBone(mesh, hit), hit.point);
    }
  }
  return null;
}
