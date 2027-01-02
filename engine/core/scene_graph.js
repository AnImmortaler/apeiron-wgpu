// APEIRON-WGPU v1.5 通用场景图节点父子层级（SceneGraph）+ glTF 2.0 关键帧与骨骼蒙皮动画系统
// 特性：扁平拓扑序零递归更新、TRS/Matrix 互转、LINEAR/STEP/CUBICSPLINE 插值、最短路径四元数 SLERP、多 Skin 关节矩阵汇总

export function composeTRS(out, t, q, s) {
  const x = q[0], y = q[1], z = q[2], w = q[3];
  const x2 = x + x, y2 = y + y, z2 = z + z;
  const xx = x * x2, xy = x * y2, xz = x * z2;
  const yy = y * y2, yz = y * z2, zz = z * z2;
  const wx = w * x2, wy = w * y2, wz = w * z2;
  const sx = s[0], sy = s[1], sz = s[2];

  out[0]  = (1 - (yy + zz)) * sx;
  out[1]  = (xy + wz) * sx;
  out[2]  = (xz - wy) * sx;
  out[3]  = 0;
  out[4]  = (xy - wz) * sy;
  out[5]  = (1 - (xx + zz)) * sy;
  out[6]  = (yz + wx) * sy;
  out[7]  = 0;
  out[8]  = (xz + wy) * sz;
  out[9]  = (yz - wx) * sz;
  out[10] = (1 - (xx + yy)) * sz;
  out[11] = 0;
  out[12] = t[0];
  out[13] = t[1];
  out[14] = t[2];
  out[15] = 1;
  return out;
}

export function decomposeTRS(m, outT, outQ, outS) {
  outT[0] = m[12];
  outT[1] = m[13];
  outT[2] = m[14];

  let sx = Math.hypot(m[0], m[1], m[2]);
  let sy = Math.hypot(m[4], m[5], m[6]);
  let sz = Math.hypot(m[8], m[9], m[10]);

  const det =
    m[0] * (m[5] * m[10] - m[9] * m[6]) -
    m[4] * (m[1] * m[10] - m[9] * m[2]) +
    m[8] * (m[1] * m[6]  - m[5] * m[2]);
  if (det < 0) sx = -sx;

  outS[0] = sx;
  outS[1] = sy;
  outS[2] = sz;

  const isx = Math.abs(sx) > 1e-8 ? 1 / sx : 0;
  const isy = Math.abs(sy) > 1e-8 ? 1 / sy : 0;
  const isz = Math.abs(sz) > 1e-8 ? 1 / sz : 0;

  const r00 = m[0] * isx, r10 = m[1] * isx, r20 = m[2] * isx;
  const r01 = m[4] * isy, r11 = m[5] * isy, r21 = m[6] * isy;
  const r02 = m[8] * isz, r12 = m[9] * isz, r22 = m[10] * isz;

  const trace = r00 + r11 + r22;
  let qx, qy, qz, qw;
  if (trace > 0) {
    const s = 0.5 / Math.sqrt(trace + 1.0);
    qw = 0.25 / s;
    qx = (r21 - r12) * s;
    qy = (r02 - r20) * s;
    qz = (r10 - r01) * s;
  } else if (r00 > r11 && r00 > r22) {
    const s = 2.0 * Math.sqrt(Math.max(1e-8, 1.0 + r00 - r11 - r22));
    qw = (r21 - r12) / s;
    qx = 0.25 * s;
    qy = (r01 + r10) / s;
    qz = (r02 + r20) / s;
  } else if (r11 > r22) {
    const s = 2.0 * Math.sqrt(Math.max(1e-8, 1.0 + r11 - r00 - r22));
    qw = (r02 - r20) / s;
    qx = (r01 + r10) / s;
    qy = 0.25 * s;
    qz = (r12 + r21) / s;
  } else {
    const s = 2.0 * Math.sqrt(Math.max(1e-8, 1.0 + r22 - r00 - r11));
    qw = (r10 - r01) / s;
    qx = (r02 + r20) / s;
    qy = (r12 + r21) / s;
    qz = 0.25 * s;
  }
  const qLen = Math.hypot(qx, qy, qz, qw) || 1;
  outQ[0] = qx / qLen;
  outQ[1] = qy / qLen;
  outQ[2] = qz / qLen;
  outQ[3] = qw / qLen;
}

