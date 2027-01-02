#!/usr/bin/env python3
"""
APEIRON-WGPU v0.0.1 零依赖单文件 HTML 打包器（纯 Python 词法压缩 / --compact 紧凑发行 / --no-minify 原始对照）
用法：
  1) 打包 Starter 3D 示例（默认词法无混淆压缩，保留 F3 中文性能诊断面板）：
     python tools/pack_singlefile.py --target starter --out dist/apeiron-starter-oneshot.html
  2) 极限紧凑发行包（自动 0 字节剥离 @APEIRON_DEBUG 面板 + 跨文件统一 WGSL 短名压缩）：
     python tools/pack_singlefile.py --target starter --compact --out dist/apeiron-starter-compact.html
  3) 打包雨港战术枪战 FPS 旗舰示例：
     python tools/pack_singlefile.py --target harbor --compact --out dist/apeiron-harbor-compact.html
  4) 打包任意自定义 3D 项目入口 HTML（可选 --glb 内嵌模型）：
     python tools/pack_singlefile.py --html my_game/index.html --compact --out dist/my-game.html
"""
import argparse
import base64
import gzip
import json
import os
import posixpath
import re

TARGETS = {
    "starter": "examples/starter/index.html",
    "harbor": "examples/harbor-combat/index.html",
}
IMPORT_RE = re.compile(
    r'^\s*import\s+\{([^}]+)\}\s+from\s+["\'](\.[^"\']+)["\']\s*;?',
    re.M | re.S,
)

REEXPORT_RE = re.compile(
    r'^\s*export\s+\{([^}]+)\}\s+from\s+["\'](\.[^"\']+)["\']\s*;?',
    re.M | re.S,
)

EXPORT_DECL_RE = re.compile(
    r'^(\s*)export\s+(async\s+function|function|class|const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)',
    re.M,
)

EXPORT_LIST_RE = re.compile(
    r'^\s*export\s*\{([^}]+)\}\s*;?',
    re.M | re.S,
)

# ---------------------------------------------------------------------------
# Pure-Python Lexical (Zero-Obfuscation) Minifier for WGSL, JS, and CSS
# Never renames identifiers, never alters runtime semantics or ASI behavior.
# ---------------------------------------------------------------------------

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

_JS_ASI_RESTRICTED_PREV = {
    "return", "throw", "break", "continue", "yield", "await", "debugger",
}

_JS_SAFE_JOIN_AFTER = {
    ";", "{", ",", "(", "[", ":", "?", "=", "+=", "-=", "*=", "/=", "%=", "**=",
    "&=", "|=", "^=", "<<=", ">>=", ">>>=", "&&=", "||=", "??=", "&&", "||", "??",
    "+", "-", "*", "/", "%", "**", "<", ">", "<=", ">=", "==", "!=", "===", "!==",
    "&", "|", "^", "<<", ">>", ">>>", "=>", ".", "?.", "...", "!", "~",
}

_JS_SAFE_JOIN_BEFORE = {
    ";", ",", ")", "]", "}", ".", "?.", ":", "?", "&&", "||", "??",
    "=", "+=", "-=", "*=", "/=", "%=", "**=", "&=", "|=", "^=", "<<=", ">>=", ">>>=",
    "&&=", "||=", "??=", "==", "!=", "===", "!==", "<", ">", "<=", ">=", "=>",
    "else", "catch", "finally",
}

_JS_MULTI_PUNCTS = (
    ">>>=",
    "===", "!==", "**=", "<<=", ">>=", "&&=", "||=", "??=", "...", ">>>",
    "+=", "-=", "*=", "/=", "%=", "&=", "|=", "^=", "==", "!=", "<=", ">=",
    "&&", "||", "??", "**", "<<", ">>", "++", "--", "=>", "?.",
)

_WGSL_MULTI_PUNCTS = (
    "<<=", ">>=",
    "->", "<=", ">=", "==", "!=", "&&", "||", "<<", ">>",
    "+=", "-=", "*=", "/=", "%=", "&=", "|=", "^=", "++", "--",
)


def _is_ident_start(ch):
    return ch.isalpha() or ch in ("_", "$")


def _is_ident_part(ch):
    return ch.isalnum() or ch in ("_", "$")


def _is_wgsl_ident_start(ch):
    return ch.isalpha() or ch == "_"


def _is_wgsl_ident_part(ch):
    return ch.isalnum() or ch == "_"


def _wgsl_need_space(prev_tok, next_tok):
    if not prev_tok or not next_tok:
        return False
    pt, pv = prev_tok
    nt, nv = next_tok
    if pt in ("word", "num") and nt in ("word", "num"):
        return True
    p_last = pv[-1]
    n_first = nv[0]
    # Keep space between closing '>' or ')' and a following keyword/ident for Dawn/Tint safety
    if pv == ">" and nt == "word":
        return True
    if p_last == ">" and n_first in (">", "="):
        return True
    if p_last == "<" and n_first in ("<", "="):
        return True
    if p_last == "-" and n_first in ("-", ">", "="):
        return True
    if p_last == "+" and n_first in ("+", "="):
        return True
    if p_last == "/" and n_first in ("/", "*", "="):
        return True
    if p_last == "*" and n_first in ("/", "="):
        return True
    if p_last in ("=", "!", "&", "|", "^", "%") and n_first == "=":
        return True
    if p_last == "&" and n_first == "&":
        return True
    if p_last == "|" and n_first == "|":
        return True
    return False


def minify_wgsl_chunk(text, keep_leading_nl=False, keep_trailing_nl=False):
    """Lexical WGSL minifier: strips comments & redundant whitespace, zero renaming."""
    n = len(text)
    i = 0
    tokens = []
    while i < n:
        ch = text[i]
        if ch in " \t\r\n\f\v":
            i += 1
            continue
        if ch == "/" and i + 1 < n and text[i + 1] == "/":
            i += 2
            while i < n and text[i] != "\n":
                i += 1
            continue
        if ch == "/" and i + 1 < n and text[i + 1] == "*":
            depth = 1
            i += 2
            while i < n and depth > 0:
                if text[i] == "/" and i + 1 < n and text[i + 1] == "*":
                    depth += 1
                    i += 2
                elif text[i] == "*" and i + 1 < n and text[i + 1] == "/":
                    depth -= 1
                    i += 2
                else:
                    i += 1
            continue
        if _is_wgsl_ident_start(ch):
            j = i + 1
            while j < n and _is_wgsl_ident_part(text[j]):
                j += 1
            tokens.append(("word", text[i:j]))
            i = j
            continue
        if ch.isdigit() or (ch == "." and i + 1 < n and text[i + 1].isdigit()):
            j = i
            if text[j:j + 2] in ("0x", "0X"):
                j += 2
                while j < n and (text[j] in "0123456789abcdefABCDEF"):
                    j += 1
                if j < n and text[j] in "uifh":
                    j += 1
            else:
                while j < n and text[j].isdigit():
                    j += 1
                if j < n and text[j] == ".":
                    j += 1
                    while j < n and text[j].isdigit():
                        j += 1
                if j < n and text[j] in "eE":
                    j += 1
                    if j < n and text[j] in "+-":
                        j += 1
                    while j < n and text[j].isdigit():
                        j += 1
                if j < n and text[j] in "uifh":
                    j += 1
            tokens.append(("num", text[i:j]))
            i = j
            continue
        matched = None
        for op in _WGSL_MULTI_PUNCTS:
            if text.startswith(op, i):
                matched = op
                break
        if matched:
            tokens.append(("punct", matched))
            i += len(matched)
            continue
        tokens.append(("punct", ch))
        i += 1

    if not tokens:
        return "\n" if (keep_leading_nl or keep_trailing_nl) else ""

    out = []
    if keep_leading_nl:
        out.append("\n")
    prev = None
    for tok in tokens:
        if prev is not None and _wgsl_need_space(prev, tok):
            out.append(" ")
        out.append(tok[1])
        prev = tok
    if keep_trailing_nl:
        out.append("\n")
    return "".join(out)


def _js_need_space(prev_tok, next_tok):
    if not prev_tok or not next_tok:
        return False
    pt, pv = prev_tok
    nt, nv = next_tok
    word_like = ("word", "num")
    if pt in word_like and nt in word_like:
        return True
    if pt == "num" and nt == "punct" and nv == ".":
        if "." not in pv and "e" not in pv.lower():
            return True
    if pt == "word" and nt == "regex":
        return True
    if pt == "regex" and nt in word_like:
        return True
    p_last = pv[-1]
    n_first = nv[0]
    if p_last == "+" and n_first in ("+", "="):
        return True
    if p_last == "-" and n_first in ("-", "="):
        return True
    if p_last == "/" and (n_first in ("/", "*", "=") or nt == "regex"):
        return True
    if p_last == "<" and n_first in ("!", "-", "<", "="):
        return True
    if p_last == "!" and n_first in ("-", "="):
        return True
    if p_last == ">" and n_first in (">", "="):
        return True
    if p_last == "=" and n_first in ("=", ">"):
        return True
    if p_last == "&" and n_first in ("&", "="):
        return True
    if p_last == "|" and n_first in ("|", "="):
        return True
    if p_last == "?" and n_first in ("?", "."):
        return True
    if p_last == "*" and n_first in ("*", "=", "/"):
        return True
    return False


