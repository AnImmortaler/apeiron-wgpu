// APEIRON-WGPU v0.0.1 雨港战术战斗系统（零外部素材：第一人称脉冲步枪 + 巡逻无人机 + 机器狗 + 重装双足机甲 + 3 座干扰信标目标闭环）
import { packInstanceTint } from "./harbor_scene.js";
import { DRONE_ROTOR_OFFSETS, DOG_HIP_OFFSETS, MECH_IK_PARAMS } from "./combat_props.js";

const OBJ_STRIDE_FLOATS = 40; // 160B: model(16) + normalMat(16) + boundingSphere(4) + skinInfo(4)
const VM_SLOT_FLAG = 0x10000;

// 零 GC 预分配颜色常量与纯标量工具函数（严禁热循环每帧 new 数组/闭包）
const T_WHITE      = [1.0, 1.0, 1.0];
const T_RET_RED    = [1.0, 0.22, 0.14];
const T_RET_AMBER  = [1.0, 0.56, 0.12];
const T_OLED_GREEN = [0.24, 0.85, 0.56];
const T_OLED_AMBER = [1.0, 0.48, 0.10];
const T_OLED_RED   = [1.0, 0.20, 0.10];
const T_MUZZLE     = [1.0, 0.78, 0.28];
const T_JAM_FLASH  = [1.0, 0.95, 0.85];
const T_JAM_BODY   = [0.28, 0.34, 0.40];
const T_JAM_DEAD   = [0.16, 0.18, 0.20];
const T_JAM_ACC    = [0.80, 0.50, 0.26];
const T_JAM_ACC_D  = [0.26, 0.24, 0.22];
const T_JAM_RING   = [0.76, 0.68, 0.54];
const T_JAM_RING_D = [0.24, 0.26, 0.28];
const T_JAM_CORE   = [1.0, 0.34, 0.08];
const T_JAM_CORE_D = [0.18, 0.95, 0.48];
const T_DRN_FLASH  = [1.0, 0.92, 0.80];
const T_DRN_BODY   = [0.22, 0.26, 0.32];
const T_DRN_DET    = [0.76, 0.48, 0.26];
const T_DRN_ROTOR  = [0.82, 0.62, 0.26];
const T_DRN_EYE    = [0.22, 0.88, 1.0];
const T_DOG_FLASH  = [1.0, 0.90, 0.78];
const T_DOG_BODY   = [0.32, 0.36, 0.30];
const T_DOG_ACC    = [0.70, 0.68, 0.60];
const T_DOG_TUR    = [0.28, 0.32, 0.35];
const T_DOG_LEG    = [0.46, 0.48, 0.44];
const T_DOG_EYE    = [1.0, 0.18, 0.08];
const T_MECH_FLASH = [1.9, 1.75, 1.55];
const T_MECH_VISOR = [1.0, 0.48, 0.08];

function sstep(e0, e1, x) {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}
function lerp(a, b, t) {
  return a + (b - a) * t;
}

function raySphereDist(ox, oy, oz, dx, dy, dz, cx, cy, cz, r) {
  const vx = ox - cx, vy = oy - cy, vz = oz - cz;
  const b = vx * dx + vy * dy + vz * dz;
  const c = vx * vx + vy * vy + vz * vz - r * r;
  const disc = b * b - c;
  if (disc < 0) return -1;
  const t = -b - Math.sqrt(disc);
  return t > 0.15 ? t : -1;
}

// 射线与旋转 OBB 碰撞体相交（防止子弹穿透集装箱与墙体）
function rayOBBDist(ox, oy, oz, dx, dy, dz, col) {
  const cosR = col.cosR, sinR = col.sinR;
  const rx = ox - col.cx, rz = oz - col.cz;
  const lox =  rx * cosR - rz * sinR;
  const loz =  rx * sinR + rz * cosR;
  const ldx =  dx * cosR - dz * sinR;
  const ldz =  dx * sinR + dz * cosR;

  let tmin = 0.05, tmax = 140.0;
  const checkAxis = (o, d, mn, mx) => {
    if (Math.abs(d) < 1e-6) return o >= mn && o <= mx;
    let t1 = (mn - o) / d;
    let t2 = (mx - o) / d;
    if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
    if (t1 > tmin) tmin = t1;
    if (t2 < tmax) tmax = t2;
    return tmin <= tmax;
  };
  if (!checkAxis(lox, ldx, -col.hx, col.hx)) return -1;
  if (!checkAxis(oy,  dy,  col.minY, col.maxY)) return -1;
  if (!checkAxis(loz, ldz, -col.hz, col.hz)) return -1;
  return tmin;
}

export class HarborCombatSystem {
  constructor(sceneData, renderer, combatObj, vmObj, fpsCtrl, audio, callbacks = {}) {
    this.sceneData = sceneData;
    this.renderer = renderer;
    this.combatObj = combatObj;
    this.vmObj = vmObj;
    this.fpsCtrl = fpsCtrl;
    this.audio = audio;
    this.onHudUpdate = callbacks.onHudUpdate || (() => {});
    this.onHitMarker = callbacks.onHitMarker || (() => {});
    this.onPlayerDamage = callbacks.onPlayerDamage || (() => {});
    this.onMissionEvent = callbacks.onMissionEvent || (() => {});

    const rawDyn = sceneData.dynamicSlots;
    this.dyn = {
      ...rawDyn,
      rifleSlot:         rawDyn.rifleSlot | VM_SLOT_FLAG,
      rifleAccentSlot:   rawDyn.rifleAccentSlot | VM_SLOT_FLAG,
      rifleBoltSlot:     rawDyn.rifleBoltSlot | VM_SLOT_FLAG,
      rifleMagSlot:      rawDyn.rifleMagSlot | VM_SLOT_FLAG,
      rifleRightArmSlot: rawDyn.rifleRightArmSlot | VM_SLOT_FLAG,
      rifleLeftArmSlot:  rawDyn.rifleLeftArmSlot | VM_SLOT_FLAG,
      rifleLeftHandSlot: rawDyn.rifleLeftHandSlot | VM_SLOT_FLAG,
      rifleStencilSlot:  rawDyn.rifleStencilSlot | VM_SLOT_FLAG,
      rifleGlassSlot:    rawDyn.rifleGlassSlot | VM_SLOT_FLAG,
      rifleGlowSlot:     rawDyn.rifleGlowSlot | VM_SLOT_FLAG,
    };
    this.combatF32 = combatObj.gpu.objF32;
    this.combatU32 = combatObj.gpu.objU32;
    this.vmF32 = vmObj.gpu.objF32;
    this.vmU32 = vmObj.gpu.objU32;
    this.deckY = sceneData.deckY;
    this.colliders = sceneData.colliders || [];
    this.bounds = sceneData.walkBounds || { minX: -26, maxX: 27, minZ: -17, maxZ: 20 };
    this.enabled = true;
    this.firing = false;
    this.mouseDown = false;
    this.touchFire = false;

    this.magSize = 30;
    this.ammo = 30;
    this.reloading = false;
    this.reloadDuration = 1.52;
    this.reloadTimer = 0;
    this.inspectDuration = 2.15;
    this.inspectTimer = 0;
    this.drawTimer = 0.55;
    this.fireCooldown = 0;
    // 2nd-Order Spring-Damper 物理后坐力与鼠标惯性滞后状态
    this.recZ = 0; this.recZVel = 0;
    this.recP = 0; this.recPVel = 0;
    this.recR = 0; this.recRVel = 0;
    this.swayY = 0; this.swayP = 0; this.swayR = 0;
    this._prevYaw = fpsCtrl.yaw;
    this._prevPitch = fpsCtrl.pitch;
    this.adsHeld = false;
    this.touchAds = false;
    this.adsFactor = 0;
    this.sprintFactor = 0;
    this.wallTuck = 0;
    this.tacLightOn = false;
    this.engaged = false;
    this.boltRecip = 0;
    this.reloadBump = 0;
    this._reloadSlapPlayed = false;
    this._reloadRackPlayed = false;
    this.muzzleTimer = 0;
    this._strafeRoll = 0;

    this.playerHp = 250;
    this.maxHp = 250;
    this.lastDamageAge = 99;
    this.missionTime = 0;
    this.missionState = "active"; // "active" | "victory" | "defeated"
    this.kills = 0;

    this._hudAcc = 0;
    // 零 GC 热路径预分配缓冲（矩阵、IK 解算结果、枪械姿态、HUD 快照与脏缓存）
    this._gunMat = new Float32Array(9);
    this._tmpMatA = new Float32Array(9);
    this._tmpMatB = new Float32Array(9);
    this._ikOut = { thighPitch: 0, shinPitch: 0, ky: 0, kz: 0, ay: 0, az: 0 };
    this._lastGunPose = { gx: 0, gy: 0, gz: 0, mat: this._gunMat, sc: 0.67 };
    this._hasGunPose = false;
    this._hudPayload = {
      enabled: true, ammo: 30, magSize: 30, reloading: false,
      hp: 250, maxHp: 250, remJammers: 0, totalJammers: 0,
      remHostiles: 0, totalHostiles: 0, missionState: "active", missionTime: 0,
    };
    this._lastHudSig = "";
    this._bindInputs();
    this.reset();
  }

  _bindInputs() {
    window.addEventListener("mousedown", (e) => {
      if (!this.enabled || !this.fpsCtrl.active) return;
      const onCanvas = e.target === this.fpsCtrl.canvas;
      if (!this.fpsCtrl.pointerLocked && !onCanvas) return;
      if (e.button === 0) {
        this.engaged = true;
        this.mouseDown = true;
      }
      if (e.button === 2) {
        this.engaged = true;
        this.adsHeld = true;
        this.inspectTimer = 0;
      }
    });
    window.addEventListener("mouseup", (e) => {
      if (e.button === 0) this.mouseDown = false;
      if (e.button === 2) this.adsHeld = false;
    });
    window.addEventListener("contextmenu", (e) => {
      if (this.enabled && this.fpsCtrl.active && (this.fpsCtrl.pointerLocked || e.target === this.fpsCtrl.canvas)) {
        e.preventDefault();
      }
    });
    window.addEventListener("keydown", (e) => {
      if (!this.enabled) return;
      if (e.code === "KeyW" || e.code === "KeyA" || e.code === "KeyS" || e.code === "KeyD") {
        if (this.fpsCtrl.active) this.engaged = true;
      }
      if (e.code === "KeyR") this.startReload();
      if (e.code === "KeyV") this.startInspect();
      if (e.code === "KeyT") {
        this.tacLightOn = !this.tacLightOn;
        if (this.audio && this.audio.playFlashlightClick) this.audio.playFlashlightClick();
        this._emitHud();
      }
      if (e.code === "KeyF" && this.missionState !== "active") this.reset();
    });
  }
  setEnabled(flag) {
    this.enabled = !!flag;
    if (!this.enabled) {
      this.mouseDown = false;
      this.touchFire = false;
      this._hideAllDynamic();
      this._flushDynamicBuffer();
    } else {
      this.reset();
    }
    this._emitHud();
  }

  startReload() {
    if (this.reloading || this.missionState !== "active") return;
    if (this.ammo >= this.magSize) {
      // 满弹状态下按 R 自动触发快速战术检视+拉栓展示动画
      this.startInspect();
      return;
    }
    this.reloading = true;
    this.inspectTimer = 0;
    this.reloadTimer = this.reloadDuration;
    this._reloadSlapPlayed = false;
    this._reloadRackPlayed = false;
    if (this.audio && this.audio.playReload) this.audio.playReload();
    this._emitHud();
  }

  startInspect() {
    if (this.reloading || this.inspectTimer > 0) return;
    this.inspectTimer = this.inspectDuration;
    this.adsHeld = false;
    if (this.audio && this.audio.playReload) this.audio.playReload();
  }

  getDynamicFovY() {
    // 机瞄平滑缩放：腰射 57.1° -> 全息 ADS 41.8°（并叠加轻微射击回震）
    const baseFov = Math.PI / 3.15;
    const adsFov = Math.PI / 4.30;
    return baseFov + (adsFov - baseFov) * this.adsFactor + this.recZ * 0.14;
  }