export function mulMat4Flat(out, a, b) {
  const a00 = a[0], a01 = a[1], a02 = a[2], a03 = a[3];
  const a10 = a[4], a11 = a[5], a12 = a[6], a13 = a[7];
  const a20 = a[8], a21 = a[9], a22 = a[10], a23 = a[11];
  const a30 = a[12], a31 = a[13], a32 = a[14], a33 = a[15];

  for (let i = 0; i < 4; i++) {
    const o = i * 4;
    const b0 = b[o], b1 = b[o + 1], b2 = b[o + 2], b3 = b[o + 3];
    out[o]     = a00 * b0 + a10 * b1 + a20 * b2 + a30 * b3;
    out[o + 1] = a01 * b0 + a11 * b1 + a21 * b2 + a31 * b3;
    out[o + 2] = a02 * b0 + a12 * b1 + a22 * b2 + a32 * b3;
    out[o + 3] = a03 * b0 + a13 * b1 + a23 * b2 + a33 * b3;
  }
  return out;
}

export function slerpQuat(out, ax, ay, az, aw, bx, by, bz, bw, t) {
  let dot = ax * bx + ay * by + az * bz + aw * bw;
  if (dot < 0) {
    dot = -dot;
    bx = -bx; by = -by; bz = -bz; bw = -bw;
  }
  let s0, s1;
  if (dot > 0.9995) {
    s0 = 1.0 - t;
    s1 = t;
  } else {
    const omega = Math.acos(Math.min(1.0, dot));
    const sinOmega = Math.sin(omega);
    s0 = Math.sin((1.0 - t) * omega) / sinOmega;
    s1 = Math.sin(t * omega) / sinOmega;
  }
  const rx = ax * s0 + bx * s1;
  const ry = ay * s0 + by * s1;
  const rz = az * s0 + bz * s1;
  const rw = aw * s0 + bw * s1;
  const inv = 1.0 / (Math.hypot(rx, ry, rz, rw) || 1.0);
  out[0] = rx * inv;
  out[1] = ry * inv;
  out[2] = rz * inv;
  out[3] = rw * inv;
  return out;
}

function mulMat4ToOffset(outArr, outOff, a, b, bOff) {
  const a00 = a[0], a01 = a[1], a02 = a[2], a03 = a[3];
  const a10 = a[4], a11 = a[5], a12 = a[6], a13 = a[7];
  const a20 = a[8], a21 = a[9], a22 = a[10], a23 = a[11];
  const a30 = a[12], a31 = a[13], a32 = a[14], a33 = a[15];

  for (let i = 0; i < 4; i++) {
    const bo = bOff + i * 4;
    const oo = outOff + i * 4;
    const b0 = b[bo], b1 = b[bo + 1], b2 = b[bo + 2], b3 = b[bo + 3];
    outArr[oo]     = a00 * b0 + a10 * b1 + a20 * b2 + a30 * b3;
    outArr[oo + 1] = a01 * b0 + a11 * b1 + a21 * b2 + a31 * b3;
    outArr[oo + 2] = a02 * b0 + a12 * b1 + a22 * b2 + a32 * b3;
    outArr[oo + 3] = a03 * b0 + a13 * b1 + a23 * b2 + a33 * b3;
  }
}

