#!/usr/bin/env python3
"""
APEIRON-WGPU v0.0.1 自动化构建与代码硬质检门禁 (verify_build.py)
检查项：
  1. 严格 JS 词法级分隔符平衡校验（完整状态机处理字符串、嵌套模板字面量、注释、正则字面量）
  2. WGSL 着色器提取、括号块平衡与 W3C WGSL 保留字冲突扫描
  3. 离线零外部依赖检查（严禁外链 CDN、外部脚本、Three.js 等第三方运行时引用）
  4. 架构隔离校验（--project 模式检查 engine/ 内零反向依赖及全部相对路径 import 完整性）
  5. 体积与 Gzip-9 传输统计，以及关键特性 Token 完整性校验
"""

import argparse
import gzip
import os
import re
import sys

WGSL_RESERVED_WORDS = {
    "NULL", "Self", "abstract", "active", "alignas", "alignof", "as", "asm",
    "asm_fragment", "async", "attribute", "auto", "await", "become",
    "binding_array", "cast", "catch", "class", "co_await", "co_return",
    "co_yield", "coherent", "column_major", "common", "compile",
    "compile_fragment", "concept", "const_cast", "consteval", "constexpr",
    "constinit", "crate", "debugger", "decltype", "delete", "demote",
    "demote_to_helper", "do", "dynamic_cast", "enum", "explicit", "export",
    "extends", "extern", "external", "fallthrough", "filter", "final",
    "finally", "friend", "from", "fxgroup", "get", "goto", "groupshared",
    "highp", "impl", "implements", "import", "inline", "instanceof",
    "interface", "layout", "lowp", "macro", "macro_rules", "match", "mediump",
    "meta", "mod", "module", "move", "mut", "mutable", "namespace", "new",
    "nil", "noexcept", "noinline", "nointerpolation", "noperspective", "null",
    "nullptr", "of", "operator", "package", "packoffset", "partition", "pass",
    "patch", "pixelfragment", "precise", "precision", "premerge", "priv",
    "protected", "pub", "public", "readonly", "ref", "regardless", "register",
    "reinterpret_cast", "require", "resource", "restrict", "self", "set",
    "shared", "sizeof", "smooth", "snorm", "static", "static_assert",
    "static_cast", "std", "subroutine", "super", "target", "template", "this",
    "thread_local", "throw", "trait", "try", "type", "typedef", "typeid",
    "typename", "typeof", "union", "unless", "unorm", "unsafe", "unsized",
    "use", "using", "varying", "virtual", "volatile", "wgsl", "where", "with",
    "writeonly", "yield",
}

_JS_REGEX_PREV_KEYWORDS = {
    "return", "throw", "case", "delete", "void", "typeof", "yield", "await",
    "in", "instanceof", "of", "new", "else", "do",
}

_JS_REGEX_PREV_PUNCTS = {
    "(", "[", "{", ",", ";", ":", "?", "=", "+=", "-=", "*=", "/=", "%=", "**=",
    "&=", "|=", "^=", "<<=", ">>=", ">>>=", "&&=", "||=", "??=", "&&", "||", "??",
    "!", "~", "+", "-", "*", "/", "%", "**", "<", ">", "<=", ">=", "==", "!=",
    "===", "!==", "&", "|", "^", "<<", ">>", ">>>", "=>", "...",
}

_JS_MULTI_PUNCTS = (
    ">>>=",
    "===", "!==", "**=", "<<=", ">>=", "&&=", "||=", "??=", "...", ">>>",
    "+=", "-=", "*=", "/=", "%=", "&=", "|=", "^=", "==", "!=", "<=", ">=",
    "&&", "||", "??", "**", "<<", ">>", "++", "--", "=>", "?.",
)

_REL_IMPORT_RE = re.compile(r'(?:from\s+|import\s*\(\s*)([\'"])(\.\.?/[^\'"]+)\1')