def _can_start_regex(prev_tok, paren_stack_top_is_ctrl):
    if prev_tok is None:
        return True
    pt, pv = prev_tok
    if pt == "word":
        return pv in _JS_REGEX_PREV_KEYWORDS
    if pt == "punct":
        if pv == ")":
            return paren_stack_top_is_ctrl
        if pv == "}":
            return True
        return pv in _JS_REGEX_PREV_PUNCTS
    return False


def _lex_and_minify_js(src, start_idx=0, stop_at_rbrace=False, regex_log=None, compact_templates=False):
    """Lexical JS minifier with full string/regex/nested-template & WGSL support."""
    n = len(src)
    i = start_idx
    out = []
    prev_tok = None
    had_nl = False
    pending_wgsl = False
    pending_glsl = False
    brace_depth = 0
    paren_stack = []
    last_paren_closed_ctrl = False

    def emit(tok_type, tok_val):
        nonlocal prev_tok, had_nl
        if prev_tok is not None:
            if had_nl:
                pt, pv = prev_tok
                must_keep_nl = False
                if pt == "word" and pv in _JS_ASI_RESTRICTED_PREV:
                    must_keep_nl = True
                elif tok_type == "punct" and tok_val in ("++", "--"):
                    must_keep_nl = True
                elif not (
                    (pt == "punct" and pv in _JS_SAFE_JOIN_AFTER)
                    or (tok_type in ("punct", "word") and tok_val in _JS_SAFE_JOIN_BEFORE)
                ):
                    must_keep_nl = True
                if must_keep_nl:
                    out.append("\n")
                elif _js_need_space(prev_tok, (tok_type, tok_val)):
                    out.append(" ")
            else:
                if _js_need_space(prev_tok, (tok_type, tok_val)):
                    out.append(" ")
        out.append(tok_val)
        prev_tok = (tok_type, tok_val)
        had_nl = False

    while i < n:
        ch = src[i]

        if stop_at_rbrace and ch == "}" and brace_depth == 0:
            return "".join(out), i + 1

        if ch in " \t\r\n\f\v":
            if ch in "\r\n":
                had_nl = True
            i += 1
            continue

        if ch == "/" and i + 1 < n and src[i + 1] == "/":
            i += 2
            while i < n and src[i] != "\n":
                i += 1
            had_nl = True
            continue

        if ch == "/" and i + 1 < n and src[i + 1] == "*":
            end = src.find("*/", i + 2)
            if end == -1:
                i = n
                break
            comment_body = src[i + 2:end]
            if "\n" in comment_body or "\r" in comment_body:
                had_nl = True
            tag_l = comment_body.strip().lower()
            if tag_l == "wgsl":
                pending_wgsl = True
            elif tag_l == "glsl":
                pending_glsl = True
            i = end + 2
            continue

        if ch in ("'", '"'):
            pending_wgsl = False
            pending_glsl = False
            quote = ch
            j = i + 1
            while j < n:
                c = src[j]
                if c == "\\":
                    j += 2
                    continue
                if c == quote:
                    j += 1
                    break
                j += 1
            emit("str", src[i:j])
            i = j
            continue

        if ch == "`":
            is_wgsl = pending_wgsl
            is_glsl = pending_glsl
            pending_wgsl = False
            pending_glsl = False
            prefix = "/*wgsl*/" if is_wgsl else ""
            parts = [prefix, "`"]
            j = i + 1
            chunk_start = j
            chunk_idx = 0
            has_interp = False
            raw_chunks = []
            expr_chunks = []
            while j < n:
                c = src[j]
                if c == "\\":
                    j += 2
                    continue
                if c == "$" and j + 1 < n and src[j + 1] == "{":
                    raw_chunks.append(src[chunk_start:j])
                    has_interp = True
                    chunk_idx += 1
                    expr_min, next_j = _lex_and_minify_js(
                        src, j + 2, stop_at_rbrace=True, regex_log=regex_log, compact_templates=compact_templates
                    )
                    expr_chunks.append(expr_min)
                    j = next_j
                    chunk_start = j
                    continue
                if c == "`":
                    raw_chunks.append(src[chunk_start:j])
                    j += 1
                    break
                j += 1
            for ci, raw_chunk in enumerate(raw_chunks):
                if is_wgsl:
                    lead_nl = ci > 0 and raw_chunk[:1] in ("\n", "\r", " ", "\t")
                    trail_nl = (ci < len(expr_chunks)) and raw_chunk[-1:] in ("\n", "\r", " ", "\t")
                    parts.append(minify_wgsl_chunk(raw_chunk, lead_nl, trail_nl))
                elif is_glsl and not has_interp:
                    parts.append(minify_glsl_chunk(raw_chunk))
                elif compact_templates and not has_interp and _looks_like_glsl(raw_chunk):
                    parts.append(minify_glsl_chunk(raw_chunk))
                elif compact_templates and not has_interp and _looks_like_html_template(raw_chunk):
                    parts.append(minify_html_chunk(raw_chunk))
                else:
                    parts.append(raw_chunk)
                if ci < len(expr_chunks):
                    parts.append("${")
                    parts.append(expr_chunks[ci])
                    parts.append("}")
            parts.append("`")
            emit("tpl", "".join(parts))
            i = j
            continue

        pending_wgsl = False
        pending_glsl = False

        if ch == "/" and _can_start_regex(prev_tok, last_paren_closed_ctrl):
            j = i + 1
            in_class = False
            while j < n:
                c = src[j]
                if c == "\\":
                    j += 2
                    continue
                if c == "[":
                    in_class = True
                elif c == "]":
                    in_class = False
                elif c == "/" and not in_class:
                    j += 1
                    break
                j += 1
            while j < n and src[j].isalpha():
                j += 1
            tok_re = src[i:j]
            if regex_log is not None:
                regex_log.append(tok_re)
            emit("regex", tok_re)
            i = j
            continue

        if _is_ident_start(ch):
            j = i + 1
            while j < n and _is_ident_part(src[j]):
                j += 1
            emit("word", src[i:j])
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
            emit("num", src[i:j])
            i = j
            continue

        matched = None
        for op in _JS_MULTI_PUNCTS:
            if src.startswith(op, i):
                matched = op
                break
        if matched:
            emit("punct", matched)
            i += len(matched)
            continue

        if ch == "{":
            brace_depth += 1
        elif ch == "}":
            brace_depth = max(0, brace_depth - 1)
        elif ch == "(":
            is_ctrl = prev_tok is not None and prev_tok[0] == "word" and prev_tok[1] in ("if", "while", "for", "with")
            paren_stack.append(is_ctrl)
        elif ch == ")":
            last_paren_closed_ctrl = paren_stack.pop() if paren_stack else False

        emit("punct", ch)
        i += 1

    return "".join(out), i


def minify_js(src, regex_log=None, compact_templates=False):
    res, _ = _lex_and_minify_js(src, 0, False, regex_log=regex_log, compact_templates=compact_templates)
    return res


def minify_css(css):
    out = []
    n = len(css)
    i = 0
    while i < n:
        ch = css[i]
        if ch in ("'", '"'):
            q = ch
            j = i + 1
            while j < n:
                if css[j] == "\\":
                    j += 2
                    continue
                if css[j] == q:
                    j += 1
                    break
                j += 1
            out.append(css[i:j])
            i = j
            continue
        if ch == "/" and i + 1 < n and css[i + 1] == "*":
            end = css.find("*/", i + 2)
            i = n if end == -1 else end + 2
            continue
        if ch in " \t\r\n\f\v":
            while i < n and css[i] in " \t\r\n\f\v":
                i += 1
            out.append(" ")
            continue
        out.append(ch)
        i += 1
    s = "".join(out).strip()
    s = re.sub(r'\s*([{}:;,>~])\s*', r'\1', s)
    s = s.replace(";}", "}")
    return s



# ---------------------------------------------------------------------------
# Phase 9A: Lossless GLSL/HTML Template Minifiers + Safe --compact Compactors
# ---------------------------------------------------------------------------

_DEBUG_BLOCK_RE = re.compile(r'/\*\s*@APEIRON_DEBUG_START\s*\*/.*?/\*\s*@APEIRON_DEBUG_END\s*\*/', re.S)

_GLSL_MULTI_PUNCTS = (
    "<<=", ">>=", "==", "!=", "<=", ">=", "&&", "||", "^^", "++", "--",
    "+=", "-=", "*=", "/=", "%=", "&=", "|=", "^=", "<<", ">>",
)

_GLSL_DETECT_RE = re.compile(
    r'\b(?:void\s+(?:main|surf)\s*\(|precision\s+(?:highp|mediump|lowp)\s+float|'
    r'uniform\s+(?:sampler2D|vec[234]|mat[234]|float|int)|layout\s*\(\s*location|'
    r'gl_Position|varying\s+|attribute\s+)\b'
)

def _looks_like_glsl(text):
    if len(text) < 40:
        return False
    if "#include" in text and "void " not in text and "uniform " not in text:
        return False
    return ("#version" in text) or bool(_GLSL_DETECT_RE.search(text))

def _looks_like_html_template(text):
    s = text.strip()
    if len(s) < 60:
        return False
    return s.startswith("<") and s.endswith(">") and ("</" in s)

