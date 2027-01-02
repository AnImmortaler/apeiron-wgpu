# APEIRON-WGPU · 无限 (`v0.0.1`)

**APEIRON-WGPU（无限）** 是一款纯原生 **WebGPU + WGSL**、**零外部运行时依赖**（无 npm / 无 WASM / 无第三方库，支持离线单文件 HTML 分发）的轻量级 GPU-Driven 3D 网页渲染内核，专注零外部资产程序化生成与 AI 辅助开发闭环。

> **在线试玩（Live Demo）**：
> - **Starter 3D 展示厅**：[立即体验 WebGPU Starter](https://animmortaler.github.io/apeiron-wgpu/examples/starter/index.html) ｜ [性能诊断模式 (?profile=1)](https://animmortaler.github.io/apeiron-wgpu/examples/starter/index.html?profile=1)
> - **雨港战术枪战 FPS（零外部资产实战 Demo）**：[立即进入雨港实战](https://animmortaler.github.io/apeiron-wgpu/examples/harbor-combat/index.html) ｜ [性能诊断模式 (?profile=1)](https://animmortaler.github.io/apeiron-wgpu/examples/harbor-combat/index.html?profile=1)
> - **离线发行包**：[离线单文件下载 (v0.0.1 Release)](https://github.com/AnImmortaler/apeiron-wgpu/releases/tag/v0.0.1)
>
> 当前处于早期公开预览阶段（`v0.0.1`），定位为面向零外部资产与 AI 辅助工作流的轻量纯 WebGPU 3D 渲染内核。

| Starter 3D 展示厅（`329 KB` 离线单文件） | 雨港战术枪战 FPS（`538 KB` 零外部资产实战） |
| :---: | :---: |
| [![APEIRON-WGPU Starter 3D 展示厅](docs/screenshots/starter.jpg)](https://animmortaler.github.io/apeiron-wgpu/examples/starter/index.html) | [![APEIRON-WGPU 雨港战术枪战 FPS](docs/screenshots/harbor-combat.jpg)](https://animmortaler.github.io/apeiron-wgpu/examples/harbor-combat/index.html) |
| 4× MSAA · CSM 2048 · 平面反射 · 程序化 PBR 烘焙（2ms）· 管线预热 41ms | 16 层 GPU PBR 烘焙 · 湿润水洼 SSR · 4× MSAA 视模 · IK 双足机甲 · 60/60 FPS |

---

## 核心特性

- **现代 GPU-Driven WebGPU 渲染管线**：
  - Compute Shader 视锥剔除 + 6 级保守 Reverse-Z **Hi-Z 深度金字塔 GPU 遮挡剔除** + `drawIndexedIndirect` 合批。
  - **WGSL `@id(0..7) override` 管线特化**与 Early-Z 分层排布，搭配 `createRenderPipelineAsync` 后台并发预热与 **`GPURenderBundle`** 静态间接命令束预录。
  - 能力驱动 **WebGPU `shader-f16` 半精度硬件加速**（自动探测，不支持设备无损回退 FP32）与 **`clip-distances` 硬件裁剪平面反射**（反射 Pass 零 `discard` 恢复 Early-Z）。
- **高画质零妥协默认渲染栈**：
  - 可选 **4× 硬件 MSAA** + Reverse-Z 深度解析 + 独立 Alpha-Clear 4× 视模合成。
  - **2048 级联阴影（CSM）** + 5-tap 各向异性平面镜像反射（单遍 Compute Mip 降采样）+ 双层八面体实时 PMREM IBL。
  - 完整电影级后处理链：粗糙度感知 GTAO 环境遮蔽、体积光雾、泛光 Bloom、横向眩光、太阳光轴色散鬼影、自动曝光、可调参数 AgX/ACES 色调映射与 FXAA/CAS 锐化。
  - 全套通用光影与美术旋钮（IBL 漫反射/镜面倍率、体积雾起雾距与散射、水洼涟漪尺度/强度、宏观风化做旧与垂直雨痕），业务层按需传参即可切换任意题材氛围。
- **零外部资产支持与纯 WebGPU 烘焙器**：
  - 内置 `proc_geo_core.js` + `proc_asset_builder.js` 纯代码程序化 3D 几何与场景构建。
  - 内置 `WebGPUTextureBaker`（`bakeSurfacePBR`），纯代码 GPU 实时烘焙带完整 Mipmap 的 Albedo / ORM / Sobel Normal PBR 贴图。
- **内置按需中文性能诊断与零字节剥离打包**：
  - 开发态按 **`F3`** 或带 `?profile=1` 呼出零观察者干扰的中文性能诊断面板，支持一键 **`录30s导出`** 全周期 `.txt` 报告。
  - 纯 Python 零依赖单文件打包器（`tools/pack_singlefile.py`）支持 `--compact` 跨文件统一 WGSL 短名压缩，并自动将调试面板 **0 字节剥离**。

---

## 仓库目录结构

```text
apeiron-wgpu/
├── LICENSE                         # MIT 开源协议
├── README.md                       # 项目说明与快速上手
├── CHANGELOG.md                    # 版本发布记录
├── ARCHITECTURE.md                 # 引擎架构宪法 v2.1
├── docs/
│   ├── API.md                      # 核心 API 速查文档
│   └── screenshots/                # 实机渲染预览截图
├── engine/                         # 纯净零依赖 WebGPU 3D 引擎内核
│   ├── index.js                    # 统一对外聚合入口
│   ├── core/                       # 硬件分级预设、场景图与骨骼动画
│   ├── math/                       # Reverse-Z 投影、CSM 与矩阵库
│   ├── rhi/                        # WebGPU 上下文能力探测与三缓冲异步帧调度器
│   ├── assets/                     # 纯代码程序化 3D 几何与资产构建器
│   ├── render/                     # 模块化渲染器 (apeiron_renderer / pipeline_factory / render_targets / gltf_asset_manager / webgpu_texture_baker)
│   ├── shaders/                    # 跨文件去重 WGSL 着色器套件
│   └── debug/                      # 按需中文瓶颈诊断面板 (apeiron_profiler.js)
├── examples/
│   ├── starter/                    # 零外部资产 3D 示例与新项目复制模板
│   └── harbor-combat/              # 零外部资产雨港战术枪战 FPS 旗舰示例（16 层 PBR 烘焙 + 4x MSAA 视模 + IK 重装机甲 + Web Audio）
└── tools/                          # 纯 Python 零依赖打包、质检与本地预览工具链
```

---

## 3 步快速启动

> 运行环境要求：支持 WebGPU 的桌面或移动现代浏览器（Chrome / Edge 121+ 等）。

### 1. 本地源码实时预览

* **Windows**：双击 `tools/start.bat`（自动在 `http://localhost:8080` 起服并打开 `examples/starter/index.html`）。
* **macOS / Linux / 任意系统**：在仓库根目录运行：
  ```bash
  python3 -m http.server 8080
  ```
  浏览器打开 `http://localhost:8080/examples/starter/index.html`（加 `?profile=1` 自动打开中文性能诊断面板，或随时按 **`F3`** 开关）。

### 2. 一键打包离线单文件 HTML

```bash
# 标准无混淆单文件（保留 F3 中文性能诊断面板）
python3 tools/pack_singlefile.py --target starter --out dist/apeiron-starter-oneshot.html

# 极限紧凑单文件（自动 0 字节剥离诊断面板 + 跨文件统一 WGSL 短名压缩）
python3 tools/pack_singlefile.py --target starter --compact --out dist/apeiron-starter-compact.html

# 打包雨港战术枪战 FPS 旗舰单文件包
python3 tools/pack_singlefile.py --target harbor --compact --out dist/apeiron-harbor-compact.html

# 打包你自己的任意新项目入口 HTML
python3 tools/pack_singlefile.py --html my_game/index.html --compact --out dist/my-game.html
```
### 3. 全链路自动化门禁体检

```bash
python3 tools/verify_build.py --project .
python3 tools/verify_build.py dist/apeiron-starter-compact.html
```

---

## 许可协议

本项目基于 [MIT License](LICENSE) 开源，欢迎自由用于学习、独立游戏与商业项目。
