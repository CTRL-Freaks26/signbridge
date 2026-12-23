import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { VRMLoaderPlugin, VRMUtils, type VRM } from "@pixiv/three-vrm";

/** Any VRM 1.0 file with finger bones works here. Licence notes: public/avatar/README.md. */
const AVATAR_URL = `${import.meta.env.BASE_URL}avatar/signer.vrm`;

export async function loadAvatar(): Promise<VRM> {
  const loader = new GLTFLoader();
  loader.register((parser) => new VRMLoaderPlugin(parser));
  const gltf = await loader.loadAsync(AVATAR_URL);
  const vrm = gltf.userData.vrm as VRM | undefined;
  if (!vrm) throw new Error("The avatar file is not a VRM model.");

  // The app also runs hand tracking, so make the avatar cheap to draw.
  VRMUtils.removeUnnecessaryVertices(gltf.scene);
  VRMUtils.combineSkeletons(gltf.scene);
  // Culling uses the T-pose bounds; a raised arm would vanish at the edge of the view.
  vrm.scene.traverse((o) => {
    o.frustumCulled = false;
  });
  return vrm;
}