def minify_html_chunk(text):
    s = re.sub(r'>\s+<', '><', text)
    s = re.sub(r'[ \t\r\n]+', ' ', s)
    return s.strip()

def minify_glsl_chunk(text):
    """Lossless lexical GLSL minifier: strips comments & redundant whitespace, keeps #preprocessor lines intact."""
    text = re.sub(r'/\*.*?\*/', ' ', text, flags=re.S)
    lines = text.splitlines()
    out_parts = []
    code_buf = []

    def flush_code():
        if not code_buf:
            return
        chunk = "\n".join(code_buf)
        code_buf.clear()
        n = len(chunk)
        i = 0
        toks = []
        while i < n:
            ch = chunk[i]
            if ch in " \t\r\n\f\v":
                i += 1
                continue
            if _is_wgsl_ident_start(ch):
                j = i + 1
                while j < n and _is_wgsl_ident_part(chunk[j]):
                    j += 1
                toks.append(("word", chunk[i:j]))
                i = j
                continue
            if ch.isdigit() or (ch == "." and i + 1 < n and chunk[i + 1].isdigit()):
                j = i
                if chunk[j:j + 2] in ("0x", "0X"):
                    j += 2
                    while j < n and chunk[j] in "0123456789abcdefABCDEFuU":
                        j += 1
                else:
                    while j < n and chunk[j].isdigit():
                        j += 1
                    if j < n and chunk[j] == ".":
                        j += 1
                        while j < n and chunk[j].isdigit():
                            j += 1
                    if j < n and chunk[j] in "eE":
                        j += 1
                        if j < n and chunk[j] in "+-":
                            j += 1
                        while j < n and chunk[j].isdigit():
                            j += 1
                    if j < n and chunk[j] in "fFuU":
                        j += 1
                toks.append(("num", chunk[i:j]))
                i = j
                continue
            matched = None
            for op in _GLSL_MULTI_PUNCTS:
                if chunk.startswith(op, i):
                    matched = op
                    break
            if matched:
                toks.append(("punct", matched))
                i += len(matched)
                continue
            toks.append(("punct", ch))
            i += 1
        if not toks:
            return
        res = []
        prev = None
        for tok in toks:
            if prev is not None and _wgsl_need_space(prev, tok):
                res.append(" ")
            res.append(tok[1])
            prev = tok
        out_parts.append("".join(res))

    for raw_line in lines:
        cidx = raw_line.find("//")
        line = raw_line[:cidx] if cidx != -1 else raw_line
        stripped = line.strip()
        if not stripped:
            continue
        if stripped.startswith("#"):
            flush_code()
            if out_parts and not out_parts[-1].endswith("\n"):
                out_parts.append("\n")
            out_parts.append(stripped + "\n")
        else:
            code_buf.append(stripped)
    flush_code()
    return "".join(out_parts)

_WGSL_RESERVED = {
    "alias","bitcast","break","case","const","const_assert","continue","continuing",
    "default","diagnostic","discard","else","enable","false","fn","for","if","let",
    "loop","override","requires","return","struct","switch","true","var","while",
    "bool","f16","f32","i32","u32","hf","hv2","hv3","hv4","vec2","vec3","vec4","mat2x2","mat2x3","mat2x4",
    "mat3x2","mat3x3","mat3x4","mat4x2","mat4x3","mat4x4","array","atomic","ptr",
    "sampler","sampler_comparison","texture_1d","texture_2d","texture_2d_array",
    "texture_3d","texture_cube","texture_cube_array","texture_multisampled_2d",
    "texture_storage_1d","texture_storage_2d","texture_storage_2d_array","texture_storage_3d",
    "texture_depth_2d","texture_depth_2d_array","texture_depth_cube","texture_depth_cube_array",
    "texture_depth_multisampled_2d","texture_external",
    "uniform","storage","workgroup","private","function","read","write","read_write",
    "rgba8unorm","rgba8snorm","rgba8uint","rgba8sint","rgba16uint","rgba16sint","rgba16float",
    "r32uint","r32sint","r32float","rg32uint","rg32sint","rg32float","rgba32uint","rgba32sint","rgba32float",
    "bgra8unorm",
    "vertex","fragment","compute","group","binding","location","builtin","workgroup_size",
    "interpolate","invariant","align","size","id","must_use",
    "vertex_index","instance_index","position","front_facing","frag_depth","sample_index","clip_distances",
    "subgroups","subgroupAdd","subgroupBroadcastFirst","subgroup_invocation_id","subgroup_size",
    "sample_mask","local_invocation_id","local_invocation_index","global_invocation_id",
    "workgroup_id","num_workgroups",
    "abs","acos","acosh","all","any","arrayLength","asin","asinh","atan","atan2","atanh",
    "atomicAdd","atomicAnd","atomicCompareExchangeWeak","atomicExchange","atomicLoad",
    "atomicMax","atomicMin","atomicOr","atomicStore","atomicSub","atomicXor",
    "ceil","clamp","cos","cosh","countLeadingZeros","countOneBits","countTrailingZeros",
    "cross","degrees","determinant","distance","dot","dpdx","dpdxCoarse","dpdxFine",
    "dpdy","dpdyCoarse","dpdyFine","exp","exp2","extractBits","faceForward","firstLeadingBit",
    "firstTrailingBit","floor","fma","fract","frexp","fwidth","fwidthCoarse","fwidthFine",
    "insertBits","inverseSqrt","ldexp","length","log","log2","max","min","mix","modf",
    "normalize","pack2x16float","pack2x16snorm","pack2x16unorm","pack4x8snorm","pack4x8unorm",
    "pow","quantizeToF16","radians","reflect","refract","reverseBits","round","saturate",
    "select","sign","sin","sinh","smoothstep","sqrt","step","storageBarrier","tan","tanh",
    "textureDimensions","textureGather","textureGatherCompare","textureLoad","textureNumLayers",
    "textureNumLevels","textureNumSamples","textureSample","textureSampleBias",
    "textureSampleCompare","textureSampleCompareLevel","textureSampleGrad","textureSampleLevel",
    "textureStore","transpose","trunc","unpack2x16float","unpack2x16snorm","unpack2x16unorm",
    "unpack4x8snorm","unpack4x8unorm","workgroupBarrier","workgroupUniformLoad",
    "NULL","Self","abstract","active","alignas","alignof","as","asm",
    "asm_fragment","async","attribute","auto","await","become",
    "binding_array","cast","catch","class","co_await","co_return",
    "co_yield","coherent","column_major","common","compile",
    "compile_fragment","concept","const_cast","consteval","constexpr",
    "constinit","crate","debugger","decltype","delete","demote",
    "demote_to_helper","do","dynamic_cast","enum","explicit","export",
    "extends","extern","external","fallthrough","filter","final",
    "finally","friend","from","fxgroup","get","goto","groupshared",
    "highp","impl","implements","import","inline","instanceof",
    "interface","layout","lowp","macro","macro_rules","match","mediump",
    "meta","mod","module","move","mut","mutable","namespace","new",
    "nil","noexcept","noinline","nointerpolation","noperspective","null",
    "nullptr","of","operator","package","packoffset","partition","pass",
    "patch","pixelfragment","precise","precision","premerge","priv",
    "protected","pub","public","readonly","ref","regardless","register",
    "reinterpret_cast","require","resource","restrict","self","set",
    "shared","sizeof","smooth","snorm","static","static_assert",
    "static_cast","std","subroutine","super","target","template","this",
    "thread_local","throw","trait","try","type","typedef","typeid",
    "typename","typeof","union","unless","unorm","unsafe","unsized",
    "use","using","varying","virtual","volatile","wgsl","where","with",
    "writeonly","yield","in","is","to","on","op","up",
}
_SWIZZLE_RE = re.compile(r'^(?:[xyzw]{1,4}|[rgba]{1,4})$')

def _wgsl_short_names():
    c1 = "cdefhijklmnopqstuv"
    c2 = "abcdefghijklmnopqrstuvwxyz0123456789"
    for a in c1:
        yield a
    for a in c1:
        for b in c2:
            name = a + b
            if name not in _WGSL_RESERVED and not _SWIZZLE_RE.match(name):
                yield name
    for a in c1:
        for b in c2:
            for c in c2:
                name = a + b + c
                if name not in _WGSL_RESERVED and not _SWIZZLE_RE.match(name):
                    yield name

def _tokenize_wgsl(src):
    n = len(src)
    i = 0
    toks = []
    while i < n:
        ch = src[i]
        if ch in " \t\r\n\f\v":
            i += 1
            continue
        if ch == "/" and i + 1 < n and src[i + 1] == "/":
            i += 2
            while i < n and src[i] != "\n":
                i += 1
            continue
        if ch == "/" and i + 1 < n and src[i + 1] == "*":
            depth = 1
            i += 2
            while i < n and depth > 0:
                if src[i:i + 2] == "/*":
                    depth += 1; i += 2
                elif src[i:i + 2] == "*/":
                    depth -= 1; i += 2
                else:
                    i += 1
            continue
        if _is_wgsl_ident_start(ch):
            j = i + 1
            while j < n and _is_wgsl_ident_part(src[j]):
                j += 1
            toks.append(("word", src[i:j]))
            i = j
            continue
        if ch.isdigit() or (ch == "." and i + 1 < n and src[i + 1].isdigit()):
            j = i
            if src[j:j + 2] in ("0x", "0X"):
                j += 2
                while j < n and src[j] in "0123456789abcdefABCDEF":
                    j += 1
                if j < n and src[j] in "uifh":
                    j += 1
            else:
                while j < n and src[j].isdigit():
                    j += 1
                if j < n and src[j] == ".":
                    j += 1
                    while j < n and src[j].isdigit():
                        j += 1
                if j < n and src[j] in "eE":
                    j += 1
                    if j < n and src[j] in "+-":
                        j += 1
                    while j < n and src[j].isdigit():
                        j += 1
                if j < n and src[j] in "uifh":
                    j += 1
            toks.append(("num", src[i:j]))
            i = j
            continue
        matched = None
        for op in _WGSL_MULTI_PUNCTS:
            if src.startswith(op, i):
                matched = op
                break
        if matched:
            toks.append(("punct", matched))
            i += len(matched)
            continue
        toks.append(("punct", ch))
        i += 1
    return toks


