# APEIRON-WGPU v0.0.1 核心 API 速查

所有核心接口均已聚合在统一入口 `engine/index.js` 中，新项目只需按需导入即可。

---

## 1. 初始化 WebGPU 上下文（`createGPUContext`）

```js
import { createGPUContext } from "../../engine/index.js";

const gpu = await createGPUContext(canvas);
// gpu = {
//   adapter, device, context, format, limits,
//   gpuName, recommendedPreset, isMobile,
//   hasTimestampQuery, hasFloat32Filterable, hasClipDistances, hasShaderF16
// }
```

- 自动以渐进增强方式探测并按需请求 `timestamp-query`、`float32-filterable`、`clip-distances`、`shader-f16`，硬件不支持时自动无损回退。

---

## 2. 创建渲染器与管线预热（`ApeironRenderer`）

```js
import {
  ApeironRenderer,
  buildPlanarSceneWgsl, PLANAR_SKY_WGSL, PLANAR_MIP_CS_WGSL,
} from "../../engine/index.js";

const renderer = new ApeironRenderer(gpu, canvas, {
  preset: "high",          // "low" | "medium" | "high" | "ultra"
  planarShaders: { buildPlanarSceneWgsl, PLANAR_SKY_WGSL, PLANAR_MIP_CS_WGSL },
  planarToggle: true,
  planarY: 0.0,
  planarStrength: 0.78,
  planarMaxRough: 0.26,
  rainToggle: true,
  rainAmount: 0.38,
  hizEnabled: true,        // 保守 Hi-Z GPU 遮挡剔除（默认 true）
  shaderF16: true,         // 能力驱动 shader-f16 加速（默认 true）
});
```

### 常用公开方法

| 方法 / 属性 | 说明 |
| :--- | :--- |
| `renderer.addGLTF(asset, options)` | 挂载场景资产（支持程序化构建或标准 glTF 2.0 结构），返回场景对象句柄 |
| `renderer.removeGLTF(obj)` / `clearGLTF()` | 移除单个或全部已挂载场景对象并自动刷新 `RenderBundle` 缓存 |
| `renderer.resize(width, height)` | 调整渲染缓冲、MSAA、Hi-Z 与后处理分辨率 |
| `await renderer.warmupPipelinesAsync()` | 加载期多线程并发预编译全部特化管线并预录 `GPURenderBundle`，消灭首帧卡顿 |
| `renderer.applyPreset(presetId)` | 动态切换 `low` / `medium` / `high` / `ultra` 画质档位 |
| `renderer.setEnvZones(boxes)` | 配置最多 4 个室内区域（压暗、避雨、关闭平面反射） |
| `renderer.registerParticleBatch(opts)` / `updateParticleBatch(...)` | 注册并更新 GPU 实例化粒子批次（受光烟尘或加法火花） |
| `renderer.render(view, proj, viewProj, camPos, fovY, aspect, timeSec)` | 执行完整一帧 GPU-Driven 渲染 |
| `renderer.scheduleNextFrame(cb)` | 经三缓冲异步 GPU 栅栏（`FramePacer`）调度下一帧 `requestAnimationFrame` |
| `renderer.getStats()` | 获取当前帧率统计、GPU 时间戳、特性激活状态、DrawCalls 与三角面数 |
| `renderer.extraLights` | 最多 8 盏动态点光源数组：`[{ pos:[x,y,z], color:[r,g,b], intensity, radius }]` |

### 通用光影、大气与调色旋钮（可在构造 `options` 传入或运行期动态修改）

