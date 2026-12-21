import type * as ThreeNamespace from 'three';

import { colorToThree, type LandingColors } from '../../lib/themeTokens';

/*
 * Served from /static/, not /assets/.
 *
 * Metro's dev server reserves the /assets/ route for bundled assets, so
 * anything under public/assets/ is shadowed there and 404s — the landing page
 * simply could not render its leaf under `expo start --web`, while production
 * served it fine. Keeping these under /static/ makes dev and production agree.
 */
const MINT_LEAF_MODEL_URL = '/static/landing/mint-leaf-v1.glb';

type ThreeModule = typeof ThreeNamespace;

type ClosableTextureSource = { close: () => void };

export type MintLeafModel = {
  dispose: () => void;
  object: ThreeNamespace.Group;
  /**
   * Cross-fades the whole leaf. The hero and the journey each own their own
   * renderer, so a leaf that travels the page has to be two models handing
   * off — one fading out exactly as the other fades in.
   */
  setOpacity: (opacity: number) => void;
  update: (elapsed: number, progress: number) => void;
};

function materialTextures(material: ThreeNamespace.Material) {
  return Object.values(material).filter(
    (value): value is ThreeNamespace.Texture =>
      Boolean(value && typeof value === 'object' && 'isTexture' in value),
  );
}

function closableTextureSource(
  texture: ThreeNamespace.Texture,
): ClosableTextureSource | null {
  const data: unknown = texture.source?.data;
  if (
    data &&
    typeof data === 'object' &&
    'close' in data &&
    typeof data.close === 'function'
  ) {
    return data as ClosableTextureSource;
  }

  return null;
}

function tuneMaterial(
  THREE: ThreeModule,
  material: ThreeNamespace.Material,
  colors: LandingColors['three'],
) {
  const physical = material as ThreeNamespace.MeshPhysicalMaterial;
  const name = material.name;

  material.side = THREE.FrontSide;
  physical.transparent = false;
  physical.opacity = 1;
  physical.depthTest = true;
  physical.depthWrite = true;

  if (name.includes('Top')) {
    physical.color.set(colorToThree(colors.leafTop));
    physical.emissive.set(colorToThree(colors.leafTopEmissive));
    // The room environment is intentionally bright for the surrounding
    // cards. Keep neutral reflections tiny so the electric green remains
    // solid instead of becoming a broad, milky studio highlight.
    physical.emissiveIntensity = 0.72;
    physical.metalness = 0;
    physical.roughness = 0.4;
    physical.clearcoat = 0.02;
    physical.clearcoatRoughness = 0.24;
    physical.sheen = 0;
    physical.sheenColor.set(colorToThree(colors.leafTopSheen));
    physical.sheenRoughness = 0.4;
    // No transmission: see the note on the Dew material below. At 0.015 it
    // was imperceptible anyway.
    physical.thickness = 0.08;
    physical.ior = 1.38;
    physical.envMapIntensity = 0.02;
    physical.specularIntensity = 0.03;
    physical.specularColor.set(colorToThree(colors.leafTop));
    physical.normalScale?.set(0.62, 0.62);
    physical.toneMapped = false;
  } else if (name.includes('Underside')) {
    physical.color.set(colorToThree(colors.leafUnderside));
    physical.emissive.set(colorToThree(colors.leafUndersideEmissive));
    physical.emissiveIntensity = 0.6;
    physical.metalness = 0;
    physical.roughness = 0.42;
    physical.clearcoat = 0.02;
    physical.clearcoatRoughness = 0.24;
    physical.sheen = 0;
    physical.sheenColor.set(colorToThree(colors.leafUndersideSheen));
    physical.sheenRoughness = 0.42;
    physical.thickness = 0.08;
    physical.ior = 1.38;
    physical.envMapIntensity = 0.02;
    physical.specularIntensity = 0.03;
    physical.specularColor.set(colorToThree(colors.leafUnderside));
    physical.normalScale?.set(0.42, 0.42);
    physical.toneMapped = false;
  } else if (name.includes('Vein')) {
    physical.color.set(colorToThree(colors.leafVein));
    physical.emissive.set(colorToThree(colors.leafVeinEmissive));
    physical.emissiveIntensity = 0.38;
    physical.metalness = 0;
    physical.roughness = 0.26;
    physical.clearcoat = 0.2;
    physical.clearcoatRoughness = 0.16;
    physical.envMapIntensity = 0.25;
    physical.specularIntensity = 0.3;
    physical.specularColor.set(colorToThree(colors.leafVein));
    physical.toneMapped = false;
  } else if (name.includes('Dew')) {
    physical.color.set(colorToThree(colors.leafDew));
    physical.emissive.set(colorToThree(colors.leafDewEmissive));
    physical.emissiveIntensity = 0.16;
    physical.metalness = 0;
    physical.roughness = 0.055;
    physical.clearcoat = 1;
    physical.clearcoatRoughness = 0.04;
    // Must be assigned, not omitted.
    //
    // The GLB authors KHR_materials_transmission at 0.72 on this material, so
    // GLTFLoader sets it during parse. Leaving it alone does not avoid the
    // cost: three.js renders the whole opaque scene into a separate full-size
    // render target whenever any visible material has transmission > 0, which
    // is a second scene render every frame on a full-viewport canvas. These
    // are dew specks a few pixels across, so plain alpha plus the clearcoat
    // reads the same for none of the cost — but only if we zero it here.
    physical.transmission = 0;
    physical.transparent = true;
    physical.opacity = 0.82;
    physical.thickness = 0.14;
    physical.ior = 1.333;
    physical.envMapIntensity = 1.1;
    physical.specularIntensity = 0.85;
    physical.specularColor.set(colorToThree(colors.leafDew));
  } else if (name.includes('Stem')) {
    physical.color.set(colorToThree(colors.leafStem));
    physical.emissive.set(colorToThree(colors.leafStemEmissive));
    physical.emissiveIntensity = 0.15;
    physical.metalness = 0;
    physical.roughness = 0.34;
    physical.clearcoat = 0.24;
    physical.clearcoatRoughness = 0.18;
    physical.envMapIntensity = 0.35;
    physical.specularIntensity = 0.32;
    physical.specularColor.set(colorToThree(colors.leafStem));
    physical.toneMapped = false;
  } else if (name.includes('Edge')) {
    physical.color.set(colorToThree(colors.leafEdge));
    physical.emissive.set(colorToThree(colors.leafEdgeEmissive));
    physical.emissiveIntensity = 0.25;
    physical.metalness = 0;
    physical.roughness = 0.3;
    physical.clearcoat = 0.26;
    physical.clearcoatRoughness = 0.16;
    physical.envMapIntensity = 0.38;
    physical.specularIntensity = 0.35;
    physical.specularColor.set(colorToThree(colors.leafEdge));
    physical.toneMapped = false;
  }

  material.needsUpdate = true;
}