def _extract_wgsl_spans(js_src):
    spans = []
    n = len(js_src)
    i = 0
    pending_wgsl = False
    while i < n:
        ch = js_src[i]
        if ch in " \t\r\n\f\v":
            i += 1; continue
        if ch == "/" and i + 1 < n and js_src[i + 1] == "/":
            i += 2
            while i < n and js_src[i] != "\n": i += 1
            continue
        if ch == "/" and i + 1 < n and js_src[i + 1] == "*":
            end = js_src.find("*/", i + 2)
            if end == -1: break
            if js_src[i + 2:end].strip().lower() == "wgsl":
                pending_wgsl = True
            i = end + 2
            continue
        if ch in ("'", '"'):
            pending_wgsl = False
            q = ch; i += 1
            while i < n:
                if js_src[i] == "\\": i += 2
                elif js_src[i] == q: i += 1; break
                else: i += 1
            continue
        if ch == "`":
            is_w = pending_wgsl
            pending_wgsl = False
            i += 1
            cstart = i
            cidx = 0
            while i < n:
                c = js_src[i]
                if c == "\\":
                    i += 2; continue
                if c == "$" and i + 1 < n and js_src[i + 1] == "{":
                    if is_w:
                        spans.append((cstart, i, cidx > 0, True))
                    cidx += 1
                    i += 2; depth = 1
                    while i < n and depth > 0:
                        if js_src[i] == "{": depth += 1
                        elif js_src[i] == "}": depth -= 1
                        i += 1
                    cstart = i
                    continue
                if c == "`":
                    if is_w:
                        spans.append((cstart, i, cidx > 0, False))
                    i += 1
                    break
                i += 1
            continue
        pending_wgsl = False
        i += 1
    return spans


def compact_wgsl_modules_unified(shader_sources):
    """Cross-file unified WGSL identifier compactor: guarantees identical short names across shared WGSL imports."""
    per_file = {}
    entry_points = set()
    all_words = set()
    attr_words = set()
    declared = set()

    for rel_path, js_src in shader_sources.items():
        spans = _extract_wgsl_spans(js_src)
        chunk_tokens = [_tokenize_wgsl(js_src[a:b]) for a, b, _, _ in spans]
        per_file[rel_path] = (js_src, spans, chunk_tokens)
        for toks in chunk_tokens:
            m = len(toks)
            in_struct = False
            struct_brace = 0
            for k, (tt, tv) in enumerate(toks):
                if tt == "punct":
                    if in_struct:
                        if tv == "{": struct_brace += 1
                        elif tv == "}":
                            struct_brace -= 1
                            if struct_brace <= 0:
                                in_struct = False
                    continue
                if tt != "word":
                    continue
                all_words.add(tv)
                if k > 0 and toks[k - 1] == ("punct", "@"):
                    attr_words.add(tv)
                if k >= 3 and toks[k - 3] == ("punct", "@") and toks[k - 1] == ("punct", "("):
                    attr_words.add(tv)
                if tv == "fn" and k + 1 < m and toks[k + 1][0] == "word":
                    fn_name = toks[k + 1][1]
                    b = k - 1
                    is_entry = False
                    while b >= 0:
                        if toks[b] == ("punct", ")"):
                            pd = 1; b -= 1
                            while b >= 0 and pd > 0:
                                if toks[b] == ("punct", ")"): pd += 1
                                elif toks[b] == ("punct", "("): pd -= 1
                                b -= 1
                            continue
                        if toks[b][0] == "word" and toks[b][1] in ("vertex", "fragment", "compute", "workgroup_size"):
                            is_entry = True
                            break
                        if toks[b] == ("punct", "@"):
                            b -= 1; continue
                        break
                    if is_entry or fn_name.startswith(("vs_", "fs_", "cs_")):
                        entry_points.add(fn_name)
                    else:
                        declared.add(fn_name)
                    p = k + 2
                    if p < m and toks[p] == ("punct", "("):
                        pd = 1; p += 1
                        while p < m and pd > 0:
                            if toks[p] == ("punct", "("): pd += 1
                            elif toks[p] == ("punct", ")"): pd -= 1
                            elif pd == 1 and toks[p][0] == "word" and p + 1 < m and toks[p + 1] == ("punct", ":"):
                                declared.add(toks[p][1])
                            p += 1
                elif tv == "struct" and k + 1 < m and toks[k + 1][0] == "word":
                    declared.add(toks[k + 1][1])
                    in_struct = True
                    struct_brace = 0
                elif in_struct and struct_brace == 1 and k + 1 < m and toks[k + 1] == ("punct", ":"):
                    if not (k > 0 and toks[k - 1] in (("punct", "@"), ("punct", "("))):
                        declared.add(tv)
                elif tv in ("let", "const") and k + 1 < m and toks[k + 1][0] == "word":
                    declared.add(toks[k + 1][1])
                elif tv == "var":
                    p = k + 1
                    if p < m and toks[p] == ("punct", "<"):
                        ad = 1; p += 1
                        while p < m and ad > 0:
                            if toks[p] == ("punct", "<"): ad += 1
                            elif toks[p] == ("punct", ">"): ad -= 1
                            p += 1
                    if p < m and toks[p][0] == "word":
                        declared.add(toks[p][1])

    freq = {}
    for _, _, chunk_tokens in per_file.values():
        for toks in chunk_tokens:
            for tt, tv in toks:
                if tt == "word" and tv in declared:
                    if len(tv) >= 3 and tv not in _WGSL_RESERVED and tv not in entry_points and tv not in attr_words and not _SWIZZLE_RE.match(tv):
                        freq[tv] = freq.get(tv, 0) + 1

    used_names = set(all_words) | _WGSL_RESERVED | entry_points | attr_words
    gen = _wgsl_short_names()
    rename_map = {}
    for sym, cnt in sorted(freq.items(), key=lambda kv: -(len(kv[0]) - 2) * kv[1]):
        while True:
            cand = next(gen)
            if cand not in used_names:
                break
        if len(cand) < len(sym):
            rename_map[sym] = cand
            used_names.add(cand)

    out_map = {}
    for rel_path, (js_src, spans, chunk_tokens) in per_file.items():
        if not spans:
            out_map[rel_path] = js_src
            continue
        rebuilt = []
        last = 0
        for (a, b, has_lead, has_trail), toks in zip(spans, chunk_tokens):
            rebuilt.append(js_src[last:a])
            new_toks = []
            for k, (tt, tv) in enumerate(toks):
                if tt == "word" and tv in rename_map:
                    is_attr = (k > 0 and toks[k - 1] == ("punct", "@")) or (
                        k >= 3 and toks[k - 3] == ("punct", "@") and toks[k - 1] == ("punct", "(")
                    )
                    if not is_attr:
                        tv = rename_map[tv]
                new_toks.append((tt, tv))
            out = []
            raw_chunk = js_src[a:b]
            if has_lead and raw_chunk[:1] in ("\n", "\r", " ", "\t"):
                out.append("\n")
            prev = None
            for tok in new_toks:
                if prev is not None and _wgsl_need_space(prev, tok):
                    out.append(" ")
                out.append(tok[1])
                prev = tok
            if has_trail and raw_chunk[-1:] in ("\n", "\r", " ", "\t"):
                out.append("\n")
            rebuilt.append("".join(out))
            last = b
        rebuilt.append(js_src[last:])
        out_map[rel_path] = "".join(rebuilt)
    return out_map

