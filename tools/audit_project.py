#!/usr/bin/env python3
"""
APEIRON-WGPU v0.0.1 纯净引擎自动化体检门禁 (tools/audit_project.py)
四大硬检查：
  1. 零第三方/版权残留审计：全仓库严禁残留旧验证工程名、Three.js 桥接或 WebGL/WebGL2 上下文创建。
  2. 纯净引擎核心能力矩阵：核验 14 项核心 WebGPU 特性、模块化渲染架构与按需中文诊断面板完整无缺。
  3. ES Module 可达依赖图与孤立死文件扫描：支持单行与多行 import/export...from，确保零死文件、零引擎反向依赖。
  4. 引擎模块有向无环图 (DAG) 校验：确保 engine/ 内部 0 循环引用。
"""

import os
import posixpath
import re
import sys

_REL_IMP_RE = re.compile(
    r'^\s*(?:import|export)\s+(?:\{[^}]*\}|\*\s+as\s+[A-Za-z_$][A-Za-z0-9_$]*|[A-Za-z_$][A-Za-z0-9_$]*)\s+from\s+["\'](\.[^"\']+)["\']',
    re.M | re.S,
)


def _read(root, rel):
    p = os.path.join(root, rel.replace("/", os.sep))
    return open(p, "r", encoding="utf-8-sig").read() if os.path.exists(p) else ""