export async function loadMintLeafModel(
  THREE: ThreeModule,
  colors: LandingColors['three'],
): Promise<MintLeafModel> {
  const [{ GLTFLoader }, { MeshoptDecoder }] = await Promise.all([
    import('three/addons/loaders/GLTFLoader.js'),
    import('three/addons/libs/meshopt_decoder.module.js'),
  ]);

  const loader = new GLTFLoader();
  loader.setMeshoptDecoder(MeshoptDecoder);

  // Wait for the decoder before parsing, and put a deadline on it.
  //
  // The asset is meshopt-compressed, so GLTFLoader hands every buffer to this
  // decoder. If its WebAssembly never finishes instantiating, the parse simply
  // never settles: no rejection, no error, just a leaf that never appears —
  // which is exactly how this failed in production, silently. Awaiting it here
  // makes the dependency explicit, and the deadline converts a hang into a
  // real rejection that the callers below can report.
  await Promise.race([
    MeshoptDecoder.ready,
    new Promise<never>((_, reject) => {
      setTimeout(
        () => reject(new Error('MeshoptDecoder.ready did not resolve within 8s')),
        8000,
      );
    }),
  ]);

  const gltf = await loader.loadAsync(MINT_LEAF_MODEL_URL);
  const authoredLeaf = gltf.scene;
  const trackedMaterials = new Set<ThreeNamespace.Material>();
  const trackedTextures = new Set<ThreeNamespace.Texture>();
  const trackedGeometries = new Set<ThreeNamespace.BufferGeometry>();
  const trackedTextureSources = new Set<ClosableTextureSource>();
  const surfaceMeshes: ThreeNamespace.Mesh[] = [];

  authoredLeaf.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;

    trackedGeometries.add(object.geometry);
    const materials = Array.isArray(object.material)
      ? object.material
      : [object.material];

    materials.forEach((material) => {
      if (!trackedMaterials.has(material)) {
        trackedMaterials.add(material);
        tuneMaterial(THREE, material, colors);
      }
      materialTextures(material).forEach((texture) => {
        if (trackedTextures.has(texture)) return;
        trackedTextures.add(texture);
        const source = closableTextureSource(texture);
        if (source) trackedTextureSources.add(source);
      });
    });

    if (
      object.morphTargetDictionary?.Breeze !== undefined &&
      object.morphTargetDictionary?.Curl !== undefined
    ) {
      surfaceMeshes.push(object);
    }
  });

  const bounds = new THREE.Box3().setFromObject(authoredLeaf);
  const size = bounds.getSize(new THREE.Vector3());
  const center = bounds.getCenter(new THREE.Vector3());
  const targetHeight = 3.7;
  const scale = targetHeight / Math.max(size.y, 0.001);
  authoredLeaf.position.copy(center).multiplyScalar(-1);

  const normalizedLeaf = new THREE.Group();
  normalizedLeaf.name = 'MintLeafNormalized';
  normalizedLeaf.scale.setScalar(scale);
  normalizedLeaf.add(authoredLeaf);

  const object = new THREE.Group();
  object.name = 'MintLeafModel';
  object.add(normalizedLeaf);

  return {
    dispose() {
      trackedTextureSources.forEach((source) => source.close());
      trackedTextures.forEach((texture) => texture.dispose());
      trackedGeometries.forEach((geometry) => geometry.dispose());
      trackedMaterials.forEach((material) => material.dispose());
    },
    object,
    setOpacity(opacity) {
      const clamped = Math.min(1, Math.max(0, opacity));
      // Below 1 the leaf has to blend; at 1 it goes back to opaque so the
      // resting hero leaf keeps its depth-sorted, fully lit look.
      object.visible = clamped > 0.001;
      trackedMaterials.forEach((material) => {
        material.transparent = clamped < 0.999;
        material.opacity = clamped;
        material.depthWrite = clamped >= 0.999;
      });
    },
    update(elapsed, progress) {
      const breeze =
        0.28 + Math.sin(elapsed * 0.46 + progress * 2.4) * 0.2;
      const curl =
        0.12 + Math.sin(elapsed * 0.31 + progress * 1.7 + 0.8) * 0.07;

      surfaceMeshes.forEach((surfaceMesh) => {
        const influences = surfaceMesh.morphTargetInfluences;
        if (!influences) return;

        const breezeIndex = surfaceMesh.morphTargetDictionary?.Breeze;
        const curlIndex = surfaceMesh.morphTargetDictionary?.Curl;
        if (breezeIndex !== undefined) influences[breezeIndex] = breeze;
        if (curlIndex !== undefined) influences[curlIndex] = curl;
      });
    },
  };
}