def compact_wgsl_blocks_in_js(js_src):
    spans = []
    n = len(js_src)
    i = 0
    pending_wgsl = False
    while i < n:
        ch = js_src[i]
        if ch in " \t\r\n\f\v":
            i += 1; continue
        if ch == "/" and i + 1 < n and js_src[i + 1] == "/":
            i += 2
            while i < n and js_src[i] != "\n": i += 1
            continue
        if ch == "/" and i + 1 < n and js_src[i + 1] == "*":
            end = js_src.find("*/", i + 2)
            if end == -1: break
            if js_src[i + 2:end].strip().lower() == "wgsl":
                pending_wgsl = True
            i = end + 2
            continue
        if ch in ("'", '"'):
            pending_wgsl = False
            q = ch; i += 1
            while i < n:
                if js_src[i] == "\\": i += 2
                elif js_src[i] == q: i += 1; break
                else: i += 1
            continue
        if ch == "`":
            is_w = pending_wgsl
            pending_wgsl = False
            i += 1
            cstart = i
            cidx = 0
            while i < n:
                c = js_src[i]
                if c == "\\":
                    i += 2; continue
                if c == "$" and i + 1 < n and js_src[i + 1] == "{":
                    if is_w:
                        spans.append((cstart, i, cidx > 0, True))
                    cidx += 1
                    i += 2; depth = 1
                    while i < n and depth > 0:
                        if js_src[i] == "{": depth += 1
                        elif js_src[i] == "}": depth -= 1
                        i += 1
                    cstart = i
                    continue
                if c == "`":
                    if is_w:
                        spans.append((cstart, i, cidx > 0, False))
                    i += 1
                    break
                i += 1
            continue
        pending_wgsl = False
        i += 1

    if not spans:
        return js_src

    chunk_tokens = [_tokenize_wgsl(js_src[a:b]) for a, b, _, _ in spans]
    entry_points = set()
    all_words = set()
    attr_words = set()

    for toks in chunk_tokens:
        m = len(toks)
        for k, (tt, tv) in enumerate(toks):
            if tt != "word":
                continue
            all_words.add(tv)
            if k > 0 and toks[k - 1] == ("punct", "@"):
                attr_words.add(tv)
            if k >= 3 and toks[k - 3] == ("punct", "@") and toks[k - 1] == ("punct", "("):
                attr_words.add(tv)
            if tv == "fn" and k + 1 < m and toks[k + 1][0] == "word":
                fn_name = toks[k + 1][1]
                b = k - 1
                is_entry = False
                while b >= 0:
                    if toks[b] == ("punct", ")"):
                        pd = 1; b -= 1
                        while b >= 0 and pd > 0:
                            if toks[b] == ("punct", ")"): pd += 1
                            elif toks[b] == ("punct", "("): pd -= 1
                            b -= 1
                        continue
                    if toks[b][0] == "word" and toks[b][1] in ("vertex", "fragment", "compute", "workgroup_size"):
                        is_entry = True
                        break
                    if toks[b] == ("punct", "@"):
                        b -= 1; continue
                    break
                if is_entry or fn_name.startswith(("vs_", "fs_", "cs_")):
                    entry_points.add(fn_name)

    declared = set()
    for toks in chunk_tokens:
        m = len(toks)
        in_struct = False
        struct_brace = 0
        for k, (tt, tv) in enumerate(toks):
            if tt == "punct":
                if in_struct:
                    if tv == "{": struct_brace += 1
                    elif tv == "}":
                        struct_brace -= 1
                        if struct_brace <= 0:
                            in_struct = False
                continue
            if tt != "word":
                continue
            if tv == "struct" and k + 1 < m and toks[k + 1][0] == "word":
                declared.add(toks[k + 1][1])
                in_struct = True
                struct_brace = 0
            elif in_struct and struct_brace == 1 and k + 1 < m and toks[k + 1] == ("punct", ":"):
                if not (k > 0 and toks[k - 1] in (("punct", "@"), ("punct", "("))):
                    declared.add(tv)
            elif tv == "fn" and k + 1 < m and toks[k + 1][0] == "word":
                fn_name = toks[k + 1][1]
                if fn_name not in entry_points:
                    declared.add(fn_name)
                p = k + 2
                if p < m and toks[p] == ("punct", "("):
                    pd = 1; p += 1
                    while p < m and pd > 0:
                        if toks[p] == ("punct", "("): pd += 1
                        elif toks[p] == ("punct", ")"): pd -= 1
                        elif pd == 1 and toks[p][0] == "word" and p + 1 < m and toks[p + 1] == ("punct", ":"):
                            declared.add(toks[p][1])
                        p += 1
            elif tv in ("let", "const") and k + 1 < m and toks[k + 1][0] == "word":
                declared.add(toks[k + 1][1])
            elif tv == "var":
                p = k + 1
                if p < m and toks[p] == ("punct", "<"):
                    ad = 1; p += 1
                    while p < m and ad > 0:
                        if toks[p] == ("punct", "<"): ad += 1
                        elif toks[p] == ("punct", ">"): ad -= 1
                        p += 1
                if p < m and toks[p][0] == "word":
                    declared.add(toks[p][1])

    freq = {}
    for toks in chunk_tokens:
        for tt, tv in toks:
            if tt == "word" and tv in declared:
                if len(tv) >= 3 and tv not in _WGSL_RESERVED and tv not in entry_points and tv not in attr_words and not _SWIZZLE_RE.match(tv):
                    freq[tv] = freq.get(tv, 0) + 1

    used_names = set(all_words) | _WGSL_RESERVED | entry_points | attr_words
    gen = _wgsl_short_names()
    rename_map = {}
    for sym, cnt in sorted(freq.items(), key=lambda kv: -(len(kv[0]) - 2) * kv[1]):
        while True:
            cand = next(gen)
            if cand not in used_names:
                break
        if len(cand) < len(sym):
            rename_map[sym] = cand
            used_names.add(cand)

    rebuilt = []
    last = 0
    for (a, b, has_lead, has_trail), toks in zip(spans, chunk_tokens):
        rebuilt.append(js_src[last:a])
        new_toks = []
        for k, (tt, tv) in enumerate(toks):
            if tt == "word" and tv in rename_map:
                is_attr = (k > 0 and toks[k - 1] == ("punct", "@")) or (
                    k >= 3 and toks[k - 3] == ("punct", "@") and toks[k - 1] == ("punct", "(")
                )
                if not is_attr:
                    tv = rename_map[tv]
            new_toks.append((tt, tv))
        out = []
        raw_chunk = js_src[a:b]
        if has_lead and raw_chunk[:1] in ("\n", "\r", " ", "\t"):
            out.append("\n")
        prev = None
        for tok in new_toks:
            if prev is not None and _wgsl_need_space(prev, tok):
                out.append(" ")
            out.append(tok[1])
            prev = tok
        if has_trail and raw_chunk[-1:] in ("\n", "\r", " ", "\t"):
            out.append("\n")
        rebuilt.append("".join(out))
        last = b
    rebuilt.append(js_src[last:])
    return "".join(rebuilt)

_JS_RESERVED = {
    "break","case","catch","class","const","continue","debugger","default","delete","do",
    "else","enum","export","extends","false","finally","for","function","if","import","in",
    "instanceof","let","new","null","return","super","switch","this","throw","true","try",
    "typeof","var","void","while","with","yield","await","async","of","static","get","set",
    "from","as","constructor","prototype","arguments","undefined","NaN","Infinity","eval",
    "window","document","navigator","location","performance","console","Math","Object","Array",
    "String","Number","Boolean","Symbol","BigInt","Map","Set","WeakMap","WeakSet","Promise",
    "Proxy","Reflect","JSON","Date","RegExp","Error","TypeError","RangeError","SyntaxError",
    "ArrayBuffer","DataView","Int8Array","Uint8Array","Uint8ClampedArray","Int16Array",
    "Uint16Array","Int32Array","Uint32Array","Float32Array","Float64Array","BigInt64Array",
    "BigUint64Array","isFinite","isNaN","parseInt","parseFloat","setTimeout","clearTimeout",
    "setInterval","clearInterval","requestAnimationFrame","cancelAnimationFrame",
    "GPUBufferUsage","GPUTextureUsage","GPUShaderStage","GPUMapMode","GPUColorWrite",
    "HTMLCanvasElement","HTMLImageElement","HTMLVideoElement","ImageBitmap","ImageData",
    "OffscreenCanvas","VideoFrame","WebGL2RenderingContext","AudioContext","URL","Blob",
    "__def","__req","__APEIRON_SINGLEFILE__","__APEIRON_FACTORIES__","__APEIRON_CACHE__",
}

def _js_short_names():
    c1 = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ"
    c2 = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"
    for a in c1:
        if a not in _JS_RESERVED:
            yield a
    for a in c1:
        for b in c2:
            s = a + b
            if s not in _JS_RESERVED:
                yield s
    for a in c1:
        for b in c2:
            for c in c2:
                s = a + b + c
                if s not in _JS_RESERVED:
                    yield s