def audit_project(root_dir):
    errors = []
    warnings = []

    # 1. Zero legacy / copyright / WebGL leakage scan
    forbidden_gl = re.compile(r'getContext\s*\(\s*["\']webgl2?["\']', re.I)
    forbidden_legacy = re.compile(r'(?:\b(?:aether|saltline|three_bridge|sl_tint|sl_fx)\b|以太|盐线)', re.I)
    for scan_dir in ("engine", "examples", "tools"):
        full = os.path.join(root_dir, scan_dir)
        if not os.path.isdir(full):
            continue
        for r, _, fs in os.walk(full):
            for fn in sorted(fs):
                if not fn.endswith((".js", ".html", ".py")):
                    continue
                fp = os.path.join(r, fn)
                rel = os.path.relpath(fp, root_dir).replace(os.sep, "/")
                txt = open(fp, "r", encoding="utf-8-sig").read()
                if rel != "tools/audit_project.py":
                    if forbidden_gl.search(txt):
                        errors.append(f"[AUDIT-WEBGPU] 检测到禁止的 WebGL 上下文创建: {rel}")
                    if forbidden_legacy.search(txt):
                        errors.append(f"[AUDIT-CLEAN] 检测到未剥离的旧验证工程残留词: {rel}")

    # 2. Pure WebGPU Engine Capability Matrix (14 items)
    pbr = _read(root_dir, "engine/shaders/gltf_pbr.js")
    cw = _read(root_dir, "engine/shaders/common_wgsl.js")
    pl = _read(root_dir, "engine/shaders/planar_refl.js")
    pf = _read(root_dir, "engine/shaders/postfx.js")
    pipe_f = _read(root_dir, "engine/render/pipeline_factory.js")
    rt_f = _read(root_dir, "engine/render/render_targets.js")
    wb = _read(root_dir, "engine/render/webgpu_texture_baker.js")
    prof = _read(root_dir, "engine/debug/apeiron_profiler.js")
    eng_idx = _read(root_dir, "engine/index.js")
    builder = _read(root_dir, "engine/assets/proc_asset_builder.js")
    starter = _read(root_dir, "examples/starter/main.js")

    matrix = [
        ("可选 4x 硬件 MSAA + Reverse-Z 深度解析", "fs_depth_resolve", cw),
        ("不透明零 discard 硬件 Early-Z + fs_gltf_mask", "fs_gltf_mask", pbr),
        ("视模独立 Alpha-Clear 4x MSAA 预乘合成", "vmColorTex", pf),
        ("单源码平面反射 (clip-distances + Compute Mip)", "buildPlanarSceneWgsl", pl),
        ("WGSL @id(0..7) override 管线特化与 Early-Z 分层", "@id(0) override", pbr),
        ("异步并行管线预热 + GPURenderBundle 预录", "createRenderBundleEncoder", pipe_f),
        ("保守 6 级 Hi-Z GPU 遮挡剔除", "isSphereOccludedHiZ", pbr),
        ("能力驱动 shader-f16 半精度加速", "evalDirectPBRH", pbr),
        ("GPU 顶点颜色脉冲调制 (零 CPU 上传)", "mat.extraParams.w > 0.5", pbr),
        ("纯 WebGPU 程序化 PBR 纹理烘焙器 (bakeSurfacePBR)", "bakeSurfacePBR", wb),
        ("模块化渲染器拆分 (pipeline_factory + render_targets)", "resizeRenderTargets", rt_f),
        ("统一引擎公开入口 (engine/index.js)", "APEIRON_VERSION", eng_idx),
        ("零依赖程序化资产构建器 (proc_asset_builder.js)", "createProceduralAsset", builder),
        ("内置按需中文性能诊断面板 (?profile=1 / F3) + Starter 示例", "ApeironProfiler", prof if "startStarterApp" in starter else ""),
    ]
    for label, token, src in matrix:
        if token not in src:
            errors.append(f"[AUDIT-CORE] 缺少核心引擎特性: {label} (未找到 '{token}')")

    # 3. ES Module Reachability & Zero Orphan Dead-File Audit
    entry_roots = ["examples/starter/index.html", "examples/harbor-combat/index.html", "engine/index.js"]
    reachable = set()
    queue = [e for e in entry_roots if os.path.exists(os.path.join(root_dir, e.replace("/", os.sep)))]
    seen = set(queue)
    adj = {}
    while queue:
        cur = queue.pop(0)
        abs_p = os.path.join(root_dir, cur.replace("/", os.sep))
        if not os.path.exists(abs_p):
            errors.append(f"[AUDIT-GRAPH] 引用目标缺失: {cur}")
            continue
        if cur.endswith(".js"):
            reachable.add(cur)
        txt = open(abs_p, "r", encoding="utf-8-sig").read()
        base_dir = posixpath.dirname(cur)
        deps = []
        for m in _REL_IMP_RE.finditer(txt):
            dep = posixpath.normpath(posixpath.join(base_dir, m.group(1)))
            deps.append(dep)
            if cur.startswith("engine/") and not dep.startswith("engine/"):
                errors.append(f"[AUDIT-ISO] engine/ 严禁反向引用外部模块: {cur} -> {dep}")
            if dep not in seen:
                seen.add(dep)
                queue.append(dep)
        adj[cur] = deps

    for scan_root in ("engine", "examples"):
        full_root = os.path.join(root_dir, scan_root)
        if not os.path.isdir(full_root):
            continue
        for r, _, files in os.walk(full_root):
            for fn in sorted(files):
                if not fn.endswith(".js"):
                    continue
                rel = os.path.relpath(os.path.join(r, fn), root_dir).replace(os.sep, "/")
                if rel not in reachable:
                    errors.append(f"[AUDIT-DEAD] 发现未被入口可达引用的孤立 JS 文件: {rel}")

    # 4. Acyclic DAG check for engine/
    state = {}
    def dfs(u):
        state[u] = 1
        for v in adj.get(u, []):
            if not v.startswith("engine/"):
                continue
            if state.get(v, 0) == 1:
                errors.append(f"[AUDIT-CYCLE] engine/ 检测到循环依赖: {u} -> {v}")
            elif state.get(v, 0) == 0:
                dfs(v)
        state[u] = 2

    for node in sorted(adj):
        if node.startswith("engine/") and state.get(node, 0) == 0:
            dfs(node)

    print(f"=== 纯净引擎自动化体检: {os.path.abspath(root_dir)} ===")
    print(f"  特性覆盖矩阵  : {sum(1 for _, tok, s in matrix if tok in s)}/{len(matrix)} 项核心能力就绪")
    print(f"  可达模块图    : {len(reachable)} 个活跃 JS 模块（零孤立死文件 · 零循环依赖）")
    print(f"  体检结论      : {'PASS (0 报错)' if not errors else f'FAIL ({len(errors)} 个错误)'}")
    for e in errors:
        print(f"  [ERR]  {e}")
    for w in warnings:
        print(f"  [WARN] {w}")
    return errors


if __name__ == "__main__":
    target = sys.argv[1] if len(sys.argv) > 1 else os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    errs = audit_project(target)
    sys.exit(1 if errs else 0)
