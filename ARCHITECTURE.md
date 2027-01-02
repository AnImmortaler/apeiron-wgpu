# APEIRON-WGPU 3D 引擎架构宪法（v2.1 实战冻结版）

本宪法是纯原生 WebGPU 3D 引擎 **APEIRON-WGPU** 的最高工程规范，统筹底层数据流、渲染管线红线、性能观、数值安全、显存纪律与自动化门禁。任何功能开发、性能优化或缺陷修复均不得违背本宪法。

---

## 一、第一铁律：性能与画质底线（严禁以阉割换帧率）

1. **严禁降质凑帧（No Quality-Downgrade Cheating）：**
   * 当帧率或 `p99` 不达标时，**严禁**通过砍掉已立项画质特性、降低阴影分辨率、关闭/降档 MSAA、削弱采样精度，或用廉价近似替换高工艺算法（例如用网格正弦波替代物理同心圆雨滴涟漪）来伪造性能提升。
   * 必须优先且彻底消除**纯架构浪费**：合并打断 MSAA 的冗余 RenderPass、恢复硬件 Early-Z/Hi-Z、消除无效显存 Load/Store 与重复 Resolve、开启镜像背面剔除、剔除非投影阴影物、压缩过宽的 MRT 附件格式、消灭主线程 GC 与冗余矩阵计算。
2. **画质权衡透明授权：**
   * 若确实遇到物理算力上限而需要调整任何可见视觉参数，必须事先明确标出“存在画质权衡”及具体视觉差异，经项目负责人批准后方可执行；**严禁将画质降级包装为“零画质损失优化”**。
3. **诚实基准与全链路计时：**
   * 所有 GPU Pass（含第一人称视模、深度解析、透明、雨丝、粒子）必须完整纳入时间戳统计区间，严禁将重负载放在计时窗口之外制造虚假低耗时。
   * 性能验收必须同时考察 `avg / median / p99` 三项指标与实时 GPU 耗时；**任何 `p99 > 1.5 × median` 均判定为帧节拍卡顿不合格**，不得仅以平均 FPS 掩盖跳拍与掉帧感。
   * 禁用丢帧空转型假帧调度；`mapAsync` 等监控回读必须异步错峰，禁止强绑在阴影重绘等最重帧上叠加制造 `p99` 尖刺。

---

## 二、核心架构原则与硬件基线

1. **100% 纯 WebGPU 单一后端与零运行时依赖：**
   * 仅面向 WebGPU 与 WGSL 构建，零 Three.js 或其他第三方运行时渲染库；程序化材质、停机坪与环境光烘焙全部采用纯 WebGPU（`WebGPUTextureBaker` + PMREM）GPU 驻留零拷贝直通，**严禁工程内残留任何 `getContext("webgl2")` / `webgl` 上下文**。
2. **只做通用引擎优化与绝对隔离（红线 / 绿线边界）：**
   * `engine/` 目录严禁反向引用 `games/` 或 `benchmarks/` 目录。
   * **绝对红线（严禁特化 Hack）**：严禁在 `engine/` 内针对某款具体显卡型号（如 `if (gpu.includes("4060"))`）或某款具体游戏的特定网格/地图坐标（如 `if (mesh.name === "container")`）写死特化分支或魔数优化。
   * **鼓励绿线（能力驱动适配）**：允许且鼓励基于 WebGPU 标准进行运行期硬件能力探测（如 `timestamp-query`、`maxTextureDimension2D`、核显/独显/移动端档位自动推荐），让所有硬件按统一标准自动获益。
   * **标准边界（通用旋钮 + 业务配置）**：引擎只暴露通用数学与渲染接口（如 `castShadow`、`allowPlanar`、`staticCascadeBounds`、`maxQueuedFrames`、`msaaSamples`、`envZones`），具体场景参数统一由 `games/` 业务层显式传入。
3. **主流硬件分层与默认限额兼容：**
   * 严格遵循 WebGPU 默认限额（Default Limits），不强依赖非全平台扩展；`timestamp-query`、`float32-filterable` 等扩展均运行期自动探测并平滑降级。
   * 面向全平台提供五档预设（`Mobile / Low / Medium / High / Ultra`），核显与移动端依靠合理分辨率倍率与半分辨率重度后处理（GTAO / 体积雾 / Bloom）保持流畅，高配独显档位（`High / Ultra`）默认提供完整 **4× 硬件 MSAA + 2048 高精度近景 CSM**。
