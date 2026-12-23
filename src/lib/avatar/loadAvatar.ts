import type { Color, Material, Mesh, ShaderMaterial } from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import type { OnProgress } from "../download";
import { VRMLoaderPlugin, VRMUtils, type VRM } from "@pixiv/three-vrm";

/** Any VRM 1.0 file with finger bones works here. Licence notes: public/avatar/README.md. */
const AVATAR_URL = `${import.meta.env.BASE_URL}avatar/signer.vrm`;
const AVATAR_BYTES = 10_776_032;

/**
 * Eyebrows are grammar in sign languages, but a fringe hides them when they go up. Cartoons draw
 * them over the hair, and so do we: they count as a little nearer to the viewer than they are.
 * A hand in front of the face is nearer still, so it covers them as it should. They are also
 * darker and thicker than the character was drawn with, to be readable at conversation size.
 */
function emphasiseBrows(mesh: Mesh): void {
  const NEARER = "0.05"; // metres
  for (const material of [mesh.material].flat() as (Material & Partial<ShaderMaterial>)[]) {
    if (!/brow/i.test(material.name) || !material.vertexShader) continue;
    for (const name of ["litFactor", "shadeColorFactor"]) {
      (material.uniforms?.[name]?.value as Color | undefined)?.multiplyScalar(0.25);
    }
    thicken(mesh, 2.2);
    const end = material.vertexShader.lastIndexOf("}");
    material.vertexShader = `${material.vertexShader.slice(0, end)}
      float browDistance = gl_Position.w - ${NEARER};
      vec4 browNearer = projectionMatrix * vec4(0.0, 0.0, -browDistance, 1.0);
      gl_Position.z = browNearer.z / browNearer.w * gl_Position.w;
    }`;
    material.needsUpdate = true;
  }
}

/**
 * The inside of the mouth is drawn almost skin-coloured, so an open mouth hardly shows. Mouthed
 * words are part of signing: make it dark red, as a real mouth looks from a distance.
 */
function darkenMouth(mesh: Mesh): void {
  for (const material of [mesh.material].flat() as (Material & Partial<ShaderMaterial>)[]) {
    if (!/mouth/i.test(material.name)) continue;
    for (const name of ["litFactor", "shadeColorFactor"]) {
      const colour = material.uniforms?.[name]?.value as Color | undefined;
      colour?.setRGB(colour.r * 0.42, colour.g * 0.16, colour.b * 0.18);
    }
  }
}

/** Stretch thin, roughly horizontal strips (eyebrows) vertically around their own middle line. */
function thicken(mesh: Mesh, times: number): void {
  const { geometry } = mesh;
  const position = geometry.getAttribute("position").clone();
  const used = geometry.index ? [...new Set(geometry.index.array)] : [...Array(position.count).keys()];
  const before = used.map((i) => ({ i, x: position.getX(i), y: position.getY(i) }));
  for (const { i, x, y } of before) {
    // Points at about the same place along the strip: its upper and lower edge.
    const across = before.filter((p) => Math.abs(p.x - x) < 0.003).map((p) => p.y);
    const middle = (Math.min(...across) + Math.max(...across)) / 2;
    position.setY(i, middle + (y - middle) * times);
  }
  geometry.setAttribute("position", position);
}

export async function loadAvatar(onProgress: OnProgress = () => {}): Promise<VRM> {
  const loader = new GLTFLoader();
  loader.register((parser) => new VRMLoaderPlugin(parser));
  const gltf = await loader.loadAsync(AVATAR_URL, (e) =>
    onProgress(Math.min(e.loaded / AVATAR_BYTES, 1)),
  );
  const vrm = gltf.userData.vrm as VRM | undefined;
  if (!vrm) throw new Error("The avatar file is not a VRM model.");

  // The app also runs hand tracking, so make the avatar cheap to draw.
  VRMUtils.removeUnnecessaryVertices(gltf.scene);
  VRMUtils.combineSkeletons(gltf.scene);
  // Culling uses the T-pose bounds; a raised arm would vanish at the edge of the view.
  vrm.scene.traverse((o) => {
    o.frustumCulled = false;
    if ((o as Mesh).isMesh) {
      emphasiseBrows(o as Mesh);
      darkenMouth(o as Mesh);
    }
  });
  return vrm;
}