def _lex_js_spans(src):
    toks = []
    n = len(src)
    i = 0
    prev_tok = None
    paren_stack = []
    last_paren_closed_ctrl = False

    while i < n:
        ch = src[i]
        if ch in " \t\r\n\f\v":
            i += 1; continue
        if ch == "/" and i + 1 < n and src[i + 1] == "/":
            i += 2
            while i < n and src[i] != "\n": i += 1
            continue
        if ch == "/" and i + 1 < n and src[i + 1] == "*":
            end = src.find("*/", i + 2)
            if end == -1: break
            i = end + 2
            continue
        if ch in ("'", '"'):
            q = ch; j = i + 1
            while j < n:
                if src[j] == "\\": j += 2
                elif src[j] == q: j += 1; break
                else: j += 1
            tok = ("str", src[i:j], i, j)
            toks.append(tok); prev_tok = (tok[0], tok[1]); last_paren_closed_ctrl = False
            i = j; continue
        if ch == "`":
            j = i + 1; depth = 0
            while j < n:
                c = src[j]
                if c == "\\": j += 2; continue
                if c == "$" and j + 1 < n and src[j + 1] == "{":
                    depth += 1; j += 2; continue
                if depth > 0 and c == "}":
                    depth -= 1; j += 1; continue
                if depth == 0 and c == "`":
                    j += 1; break
                j += 1
            tok = ("tpl", src[i:j], i, j)
            toks.append(tok); prev_tok = (tok[0], tok[1]); last_paren_closed_ctrl = False
            i = j; continue
        if ch == "/" and _can_start_regex(prev_tok, last_paren_closed_ctrl):
            j = i + 1; in_cls = False
            while j < n:
                c = src[j]
                if c == "\\": j += 2; continue
                if c == "[": in_cls = True
                elif c == "]": in_cls = False
                elif c == "/" and not in_cls: j += 1; break
                j += 1
            while j < n and src[j].isalpha(): j += 1
            tok = ("regex", src[i:j], i, j)
            toks.append(tok); prev_tok = (tok[0], tok[1]); last_paren_closed_ctrl = False
            i = j; continue
        if _is_ident_start(ch):
            j = i + 1
            while j < n and _is_ident_part(src[j]): j += 1
            tok = ("word", src[i:j], i, j)
            toks.append(tok); prev_tok = (tok[0], tok[1]); last_paren_closed_ctrl = False
            i = j; continue
        if ch.isdigit() or (ch == "." and i + 1 < n and src[i + 1].isdigit()):
            j = i
            if src[j:j + 2] in ("0x", "0X", "0b", "0B", "0o", "0O"):
                j += 2
                while j < n and (src[j].isalnum() or src[j] == "_"): j += 1
            else:
                while j < n and (src[j].isdigit() or src[j] == "_"): j += 1
                if j < n and src[j] == ".":
                    j += 1
                    while j < n and (src[j].isdigit() or src[j] == "_"): j += 1
                if j < n and src[j] in "eE":
                    j += 1
                    if j < n and src[j] in "+-": j += 1
                    while j < n and (src[j].isdigit() or src[j] == "_"): j += 1
                if j < n and src[j] == "n": j += 1
            tok = ("num", src[i:j], i, j)
            toks.append(tok); prev_tok = (tok[0], tok[1]); last_paren_closed_ctrl = False
            i = j; continue
        matched = None
        for op in _JS_MULTI_PUNCTS:
            if src.startswith(op, i):
                matched = op; break
        if matched:
            tok = ("punct", matched, i, i + len(matched))
            toks.append(tok); prev_tok = (tok[0], tok[1]); last_paren_closed_ctrl = False
            i += len(matched); continue
        if ch == "(":
            is_ctrl = prev_tok is not None and prev_tok[0] == "word" and prev_tok[1] in ("if", "while", "for", "with")
            paren_stack.append(is_ctrl)
            last_paren_closed_ctrl = False
        elif ch == ")":
            last_paren_closed_ctrl = paren_stack.pop() if paren_stack else False
        else:
            last_paren_closed_ctrl = False
        tok = ("punct", ch, i, i + 1)
        toks.append(tok); prev_tok = (tok[0], tok[1])
        i += 1
    return toks

def _collect_idents_and_strings(src):
    toks = _lex_js_spans(src)
    idents = set()
    str_words = set()
    for tt, tv, _, _ in toks:
        if tt == "word":
            idents.add(tv)
        elif tt in ("str", "tpl"):
            for w in re.findall(r'[A-Za-z_$][A-Za-z0-9_$]*', tv):
                str_words.add(w)
    return idents, str_words

def _apply_span_replacements(src, repls):
    if not repls:
        return src
    repls.sort(key=lambda r: r[0])
    out = []
    pos = 0
    for a, b, val in repls:
        if a < pos:
            continue
        out.append(src[pos:a])
        out.append(val)
        pos = b
    out.append(src[pos:])
    return "".join(out)