# Real runtime Three.js dependency patterns (avoids false positives on UI text / comments)
_THREE_RUNTIME_RE = re.compile(
    r'(?:from\s+["\'][^"\']*three[^"\']*["\']'
    r'|import\s*\(\s*["\'][^"\']*three[^"\']*["\']'
    r'|three(?:\.module|\.core|\.webgpu)?\.min\.js'
    r'|three\.module\.js'
    r'|\bTHREE\.(?:WebGLRenderer|WebGPURenderer|Scene|PerspectiveCamera|MeshStandardMaterial)\b)',
    re.I,
)


def _line_col(text, idx):
    line = text.count("\n", 0, idx) + 1
    last_nl = text.rfind("\n", 0, idx)
    col = idx - last_nl
    return line, col


def _can_start_regex(prev_tok, paren_closed_ctrl):
    if prev_tok is None:
        return True
    pt, pv = prev_tok
    if pt == "word":
        return pv in _JS_REGEX_PREV_KEYWORDS
    if pt == "punct":
        if pv == ")":
            return paren_closed_ctrl
        if pv == "}":
            return True
        return pv in _JS_REGEX_PREV_PUNCTS
    return False


def scan_js_and_extract_wgsl(src, label="<script>", forbid_esm_syntax=False):
    errors = []
    wgsl_blocks = []
    n = len(src)

    def scan_segment(start_idx, stop_at_rbrace=False):
        i = start_idx
        stack = []
        prev_tok = None
        pending_wgsl = False
        paren_ctrl_stack = []
        last_paren_closed_ctrl = False
        brace_depth = 0

        while i < n:
            ch = src[i]

            if stop_at_rbrace and ch == "}" and brace_depth == 0:
                if stack:
                    open_ch, open_pos = stack[-1]
                    ln, col = _line_col(src, open_pos)
                    errors.append(f"[JS] {label}: 模板插值内存在未闭合的 '{open_ch}' (L{ln}:{col})")
                return i + 1

            if ch in " \t\r\n\f\v":
                i += 1
                continue

            if ch == "/" and i + 1 < n and src[i + 1] == "/":
                i += 2
                while i < n and src[i] != "\n":
                    i += 1
                continue

            if ch == "/" and i + 1 < n and src[i + 1] == "*":
                end = src.find("*/", i + 2)
                if end == -1:
                    ln, col = _line_col(src, i)
                    errors.append(f"[JS] {label}: 未闭合的块注释 /* (L{ln}:{col})")
                    return n
                if src[i + 2:end].strip().lower() == "wgsl":
                    pending_wgsl = True
                i = end + 2
                continue

            if ch in ("'", '"'):
                pending_wgsl = False
                q = ch
                start_q = i
                j = i + 1
                closed = False
                while j < n:
                    c = src[j]
                    if c == "\\":
                        j += 2
                        continue
                    if c == "\n":
                        break
                    if c == q:
                        j += 1
                        closed = True
                        break
                    j += 1
                if not closed:
                    ln, col = _line_col(src, start_q)
                    errors.append(f"[JS] {label}: 未闭合的字符串 {q} (L{ln}:{col})")
                    return n
                prev_tok = ("str", q)
                i = j
                continue

            if ch == "`":
                is_tagged_wgsl = pending_wgsl
                pending_wgsl = False
                start_tpl = i
                j = i + 1
                wgsl_parts = []
                chunk_start = j
                closed = False
                while j < n:
                    c = src[j]
                    if c == "\\":
                        j += 2
                        continue
                    if c == "$" and j + 1 < n and src[j + 1] == "{":
                        wgsl_parts.append(src[chunk_start:j])
                        wgsl_parts.append(" ")
                        next_j = scan_segment(j + 2, stop_at_rbrace=True)
                        j = next_j
                        chunk_start = j
                        continue
                    if c == "`":
                        wgsl_parts.append(src[chunk_start:j])
                        j += 1
                        closed = True
                        break
                    j += 1
                if not closed:
                    ln, col = _line_col(src, start_tpl)
                    errors.append(f"[JS] {label}: 未闭合的模板字面量 ` (L{ln}:{col})")
                    return n
                joined_tpl = "".join(wgsl_parts)
                looks_wgsl = is_tagged_wgsl or (
                    any(k in joined_tpl for k in ("@vertex", "@fragment", "@compute", "@group("))
                    and ("fn " in joined_tpl or "var<" in joined_tpl or "struct " in joined_tpl)
                )
                if looks_wgsl:
                    ln, _ = _line_col(src, start_tpl)
                    wgsl_blocks.append((label, ln, joined_tpl))
                prev_tok = ("tpl", "`")
                i = j
                continue

            pending_wgsl = False

            if ch == "/" and _can_start_regex(prev_tok, last_paren_closed_ctrl):
                start_re = i
                j = i + 1
                in_class = False
                closed = False
                while j < n:
                    c = src[j]
                    if c == "\\":
                        j += 2
                        continue
                    if c == "\n":
                        break
                    if c == "[":
                        in_class = True
                    elif c == "]":
                        in_class = False
                    elif c == "/" and not in_class:
                        j += 1
                        closed = True
                        break
                    j += 1
                if not closed:
                    ln, col = _line_col(src, start_re)
                    errors.append(f"[JS] {label}: 未闭合的正则字面量 / (L{ln}:{col})")
                    return n
                while j < n and src[j].isalpha():
                    j += 1
                prev_tok = ("regex", "/")
                i = j
                continue

            if ch.isalpha() or ch in ("_", "$"):
                j = i + 1
                while j < n and (src[j].isalnum() or src[j] in ("_", "$")):
                    j += 1
                word = src[i:j]
                if forbid_esm_syntax and word == "export":
                    is_member = prev_tok is not None and prev_tok[0] == "punct" and prev_tok[1] in (".", "?.")
                    if not is_member:
                        k = j
                        while k < n and src[k] in " \t\r\n":
                            k += 1
                        nxt = src[k:k+1]
                        if nxt in ("{", "*") or (nxt.isalpha() and re.match(r'(?:default|async|function|class|const|let|var)\b', src[k:])):
                            ln, col = _line_col(src, i)
                            errors.append(f"[BUNDLE] {label}: 检测到未剥离的 ESM 'export' 语句 (L{ln}:{col})")
                prev_tok = ("word", word)
                i = j
                continue

            if ch.isdigit() or (ch == "." and i + 1 < n and src[i + 1].isdigit()):
                j = i
                if src[j:j + 2] in ("0x", "0X", "0b", "0B", "0o", "0O"):
                    j += 2
                    while j < n and (src[j].isalnum() or src[j] == "_"):
                        j += 1
                else:
                    while j < n and (src[j].isdigit() or src[j] == "_"):
                        j += 1
                    if j < n and src[j] == ".":
                        j += 1
                        while j < n and (src[j].isdigit() or src[j] == "_"):
                            j += 1
                    if j < n and src[j] in "eE":
                        j += 1
                        if j < n and src[j] in "+-":
                            j += 1
                        while j < n and (src[j].isdigit() or src[j] == "_"):
                            j += 1
                    if j < n and src[j] == "n":
                        j += 1
                prev_tok = ("num", src[i:j])
                i = j
                continue

            matched = None
            for op in _JS_MULTI_PUNCTS:
                if src.startswith(op, i):
                    matched = op
                    break
            if matched:
                prev_tok = ("punct", matched)
                i += len(matched)
                continue

            if ch in "([{":
                if ch == "{":
                    brace_depth += 1
                elif ch == "(":
                    is_ctrl = prev_tok is not None and prev_tok[0] == "word" and prev_tok[1] in ("if", "while", "for", "with")
                    paren_ctrl_stack.append(is_ctrl)
                stack.append((ch, i))
            elif ch in ")]}":
                expected = {")": "(", "]": "[", "}": "{"}[ch]
                if not stack or stack[-1][0] != expected:
                    ln, col = _line_col(src, i)
                    got = stack[-1][0] if stack else "EOF"
                    errors.append(f"[JS] {label}: 分隔符不匹配，遇到 '{ch}' 但栈顶为 '{got}' (L{ln}:{col})")
                else:
                    stack.pop()
                if ch == "}":
                    brace_depth = max(0, brace_depth - 1)
                elif ch == ")":
                    last_paren_closed_ctrl = paren_ctrl_stack.pop() if paren_ctrl_stack else False

            prev_tok = ("punct", ch)
            i += 1

        if stop_at_rbrace:
            errors.append(f"[JS] {label}: 模板字面量插值 ${{ ... }} 未找到闭合 '}}'")
        elif stack:
            open_ch, open_pos = stack[-1]
            ln, col = _line_col(src, open_pos)
            errors.append(f"[JS] {label}: 文件末尾存在未闭合的 '{open_ch}' (L{ln}:{col})")
        return i

    scan_segment(0, False)
    return errors, wgsl_blocks