| 参数名 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `iblDiffuseIntensity` | `1.0` | 双层八面体 PMREM 漫反射环境光倍率（如冷暗雨夜场景可调至 `0.45–0.65`） |
| `iblSpecIntensity` | `1.0` | PMREM 镜面环境反射倍率（配合线性粗糙度 Mip 精确驱动金属与湿面反光） |
| `fogStartDist` | `11.0` | 体积光雾环境灰雾起雾距离（米），增大可保持近中景通透 |
| `fogSunScatter` | `0.34` | 体积光前向 Mie / 丁达尔散射增益（强逆光穿透效果可调至 `0.65–0.80`） |
| `agxMix` | `0.25` | 开启 `agxToggle` 时 AgX 与 ACES 色调映射的混合权重（`1.0` 为纯 AgX） |
| `agxContrast` | `1.08` | AgX 电影色调对比度幂次（范围 `0.85–1.35`） |
| `agxSaturation` | `1.04` | AgX 电影色调饱和度倍率（范围 `0.70–1.45`） |
| `vignetteStrength` | `0.14` | 镜头四角暗角压暗强度（范围 `0.0–0.45`） |
| `rippleStrength` | `1.0` | 雨天水洼同心圆涟漪法线扰动强度（范围 `0.0–4.0`） |
| `rippleScale` | `1.0` | 雨滴涟漪空间频率倍率（数值越小涟漪环越大，如 `0.28–0.40`） |
| `ssrStrength` | `0.85` | 半分辨率屏幕空间反射（SSR）融合权重 |
| `weatheringStrength` | `0.85` | 世界空间通用宏观做旧、凹槽积灰、底部返潮与垂直雨痕总强度 |
| `sunFlareStrength` | `0.16` | 硬件深度遮挡太阳光晕与光轴色散鬼影强度 |
| `lensDirtStrength` | `0.10` | 高光激发的程序化镜头水渍脏污强度 |

---

## 3. 纯 WebGPU 程序化 PBR 纹理烘焙（`WebGPUTextureBaker`）

```js
import { WebGPUTextureBaker } from "../../engine/index.js";

const baker = new WebGPUTextureBaker(gpu.device, renderer.mipPipeline, renderer.mipSampler);
const maps = baker.bakeSurfacePBR({
  width: 1024,
  height: 1024,
  fragmentShader: `
    void surf(vec2 uv) {
      float n = fbm(uv, vec2(8.0, 8.0), 4, 1.0);
      emit(vec3(0.12 + n * 0.1), 1.0, n, 0.9, 0.35, 0.05);
    }
  `,
  seed: 1.0,
  normalStrength: [2.4, 2.4],
});
// maps = { albedo, orm, normal }，均为带完整 Mipmap 的 GPU 纹理对象，可直接交给 createProceduralAsset
baker.destroy(); // 释放临时中间缓冲，已烘焙的 maps 会自动保留
```

---

## 4. 纯代码 3D 几何与资产构建（`proc_geo_core` + `createProceduralAsset`）

```js
import { createProceduralAsset, createPlane, createTorus } from "../../engine/index.js";

const builder = createProceduralAsset("my_scene");
const matGold = builder.addMaterial({
  baseColor: [0.96, 0.76, 0.34, 1.0],
  metallic: 0.95,
  roughness: 0.18,
});
const primRing = builder.addPrimitive(createTorus(2.0, 0.25, 24, 48));
const nodeIdx = builder.addInstance({
  name: "ring",
  primId: primRing,
  materialIndex: matGold,
  position: [0, 3, 0],
});
const worldObj = renderer.addGLTF(builder.build(), { castShadow: true });
```

* 实时变换节点：修改 `worldObj.sceneGraph.nodes[nodeIdx].translation / rotation / scale` 并置 `trsTouched = true`，调用 `worldObj._transformDirty = true; worldObj.syncToGPU(true);` 即可零重建同步到 GPU。
* GPU 顶点脉冲调制（零 CPU 上传）：材质设 `pulse: true`，图元传 `{ pulse: [periodSec, phase, duty] }`。

---

## 5. 按需中文性能瓶颈诊断面板（`ApeironProfiler`）

```js
/* @APEIRON_DEBUG_START */
import { ApeironProfiler } from "../../engine/debug/apeiron_profiler.js";
/* @APEIRON_DEBUG_END */

// 放在 /* @APEIRON_DEBUG_START */ ... /* @APEIRON_DEBUG_END */ 区块内：
// - 开发与 oneshot 包：默认休眠零开销，按 F3 或 URL 带 ?profile=1 呼出，支持 ?record=30 自动录制导出 .txt 报告；
// - --compact 生产包：由 tools/pack_singlefile.py 自动 0 字节整文件剥离。
```