  reset() {
    this.ammo = this.magSize;
    this.reloading = false;
    this.reloadTimer = 0;
    this.fireCooldown = 0;
    this.recZ = 0; this.recZVel = 0; this.recP = 0; this.recPVel = 0; this.recR = 0; this.recRVel = 0;
    this.drawTimer = 0.55;
    this.adsHeld = false;
    this.adsFactor = 0;
    this.muzzleTimer = 0;
    this.playerHp = this.maxHp;
    this.lastDamageAge = 99;
    this.missionTime = 0;
    this.missionState = "active";
    this.engaged = false;
    this.kills = 0;
    const dy = this.deckY;
    // 3 座干扰信标（固定在码头三大战术区域，射击顶部核心或机身均可摧毁）
    this.jammers = [
      { id: 0, x:  2.5, y: dy, z:  1.8, hp: 100, maxHp: 100, alive: true, flash: 0 },
      { id: 1, x: -13.2, y: dy, z: -2.2, hp: 100, maxHp: 100, alive: true, flash: 0 },
      { id: 2, x:  14.2, y: dy, z:  4.2, hp: 100, maxHp: 100, alive: true, flash: 0 },
    ];

    // 5 架巡逻无人机（空中盘旋警戒，发现玩家后减速转向并发射可躲避的高亮红色脉冲弹）
    this.drones = [
      { cx:  2.5, cz:  1.0, r: 7.5, spd:  0.55, ang: 0.4, baseY: dy + 4.4, x:  8, y: dy + 4.4, z:  2, yaw: 0, hp: 55, alive: true, flash: 0, cd: 1.8 },
      { cx: -8.5, cz:  5.5, r: 6.2, spd: -0.62, ang: 2.1, baseY: dy + 3.9, x: -8, y: dy + 3.9, z:  6, yaw: 0, hp: 55, alive: true, flash: 0, cd: 2.4 },
      { cx: 11.5, cz: -2.5, r: 6.8, spd:  0.48, ang: 3.8, baseY: dy + 4.9, x: 12, y: dy + 4.9, z: -2, yaw: 0, hp: 55, alive: true, flash: 0, cd: 3.1 },
      { cx: -2.0, cz: -8.0, r: 8.5, spd: -0.50, ang: 5.0, baseY: dy + 5.2, x: -2, y: dy + 5.2, z: -8, yaw: 0, hp: 65, alive: true, flash: 0, cd: 2.8 },
      { cx:  5.5, cz: 11.0, r: 5.8, spd:  0.66, ang: 1.2, baseY: dy + 3.6, x:  6, y: dy + 3.6, z: 11, yaw: 0, hp: 55, alive: true, flash: 0, cd: 2.0 },
    ];

    // 4 只地面巡逻机器狗（沿码头通道巡逻并追踪压迫玩家，带完整障碍物滑动碰撞）
    this.dogs = [
      { x:  1.8, z:  8.4, yaw: 0.0, hp: 85, alive: true, flash: 0, cd: 2.1, wpIdx: 0, waypoints: [[1.8, 8.4], [6.2, 8.4], [6.2, -1.5], [1.8, -1.5]] },
      { x: -7.5, z:  4.2, yaw: 0.5, hp: 85, alive: true, flash: 0, cd: 2.8, wpIdx: 0, waypoints: [[-7.5, 4.2], [-14.0, 4.2], [-14.0, 9.0], [-7.5, 9.0]] },
      { x: 11.0, z:  1.5, yaw: 1.5, hp: 85, alive: true, flash: 0, cd: 3.2, wpIdx: 0, waypoints: [[11.0, 1.5], [11.0, -7.2], [6.5, -7.2], [6.5, 1.5]] },
      { x: -3.5, z: -3.8, yaw: 3.0, hp: 95, alive: true, flash: 0, cd: 2.5, wpIdx: 0, waypoints: [[-3.5, -3.8], [5.0, -3.8], [5.0, -9.5], [-3.5, -9.5]] },
    ];

    // 2 台 Hero AEG-09 重型双足安保机甲（2-Bone 解析 IK 真屈膝踏步 + 贴地铁蹄 + 双联重炮独立后坐）
    this.mechs = [
      {
        x: -3.2, z: 4.0, yaw: 3.05, torsoYaw: 3.05, hp: 190, maxHp: 190, alive: true, flash: 0,
        cd: 2.4, burstLeft: 0, burstDelay: 0, recoilL: 0, recoilR: 0,
        gaitPhase: 0.0, gaitBlend: 1.0, strafeDir: 1, strafeTimer: 3.5, prevU: [0.0, 0.5],
        wpIdx: 0, waypoints: [[-3.2, 4.0], [-3.2, -3.2], [-9.2, -3.2], [-9.2, 4.0]],
      },
      {
        x: 18.2, z: 10.6, yaw: 1.5, torsoYaw: 1.5, hp: 190, maxHp: 190, alive: true, flash: 0,
        cd: 3.0, burstLeft: 0, burstDelay: 0, recoilL: 0, recoilR: 0,
        gaitPhase: 1.8, gaitBlend: 1.0, strafeDir: -1, strafeTimer: 4.0, prevU: [0.28, 0.78],
        wpIdx: 0, waypoints: [[18.2, 10.6], [18.2, 3.2], [22.2, 3.2], [22.2, 10.6]],
      },
    ];

    // 26 个高亮自发光能量体槽位（玩家子弹轨迹、敌机脉冲弹、爆炸火星）
    // 6 枚物理旋转抛壳弹壳池
    this.casings = Array.from({ length: this.dyn.casingCount || 6 }, () => ({
      active: false, x: 0, y: -99, z: 0, vx: 0, vy: 0, vz: 0,
      yaw: 0, pitch: 0, roll: 0, vyaw: 0, vpitch: 0, vroll: 0, life: 0,
    }));
    this._casingCursor = 0;

    this.bolts = Array.from({ length: this.dyn.boltCount }, () => ({
      active: false, kind: "spark", x: 0, y: -99, z: 0, vx: 0, vy: 0, vz: 0,
      sx: 0.08, sy: 0.08, sz: 0.08, yaw: 0, pitch: 0,
      life: 0, maxLife: 0.2, tint: [1, 0.8, 0.3], emissive: 10.0, damage: 9,
    }));

    this.onMissionEvent("reset");
    this._emitHud();
  }

  _writeSlot160(slot, r00, r10, r20, r01, r11, r21, r02, r12, r22, sx, sy, sz, x, y, z, radius, tint) {
    const isVm = (slot & VM_SLOT_FLAG) !== 0;
    const idx = slot & 0xffff;
    const f = isVm ? this.vmF32 : this.combatF32;
    const u = isVm ? this.vmU32 : this.combatU32;
    const base = idx * OBJ_STRIDE_FLOATS;

    // model (column-major mat4x4)
    f[base]      = r00 * sx; f[base + 1]  = r10 * sx; f[base + 2]  = r20 * sx; f[base + 3]  = 0;
    f[base + 4]  = r01 * sy; f[base + 5]  = r11 * sy; f[base + 6]  = r21 * sy; f[base + 7]  = 0;
    f[base + 8]  = r02 * sz; f[base + 9]  = r12 * sz; f[base + 10] = r22 * sz; f[base + 11] = 0;
    f[base + 12] = x;        f[base + 13] = y;        f[base + 14] = z;        f[base + 15] = 1;

    // normalMat = R * diag(1/sx, 1/sy, 1/sz)
    const isx = sx > 1e-5 ? 1.0 / sx : 1.0;
    const isy = sy > 1e-5 ? 1.0 / sy : 1.0;
    const isz = sz > 1e-5 ? 1.0 / sz : 1.0;
    f[base + 16] = r00 * isx; f[base + 17] = r10 * isx; f[base + 18] = r20 * isx; f[base + 19] = 0;
    f[base + 20] = r01 * isy; f[base + 21] = r11 * isy; f[base + 22] = r21 * isy; f[base + 23] = 0;
    f[base + 24] = r02 * isz; f[base + 25] = r12 * isz; f[base + 26] = r22 * isz; f[base + 27] = 0;
    f[base + 28] = 0;         f[base + 29] = 0;         f[base + 30] = 0;         f[base + 31] = 1;

    // boundingSphere (xyz + radius)
    f[base + 32] = x;
    f[base + 33] = y;
    f[base + 34] = z;
    f[base + 35] = radius;

    // skinInfo: x=0, y=0 (static rig), z=packedRGBTint, w=0
    u[base + 36] = 0;
    u[base + 37] = 0;
    u[base + 38] = tint ? packInstanceTint(tint[0], tint[1], tint[2]) : 0;
    u[base + 39] = 0;
  }

  _writeTransform(slot, x, y, z, yaw, pitch, sx, sy, sz, radius, tint, _emissive = 0.0) {
    const cy = Math.cos(yaw), syaw = Math.sin(yaw);
    const cp = Math.cos(pitch), sp = Math.sin(pitch);
    // R = Ry(yaw) * Rx(pitch)
    this._writeSlot160(
      slot,
      cy, 0, -syaw,
      syaw * sp, cp, cy * sp,
      syaw * cp, -sp, cy * cp,
      sx, sy, sz, x, y, z, radius, tint
    );
  }

  _hideSlot(slot) {
    const isVm = (slot & VM_SLOT_FLAG) !== 0;
    const idx = slot & 0xffff;
    const f = isVm ? this.vmF32 : this.combatF32;
    const u = isVm ? this.vmU32 : this.combatU32;
    const base = idx * OBJ_STRIDE_FLOATS;
    f[base] = 0; f[base + 1] = 0; f[base + 2] = 0; f[base + 3] = 0;
    f[base + 4] = 0; f[base + 5] = 0; f[base + 6] = 0; f[base + 7] = 0;
    f[base + 8] = 0; f[base + 9] = 0; f[base + 10] = 0; f[base + 11] = 0;
    f[base + 12] = 0; f[base + 13] = -900; f[base + 14] = 0; f[base + 15] = 1;
    f[base + 16] = 1; f[base + 17] = 0; f[base + 18] = 0; f[base + 19] = 0;
    f[base + 20] = 0; f[base + 21] = 1; f[base + 22] = 0; f[base + 23] = 0;
    f[base + 24] = 0; f[base + 25] = 0; f[base + 26] = 1; f[base + 27] = 0;
    f[base + 28] = 0; f[base + 29] = 0; f[base + 30] = 0; f[base + 31] = 1;
    f[base + 32] = 0; f[base + 33] = -900; f[base + 34] = 0; f[base + 35] = 0.0;
    u[base + 36] = 0; u[base + 37] = 0; u[base + 38] = 0; u[base + 39] = 0;
  }

  _writeTransformBodyLocalY(slot, x, y, z, bodyYaw, bodyPitch, spinY, sc, radius, tint, _emissive = 0.0) {
    // R = Ry(bodyYaw) * Rx(bodyPitch) * Ry(spinY) — 保证无人机倾斜俯冲时旋翼与涵道 100% 严丝合缝
    const cy = Math.cos(bodyYaw), sy = Math.sin(bodyYaw);
    const cp = Math.cos(bodyPitch), sp = Math.sin(bodyPitch);
    const cs = Math.cos(spinY), ss = Math.sin(spinY);
    const b00 = cy,   b01 = sy * sp, b02 = sy * cp;
    const b10 = 0,    b11 = cp,      b12 = -sp;
    const b20 = -sy,  b21 = cy * sp, b22 = cy * cp;
    this._writeSlot160(
      slot,
      b00 * cs - b02 * ss, b10 * cs - b12 * ss, b20 * cs - b22 * ss,
      b01, b11, b21,
      b00 * ss + b02 * cs, b10 * ss + b12 * cs, b20 * ss + b22 * cs,
      sc, sc, sc, x, y, z, radius, tint
    );
  }

  _writeTransformYPR(slot, x, y, z, yaw, pitch, roll, sx, sy, sz, radius, tint, _emissive = 0.0) {
    // R = Ry(yaw) * Rx(pitch) * Rz(roll) — 支持第一人称换弹侧倾、步态重心横滚与子部件坐标变换
    const cy = Math.cos(yaw), syw = Math.sin(yaw);
    const cp = Math.cos(pitch), sp = Math.sin(pitch);
    const cr = Math.cos(roll), sr = Math.sin(roll);
    const b00 = cy,   b01 = syw * sp, b02 = syw * cp;
    const b10 = 0,    b11 = cp,       b12 = -sp;
    const b20 = -syw, b21 = cy * sp,  b22 = cy * cp;
    this._writeSlot160(
      slot,
      b00 * cr + b01 * sr, b10 * cr + b11 * sr, b20 * cr + b21 * sr,
      -b00 * sr + b01 * cr, -b10 * sr + b11 * cr, -b20 * sr + b21 * cr,
      b02, b12, b22,
      sx, sy, sz, x, y, z, radius, tint
    );
  }