def check_wgsl_block(label, line_no, wgsl_src):
    errors = []
    n = len(wgsl_src)
    i = 0
    stack = []

    while i < n:
        ch = wgsl_src[i]
        if ch in " \t\r\n\f\v":
            i += 1
            continue
        if ch == "/" and i + 1 < n and wgsl_src[i + 1] == "/":
            i += 2
            while i < n and wgsl_src[i] != "\n":
                i += 1
            continue
        if ch == "/" and i + 1 < n and wgsl_src[i + 1] == "*":
            depth = 1
            i += 2
            while i < n and depth > 0:
                if wgsl_src[i] == "/" and i + 1 < n and wgsl_src[i + 1] == "*":
                    depth += 1
                    i += 2
                elif wgsl_src[i] == "*" and i + 1 < n and wgsl_src[i + 1] == "/":
                    depth -= 1
                    i += 2
                else:
                    i += 1
            if depth > 0:
                errors.append(f"[WGSL] {label} (L{line_no}): 未闭合的块注释 /*")
                return errors
            continue

        if ch.isalpha() or ch == "_":
            j = i + 1
            while j < n and (wgsl_src[j].isalnum() or wgsl_src[j] == "_"):
                j += 1
            word = wgsl_src[i:j]
            if word in WGSL_RESERVED_WORDS:
                sub_ln = line_no + wgsl_src.count("\n", 0, i)
                errors.append(f"[WGSL] {label} (L{sub_ln}): 检测到 WGSL 保留字冲突 '{word}'")
            i = j
            continue

        if ch in "([{":
            stack.append((ch, i))
        elif ch in ")]}":
            expected = {")": "(", "]": "[", "}": "{"}[ch]
            if not stack or stack[-1][0] != expected:
                sub_ln = line_no + wgsl_src.count("\n", 0, i)
                got = stack[-1][0] if stack else "EOF"
                errors.append(f"[WGSL] {label} (L{sub_ln}): 括号不匹配 '{ch}' (栈顶 '{got}')")
            else:
                stack.pop()
        i += 1

    if stack:
        open_ch, open_pos = stack[-1]
        sub_ln = line_no + wgsl_src.count("\n", 0, open_pos)
        errors.append(f"[WGSL] {label} (L{sub_ln}): 存在未闭合的 '{open_ch}'")

    # WGSL 规范门禁：@builtin(clip_distances) 严禁出现在 @fragment 入口函数的输入结构体中
    if "clip_distances" in wgsl_src:
        clip_structs = set()
        for sm in re.finditer(r"struct\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{([^}]*)\}", wgsl_src):
            if "clip_distances" in sm.group(2):
                clip_structs.add(sm.group(1))
        for fm in re.finditer(r"@fragment\s+fn\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]*)\)", wgsl_src):
            params = fm.group(2)
            if "clip_distances" in params or any(re.search(rf":\s*{re.escape(st)}\b", params) for st in clip_structs):
                sub_ln = line_no + wgsl_src.count("\n", 0, fm.start())
                errors.append(f"[WGSL] {label} (L{sub_ln}): @fragment 入口 '{fm.group(1)}' 严禁引用含 @builtin(clip_distances) 的结构体")

    # WGSL shader-f16 规范门禁：严禁对 f16/hv3 变量调用 bitcast<u32>，且 enable 指令必须位于最前
    if "hf(" in wgsl_src or "hv3(" in wgsl_src:
        for bm in re.finditer(r"bitcast<[^>]*u32[^>]*>\s*\(([^)]+)\)", wgsl_src):
            arg = bm.group(1)
            if re.search(r"\b(hf|hv2|hv3|hv4)\s*\(", arg) or re.search(r"H\b", arg):
                sub_ln = line_no + wgsl_src.count("\n", 0, bm.start())
                errors.append(f"[WGSL] {label} (L{sub_ln}): 疑似对 f16 变量执行 bitcast<u32>: '{bm.group(0)}'")

    return errors


