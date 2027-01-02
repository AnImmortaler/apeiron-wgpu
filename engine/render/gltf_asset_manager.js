// APEIRON-WGPU v2.0.0 通用多 glTF 2.0 资产管理器（支持任意数量外部 .glb 与程序化世界同屏混排）
import { SceneGraph, AnimationPlayer, mulMat4Flat } from "../core/scene_graph.js";

const MAT_UNIFORM_BYTES = 144;
const OBJECT_STRIDE_BYTES = 160; // model(64) + normalMat(64) + boundingSphere(16) + skinInfo(16)

function computeNormalMat4(out, m) {
  const a00 = m[0], a01 = m[1], a02 = m[2];
  const a10 = m[4], a11 = m[5], a12 = m[6];
  const a20 = m[8], a21 = m[9], a22 = m[10];

  const c00 = a11 * a22 - a12 * a21;
  const c01 = -(a10 * a22 - a12 * a20);
  const c02 = a10 * a21 - a11 * a20;
  const c10 = -(a01 * a22 - a02 * a21);
  const c11 = a00 * a22 - a02 * a20;
  const c12 = -(a00 * a21 - a01 * a20);
  const c20 = a01 * a12 - a02 * a11;
  const c21 = -(a00 * a12 - a02 * a10);
  const c22 = a00 * a11 - a01 * a10;

  let det = a00 * c00 + a01 * c01 + a02 * c02;
  if (Math.abs(det) < 1e-10) {
    out.fill(0);
    out[0] = 1; out[5] = 1; out[10] = 1; out[15] = 1;
    return out;
  }
  const inv = 1.0 / det;
  out[0] = c00 * inv; out[1] = c01 * inv; out[2]  = c02 * inv; out[3]  = 0;
  out[4] = c10 * inv; out[5] = c11 * inv; out[6]  = c12 * inv; out[7]  = 0;
  out[8] = c20 * inv; out[9] = c21 * inv; out[10] = c22 * inv; out[11] = 0;
  out[12] = 0; out[13] = 0; out[14] = 0; out[15] = 1;
  return out;
}

class GLTFSceneObject {
  constructor(id, asset, manager, options = {}) {
    this.id = id;
    this.name = options.name || asset.name || `gltf_${id}`;
    this.asset = asset;
    this.manager = manager;
    this.visible = options.visible !== false;
    this.castShadow = options.castShadow !== false;
    this.isViewModel = !!options.isViewModel;
    this.externalSync = !!options.externalSync;
    this._releaseCpuData = !!options.releaseCpuData;

    this.position = [0, 0, 0];
    this.rotationY = 0;
    this.rotationQuat = null;
    this.scale = [1, 1, 1];
    this._localOffset = [0, 0, 0]; // 用于自动居中/贴地偏移

    this._tmpObjMat = new Float32Array(16);
    this._tmpNormMat = new Float32Array(16);
    this._transformDirty = true;
    this.pbrSceneBGWithAO = null;
    this.pbrSceneBGNoAO = null;
    this.blendSceneBGWithAO = null;
    this.blendSceneBGNoAO = null;

    this._buildGpuResources();

    // 应用初始缩放、贴地与世界坐标
    let sc = options.scale !== undefined ? options.scale : 1.0;
    if (options.targetHeight && asset.bounds) {
      const rawH = Math.max(1e-4, asset.bounds.max[1] - asset.bounds.min[1]);
      sc = options.targetHeight / rawH;
    }
    const scArr = typeof sc === "number" ? [sc, sc, sc] : [sc[0], sc[1], sc[2]];

    if (options.centerXZ && asset.bounds) {
      this._localOffset[0] = -asset.bounds.center[0] * scArr[0];
      this._localOffset[2] = -asset.bounds.center[2] * scArr[2];
    }
    if (options.groundY !== undefined && asset.bounds) {
      this._localOffset[1] = -asset.bounds.min[1] * scArr[1];
    }

    const pos = options.position || [0, options.groundY !== undefined ? options.groundY : 0, 0];
    const rotY = options.rotationY !== undefined ? options.rotationY : 0;
    this.setTransform({ position: pos, rotationY: rotY, scale: scArr });

    if (options.playAnimation !== false && this.animator.activeClip) {
      this.animator.setPlaying(true);
      this.animator.update(0);
    } else if (options.playAnimation === false) {
      this.animator.setPlaying(false);
    }
    this.syncToGPU(true);
  }