export class SceneGraph {
  constructor(asset = null) {
    this.nodes = [];
    this.nodeByName = new Map();
    this.roots = [];
    this.topoOrder = new Int32Array(0);
    this.skins = [];
    this.totalJoints = 0;
    this.jointMatrices = new Float32Array(16);
    this.jointMatrices[0] = 1; this.jointMatrices[5] = 1; this.jointMatrices[10] = 1; this.jointMatrices[15] = 1;
    this.rootMatrix = new Float32Array(16);
    this.rootMatrix[0] = 1; this.rootMatrix[5] = 1; this.rootMatrix[10] = 1; this.rootMatrix[15] = 1;
    this.hasRootTransform = false;
    this._tmpRootT = new Float32Array(3);
    this._tmpRootQ = new Float32Array([0, 0, 0, 1]);
    this._tmpRootS = new Float32Array([1, 1, 1]);
    this.dirty = true;

    if (asset) {
      this._buildFromAsset(asset);
    }
  }

  _buildFromAsset(asset) {
    const srcNodes = asset.nodes || [];
    const nCount = srcNodes.length;
    this.nodes = new Array(nCount);

    for (let i = 0; i < nCount; i++) {
      const sn = srcNodes[i];
      const t = new Float32Array(3);
      const r = new Float32Array([0, 0, 0, 1]);
      const s = new Float32Array([1, 1, 1]);
      const localMatrix = new Float32Array(16);
      const worldMatrix = new Float32Array(16);
      localMatrix[0] = localMatrix[5] = localMatrix[10] = localMatrix[15] = 1;
      worldMatrix[0] = worldMatrix[5] = worldMatrix[10] = worldMatrix[15] = 1;

      if (sn.matrix) {
        localMatrix.set(sn.matrix);
        decomposeTRS(localMatrix, t, r, s);
      } else {
        if (sn.translation) t.set(sn.translation);
        if (sn.rotation) r.set(sn.rotation);
        if (sn.scale) s.set(sn.scale);
        composeTRS(localMatrix, t, r, s);
      }

      const node = {
        index: i,
        name: sn.name || `node_${i}`,
        parent: sn.parent !== undefined ? sn.parent : -1,
        children: sn.children ? sn.children.slice() : [],
        translation: t,
        rotation: r,
        scale: s,
        baseT: new Float32Array(t),
        baseR: new Float32Array(r),
        baseS: new Float32Array(s),
        hasStaticMatrix: !!sn.matrix,
        trsTouched: false,
        localMatrix,
        worldMatrix,
        skin: sn.skin !== undefined ? sn.skin : -1,
      };
      this.nodes[i] = node;
      if (sn.name) this.nodeByName.set(sn.name, node);
    }

    for (let i = 0; i < nCount; i++) {
      const ch = this.nodes[i].children;
      for (let k = 0; k < ch.length; k++) {
        const ci = ch[k];
        if (this.nodes[ci]) this.nodes[ci].parent = i;
      }
    }

    this.roots = (asset.roots && asset.roots.length > 0)
      ? asset.roots.slice()
      : this.nodes.filter((n) => n.parent < 0).map((n) => n.index);

    const visited = new Uint8Array(nCount);
    const order = [];
    const dfs = (idx) => {
      if (idx < 0 || idx >= nCount || visited[idx]) return;
      visited[idx] = 1;
      order.push(idx);
      const ch = this.nodes[idx].children;
      for (let k = 0; k < ch.length; k++) dfs(ch[k]);
    };
    for (let i = 0; i < this.roots.length; i++) dfs(this.roots[i]);
    for (let i = 0; i < nCount; i++) if (!visited[i]) dfs(i);
    this.topoOrder = Int32Array.from(order);

    const srcSkins = asset.skins || [];
    let jointCursor = 0;
    this.skins = srcSkins.map((sk, idx) => {
      const jointCount = sk.joints.length;
      const jointOffset = jointCursor;
      jointCursor += jointCount;
      return {
        index: idx,
        name: sk.name || `skin_${idx}`,
        joints: Int32Array.from(sk.joints),
        inverseBindMatrices: sk.inverseBindMatrices,
        jointOffset,
        jointCount,
        boundsCenter: [0, 0, 0],
        boundsRadius: 1.0,
        maxJointScale: 1.0,
      };
    });

    this.totalJoints = jointCursor;
    this.jointMatrices = new Float32Array(Math.max(1, jointCursor) * 16);
    if (jointCursor === 0) {
      this.jointMatrices[0] = 1; this.jointMatrices[5] = 1;
      this.jointMatrices[10] = 1; this.jointMatrices[15] = 1;
    }

    this.updateWorldMatrices();
    this.updateSkins();
    this.dirty = false;
  }