  _writeChildYPR(slot, px, py, pz, yaw, pitch, roll, lx, ly, lz, sc, radius, tint, emissive = 0.0) {
    // 将父级 YPR 坐标系下的局部偏移 (lx, ly, lz) 精确变换到世界坐标并写出同姿态矩阵
    const cy = Math.cos(yaw), syw = Math.sin(yaw);
    const cp = Math.cos(pitch), sp = Math.sin(pitch);
    const cr = Math.cos(roll), sr = Math.sin(roll);
    const b00 = cy,   b01 = syw * sp, b02 = syw * cp;
    const b10 = 0,    b11 = cp,       b12 = -sp;
    const b20 = -syw, b21 = cy * sp,  b22 = cy * cp;
    const r00 = b00 * cr + b01 * sr, r01 = -b00 * sr + b01 * cr, r02 = b02;
    const r10 = b10 * cr + b11 * sr, r11 = -b10 * sr + b11 * cr, r12 = b12;
    const r20 = b20 * cr + b21 * sr, r21 = -b20 * sr + b21 * cr, r22 = b22;
    const wx = px + (r00 * lx + r01 * ly + r02 * lz) * sc;
    const wy = py + (r10 * lx + r11 * ly + r12 * lz) * sc;
    const wz = pz + (r20 * lx + r21 * ly + r22 * lz) * sc;
    this._writeTransformYPR(slot, wx, wy, wz, yaw, pitch, roll, sc, sc, sc, radius, tint, emissive);
  }

  _makeYPRBasis(yaw, pitch, roll, out = this._tmpMatA) {
    const cy = Math.cos(yaw), syw = Math.sin(yaw);
    const cp = Math.cos(pitch), sp = Math.sin(pitch);
    const cr = Math.cos(roll), sr = Math.sin(roll);
    const b00 = cy,   b01 = syw * sp, b02 = syw * cp;
    const b10 = 0,    b11 = cp,       b12 = -sp;
    const b20 = -syw, b21 = cy * sp,  b22 = cy * cp;
    out[0] = b00 * cr + b01 * sr; out[1] = -b00 * sr + b01 * cr; out[2] = b02;
    out[3] = b10 * cr + b11 * sr; out[4] = -b10 * sr + b11 * cr; out[5] = b12;
    out[6] = b20 * cr + b21 * sr; out[7] = -b20 * sr + b21 * cr; out[8] = b22;
    return out;
  }

  _writeMat3Pos(slot, x, y, z, m, sc, radius, tint, _emissive = 0.0) {
    this._writeSlot160(
      slot,
      m[0], m[3], m[6],
      m[1], m[4], m[7],
      m[2], m[5], m[8],
      sc, sc, sc, x, y, z, radius, tint
    );
  }

  _mulMat3(a, b, out = this._tmpMatB) {
    out[0] = a[0]*b[0]+a[1]*b[3]+a[2]*b[6]; out[1] = a[0]*b[1]+a[1]*b[4]+a[2]*b[7]; out[2] = a[0]*b[2]+a[1]*b[5]+a[2]*b[8];
    out[3] = a[3]*b[0]+a[4]*b[3]+a[5]*b[6]; out[4] = a[3]*b[1]+a[4]*b[4]+a[5]*b[7]; out[5] = a[3]*b[2]+a[4]*b[5]+a[5]*b[8];
    out[6] = a[6]*b[0]+a[7]*b[3]+a[8]*b[6]; out[7] = a[6]*b[1]+a[7]*b[4]+a[8]*b[7]; out[8] = a[6]*b[2]+a[7]*b[5]+a[8]*b[8];
    return out;
  }

  _writeChildLocalRot(slot, px, py, pz, pMat, lx, ly, lz, lYaw, lPitch, lRoll, sc, radius, tint, emissive = 0.0) {
    const wx = px + (pMat[0] * lx + pMat[1] * ly + pMat[2] * lz) * sc;
    const wy = py + (pMat[3] * lx + pMat[4] * ly + pMat[5] * lz) * sc;
    const wz = pz + (pMat[6] * lx + pMat[7] * ly + pMat[8] * lz) * sc;
    const lMat = this._makeYPRBasis(lYaw, lPitch, lRoll, this._tmpMatA);
    const wMat = this._mulMat3(pMat, lMat, this._tmpMatB);
    this._writeMat3Pos(slot, wx, wy, wz, wMat, sc, radius, tint, emissive);
  }

  _writeLeftForearmAim(slot, px, py, pz, pMat, wxL, wyL, wzL, exL, eyL, ezL, sc, radius, tint) {
    // 2 点实时解析肘-腕瞄准矩阵：前臂局部 +Z 严格从腕部 W 指向左下镜头外肘部 E，绝不穿模变形！
    let dx = exL - wxL, dy = eyL - wyL, dz = ezL - wzL;
    const len = Math.hypot(dx, dy, dz) || 1.0;
    const zx = dx / len, zy = dy / len, zz = dz / len;
    // upHint = (0, 1, 0) -> X = normalize(cross(up, Z)), Y = cross(Z, X)
    let xx = zz, xy = 0.0, xz = -zx;
    const xl = Math.hypot(xx, xy, xz) || 1.0;
    xx /= xl; xz /= xl;
    const yx = zy * xz - zz * xy;
    const yy = zz * xx - zx * xz;
    const yz = zx * xy - zy * xx;
    const lMat = this._tmpMatA;
    lMat[0] = xx; lMat[1] = yx; lMat[2] = zx;
    lMat[3] = xy; lMat[4] = yy; lMat[5] = zy;
    lMat[6] = xz; lMat[7] = yz; lMat[8] = zz;
    const wMat = this._mulMat3(pMat, lMat, this._tmpMatB);
    const wx = px + (pMat[0] * wxL + pMat[1] * wyL + pMat[2] * wzL) * sc;
    const wy = py + (pMat[3] * wxL + pMat[4] * wyL + pMat[5] * wzL) * sc;
    const wz = pz + (pMat[6] * wxL + pMat[7] * wyL + pMat[8] * wzL) * sc;
    this._writeMat3Pos(slot, wx, wy, wz, wMat, sc, radius, tint, 0.0);
  }

  _solveMechLegIK(hipY, footY, footZ) {
    // 2-Bone 解析逆向动力学：精确锁死髋->膝->踝闭环零缝隙，膝盖正向 (-Z) 自然弯曲（零 GC 复用输出对象）
    const L1 = MECH_IK_PARAMS.thighLen;
    const L2 = MECH_IK_PARAMS.shinLen;
    const dy = footY - hipY;
    const dz = footZ;
    const rawD = Math.hypot(dz, dy) || 0.001;
    const D = Math.max(0.32, Math.min(L1 + L2 - 0.015, rawD));
    const baseAng = Math.atan2(-dz, -dy);
    const cosA = Math.max(-1.0, Math.min(1.0, (L1 * L1 + D * D - L2 * L2) / (2.0 * L1 * D)));
    const alpha = Math.acos(cosA);
    const thighPitch = baseAng + alpha;
    const ky = hipY - L1 * Math.cos(thighPitch);
    const kz = -L1 * Math.sin(thighPitch);
    const ayEff = hipY + (dy / rawD) * D;
    const azEff = (dz / rawD) * D;
    const shinPitch = Math.atan2(-(azEff - kz), -(ayEff - ky));
    const o = this._ikOut;
    o.thighPitch = thighPitch; o.shinPitch = shinPitch;
    o.ky = ky; o.kz = kz; o.ay = ayEff; o.az = azEff;
    return o;
  }

  _hideAllDynamic() {
    const d = this.dyn;
    this._hideSlot(d.rifleSlot);
    this._hideSlot(d.rifleAccentSlot);
    this._hideSlot(d.rifleBoltSlot);
    this._hideSlot(d.rifleMagSlot);
    this._hideSlot(d.rifleRightArmSlot);
    this._hideSlot(d.rifleLeftArmSlot);
    this._hideSlot(d.rifleLeftHandSlot);
    this._hideSlot(d.rifleStencilSlot);
    this._hideSlot(d.rifleGlassSlot);
    this._hideSlot(d.rifleGlowSlot);
    for (let i = 0; i < (d.casingCount || 0); i++) this._hideSlot(d.casingBaseSlot + i);
    if (d.muzzleLightIdx !== undefined && this.sceneData.lights[d.muzzleLightIdx]) this.sceneData.lights[d.muzzleLightIdx].intensity = 0;
    if (d.tacLightIdx !== undefined && this.sceneData.lights[d.tacLightIdx]) this.sceneData.lights[d.tacLightIdx].intensity = 0;
    this._hideSlot(d.muzzleSlot);
    for (let i = 0; i < d.jammerCount; i++) {
      this._hideSlot(d.jammerBaseSlot + i);
      this._hideSlot(d.jammerAccentBaseSlot + i);
      this._hideSlot(d.jammerRingBaseSlot + i);
      this._hideSlot(d.jammerCoreBaseSlot + i);
    }
    for (let i = 0; i < d.droneCount; i++) {
      this._hideSlot(d.droneBaseSlot + i);
      this._hideSlot(d.droneDetailBaseSlot + i);
      this._hideSlot(d.droneEyeBaseSlot + i);
      for (let r = 0; r < 4; r++) this._hideSlot(d.droneRotorBaseSlot + i * 4 + r);
    }
    for (let i = 0; i < d.dogCount; i++) {
      this._hideSlot(d.dogBaseSlot + i);
      this._hideSlot(d.dogAccentBaseSlot + i);
      this._hideSlot(d.dogTurretBaseSlot + i);
      this._hideSlot(d.dogEyeBaseSlot + i);
      for (let l = 0; l < 4; l++) this._hideSlot(d.dogLegBaseSlot + i * 4 + l);
    }
    for (let i = 0; i < d.mechCount; i++) {
      this._hideSlot(d.mechPelvisBaseSlot + i);
      this._hideSlot(d.mechTorsoBaseSlot + i);
      this._hideSlot(d.mechAccentBaseSlot + i);
      this._hideSlot(d.mechEyeBaseSlot + i);
      this._hideSlot(d.mechGlassBaseSlot + i);
      for (let l = 0; l < 2; l++) {
        this._hideSlot(d.mechCannonBaseSlot + i * 2 + l);
        this._hideSlot(d.mechThighBaseSlot + i * 2 + l);
        this._hideSlot(d.mechShinBaseSlot + i * 2 + l);
        this._hideSlot(d.mechFootBaseSlot + i * 2 + l);
        this._hideSlot(d.mechPistonBaseSlot + i * 2 + l);
      }
    }
    for (let i = 0; i < d.boltCount; i++) this._hideSlot(d.boltBaseSlot + i);
  }

  _spawnBolt(cfg) {
    for (let i = 0; i < this.bolts.length; i++) {
      if (!this.bolts[i].active) {
        Object.assign(this.bolts[i], { active: true }, cfg);
        return;
      }
    }
    Object.assign(this.bolts[0], { active: true }, cfg);
  }