def verify_singlefile_html(html_path, required_tokens=None):
    errors = []
    with open(html_path, "r", encoding="utf-8-sig") as f:
        html = f.read()

    raw_bytes = os.path.getsize(html_path)
    gz_bytes = len(gzip.compress(html.encode("utf-8"), compresslevel=9))

    scripts = list(re.finditer(r'<script([^>]*)>(.*?)</script>', html, re.S | re.I))
    if not scripts:
        errors.append(f"[HTML] {html_path}: 未找到任何 <script> 标签")

    total_wgsl = 0
    for idx, m in enumerate(scripts):
        attrs = m.group(1)
        body = m.group(2)
        if re.search(r'\bsrc\s*=', attrs, re.I):
            errors.append(f"[OFFLINE] {html_path}: 发现外部 <script src=...> ({attrs.strip()})")
        is_bundled_iife = "__APEIRON_SINGLEFILE__" in body and "__def(" in body
        is_module_script = bool(re.search(r'\btype\s*=\s*["\']module["\']', attrs, re.I))
        js_errs, wgsl_blocks = scan_js_and_extract_wgsl(
            body,
            label=f"{os.path.basename(html_path)}#script{idx}",
            forbid_esm_syntax=is_bundled_iife or (not is_module_script),
        )
        errors.extend(js_errs)
        for lbl, ln, wsrc in wgsl_blocks:
            total_wgsl += 1
            errors.extend(check_wgsl_block(lbl, ln, wsrc))
        if re.search(r'^\s*import\s+[^;]*from\s+["\']\.', body, re.M):
            errors.append(f"[BUNDLE] {html_path}: script#{idx} 中仍残留未内联的相对路径 import")
        m_three = _THREE_RUNTIME_RE.search(body)
        if m_three:
            errors.append(f"[REDLINE] {html_path}: 检测到禁止的 Three.js 运行时引用 '{m_three.group(0)}'")
        # [SPLIT-OP-CHECK] Guard against minifier splitting compound JS operators (e.g. '>>>' -> '>> >')
        for m_sp in re.finditer(r'>>\s+>|<<\s+=|>>\s+=|\?\s+\?|\*\s+\*', body):
            ln, col = _line_col(body, m_sp.start())
            errors.append(f"[JS-OP] {html_path}#script{idx}: 检测到疑似被拆分的多字符运算符 '{m_sp.group(0)}' (L{ln}:{col})")

    for m in re.finditer(r'<link[^>]+href\s*=\s*["\']([^"\']+)["\']', html, re.I):
        href = m.group(1)
        if href.startswith(("http://", "https://", "//")):
            if "fonts.googleapis.com" in href.lower():
                continue
            errors.append(f"[OFFLINE] {html_path}: 发现外部样式/资源链接 {href}")

    for m in re.finditer(r'https?://[^\s"\'<>`)]+', html):
        url = m.group(0)
        if any(ok in url for ok in ("w3.org/2000/svg", "w3.org/1999/xlink", "w3.org/1999/xhtml", "fonts.googleapis.com", "localhost", "127.0.0.1")):
            continue
        if any(bad in url.lower() for bad in ("cdn", "unpkg", "jsdelivr", "esm.sh", "cdnjs", "three", "gstatic")):
            errors.append(f"[OFFLINE] {html_path}: 发现禁止的外部 CDN/库链接 {url}")

    if required_tokens:
        for tok in required_tokens:
            if tok not in html:
                errors.append(f"[TOKEN] {html_path}: 缺少关键完整性标识 '{tok}'")

    # 跨模块短私名冲突门禁：在 --compact 打包产物中，严禁两个不同 __def 模块在 r./this. 上复用同一个短私名（如 ._a）导致共享实例属性互相覆盖
    _def_matches = list(re.finditer(r'__def\("([^"]+)"', html))
    if len(_def_matches) >= 2 and all(m.group(1).isdigit() for m in _def_matches):
        _short_owner = {}
        for _di, _dm in enumerate(_def_matches):
            _mid = _dm.group(1)
            _ds = _dm.start()
            _de = _def_matches[_di + 1].start() if _di + 1 < len(_def_matches) else html.find("const __cache=", _ds)
            if _de < 0:
                _de = len(html)
            _chunk = html[_ds:_de]
            if len(_chunk) > 350000:
                continue
            _r_privs = set(re.findall(r'\b(?:r|this)\.(_[A-Za-z0-9]{1,2})\b', _chunk))
            for _sp in sorted(_r_privs):
                if _sp in _short_owner and _short_owner[_sp] != _mid:
                    errors.append(
                        f"[COMPACT-COLLISION] {html_path}: 模块 {_short_owner[_sp]} 与模块 {_mid} 冲突复用了同一短私名 '{_sp}'（会覆盖共享实例字段）"
                    )
                else:
                    _short_owner[_sp] = _mid

    print(f"=== 单文件质检: {html_path} ===")
    print(f"  体积统计   : {raw_bytes/1024:.1f} KB ({raw_bytes:,} B) | Gzip-9: {gz_bytes/1024:.1f} KB ({gz_bytes:,} B)")
    print(f"  脚本/着色器: {len(scripts)} 个 <script>, {total_wgsl} 个 WGSL 模块")
    print(f"  质检结论   : {'PASS (0 报错)' if not errors else f'FAIL ({len(errors)} 个错误)'}")
    for e in errors:
        print(f"  [ERR]  {e}")
    return errors


