# APEIRON-WGPU Changelog

## v0.0.1 (2027-01-02)

首个公开开源预览版本（零第三方运行时依赖、MIT 协议开源）：

- **纯净独立内核与模块化拆分**：将核心渲染器按单向无环职责拆分为 `apeiron_renderer.js`、`pipeline_factory.js` 与 `render_targets.js`，零死代码、零外部依赖。
- **完整 WebGPU 原生特性栈**：可选 4× 硬件 MSAA + Reverse-Z 深度解析、2048 错相 CSM 级联阴影、5-tap 单遍融合平面反射（含 `clip-distances` 硬件裁剪与单遍 Compute Mip）、6 级保守 Hi-Z GPU 遮挡剔除、WGSL `@id override` 管线特化、`createRenderPipelineAsync` 按需并发预热、`GPURenderBundle` 静态命令束复用、能力驱动 `shader-f16` 半精度加速与 GPU 顶点脉冲调制。
- **通用光影、大气与电影级后处理旋钮**：公开 `iblDiffuseIntensity`、`iblSpecIntensity`、`fogStartDist`、`fogSunScatter`、`agxMix`、`agxContrast`、`agxSaturation`、`vignetteStrength`、`rippleStrength`、`rippleScale`、`ssrStrength`、`weatheringStrength`、`sunFlareStrength`、`lensDirtStrength` 等全套通用参数；包含粗糙度感知 GTAO、双层八面体线性 Mip PMREM IBL、全天候天空/水体散射、硬件深度遮挡太阳光晕鬼影及标准 RGBA 柔光粒子着色器。
- **纯 WebGPU 程序化烘焙与资产工具**：内置 `WebGPUTextureBaker.bakeSurfacePBR(...)`（零外部图片烘焙带 Mipmap 的 PBR 贴图，完整转义 W3C WGSL 保留字）、`proc_geo_core.js`、`proc_asset_builder.js` 与通用 `FPSController` / `TouchControls`。
- **双零资产官方示例**：包含 `examples/starter/`（玄武岩雨后广场与动态脉冲雕塑）与 `examples/harbor-combat/`（538 KB 单文件零外部资产雨港战术枪战 FPS 实战示例）。
- **按需中文性能诊断与离线打包质检工具链**：内置 `F3` / `?profile=1` 性能瓶颈诊断面板（支持切屏暂停保护与 30s 报告导出，`--compact` 自动 0 字节剥离）；配套零依赖 Python 单文件打包器与全链路静态门禁 `verify_build.py` / `audit_project.py`。