  findNode(name) {
    return this.nodeByName.get(name) || null;
  }

  setNodeTRS(nodeIndex, translation, rotation, scale) {
    const n = this.nodes[nodeIndex];
    if (!n) return;
    if (translation) n.translation.set(translation);
    if (rotation) n.rotation.set(rotation);
    if (scale) n.scale.set(scale);
    n.trsTouched = true;
    this.dirty = true;
  }

  resetPose() {
    for (let i = 0; i < this.nodes.length; i++) {
      const n = this.nodes[i];
      n.translation.set(n.baseT);
      n.rotation.set(n.baseR);
      n.scale.set(n.baseS);
      n.trsTouched = true;
    }
    this.dirty = true;
  }

  setRootMatrix(mat16) {
    this.rootMatrix.set(mat16);
    this.hasRootTransform = true;
    this.dirty = true;
  }

  setRootTransform(position = [0, 0, 0], rotation = 0, scale = 1) {
    const t = this._tmpRootT;
    const q = this._tmpRootQ;
    const s = this._tmpRootS;
    t[0] = position[0] || 0;
    t[1] = position[1] || 0;
    t[2] = position[2] || 0;
    if (typeof rotation === "number") {
      const h = rotation * 0.5;
      q[0] = 0; q[1] = Math.sin(h); q[2] = 0; q[3] = Math.cos(h);
    } else if (rotation && rotation.length >= 4) {
      q[0] = rotation[0]; q[1] = rotation[1]; q[2] = rotation[2]; q[3] = rotation[3];
    } else {
      q[0] = 0; q[1] = 0; q[2] = 0; q[3] = 1;
    }
    if (typeof scale === "number") {
      s[0] = scale; s[1] = scale; s[2] = scale;
    } else if (scale && scale.length >= 3) {
      s[0] = scale[0]; s[1] = scale[1]; s[2] = scale[2];
    } else {
      s[0] = 1; s[1] = 1; s[2] = 1;
    }
    composeTRS(this.rootMatrix, t, q, s);
    this.hasRootTransform = true;
    this.dirty = true;
  }

  updateWorldMatrices() {
    const nodes = this.nodes;
    const order = this.topoOrder;
    const hasRoot = this.hasRootTransform;
    const rootM = this.rootMatrix;
    for (let i = 0; i < order.length; i++) {
      const n = nodes[order[i]];
      if (!n.hasStaticMatrix || n.trsTouched) {
        composeTRS(n.localMatrix, n.translation, n.rotation, n.scale);
      }
      if (n.parent >= 0) {
        mulMat4Flat(n.worldMatrix, nodes[n.parent].worldMatrix, n.localMatrix);
      } else if (hasRoot) {
        mulMat4Flat(n.worldMatrix, rootM, n.localMatrix);
      } else {
        n.worldMatrix.set(n.localMatrix);
      }
    }
  }