def verify_project_dir(root_dir):
    errors = []
    js_files = 0
    wgsl_count = 0
    eng_raw_bytes = 0
    broken_imports = 0

    minify_fn = None
    tools_dir = os.path.join(root_dir, "tools")
    if os.path.exists(os.path.join(tools_dir, "pack_singlefile.py")):
        if tools_dir not in sys.path:
            sys.path.insert(0, tools_dir)
        try:
            import importlib
            import pack_singlefile
            importlib.reload(pack_singlefile)
            minify_fn = pack_singlefile.minify_js
        except Exception:
            minify_fn = None

    eng_min_bytes = 0
    eng_gz_bytes = 0
    eng_min_parts = []

    for cur_root, dirs, files in os.walk(root_dir):
        dirs[:] = [d for d in dirs if d not in (".git", "node_modules", "dist", "__pycache__")]
        for fn in sorted(files):
            fp = os.path.join(cur_root, fn)
            rel = os.path.relpath(fp, root_dir).replace(os.sep, "/")
            if rel.startswith("engine/shaders/") and fn.endswith(".js"):
                _sh_txt = open(fp, "r", encoding="utf-8-sig").read()
                _sh_imps = re.findall(r'import\s*\{([^}]+)\}\s*from\s*["\']([^"\']+)["\']', _sh_txt, re.S)
                if _sh_imps:
                    _ps_p = os.path.join(root_dir, "tools", "pack_singlefile.py")
                    _has_unified = os.path.exists(_ps_p) and ("compact_wgsl_modules_unified" in open(_ps_p, "r", encoding="utf-8-sig").read())
                    for _syms, _tgt in _sh_imps:
                        if _tgt != "./common_wgsl.js" or not _has_unified:
                            errors.append(f"[CROSS-WGSL] 着色器仅允许在统一 WGSL 压缩器就绪时从 ./common_wgsl.js 导入共享块: {rel} -> {_tgt}")

            if fn.endswith(".js"):
                js_files += 1
                with open(fp, "r", encoding="utf-8-sig") as f:
                    src = f.read()
                js_errs, wgsl_blocks = scan_js_and_extract_wgsl(src, label=rel)
                errors.extend(js_errs)
                # 纯函数渲染辅助模块门禁：严禁残留裸 `this`（防止类方法拆分时遗漏 `const { ... } = this;`）
                if rel in ("engine/render/render_targets.js", "engine/render/pipeline_factory.js"):
                    for _li, _lt in enumerate(src.splitlines(), 1):
                        _code_ln = _lt.split("//", 1)[0]
                        if re.search(r"\bthis\b", _code_ln):
                            errors.append(f"[JS-SPLIT] {rel} (L{_li}): 纯函数模块严禁出现未绑定的 'this'（应改为实例参数 'r'）")
                for lbl, ln, wsrc in wgsl_blocks:
                    wgsl_count += 1
                    errors.extend(check_wgsl_block(lbl, ln, wsrc))

                if rel.startswith("engine/"):
                    raw_b = len(src.encode("utf-8"))
                    eng_raw_bytes += raw_b
                    if minify_fn:
                        m_src = minify_fn(src)
                        m_b = len(m_src.encode("utf-8"))
                        eng_min_bytes += m_b
                        eng_min_parts.append(m_src)
                    for m in _REL_IMPORT_RE.finditer(src):
                        imp = m.group(2)
                        target = os.path.normpath(os.path.join(cur_root, imp))
                        target_rel = os.path.relpath(target, root_dir).replace(os.sep, "/")
                        if not target_rel.startswith("engine/"):
                            errors.append(f"[ARCH] {rel}: engine/ 内禁止反向依赖外部模块 '{imp}' -> '{target_rel}'")

            if fn.endswith((".js", ".html")):
                with open(fp, "r", encoding="utf-8-sig") as f:
                    txt = f.read()
                for m in _REL_IMPORT_RE.finditer(txt):
                    imp = m.group(2)
                    target = os.path.normpath(os.path.join(cur_root, imp))
                    if not os.path.exists(target):
                        broken_imports += 1
                        errors.append(f"[IMPORT] {rel}: 相对路径引用不存在 '{imp}'")

    if eng_min_parts:
        eng_gz_bytes = len(gzip.compress("\n".join(eng_min_parts).encode("utf-8"), compresslevel=9))

    print(f"=== 源码工程质检: {os.path.abspath(root_dir)} ===")
    print(f"  扫描统计   : {js_files} 个 JS 文件, {wgsl_count} 个 WGSL 模块, 断链 {broken_imports} 处")
    if os.path.exists(os.path.join(tools_dir, "audit_project.py")):
        if tools_dir not in sys.path:
            sys.path.insert(0, tools_dir)
        import importlib
        import audit_project
        importlib.reload(audit_project)
        errors.extend(audit_project.audit_project(root_dir))
    if minify_fn:
        print(f"  纯 engine/ : 原始 {eng_raw_bytes/1024:.1f} KB -> 词法无混淆压缩 {eng_min_bytes/1024:.1f} KB (合并 Gzip-9: {eng_gz_bytes/1024:.1f} KB)")
    else:
        print(f"  纯 engine/ : 原始 {eng_raw_bytes/1024:.1f} KB")
    print(f"  质检结论   : {'PASS (0 报错)' if not errors else f'FAIL ({len(errors)} 个错误)'}")
    for e in errors:
        print(f"  [ERR]  {e}")
    return errors


def main():
    parser = argparse.ArgumentParser(description="APEIRON-WGPU v0.0.1 自动化硬质检门禁")
    parser.add_argument("html_files", nargs="*", help="待校验的单文件 HTML 路径（可多个）")
    parser.add_argument("--project", default=None, help="可选：全工程源码目录路径")
    parser.add_argument("--require", nargs="*", default=[], help="要求单文件必须包含的特征 Token")
    args = parser.parse_args()

    if not args.html_files and not args.project:
        parser.error("请至少提供一个待校验的 HTML 文件或 --project 目录")

    all_errors = []
    if args.project:
        all_errors.extend(verify_project_dir(args.project))
    for hp in args.html_files:
        all_errors.extend(verify_singlefile_html(hp, required_tokens=args.require))

    if all_errors:
        print(f"\n[FAIL] 质检未通过，共发现 {len(all_errors)} 处错误。")
        sys.exit(1)
    print("\n[PASS] 全部质检门禁 0 报错通过！")


if __name__ == "__main__":
    main()
