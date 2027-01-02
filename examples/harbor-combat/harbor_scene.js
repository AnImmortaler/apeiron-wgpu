// APEIRON-WGPU v0.0.1 高密度商业雨港终端场景（100% 零外部资产程序化生成）
// 包含：主作业码头 + 远岸集装箱码头 + 2 座巨型岸桥起重机 + 闸口岗亭 + 安保围栏 + 全套工业道具 + 80+ 喷字污渍贴花 + FPS 碰撞体
import { createProceduralAsset, createPlane } from "../../engine/index.js";
import { appendBeveledBox, buildBeveledBlockMesh, buildShippingContainerMesh, buildJerseyBarrierMesh, buildMooringBollardMesh, buildIndustrialBarrelMesh, buildSteelGantryMesh, buildLightMastMesh, buildPalletStackMesh, buildLampEmitterMesh } from "./bevel_geo.js";
import { buildQuayCraneMesh, buildGatehouseMesh, buildPerimeterFenceMesh, buildIbcToteMesh, buildCableReelMesh, buildTireStackMesh, buildWoodCrateMesh, buildTrafficConeMesh } from "./harbor_props.js";
import {
  buildTacticalRifleMesh, buildTacticalRifleAccentMesh, buildTacticalRifleBoltMesh, buildTacticalRifleMagMesh,
  buildTacticalRifleRightArmMesh, buildTacticalRifleLeftArmMesh, buildTacticalRifleLeftHandMesh,
  buildTacticalRifleStencilMesh, buildTacticalRifleGlassMesh, buildTacticalRifleGlowMesh, buildShellCasingMesh,
  buildPatrolDroneMesh, buildPatrolDroneDetailMesh, buildPatrolDroneRotorMesh,
  buildRobodogMesh, buildRobodogAccentMesh, buildRobodogTurretMesh, buildRobodogLegMesh,
  buildJammerBeaconMesh, buildJammerBeaconAccentMesh, buildJammerBeaconRingMesh,
  buildHeavyMechPelvisMesh, buildHeavyMechTorsoMesh, buildHeavyMechAccentMesh, buildHeavyMechCannonMesh,
  buildHeavyMechThighMesh, buildHeavyMechShinMesh, buildHeavyMechFootMesh,
  buildHeavyMechPistonMesh, buildHeavyMechGlassMesh,
  buildPlasmaBoltMesh,
} from "./combat_props.js";
import {
  INDUSTRIAL_MATERIAL_LAYERS as MAT,
  DECAL_LAYERS as DEC,
  createHarborDecalCanvases,
  createWeaponStencilCanvas,
  createHoloReticleCanvas,
  createMechVisorCanvas,
} from "./harbor_pbr_baker.js";

function srgbToLin(v) {
  return Math.pow(Math.max(0, Math.min(1, v)), 2.2);
}

export function packInstanceTint(r, g, b) {
  const ir = Math.max(0, Math.min(255, Math.round(srgbToLin(r) * 255)));
  const ig = Math.max(0, Math.min(255, Math.round(srgbToLin(g) * 255)));
  const ib = Math.max(0, Math.min(255, Math.round(srgbToLin(b) * 255)));
  return (0x01000000 | (ib << 16) | (ig << 8) | ir) >>> 0;
}

function createDecalQuadMesh() {
  return {
    name: "decal_quad",
    vertices: new Float32Array([
      -0.5, -0.5, 0.0,  0, 0, 1,  0, 1,
       0.5, -0.5, 0.0,  0, 0, 1,  1, 1,
       0.5,  0.5, 0.0,  0, 0, 1,  1, 0,
      -0.5,  0.5, 0.0,  0, 0, 1,  0, 0,
    ]),
    indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
  };
}

function withOpaqueVertexAlpha(mesh) {
  if (!mesh.colors) return mesh;
  const c = new Float32Array(mesh.colors);
  for (let i = 3; i < c.length; i += 4) c[i] = 1.0;
  return { ...mesh, colors: c };
}

function withWhiteVertexColor(mesh) {
  if (!mesh.colors) return mesh;
  const c = new Float32Array(mesh.colors.length);
  c.fill(1.0);
  return { ...mesh, colors: c };
}

function withBakedVertexAO(mesh) {
  if (!mesh.colors) return mesh;
  const c = new Float32Array(mesh.colors.length);
  for (let i = 0; i < mesh.colors.length; i += 4) {
    const vAo = Math.max(0.16, Math.min(1.0, mesh.colors[i + 3]));
    const aoMul = 0.78 + 0.22 * vAo;
    c[i]     = srgbToLin(mesh.colors[i]) * aoMul;
    c[i + 1] = srgbToLin(mesh.colors[i + 1]) * aoMul;
    c[i + 2] = srgbToLin(mesh.colors[i + 2]) * aoMul;
    c[i + 3] = 1.0;
  }
  return { ...mesh, colors: c };
}