  updateSkins() {
    if (this.skins.length === 0) return;
    const nodes = this.nodes;
    const jm = this.jointMatrices;

    for (let s = 0; s < this.skins.length; s++) {
      const skin = this.skins[s];
      const joints = skin.joints;
      const ibms = skin.inverseBindMatrices;
      const baseJ = skin.jointOffset;

      let minX = Infinity, minY = Infinity, minZ = Infinity;
      let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
      let maxSc = 0.001;

      for (let j = 0; j < joints.length; j++) {
        const jNode = nodes[joints[j]];
        if (!jNode) continue;
        const wm = jNode.worldMatrix;
        mulMat4ToOffset(jm, (baseJ + j) * 16, wm, ibms, j * 16);

        const x = wm[12], y = wm[13], z = wm[14];
        if (x < minX) minX = x; if (y < minY) minY = y; if (z < minZ) minZ = z;
        if (x > maxX) maxX = x; if (y > maxY) maxY = y; if (z > maxZ) maxZ = z;

        const sx = Math.hypot(wm[0], wm[1], wm[2]);
        const sy = Math.hypot(wm[4], wm[5], wm[6]);
        const sz = Math.hypot(wm[8], wm[9], wm[10]);
        const sc = Math.max(sx, sy, sz);
        if (sc > maxSc) maxSc = sc;
      }

      if (isFinite(minX)) {
        const cx = (minX + maxX) * 0.5;
        const cy = (minY + maxY) * 0.5;
        const cz = (minZ + maxZ) * 0.5;
        skin.boundsCenter[0] = cx;
        skin.boundsCenter[1] = cy;
        skin.boundsCenter[2] = cz;
        skin.boundsRadius = Math.hypot(maxX - cx, maxY - cy, maxZ - cz);
        skin.maxJointScale = maxSc;
      }
    }
  }
}

function findKeyframeInterval(times, t) {
  const n = times.length;
  if (n <= 1 || t <= times[0]) return 0;
  if (t >= times[n - 1]) return n - 1;
  let lo = 0, hi = n - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (times[mid] <= t) lo = mid;
    else hi = mid;
  }
  return lo;
}

export class AnimationPlayer {
  constructor(sceneGraph, animations = []) {
    this.sceneGraph = sceneGraph;
    this.clips = animations || [];
    this.clipIndex = this.clips.length > 0 ? 0 : -1;
    this.time = 0;
    this.speed = 1.0;
    this.loop = true;
    this.playing = this.clips.length > 0;
    this._needsEval = this.clips.length > 0;
  }

  get activeClip() {
    return this.clipIndex >= 0 && this.clipIndex < this.clips.length ? this.clips[this.clipIndex] : null;
  }

  get activeIndex() {
    return this.clipIndex;
  }

  getClipNames() {
    return this.clips.map((c, i) => (c && c.name) ? c.name : `Animation_${i}`);
  }

  setPlaying(flag) {
    this.playing = !!flag;
    if (this.playing) this._needsEval = true;
  }

  setSpeed(speed) {
    this.speed = Number.isFinite(speed) ? speed : 1.0;
  }

  selectClip(index, resetTime = true) {
    if (index < 0 || index >= this.clips.length) {
      this.clipIndex = -1;
      this.sceneGraph.resetPose();
      this.sceneGraph.updateWorldMatrices();
      this.sceneGraph.updateSkins();
      this.sceneGraph.dirty = true;
      return;
    }
    this.clipIndex = index;
    if (resetTime) this.time = 0;
    this.sceneGraph.resetPose();
    this._needsEval = true;
  }

  seek(timeSec) {
    const clip = this.activeClip;
    if (!clip) return;
    const dur = Math.max(1e-5, clip.duration);
    this.time = Math.max(0, Math.min(dur, timeSec));
    this._needsEval = true;
  }

  update(dt) {
    const clip = this.activeClip;
    if (!clip) {
      if (this.sceneGraph.dirty) {
        this.sceneGraph.updateWorldMatrices();
        this.sceneGraph.updateSkins();
        return true;
      }
      return false;
    }

    if (!this.playing && !this._needsEval && !this.sceneGraph.dirty) {
      return false;
    }

    const dur = clip.duration;
    if (this.playing && dur > 1e-5) {
      this.time += dt * this.speed;
      if (this.loop) {
        this.time = ((this.time % dur) + dur) % dur;
      } else {
        if (this.time >= dur) { this.time = dur; this.playing = false; }
        if (this.time < 0) { this.time = 0; this.playing = false; }
      }
    }

    this._evaluateClip(clip, this.time);
    this.sceneGraph.updateWorldMatrices();
    this.sceneGraph.updateSkins();
    this.sceneGraph.dirty = true;
    this._needsEval = false;
    return true;
  }

