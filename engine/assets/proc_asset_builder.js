// APEIRON-WGPU Procedural Asset Builder (engine/assets/proc_asset_builder.js)
// Converts pure-code meshes from proc_geo_core.js + GPU-baked PBR maps into the standard
// GLTFAssetManager asset schema (64B vertex layout, zero external libraries).

function eulerYXZToQuat(rx, ry, rz) {
  const c1 = Math.cos(rx * 0.5), s1 = Math.sin(rx * 0.5);
  const c2 = Math.cos(ry * 0.5), s2 = Math.sin(ry * 0.5);
  const c3 = Math.cos(rz * 0.5), s3 = Math.sin(rz * 0.5);
  return [
    s1 * c2 * c3 + c1 * s2 * s3,
    c1 * s2 * c3 - s1 * c2 * s3,
    c1 * c2 * s3 - s1 * s2 * c3,
    c1 * c2 * c3 + s1 * s2 * s3,
  ];
}

function packProcMeshToPrimitive(mesh, pulse = null) {
  const srcV = mesh.vertices;
  const srcC = mesh.colors;
  const indices = mesh.indices instanceof Uint32Array ? mesh.indices : new Uint32Array(mesh.indices);
  const vCount = (srcV.length / 8) | 0;
  const verts = new Float32Array(vCount * 16);

  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

  const p0 = pulse ? (pulse[0] || 0) : 0;
  const p1 = pulse ? (pulse[1] || 0) : 0;
  const p2 = pulse ? (pulse[2] || 0.5) : 0;

  for (let i = 0; i < vCount; i++) {
    const s8 = i * 8;
    const d16 = i * 16;
    const px = srcV[s8], py = srcV[s8 + 1], pz = srcV[s8 + 2];
    if (px < minX) minX = px; if (py < minY) minY = py; if (pz < minZ) minZ = pz;
    if (px > maxX) maxX = px; if (py > maxY) maxY = py; if (pz > maxZ) maxZ = pz;

    verts[d16]     = px;
    verts[d16 + 1] = py;
    verts[d16 + 2] = pz;
    verts[d16 + 3] = srcV[s8 + 3];
    verts[d16 + 4] = srcV[s8 + 4];
    verts[d16 + 5] = srcV[s8 + 5];
    verts[d16 + 6] = p0;
    verts[d16 + 7] = p1;
    verts[d16 + 8] = p2;
    verts[d16 + 9] = 0;
    verts[d16 + 10] = srcV[s8 + 6];
    verts[d16 + 11] = srcV[s8 + 7];

    if (srcC && srcC.length >= i * 4 + 4) {
      const c4 = i * 4;
      verts[d16 + 12] = srcC[c4];
      verts[d16 + 13] = srcC[c4 + 1];
      verts[d16 + 14] = srcC[c4 + 2];
      verts[d16 + 15] = srcC[c4 + 3];
    } else {
      verts[d16 + 12] = 1; verts[d16 + 13] = 1; verts[d16 + 14] = 1; verts[d16 + 15] = 1;
    }
  }

  if (!isFinite(minX)) { minX = minY = minZ = -0.5; maxX = maxY = maxZ = 0.5; }
  const cx = (minX + maxX) * 0.5, cy = (minY + maxY) * 0.5, cz = (minZ + maxZ) * 0.5;
  let r2 = 0.01;
  for (let i = 0; i < vCount; i++) {
    const o = i * 16;
    const dx = verts[o] - cx, dy = verts[o + 1] - cy, dz = verts[o + 2] - cz;
    const d2 = dx * dx + dy * dy + dz * dz;
    if (d2 > r2) r2 = d2;
  }

  return {
    vertices: verts,
    indices,
    vertexCount: vCount,
    indexCount: indices.length,
    localMin: [minX, minY, minZ],
    localMax: [maxX, maxY, maxZ],
    localCenter: [cx, cy, cz],
    localRadius: Math.sqrt(r2),
    skinData: null,
  };
}