export function createIndustrialYardScene(pbrBank) {
  const rawMeshes = [];
  const regMesh = (m) => { const id = rawMeshes.length; rawMeshes.push(withBakedVertexAO(m)); return id; };

  const M_BLOCK     = regMesh(buildBeveledBlockMesh());       // 0
  const M_CONTAINER = regMesh(buildShippingContainerMesh());  // 1
  const M_BARRIER   = regMesh(buildJerseyBarrierMesh());      // 2
  const M_BOLLARD   = regMesh(buildMooringBollardMesh());     // 3
  const M_BARREL    = regMesh(buildIndustrialBarrelMesh());   // 4
  const M_GANTRY    = regMesh(buildSteelGantryMesh());        // 5
  const M_MAST      = regMesh(buildLightMastMesh());          // 6
  const M_PALLET    = regMesh(buildPalletStackMesh());        // 7
  const M_LAMP      = regMesh(buildLampEmitterMesh());        // 8
  const M_CRANE     = regMesh(buildQuayCraneMesh());          // 9
  const M_GATEHOUSE = regMesh(buildGatehouseMesh());          // 10
  const M_FENCE     = regMesh(buildPerimeterFenceMesh());     // 11
  const M_IBC       = regMesh(buildIbcToteMesh());            // 12
  const M_REEL      = regMesh(buildCableReelMesh());          // 13
  const M_TIRES     = regMesh(buildTireStackMesh());          // 14
  const M_CRATE     = regMesh(buildWoodCrateMesh());          // 15
  const M_CONE      = regMesh(buildTrafficConeMesh());        // 16
  const M_RIFLE         = regMesh(buildTacticalRifleMesh());
  const M_RIFLE_ACC     = regMesh(buildTacticalRifleAccentMesh());
  const M_RIFLE_BOLT    = regMesh(buildTacticalRifleBoltMesh());
  const M_RIFLE_MAG     = regMesh(buildTacticalRifleMagMesh());
  const M_RIFLE_RHAND   = regMesh(buildTacticalRifleRightArmMesh());
  const M_RIFLE_LARM    = regMesh(buildTacticalRifleLeftArmMesh());
  const M_RIFLE_LHAND   = regMesh(buildTacticalRifleLeftHandMesh());
  const M_RIFLE_STENCIL = regMesh(withOpaqueVertexAlpha(buildTacticalRifleStencilMesh()));
  const M_RIFLE_GLASS   = regMesh(withWhiteVertexColor(buildTacticalRifleGlassMesh()));
  const M_RIFLE_GLOW    = regMesh(withOpaqueVertexAlpha(buildTacticalRifleGlowMesh()));
  const M_CASING        = regMesh(buildShellCasingMesh());
  const M_JAMMER        = regMesh(buildJammerBeaconMesh());
  const M_JAMMER_ACC    = regMesh(buildJammerBeaconAccentMesh());
  const M_JAMMER_RING   = regMesh(buildJammerBeaconRingMesh());
  const M_DRONE         = regMesh(buildPatrolDroneMesh());
  const M_DRONE_DETAIL  = regMesh(buildPatrolDroneDetailMesh());
  const M_DRONE_ROTOR   = regMesh(buildPatrolDroneRotorMesh());
  const M_ROBODOG       = regMesh(buildRobodogMesh());
  const M_ROBODOG_ACC   = regMesh(buildRobodogAccentMesh());
  const M_ROBODOG_TUR   = regMesh(buildRobodogTurretMesh());
  const M_ROBODOG_LEG   = regMesh(buildRobodogLegMesh());
  const M_MECH_PELVIS   = regMesh(buildHeavyMechPelvisMesh());
  const M_MECH_TORSO    = regMesh(buildHeavyMechTorsoMesh());
  const M_MECH_ACC      = regMesh(buildHeavyMechAccentMesh());
  const M_MECH_CANNON   = regMesh(buildHeavyMechCannonMesh());
  const M_MECH_THIGH    = regMesh(buildHeavyMechThighMesh());
  const M_MECH_SHIN     = regMesh(buildHeavyMechShinMesh());
  const M_MECH_FOOT     = regMesh(buildHeavyMechFootMesh());
  const M_MECH_PISTON   = regMesh(buildHeavyMechPistonMesh());
  const M_MECH_GLASS    = regMesh(withWhiteVertexColor(buildHeavyMechGlassMesh()));
  const M_BOLT          = regMesh(buildPlasmaBoltMesh());

  const items = [];
  const lights = [];
  const decals = [];
  const colliders = [];
  const surfaceZones = [];

  const add = ({
    meshId, matLayer, x, y, z, rotY = 0, sx = 1, sy = 1, sz = 1,
    tint = [1, 1, 1], uvScale = 1.0, triplanar = false, noWeather = false, viewmodel = false,
    emissive = 0.0, wetBoost = 0.25, roughBias = 0.0, metalBias = 0.0
  }) => {
    items.push({
      meshId, matLayer, x, y, z, rotY, sx, sy, sz,
      tint, uvScale, triplanar, noWeather, viewmodel,
      emissive, wetBoost, roughBias, metalBias,
    });
  };

  const addCollider = (cx, cz, hx, hz, minY, maxY, rotY = 0) => {
    colliders.push({
      cx, cz, hx, hz, minY, maxY,
      cosR: Math.cos(rotY),
      sinR: Math.sin(rotY),
    });
  };

  const addDecal = ({ x, y, z, rotY = 0, rotX = 0, w = 1.4, h = 1.4, layer = 0, tint = [1, 1, 1], opacity = 0.92 }) => {
    decals.push({ x, y, z, rotY, rotX, w, h, layer, tint, opacity });
  };

  const addContainerDecal = (c, face, lx, ly, w, h, layer, opacity = 0.90, tint = [1, 1, 1]) => {
    const ca = Math.cos(c.rot), sa = Math.sin(c.rot);
    let ox = lx, oz = 0, drot = c.rot;
    if (face === "+z") {
      oz = 1.19; drot = c.rot;
    } else if (face === "-z") {
      oz = -1.19; drot = c.rot + Math.PI;
    } else if (face === "+x") {
      ox = 2.94; oz = lx; drot = c.rot + Math.PI * 0.5;
    } else {
      ox = -2.94; oz = lx; drot = c.rot - Math.PI * 0.5;
    }
    const wx = c.x + ca * ox + sa * oz;
    const wz = c.z - sa * ox + ca * oz;
    addDecal({ x: wx, y: c.y + ly, z: wz, rotY: drot, rotX: 0, w, h, layer, tint, opacity });
  };

  // 战术工业 级盐蚀北海写实低饱和工业配色表（彻底压制玩具鲜艳感！）
  const C_BLUE   = [0.15, 0.24, 0.33];  // 盐蚀深海蓝灰
  const C_RUST   = [0.38, 0.17, 0.13];  // 氧化锈铁暗红
  const C_SLATE  = [0.26, 0.29, 0.32];  // 冷岩钢灰
  const C_OCHRE  = [0.48, 0.35, 0.16];  // 风化芥末土黄
  const C_OLIVE  = [0.19, 0.24, 0.19];  // 潮湿深军绿
  const C_CRANE  = [0.48, 0.20, 0.14];  // 海雾洗褪港务暗红岸桥
  const C_CRANE2 = [0.18, 0.27, 0.35];  // 远岸深海灰蓝岸桥
  const C_ORANGE = [0.60, 0.24, 0.08];  // 沾泥褪色警示交通锥
  const C_RUBBER = [0.10, 0.11, 0.12];  // 深黑橡胶
  const C_TOTE   = [0.58, 0.60, 0.59];  // 蒙尘工业灰白 IBC 罐

  // ---------------- 1. 主码头混凝土承台 + 湿润雨洼沥青 + 远岸大港堤岸 ----------------
  const deckY = 2.6;
  add({
    meshId: M_BLOCK, matLayer: MAT.CONCRETE,
    x: 0, y: -0.6, z: 0, sx: 60, sy: 6.2, sz: 44,
    tint: [0.84, 0.86, 0.88], uvScale: 0.72, triplanar: true, wetBoost: 0.95,
  });
  add({
    meshId: M_BLOCK, matLayer: MAT.ASPHALT_WET,
    x: 0, y: deckY - 0.06, z: 0, sx: 57.5, sy: 0.24, sz: 41.5,
    tint: [0.95, 0.97, 1.0], uvScale: 0.44, triplanar: true, wetBoost: 0.35,
  });
  // 临海安全黑黄警示沿边
  add({
    meshId: M_BLOCK, matLayer: MAT.HAZARD_STRIPE,
    x: 0, y: deckY + 0.02, z: 21.3, sx: 58.4, sy: 0.22, sz: 0.65,
    tint: [1.0, 0.96, 0.92], uvScale: 2.2, triplanar: true,
  });
  add({
    meshId: M_BLOCK, matLayer: MAT.HAZARD_STRIPE,
    x: 29.3, y: deckY + 0.02, z: 0, sx: 0.65, sy: 0.22, sz: 42.4,
    tint: [1.0, 0.96, 0.92], uvScale: 2.2, triplanar: true,
  });

  // 中央花纹钢板维修检修通道（登记为金属脚步声区！）
  add({
    meshId: M_BLOCK, matLayer: MAT.DIAMOND_PLATE,
    x: -1.5, y: deckY + 0.08, z: 5.0, sx: 18.0, sy: 0.14, sz: 3.6,
    tint: [0.95, 0.98, 1.0], uvScale: 1.8, triplanar: true,
  });
  surfaceZones.push({ minX: -10.5, maxX: 7.5, minZ: 3.2, maxZ: 6.8, type: "steel" });

  // 远岸 B 泊位大码头（位于正后方与右后方海面，彻底填满空旷海平面并承载巨型岸桥剪影！）
  add({
    meshId: M_BLOCK, matLayer: MAT.CONCRETE,
    x: 34, y: -0.4, z: -58, sx: 96, sy: 6.8, sz: 22,
    rotY: 0.06, tint: [0.76, 0.80, 0.84], uvScale: 0.65, triplanar: true, wetBoost: 0.95,
  });
  add({
    meshId: M_BLOCK, matLayer: MAT.CONCRETE,
    x: -56, y: -0.5, z: -48, sx: 38, sy: 6.4, sz: 16,
    rotY: 0.24, tint: [0.78, 0.81, 0.85], uvScale: 0.68, triplanar: true, wetBoost: 0.95,
  });

  // ---------------- 2. 巨型港口岸桥起重机（彻底撑起 3A 商业大港天际线！） ----------------
  // 主岸桥 1：矗立在右后方 B 泊位，巨型悬臂直接越过龙门架后方空海面！
  add({
    meshId: M_CRANE, matLayer: MAT.STEEL_PAINTED,
    x: 36.0, y: 2.9, z: -53.0, rotY: -0.22,
    tint: C_CRANE, uvScale: 2.0, triplanar: true, roughBias: 0.05, metalBias: 0.28,
  });
  // 岸桥 1 顶部航空障碍警示红灯（穿透雨雾的电影感红光点）
  add({
    meshId: M_LAMP, matLayer: MAT.STEEL_GALV,
    x: 36.0, y: 37.5, z: -53.0, sx: 1.4, sy: 1.4, sz: 1.4,
    tint: [1.0, 0.22, 0.12], emissive: 14.0,
  });

  // 主岸桥 2：位于更远处的深海泊位，形成阶梯状工业大港纵深剪影
  add({
    meshId: M_CRANE, matLayer: MAT.STEEL_PAINTED,
    x: 68.0, y: 2.9, z: -55.0, rotY: -0.30,
    tint: C_CRANE2, uvScale: 2.0, triplanar: true, roughBias: 0.06, metalBias: 0.28,
  });
  add({
    meshId: M_LAMP, matLayer: MAT.STEEL_GALV,
    x: 68.0, y: 37.5, z: -55.0, sx: 1.4, sy: 1.4, sz: 1.4,
    tint: [1.0, 0.22, 0.12], emissive: 14.0,
  });

  // 岸桥 3：位于左后方泊位，平衡整个 360° 天际线
  add({
    meshId: M_CRANE, matLayer: MAT.STEEL_PAINTED,
    x: -48.0, y: 2.6, z: -46.0, rotY: 0.42,
    tint: C_CRANE, uvScale: 2.0, triplanar: true, roughBias: 0.06, metalBias: 0.28,
  });
  add({
    meshId: M_LAMP, matLayer: MAT.STEEL_GALV,
    x: -48.0, y: 37.2, z: -46.0, sx: 1.4, sy: 1.4, sz: 1.4,
    tint: [1.0, 0.22, 0.12], emissive: 14.0,
  });

  // 远岸 B 泊位堆叠集装箱群（增添远景剪影层次）
  const farContainers = [
    [16, -54, 0.06, C_BLUE, 0], [22.5, -54.4, 0.06, C_RUST, 0], [19.2, -54.2, 0.06, C_OCHRE, 1],
    [46, -56, 0.06, C_SLATE, 0], [52.5, -56.4, 0.06, C_BLUE, 0], [49.0, -56.2, 0.06, C_RUST, 1],
    [-36, -45, 0.24, C_OLIVE, 0], [-42, -43.5, 0.24, C_SLATE, 0], [-39, -44.2, 0.24, C_OCHRE, 1],
  ];
  for (const [fx, fz, frot, ftint, flvl] of farContainers) {
    add({
      meshId: M_CONTAINER, matLayer: MAT.CONTAINER_RIB,
      x: fx, y: 2.9 + flvl * 2.6, z: fz, rotY: frot, tint: ftint, uvScale: 1.0,
    });
  }

  // ---------------- 3. 港口闸口安保控制室（Gate Control Booth） ----------------
  add({
    meshId: M_GATEHOUSE, matLayer: MAT.STEEL_PAINTED,
    x: -16.5, y: deckY, z: 13.5, rotY: 0.42,
    tint: [0.38, 0.43, 0.46], uvScale: 1.4, triplanar: true, roughBias: 0.08,
  });
  addCollider(-16.5, 13.5, 2.8, 2.2, deckY, deckY + 4.0, 0.42);
  // 控制室内部透出的克制暖琥珀值班室窗光 + 钢制防爆窗框竖棂（杜绝泛白平块过曝！）
  add({
    meshId: M_LAMP, matLayer: MAT.STEEL_GALV,
    x: -15.65, y: deckY + 2.02, z: 15.25, rotY: 0.42, sx: 6.2, sy: 3.6, sz: 0.5,
    tint: [0.92, 0.62, 0.30], emissive: 1.85,
  });
  {
    const gCos = Math.cos(0.42), gSin = Math.sin(0.42);
    for (const mx of [-0.52, 0.52]) {
      add({
        meshId: M_BLOCK, matLayer: MAT.STEEL_GALV,
        x: -15.65 + gCos * mx + gSin * 0.04, y: deckY + 2.02, z: 15.25 - gSin * mx + gCos * 0.04,
        rotY: 0.42, sx: 0.08, sy: 0.76, sz: 0.08,
        tint: [0.16, 0.18, 0.20], uvScale: 1.0,
      });
    }
    add({
      meshId: M_BLOCK, matLayer: MAT.STEEL_GALV,
      x: -15.65 + gSin * 0.04, y: deckY + 2.06, z: 15.25 + gCos * 0.04,
      rotY: 0.42, sx: 2.26, sy: 0.07, sz: 0.08,
      tint: [0.16, 0.18, 0.20], uvScale: 1.0,
    });
  }
  lights.push({
    pos: [-15.2, deckY + 2.4, 15.8],
    radius: 20.0,
    color: [1.0, 0.72, 0.36],
    intensity: 24.0,
  });
  // 控制室标牌贴花
  addDecal({ x: -16.0, y: deckY + 3.28, z: 16.3, rotY: 0.42, rotX: 0, w: 2.6, h: 0.75, layer: DEC.BERTH_04, opacity: 0.94 });
  addDecal({ x: -14.1, y: deckY + 1.55, z: 14.1, rotY: 0.42 + Math.PI * 0.5, rotX: 0, w: 1.05, h: 0.85, layer: DEC.NO_ENTRY, opacity: 0.92 });

  // ---------------- 4. 港口周边安保围栏（Perimeter Security Fences） ----------------
  const fences = [
    [-25.5, -18.5, 0], [-21.5, -18.5, 0], [-17.5, -18.5, 0], [-13.5, -18.5, 0],
    [-9.5,  -18.5, 0], [-5.5,  -18.5, 0], [-1.5,  -18.5, 0], [ 2.5,  -18.5, 0],
    [ 6.5,  -18.5, 0], [10.5,  -18.5, 0], [14.5,  -18.5, 0], [18.5,  -18.5, 0],
    [-27.5, -16.0, Math.PI * 0.5], [-27.5, -12.0, Math.PI * 0.5], [-27.5, -8.0, Math.PI * 0.5],
    [-27.5,  -4.0, Math.PI * 0.5], [-27.5,   0.0, Math.PI * 0.5], [-27.5,  4.0, Math.PI * 0.5],
    [-27.5,   8.0, Math.PI * 0.5], [-27.5,  12.0, Math.PI * 0.5],
  ];
  for (const [fx, fz, frot] of fences) {
    add({
      meshId: M_FENCE, matLayer: MAT.STEEL_GALV,
      x: fx, y: deckY, z: fz, rotY: frot,
      tint: [0.76, 0.80, 0.84], uvScale: 1.5,
    });
  }

  // ---------------- 5. 路面与海堤大型工业喷字贴花 ----------------
  addDecal({ x: -1.5, y: deckY + 0.075, z: 14.8, rotY: 0, rotX: -Math.PI * 0.5, w: 6.4, h: 3.4, layer: DEC.BERTH_04, opacity: 0.74 });
  addDecal({ x:  9.2, y: deckY + 0.075, z:  5.0, rotY: 0, rotX: -Math.PI * 0.5, w: 3.8, h: 2.2, layer: DEC.CRANE_ZONE, opacity: 0.70 });
  addDecal({ x: -12.0, y: 1.75, z: 22.03, rotY: 0, rotX: 0, w: 5.5, h: 2.2, layer: DEC.BERTH_04, opacity: 0.84 });
  addDecal({ x:   8.0, y: 1.65, z: 22.03, rotY: 0, rotX: 0, w: 4.8, h: 2.0, layer: DEC.GRIME_STREAK, opacity: 0.78 });
  addDecal({ x:  -4.0, y: 1.65, z: 22.03, rotY: 0, rotX: 0, w: 5.2, h: 2.0, layer: DEC.RUST_RUN, opacity: 0.72 });

  // ---------------- 6. 主堆场 20 尺倒角集装箱 + 碰撞体 + 贴花 ----------------
  const containers = [
    { x: -17.0, y: deckY,        z: -11.5, rot: 0.02,  tint: C_BLUE },
    { x: -10.5, y: deckY,        z: -11.7, rot: -0.01, tint: C_RUST },
    { x: -13.6, y: deckY + 2.60, z: -11.6, rot: 0.04,  tint: C_SLATE },
    { x:  -2.2, y: deckY,        z: -12.8, rot: 0.00,  tint: C_OCHRE },
    { x:   4.2, y: deckY,        z: -12.6, rot: 0.03,  tint: C_BLUE },
    { x:   1.2, y: deckY + 2.60, z: -12.7, rot: -0.02, tint: C_RUST },
    { x: -20.2, y: deckY,        z:  -2.5, rot: 1.56,  tint: C_OLIVE },
    { x: -20.3, y: deckY + 2.60, z:  -2.4, rot: 1.59,  tint: C_SLATE },
    { x: -19.8, y: deckY,        z:   4.8, rot: 1.54,  tint: C_RUST },
    { x:  15.0, y: deckY,        z:  -7.0, rot: 0.16,  tint: C_SLATE },
    { x:  16.4, y: deckY,        z:  -0.5, rot: -0.06, tint: C_BLUE },
    { x:  16.0, y: deckY + 2.60, z:  -0.4, rot: -0.04, tint: C_OCHRE },
    { x:  -9.8, y: deckY,        z:  10.2, rot: 0.26,  tint: C_BLUE },
    { x:  11.6, y: deckY,        z:  11.0, rot: -0.32, tint: C_RUST },
    { x:  21.8, y: deckY,        z: -13.0, rot: 1.52,  tint: C_OLIVE },
    { x:  21.9, y: deckY + 2.60, z: -12.9, rot: 1.56,  tint: C_BLUE },
  ];

  containers.forEach((c, idx) => {
    add({
      meshId: M_CONTAINER, matLayer: MAT.CONTAINER_RIB,
      x: c.x, y: c.y, z: c.z, rotY: c.rot, tint: c.tint, uvScale: 1.0,
    });
    if (c.y < deckY + 1.0) {
      addCollider(c.x, c.z, 3.05, 1.25, deckY, deckY + 5.2, c.rot);
    }

    addContainerDecal(c, "+z", -1.1, 1.52, 2.35, 1.55, DEC.CONTAINER_ID, 0.88);
    addContainerDecal(c, "-z",  1.0, 1.52, 2.35, 1.55, DEC.CONTAINER_ID, 0.85);
    addContainerDecal(c, "+z",  0.0, 1.32, 5.20, 2.25, DEC.GRIME_STREAK, 0.72);
    addContainerDecal(c, "+z",  1.7, 1.38, 1.95, 2.05, DEC.RUST_RUN, 0.68);
    addContainerDecal(c, "-z", -1.4, 1.35, 2.40, 2.10, DEC.RUST_RUN, 0.64);

    if (idx % 3 === 0) {
      addContainerDecal(c, "+z", 1.75, 1.45, 0.88, 0.88, DEC.FLAMMABLE, 0.92);
    } else if (idx % 3 === 1) {
      addContainerDecal(c, "+z", 1.72, 1.42, 0.96, 0.80, DEC.HIGH_VOLTAGE, 0.92);
    } else {
      addContainerDecal(c, "+z", 1.72, 1.42, 1.15, 0.76, DEC.NO_ENTRY, 0.90);
    }
    if (idx === 12 || idx === 13 || idx === 2 || idx === 5) {
      addContainerDecal(c, "+x", 0.0, 1.48, 1.65, 1.15, DEC.BERTH_04, 0.86);
      addContainerDecal(c, "-x", 0.0, 1.48, 1.30, 0.95, DEC.CRANE_ZONE, 0.88);
    }
  });

  // ---------------- 7. 镀锌工字钢龙门架 + 标牌 + 碰撞立柱 ----------------
  for (const gz of [-5.2, 0.2, 5.6]) {
    add({
      meshId: M_GANTRY, matLayer: MAT.STEEL_GALV,
      x: 2.5, y: deckY, z: gz, rotY: 0,
      tint: [0.96, 0.98, 1.0], uvScale: 1.4, triplanar: true,
    });
    addCollider(2.5 - 3.1, gz, 0.42, 0.42, deckY, deckY + 5.5, 0);
    addCollider(2.5 + 3.1, gz, 0.42, 0.42, deckY, deckY + 5.5, 0);
  }
  addDecal({ x: -0.60, y: deckY + 2.15, z: 5.83, rotY: 0, rotX: 0, w: 0.72, h: 0.56, layer: DEC.HIGH_VOLTAGE, opacity: 0.95 });
  addDecal({ x:  5.60, y: deckY + 2.15, z: 5.83, rotY: 0, rotX: 0, w: 0.88, h: 0.54, layer: DEC.CRANE_ZONE, opacity: 0.95 });
  addDecal({ x: -0.60, y: deckY + 1.35, z: 5.83, rotY: 0, rotX: 0, w: 0.64, h: 1.80, layer: DEC.RUST_RUN, opacity: 0.72 });
  addDecal({ x:  5.60, y: deckY + 1.35, z: 5.83, rotY: 0, rotX: 0, w: 0.64, h: 1.80, layer: DEC.GRIME_STREAK, opacity: 0.74 });

  for (const gx of [-0.6, 5.6]) {
    add({
      meshId: M_BLOCK, matLayer: MAT.STEEL_GALV,
      x: gx, y: deckY + 5.72, z: 0.2, sx: 0.34, sy: 0.34, sz: 13.6,
      tint: [0.94, 0.97, 1.0], uvScale: 1.4, triplanar: true,
    });
  }
  add({
    meshId: M_BLOCK, matLayer: MAT.HAZARD_STRIPE,
    x: 2.5, y: deckY + 5.26, z: 1.8, sx: 6.4, sy: 0.42, sz: 0.58,
    tint: [1.0, 0.96, 0.90], uvScale: 2.0, triplanar: true,
  });

  // ---------------- 8. 码头水泥防撞墩 + 系缆柱 ----------------
  const barriers = [
    [-11.5, 18.2, 0.04], [-8.6, 18.2, -0.02], [-5.7, 18.1, 0.02],
    [  4.5, 18.3, -0.05], [ 7.4, 18.2, 0.03], [10.3, 18.2, -0.01],
    [ 24.8,  7.5, 1.55], [ 24.9, 4.5, 1.59], [ 24.7, -3.5, 1.56],
    [ -4.5, -5.8, 0.12], [-7.5, -5.5, 0.08],
  ];
  for (const [bx, bz, rot] of barriers) {
    add({
      meshId: M_BARRIER, matLayer: MAT.CONCRETE,
      x: bx, y: deckY, z: bz, rotY: rot,
      tint: [0.92, 0.93, 0.93], uvScale: 1.0, triplanar: true,
    });
    addCollider(bx, bz, 1.32, 0.34, deckY, deckY + 1.0, rot);
  }

  for (let bx = -24; bx <= 24; bx += 9.6) {
    add({
      meshId: M_BOLLARD, matLayer: MAT.STEEL_PAINTED,
      x: bx, y: deckY, z: 20.1, rotY: 0,
      tint: [0.32, 0.35, 0.38], uvScale: 1.2, roughBias: 0.05, metalBias: 0.35,
    });
  }
  for (let bz = -15; bz <= 15; bz += 10.0) {
    add({
      meshId: M_BOLLARD, matLayer: MAT.STEEL_PAINTED,
      x: 28.1, y: deckY, z: bz, rotY: Math.PI * 0.5,
      tint: [0.32, 0.35, 0.38], uvScale: 1.2, roughBias: 0.05, metalBias: 0.35,
    });
  }

  // ---------------- 9. 高密度近景港口道具（IBC 吨桶、木货箱、电缆卷盘、轮胎堆、托盘、油桶、交通锥） ----------------
  // IBC 储液吨桶组
  const ibcs = [
    [-12.2, 1.8, 0.08], [-12.3, 3.1, -0.04], [-13.6, 2.4, 0.12],
    [  8.4, 8.2, -0.18], [  9.7, 8.6, -0.12], [  8.9, 8.4, -0.15, 1.12], // 叠放二层
    [  7.8, -8.5, 0.05], [  9.1, -8.5, 0.02],
  ];
  for (const t of ibcs) {
    add({
      meshId: M_IBC, matLayer: MAT.STEEL_PAINTED,
      x: t[0], y: deckY + (t[3] || 0), z: t[1], rotY: t[2],
      tint: C_TOTE, uvScale: 1.0, roughBias: -0.06,
    });
    if (!t[3]) addCollider(t[0], t[1], 0.62, 0.55, deckY, deckY + 2.2, t[2]);
  }

  // 加强框架木货箱堆
  const crates = [
    [-15.0,  6.2, 0.14, 0], [-13.4,  6.5, -0.08, 0], [-14.2, 6.3, 0.22, 1.15],
    [  2.4, -7.8, 0.06, 0], [  4.0, -7.7, -0.05, 0], [  3.2, -7.8, 0.02, 1.15],
    [ 19.6,  5.4, 0.25, 0], [ 21.2,  5.8,  0.18, 0],
    [ -5.8,  9.2, -0.22, 0],
  ];
  for (const cr of crates) {
    add({
      meshId: M_CRATE, matLayer: MAT.WOOD_PALLET,
      x: cr[0], y: deckY + cr[3], z: cr[1], rotY: cr[2],
      tint: [0.68, 0.64, 0.57], uvScale: 1.1,
    });
    if (cr[3] === 0) addCollider(cr[0], cr[1], 0.75, 0.65, deckY, deckY + 2.2, cr[2]);
  }

  // 重型工业电缆卷盘
  const reels = [
    [-4.8, 12.6, 0.55], [14.5, 14.2, -0.45], [12.4, -1.2, 0.92], [-15.8, -5.8, 0.20],
  ];
  for (const [rx, rz, rot] of reels) {
    add({
      meshId: M_REEL, matLayer: MAT.WOOD_PALLET,
      x: rx, y: deckY, z: rz, rotY: rot,
      tint: [0.62, 0.58, 0.52], uvScale: 1.3,
    });
    addCollider(rx, rz, 0.58, 0.72, deckY, deckY + 1.5, rot);
  }

  // 码头防撞橡胶轮胎堆
  const tires = [
    [-13.5, 17.5, 0.2], [-12.4, 17.8, 1.1], [23.8, 13.5, 0.4], [23.5, -9.8, 0.8], [-8.8, -7.4, 0.5],
  ];
  for (const [tx, tz, rot] of tires) {
    add({
      meshId: M_TIRES, matLayer: MAT.ASPHALT_WET,
      x: tx, y: deckY, z: tz, rotY: rot,
      tint: C_RUBBER, uvScale: 1.5, roughBias: 0.12,
    });
    addCollider(tx, tz, 0.48, 0.48, deckY, deckY + 0.9, 0);
  }

  // 警示反光交通锥（成排围护维修通道与积水区，鲜明橙色点缀画面！）
  const cones = [
    [-9.8, 7.2], [-6.8, 7.2], [-3.8, 7.2], [5.8, 7.2], [7.8, 7.2],
    [-3.2, 16.2], [2.4, 16.4], [14.8, 7.6], [16.5, 13.8], [-11.8, 14.5],
  ];
  for (const [cx, cz] of cones) {
    add({
      meshId: M_CONE, matLayer: MAT.STEEL_PAINTED,
      x: cx, y: deckY, z: cz, rotY: cx * 0.5,
      tint: C_ORANGE, uvScale: 1.0, roughBias: 0.06, metalBias: -0.22,
    });
  }

  // 堆叠木质托盘与油桶群
  const pallets = [
    [-6.2,  2.2, 0.15], [-4.7,  2.0, -0.08],
    [ 8.6, -3.5, 0.32], [10.1, -3.8,  0.25],
    [-13.2, 4.8, 0.65], [ 2.2, 13.5, -0.18],
    [ 19.2, 1.6, 0.10],
  ];
  for (const [px, pz, rot] of pallets) {
    add({
      meshId: M_PALLET, matLayer: MAT.WOOD_PALLET,
      x: px, y: deckY, z: pz, rotY: rot,
      tint: [0.64, 0.60, 0.54], uvScale: 1.2,
    });
    addCollider(px, pz, 0.64, 0.58, deckY, deckY + 0.7, rot);
  }

  const barrels = [
    [-7.2,  3.5, C_RUST],  [-6.5,  3.9, C_BLUE],  [-7.4,  4.2, C_OCHRE],
    [ 7.6,  3.4, C_BLUE],  [ 8.3,  3.1, C_BLUE],  [ 7.9,  3.9, C_RUST],
    [ 7.9,  3.4, C_OCHRE, 0.90],
    [-2.4, -8.2, C_RUST],  [-1.7, -7.9, C_SLATE], [12.2,  4.6, C_OCHRE],
    [12.9,  4.9, C_RUST],  [12.5,  5.5, C_BLUE],  [18.8,  8.8, C_RUST],
    [19.5,  9.1, C_BLUE],
  ];
  for (const b of barrels) {
    add({
      meshId: M_BARREL, matLayer: MAT.STEEL_PAINTED,
      x: b[0], y: deckY + (b[3] || 0), z: b[1], rotY: b[0] * 0.7,
      tint: b[2], uvScale: 1.0,
    });
    if (!b[3]) addCollider(b[0], b[1], 0.32, 0.32, deckY, deckY + 1.0, 0);
  }

  // ---------------- 10. 4 座港口高杆探照灯塔 + 工位作业灯 ----------------
  const masts = [
    { x: -18.5, z:  16.8, rot:  2.45, color: [1.0, 0.68, 0.32], int: 62.0 },
    { x:  20.5, z:  16.8, rot: -2.35, color: [1.0, 0.68, 0.32], int: 62.0 },
    { x: -21.5, z: -16.0, rot:  0.65, color: [0.55, 0.82, 1.0], int: 56.0 },
    { x:  22.5, z: -16.0, rot: -0.72, color: [1.0, 0.68, 0.32], int: 62.0 },
  ];
  for (const m of masts) {
    add({
      meshId: M_MAST, matLayer: MAT.STEEL_GALV,
      x: m.x, y: deckY, z: m.z, rotY: m.rot,
      tint: [0.92, 0.95, 0.98], uvScale: 1.5,
    });
    addCollider(m.x, m.z, 0.40, 0.40, deckY, deckY + 9.0, 0);
    const ca = Math.cos(m.rot), sa = Math.sin(m.rot);
    for (const lx of [-0.52, 0.52]) {
      const lz = 0.44;
      const wx = m.x + lx * ca + lz * sa;
      const wz = m.z - lx * sa + lz * ca;
      add({
        meshId: M_LAMP, matLayer: MAT.STEEL_GALV,
        x: wx, y: deckY + 8.92, z: wz, rotY: m.rot,
        tint: m.color, emissive: 11.5,
      });
    }
    const lightOffZ = 1.6;
    lights.push({
      pos: [m.x + lightOffZ * sa, deckY + 8.5, m.z + lightOffZ * ca],
      radius: 40.0,
      color: m.color,
      intensity: m.int,
    });
  }

  add({
    meshId: M_LAMP, matLayer: MAT.STEEL_GALV,
    x: 2.5, y: deckY + 4.98, z: 1.8, rotY: 0, sx: 2.2, sy: 0.7, sz: 1.2,
    tint: [0.78, 0.90, 1.0], emissive: 5.2,
  });
  lights.push({
    pos: [2.5, deckY + 4.6, 1.8],
    radius: 28.0,
    color: [0.78, 0.88, 0.96],
    intensity: 26.0,
  });
  // Slot 6: 实时动态枪口火光点光源（开火瞬间照亮枪身、双手与地面水洼！）
  const muzzleLightIdx = lights.length;
  lights.push({ pos: [0, -500, 0], radius: 14.0, color: [1.0, 0.68, 0.26], intensity: 0.0 });
  // Slot 7: 实时动态 SureFire 战术枪灯（按 T 切换，雨夜照明集装箱与敌机！）
  const tacLightIdx = lights.length;
  lights.push({ pos: [0, -500, 0], radius: 22.0, color: [0.88, 0.95, 1.0], intensity: 0.0 });

  // ---------------- 11. 组装新版 APEIRON 三通道程序化资产（世界静态 + 动态战斗 + 4x MSAA 视模） ----------------
  const layers = pbrBank.layers;
  // 各程序化材质层的基准 ORM 均值，用于把旧版加法 roughBias/metalBias 精准折算为标准 glTF 乘法因子
  const LAYER_BASE_RM = [
    [0.82, 0.01], [0.32, 0.88], [0.52, 0.22], [0.78, 0.02],
    [0.44, 0.78], [0.80, 0.01], [0.42, 0.12], [0.54, 0.28],
    [0.27, 0.20], [0.58, 0.06], [0.28, 0.88], [0.44, 0.35],
    [0.88, 0.00], [0.78, 0.00], [0.46, 0.45], [0.72, 0.02],
  ];
  const makeLayerMatOpts = (matLayer, uvScale = 1.0, triplanar = false, noWeather = false, roughBias = 0.0, metalBias = 0.0, emissive = 0.0, wetBoost = 0.25) => {
    const l = layers[matLayer] || layers[0];
    const [baseR, baseM] = LAYER_BASE_RM[matLayer] || [0.6, 0.1];
    const targetR = Math.max(0.08, Math.min(0.98, baseR + roughBias));
    const targetM = Math.max(0.0, Math.min(0.96, baseM + metalBias));
    const roughFac = Math.max(0.25, Math.min(1.85, targetR / Math.max(baseR, 0.08)));
    const metalFac = targetM <= 0.005 ? 0.0 : Math.max(0.0, Math.min(3.5, targetM / Math.max(baseM, 0.05)));
    const isAsphalt = matLayer === MAT.ASPHALT_WET;
    const isCleanMetal = matLayer === MAT.STEEL_GALV || matLayer === MAT.ANODIZED_TITANIUM;
    const isSoftMat = matLayer === MAT.TACTICAL_FABRIC || matLayer === MAT.GLOVE_LEATHER || matLayer === MAT.RUBBER_FENDER;
    const triScale = triplanar ? (isAsphalt ? 0.110 : uvScale * 0.25) : 0.0;
    const detailParams = [0.0, 0.0, 0.0, 0.0];
    const macroParams = noWeather
      ? [0.0, 0.0, 1.0, 0.0]
      : (isAsphalt
        ? [0.20, 0.20, 0.18, 0.24]
        : (isCleanMetal
          ? [0.22, 0.20, 0.26, 0.78]
          : (isSoftMat ? [0.08, 0.08, 0.50, 0.18] : [0.24, 0.22, 0.26, 0.88])));
    const wetParams = noWeather
      ? [0.0, 1.0, 0.0, 0.0]
      : (isAsphalt
        ? [0.34, 0.38, 0.90, 0.96]
        : (isSoftMat ? [0.22, 0.88, 0.25, 0.08] : [0.32 + wetBoost * 0.22, 0.40, 0.70, Math.min(1.0, 0.48 + wetBoost * 0.45)]));
    return {
      name: `harbor_l${matLayer}_${uvScale.toFixed(1)}`,
      albedo: l.albedo,
      normal: l.normal,
      orm: l.orm,
      uvScale: [uvScale, uvScale],
      metallic: metalFac,
      roughness: roughFac,
      normalScale: isAsphalt ? 0.95 : 1.0,
      unlit: emissive > 1.5,
      baseColor: emissive > 1.5 ? [emissive, emissive, emissive, 1.0] : [1, 1, 1, 1],
      detailParams,
      macroParams,
      wetParams,
      extraParams: [triScale, noWeather ? 0.0 : 1.0, 0.0, 0.0],
    };
  };

  // --- A. 静态港口世界 + 动画海面 + 80+ 工业贴花 ---
  const worldScene = createProceduralAsset("harbor_world_static");
  const worldPrimMap = new Map();
  const getWorldPrim = (meshId) => {
    if (!worldPrimMap.has(meshId)) {
      worldPrimMap.set(meshId, worldScene.addPrimitive(rawMeshes[meshId]));
    }
    return worldPrimMap.get(meshId);
  };
  // 为非等比大型 M_BLOCK（沥青地面/混凝土码头/花纹钢板/警示沿边）生成真实米制倒角网格，
  // 彻底解决 localPos 三平面贴图在放大 60 倍后只覆盖 0.15 块贴图的拉伸失真问题！
  const sizedBlockPrimCache = new Map();
  const getSizedBlockPrim = (sx, sy, sz) => {
    const key = `${sx.toFixed(2)}_${sy.toFixed(2)}_${sz.toFixed(2)}`;
    if (!sizedBlockPrimCache.has(key)) {
      const verts = [];
      const indices = [];
      const bev = Math.min(0.045, Math.min(sx, sy, sz) * 0.18);
      appendBeveledBox(verts, indices, 0, 0, 0, sx, sy, sz, bev);
      sizedBlockPrimCache.set(key, worldScene.addPrimitive({
        name: `block_${key}`,
        vertices: new Float32Array(verts),
        indices: new Uint32Array(indices),
      }));
    }
    return sizedBlockPrimCache.get(key);
  };
  const worldMatCache = new Map();
  const getWorldMat = (it) => {
    const key = `${it.matLayer}|${it.uvScale.toFixed(2)}|${it.triplanar ? 1 : 0}|${it.noWeather ? 1 : 0}|${it.roughBias.toFixed(2)}|${it.metalBias.toFixed(2)}|${it.emissive.toFixed(1)}`;
    if (!worldMatCache.has(key)) {
      worldMatCache.set(key, worldScene.addMaterial(
        makeLayerMatOpts(it.matLayer, it.uvScale, it.triplanar, it.noWeather, it.roughBias, it.metalBias, it.emissive, it.wetBoost)
      ));
    }
    return worldMatCache.get(key);
  };

  // 程序化动画海面（y = 0.0，走引擎内置 shadeOceanWater）
  const pOcean = worldScene.addPrimitive(createPlane(900, 900, 1, 1, { color: [1, 1, 1] }));
  const mOcean = worldScene.addMaterial({
    name: "harbor_ocean",
    baseColor: [0.024, 0.068, 0.095, 1.0],
    waterSurface: true,
    roughness: 0.08,
    metallic: 0.02,
  });
  worldScene.addInstance({ name: "ocean_plane", primId: pOcean, materialIndex: mOcean, position: [0, 0.0, 0] });

  const staticTints = [0]; // index 0 = ocean
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const isScaledBlock = it.meshId === M_BLOCK && (Math.abs(it.sx - 1) > 0.01 || Math.abs(it.sy - 1) > 0.01 || Math.abs(it.sz - 1) > 0.01);
    const primId = isScaledBlock ? getSizedBlockPrim(it.sx, it.sy, it.sz) : getWorldPrim(it.meshId);
    const matIdx = getWorldMat(it);
    worldScene.addInstance({
      name: `st_${i}`,
      primId,
      materialIndex: matIdx,
      position: [it.x, it.y, it.z],
      rotation: [0, it.rotY, 0],
      scale: isScaledBlock ? [1, 1, 1] : [it.sx, it.sy, it.sz],
    });
    staticTints.push(packInstanceTint(it.tint[0], it.tint[1], it.tint[2]));
  }

  // 80+ 工业喷字/斑驳贴花（走引擎原生 alphaMode: "BLEND", blendMode: "decal"，保留逐贴花 opacity）
  const decalCanvases = createHarborDecalCanvases(512);
  const decalMatCache = new Map();
  const getDecalMat = (layerIdx, opacity = 0.90) => {
    const lid = layerIdx % decalCanvases.length;
    const opQ = Math.max(0.15, Math.min(1.0, Math.round(opacity * 20) / 20));
    const key = `${lid}_${opQ.toFixed(2)}`;
    if (!decalMatCache.has(key)) {
      const cv = decalCanvases[lid];
      decalMatCache.set(key, worldScene.addMaterial({
        name: `harbor_decal_${key}`,
        albedo: { source: cv, width: cv.width, height: cv.height },
        baseColor: [1, 1, 1, opQ],
        alphaMode: "BLEND",
        blendMode: "decal",
        doubleSided: true,
        roughness: 0.72,
        metallic: 0.04,
        wrapS: "clamp-to-edge",
        wrapT: "clamp-to-edge",
        extraParams: [0, 1.0, 1.0, 0],
      }));
    }
    return decalMatCache.get(key);
  };
  const pDecalQuad = worldScene.addPrimitive(createDecalQuadMesh());
  for (let i = 0; i < decals.length; i++) {
    const d = decals[i];
    worldScene.addInstance({
      name: `decal_${i}`,
      primId: pDecalQuad,
      materialIndex: getDecalMat(d.layer, d.opacity),
      position: [d.x, d.y, d.z],
      rotation: [d.rotX, d.rotY, 0],
      scale: [d.w, d.h, 1.0],
    });
    staticTints.push(packInstanceTint(d.tint[0], d.tint[1], d.tint[2]));
  }

  const worldAsset = worldScene.build();
  for (let i = 0; i < worldAsset.drawItems.length; i++) {
    if (staticTints[i]) worldAsset.drawItems[i].instColorPacked = staticTints[i];
  }

  // --- B. 动态战斗世界对象（externalSync: true，零 GC 160B 槽位直写） ---
  const JAMMER_COUNT = 3;
  const DRONE_COUNT = 5;
  const DOG_COUNT = 4;
  const MECH_COUNT = 2;
  const CASING_COUNT = 6;
  const BOLT_COUNT = 34;
  const BOLT_TOTAL = 1 + JAMMER_COUNT + DRONE_COUNT + DOG_COUNT + MECH_COUNT + BOLT_COUNT;

  const combatScene = createProceduralAsset("harbor_combat_dynamic");
  const cPrimMap = new Map();
  const getCPrim = (meshId) => {
    if (!cPrimMap.has(meshId)) cPrimMap.set(meshId, combatScene.addPrimitive(rawMeshes[meshId]));
    return cPrimMap.get(meshId);
  };
  const cMatCasing = combatScene.addMaterial(makeLayerMatOpts(MAT.ANODIZED_TITANIUM, 1.0, false, true, -0.14, 0.12));
  const cMatSteelPaint = combatScene.addMaterial(makeLayerMatOpts(MAT.STEEL_PAINTED, 1.0, false, false, 0.04, 0.25));
  const cMatSteelGalv = combatScene.addMaterial(makeLayerMatOpts(MAT.STEEL_GALV, 1.0, false, false, -0.10, 0.55));
  const cMatMechArmor = combatScene.addMaterial(makeLayerMatOpts(MAT.MECH_CERAMIC_ARMOR, 1.5, false, false, 0.04, 0.06));
  const cMatMechTi = combatScene.addMaterial(makeLayerMatOpts(MAT.ANODIZED_TITANIUM, 1.5, false, false, 0.0, 0.04));
  const cMatMechFoot = combatScene.addMaterial(makeLayerMatOpts(MAT.DIAMOND_PLATE, 1.6, false, false, 0.06, -0.08));
  const mechVisorCv = createMechVisorCanvas(256);
  const cMatMechGlass = combatScene.addMaterial({
    name: "mech_visor_glass",
    albedo: { source: mechVisorCv, width: mechVisorCv.width, height: mechVisorCv.height },
    emissiveMap: { source: mechVisorCv, width: mechVisorCv.width, height: mechVisorCv.height },
    baseColor: [0.08, 0.10, 0.12, 1.0],
    emissive: [1.0, 0.42, 0.12],
    emissiveStrength: 4.2,
    roughness: 0.06,
    metallic: 0.15,
    alphaMode: "BLEND",
    doubleSided: true,
    wrapS: "clamp-to-edge",
    wrapT: "clamp-to-edge",
  });
  const cMatBolt = combatScene.addMaterial({
    name: "combat_emissive_bolt",
    baseColor: [13.5, 13.5, 13.5, 1.0],
    unlit: true,
  });
  const allocCombat = (meshId, matIdx, count) => {
    const base = combatScene.addInstance({ name: `dyn_${meshId}_0`, primId: getCPrim(meshId), materialIndex: matIdx, position: [0, -900, 0], scale: [0, 0, 0] });
    for (let i = 1; i < count; i++) {
      combatScene.addInstance({ name: `dyn_${meshId}_${i}`, primId: getCPrim(meshId), materialIndex: matIdx, position: [0, -900, 0], scale: [0, 0, 0] });
    }
    return base;
  };

  const casingBaseSlot       = allocCombat(M_CASING, cMatCasing, CASING_COUNT);
  const jammerBaseSlot       = allocCombat(M_JAMMER, cMatSteelPaint, JAMMER_COUNT);
  const jammerAccentBaseSlot = allocCombat(M_JAMMER_ACC, cMatSteelGalv, JAMMER_COUNT);
  const jammerRingBaseSlot   = allocCombat(M_JAMMER_RING, cMatSteelGalv, JAMMER_COUNT);
  const droneBaseSlot        = allocCombat(M_DRONE, cMatSteelPaint, DRONE_COUNT);
  const droneDetailBaseSlot  = allocCombat(M_DRONE_DETAIL, cMatSteelGalv, DRONE_COUNT);
  const droneRotorBaseSlot   = allocCombat(M_DRONE_ROTOR, cMatSteelGalv, DRONE_COUNT * 4);
  const dogBaseSlot          = allocCombat(M_ROBODOG, cMatSteelPaint, DOG_COUNT);
  const dogAccentBaseSlot    = allocCombat(M_ROBODOG_ACC, cMatSteelGalv, DOG_COUNT);
  const dogTurretBaseSlot    = allocCombat(M_ROBODOG_TUR, cMatSteelPaint, DOG_COUNT);
  const dogLegBaseSlot       = allocCombat(M_ROBODOG_LEG, cMatSteelGalv, DOG_COUNT * 4);
  const mechPelvisBaseSlot   = allocCombat(M_MECH_PELVIS, cMatMechArmor, MECH_COUNT);
  const mechTorsoBaseSlot    = allocCombat(M_MECH_TORSO, cMatMechArmor, MECH_COUNT);
  const mechAccentBaseSlot   = allocCombat(M_MECH_ACC, cMatMechArmor, MECH_COUNT);
  const mechCannonBaseSlot   = allocCombat(M_MECH_CANNON, cMatMechTi, MECH_COUNT * 2);
  const mechThighBaseSlot    = allocCombat(M_MECH_THIGH, cMatMechArmor, MECH_COUNT * 2);
  const mechShinBaseSlot     = allocCombat(M_MECH_SHIN, cMatMechTi, MECH_COUNT * 2);
  const mechFootBaseSlot     = allocCombat(M_MECH_FOOT, cMatMechFoot, MECH_COUNT * 2);
  const mechPistonBaseSlot   = allocCombat(M_MECH_PISTON, cMatMechTi, MECH_COUNT * 2);
  const mechGlassBaseSlot    = allocCombat(M_MECH_GLASS, cMatMechGlass, MECH_COUNT);
  const boltBucketBase       = allocCombat(M_BOLT, cMatBolt, BOLT_TOTAL);
  const combatAsset = combatScene.build();

  // --- C. 第一人称视模对象（isViewModel: true + externalSync: true，走独立 4x MSAA 防穿墙通道） ---
  const vmScene = createProceduralAsset("harbor_viewmodel_rifle");
  const vMatPoly   = vmScene.addMaterial(makeLayerMatOpts(MAT.GUN_POLYMER, 1.6, false, true, 0.06, -0.06));
  const vMatTi     = vmScene.addMaterial(makeLayerMatOpts(MAT.ANODIZED_TITANIUM, 1.8, false, true, 0.02, -0.10));
  const vMatCarbon = vmScene.addMaterial(makeLayerMatOpts(MAT.WEAPON_CARBON, 1.8, false, true, 0.02, 0.05));
  const vMatGlove  = vmScene.addMaterial(makeLayerMatOpts(MAT.GLOVE_LEATHER, 2.6, false, true, 0.04, 0.0));
  const vMatFabric = vmScene.addMaterial(makeLayerMatOpts(MAT.TACTICAL_FABRIC, 2.4, false, true, 0.02, 0.0));
  const stencilCv = createWeaponStencilCanvas();
  const vMatStencil = vmScene.addMaterial({
    name: "rifle_stencil",
    albedo: { source: stencilCv, width: stencilCv.width, height: stencilCv.height },
    alphaMode: "BLEND",
    blendMode: "decal",
    doubleSided: true,
    roughness: 0.45,
    metallic: 0.15,
    wrapS: "clamp-to-edge",
    wrapT: "clamp-to-edge",
    extraParams: [0, 1.0, 1.0, 0],
  });
  const reticleCv = createHoloReticleCanvas(256);
  const vMatGlass = vmScene.addMaterial({
    name: "rifle_holo_glass",
    albedo: { source: reticleCv, width: reticleCv.width, height: reticleCv.height },
    emissiveMap: { source: reticleCv, width: reticleCv.width, height: reticleCv.height },
    baseColor: [0.16, 0.24, 0.28, 1.0],
    emissive: [1.0, 0.26, 0.14],
    emissiveStrength: 6.2,
    roughness: 0.05,
    metallic: 0.08,
    alphaMode: "BLEND",
    doubleSided: true,
    wrapS: "clamp-to-edge",
    wrapT: "clamp-to-edge",
  });
  const vMatGlow = vmScene.addMaterial({
    name: "rifle_oled_glow",
    baseColor: [4.2, 4.2, 4.2, 1.0],
    unlit: true,
  });

  const allocVm = (meshId, matIdx, name) => vmScene.addInstance({
    name,
    primId: vmScene.addPrimitive(rawMeshes[meshId]),
    materialIndex: matIdx,
    position: [0, -900, 0],
    scale: [0, 0, 0],
  });

  const rifleSlot         = allocVm(M_RIFLE, vMatPoly, "vm_rifle");
  const rifleAccentSlot   = allocVm(M_RIFLE_ACC, vMatTi, "vm_acc");
  const rifleBoltSlot     = allocVm(M_RIFLE_BOLT, vMatTi, "vm_bolt");
  const rifleMagSlot      = allocVm(M_RIFLE_MAG, vMatCarbon, "vm_mag");
  const rifleRightArmSlot = allocVm(M_RIFLE_RHAND, vMatGlove, "vm_rarm");
  const rifleLeftArmSlot  = allocVm(M_RIFLE_LARM, vMatFabric, "vm_larm");
  const rifleLeftHandSlot = allocVm(M_RIFLE_LHAND, vMatGlove, "vm_lhand");
  const rifleStencilSlot  = allocVm(M_RIFLE_STENCIL, vMatStencil, "vm_stencil");
  const rifleGlassSlot    = allocVm(M_RIFLE_GLASS, vMatGlass, "vm_glass");
  const rifleGlowSlot     = allocVm(M_RIFLE_GLOW, vMatGlow, "vm_glow");
  const vmAsset = vmScene.build();

  const dynamicSlots = {
    rifleSlot,
    rifleAccentSlot,
    rifleBoltSlot,
    rifleMagSlot,
    rifleRightArmSlot,
    rifleLeftArmSlot,
    rifleLeftHandSlot,
    rifleStencilSlot,
    rifleGlassSlot,
    rifleGlowSlot,
    casingBaseSlot,
    casingCount: CASING_COUNT,
    muzzleLightIdx,
    tacLightIdx,
    jammerBaseSlot,
    jammerAccentBaseSlot,
    jammerRingBaseSlot,
    jammerCount: JAMMER_COUNT,
    droneBaseSlot,
    droneDetailBaseSlot,
    droneRotorBaseSlot,
    droneCount: DRONE_COUNT,
    dogBaseSlot,
    dogAccentBaseSlot,
    dogTurretBaseSlot,
    dogLegBaseSlot,
    dogCount: DOG_COUNT,
    mechPelvisBaseSlot,
    mechTorsoBaseSlot,
    mechAccentBaseSlot,
    mechCannonBaseSlot,
    mechThighBaseSlot,
    mechShinBaseSlot,
    mechFootBaseSlot,
    mechPistonBaseSlot,
    mechGlassBaseSlot,
    mechCount: MECH_COUNT,
    muzzleSlot: boltBucketBase,
    jammerCoreBaseSlot: boltBucketBase + 1,
    droneEyeBaseSlot: boltBucketBase + 1 + JAMMER_COUNT,
    dogEyeBaseSlot: boltBucketBase + 1 + JAMMER_COUNT + DRONE_COUNT,
    mechEyeBaseSlot: boltBucketBase + 1 + JAMMER_COUNT + DRONE_COUNT + DOG_COUNT,
    boltBaseSlot: boltBucketBase + 1 + JAMMER_COUNT + DRONE_COUNT + DOG_COUNT + MECH_COUNT,
    boltCount: BOLT_COUNT,
  };

  return {
    worldAsset,
    combatAsset,
    vmAsset,
    lights,
    deckY,
    planarY: deckY + 0.06,
    colliders,
    surfaceZones,
    dynamicSlots,
    walkBounds: { minX: -26.8, maxX: 28.2, minZ: -17.6, maxZ: 20.4 },
  };
}