def compact_js_module_safe(wrapped_min_js, other_files_idents, all_string_words, exported_names, global_used_priv=None):
    """In-place span-preserving safe compactor (100% preserves ASI newlines):
    Pass 1A: Single-module private `_xxx` identifiers.
    Pass 1B: Single-module exclusive `this.<prop>` internal GPU fields.
    Pass 2: Strictly-local variables & params inside verified leaf functions.
    """
    toks = _lex_js_spans(wrapped_min_js)
    n = len(toks)
    if n < 10:
        return wrapped_min_js

    all_words_here = {tv for tt, tv, _, _ in toks if tt == "word"}
    tpl_words_here = set()
    for tt, tv, _, _ in toks:
        if tt == "tpl" and "${" in tv:
            for w in re.findall(r'[A-Za-z_$][A-Za-z0-9_$]*', tv):
                tpl_words_here.add(w)

    priv_freq = {}
    for tt, tv, _, _ in toks:
        if tt == "word" and tv.startswith("_") and not tv.startswith("__") and len(tv) >= 4:
            if (tv not in other_files_idents and tv not in all_string_words
                    and tv not in exported_names and tv not in _JS_RESERVED
                    and tv not in tpl_words_here):
                priv_freq[tv] = priv_freq.get(tv, 0) + 1

    for k, (tt, tv, _, _) in enumerate(toks):
        if tt == "word" and tv in priv_freq:
            pv = toks[k - 1][1] if k > 0 else ""
            nv = toks[k + 1][1] if k + 1 < n else ""
            if pv in ("{", ",") and nv in ("}", ","):
                priv_freq.pop(tv, None)

    if global_used_priv is not None:
        global_used_priv |= all_words_here
        used_priv = global_used_priv
    else:
        used_priv = set(all_words_here) | other_files_idents | all_string_words | _JS_RESERVED
    priv_map = {}
    alpha_p = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"
    idx_p = 0
    for sym, cnt in sorted(priv_freq.items(), key=lambda kv: -(len(kv[0]) - 2) * kv[1]):
        while True:
            i = idx_p; idx_p += 1
            cand = "_" + (alpha_p[i] if i < len(alpha_p) else alpha_p[(i - len(alpha_p)) // len(alpha_p)] + alpha_p[(i - len(alpha_p)) % len(alpha_p)])
            if cand not in used_priv:
                used_priv.add(cand)
                break
        if len(cand) < len(sym):
            priv_map[sym] = cand

    this_prop_counts = {}
    non_this_words = set()
    for k, (tt, tv, _, _) in enumerate(toks):
        if tt != "word":
            continue
        is_this_prop = (k >= 2 and toks[k - 1][0] == "punct" and toks[k - 1][1] == "."
                        and toks[k - 2][0] == "word" and toks[k - 2][1] == "this")
        if is_this_prop and len(tv) >= 6:
            this_prop_counts[tv] = this_prop_counts.get(tv, 0) + 1
        else:
            non_this_words.add(tv)
    for sym, cnt in sorted(this_prop_counts.items(), key=lambda kv: -(len(kv[0]) - 2) * kv[1]):
        if sym in priv_map or sym in non_this_words:
            continue
        if (sym not in other_files_idents and sym not in all_string_words
                and sym not in exported_names and sym not in _JS_RESERVED
                and sym not in tpl_words_here):
            while True:
                i = idx_p; idx_p += 1
                cand = "_" + (alpha_p[i] if i < len(alpha_p) else alpha_p[(i - len(alpha_p)) // len(alpha_p)] + alpha_p[(i - len(alpha_p)) % len(alpha_p)])
                if cand not in used_priv:
                    used_priv.add(cand)
                    break
            if len(cand) < len(sym):
                priv_map[sym] = cand

    if priv_map:
        p_repls = [(a, b, priv_map[tv]) for tt, tv, a, b in toks if tt == "word" and tv in priv_map]
        wrapped_min_js = _apply_span_replacements(wrapped_min_js, p_repls)
        toks = _lex_js_spans(wrapped_min_js)
        n = len(toks)

    brace_match = {}
    bstack = []
    for k, (tt, tv, _, _) in enumerate(toks):
        if tt == "punct" and tv == "{":
            bstack.append(k)
        elif tt == "punct" and tv == "}":
            if bstack:
                brace_match[bstack.pop()] = k

    paren_match = {}
    pstack = []
    for k, (tt, tv, _, _) in enumerate(toks):
        if tt == "punct" and tv == "(":
            pstack.append(k)
        elif tt == "punct" and tv == ")":
            if pstack:
                paren_match[k] = pstack.pop()

    mod_open = next((k for k, (tt, tv, _, _) in enumerate(toks) if tt == "punct" and tv == "{"), -1)
    if mod_open == -1 or mod_open not in brace_match:
        return wrapped_min_js

    all_inner_fn_starts = set()
    fn_spans = []
    for k in range(mod_open + 1, brace_match[mod_open]):
        if toks[k][0] == "punct" and toks[k][1] == "=>":
            all_inner_fn_starts.add(k)
        if toks[k][0] == "word" and toks[k][1] == "function":
            all_inner_fn_starts.add(k)
        if toks[k][0] != "punct" or toks[k][1] != "{" or k not in brace_match:
            continue
        p_close = -1
        if k >= 2 and toks[k - 1][1] == "=>" and toks[k - 2][1] == ")":
            p_close = k - 2
        elif k >= 1 and toks[k - 1][1] == ")":
            p_close = k - 1
        if p_close == -1 or p_close not in paren_match:
            continue
        p_open = paren_match[p_close]
        before = toks[p_open - 1] if p_open > 0 else ("", "", 0, 0)
        if before[0] == "word" and before[1] in ("if", "for", "while", "switch", "catch", "with"):
            continue
        fn_spans.append((p_open, p_close, k, brace_match[k]))

    leaf_fns = []
    for p_open, p_close, b_open, b_close in fn_spans:
        has_nested = False
        for mk in all_inner_fn_starts:
            if b_open < mk < b_close:
                has_nested = True
                break
        if not has_nested:
            for _, _, b2, e2 in fn_spans:
                if b_open < b2 and e2 < b_close:
                    has_nested = True
                    break
        if not has_nested:
            leaf_fns.append((p_open, p_close, b_open, b_close))

    repls = []
    for p_open, p_close, b_open, b_close in leaf_fns:
        if any(toks[k][0] == "tpl" and "${" in toks[k][1] for k in range(p_open, b_close + 1)):
            continue
        declared_locals = set()
        unsafe_names = set(_JS_RESERVED)
        first_decl_pos = {}

        param_has_destruct = any(toks[k][1] in ("{", "[") and toks[k][0] == "punct" for k in range(p_open + 1, p_close))
        if not param_has_destruct:
            pd = 0; k = p_open + 1; exp_p = True
            while k < p_close:
                tt, tv, _, _ = toks[k]
                if tt == "punct" and tv in ("(", "[", "{"): pd += 1
                elif tt == "punct" and tv in (")", "]", "}"): pd -= 1
                elif pd == 0:
                    if tt == "punct" and tv == ",": exp_p = True
                    elif exp_p and tt == "punct" and tv == "...": pass
                    elif exp_p and tt == "word":
                        declared_locals.add(tv)
                        first_decl_pos[tv] = k
                        exp_p = False
                k += 1

        k = b_open + 1
        while k < b_close:
            tt, tv, _, _ = toks[k]
            if tt == "word" and tv in ("const", "let", "var"):
                j = k + 1
                while j < b_close:
                    if toks[j][0] == "word":
                        vname = toks[j][1]
                        nxt = toks[j + 1][1] if j + 1 < b_close else ""
                        if nxt in ("=", ";", ",", "in", "of"):
                            declared_locals.add(vname)
                            if vname not in first_decl_pos:
                                first_decl_pos[vname] = j
                            if nxt == ",":
                                j += 2; continue
                            if nxt == "=":
                                d = 0; j += 2
                                while j < b_close:
                                    if toks[j][0] == "punct":
                                        v2 = toks[j][1]
                                        if v2 in ("(", "[", "{"): d += 1
                                        elif v2 in (")", "]", "}"):
                                            if d == 0: break
                                            d -= 1
                                        elif d == 0 and v2 == ";":
                                            break
                                        elif d == 0 and v2 == ",":
                                            j += 1; break
                                    j += 1
                                else:
                                    break
                                if j < b_close and toks[j - 1][1] == ",":
                                    continue
                        break
                    else:
                        break
            if tt == "word":
                prev_v = toks[k - 1][1] if k > p_open else ""
                prev_t = toks[k - 1][0] if k > p_open else ""
                next_v = toks[k + 1][1] if k + 1 <= b_close else ""
                next_t = toks[k + 1][0] if k + 1 <= b_close else ""
                if next_t == "punct" and next_v == ":":
                    unsafe_names.add(tv)
                if prev_t == "punct" and prev_v in ("{", ",") and next_t == "punct" and next_v in ("}", ",", "="):
                    if prev_v == "{" or next_v == "}":
                        unsafe_names.add(tv)
                    else:
                        dd = 0; m_idx = k - 1
                        while m_idx > b_open:
                            if toks[m_idx][0] == "punct":
                                mv = toks[m_idx][1]
                                if mv in (")", "]", "}"): dd += 1
                                elif mv in ("(", "[", "{"):
                                    if dd == 0:
                                        if mv == "{":
                                            unsafe_names.add(tv)
                                        break
                                    dd -= 1
                            m_idx -= 1
                if prev_t == "word" and prev_v in ("function", "class", "catch"):
                    unsafe_names.add(tv)
            k += 1

        for k in range(b_open + 1, b_close):
            tt, tv, _, _ = toks[k]
            if tt == "word" and tv in declared_locals:
                if toks[k - 1][0] == "punct" and toks[k - 1][1] in (".", "?."):
                    continue
                if tv not in first_decl_pos or k < first_decl_pos[tv]:
                    unsafe_names.add(tv)

        fn_words_all = {toks[k][1] for k in range(p_open, b_close + 1) if toks[k][0] == "word"}
        lfreq = {}
        for k in range(p_open, b_close + 1):
            tt, tv, _, _ = toks[k]
            if tt == "word" and tv in declared_locals and tv not in unsafe_names and len(tv) >= 3:
                if k > p_open and toks[k - 1][0] == "punct" and toks[k - 1][1] in (".", "?."):
                    continue
                lfreq[tv] = lfreq.get(tv, 0) + 1

        if not lfreq:
            continue

        forbidden = fn_words_all | _JS_RESERVED | exported_names
        gen = _js_short_names()
        lmap = {}
        for sym, cnt in sorted(lfreq.items(), key=lambda kv: -(len(kv[0]) - 1) * kv[1]):
            while True:
                cand = next(gen)
                if cand not in forbidden:
                    break
            if len(cand) < len(sym):
                lmap[sym] = cand
                forbidden.add(cand)

        if lmap:
            for k in range(p_open, b_close + 1):
                tt, tv, a, b = toks[k]
                if tt == "word" and tv in lmap:
                    if k > p_open and toks[k - 1][0] == "punct" and toks[k - 1][1] in (".", "?."):
                        continue
                    repls.append((a, b, lmap[tv]))

    return _apply_span_replacements(wrapped_min_js, repls)


# ---------------------------------------------------------------------------
# Module Bundler
# ---------------------------------------------------------------------------

def parse_import_specifiers(spec_str):
    pairs = []
    for raw in spec_str.split(","):
        item = raw.strip()
        if not item:
            continue
        if " as " in item:
            orig, alias = [p.strip() for p in item.split(" as ", 1)]
        else:
            orig = alias = item
        pairs.append((orig, alias))
    return pairs


def resolve_rel(cur_rel_path, imp_path):
    base_dir = posixpath.dirname(cur_rel_path)
    return posixpath.normpath(posixpath.join(base_dir, imp_path))


def transform_module(rel_path, source, do_minify=True, compact=False, mod_id_map=None):
    deps = []
    if compact:
        source = _DEBUG_BLOCK_RE.sub("", source)

    def _id_of(p):
        if mod_id_map is not None and p in mod_id_map:
            return mod_id_map[p]
        return p

    def repl_import(m):
        pairs = parse_import_specifiers(m.group(1))
        dep_rel = resolve_rel(rel_path, m.group(2))
        deps.append(dep_rel)
        bindings = ", ".join(
            f"{orig}: {alias}" if orig != alias else orig for orig, alias in pairs
        )
        return f"const {{ {bindings} }} = __req({json.dumps(_id_of(dep_rel))});"

    body = IMPORT_RE.sub(repl_import, source)

    exported_entries = []
    exported_seen = set()

    def add_export(orig, alias=None):
        alias = alias or orig
        if alias in exported_seen:
            return
        exported_seen.add(alias)
        exported_entries.append(f"{alias}: {orig}" if orig != alias else orig)

    def repl_reexport(m):
        pairs = parse_import_specifiers(m.group(1))
        dep_rel = resolve_rel(rel_path, m.group(2))
        deps.append(dep_rel)
        bindings = []
        for orig, alias in pairs:
            bindings.append(f"{orig}: {alias}" if orig != alias else orig)
            add_export(alias)
        return f"const {{ {', '.join(bindings)} }} = __req({json.dumps(_id_of(dep_rel))});"

    body = REEXPORT_RE.sub(repl_reexport, body)

    def repl_export(m):
        indent, kind, name = m.group(1), m.group(2), m.group(3)
        add_export(name)
        return f"{indent}{kind} {name}"

    body = EXPORT_DECL_RE.sub(repl_export, body)

    def repl_export_list(m):
        for orig, alias in parse_import_specifiers(m.group(1)):
            add_export(orig, alias)
        return ""

    body = EXPORT_LIST_RE.sub(repl_export_list, body)

    if compact and rel_path.startswith("engine/shaders/") and mod_id_map is None:
        body = compact_wgsl_blocks_in_js(body)

    exp_lines = ", ".join(exported_entries)
    wrapped = (
        f"__def({json.dumps(_id_of(rel_path))}, (__req) => {{\n"
        f"{body}\n"
        f"return {{ {exp_lines} }};\n"
        f"}});"
    )
    raw_bytes = len(wrapped.encode("utf-8"))
    if do_minify:
        wrapped = minify_js(wrapped, compact_templates=compact)
    min_bytes = len(wrapped.encode("utf-8"))
    return deps, wrapped, raw_bytes, min_bytes, exported_seen


def bundle_html(root_dir, target_rel, glb_path=None, embed_name=None, do_minify=True, compact=False):
    html_abs = os.path.join(root_dir, target_rel.replace("/", os.sep))
    with open(html_abs, "r", encoding="utf-8-sig") as f:
        html = f.read()

    m_script = re.search(r'<script\s+type="module"\s*>(.*?)</script>', html, re.S)
    if not m_script:
        raise RuntimeError(f"未在 {target_rel} 中找到 <script type=\"module\"> 入口脚本")

    entry_src = m_script.group(1)
    if compact:
        entry_src = _DEBUG_BLOCK_RE.sub("", entry_src)

    order = []
    raw_sources = {}
    seen_disc = set()

    def discover_js(rel_path):
        if rel_path in seen_disc:
            return
        seen_disc.add(rel_path)
        abs_p = os.path.join(root_dir, rel_path.replace("/", os.sep))
        with open(abs_p, "r", encoding="utf-8-sig") as f:
            raw = f.read()
        if compact:
            raw = _DEBUG_BLOCK_RE.sub("", raw)
        raw_sources[rel_path] = raw
        for m in IMPORT_RE.finditer(raw):
            discover_js(resolve_rel(rel_path, m.group(2)))
        for m in REEXPORT_RE.finditer(raw):
            discover_js(resolve_rel(rel_path, m.group(2)))
        order.append(rel_path)

    for m in IMPORT_RE.finditer(entry_src):
        discover_js(resolve_rel(target_rel, m.group(2)))

    mod_id_map = {p: str(idx) for idx, p in enumerate(order)} if compact else None

    if compact:
        shader_batch = {p: raw_sources[p] for p in order if p.startswith("engine/shaders/")}
        if shader_batch:
            compacted_shaders = compact_wgsl_modules_unified(shader_batch)
            for p, csrc in compacted_shaders.items():
                raw_sources[p] = csrc

    visited = {}
    raw_byte_map = {}
    exported_map = {}
    for rel_path in order:
        _, wrapped, raw_b, _, exp_names = transform_module(
            rel_path, raw_sources[rel_path], do_minify=do_minify, compact=compact, mod_id_map=mod_id_map
        )
        visited[rel_path] = wrapped
        raw_byte_map[rel_path] = raw_b
        exported_map[rel_path] = exp_names

    if compact and do_minify:
        per_file_idents = {}
        all_str_words = set()
        for rel_path in order:
            ids, sw = _collect_idents_and_strings(visited[rel_path])
            per_file_idents[rel_path] = ids
            all_str_words |= sw
        e_ids, e_sw = _collect_idents_and_strings(entry_src)
        all_str_words |= e_sw
        global_used_priv = set(e_ids) | set(all_str_words) | _JS_RESERVED
        for _ids in per_file_idents.values():
            global_used_priv |= _ids

        for rel_path in order:
            others = set(e_ids)
            for op in order:
                if op != rel_path:
                    others |= per_file_idents[op]
            visited[rel_path] = compact_js_module_safe(
                visited[rel_path], others, all_str_words, exported_map[rel_path], global_used_priv
            )

    mod_stats = [(p, raw_byte_map[p], len(visited[p].encode("utf-8"))) for p in order]

    def repl_entry_import(m):
        pairs = parse_import_specifiers(m.group(1))
        dep_rel = resolve_rel(target_rel, m.group(2))
        dep_id = mod_id_map[dep_rel] if mod_id_map else dep_rel
        bindings = ", ".join(
            f"{orig}: {alias}" if orig != alias else orig for orig, alias in pairs
        )
        return f"const {{ {bindings} }} = __req({json.dumps(dep_id)});"

    entry_body = IMPORT_RE.sub(repl_entry_import, entry_src)
    if do_minify:
        entry_body = minify_js(entry_body, compact_templates=compact)

    glb_snippet = ""
    if glb_path:
        with open(glb_path, "rb") as gf:
            raw_glb = gf.read()
        gz_bytes = gzip.compress(raw_glb, compresslevel=9)
        b64 = base64.b64encode(gz_bytes).decode("ascii")
        shown_name = embed_name or os.path.basename(glb_path)
        glb_snippet = (
            f"window.__APEIRON_EMBEDDED_GLB__ = {{"
            f"name: {json.dumps(shown_name)}, "
            f"encoding: \"gzip\", "
            f"rawBytes: {len(raw_glb)}, "
            f"gzipBytes: {len(gz_bytes)}, "
            f"base64: \"{b64}\""
            f"}};\n"
        )

    runtime_prelude = (
        "window.__APEIRON_SINGLEFILE__ = true;\n"
        + glb_snippet
        + "const __APEIRON_FACTORIES__ = Object.create(null);\n"
        + "const __APEIRON_CACHE__ = Object.create(null);\n"
        + "function __def(id, fn) { __APEIRON_FACTORIES__[id] = fn; }\n"
        + "function __req(id) {\n"
        + "  if (__APEIRON_CACHE__[id]) return __APEIRON_CACHE__[id];\n"
        + "  const fn = __APEIRON_FACTORIES__[id];\n"
        + "  if (!fn) throw new Error('Missing bundled module: ' + id);\n"
        + "  const mod = fn(__req);\n"
        + "  __APEIRON_CACHE__[id] = mod;\n"
        + "  return mod;\n"
        + "}\n"
    )
    if do_minify:
        runtime_prelude = minify_js(runtime_prelude)

    sep = "\n" if do_minify else "\n\n"
    modules_code = sep.join(visited[p] for p in order)
    entry_hdr = "\n" if do_minify else "\n\n// ---- Entry Point ----\n"
    bundled_script = (
        "<script type=\"module\">\n"
        + runtime_prelude
        + "\n"
        + modules_code
        + entry_hdr
        + entry_body
        + "\n</script>"
    )

    head_html = html[:m_script.start()]
    tail_html = html[m_script.end():]
    if do_minify:
        head_html = re.sub(
            r'(<style[^>]*>)(.*?)(</style>)',
            lambda m: m.group(1) + minify_css(m.group(2)) + m.group(3),
            head_html,
            flags=re.S | re.I,
        )
        head_html = re.sub(r'<!--.*?-->', '', head_html, flags=re.S)
        tail_html = re.sub(r'<!--.*?-->', '', tail_html, flags=re.S)
        if compact:
            head_html = re.sub(r'>\s+<', '><', head_html)
            tail_html = re.sub(r'>\s+<', '><', tail_html)

    out_html = head_html + bundled_script + tail_html
    return out_html, len(order), mod_stats


def main():
    parser = argparse.ArgumentParser(description="APEIRON-WGPU 零依赖单文件 HTML 打包器")
    parser.add_argument("--target", choices=list(TARGETS.keys()), default="starter", help="打包目标页面")
    parser.add_argument("--html", default=None, help="可选：指定任意自定义入口 HTML 相对路径")
    parser.add_argument("--glb", default=None, help="可选：内嵌到单文件中的本地 .glb 模型路径")
    parser.add_argument("--out", default=None, help="输出单文件 HTML 路径")
    parser.add_argument("--no-minify", action="store_true", help="关闭压缩（保留原始注释与缩进用于对照）")
    parser.add_argument("--compact", action="store_true", help="极限紧凑档位：剥离调试哨兵 + GLSL/HTML 模板压缩 + WGSL/JS 安全局部短名")
    args = parser.parse_args()

    script_dir = os.path.dirname(os.path.abspath(__file__))
    root_dir = os.path.dirname(script_dir)
    target_rel = args.html if args.html else TARGETS[args.target]
    do_minify = not args.no_minify
    compact = bool(args.compact and do_minify)

    if args.out:
        out_path = args.out
    else:
        os.makedirs(os.path.join(root_dir, "dist"), exist_ok=True)
        suffix = f"{args.target}-compact.html" if compact else (f"{args.target}-oneshot.html" if do_minify else f"{args.target}-raw.html")
        out_path = os.path.join(root_dir, "dist", f"apeiron-{suffix}")

    out_html, mod_count, mod_stats = bundle_html(
        root_dir, target_rel, glb_path=args.glb, do_minify=do_minify, compact=compact
    )
    os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
    with open(out_path, "w", encoding="utf-8") as f:
        f.write(out_html)

    raw_bytes = os.path.getsize(out_path)
    gz_bytes = len(gzip.compress(out_html.encode("utf-8"), compresslevel=9))
    eng_raw = sum(r for p, r, _ in mod_stats if p.startswith("engine/"))
    eng_min = sum(m for p, _, m in mod_stats if p.startswith("engine/"))
    app_raw = sum(r for p, r, _ in mod_stats if not p.startswith("engine/"))
    app_min = sum(m for p, _, m in mod_stats if not p.startswith("engine/"))

    if compact:
        mode_str = "极限紧凑压缩 (--compact: 剥离哨兵+GLSL/HTML+WGSL/JS安全短名)"
    elif do_minify:
        mode_str = "公平标准无混淆压缩 (JS+WGSL+CSS 词法压缩)"
    else:
        mode_str = "未压缩原始对照 (--no-minify)"
    print(f"[OK] 已打包 {mod_count} 个模块 [{mode_str}] -> {out_path}")
    print(f"     总单文件体积 : {raw_bytes/1024:.1f} KB (Gzip-9: {gz_bytes/1024:.1f} KB)")
    print(f"     其中 engine/ : {eng_min/1024:.1f} KB (原始 {eng_raw/1024:.1f} KB)")
    print(f"     其中 示例/业务: {app_min/1024:.1f} KB (原始 {app_raw/1024:.1f} KB)")


if __name__ == "__main__":
    main()