4. **热循环零垃圾回收（Zero-GC）与脏检查纪律：**
   * 每帧 `update` 与 `render` 热路径严禁分配临时向量、矩阵、数组、对象或高开销闭包；高频缓冲一律原地写入预分配 `TypedArray`。
   * 场景树矩阵更新（`Object3D.updateMatrixWorld`）、实体变换上传与 DOM 叠加层样式修改必须执行严格脏检查，静止节点零重算、零冗余 PCIe 上传、零无效样式写回。
5. **统一右手坐标系与 Reverse-Z：**
   * 右手坐标系（Y 轴向上，相机默认朝向 -Z），主深度与视模深度全面采用 Reverse-Z（`depthClearValue = 0.0`，`depthCompare = "greater"`），彻底消除大场景远景 Z-Fighting。

---

## 三、GPU 硬件效率与渲染管线宪法

1. **不透明着色器零 `discard`（誓死保护硬件 Early-Z / Hi-Z）：**
   * 所有不透明主几何管线入口（`fs_gltf_opaque`）**绝对禁止**出现任何 `discard` 指令，保证 GPU 硬件提前深度剔除全速生效。
   * 铁丝网、植被等 Alpha-Mask 镂空材质必须完全隔离至独立的 `fs_gltf_mask` 管线。
   * 主着色器必须采用 WebGPU 标准 **WGSL `@id(n) override` 管线特化常量**（按材质/批次特性位掩码零 GC 懒缓存极简变体）并配合 **Early-Z 遮挡分层排布**（实体遮挡物 → 湿润细节地面 → 自发光 → 水体 → 镂空 → 天空），消除单体 Uber-Shader 寄存器溢出并最大化 SM Warp 占用率与硬件提前深度剔除。
2. **4× MSAA 单遍合并与零中间显存写回：**
   * 禁止在 4× MSAA 主渲染阶段中途插入无关离屏 Pass（如平面镜像反射与 Mipmap 链必须前置在主 Pass 之前完成）。
   * 主场景不透明、镂空、天空、透明、贴花、体积光束、3D 雨丝水花与 GPU 粒子通过 MRT 零写入掩码（`writeMask: 0`）合并入**单一 4× MSAA 超级 Pass**，避免多采样颜色与深度缓冲被反复 `store` / `load`。
   * 第一人称视模不得重复加载整张背景 4× MSAA 颜色缓冲，也不得额外维护全屏 4× 深度解析；应复用多采样颜色附件做独立 Alpha-Clear 4× 渲染与硬件 Resolve，利用预乘 Alpha 通道同时实现抗锯齿轮廓合成与平滑 `isVM` 后处理遮罩。
   * 多采样渲染附件在 Resolve 完成后一律使用 `storeOp: "discard"`，严禁写回无用多采样缓冲到显存。
3. **紧凑 MRT 附件与按需着色：**
   * 仅服务于半分辨率屏幕空间计算（如 GTAO）的法线/粗糙度附件采用 `rgba8unorm` 紧凑打包（`N * 0.5 + 0.5`），禁止滥用 `rgba16float` 造成无谓翻倍带宽。
   * 平面反射采样直接融进不透明主着色器，取消全屏 4× 二次叠加 Pass，使水洼倒影吃满 4× MSAA 且不误盖地面贴花。
   * 开启 4× 硬件 MSAA 时自动跳过冗余的 9-tap FXAA 边缘糊化，仅保留 CAS 锐化与电影颗粒/抖动。
4. **精细几何与阴影剔除：**
   * 平面镜像渲染（`y' = 2 * planeY - y`）对单面不透明网格必须采用 `frontFace: "cw", cullMode: "back"` 背面剔除，禁止全场景 `cullMode: "none"` 白画双倍三角形。
   * 阴影剔除着色器（`cs_gltf_shadow_cull`）必须按 `cullMeta.w` 硬件直剔 `castShadow === false` 的网格（地面、海面、海鸥、贴花、障碍灯等），并结合远中景静态世界空间 CSM 缓存消除静态场景重复烘焙。