  _buildGpuResources() {
    const { asset, manager } = this;
    const ctx = manager.ctx;
    const { device, drawCtrlStride } = ctx;

    // 1. 去重纹理上传 + 硬件 Mipmap 生成
    const imageTextures = asset.images.map((img) => (img ? manager.uploadImageWithMipmaps(img) : null));
    const validTexCount = imageTextures.filter(Boolean).length;
    const resolveTexView = (texInfo, fallbackView) => {
      if (!texInfo) return fallbackView;
      const tDef = asset.textures[texInfo.textureIndex];
      if (!tDef || tDef.imageIndex < 0) return fallbackView;
      const uploaded = imageTextures[tDef.imageIndex];
      return uploaded ? uploaded.view : fallbackView;
    };

    // 2. 材质 Uniform 与 BindGroup
    const gpuMaterials = asset.materials.map((m) => {
      const uniformBuffer = device.createBuffer({
        size: MAT_UNIFORM_BYTES,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      const primaryTex = m.baseColorTexture || m.normalTexture || m.metallicRoughnessTexture || m.emissiveTexture;
      const uvOff = primaryTex ? primaryTex.uvOffset : [0, 0];
      const uvScale = primaryTex ? primaryTex.uvScale : [1, 1];
      const tDef = primaryTex ? asset.textures[primaryTex.textureIndex] : null;
      const sampler = tDef
        ? manager.getSampler(tDef.wrapS, tDef.wrapT, tDef.magFilter, tDef.minFilter)
        : manager.getSampler("repeat", "repeat", "linear", "linear");

      const alphaModeNum = m.alphaMode === "MASK" ? 1.0 : (m.alphaMode === "BLEND" ? 2.0 : 0.0);
      const hasNormal = m.normalTexture ? 1.0 : 0.0;
      const hasEmissiveColor = (m.emissiveFactor[0] + m.emissiveFactor[1] + m.emissiveFactor[2]) > 0.0001;

      const dp = m.detailParams || [0, 0, 0, 0];
      const mp = m.macroParams || [0, 0, 1, 0];
      const wp = m.wetParams || [0.22, 0.65, 0.5, 0.0];
      const ep = m.extraParams || [0, 1.0, 0, 0];
      const uData = new Float32Array(36);
      uData[0] = m.baseColorFactor[0]; uData[1] = m.baseColorFactor[1]; uData[2] = m.baseColorFactor[2]; uData[3] = m.baseColorFactor[3];
      uData[4] = m.emissiveFactor[0];  uData[5] = m.emissiveFactor[1];  uData[6] = m.emissiveFactor[2];  uData[7] = m.emissiveStrength;
      uData[8] = m.metallicFactor;     uData[9] = m.roughnessFactor;    uData[10] = m.normalScale;
      uData[11] = m.occlusionTexture ? m.occlusionStrength : 0.0;
      uData[12] = m.alphaCutoff;       uData[13] = alphaModeNum;        uData[14] = m.waterSurface ? 2.0 : (m.unlit ? 1.0 : 0.0); uData[15] = hasNormal;
      uData[16] = uvOff[0];            uData[17] = uvOff[1];            uData[18] = uvScale[0];          uData[19] = uvScale[1];
      uData[20] = dp[0] || 0;          uData[21] = dp[1] || 0;          uData[22] = dp[2] || 0;          uData[23] = dp[3] || 0;
      uData[24] = mp[0] || 0;          uData[25] = mp[1] || 0;          uData[26] = mp[2] || 1;          uData[27] = mp[3] || 0;
      uData[28] = wp[0] !== undefined ? wp[0] : 0.22;
      uData[29] = wp[1] !== undefined ? wp[1] : 0.65;
      uData[30] = wp[2] !== undefined ? wp[2] : 0.5;
      uData[31] = wp[3] !== undefined ? wp[3] : 0.0;
      uData[32] = ep[0] || 0;
      uData[33] = ep[1] !== undefined ? ep[1] : 1.0;
      uData[34] = ep[2] || 0;
      uData[35] = ep[3] || 0;
      device.queue.writeBuffer(uniformBuffer, 0, uData);

      const detSampler = manager.getSampler("repeat", "repeat", "linear", "linear");
      const bindGroup = device.createBindGroup({
        layout: ctx.gltfMaterialLayout,
        entries: [
          { binding: 0, resource: { buffer: uniformBuffer } },
          { binding: 1, resource: resolveTexView(m.baseColorTexture, ctx.fallbackWhite.view) },
          { binding: 2, resource: resolveTexView(m.normalTexture, ctx.fallbackNormal.view) },
          { binding: 3, resource: resolveTexView(m.metallicRoughnessTexture, ctx.fallbackWhite.view) },
          { binding: 4, resource: resolveTexView(m.occlusionTexture, ctx.fallbackWhite.view) },
          { binding: 5, resource: resolveTexView(m.emissiveTexture, hasEmissiveColor ? ctx.fallbackWhite.view : ctx.fallbackBlack.view) },
          { binding: 6, resource: sampler },
          { binding: 7, resource: resolveTexView(m.detailTexture, ctx.fallbackGray.view) },
          { binding: 8, resource: resolveTexView(m.detailNormalTexture, ctx.fallbackNormal.view) },
          { binding: 9, resource: detSampler },
        ],
      });

      const specMode = (m.waterSurface && !m.baseColorTexture) ? 3 : (m.unlit ? 2 : 1);
      const hasTriplanar = (ep[0] || 0) > 0.001;
      const hasNormalMap = !!m.normalTexture;
      const hasDetail = (dp[0] || 0) > 0.001;
      const hasPuddleMap = (dp[3] || 0) > 0.5;
      const hasMacro = !((ep[2] || 0) > 0.5) && ((mp[0] || 0) > 0.005 || (mp[1] || 0) > 0.005 || (mp[3] || 0) > 0.005);
      const wetRghMul = wp[1] !== undefined ? Math.min(1.0, wp[1]) : 0.65;
      const minPossibleRough = m.metallicRoughnessTexture ? 0.045 : Math.max(0.045, (m.roughnessFactor !== undefined ? m.roughnessFactor : 0.7) * wetRghMul);
      const baseSpecBits = specMode === 1
        ? (1 | (hasTriplanar ? 4 : 0) | (hasNormalMap ? 8 : 0) | (hasDetail ? 16 : 0) | (hasMacro ? 32 : 0))
        : specMode;
      const earlyZTier = specMode === 3 ? 3 : (specMode === 2 ? 2 : (hasDetail ? 1 : 0));

      return {
        index: m.index,
        alphaMode: m.alphaMode,
        blendMode: m.blendMode || "alpha",
        doubleSided: m.doubleSided,
        specMode,
        hasTriplanar,
        hasNormalMap,
        hasDetail,
        hasPuddleMap,
        hasMacro,
        roughnessFactor: m.roughnessFactor !== undefined ? m.roughnessFactor : 0.7,
        minPossibleRough,
        baseSpecBits,
        earlyZTier,
        uniformBuffer,
        uData,
        bindGroup,
      };
    });

    // 3. 合批所有 Primitive 到对象 Uber-VB / Uber-IB（64B glTF 顶点格式）
    // 蒙皮图元前置排布（Skinned-First Packing）：确保 skinVertsBuffer 仅覆盖蒙皮顶点，避免为全场景静态顶点浪费显存
    let totalVertFloats = 0;
    let totalIndices = 0;
    const primInfos = new Array(asset.primitives.length);
    const primOrder = [];
    for (let i = 0; i < asset.primitives.length; i++) if (asset.primitives[i].skinData) primOrder.push(i);
    for (let i = 0; i < asset.primitives.length; i++) if (!asset.primitives[i].skinData) primOrder.push(i);
    for (let k = 0; k < primOrder.length; k++) {
      const i = primOrder[k];
      const p = asset.primitives[i];
      let upMinY = Infinity, upMaxY = -Infinity;
      const pv = p.vertices;
      for (let vi = 0; vi < pv.length; vi += 16) {
        if (pv[vi + 4] >= 0.55) {
          const vy = pv[vi + 1];
          if (vy < upMinY) upMinY = vy;
          if (vy > upMaxY) upMaxY = vy;
        }
      }
      primInfos[i] = {
        baseVertex: totalVertFloats / 16,
        firstIndex: totalIndices,
        indexCount: p.indexCount,
        upMinY,
        upMaxY,
        localMin: p.localMin,
        localMax: p.localMax,
      };
      totalVertFloats += p.vertices.length;
      totalIndices += p.indices.length;
    }
    const uberVerts = new Float32Array(Math.max(16, totalVertFloats));
    const uberIdxs = new Uint32Array(Math.max(4, totalIndices));
    for (let k = 0; k < primOrder.length; k++) {
      const i = primOrder[k];
      const p = asset.primitives[i];
      const info = primInfos[i];
      uberVerts.set(p.vertices, info.baseVertex * 16);
      uberIdxs.set(p.indices, info.firstIndex);
    }
    const vbBytes = uberVerts.byteLength;
    const ibBytes = uberIdxs.byteLength;
    const uberVB = device.createBuffer({ size: vbBytes, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(uberVB, 0, uberVerts);
    const uberIB = device.createBuffer({ size: ibBytes, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(uberIB, 0, uberIdxs);

    // 4. 独立场景图、动画控制器与骨骼蒙皮缓冲
    this.sceneGraph = new SceneGraph(asset);
    this.sceneGraph.updateWorldMatrices();
    this.animator = new AnimationPlayer(this.sceneGraph, asset.animations || []);

    let maxSkinnedVertEnd = 1;
    if (asset.hasSkins) {
      for (let i = 0; i < asset.primitives.length; i++) {
        const p = asset.primitives[i];
        if (p.skinData) {
          const endV = primInfos[i].baseVertex + p.vertexCount;
          if (endV > maxSkinnedVertEnd) maxSkinnedVertEnd = endV;
        }
      }
    }
    let skinVertsBuffer;
    let skinVertBytes = 32;
    if (asset.hasSkins && maxSkinnedVertEnd > 1) {
      const skinBufRaw = new ArrayBuffer(maxSkinnedVertEnd * 32);
      const skinU32 = new Uint32Array(skinBufRaw);
      const skinF32 = new Float32Array(skinBufRaw);
      for (let i = 0; i < asset.primitives.length; i++) {
        const p = asset.primitives[i];
        const baseV = primInfos[i].baseVertex;
        if (p.skinData) {
          skinU32.set(new Uint32Array(p.skinData), baseV * 8);
        } else if (baseV < maxSkinnedVertEnd) {
          const lim = Math.min(p.vertexCount, maxSkinnedVertEnd - baseV);
          for (let v = 0; v < lim; v++) skinF32[(baseV + v) * 8 + 4] = 1.0;
        }
      }
      skinVertBytes = skinBufRaw.byteLength;
      skinVertsBuffer = device.createBuffer({ size: skinVertBytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
      device.queue.writeBuffer(skinVertsBuffer, 0, skinBufRaw);
    } else {
      const dummySkin = new ArrayBuffer(32);
      new Float32Array(dummySkin)[4] = 1.0;
      skinVertsBuffer = device.createBuffer({ size: 32, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
      device.queue.writeBuffer(skinVertsBuffer, 0, dummySkin);
    }
    if (this._releaseCpuData) {
      for (let i = 0; i < asset.primitives.length; i++) {
        const p = asset.primitives[i];
        p.vertices = null;
        p.indices = null;
        p.skinData = null;
      }
      for (let i = 0; i < asset.images.length; i++) {
        const img = asset.images[i];
        if (img) { img.source = null; img.bitmap = null; img.gpuTex = null; img.gpuView = null; }
      }
    }

    const jointMatricesBuffer = device.createBuffer({
      size: this.sceneGraph.jointMatrices.byteLength,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(jointMatricesBuffer, 0, this.sceneGraph.jointMatrices);

    // 5. 物体变换与包围球存储缓冲（160B/DrawItem）
    const itemCount = Math.max(1, asset.drawItems.length);
    const objRaw = new ArrayBuffer(itemCount * OBJECT_STRIDE_BYTES);
    const objF32 = new Float32Array(objRaw);
    const objU32 = new Uint32Array(objRaw);
    for (let i = 0; i < asset.drawItems.length; i++) {
      const it = asset.drawItems[i];
      const base = i * 40;
      const sk = (it.skinIndex !== undefined && it.skinIndex >= 0) ? this.sceneGraph.skins[it.skinIndex] : null;
      objU32[base + 36] = sk ? sk.jointOffset : 0;
      objU32[base + 37] = sk ? sk.jointCount : 0;
      objU32[base + 38] = it.instColorPacked || 0;
      objU32[base + 39] = 0;
    }
    const objectBuffer = device.createBuffer({ size: objRaw.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });

    // 6. 按 (passType, materialIndex, primitiveId) 合批，生成 GPU Compute 剔除与 Indirect 参数
    const passGroups = [[], [], []]; // 0=opaqueCull, 1=opaqueDouble, 2=mask
    const blendItems = [];
    for (let i = 0; i < asset.drawItems.length; i++) {
      const it = asset.drawItems[i];
      const m = gpuMaterials[it.materialIndex];
      const rec = {
        objectIdx: i,
        primitiveId: it.primitiveId,
        materialIndex: it.materialIndex,
        cx: it.worldCenter[0],
        cy: it.worldCenter[1],
        cz: it.worldCenter[2],
        radius: it.worldRadius,
        renderOrder: it.renderOrder !== undefined ? it.renderOrder : (m.blendMode === "decal" ? -2 : 0),
        sortKey: 0,
        blendSlot: 0,
        owner: this,
      };
      if (m.alphaMode === "BLEND") blendItems.push(rec);
      else if (m.alphaMode === "MASK") passGroups[2].push(rec);
      else if (m.doubleSided || it.negativeDet) passGroups[1].push(rec);
      else passGroups[0].push(rec);
    }

    const batches = [];
    const opaqueCullBatches = [];
    const opaqueDoubleBatches = [];
    const maskBatches = [];
    const passBatchArrays = [opaqueCullBatches, opaqueDoubleBatches, maskBatches];
    const solidItemCount = passGroups[0].length + passGroups[1].length + passGroups[2].length;
    const cullMetaCpu = new Uint32Array(Math.max(1, solidItemCount) * 4);
    const staticIndicesCpu = new Uint32Array(Math.max(1, solidItemCount + blendItems.length));

    let visCursor = 0;
    let metaCursor = 0;
    const sortByTierSpecMatPrim = (a, b) => {
      const ma = gpuMaterials[a.materialIndex], mb = gpuMaterials[b.materialIndex];
      return (ma.earlyZTier - mb.earlyZTier)
        || (ma.baseSpecBits - mb.baseSpecBits)
        || (a.materialIndex - b.materialIndex)
        || (a.primitiveId - b.primitiveId);
    };

    for (let pt = 0; pt < 3; pt++) {
      const list = passGroups[pt];
      list.sort(sortByTierSpecMatPrim);
      let idx = 0;
      while (idx < list.length) {
        const first = list[idx];
        let end = idx + 1;
        while (end < list.length && list[end].materialIndex === first.materialIndex && list[end].primitiveId === first.primitiveId) {
          end++;
        }
        const batchId = batches.length;
        const pInfo = primInfos[first.primitiveId];
        const maxCount = end - idx;
        let upwardMinY = Infinity, upwardMaxY = -Infinity;
        for (let k = idx; k < end; k++) {
          const it = asset.drawItems[list[k].objectIdx];
          if (it.skinIndex !== undefined && it.skinIndex >= 0) continue;
          const node = (it.nodeIndex !== undefined && it.nodeIndex >= 0) ? this.sceneGraph.nodes[it.nodeIndex] : null;
          const wm = it.worldMatrix || (node ? node.worldMatrix : null);
          if (!wm) continue;
          if (Math.abs(wm[1]) < 0.02 && Math.abs(wm[9]) < 0.02 && wm[5] > 0.0) {
            if (pInfo.upMinY <= pInfo.upMaxY) {
              const y0 = pInfo.upMinY * wm[5] + wm[13];
              const y1 = pInfo.upMaxY * wm[5] + wm[13];
              if (y0 < upwardMinY) upwardMinY = y0;
              if (y1 > upwardMaxY) upwardMaxY = y1;
            }
          } else if (pInfo.localMin && pInfo.localMax) {
            const mn = pInfo.localMin, mx = pInfo.localMax;
            for (let cx = 0; cx < 2; cx++) {
              const px = cx ? mx[0] : mn[0];
              for (let cy = 0; cy < 2; cy++) {
                const py = cy ? mx[1] : mn[1];
                for (let cz = 0; cz < 2; cz++) {
                  const pz = cz ? mx[2] : mn[2];
                  const wy = wm[1] * px + wm[5] * py + wm[9] * pz + wm[13];
                  if (wy < upwardMinY) upwardMinY = wy;
                  if (wy > upwardMaxY) upwardMaxY = wy;
                }
              }
            }
          }
        }
        const batch = {
          batchId,
          passType: pt,
          materialIndex: first.materialIndex,
          primitiveId: first.primitiveId,
          indexCount: pInfo.indexCount,
          firstIndex: pInfo.firstIndex,
          baseVertex: pInfo.baseVertex,
          visibleOffset: visCursor,
          maxCount,
          upwardMinY,
          upwardMaxY,
        };
        batches.push(batch);
        passBatchArrays[pt].push(batch);
        for (let k = idx; k < end; k++) {
          const objIdx = list[k].objectIdx;
          staticIndicesCpu[visCursor + (k - idx)] = objIdx;
          const mOff = metaCursor * 4;
          cullMetaCpu[mOff]     = objIdx;
          cullMetaCpu[mOff + 1] = batchId;
          cullMetaCpu[mOff + 2] = visCursor;
          cullMetaCpu[mOff + 3] = asset.drawItems[objIdx].castShadow === false ? 0 : 1;
          metaCursor++;
        }
        visCursor += maxCount;
        idx = end;
      }
    }

    const blendStaticOffset = visCursor;
    for (let k = 0; k < blendItems.length; k++) {
      staticIndicesCpu[blendStaticOffset + k] = blendItems[k].objectIdx;
      blendItems[k].blendSlot = k;
    }

    const batchCount = batches.length;
    const indirectResetTemplate = new Int32Array(Math.max(1, batchCount) * 5);
    for (let b = 0; b < batchCount; b++) {
      const bt = batches[b];
      const o = b * 5;
      indirectResetTemplate[o]     = bt.indexCount;
      indirectResetTemplate[o + 1] = 0;
      indirectResetTemplate[o + 2] = bt.firstIndex;
      indirectResetTemplate[o + 3] = bt.baseVertex;
      indirectResetTemplate[o + 4] = 0;
    }

    const cullMetaBuffer = device.createBuffer({ size: cullMetaCpu.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(cullMetaBuffer, 0, cullMetaCpu);

    const staticIndicesBuffer = device.createBuffer({ size: staticIndicesCpu.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(staticIndicesBuffer, 0, staticIndicesCpu);

    const visBufBytes = Math.max(16, Math.max(1, solidItemCount) * 4);
    const mainVisibleBuffer = device.createBuffer({ size: visBufBytes, usage: GPUBufferUsage.STORAGE });
    const planarVisibleBuffer = device.createBuffer({ size: visBufBytes, usage: GPUBufferUsage.STORAGE });

    const indBytes = Math.max(20, Math.max(1, batchCount) * 20);
    const indirectResetBuffer = device.createBuffer({
      size: indBytes,
      usage: GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(indirectResetBuffer, 0, indirectResetTemplate);
    const mainIndirectBuffer = device.createBuffer({
      size: indBytes,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.INDIRECT | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(mainIndirectBuffer, 0, indirectResetTemplate);
    const planarIndirectBuffer = device.createBuffer({
      size: indBytes,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.INDIRECT | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(planarIndirectBuffer, 0, indirectResetTemplate);

    const shadowVisibleBuffers = [0, 1, 2].map(() => device.createBuffer({ size: visBufBytes, usage: GPUBufferUsage.STORAGE }));
    const shadowIndirectBuffers = [0, 1, 2].map(() => {
      const buf = device.createBuffer({ size: indBytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.INDIRECT | GPUBufferUsage.COPY_DST });
      device.queue.writeBuffer(buf, 0, indirectResetTemplate);
      return buf;
    });

    const totalSlots = Math.max(1, batchCount * 3 + blendItems.length);
    const drawCtrlBuffer = device.createBuffer({ size: totalSlots * drawCtrlStride, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const strideU32 = drawCtrlStride / 4;
    const dcCpu = new Uint32Array(totalSlots * strideU32);
    for (let c = 0; c < 3; c++) {
      for (let b = 0; b < batchCount; b++) {
        const slot = c * batchCount + b;
        dcCpu[slot * strideU32]     = batches[b].visibleOffset;
        dcCpu[slot * strideU32 + 1] = c;
      }
    }
    const blendSlotBase = batchCount * 3;
    for (let k = 0; k < blendItems.length; k++) {
      const slot = blendSlotBase + k;
      dcCpu[slot * strideU32]     = blendStaticOffset + k;
      dcCpu[slot * strideU32 + 1] = 0;
    }
    device.queue.writeBuffer(drawCtrlBuffer, 0, dcCpu);

    const cullBG = device.createBindGroup({
      layout: ctx.gltfCullLayout,
      entries: [
        { binding: 0, resource: { buffer: objectBuffer } },
        { binding: 1, resource: { buffer: cullMetaBuffer } },
        { binding: 2, resource: { buffer: mainVisibleBuffer } },
        { binding: 3, resource: { buffer: mainIndirectBuffer } },
        { binding: 4, resource: { buffer: planarVisibleBuffer } },
        { binding: 5, resource: { buffer: planarIndirectBuffer } },
        { binding: 6, resource: { buffer: ctx.gltfPlanarUniformBuf } },
      ],
    });
    const shadowCullBGs = [0, 1, 2].map((c) => device.createBindGroup({
      layout: ctx.gltfShadowCullLayout,
      entries: [
        { binding: 0, resource: { buffer: objectBuffer } },
        { binding: 1, resource: { buffer: cullMetaBuffer } },
        { binding: 2, resource: { buffer: shadowVisibleBuffers[c] } },
        { binding: 3, resource: { buffer: shadowIndirectBuffers[c] } },
        { binding: 4, resource: { buffer: ctx.shadowCullUniformBufs[c] } },
      ],
    }));
    const shadowObjBGs = [0, 1, 2].map((c) => device.createBindGroup({
      layout: ctx.gltfObjOnlyLayout,
      entries: [
        { binding: 0, resource: { buffer: objectBuffer } },
        { binding: 1, resource: { buffer: shadowVisibleBuffers[c] } },
        { binding: 2, resource: { buffer: jointMatricesBuffer } },
        { binding: 3, resource: { buffer: skinVertsBuffer } },
      ],
    }));
    const mainObjBG = device.createBindGroup({
      layout: ctx.gltfObjOnlyLayout,
      entries: [
        { binding: 0, resource: { buffer: objectBuffer } },
        { binding: 1, resource: { buffer: mainVisibleBuffer } },
        { binding: 2, resource: { buffer: jointMatricesBuffer } },
        { binding: 3, resource: { buffer: skinVertsBuffer } },
      ],
    });
    const planarSceneBG = ctx.planarSceneLayout ? device.createBindGroup({
      layout: ctx.planarSceneLayout,
      entries: [
        { binding: 0, resource: { buffer: objectBuffer } },
        { binding: 1, resource: { buffer: ctx.gltfPlanarUniformBuf } },
        { binding: 2, resource: { buffer: planarVisibleBuffer } },
        { binding: 3, resource: { buffer: jointMatricesBuffer } },
        { binding: 4, resource: { buffer: skinVertsBuffer } },
      ],
    }) : null;
    const drawCtrlBG = device.createBindGroup({
      layout: ctx.drawCtrlLayout,
      entries: [{ binding: 0, resource: { buffer: drawCtrlBuffer, offset: 0, size: 16 } }],
    });

    this.gpu = {
      imageTextures,
      materials: gpuMaterials,
      primInfos,
      uberVB,
      uberIB,
      objectBuffer,
      objRaw,
      objF32,
      objU32,
      jointMatricesBuffer,
      skinVertsBuffer,
      cullMetaBuffer,
      staticIndicesBuffer,
      staticIndicesCpu,
      mainVisibleBuffer,
      planarVisibleBuffer,
      mainIndirectBuffer,
      planarIndirectBuffer,
      planarSceneBG,
      shadowVisibleBuffers,
      shadowIndirectBuffers,
      shadowCullBGs,
      shadowObjBGs,
      indirectResetTemplate,
      indirectResetBuffer,
      indBytes,
      drawCtrlBuffer,
      cullBG,
      mainObjBG,
      drawCtrlBG,
      itemCount,
      solidItemCount,
      batchCount,
      blendSlotBase,
      batches,
      opaqueCullBatches,
      opaqueDoubleBatches,
      maskBatches,
      blendItems,
      validTexCount,
      vbBytes,
      ibBytes,
      skinVertBytes,
    };
  }

  rebuildPassBindGroups(shadowArrayView, aoView, whiteView, planarView = null) {
    const ctx = this.manager.ctx;
    const { device } = ctx;
    const g = this.gpu;
    const pView = planarView || ctx.fallbackBlack.view;
    const makeBG = (ao, visBuf) => device.createBindGroup({
      layout: ctx.gltfPbrSceneLayout,
      entries: [
        { binding: 0, resource: { buffer: g.objectBuffer } },
        { binding: 1, resource: shadowArrayView },
        { binding: 2, resource: ctx.shadowSampler },
        { binding: 3, resource: ao },
        { binding: 4, resource: ctx.linearClampSampler },
        { binding: 5, resource: { buffer: visBuf } },
        { binding: 6, resource: { buffer: g.jointMatricesBuffer } },
        { binding: 7, resource: { buffer: g.skinVertsBuffer } },
        { binding: 8, resource: { buffer: ctx.envZonesBuffer } },
        { binding: 9, resource: ctx.envPmremView },
        { binding: 10, resource: pView },
        { binding: 11, resource: { buffer: ctx.gltfPlanarUniformBuf } },
      ],
    });
    this.pbrSceneBGWithAO = makeBG(aoView, g.mainVisibleBuffer);
    this.pbrSceneBGNoAO = makeBG(whiteView, g.mainVisibleBuffer);
    this.blendSceneBGWithAO = makeBG(aoView, g.staticIndicesBuffer);
    this.blendSceneBGNoAO = makeBG(whiteView, g.staticIndicesBuffer);
  }

  setPosition(x, y, z) {
    this.position[0] = x; this.position[1] = y; this.position[2] = z;
    this._transformDirty = true;
    return this;
  }

  setRotationY(rad) {
    this.rotationY = rad;
    this.rotationQuat = null;
    this._transformDirty = true;
    return this;
  }

  setRotationQuat(qx, qy, qz, qw) {
    this.rotationQuat = [qx, qy, qz, qw];
    this._transformDirty = true;
    return this;
  }

  setScale(sx, sy = sx, sz = sx) {
    this.scale[0] = sx; this.scale[1] = sy; this.scale[2] = sz;
    this._transformDirty = true;
    return this;
  }

  setTransform({ position, rotationY, rotationQuat, scale } = {}) {
    if (position) {
      this.position[0] = position[0]; this.position[1] = position[1]; this.position[2] = position[2];
    }
    if (rotationQuat) {
      this.rotationQuat = [rotationQuat[0], rotationQuat[1], rotationQuat[2], rotationQuat[3]];
    } else if (rotationY !== undefined) {
      this.rotationY = rotationY;
      this.rotationQuat = null;
    }
    if (scale !== undefined) {
      if (typeof scale === "number") {
        this.scale[0] = scale; this.scale[1] = scale; this.scale[2] = scale;
      } else {
        this.scale[0] = scale[0]; this.scale[1] = scale[1]; this.scale[2] = scale[2];
      }
    }
    this._transformDirty = true;
    return this;
  }

  setVisible(flag) {
    this.visible = !!flag;
    return this;
  }

  getAnimationInfo() {
    if (!this.animator) return { clips: [], activeIndex: -1, playing: false, time: 0, duration: 0, speed: 1 };
    return {
      clips: this.animator.getClipNames(),
      activeIndex: this.animator.activeIndex,
      playing: this.animator.playing,
      time: this.animator.time,
      duration: this.animator.activeClip ? this.animator.activeClip.duration : 0,
      speed: this.animator.speed,
    };
  }

  selectAnimation(index) {
    if (!this.animator) return;
    this.animator.selectClip(index);
    this.animator.update(0);
    this.syncToGPU(true);
  }

  setAnimationPlaying(flag) {
    if (this.animator) this.animator.setPlaying(flag);
  }

  setAnimationSpeed(speed) {
    if (this.animator) this.animator.setSpeed(speed);
  }

  getWorldBounds() {
    const b = this.asset.bounds;
    const sx = this.scale[0], sy = this.scale[1], sz = this.scale[2];
    const maxS = Math.max(Math.abs(sx), Math.abs(sy), Math.abs(sz));
    return {
      center: [
        this.position[0] + this._localOffset[0] + b.center[0] * sx,
        this.position[1] + this._localOffset[1] + b.center[1] * sy,
        this.position[2] + this._localOffset[2] + b.center[2] * sz,
      ],
      radius: Math.max(0.5, b.radius * maxS),
      minY: this.position[1] + this._localOffset[1] + b.min[1] * sy,
      maxY: this.position[1] + this._localOffset[1] + b.max[1] * sy,
    };
  }

  update(dt) {
    if (this.externalSync) return false;
    let changed = false;
    if (this._transformDirty) {
      const px = this.position[0] + this._localOffset[0];
      const py = this.position[1] + this._localOffset[1];
      const pz = this.position[2] + this._localOffset[2];
      this.sceneGraph.setRootTransform([px, py, pz], this.rotationQuat || this.rotationY, this.scale);
      this._transformDirty = false;
      changed = true;
    }
    if (this.animator && this.animator.update(dt)) {
      changed = true;
    }
    if (changed || this.sceneGraph.dirty) {
      this.sceneGraph.updateWorldMatrices();
      this.sceneGraph.updateSkins();
      this.sceneGraph.dirty = false;
      this.syncToGPU(false);
    }
    return changed;
  }

  syncToGPU(forceRebuildGraph = false) {
    if (forceRebuildGraph || this._transformDirty) {
      const px = this.position[0] + this._localOffset[0];
      const py = this.position[1] + this._localOffset[1];
      const pz = this.position[2] + this._localOffset[2];
      this.sceneGraph.setRootTransform([px, py, pz], this.rotationQuat || this.rotationY, this.scale);
      this._transformDirty = false;
      this.sceneGraph.updateWorldMatrices();
      this.sceneGraph.updateSkins();
      this.sceneGraph.dirty = false;
    }

    const { device } = this.manager.ctx;
    const g = this.gpu;
    const sg = this.sceneGraph;
    const nodes = sg.nodes;
    const objF32 = g.objF32;
    const tmpM = this._tmpObjMat;
    const tmpN = this._tmpNormMat;
    const items = this.asset.drawItems;
    const prims = this.asset.primitives;

    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      const base = i * 40;
      const prim = prims[it.primitiveId];

      if (it.skinIndex >= 0 && sg.skins[it.skinIndex]) {
        const sk = sg.skins[it.skinIndex];
        objF32.set(sg.rootMatrix, base);
        computeNormalMat4(tmpN, sg.rootMatrix);
        objF32.set(tmpN, base + 16);
        const rad = sk.boundsRadius + prim.localRadius * sk.maxJointScale;
        objF32[base + 32] = sk.boundsCenter[0];
        objF32[base + 33] = sk.boundsCenter[1];
        objF32[base + 34] = sk.boundsCenter[2];
        objF32[base + 35] = rad;
        it.worldCenter[0] = sk.boundsCenter[0];
        it.worldCenter[1] = sk.boundsCenter[1];
        it.worldCenter[2] = sk.boundsCenter[2];
        it.worldRadius = rad;
        continue;
      }

      const node = (it.nodeIndex !== undefined && it.nodeIndex >= 0) ? nodes[it.nodeIndex] : null;
      if (!node) continue;
      let wm = node.worldMatrix;
      if (it.instLocalMatrix) {
        mulMat4Flat(tmpM, wm, it.instLocalMatrix);
        wm = tmpM;
      }
      objF32.set(wm, base);
      computeNormalMat4(tmpN, wm);
      objF32.set(tmpN, base + 16);

      const sx = Math.hypot(wm[0], wm[1], wm[2]);
      const sy = Math.hypot(wm[4], wm[5], wm[6]);
      const sz = Math.hypot(wm[8], wm[9], wm[10]);
      const maxScale = Math.max(sx, sy, sz, 1e-4);
      const lc = prim.localCenter;
      const wcx = wm[0] * lc[0] + wm[4] * lc[1] + wm[8]  * lc[2] + wm[12];
      const wcy = wm[1] * lc[0] + wm[5] * lc[1] + wm[9]  * lc[2] + wm[13];
      const wcz = wm[2] * lc[0] + wm[6] * lc[1] + wm[10] * lc[2] + wm[14];
      const wRad = prim.localRadius * maxScale;

      objF32[base + 32] = wcx;
      objF32[base + 33] = wcy;
      objF32[base + 34] = wcz;
      objF32[base + 35] = wRad;
      it.worldCenter[0] = wcx;
      it.worldCenter[1] = wcy;
      it.worldCenter[2] = wcz;
      it.worldRadius = wRad;
    }

    for (let k = 0; k < g.blendItems.length; k++) {
      const rec = g.blendItems[k];
      const it = items[rec.objectIdx];
      rec.cx = it.worldCenter[0];
      rec.cy = it.worldCenter[1];
      rec.cz = it.worldCenter[2];
      rec.radius = it.worldRadius;
    }

    device.queue.writeBuffer(g.objectBuffer, 0, g.objRaw);
    if (sg.totalJoints > 0) {
      device.queue.writeBuffer(g.jointMatricesBuffer, 0, sg.jointMatrices);
    }
  }

  uploadExternalTransforms(hasSkins = false, minItem = 0, maxItem = -1) {
    if (!this.gpu) return;
    const { device } = this.manager.ctx;
    const g = this.gpu;
    if (maxItem < 0) {
      device.queue.writeBuffer(g.objectBuffer, 0, g.objRaw);
    } else if (maxItem >= minItem) {
      const byteOff = minItem * OBJECT_STRIDE_BYTES;
      const byteLen = (maxItem - minItem + 1) * OBJECT_STRIDE_BYTES;
      device.queue.writeBuffer(g.objectBuffer, byteOff, g.objRaw, byteOff, byteLen);
    }
    if (hasSkins && this.sceneGraph && this.sceneGraph.totalJoints > 0) {
      device.queue.writeBuffer(g.jointMatricesBuffer, 0, this.sceneGraph.jointMatrices);
    }
  }

  uploadDirtyTransformRanges(hasSkins, ranges, rangeCount) {
    if (!this.gpu) return;
    const { device } = this.manager.ctx;
    const g = this.gpu;
    for (let r = 0; r < rangeCount; r++) {
      const s = ranges[r * 2];
      const e = ranges[r * 2 + 1];
      if (e >= s) {
        const byteOff = s * OBJECT_STRIDE_BYTES;
        const byteLen = (e - s + 1) * OBJECT_STRIDE_BYTES;
        device.queue.writeBuffer(g.objectBuffer, byteOff, g.objRaw, byteOff, byteLen);
      }
    }
    if (hasSkins && this.sceneGraph && this.sceneGraph.totalJoints > 0) {
      device.queue.writeBuffer(g.jointMatricesBuffer, 0, this.sceneGraph.jointMatrices);
    }
  }

  updateDynamicPrimitiveVertices(primId, vertF32, startVert = 0, vertCount = -1) {
    if (!this.gpu || !vertF32) return;
    const pInfo = this.gpu.primInfos[primId];
    if (!pInfo) return;
    if (vertCount > 0) {
      const byteOffset = (pInfo.baseVertex + startVert) * 64;
      this.manager.ctx.device.queue.writeBuffer(this.gpu.uberVB, byteOffset, vertF32, startVert * 16, vertCount * 16);
    } else {
      const byteOffset = pInfo.baseVertex * 64;
      this.manager.ctx.device.queue.writeBuffer(this.gpu.uberVB, byteOffset, vertF32);
    }
  }

  updateMaterialBaseFactor(matIdx, f0, f1, f2, f3) {
    if (!this.gpu) return;
    const m = this.gpu.materials[matIdx];
    if (!m || !m.uniformBuffer || !m.uData) return;
    const u = m.uData;
    if (u[0] === f0 && u[1] === f1 && u[2] === f2 && u[3] === f3) return;
    u[0] = f0; u[1] = f1; u[2] = f2; u[3] = f3;
    this.manager.ctx.device.queue.writeBuffer(m.uniformBuffer, 0, u, 0, 4);
  }

  dispose() {
    if (!this.gpu) return;
    const g = this.gpu;
    if (g.imageTextures) g.imageTextures.forEach((t) => { if (t && t.tex) t.tex.destroy(); });
    if (g.materials) g.materials.forEach((m) => { if (m.uniformBuffer) m.uniformBuffer.destroy(); });
    [
      g.uberVB, g.uberIB, g.objectBuffer, g.jointMatricesBuffer, g.skinVertsBuffer,
      g.cullMetaBuffer, g.staticIndicesBuffer, g.mainVisibleBuffer, g.planarVisibleBuffer,
      g.indirectResetBuffer, g.mainIndirectBuffer, g.planarIndirectBuffer, g.drawCtrlBuffer,
    ].forEach((b) => { if (b) b.destroy(); });
    if (g.shadowVisibleBuffers) g.shadowVisibleBuffers.forEach((b) => b && b.destroy());
    if (g.shadowIndirectBuffers) g.shadowIndirectBuffers.forEach((b) => b && b.destroy());
    this.gpu = null;
  }
}

export class GLTFAssetManager {
  constructor(ctx) {
    this.ctx = ctx;
    this.samplerCache = new Map();
    this.objects = [];
    this._nextId = 1;
  }

  getSampler(wrapS = "repeat", wrapT = "repeat", magFilter = "linear", minFilter = "linear") {
    const key = `${wrapS}|${wrapT}|${magFilter}|${minFilter}`;
    if (!this.samplerCache.has(key)) {
      this.samplerCache.set(key, this.ctx.device.createSampler({
        addressModeU: wrapS,
        addressModeV: wrapT,
        magFilter,
        minFilter,
        mipmapFilter: "linear",
        maxAnisotropy: minFilter === "linear" ? 8 : 1,
      }));
    }
    return this.samplerCache.get(key);
  }

  uploadImageWithMipmaps(imgObj) {
    if (imgObj && imgObj.gpuTex && imgObj.gpuView) {
      return { tex: imgObj.gpuTex, view: imgObj.gpuView };
    }
    let src = imgObj && (imgObj.source || imgObj.bitmap || imgObj);
    if (src && src.isTexture && src.image) src = src.image;
    if (!src) return null;
    const isExternalSource =
      (typeof HTMLCanvasElement !== "undefined" && src instanceof HTMLCanvasElement) ||
      (typeof HTMLImageElement !== "undefined" && src instanceof HTMLImageElement) ||
      (typeof HTMLVideoElement !== "undefined" && src instanceof HTMLVideoElement) ||
      (typeof ImageBitmap !== "undefined" && src instanceof ImageBitmap) ||
      (typeof ImageData !== "undefined" && src instanceof ImageData) ||
      (typeof OffscreenCanvas !== "undefined" && src instanceof OffscreenCanvas) ||
      (typeof VideoFrame !== "undefined" && src instanceof VideoFrame);
    const isRawPixels =
      !isExternalSource && (
        ArrayBuffer.isView(src) ||
        (typeof src === "object" && src.data && ArrayBuffer.isView(src.data))
      );
    if (!isExternalSource && !isRawPixels) return null;

    const { device, mipPipeline, mipSampler } = this.ctx;
    const w = Math.max(1, (imgObj.width || src.width || src.naturalWidth || 1) | 0);
    const h = Math.max(1, (imgObj.height || src.height || src.naturalHeight || 1) | 0);
    const mipCount = Math.floor(Math.log2(Math.max(w, h))) + 1;

    const tex = device.createTexture({
      size: [w, h, 1],
      mipLevelCount: mipCount,
      format: "rgba8unorm",
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
    });
    if (isRawPixels) {
      const raw = ArrayBuffer.isView(src) ? src : src.data;
      const needed = w * h * 4;
      let bytes;
      if (raw instanceof Uint8Array && raw.byteLength === needed) {
        bytes = raw;
      } else if (raw.byteLength >= needed) {
        bytes = new Uint8Array(raw.buffer, raw.byteOffset, needed);
      } else {
        bytes = new Uint8Array(needed);
        bytes.set(new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength));
      }
      device.queue.writeTexture(
        { texture: tex },
        bytes,
        { bytesPerRow: w * 4, rowsPerImage: h },
        [w, h, 1]
      );
    } else {
      device.queue.copyExternalImageToTexture({ source: src }, { texture: tex }, [w, h]);
    }

    if (mipCount > 1) {
      const encoder = device.createCommandEncoder();
      const mipLayout = mipPipeline.getBindGroupLayout(0);
      for (let mip = 1; mip < mipCount; mip++) {
        const srcView = tex.createView({ dimension: "2d", baseMipLevel: mip - 1, mipLevelCount: 1 });
        const dstView = tex.createView({ dimension: "2d", baseMipLevel: mip, mipLevelCount: 1 });
        const bg = device.createBindGroup({
          layout: mipLayout,
          entries: [
            { binding: 0, resource: srcView },
            { binding: 1, resource: mipSampler },
          ],
        });
        const rpass = encoder.beginRenderPass({
          colorAttachments: [{ view: dstView, loadOp: "clear", storeOp: "store", clearValue: { r: 0, g: 0, b: 0, a: 0 } }],
        });
        rpass.setPipeline(mipPipeline);
        rpass.setBindGroup(0, bg);
        rpass.draw(3);
        rpass.end();
      }
      device.queue.submit([encoder.finish()]);
    }
    return { tex, view: tex.createView() };
  }

  addAsset(asset, options = {}, shadowArrayView = null, aoView = null, whiteView = null, planarView = null) {
    const obj = new GLTFSceneObject(this._nextId++, asset, this, options);
    if (shadowArrayView && aoView && whiteView) {
      obj.rebuildPassBindGroups(shadowArrayView, aoView, whiteView, planarView);
    }
    this.objects.push(obj);
    return obj;
  }

  removeObject(obj) {
    const idx = this.objects.indexOf(obj);
    if (idx >= 0) {
      this.objects.splice(idx, 1);
      obj.dispose();
      return true;
    }
    return false;
  }

  clearAll() {
    for (let i = 0; i < this.objects.length; i++) {
      this.objects[i].dispose();
    }
    this.objects.length = 0;
  }

  rebuildAllPassBindGroups(shadowArrayView, aoView, whiteView, planarView = null) {
    for (let i = 0; i < this.objects.length; i++) {
      this.objects[i].rebuildPassBindGroups(shadowArrayView, aoView, whiteView, planarView);
    }
  }

  updateAll(dt) {
    for (let i = 0; i < this.objects.length; i++) {
      this.objects[i].update(dt);
    }
  }
}