export function createProceduralAsset(name = "procedural_scene") {
  const images = [];
  const textures = [];
  const materials = [];
  const primitives = [];
  const nodes = [];
  const drawItems = [];
  let totalTriangles = 0;

  let bMinX = Infinity, bMinY = Infinity, bMinZ = Infinity;
  let bMaxX = -Infinity, bMaxY = -Infinity, bMaxZ = -Infinity;

  const addTexture = (imgObj, { wrapS = "repeat", wrapT = "repeat", magFilter = "linear", minFilter = "linear", uvScale = [1, 1], uvOffset = [0, 0] } = {}) => {
    if (!imgObj) return null;
    const imageIndex = images.length;
    images.push(imgObj);
    const textureIndex = textures.length;
    textures.push({ imageIndex, wrapS, wrapT, magFilter, minFilter });
    return { textureIndex, uvOffset, uvScale };
  };

  const addMaterial = (opts = {}) => {
    const index = materials.length;
    const uvScale = opts.uvScale || [1, 1];
    const uvOffset = opts.uvOffset || [0, 0];
    const texOpts = {
      wrapS: opts.wrapS || "repeat",
      wrapT: opts.wrapT || "repeat",
      uvScale,
      uvOffset,
    };
    const baseColorTexture = opts.albedo ? addTexture(opts.albedo, texOpts) : null;
    const normalTexture = opts.normal ? addTexture(opts.normal, texOpts) : null;
    const metallicRoughnessTexture = opts.orm ? addTexture(opts.orm, texOpts) : null;
    const occlusionTexture = opts.occlusion ? addTexture(opts.occlusion, texOpts) : metallicRoughnessTexture;
    const emissiveTexture = opts.emissiveMap ? addTexture(opts.emissiveMap, texOpts) : null;

    const ep = opts.extraParams ? opts.extraParams.slice(0, 4) : [0, 1.0, 0, 0];
    if (opts.pulse) ep[3] = 1.0;

    materials.push({
      index,
      name: opts.name || `mat_${index}`,
      baseColorFactor: opts.baseColor || [1, 1, 1, 1],
      emissiveFactor: opts.emissive || [0, 0, 0],
      emissiveStrength: opts.emissiveStrength !== undefined ? opts.emissiveStrength : 1.0,
      metallicFactor: opts.metallic !== undefined ? opts.metallic : 0.0,
      roughnessFactor: opts.roughness !== undefined ? opts.roughness : 0.65,
      normalScale: opts.normalScale !== undefined ? opts.normalScale : 1.0,
      occlusionStrength: opts.occlusionStrength !== undefined ? opts.occlusionStrength : (occlusionTexture ? 1.0 : 0.0),
      alphaMode: opts.alphaMode || "OPAQUE",
      blendMode: opts.blendMode || "alpha",
      alphaCutoff: opts.alphaCutoff !== undefined ? opts.alphaCutoff : 0.5,
      doubleSided: !!opts.doubleSided,
      unlit: !!opts.unlit,
      waterSurface: !!opts.waterSurface,
      baseColorTexture,
      normalTexture,
      metallicRoughnessTexture,
      occlusionTexture,
      emissiveTexture,
      detailTexture: null,
      detailNormalTexture: null,
      detailParams: opts.detailParams || [0, 0, 0, 0],
      macroParams: opts.macroParams || [0, 0, 1, 0],
      wetParams: opts.wetParams || [0.22, 0.65, 0.5, 0.0],
      extraParams: ep,
    });
    return index;
  };

  const addPrimitive = (mesh, opts = {}) => {
    const primId = primitives.length;
    primitives.push(packProcMeshToPrimitive(mesh, opts.pulse || null));
    return primId;
  };

  const addInstance = ({ name: nodeName, primId, materialIndex, position = [0, 0, 0], rotation = [0, 0, 0], scale = [1, 1, 1] }) => {
    const sc = typeof scale === "number" ? [scale, scale, scale] : scale;
    const rot = rotation.length === 4 ? rotation : eulerYXZToQuat(rotation[0] || 0, rotation[1] || 0, rotation[2] || 0);
    const nodeIndex = nodes.length;
    nodes.push({
      name: nodeName || `node_${nodeIndex}`,
      parent: -1,
      children: [],
      translation: [position[0], position[1], position[2]],
      rotation: rot,
      scale: [sc[0], sc[1], sc[2]],
    });
    const prim = primitives[primId];
    const maxS = Math.max(Math.abs(sc[0]), Math.abs(sc[1]), Math.abs(sc[2]), 1e-4);
    const wRad = prim.localRadius * maxS;
    const wcx = position[0] + prim.localCenter[0] * sc[0];
    const wcy = position[1] + prim.localCenter[1] * sc[1];
    const wcz = position[2] + prim.localCenter[2] * sc[2];
    if (wcx - wRad < bMinX) bMinX = wcx - wRad;
    if (wcy - wRad < bMinY) bMinY = wcy - wRad;
    if (wcz - wRad < bMinZ) bMinZ = wcz - wRad;
    if (wcx + wRad > bMaxX) bMaxX = wcx + wRad;
    if (wcy + wRad > bMaxY) bMaxY = wcy + wRad;
    if (wcz + wRad > bMaxZ) bMaxZ = wcz + wRad;

    drawItems.push({
      nodeIndex,
      primitiveId: primId,
      materialIndex,
      skinIndex: -1,
      instColorPacked: 0,
      negativeDet: false,
      worldCenter: [wcx, wcy, wcz],
      worldRadius: wRad,
    });
    totalTriangles += (prim.indexCount / 3) | 0;
    return nodeIndex;
  };

  const build = () => {
    if (!isFinite(bMinX)) { bMinX = bMinY = bMinZ = -1; bMaxX = bMaxY = bMaxZ = 1; }
    const cx = (bMinX + bMaxX) * 0.5, cy = (bMinY + bMaxY) * 0.5, cz = (bMinZ + bMaxZ) * 0.5;
    const rad = Math.max(1.0, Math.hypot(bMaxX - cx, bMaxY - cy, bMaxZ - cz));
    return {
      name,
      images,
      textures,
      materials,
      primitives,
      nodes,
      roots: nodes.map((_, i) => i),
      skins: [],
      hasSkins: false,
      animations: [],
      drawItems,
      bounds: { min: [bMinX, bMinY, bMinZ], max: [bMaxX, bMaxY, bMaxZ], center: [cx, cy, cz], radius: rad },
      totalTriangles,
    };
  };

  return { addTexture, addMaterial, addPrimitive, addInstance, build };
}