  _spawnSparks(x, y, z, count, color, speed = 6.5) {
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const up = 0.25 + Math.random() * 0.95;
      const spd = speed * (0.45 + Math.random() * 0.85);
      this._spawnBolt({
        kind: "spark",
        x, y, z,
        vx: Math.cos(a) * spd,
        vy: up * spd,
        vz: Math.sin(a) * spd,
        sx: 0.075, sy: 0.075, sz: 0.14,
        yaw: a, pitch: 0,
        life: 0.22 + Math.random() * 0.26,
        maxLife: 0.48,
        tint: color,
        emissive: 14.0,
      });
    }
  }

  _firePlayerWeapon(eye, yaw, pitch) {
    if (this.ammo <= 0) {
      this.startReload();
      return;
    }
    this.ammo--;
    this.fireCooldown = 0.102; // ~9.8 发/秒
    const adsDamp = 1.0 - this.adsFactor * 0.52;
    this.recZVel += 1.05 * adsDamp;
    this.recPVel += (1.85 + Math.random() * 0.45) * adsDamp;
    this.recRVel += (Math.random() - 0.5) * 3.4 * adsDamp;
    this.boltRecip = 1.0;
    this.inspectTimer = 0;
    this.muzzleTimer = 0.050;
    // 轻微真实枪口上跳（ADS 下稳枪一半以上）
    this.fpsCtrl.pitch = Math.min(1.40, this.fpsCtrl.pitch + 0.0078 * adsDamp);
    this.fpsCtrl.yaw += (Math.random() - 0.5) * 0.0032 * adsDamp;

    // 从右侧抛壳窗弹出物理旋转金黄弹壳！
    if (this.casings && this.casings.length > 0 && this._hasGunPose) {
      const c = this.casings[this._casingCursor];
      this._casingCursor = (this._casingCursor + 1) % this.casings.length;
      const gp = this._lastGunPose;
      const m = gp.mat, sc = gp.sc;
      const ex = 0.048, ey = 0.034, ez = -0.095;
      c.active = true;
      c.x = gp.gx + (m[0]*ex + m[1]*ey + m[2]*ez) * sc;
      c.y = gp.gy + (m[3]*ex + m[4]*ey + m[5]*ez) * sc;
      c.z = gp.gz + (m[6]*ex + m[7]*ey + m[8]*ez) * sc;
      const rSpd = 1.85 + Math.random() * 0.65;
      const uSpd = 1.45 + Math.random() * 0.55;
      const bSpd = 0.35 + Math.random() * 0.35;
      c.vx = m[0]*rSpd + m[1]*uSpd + m[2]*bSpd + this.fpsCtrl.vel[0] * 0.5;
      c.vy = m[3]*rSpd + m[4]*uSpd + m[5]*bSpd;
      c.vz = m[6]*rSpd + m[7]*uSpd + m[8]*bSpd + this.fpsCtrl.vel[2] * 0.5;
      c.yaw = yaw; c.pitch = pitch; c.roll = 0;
      c.vyaw = (Math.random() - 0.5) * 28;
      c.vpitch = 16 + Math.random() * 18;
      c.vroll = (Math.random() - 0.5) * 32;
      c.life = 0.72;
    }
    if (this.audio && this.audio.playGunshot) this.audio.playGunshot();

    const fx = -Math.sin(yaw) * Math.cos(pitch);
    const fy =  Math.sin(pitch);
    const fz = -Math.cos(yaw) * Math.cos(pitch);

    // 先测静态掩体遮挡距离，防止穿墙击杀
    let wallDist = 130.0;
    for (let i = 0; i < this.colliders.length; i++) {
      const t = rayOBBDist(eye[0], eye[1], eye[2], fx, fy, fz, this.colliders[i]);
      if (t > 0 && t < wallDist) wallDist = t;
    }

    let bestDist = wallDist;
    let hitType = null;
    let hitTarget = null;

    // 1. 判定信标（基座 + 能量核心）
    for (const j of this.jammers) {
      if (!j.alive) continue;
      const t = raySphereDist(eye[0], eye[1], eye[2], fx, fy, fz, j.x, j.y + 1.55, j.z, 1.05);
      if (t > 0 && t < bestDist) { bestDist = t; hitType = "jammer"; hitTarget = j; }
    }
    // 2. 判定空中无人机
    for (const dr of this.drones) {
      if (!dr.alive) continue;
      const t = raySphereDist(eye[0], eye[1], eye[2], fx, fy, fz, dr.x, dr.y, dr.z, 0.92);
      if (t > 0 && t < bestDist) { bestDist = t; hitType = "drone"; hitTarget = dr; }
    }
    // 3. 判定地面机器狗
    for (const dg of this.dogs) {
      if (!dg.alive) continue;
      const t = raySphereDist(eye[0], eye[1], eye[2], fx, fy, fz, dg.x, this.deckY + 0.62, dg.z, 0.85);
      if (t > 0 && t < bestDist) { bestDist = t; hitType = "dog"; hitTarget = dg; }
    }
    // 4. 判定 AEG-09 重型双足安保机甲（上身主装甲球 + 双足底盘球双重判定）
    for (const mc of this.mechs) {
      if (!mc.alive) continue;
      const tUp = raySphereDist(eye[0], eye[1], eye[2], fx, fy, fz, mc.x, this.deckY + 1.92, mc.z, 0.98);
      if (tUp > 0 && tUp < bestDist) { bestDist = tUp; hitType = "mech"; hitTarget = mc; }
      const tLo = raySphereDist(eye[0], eye[1], eye[2], fx, fy, fz, mc.x, this.deckY + 0.82, mc.z, 0.82);
      if (tLo > 0 && tLo < bestDist) { bestDist = tLo; hitType = "mech"; hitTarget = mc; }
    }

    const hx = eye[0] + fx * bestDist;
    const hy = eye[1] + fy * bestDist;
    const hz = eye[2] + fz * bestDist;

    // 从枪口向命中点射出高亮琥珀曳光弹
    const rx = Math.cos(yaw), rz = -Math.sin(yaw);
    const ux = -Math.sin(yaw) * -Math.sin(pitch);
    const uy =  Math.cos(pitch);
    const uz = -Math.cos(yaw) * -Math.sin(pitch);
    const mx = eye[0] + rx * 0.24 - ux * 0.16 + fx * 0.72;
    const my = eye[1] - uy * 0.16 + fy * 0.72;
    const mz = eye[2] + rz * 0.24 - uz * 0.16 + fz * 0.72;
    const bdx = hx - mx, bdy = hy - my, bdz = hz - mz;
    const bLen = Math.hypot(bdx, bdy, bdz) || 1;
    const boltSpd = 95.0;
    this._spawnBolt({
      kind: "tracer",
      x: mx + (bdx / bLen) * 1.4,
      y: my + (bdy / bLen) * 1.4,
      z: mz + (bdz / bLen) * 1.4,
      vx: (bdx / bLen) * boltSpd,
      vy: (bdy / bLen) * boltSpd,
      vz: (bdz / bLen) * boltSpd,
      sx: 0.032, sy: 0.032, sz: 1.65,
      yaw: Math.atan2(-bdx, -bdz),
      pitch: Math.asin(Math.max(-0.98, Math.min(0.98, bdy / bLen))),
      life: Math.min(0.32, Math.max(0.03, (bLen - 1.2) / boltSpd)),
      maxLife: 0.32,
      tint: [1.0, 0.82, 0.34],
      emissive: 18.0,
    });

    if (hitTarget) {
      hitTarget.hp -= 28;
      hitTarget.flash = 0.12;
      const killed = hitTarget.hp <= 0;
      if (killed) {
        hitTarget.alive = false;
        this.kills++;
        this._spawnSparks(hx, hy, hz, hitType === "mech" ? 9 : 6, hitType === "jammer" ? [0.4, 0.95, 1.0] : (hitType === "mech" ? [1.0, 0.58, 0.14] : [1.0, 0.45, 0.12]), hitType === "mech" ? 9.0 : 7.5);
        if (this.audio && this.audio.playExplosion) this.audio.playExplosion();
        this._checkMissionVictory();
      } else {
        this._spawnSparks(hx, hy, hz, 2, [1.0, 0.78, 0.30], 5.0);
      }
      if (this.audio && this.audio.playHitMarker) this.audio.playHitMarker(killed);
      this.onHitMarker(killed);
    } else if (bestDist < 125.0) {
      this._spawnSparks(hx, hy, hz, 2, [0.95, 0.86, 0.68], 4.2);
    }

    if (this.ammo === 0) this.startReload();
    this._emitHud();
  }

  _fireEnemyBolt(sx, sy, sz, tx, ty, tz, heavy = false) {
    const dx = tx - sx, dy = ty - sy, dz = tz - sz;
    const len = Math.hypot(dx, dy, dz) || 1;
    const spd = heavy ? 19.0 : 21.0;
    this._spawnBolt({
      kind: "enemy",
      x: sx + (dx / len) * (heavy ? 0.95 : 0.65),
      y: sy + (dy / len) * (heavy ? 0.95 : 0.65),
      z: sz + (dz / len) * (heavy ? 0.95 : 0.65),
      vx: (dx / len) * spd,
      vy: (dy / len) * spd,
      vz: (dz / len) * spd,
      sx: heavy ? 0.115 : 0.085, sy: heavy ? 0.115 : 0.085, sz: heavy ? 0.85 : 0.62,
      yaw: Math.atan2(-dx, -dz),
      pitch: Math.asin(Math.max(-0.98, Math.min(0.98, dy / len))),
      life: 2.4,
      maxLife: 2.4,
      tint: heavy ? [1.0, 0.46, 0.08] : [1.0, 0.18, 0.12],
      emissive: heavy ? 16.0 : 14.0,
      damage: heavy ? 13 : 9,
    });
    if (this.audio && this.audio.playEnemyShot) this.audio.playEnemyShot();
  }

  _checkMissionVictory() {
    if (this.missionState !== "active") return;
    const remJammers = this.jammers.filter(j => j.alive).length;
    const remHostiles = this.drones.filter(d => d.alive).length + this.dogs.filter(d => d.alive).length + this.mechs.filter(m => m.alive).length;
    if (remJammers === 0 && remHostiles === 0) {
      this.missionState = "victory";
      if (this.audio && this.audio.playVictory) this.audio.playVictory();
      this.onMissionEvent("victory", { time: this.missionTime, kills: this.kills });
    }
  }

  _resolveDogCollision(dg, r = 0.58) {
    for (let i = 0; i < this.colliders.length; i++) {
      const c = this.colliders[i];
      if (this.deckY + 1.1 < c.minY || this.deckY > c.maxY - 0.1) continue;
      const px = dg.x - c.cx, pz = dg.z - c.cz;
      const lx =  px * c.cosR - pz * c.sinR;
      const lz =  px * c.sinR + pz * c.cosR;
      const clx = Math.max(-c.hx, Math.min(c.hx, lx));
      const clz = Math.max(-c.hz, Math.min(c.hz, lz));
      const dx = lx - clx, dz = lz - clz;
      const d2 = dx * dx + dz * dz;
      if (d2 < r * r && d2 > 1e-6) {
        const d = Math.sqrt(d2);
        const pen = r - d;
        const pushX = (dx / d) * pen, pushZ = (dz / d) * pen;
        dg.x +=  pushX * c.cosR + pushZ * c.sinR;
        dg.z += -pushX * c.sinR + pushZ * c.cosR;
      }
    }
    dg.x = Math.max(this.bounds.minX + r, Math.min(this.bounds.maxX - r, dg.x));
    dg.z = Math.max(this.bounds.minZ + r, Math.min(this.bounds.maxZ - r, dg.z));
  }

  _emitHud(force = false) {
    let remJammers = 0;
    for (let i = 0; i < this.jammers.length; i++) if (this.jammers[i].alive) remJammers++;
    let remHostiles = 0;
    for (let i = 0; i < this.drones.length; i++) if (this.drones[i].alive) remHostiles++;
    for (let i = 0; i < this.dogs.length; i++) if (this.dogs[i].alive) remHostiles++;
    for (let i = 0; i < this.mechs.length; i++) if (this.mechs[i].alive) remHostiles++;
    const hpInt = Math.ceil(this.playerHp);
    const secInt = Math.floor(this.missionTime);
    const sig = `${this.enabled ? 1 : 0}|${this.ammo}|${this.reloading ? 1 : 0}|${hpInt}|${remJammers}|${remHostiles}|${this.missionState}|${secInt}`;
    if (!force && sig === this._lastHudSig) return;
    this._lastHudSig = sig;
    const p = this._hudPayload;
    p.enabled = this.enabled;
    p.ammo = this.ammo;
    p.magSize = this.magSize;
    p.reloading = this.reloading;
    p.hp = hpInt;
    p.maxHp = this.maxHp;
    p.remJammers = remJammers;
    p.totalJammers = this.jammers.length;
    p.remHostiles = remHostiles;
    p.totalHostiles = this.drones.length + this.dogs.length + this.mechs.length;
    p.missionState = this.missionState;
    p.missionTime = this.missionTime;
    this.onHudUpdate(p);
  }

  _syncBlendBoundsAndUpload(obj) {
    if (!obj || !obj.gpu) return;
    const g = obj.gpu;
    const f = g.objF32;
    const blends = g.blendItems;
    for (let k = 0; k < blends.length; k++) {
      const rec = blends[k];
      const b = rec.objectIdx * OBJ_STRIDE_FLOATS;
      rec.cx = f[b + 32];
      rec.cy = f[b + 33];
      rec.cz = f[b + 34];
      rec.radius = f[b + 35];
    }
    obj.uploadExternalTransforms(false);
  }

  _flushDynamicBuffer() {
    this._syncBlendBoundsAndUpload(this.combatObj);
    this._syncBlendBoundsAndUpload(this.vmObj);
  }
  update(dt, eye, camMode, time) {
    if (!this.enabled) return;

    if (this.fpsCtrl.pointerLocked || this.touchFire || Math.hypot(this.fpsCtrl.vel[0], this.fpsCtrl.vel[2]) > 0.25) {
      this.engaged = true;
    }

    if (this.missionState === "active") {
      if (this.engaged) this.missionTime += dt;
      this.lastDamageAge += dt;
      if (this.lastDamageAge > 3.0 && this.playerHp < this.maxHp) {
        this.playerHp = Math.min(this.maxHp, this.playerHp + dt * 22.0);
      }
    }
    if (this.reloading) {
      this.reloadTimer -= dt;
      const p = 1.0 - Math.max(0, this.reloadTimer) / this.reloadDuration;
      if (p >= 0.64 && !this._reloadSlapPlayed) {
        this._reloadSlapPlayed = true;
        this.reloadBump = 1.0; // 新弹匣推锁到位清脆震动！
        this.recPVel += 1.45;
        if (this.audio && this.audio.playMagClick) this.audio.playMagClick();
      }
      if (p >= 0.76 && !this._reloadRackPlayed) {
        this._reloadRackPlayed = true;
        if (this.audio && this.audio.playBoltRack) this.audio.playBoltRack();
      }
      if (this.reloadTimer <= 0) {
        this.reloading = false;
        this.ammo = this.magSize;
        this._emitHud();
      }
    }
    if (this.inspectTimer > 0) {
      this.inspectTimer = Math.max(0, this.inspectTimer - dt);
    }
    if (this.drawTimer > 0) {
      this.drawTimer = Math.max(0, this.drawTimer - dt);
    }

    // 2nd-Order Spring-Damper 物理后坐力解算（零 GC 标量原地步进）
    this.recZVel += (-260.0 * this.recZ - 25.0 * this.recZVel) * dt;
    this.recZ = Math.max(-0.02, Math.min(0.085, this.recZ + this.recZVel * dt));
    this.recPVel += (-220.0 * this.recP - 22.0 * this.recPVel) * dt;
    this.recP = Math.max(-0.06, Math.min(0.22, this.recP + this.recPVel * dt));
    this.recRVel += (-190.0 * this.recR - 20.0 * this.recRVel) * dt;
    this.recR = Math.max(-0.18, Math.min(0.18, this.recR + this.recRVel * dt));

    this.fireCooldown = Math.max(0, this.fireCooldown - dt);
    this.boltRecip *= Math.exp(-dt * 28.0);
    this.reloadBump *= Math.exp(-dt * 16.0);
    this.muzzleTimer = Math.max(0, this.muzzleTimer - dt);

    // 右键 ADS 平滑插值 + 鼠标灵敏度联动 + 奔跑过渡
    const wantAds = (this.adsHeld || this.touchAds) && camMode === "fps" && !this.reloading && this.inspectTimer <= 0 && this.drawTimer <= 0.15;
    this.adsFactor += ((wantAds ? 1.0 : 0.0) - this.adsFactor) * Math.min(1, dt * 14.5);
    this.fpsCtrl.adsSensScale = 1.0 - this.adsFactor * 0.40;

    const wantFire = (this.mouseDown || this.touchFire) && camMode === "fps" && this.missionState === "active";
    const wantSprint = this.fpsCtrl.isSprinting && !wantAds && !wantFire && !this.reloading && this.inspectTimer <= 0 && camMode === "fps";
    this.sprintFactor += ((wantSprint ? 1.0 : 0.0) - this.sprintFactor) * Math.min(1, dt * 9.5);

    if (wantFire && !this.reloading && this.drawTimer <= 0.1 && this.fireCooldown <= 0) {
      this._firePlayerWeapon(eye, this.fpsCtrl.yaw, this.fpsCtrl.pitch);
    }

    const d = this.dyn;

    // ---------------- 1. 第一人称 M41-APEIRON Mk.II + 解剖级双臂双手 + ADS/奔跑/防穿墙/抛壳 ----------------
    if (camMode === "fps") {
      const yaw = this.fpsCtrl.yaw;
      const pitch = this.fpsCtrl.pitch;
      const fx = -Math.sin(yaw) * Math.cos(pitch);
      const fy =  Math.sin(pitch);
      const fz = -Math.cos(yaw) * Math.cos(pitch);
      const rx =  Math.cos(yaw), rz = -Math.sin(yaw);
      const ux =  Math.sin(yaw) * Math.sin(pitch);
      const uy =  Math.cos(pitch);
      const uz =  Math.cos(yaw) * Math.sin(pitch);

      // 鼠标甩枪惯性滞后（Mouse-Look Inertia Sway）
      let dYaw = yaw - this._prevYaw;
      while (dYaw > Math.PI) dYaw -= Math.PI * 2;
      while (dYaw < -Math.PI) dYaw += Math.PI * 2;
      const dPitch = pitch - this._prevPitch;
      this._prevYaw = yaw;
      this._prevPitch = pitch;
      const invDt = 1.0 / Math.max(dt, 0.004);
      const adsSwayDamp = 1.0 - this.adsFactor * 0.72;
      const targetSwayY = Math.max(-0.085, Math.min(0.085, -dYaw * invDt * 0.022)) * adsSwayDamp;
      const targetSwayP = Math.max(-0.065, Math.min(0.065, -dPitch * invDt * 0.018)) * adsSwayDamp;
      const targetSwayR = Math.max(-0.11,  Math.min(0.11,   dYaw * invDt * 0.032)) * adsSwayDamp;
      this.swayY += (targetSwayY - this.swayY) * Math.min(1, dt * 11.0);
      this.swayP += (targetSwayP - this.swayP) * Math.min(1, dt * 11.0);
      this.swayR += (targetSwayR - this.swayR) * Math.min(1, dt * 11.0);

      // 墙面贴近防穿模收枪检测（Wall-Proximity Tactical Tuck，像现代战争/严阵以待一样防枪管穿集装箱！）
      let nearWall = 1.0;
      for (let i = 0; i < this.colliders.length; i++) {
        const tW = rayOBBDist(eye[0], eye[1], eye[2], fx, fy, fz, this.colliders[i]);
        if (tW > 0 && tW < nearWall) nearWall = tW;
      }
      const targetTuck = (nearWall < 0.88 && !this.reloading) ? Math.max(0, Math.min(1, (0.88 - nearWall) / 0.42)) : 0.0;
      this.wallTuck += (targetTuck - this.wallTuck) * Math.min(1, dt * 12.0);

      // 侧移惯性倾斜 + 脚步同步 8 字形自然摆动 + 跳跃/落地弹性沉降
      const moveSpd = Math.hypot(this.fpsCtrl.vel[0], this.fpsCtrl.vel[2]);
      const moveNorm = Math.min(1.0, moveSpd / 5.2);
      const strafeVel = this.fpsCtrl.vel[0] * rx + this.fpsCtrl.vel[2] * rz;
      const targetStrafeRoll = Math.max(-0.085, Math.min(0.085, -strafeVel * 0.016)) * (1.0 - this.adsFactor * 0.65);
      this._strafeRoll += (targetStrafeRoll - this._strafeRoll) * Math.min(1, dt * 10.0);

      const bobScale = (1.0 - this.adsFactor * 0.80);
      const bPh = this.fpsCtrl._bobPhase || (time * 7.6);
      const swayX = Math.sin(bPh * 0.5) * moveNorm * 0.014 * bobScale;
      const swayY = (Math.abs(Math.cos(bPh * 0.5)) * moveNorm * 0.011 + Math.sin(time * 1.75) * 0.0022) * bobScale;
      const airOffset = this.fpsCtrl.grounded ? -(this.fpsCtrl.landingDip || 0) * 0.24 : Math.max(-0.03, Math.min(0.03, -this.fpsCtrl.vel[1] * 0.004));

      // 奔跑高戒备斜枪节奏（Sprint Tactical Cant）
      const spf = this.sprintFactor;
      const sprintBobX = Math.sin(bPh * 0.5) * 0.024 * spf;
      const sprintBobY = Math.abs(Math.cos(bPh * 0.5)) * 0.020 * spf;
      const sprintYaw   =  0.48 * spf + Math.sin(bPh * 0.5) * 0.055 * spf;
      const sprintPitch = -0.18 * spf - Math.cos(bPh) * 0.032 * spf;
      const sprintRoll  =  0.34 * spf;

      // 切枪上提动画（Equip Draw）
      const drawT = sstep(0.0, 0.55, this.drawTimer);
      const drawPitch = -0.52 * drawT;
      const drawRoll  =  0.32 * drawT;
      const drawDrop  =  0.16 * drawT;

      // 6 阶段战术换弹 / 双面炫技检视曲线 + 独立左腕旋转！
      let relPitch = 0.0, relRoll = 0.0, relYawOff = 0.0, relDrop = 0.0, relRight = 0.0, relFwd = 0.0;
      let magOffY = 0.0, magOffZ = 0.0;
      let boltPullZ = this.boltRecip * 0.078;

      let hxL = -0.050, hyL = -0.026, hzL = -0.246;
      let hYawL = 0.0, hPitchL = 0.0, hRollL = 0.0;

      if (this.reloading) {
        const p = 1.0 - Math.max(0, this.reloadTimer) / this.reloadDuration;
        const pose = sstep(0.0, 0.14, p) * (1.0 - sstep(0.88, 1.0, p));
        relRoll   = -0.52 * pose;
        relPitch  =  0.22 * pose;
        relYawOff =  0.14 * pose;
        relDrop   =  0.022 * pose;
        relRight  = -0.052 * pose;
        relFwd    = -0.025 * pose;

        // 阶段 2 (0.14..0.38): 旧弹匣向下斜拔脱离；阶段 3 (0.42..0.66): 新弹匣对准推入并震枪卡锁
        if (p >= 0.14 && p < 0.40) {
          const tEj = sstep(0.15, 0.38, p);
          magOffY = -0.38 * tEj;
          magOffZ = -0.08 * tEj;
        } else if (p >= 0.40 && p < 0.68) {
          const tIn = 1.0 - sstep(0.43, 0.65, p);
          magOffY = -0.38 * tIn;
          magOffZ = -0.08 * tIn;
        }
        // 阶段 5 (0.72..0.90): 左手钩住左侧橙色拉机柄向后猛拉上膛并清脆释放！
        if (p >= 0.72 && p <= 0.90) {
          const pullUp = sstep(0.73, 0.81, p);
          const snapFwd = 1.0 - sstep(0.83, 0.88, p);
          boltPullZ = Math.max(boltPullZ, 0.092 * pullUp * snapFwd);
        }

        // 左手全过程精确轨迹与独立手腕旋转（战术工业 级侧面托握腕锚校准版）
        if (p < 0.15) {
          const t = sstep(0.0, 0.15, p);
          hxL = lerp(-0.050, -0.030, t); hyL = lerp(-0.026, -0.165, t); hzL = lerp(-0.246, -0.112, t);
          hRollL = lerp(0.0, -0.38, t); hPitchL = lerp(0.0, 0.22, t);
        } else if (p < 0.67) {
          hxL = -0.030; hyL = -0.165 + magOffY; hzL = -0.112 + magOffZ;
          hRollL = -0.38; hPitchL = 0.22;
        } else if (p < 0.91) {
          const tR = sstep(0.67, 0.73, p);
          const tB = sstep(0.86, 0.91, p);
          const tx = lerp(-0.030, -0.084, tR), ty = lerp(-0.165, 0.024, tR), tz = lerp(-0.112, -0.090 + boltPullZ, tR);
          const tr = lerp(-0.38, 0.40, tR), tp = lerp(0.22, -0.10, tR), tyw = lerp(0.0, 0.16, tR);
          hxL = lerp(tx, -0.050, tB); hyL = lerp(ty, -0.026, tB); hzL = lerp(tz, -0.246, tB);
          hRollL = lerp(tr, 0.0, tB); hPitchL = lerp(tp, 0.0, tB); hYawL = lerp(tyw, 0.0, tB);
        }
      } else if (this.inspectTimer > 0) {
        // 双面深度武器检视（V）：先左倾展示 FDE 激光+OLED 屏+紫铜线圈 -> 右翻展示抛壳窗+偏转块+SureFire 枪灯 -> 左手拉栓！
        const p = 1.0 - this.inspectTimer / this.inspectDuration;
        if (p < 0.42) {
          const w = sstep(0.0, 0.14, p) * (1.0 - sstep(0.32, 0.42, p));
          relRoll = -0.68 * w; relPitch = 0.15 * w; relYawOff = 0.34 * w; relRight = -0.072 * w; relFwd = -0.045 * w;
        } else if (p < 0.72) {
          const w = sstep(0.42, 0.52, p) * (1.0 - sstep(0.64, 0.72, p));
          relRoll = 0.62 * w; relPitch = 0.14 * w; relYawOff = -0.36 * w; relRight = -0.055 * w; relFwd = -0.035 * w;
        } else {
          const w = sstep(0.72, 0.78, p) * (1.0 - sstep(0.92, 1.0, p));
          relRoll = -0.45 * w; relPitch = 0.18 * w; relYawOff = 0.18 * w; relRight = -0.055 * w;
          const pull = sstep(0.77, 0.84, p) * (1.0 - sstep(0.86, 0.91, p));
          boltPullZ = Math.max(boltPullZ, 0.088 * pull);
          const reach = sstep(0.72, 0.77, p) * (1.0 - sstep(0.90, 0.98, p));
          hxL = lerp(-0.050, -0.084, reach); hyL = lerp(-0.026, 0.024, reach); hzL = lerp(-0.246, -0.090 + boltPullZ, reach);
          hRollL = 0.42 * reach; hYawL = 0.18 * reach;
        }
      }

      // 混合腰射位姿（对标并超越 战术工业 沉稳压迫感构图）与 右键 ADS 精准对齐全息镜片位姿
      const gunSc = 0.67;
      const hipRight = 0.190, hipDown = -0.148, hipFwd = 0.348;
      const adsRight = 0.000, adsDown = -0.123 * gunSc, adsFwd = 0.245;

      const baseRight = lerp(hipRight, adsRight, this.adsFactor);
      const baseDown  = lerp(hipDown,  adsDown,  this.adsFactor);
      const baseFwd   = lerp(hipFwd,   adsFwd,   this.adsFactor);

      const tuckFwd   = -0.14 * this.wallTuck;
      const tuckPitch =  0.38 * this.wallTuck;
      const tuckRoll  =  0.22 * this.wallTuck;

      const rightOff = baseRight + swayX + sprintBobX + relRight - 0.065 * spf - this.swayY * 0.24;
      const downOff  = baseDown  - swayY - sprintBobY - relDrop - drawDrop + airOffset + this.reloadBump * 0.022 + this.swayP * 0.20;
      const fwdOff   = baseFwd   - this.recZ + relFwd + tuckFwd - 0.025 * spf;

      const gx = eye[0] + rx * rightOff + ux * downOff + fx * fwdOff;
      const gy = eye[1] + uy * downOff + fy * fwdOff;
      const gz = eye[2] + rz * rightOff + uz * downOff + fz * fwdOff;

      const hipYawOff   = lerp(0.090, 0.0, this.adsFactor);
      const hipPitchOff = lerp(0.024, 0.0, this.adsFactor);
      const hipRollOff  = lerp(0.052, 0.0, this.adsFactor);
      const gunYaw   = yaw + hipYawOff + relYawOff + sprintYaw + this.swayY;
      const gunPitch = pitch + hipPitchOff + this.recP + relPitch + sprintPitch + drawPitch + tuckPitch + this.reloadBump * 0.07 + this.swayP;
      const gunRoll  = hipRollOff + this._strafeRoll + this.recR + relRoll + sprintRoll + drawRoll + tuckRoll + this.swayR;

      const gunMat = this._makeYPRBasis(gunYaw, gunPitch, gunRoll, this._gunMat);
      this._lastGunPose.gx = gx; this._lastGunPose.gy = gy; this._lastGunPose.gz = gz; this._lastGunPose.sc = gunSc;
      this._hasGunPose = true;

      // 写出 9 部件视模矩阵（零 GC 复用预设颜色常量）
      this._writeMat3Pos(d.rifleSlot, gx, gy, gz, gunMat, gunSc, 1.5, T_WHITE, 0.0);
      this._writeMat3Pos(d.rifleAccentSlot, gx, gy, gz, gunMat, gunSc, 1.5, T_WHITE, 0.0);
      this._writeChildLocalRot(d.rifleBoltSlot, gx, gy, gz, gunMat, 0.0, 0.0, boltPullZ, 0, 0, 0, gunSc, 1.5, T_WHITE, 0.0);
      this._writeChildLocalRot(d.rifleMagSlot, gx, gy, gz, gunMat, 0.0, magOffY, magOffZ, 0, 0, 0, gunSc, 1.5, T_WHITE, 0.0);
      this._writeMat3Pos(d.rifleRightArmSlot, gx, gy, gz, gunMat, gunSc, 1.5, T_WHITE, 0.0);
      this._writeChildLocalRot(d.rifleLeftHandSlot, gx, gy, gz, gunMat, hxL, hyL, hzL, hYawL, hPitchL, hRollL, gunSc, 1.5, T_WHITE, 0.0);
      this._writeLeftForearmAim(d.rifleLeftArmSlot, gx, gy, gz, gunMat, hxL, hyL, hzL, -0.315, -0.205, 0.255, gunSc, 1.6, T_WHITE);

      const lowAmmo = this.reloading || this.ammo <= 6;
      const retCol = this.reloading ? T_RET_AMBER : T_RET_RED;
      const oledCol = this.reloading ? T_OLED_AMBER : (this.ammo <= 6 ? T_OLED_RED : T_OLED_GREEN);
      this._writeMat3Pos(d.rifleStencilSlot, gx, gy, gz, gunMat, gunSc, 1.5, T_WHITE, 0.0);
      this._writeMat3Pos(d.rifleGlassSlot, gx, gy, gz, gunMat, gunSc, 1.5, retCol, lowAmmo ? 1.45 : 1.25);
      this._writeMat3Pos(d.rifleGlowSlot, gx, gy, gz, gunMat, gunSc, 1.5, oledCol, lowAmmo ? 3.8 : 2.9);

      // 枪口火光 + 实时动态枪口照亮光源（Slot 6）
      const muzLocalZ = -0.86;
      const mx = gx + gunMat[2] * muzLocalZ * gunSc;
      const my = gy + gunMat[5] * muzLocalZ * gunSc;
      const mz = gz + gunMat[8] * muzLocalZ * gunSc;
      if (this.muzzleTimer > 0) {
        const sc = 0.09 + Math.random() * 0.065;
        this._writeTransform(d.muzzleSlot, mx, my, mz, yaw + Math.random(), pitch, sc, sc, sc * 2.4, 0.5, T_MUZZLE, 22.0);
        if (d.muzzleLightIdx !== undefined && this.sceneData.lights[d.muzzleLightIdx]) {
          const ml = this.sceneData.lights[d.muzzleLightIdx];
          ml.pos[0] = mx; ml.pos[1] = my; ml.pos[2] = mz;
          ml.intensity = 28.0 * (this.muzzleTimer / 0.050);
        }
      } else {
        this._hideSlot(d.muzzleSlot);
        if (d.muzzleLightIdx !== undefined && this.sceneData.lights[d.muzzleLightIdx]) {
          this.sceneData.lights[d.muzzleLightIdx].intensity = 0.0;
        }
      }

      // 实时动态 SureFire 战术枪灯（Slot 7，按 T 开关，将前方照明光斑投射在视线准星处！）
      if (d.tacLightIdx !== undefined && this.sceneData.lights[d.tacLightIdx]) {
        const tl = this.sceneData.lights[d.tacLightIdx];
        if (this.tacLightOn) {
          const beamDist = Math.min(9.5, Math.max(1.6, nearWall > 0.99 ? 7.5 : nearWall * 0.75));
          tl.pos[0] = eye[0] + fx * beamDist;
          tl.pos[1] = Math.max(this.deckY + 1.55, eye[1] + fy * beamDist);
          tl.pos[2] = eye[2] + fz * beamDist;
          tl.radius = 16.0;
          tl.intensity = 6.2;
        } else {
          tl.intensity = 0.0;
        }
      }
    } else {
      this._hideSlot(d.rifleSlot);
      this._hideSlot(d.rifleAccentSlot);
      this._hideSlot(d.rifleBoltSlot);
      this._hideSlot(d.rifleMagSlot);
      this._hideSlot(d.rifleRightArmSlot);
      this._hideSlot(d.rifleLeftArmSlot);
      this._hideSlot(d.rifleLeftHandSlot);
      this._hideSlot(d.rifleStencilSlot);
      this._hideSlot(d.rifleGlassSlot);
      this._hideSlot(d.rifleGlowSlot);
      this._hideSlot(d.muzzleSlot);
      if (d.muzzleLightIdx !== undefined && this.sceneData.lights[d.muzzleLightIdx]) this.sceneData.lights[d.muzzleLightIdx].intensity = 0;
      if (d.tacLightIdx !== undefined && this.sceneData.lights[d.tacLightIdx]) this.sceneData.lights[d.tacLightIdx].intensity = 0;
    }

    // 更新物理旋转抛壳弹壳（重力 + 地面弹跳 + 翻滚自旋）
    if (this.casings) {
      for (let i = 0; i < this.casings.length; i++) {
        const c = this.casings[i];
        const slot = d.casingBaseSlot + i;
        if (!c.active) { this._hideSlot(slot); continue; }
        c.life -= dt;
        if (c.life <= 0) { c.active = false; this._hideSlot(slot); continue; }
        c.vy -= 14.5 * dt;
        c.x += c.vx * dt; c.y += c.vy * dt; c.z += c.vz * dt;
        if (c.y < this.deckY + 0.03) {
          c.y = this.deckY + 0.03;
          c.vy = Math.abs(c.vy) * 0.35;
          c.vx *= 0.65; c.vz *= 0.65;
        }
        c.yaw += c.vyaw * dt; c.pitch += c.vpitch * dt; c.roll += c.vroll * dt;
        this._writeTransformYPR(slot, c.x, c.y, c.z, c.yaw, c.pitch, c.roll, 1.35, 1.35, 1.35, 0.12, T_WHITE, 0.0);
      }
    }

    // ---------------- 2. 三座 Hero 级防爆信号干扰信标塔（主塔 + 紫铜线圈 + 陀螺约束环 + 能量核心） ----------------
    for (let i = 0; i < this.jammers.length; i++) {
      const j = this.jammers[i];
      j.flash = Math.max(0, j.flash - dt);
      const baseSlot = d.jammerBaseSlot + i;
      const accSlot = d.jammerAccentBaseSlot + i;
      const ringSlot = d.jammerRingBaseSlot + i;
      const coreSlot = d.jammerCoreBaseSlot + i;
      const bodyTint = j.flash > 0 ? T_JAM_FLASH : (j.alive ? T_JAM_BODY : T_JAM_DEAD);
      const accTint  = j.flash > 0 ? T_JAM_FLASH : (j.alive ? T_JAM_ACC : T_JAM_ACC_D);
      const jEm = j.flash > 0 ? 1.5 : 0.0;
      this._writeTransform(baseSlot, j.x, j.y, j.z, i * 0.8, 0, 1.0, 1.0, 1.0, 4.2, bodyTint, jEm);
      this._writeTransform(accSlot,  j.x, j.y, j.z, i * 0.8, 0, 1.0, 1.0, 1.0, 4.2, accTint,  jEm);
      if (j.alive) {
        const pulse = 0.38 + Math.sin(time * 4.2 + i * 2.0) * 0.06;
        this._writeTransform(ringSlot, j.x, j.y + 1.92, j.z, time * 2.4 + i * 1.5, Math.sin(time * 1.8 + i) * 0.55, 1.0, 1.0, 1.0, 1.2, T_JAM_RING, jEm);
        this._writeTransform(coreSlot, j.x, j.y + 1.92, j.z, time * 1.6 + i, time * 0.9, pulse, pulse, pulse, 1.0, T_JAM_CORE, 4.2);
      } else {
        this._writeTransform(ringSlot, j.x, j.y + 1.92, j.z, i * 0.8, 0.35, 1.0, 1.0, 1.0, 1.2, T_JAM_RING_D, 0.0);
        this._writeTransform(coreSlot, j.x, j.y + 1.92, j.z, 0, 0, 0.24, 0.24, 0.24, 0.6, T_JAM_CORE_D, 3.8);
      }
    }

    // ---------------- 3. 五架 Hero DRN-07 空中涵道巡逻无人机（主壳+紫铜细节+20 组高速旋翼） ----------------
    const DRONE_SCALE = 1.24;
    for (let i = 0; i < this.drones.length; i++) {
      const dr = this.drones[i];
      const slot = d.droneBaseSlot + i;
      const detSlot = d.droneDetailBaseSlot + i;
      const eyeSlot = d.droneEyeBaseSlot + i;
      if (!dr.alive) {
        this._hideSlot(slot);
        this._hideSlot(detSlot);
        this._hideSlot(eyeSlot);
        for (let r = 0; r < 4; r++) this._hideSlot(d.droneRotorBaseSlot + i * 4 + r);
        continue;
      }
      dr.flash = Math.max(0, dr.flash - dt);
      dr.ang += dr.spd * dt;
      const tx = dr.cx + Math.cos(dr.ang) * dr.r;
      const tz = dr.cz + Math.sin(dr.ang) * dr.r;
      const ty = dr.baseY + Math.sin(time * 2.2 + i * 1.7) * 0.48;
      dr.x += (tx - dr.x) * Math.min(1, dt * 2.8);
      dr.y += (ty - dr.y) * Math.min(1, dt * 2.8);
      dr.z += (tz - dr.z) * Math.min(1, dt * 2.8);

      const toPx = eye[0] - dr.x, toPy = eye[1] - dr.y, toPz = eye[2] - dr.z;
      const distP = Math.hypot(toPx, toPy, toPz);
      dr.yaw = Math.atan2(-toPx, -toPz);
      const dPitch = Math.sin(time * 3.0 + i) * 0.09;

      const dTint = dr.flash > 0 ? T_DRN_FLASH : T_DRN_BODY;
      const detTint = dr.flash > 0 ? T_DRN_FLASH : T_DRN_DET;
      const dEm = dr.flash > 0 ? 2.0 : 0.0;
      this._writeTransform(slot, dr.x, dr.y, dr.z, dr.yaw, dPitch, DRONE_SCALE, DRONE_SCALE, DRONE_SCALE, 1.55, dTint, dEm);
      this._writeTransform(detSlot, dr.x, dr.y, dr.z, dr.yaw, dPitch, DRONE_SCALE, DRONE_SCALE, DRONE_SCALE, 1.55, detTint, dEm);

      // 4 组对角反转高速旋翼（精确随机身俯仰变换）
      const cy = Math.cos(dr.yaw), sy = Math.sin(dr.yaw);
      const cp = Math.cos(dPitch), sp = Math.sin(dPitch);
      for (let r = 0; r < 4; r++) {
        const off = DRONE_ROTOR_OFFSETS[r];
        const lx = off[0] * DRONE_SCALE, ly = off[1] * DRONE_SCALE, lz = off[2] * DRONE_SCALE;
        const wx = dr.x + cy * lx + sy * sp * ly + sy * cp * lz;
        const wy = dr.y + cp * ly - sp * lz;
        const wz = dr.z - sy * lx + cy * sp * ly + cy * cp * lz;
        const dir = (r === 0 || r === 3) ? 1 : -1;
        const spin = time * 26.0 * dir + i * 1.1 + r * 0.7;
        this._writeTransformBodyLocalY(d.droneRotorBaseSlot + i * 4 + r, wx, wy, wz, dr.yaw, dPitch, spin, DRONE_SCALE, 0.45, T_DRN_ROTOR, 0.0);
      }

      const efX = -sy, efZ = -cy;
      this._writeTransform(eyeSlot, dr.x + efX * (0.47 * DRONE_SCALE), dr.y + (0.02 * DRONE_SCALE), dr.z + efZ * (0.47 * DRONE_SCALE), dr.yaw, dPitch, 0.14, 0.035, 0.04, 0.35, T_DRN_EYE, 7.5);

      if (this.engaged && this.missionState === "active" && camMode === "fps" && distP < 28.0) {
        dr.cd -= dt;
        if (dr.cd <= 0) {
          dr.cd = 1.9 + Math.random() * 1.4;
          this._fireEnemyBolt(dr.x, dr.y - 0.26, dr.z, eye[0], eye[1] - 0.12, eye[2]);
        }
      }
    }

    // ---------------- 4. 四只 Hero K9-04 地面四足巡逻机器狗（装甲壳+钛灰分色+独立炮塔+16 条活动弹簧腿） ----------------
    const DOG_SCALE = 1.18;
    for (let i = 0; i < this.dogs.length; i++) {
      const dg = this.dogs[i];
      const slot = d.dogBaseSlot + i;
      const accSlot = d.dogAccentBaseSlot + i;
      const turSlot = d.dogTurretBaseSlot + i;
      const eyeSlot = d.dogEyeBaseSlot + i;
      if (!dg.alive) {
        this._hideSlot(slot);
        this._hideSlot(accSlot);
        this._hideSlot(turSlot);
        this._hideSlot(eyeSlot);
        for (let l = 0; l < 4; l++) this._hideSlot(d.dogLegBaseSlot + i * 4 + l);
        continue;
      }
      dg.flash = Math.max(0, dg.flash - dt);

      const toPx = eye[0] - dg.x, toPz = eye[2] - dg.z;
      const distP = Math.hypot(toPx, toPz);
      let goalX, goalZ, moveSpd;
      if (this.engaged && this.missionState === "active" && camMode === "fps" && distP < 18.0 && distP > 5.5) {
        goalX = eye[0]; goalZ = eye[2]; moveSpd = 3.2;
      } else {
        const wp = dg.waypoints[dg.wpIdx];
        goalX = wp[0]; goalZ = wp[1]; moveSpd = 2.4;
        if (Math.hypot(goalX - dg.x, goalZ - dg.z) < 0.8) {
          dg.wpIdx = (dg.wpIdx + 1) % dg.waypoints.length;
        }
      }

      const gdx = goalX - dg.x, gdz = goalZ - dg.z;
      const gLen = Math.hypot(gdx, gdz);
      let moving = false;
      if (gLen > 0.2 && (!this.engaged || distP > 5.2)) {
        dg.x += (gdx / gLen) * moveSpd * dt;
        dg.z += (gdz / gLen) * moveSpd * dt;
        this._resolveDogCollision(dg);
        moving = true;
      }

      const lookX = (this.engaged && distP < 22.0) ? toPx : gdx;
      const lookZ = (this.engaged && distP < 22.0) ? toPz : gdz;
      dg.yaw = Math.atan2(-lookX, -lookZ);
      const gaitPh = time * (moving ? 9.2 : 2.2) + i * 1.4;
      const strideBob = moving ? Math.abs(Math.sin(gaitPh)) * 0.045 : Math.sin(gaitPh) * 0.012;
      const bodyPitch = moving ? Math.cos(gaitPh) * 0.032 : 0.0;

      const dogTint = dg.flash > 0 ? T_DOG_FLASH : T_DOG_BODY;
      const accTint = dg.flash > 0 ? T_DOG_FLASH : T_DOG_ACC;
      const turTint = dg.flash > 0 ? T_DOG_FLASH : T_DOG_TUR;
      const legTint = dg.flash > 0 ? T_DOG_FLASH : T_DOG_LEG;
      const dgEm = dg.flash > 0 ? 2.0 : 0.0;

      const baseY = this.deckY + strideBob;
      this._writeTransform(slot, dg.x, baseY, dg.z, dg.yaw, bodyPitch, DOG_SCALE, DOG_SCALE, DOG_SCALE, 1.45, dogTint, dgEm);
      this._writeTransform(accSlot, dg.x, baseY, dg.z, dg.yaw, bodyPitch, DOG_SCALE, DOG_SCALE, DOG_SCALE, 1.45, accTint, dgEm);

      // 背部独立追踪炮塔（警戒巡逻时自动左右扫瞄，发现玩家立即精准锁定）
      const cy = Math.cos(dg.yaw), sy = Math.sin(dg.yaw);
      const tOffZ = 0.04 * DOG_SCALE;
      const turYaw = distP < 24.0 ? Math.atan2(-toPx, -toPz) : (dg.yaw + Math.sin(time * 1.8 + i * 2.1) * 0.68);
      this._writeTransform(turSlot, dg.x + sy * tOffZ, baseY + 0.80 * DOG_SCALE, dg.z + cy * tOffZ, turYaw, 0.0, DOG_SCALE, DOG_SCALE, DOG_SCALE, 0.85, turTint, dgEm);

      // 4 条对角小跑步态活动弹簧腿（FL/RR 同相，FR/RL 反相）
      const legAmp = moving ? 0.34 : 0.025;
      for (let l = 0; l < 4; l++) {
        const ho = DOG_HIP_OFFSETS[l];
        const lx = ho[0] * DOG_SCALE, ly = ho[1] * DOG_SCALE, lz = ho[2] * DOG_SCALE;
        const wx = dg.x + cy * lx + sy * lz;
        const wz = dg.z - sy * lx + cy * lz;
        const phase = gaitPh + ((l === 1 || l === 2) ? Math.PI : 0.0);
        const swing = Math.sin(phase) * legAmp;
        const lift = moving ? Math.max(0, Math.cos(phase)) * 0.045 : 0.0;
        this._writeTransform(d.dogLegBaseSlot + i * 4 + l, wx, baseY + ly + lift, wz, dg.yaw, swing, DOG_SCALE, DOG_SCALE, DOG_SCALE, 0.72, legTint, dgEm);
      }

      const dfX = -sy, dfZ = -cy;
      this._writeTransform(eyeSlot, dg.x + dfX * (0.74 * DOG_SCALE), baseY + 0.69 * DOG_SCALE, dg.z + dfZ * (0.74 * DOG_SCALE), dg.yaw, 0, 0.16, 0.026, 0.028, 0.35, T_DOG_EYE, 7.0);

      if (this.engaged && this.missionState === "active" && camMode === "fps" && distP < 24.0) {
        dg.cd -= dt;
        if (dg.cd <= 0) {
          dg.cd = 2.2 + Math.random() * 1.3;
          this._fireEnemyBolt(dg.x + dfX * 0.6, this.deckY + 1.02, dg.z + dfZ * 0.6, eye[0], eye[1] - 0.15, eye[2]);
        }
      }
    }

    // ---------------- 4.5. 两台 Hero AEG-09 重型双足安保机甲（2-Bone 解析 IK 真屈膝踏步 + 双炮独立后坐） ----------------
    const MP = MECH_IK_PARAMS;
    for (let i = 0; i < this.mechs.length; i++) {
      const mc = this.mechs[i];
      const pelvSlot = d.mechPelvisBaseSlot + i;
      const torSlot  = d.mechTorsoBaseSlot + i;
      const accSlot  = d.mechAccentBaseSlot + i;
      const eyeSlot  = d.mechEyeBaseSlot + i;
      if (!mc.alive) {
        this._hideSlot(pelvSlot);
        this._hideSlot(torSlot);
        this._hideSlot(accSlot);
        this._hideSlot(eyeSlot);
        this._hideSlot(d.mechGlassBaseSlot + i);
        for (let l = 0; l < 2; l++) {
          this._hideSlot(d.mechCannonBaseSlot + i * 2 + l);
          this._hideSlot(d.mechThighBaseSlot + i * 2 + l);
          this._hideSlot(d.mechShinBaseSlot + i * 2 + l);
          this._hideSlot(d.mechFootBaseSlot + i * 2 + l);
          this._hideSlot(d.mechPistonBaseSlot + i * 2 + l);
        }
        continue;
      }
      mc.flash = Math.max(0, mc.flash - dt);
      mc.recoilL *= Math.exp(-dt * 12.0);
      mc.recoilR *= Math.exp(-dt * 12.0);

      const toPx = eye[0] - mc.x, toPz = eye[2] - mc.z;
      const distP = Math.hypot(toPx, toPz) || 0.001;
      let moveX = 0, moveZ = 0, moveSpd = 0;

      // 彻底修复站桩 Bug：远距压迫前进、中距战术侧移巡航、无敌情按路线大步巡逻！
      if (this.engaged && this.missionState === "active" && camMode === "fps" && distP < 28.0) {
        if (distP > 10.5) {
          moveX = toPx / distP;
          moveZ = toPz / distP;
          moveSpd = 2.05;
        } else if (distP > 5.8) {
          // 交火圈内战术侧向压迫走位，双腿始终保持真实屈膝迈步，绝不变成木头人！
          mc.strafeTimer -= dt;
          if (mc.strafeTimer <= 0) {
            mc.strafeDir = -mc.strafeDir;
            mc.strafeTimer = 3.2 + Math.random() * 2.2;
          }
          const rxP = (-toPz / distP) * mc.strafeDir;
          const rzP = ( toPx / distP) * mc.strafeDir;
          moveX = rxP * 0.85 + (toPx / distP) * 0.18;
          moveZ = rzP * 0.85 + (toPz / distP) * 0.18;
          const ml = Math.hypot(moveX, moveZ) || 1;
          moveX /= ml; moveZ /= ml;
          moveSpd = 1.65;
        }
      } else {
        const wp = mc.waypoints[mc.wpIdx];
        const gdx = wp[0] - mc.x, gdz = wp[1] - mc.z;
        const gLen = Math.hypot(gdx, gdz);
        if (gLen < 0.95) {
          mc.wpIdx = (mc.wpIdx + 1) % mc.waypoints.length;
        } else {
          moveX = gdx / gLen;
          moveZ = gdz / gLen;
          moveSpd = 1.85;
        }
      }

      const prevX = mc.x, prevZ = mc.z;
      if (moveSpd > 0.05) {
        mc.x += moveX * moveSpd * dt;
        mc.z += moveZ * moveSpd * dt;
        this._resolveDogCollision(mc, 0.86);
      }
      const actualSpd = Math.hypot(mc.x - prevX, mc.z - prevZ) / Math.max(dt, 1e-4);
      const isMoving = actualSpd > 0.25;
      mc.gaitBlend += ((isMoving ? 1.0 : 0.0) - mc.gaitBlend) * Math.min(1, dt * 5.0);
      // 步频严格与实际移动速度匹配（步幅 ~0.88m/半步，防脚底打滑！）
      const stepFreq = isMoving ? (actualSpd * 0.56) : 0.0;
      mc.gaitPhase = (mc.gaitPhase + dt * stepFreq * Math.PI * 2) % (Math.PI * 2);

      // 下身朝向行进方向（移动受阻时朝向玩家），上身胸舱独立平滑锁定追踪玩家
      const targetLegYaw = isMoving ? Math.atan2(-(mc.x - prevX), -(mc.z - prevZ)) : Math.atan2(-toPx, -toPz);
      let dLegY = targetLegYaw - mc.yaw;
      while (dLegY > Math.PI) dLegY -= Math.PI * 2;
      while (dLegY < -Math.PI) dLegY += Math.PI * 2;
      mc.yaw += dLegY * Math.min(1, dt * 4.2);

      const targetTorsoYaw = (this.engaged && distP < 32.0) ? Math.atan2(-toPx, -toPz) : (mc.yaw + Math.sin(time * 1.15 + i * 2.1) * 0.52);
      let dTorY = targetTorsoYaw - mc.torsoYaw;
      while (dTorY > Math.PI) dTorY -= Math.PI * 2;
      while (dTorY < -Math.PI) dTorY += Math.PI * 2;
      mc.torsoYaw += dTorY * Math.min(1, dt * 4.8);

      // 沉重机械步态重心起伏 + 支撑脚侧倾横滚（idle 时带呼吸蓄力蹲伏）
      const gb = mc.gaitBlend;
      const idleBreath = Math.sin(time * 2.1 + i * 1.5) * 0.025;
      const hipY = MP.hipYBase - 0.068 * Math.abs(Math.cos(mc.gaitPhase)) * gb + idleBreath * (1.0 - gb * 0.6);
      const pelvisRoll = Math.sin(mc.gaitPhase) * 0.072 * gb;
      const torsoPitch = Math.cos(mc.gaitPhase * 2.0) * 0.032 * gb + (mc.recoilL + mc.recoilR) * 0.055;
      const torsoRoll  = -pelvisRoll * 0.45;

      const mTint = mc.flash > 0 ? T_MECH_FLASH : T_WHITE;
      const pelvTint = mTint, torTint = mTint, accTint = mTint, canTint = mTint;
      const thiTint = mTint, shiTint = mTint, fooTint = mTint, pisTint = mTint;
      const mEm = mc.flash > 0 ? 1.8 : 0.0;

      const hipWorldY = this.deckY + hipY;
      this._writeTransformYPR(pelvSlot, mc.x, hipWorldY, mc.z, mc.yaw, 0.0, pelvisRoll, 1.0, 1.0, 1.0, 2.4, pelvTint, mEm);
      const torWorldY = hipWorldY + MP.torsoOffsetY;
      this._writeTransformYPR(torSlot, mc.x, torWorldY, mc.z, mc.torsoYaw, torsoPitch, torsoRoll, 1.0, 1.0, 1.0, 2.6, torTint, mEm);
      this._writeTransformYPR(accSlot, mc.x, torWorldY, mc.z, mc.torsoYaw, torsoPitch, torsoRoll, 1.0, 1.0, 1.0, 2.6, accTint, mEm);

      // 左右 2 组独立双联重型脉冲机炮臂（开火时左右交替产生明显后坐缩回！）
      const tcy = Math.cos(mc.torsoYaw), tsy = Math.sin(mc.torsoYaw);
      const tfX = -tsy, tfZ = -tcy;
      for (let sideIdx = 0; sideIdx < 2; sideIdx++) {
        const sgn = sideIdx === 0 ? 1 : -1;
        const rec = sideIdx === 0 ? mc.recoilL : mc.recoilR;
        const lx = sgn * MP.cannonOffX;
        const ly = MP.cannonOffY;
        const lz = MP.cannonOffZ + rec * 0.24; // 沿炮身 +Z 真实后坐 24cm！
        this._writeChildYPR(
          d.mechCannonBaseSlot + i * 2 + sideIdx,
          mc.x, torWorldY, mc.z, mc.torsoYaw, torsoPitch + rec * 0.09, torsoRoll,
          lx, ly, lz, 1.0, 1.6, canTint, mEm
        );
      }

      // 胸舱曲面光学装甲扫描护目镜（实时往复琥珀红战术扫描光束 + 深熏玻璃反光！）
      this._hideSlot(eyeSlot);
      this._writeTransformYPR(d.mechGlassBaseSlot + i, mc.x, torWorldY, mc.z, mc.torsoYaw, torsoPitch, torsoRoll, 1.0, 1.0, 1.0, 1.6, T_MECH_VISOR, 1.35);

      // 左右 2 条真屈膝 2-Bone IK 双足（大腿 + 小腿 + 水平贴地 3 趾铁蹄！）
      const cy = Math.cos(mc.yaw), sy = Math.sin(mc.yaw);
      const stride = 0.44 * gb;
      const liftH  = 0.24 * gb;
      for (let l = 0; l < 2; l++) {
        const sgn = l === 0 ? 1 : -1;
        // 归一化单腿步态相位 u in [0, 1)：0..0.55 支撑贴地，0.55..1.00 高抬屈膝前跨
        const legPh = (mc.gaitPhase + (l === 1 ? Math.PI : 0.0)) % (Math.PI * 2);
        const u = legPh / (Math.PI * 2);
        let fz = 0.0, fy = MP.ankleH, footPitch = 0.0;
        if (u < 0.55) {
          const s = u / 0.55;
          fz = -stride + 2.0 * stride * s;
          fy = MP.ankleH;
          footPitch = 0.0;
        } else {
          const s = (u - 0.55) / 0.45;
          const ss = s * s * (3.0 - 2.0 * s);
          fz = stride - 2.0 * stride * ss;
          fy = MP.ankleH + Math.sin(s * Math.PI) * liftH;
          footPitch = (-0.26 * Math.sin(s * Math.PI) + 0.16 * Math.sin(s * Math.PI * 2.0)) * gb;
        }

        // 考虑骨盆微横滚后的单侧髋高微差
        const sideHipY = hipY + sgn * Math.sin(pelvisRoll) * MP.hipX;
        const ik = this._solveMechLegIK(sideHipY, fy, fz);

        // 髋、膝、踝三点在机甲 yaw 坐标系下的精确世界坐标（误差 0.000m！）
        const hipLX = sgn * MP.hipX;
        const hx = mc.x + cy * hipLX;
        const hz = mc.z - sy * hipLX;
        const kx = hx + sy * ik.kz;
        const ky = this.deckY + ik.ky;
        const kz = hz + cy * ik.kz;
        const ax = hx + sy * ik.az;
        const ay = this.deckY + ik.ay;
        const az = hz + cy * ik.az;

        if (mc.prevU && mc.prevU[l] > 0.85 && u < 0.15 && gb > 0.35 && camMode === "fps") {
          if (this.audio && this.audio.playMechStomp) this.audio.playMechStomp(distP);
        }
        if (mc.prevU) mc.prevU[l] = u;

        this._writeTransform(d.mechThighBaseSlot + i * 2 + l, hx, this.deckY + sideHipY, hz, mc.yaw, ik.thighPitch, 1.0, 1.0, 1.0, 1.2, thiTint, mEm);
        this._writeTransform(d.mechShinBaseSlot  + i * 2 + l, kx, ky, kz, mc.yaw, ik.shinPitch, 1.0, 1.0, 1.0, 1.2, shiTint, mEm);
        this._writeTransform(d.mechFootBaseSlot  + i * 2 + l, ax, ay, az, mc.yaw, footPitch,    1.0, 1.0, 1.0, 0.9, fooTint, mEm);

        // 实时伸缩镀铬液压油缸（连接骨盆后耳座 -> 小腿上段后支架，随每次屈膝真实拉长压缩！）
        const pAY = sideHipY + 0.08, pAZ = 0.28;
        const pBY = ik.ky + (ik.ay - ik.ky) * 0.26, pBZ = ik.kz + (ik.az - ik.kz) * 0.26 + 0.14;
        const pDist = Math.max(0.35, Math.hypot(pBZ - pAZ, pBY - pAY));
        const pPitch = Math.atan2(-(pBZ - pAZ), -(pBY - pAY));
        const pxA = hx + sy * pAZ, pzA = hz + cy * pAZ;
        this._writeTransform(d.mechPistonBaseSlot + i * 2 + l, pxA, this.deckY + pAY, pzA, mc.yaw, pPitch, 1.0, pDist, 1.0, 1.1, pisTint, mEm);
      }

      // 双联肩炮交替二连发重型脉冲压制火力（同步触发对应侧炮臂后坐！）
      if (this.engaged && this.missionState === "active" && camMode === "fps" && distP < 30.0) {
        if (mc.burstLeft > 0) {
          mc.burstDelay -= dt;
          if (mc.burstDelay <= 0) {
            const isLeft = mc.burstLeft === 2;
            const side = isLeft ? MP.cannonOffX : -MP.cannonOffX;
            if (isLeft) mc.recoilL = 1.0; else mc.recoilR = 1.0;
            const sx = mc.x + tcy * side + tfX * 1.15;
            const sz = mc.z - tsy * side + tfZ * 1.15;
            this._fireEnemyBolt(sx, torWorldY + MP.cannonOffY, sz, eye[0], eye[1] - 0.12, eye[2], true);
            mc.burstLeft--;
            mc.burstDelay = 0.26;
          }
        } else {
          mc.cd -= dt;
          if (mc.cd <= 0) {
            mc.cd = 2.9 + Math.random() * 1.1;
            mc.burstLeft = 2;
            mc.burstDelay = 0.0;
          }
        }
      }
    }

    // ---------------- 5. 弹道、敌方脉冲弹与爆炸火星 ----------------
    for (let i = 0; i < this.bolts.length; i++) {
      const b = this.bolts[i];
      const slot = d.boltBaseSlot + i;
      if (!b.active) {
        this._hideSlot(slot);
        continue;
      }
      b.life -= dt;
      if (b.life <= 0) {
        b.active = false;
        this._hideSlot(slot);
        continue;
      }
      if (b.kind === "spark") b.vy -= 14.5 * dt;
      b.x += b.vx * dt;
      b.y += b.vy * dt;
      b.z += b.vz * dt;

      if (b.kind === "enemy" && this.missionState === "active" && camMode === "fps") {
        const pd = Math.hypot(b.x - eye[0], (b.y - (eye[1] - 0.25)) * 0.7, b.z - eye[2]);
        if (pd < 0.75) {
          b.active = false;
          this._hideSlot(slot);
          this.playerHp = Math.max(0, this.playerHp - (b.damage || 9));
          this.lastDamageAge = 0;
          if (this.audio && this.audio.playPlayerHit) this.audio.playPlayerHit();
          this.onPlayerDamage(this.playerHp);
          if (this.playerHp <= 0) {
            this.missionState = "defeated";
            this.onMissionEvent("defeated");
          }
          this._emitHud();
          continue;
        }
      }

      const fade = Math.max(0.15, b.life / b.maxLife);
      this._writeTransform(slot, b.x, b.y, b.z, b.yaw, b.pitch, b.sx * fade, b.sy * fade, b.sz, 1.2, b.tint, b.emissive * fade);
    }

    this._flushDynamicBuffer();
    this._hudAcc += dt;
    if (this._hudAcc >= 0.25) {
      this._hudAcc = 0;
      this._emitHud();
    }
  }
}