5. **显存紧致排布、零冗余 `writeBuffer` 与队列背压纪律：**
   * 间接绘制计数重置（`main / planar / shadow IndirectBuffer`）必须通过 GPU 端 `copyBufferToBuffer` 从静态显存模板拷贝完成，**禁止每帧用 `queue.writeBuffer` 重复经 IPC 上传**；动态实体矩阵与动态顶点必须执行分段脏区间上传，静止 Uniform（`cineParams` / `planar` / `particleParams`）与未变骨骼矩阵严格零上传，防止撑爆 Chromium WebGPU Wire 共享内存环触发主线程 `writeBuffer` 同步阻塞。
   * 顶点缓冲遵循 **Skinned-First** 前置排布，仅为真实蒙皮顶点分配骨骼权重缓冲，防止大场景触发 D3D12 显存溢出；多材质组共享底层几何按范围精准切片复用。
   * 高刷屏或无锁帧环境下，必须在循环入口采用**三缓冲异步 GPU 栅栏调度（`scheduleNextFrame` · 默认 `maxQueuedFrames = 3`）**：用 3 帧在途窗口完整掩盖跨进程 `onSubmittedWorkDone` IPC 往返延迟（消除双缓冲空等气泡），同时将队列严格封顶在 Dawn Wire 共享内存溢出阈值之下，既零假帧、零同步冻结，又跑满硬件真实吞吐。
   * 反射 Mipmap 降采样与后处理 Compute 链（GTAO/Blur、Adapt/VolFog/Bloom/Streak、SSR）必须收束合并为最少数量的 `GPUComputePassEncoder` 批调度，减少冗余 Pass 开关开销；水平面反射结合逆视锥 3D 几何精确早退（平面完全在视锥外时零开销跳过）。

6. **榨干 WebGPU 原生硬件优势铁律（能力探测 + 无损回退）：**
   * 引擎必须充分释放 WebGPU 相对 WebGL2 的代际硬件红利，严禁沿用 WebGL2 时代的阻塞式或串行思维；所有高级原生特性均须遵循“**运行期 `adapter.features` 自动探测，支持则满血启用，不支持则平滑无损回退**”原则：
     1. **全异步多线程管线编译（`createRenderPipelineAsync`）**：场景挂载与加载期必须使用 `Promise.all` 后台并行预热全部特化管线，**严禁在渲染首帧主线程同步调用 `createRenderPipeline`** 造成启动卡顿与计时跳秒。
     2. **静态命令束复用（`GPURenderBundle`）**：对静态主场景、阴影与平面反射绘制列表优先预录 `GPURenderBundle`，每帧以单次 `executeBundles` 替代数百次 JS 侧重复编码。
     3. **原生半精度计算加速（`shader-f16`）**：检测到设备支持 `shader-f16` 时启用 `enable f16;`，在光照中间量、后处理与滤波路径充分释放现代 GPU 双倍 FP16 吞吐并减半 VGPR 寄存器压力（不支持时无缝回退 FP32）。
     4. **硬件裁剪平面（`clip-distances`）**：支持时在平面镜像顶点着色器使用 `@builtin(clip_distances)` 替代片元 `discard`，恢复平面反射 Pass 的硬件 Early-Z。
     5. **全 GPU 驱动剔除与模拟（Hi-Z 遮挡剔除 + `subgroups` + GPU 动画）**：优先通过 GPU Compute（结合上一帧 Hi-Z 深度金字塔遮挡剔除、Warp 级 `subgroups` 归约）与顶点/Compute 动画替代 CPU 逐顶点计算与 PCIe 上传。


---

## 四、数值安全与硬件级防 NaN / Inf 宪法

1. **除零与负底幂零容忍：**
   * 所有法线、切线、视线、半程向量归一化必须经过零长度保护（`safeNorm`），防止背面或退化三角形产生 `0 / 0 = NaN`。
   * 所有非整数次幂 `pow(x, p)` 的底数必须严格 `clamp(x, 0.0, 1.0)` 或 `max(x, 0.0)`。
2. **四层 IEEE-754 位级防火墙：**
   * 在平面反射输出、HDR Mipmap 降采样（`fs_blit`）、主 PBR 光照出口以及 Bloom / Streak / 自适应曝光 / Composite / FXAA 全链路部署 `(bitcast<u32>(v) & 0x7f800000u) == 0x7f800000u` 检测与 `rgba16float` 安全钳制，杜绝任何单个 NaN 像素经滤波扩散为全屏白块、黑洞或横向锯齿。