  _evaluateClip(clip, t) {
    const nodes = this.sceneGraph.nodes;
    const channels = clip.channels;
    const samplers = clip.samplers;

    for (let c = 0; c < channels.length; c++) {
      const ch = channels[c];
      const node = nodes[ch.nodeIndex];
      if (!node) continue;
      const samp = samplers[ch.samplerIndex];
      if (!samp || samp.input.length === 0) continue;

      const times = samp.input;
      const vals = samp.output;
      const interp = samp.interpolation;
      const isRot = ch.path === "rotation";
      const stride = isRot ? 4 : 3;
      const target = isRot ? node.rotation : (ch.path === "translation" ? node.translation : node.scale);
      node.trsTouched = true;

      const lastIdx = times.length - 1;
      if (times.length === 1 || t <= times[0]) {
        const off = interp === "CUBICSPLINE" ? stride : 0;
        for (let k = 0; k < stride; k++) target[k] = vals[off + k];
        if (isRot) {
          const inv = 1.0 / (Math.hypot(target[0], target[1], target[2], target[3]) || 1.0);
          target[0] *= inv; target[1] *= inv; target[2] *= inv; target[3] *= inv;
        }
        continue;
      }
      if (t >= times[lastIdx]) {
        const off = interp === "CUBICSPLINE" ? (lastIdx * 3 + 1) * stride : lastIdx * stride;
        for (let k = 0; k < stride; k++) target[k] = vals[off + k];
        if (isRot) {
          const inv = 1.0 / (Math.hypot(target[0], target[1], target[2], target[3]) || 1.0);
          target[0] *= inv; target[1] *= inv; target[2] *= inv; target[3] *= inv;
        }
        continue;
      }

      const i0 = findKeyframeInterval(times, t);
      const i1 = Math.min(i0 + 1, lastIdx);
      const t0 = times[i0], t1 = times[i1];
      const deltaT = Math.max(1e-6, t1 - t0);
      const u = Math.max(0, Math.min(1, (t - t0) / deltaT));

      if (interp === "STEP") {
        const off = i0 * stride;
        for (let k = 0; k < stride; k++) target[k] = vals[off + k];
      } else if (interp === "CUBICSPLINE") {
        const u2 = u * u;
        const u3 = u2 * u;
        const h00 = 2 * u3 - 3 * u2 + 1;
        const h10 = (u3 - 2 * u2 + u) * deltaT;
        const h01 = -2 * u3 + 3 * u2;
        const h11 = (u3 - u2) * deltaT;

        const v0Off = (i0 * 3 + 1) * stride;
        const b0Off = (i0 * 3 + 2) * stride;
        const a1Off = (i1 * 3 + 0) * stride;
        const v1Off = (i1 * 3 + 1) * stride;
        for (let k = 0; k < stride; k++) {
          target[k] = h00 * vals[v0Off + k] + h10 * vals[b0Off + k] + h01 * vals[v1Off + k] + h11 * vals[a1Off + k];
        }
        if (isRot) {
          const inv = 1.0 / (Math.hypot(target[0], target[1], target[2], target[3]) || 1.0);
          target[0] *= inv; target[1] *= inv; target[2] *= inv; target[3] *= inv;
        }
      } else {
        const o0 = i0 * stride;
        const o1 = i1 * stride;
        if (isRot) {
          slerpQuat(target, vals[o0], vals[o0 + 1], vals[o0 + 2], vals[o0 + 3], vals[o1], vals[o1 + 1], vals[o1 + 2], vals[o1 + 3], u);
        } else {
          const invU = 1.0 - u;
          target[0] = vals[o0] * invU + vals[o1] * u;
          target[1] = vals[o0 + 1] * invU + vals[o1 + 1] * u;
          target[2] = vals[o0 + 2] * invU + vals[o1 + 2] * u;
        }
      }
    }
  }
}