3. **材质级光学真实性：**
   * 屏幕空间开启 Geometric Specular AA 抑制远景法线闪点；室外 PMREM 烘焙关闭针尖太阳圆盘避免 IBL 重复反射过曝白斑；贴花使用专用 Reverse-Z 正向 `depthBias` 管线杜绝深度闪烁与边缘玻璃框。

---

## 五、数据导向内存与 BindGroup 槽位契约

### 1. 全局 Uber-Buffer 与分桶 Indirect
* 场景网格统一合并存入 Uber Vertex/Index Buffer，按材质与图元合并分桶，配合 `group(3)` 动态 Uniform 偏移（256B 对齐）执行 `drawIndexedIndirect`，保持 `firstInstance = 0`（100% 兼容基础 WebGPU 设备）。

### 2. 全局 BindGroup 槽位规范

| 槽位 | 作用域 | 更新频率 | 绑定内容 |
|---|---|---|---|
| **`group(0)`** | Per-Frame | 每帧 1 次 | `FrameUniforms`（相机矩阵、视锥平面、太阳光、CSM 矩阵、动态点光源、天气与屏幕参数） |
| **`group(1)`** | Per-Scene | 资产/场景/目标变更时 | `ObjectTransform[]`、CSM 深度阵列、GTAO、PMREM 环境贴图阵列、平面反射贴图与参数、`EnvZones`、蒙皮关节矩阵 |
| **`group(2)`** | Per-Material / Per-Pass | 按材质/Pass 切换 | `MaterialUniforms`（144B：基础 PBR、Detail/Macro/Wet/Triplanar 参数）及对应 2D 纹理与采样器 |
| **`group(3)`** | Per-Draw | 动态偏移（256B 对齐） | `DrawControl`（`visibleOffset`、级联索引） |

---

## 六、五档画质预设基线

| 档位 | 分辨率倍率 | 最大 DPR | 硬件 MSAA | CSM 级联 / 尺寸 / PCF | GTAO / 体积雾 | 目标硬件 |
|---|---|---|---|---|---|---|
| **`Mobile`** | `0.60x` | `1.5` | `1×` | 2 级 / `1024` / 4-tap | 关闭 | 手机端 WebGPU（省电优先） |
| **`Low`** | `0.65x` | `1.0` | `1×` | 2 级 / `1024` / 4-tap | 关闭 | 入门核显、老旧设备 |
| **`Medium`** | `0.85x` | `1.5` | `1×` | 2 级 / `1536` / 4-tap | 半分辨率开启 | 主流核显（Iris Xe / 680M / M1） |
| **`High`** | `1.00x` | `1.5` | **`4×`** | 3 级 / **`2048`** / 8-tap | 半分辨率开启 | 主流独显（RTX 2060 / 3060 / 4060 / RX 6600） |
| **`Ultra`** | `1.00x` | `2.0` | **`4×`** | 3 级 / **`2048`** / 12-tap | 高精采样开启 | 中高端独显（RTX 4060 Ti+ / M3 Pro+） |

---

## 七、单文件打包与自动化质检门禁铁律

1. **禁止跨文件 WGSL 宏引用（`[CROSS-WGSL]` 硬门禁）：** 任何被着色器拼接的 WGSL 公共宏必须与消费者位于同一 JS 文件内，确保 `--compact` 逐文件 WGSL 局部短名化后 100% 合法可编译。
2. **零死代码、100% 离线纯净与按需诊断工具剥离：** 每次合入必须保持 0 断链、0 孤立死文件、0 外部 CDN/运行时依赖、0 废弃着色器；面向引擎开发者与游戏开发者的内置调试/诊断模块（如 `?audit=1` 哨兵、`?profile=1` / `F3` 实时性能瓶颈诊断面板）须遵循**默认休眠零开销、按需唤出**原则，并在 `--compact` 玩家发布包中自动零字节剥离。
3. **三轨交付与 SHA-256 自打包逐字节闭环：** 每次版本交付必须 0 报错通过 `tools/verify_build.py` 与 `tools/audit_project.py`（15/15 特性矩阵 + 11 核心 Bridge 类覆盖），并产出未压缩对照（`--no-minify`）、公平无混淆（`oneshot`）、极限紧凑（`--compact`）三轨离线单文件，且纯净源码包解压重打的三轨产物须与交付物 **SHA-256 100% 逐字节一致**。
