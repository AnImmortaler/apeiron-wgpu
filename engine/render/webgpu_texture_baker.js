// APEIRON-WGPU Pure WebGPU Procedural Texture Baker (Zero External Dependencies, Demand-Trimmed WGSL)
import { NORMAL_WGSL } from "../shaders/baker_wgsl.js";

const _S_BASE = /*wgsl*/`
const TAU:f32=6.28318530718;
struct SU{uP:vec4<f32>,p:vec4<f32>,};
struct VO{@builtin(position)pos:vec4<f32>,@location(0)uv:vec2<f32>,};
struct SO{@location(0)o0:vec4<f32>,@location(1)o1:vec4<f32>,@location(2)o2:vec4<f32>,};
@group(0)@binding(0)var<uniform>_su:SU;
@vertex fn vs_quad(@builtin(vertex_index)v:u32)->VO{
  var p=array<vec2<f32>,3>(vec2<f32>(-1.0,-1.0),vec2<f32>(3.0,-1.0),vec2<f32>(-1.0,3.0));
  var o:VO;let xy=p[v];o.pos=vec4<f32>(xy,0.0,1.0);o.uv=vec2<f32>(xy.x*0.5+0.5,0.5-xy.y*0.5);return o;
}
fn sat(x:f32)->f32{return clamp(x,0.0,1.0);}
fn g_m2(x:vec2<f32>,y:vec2<f32>)->vec2<f32>{return x-y*floor(x/y);}
fn pcg3(vi:vec3<u32>)->vec3<u32>{
  var v=vi*1664525u+vec3<u32>(1013904223u);
  v.x+=v.y*v.z;v.y+=v.z*v.x;v.z+=v.x*v.y;v=v^(v>>vec3<u32>(16u));
  v.x+=v.y*v.z;v.y+=v.z*v.x;v.z+=v.x*v.y;return v;
}
fn h3(ci:vec2<f32>,per:vec2<f32>,s:f32)->vec3<f32>{
  let c=g_m2(ci,per);
  return vec3<f32>(pcg3(vec3<u32>(u32(max(c.x+0.5,0.0)),u32(max(c.y+0.5,0.0)),u32(max(s+_su.p.x,0.0)))))*(1.0/4294967296.0);
}
fn gn(p:vec2<f32>,per:vec2<f32>,s:f32)->f32{
  let i=floor(p);let f=p-i;let u=f*f*f*(f*(f*6.0-vec2<f32>(15.0))+vec2<f32>(10.0));
  let e=vec2<f32>(1.0,0.0);
  let a=dot(h3(i,per,s).xy*2.0-vec2<f32>(1.0),f);
  let b=dot(h3(i+e.xy,per,s).xy*2.0-vec2<f32>(1.0),f-e.xy);
  let c=dot(h3(i+e.yx,per,s).xy*2.0-vec2<f32>(1.0),f-e.yx);
  let d=dot(h3(i+e.xx,per,s).xy*2.0-vec2<f32>(1.0),f-e.xx);
  return mix(mix(a,b,u.x),mix(c,d,u.x),u.y);
}
fn fbm(uv:vec2<f32>,fi:vec2<f32>,oct:i32,s:f32)->f32{
  var a=0.5;var v=0.0;var t=0.0;var f=fi;
  for(var i=0;i<oct;i=i+1){v+=a*gn(uv*f,f,s+f32(i)*7.0);t+=a;a*=0.5;f*=2.0;}
  return sat(v/t*1.8+0.5);
}
fn emit_out(c:vec3<f32>,a:f32,h:f32,ao:f32,r:f32,m:f32)->SO{
  var o:SO;o.o0=vec4<f32>(sqrt(clamp(c,vec3<f32>(0.0),vec3<f32>(1.0))),sat(a));
  o.o1=vec4<f32>(sat(ao),clamp(r,0.03,1.0),sat(m),1.0);
  let hh=sat(h)*255.0;let fl=floor(hh);o.o2=vec4<f32>(fl/255.0,hh-fl,0.0,1.0);return o;
}
`;

const _S_MOD = /*wgsl*/`fn g_mod(x:f32,y:f32)->f32{return x-y*floor(x/y);}`;
const _S_SM = /*wgsl*/`fn g_sm(e0:f32,e1:f32,x:f32)->f32{let d=e1-e0;let t=clamp((x-e0)/select(d,1e-6,abs(d)<1e-7),0.0,1.0);return t*t*(3.0-2.0*t);}`;
const _S_POW = /*wgsl*/`fn g_pow(x:f32,y:f32)->f32{return pow(max(x,0.0),y);}`;
const _S_L = /*wgsl*/`fn L(r:f32,g:f32,b:f32)->vec3<f32>{return pow(max(vec3<f32>(r,g,b),vec3<f32>(0.0)),vec3<f32>(2.2));}`;
const _S_VOR = /*wgsl*/`
fn vor(p:vec2<f32>,per:vec2<f32>,s:f32)->vec4<f32>{
  let i=floor(p);let f=p-i;var d1=9.0;var d2=9.0;var id=vec2<f32>(0.0);
  for(var y=-1;y<=1;y=y+1){for(var x=-1;x<=1;x=x+1){
    let o=vec2<f32>(f32(x),f32(y));let r=h3(i+o,per,s);let d=o+r.xy-f;let dd=dot(d,d);
    if(dd<d1){d2=d1;d1=dd;id=vec2<f32>(r.z,fract(r.z*37.0+r.x*11.0));}else if(dd<d2){d2=dd;}
  }}
  return vec4<f32>(sqrt(d1),sqrt(d2),id);
}
`;
const _S_SCR = /*wgsl*/`
fn scr(uv:vec2<f32>,f:f32,s:f32,w:f32,ang:f32,sp:f32,dn:f32)->f32{
  let p=uv*f;let i=floor(p);let fr=p-i;var m=0.0;
  for(var y=-1;y<=1;y=y+1){for(var x=-1;x<=1;x=x+1){
    let o=vec2<f32>(f32(x),f32(y));let r=h3(i+o,vec2<f32>(f),s);let r2=h3(i+o,vec2<f32>(f),s+31.0);
    let c=o+r.xy-fr;let a=ang+(r.z-0.5)*sp;let dr=vec2<f32>(cos(a),sin(a));
    let ln=0.15+r2.x*0.8;
    m=max(m,g_sm(w,w*0.3,abs(dot(c,vec2<f32>(-dr.y,dr.x))))*g_sm(ln,ln*0.7,abs(dot(c,dr)))*step(r2.y,dn)*(0.35+0.65*r2.z));
  }}
  return m;
}
`;
const _S_RUST = /*wgsl*/`
fn rustMask(uv:vec2<f32>,f:vec2<f32>,th:f32,s:f32)->f32{
  let n=fbm(uv,f,5,s);let g=fbm(uv,f*14.0,3,s+50.0);return g_sm(th,th+0.14,n+(g-0.5)*0.3)*(0.5+0.5*g);
}
`;
const _S_PDMG = /*wgsl*/`
fn chipsF(uv:vec2<f32>,f:vec2<f32>,s:f32,dn:f32,rm:f32)->f32{
  let v=vor(uv*f,f,s);let e=fbm(uv,f*3.0,3,s+3.0)-0.5;let r=rm*(0.25+0.75*v.w);
  return step(v.z,dn)*g_sm(r,r*0.55,v.x+e*0.6);
}
fn paintDmg(uv:vec2<f32>,amt:f32,cp:ptr<function,f32>,sp:ptr<function,f32>,rp:ptr<function,f32>){
  let wN=fbm(uv,vec2<f32>(3.0),6,21.0);let zn=g_sm(0.58,0.82,fbm(uv,vec2<f32>(2.0),3,22.0));
  let dn=(0.012+0.085*zn)*(0.5+amt);let f1=vec2<f32>(20.0,11.0);
  let c1=chipsF(uv,f1,23.0,dn,0.24);let c2=chipsF(uv,vec2<f32>(64.0,40.0),24.0,dn*1.6,0.34);
  let th=0.925-0.06*amt;let c3=g_sm(th,th+0.03,wN+(fbm(uv,vec2<f32>(40.0),3,25.0)-0.5)*0.12);
  let s1=scr(uv,5.0,26.0,0.0035,0.0,0.4,0.2+0.25*amt);let s2=scr(uv,16.0,27.0,0.009,1.57,0.5,0.12+0.2*amt);
  *cp=sat(max(max(c1,c2),max(c3,max(s1,s2)*g_sm(0.4,0.65,fbm(uv,vec2<f32>(50.0),2,28.0)))));
  let v=vor(uv*f1,f1,23.0);let bn=fbm(uv,vec2<f32>(36.0),4,29.0);
  let b1=step(v.z,dn)*g_sm(0.42,0.14,v.x)*(0.3+0.7*v.w);
  *sp=sat(max(b1*g_sm(0.4,0.7,bn)*0.8,g_sm(th-0.03,th+0.02,wN)*g_sm(0.4,0.7,bn)*0.7));
  var rr=0.0;
  for(var i=1;i<=4;i=i+1){
    let q=uv+vec2<f32>(0.0,f32(i)*0.034);
    rr=max(rr,max(chipsF(q,f1,23.0,dn,0.24),g_sm(th,th+0.03,fbm(q,vec2<f32>(3.0),6,21.0)))*(1.0-f32(i)/5.0));
  }
  *rp=rr*g_sm(0.5,0.78,fbm(uv,vec2<f32>(120.0,1.0),3,30.0));
}
`;

// ---- Compact Table-Driven Pratt AST GLSL surf() -> WGSL Transpiler ----
const _KW = new Set(["mod","in","out","inout","ref","self","set","type","target","pass","match","from","get","meta","of","on","op","up","to","is","as","macro","macro_rules","module","move","mut","common","filter","layout","patch","precise","resource","shared","smooth","static","super","union","use","using","with","yield","active","auto","do","final","inline","new","null","operator","package","public","readonly","register","restrict","sizeof","this","try","typedef","typeof","virtual","volatile"]);
const _TM = { f: "f32", i: "i32", b: "bool", 2: "vec2<f32>", 3: "vec3<f32>", 4: "vec4<f32>" };
const _GM = { float: "f", int: "i", bool: "b", vec2: "2", vec3: "3", vec4: "4" };
const _PREC = { "||": 1, "&&": 2, "==": 3, "!=": 3, "<": 4, "<=": 4, ">": 4, ">=": 4, "+": 5, "-": 5, "*": 6, "/": 6 };
const _SIGS = {
  L: "3:fff", h3: "3:22f", vor: "4:22f", gn: "f:22f", fbm: "f:22if",
  scr: "f:2ffffff", rustMask: "f:22ff", emit: "v:3fffff", paintDmg: "v:2f&&&",
};
const _sv = (n) => (_KW.has(n) ? "v_" + n : n);
const _iv = (t) => t === "2" || t === "3" || t === "4";
const _ct = (c, a, b) => {
  if (a === b) return c;
  if (b === "f" && a === "i") return /^-?\d+$/.test(c) ? c + ".0" : `f32(${c})`;
  if (_iv(b) && (a === "f" || a === "i")) return `${_TM[b]}(${_ct(c, a, "f")})`;
  return c;
};
const _tok = (src) => {
  const s = src.replace(/\/\/[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, " ");
  const out = [];
  const re = /([A-Za-z_]\w*)|(\d+\.\d*(?:[eE][+-]?\d+)?[fF]?|\.\d+(?:[eE][+-]?\d+)?[fF]?|\d+(?:[eE][+-]?\d+)?[fFuU]?)|(<=|>=|==|!=|&&|\|\||\+=|-=|\*=|\/=|\+\+|--)|([^\s])/g;
  let m;
  while ((m = re.exec(s))) {
    if (m[1]) out.push(["id", m[1]]);
    else if (m[2]) {
      const raw = m[2];
      const isF = /[.eEfF]/.test(raw);
      out.push([isF ? "f" : "i", raw.replace(/[fF]$/, "")]);
    } else out.push(["op", m[3] || m[4]]);
  }
  return out;
};

function transpileGlslSurfToWgsl(glslFragSrc) {
  const m = glslFragSrc.match(/void\s+surf\s*\(\s*vec2\s+uv\s*\)\s*\{([\s\S]*)\}\s*(?:void\s+main\s*\(\s*\)\s*\{[\s\S]*\}\s*)?$/);
  if (!m) throw new Error("WebGPUTextureBaker: missing surf(vec2 uv) body");
  const toks = _tok(m[1]);
  let pos = 0;
  const scopes = [{ uv: "2", uP: "4", uSeed: "f", uTexel: "f", TAU: "f" }];
  const used = new Set();

  const pk = (o = 0) => toks[pos + o] || ["eof", ""];
  const nx = () => toks[pos++] || ["eof", ""];
  const ex = (v) => { const t = nx(); if (t[1] !== v) throw new Error(`GLSL->WGSL expected '${v}', got '${t[1]}'`); };
  const lu = (n) => { for (let i = scopes.length - 1; i >= 0; i--) if (n in scopes[i]) return scopes[i][n]; return "f"; };

  const block = () => {
    const out = [];
    while (pk()[0] !== "eof" && pk()[1] !== "}") { const s = stmt(); if (s) out.push(s); }
    return out.join("\n");
  };
  const decl = (semi) => {
    const wt = _GM[nx()[1]], parts = [];
    while (true) {
      const vn = nx()[1];
      scopes[scopes.length - 1][vn] = wt;
      if (pk()[1] === "=") { nx(); const [ec, et] = expr(); parts.push(`var ${_sv(vn)}:${_TM[wt]}=${_ct(ec, et, wt)};`); }
      else parts.push(`var ${_sv(vn)}:${_TM[wt]};`);
      if (pk()[1] === ",") { nx(); continue; }
      break;
    }
    if (semi) ex(";");
    return parts.join("");
  };
  const stmt = () => {
    const [tt, tv] = pk();
    if (tv === ";") { nx(); return ""; }
    if (tv === "{") { nx(); scopes.push({}); const b = block(); ex("}"); scopes.pop(); return `{${b}}`; }
    if (tt === "id" && tv === "for") {
      nx(); ex("("); scopes.push({});
      const init = decl(true), [cond] = expr(); ex(";"); const [step] = expr(); ex(")");
      let b = stmt(); scopes.pop();
      if (!b.startsWith("{")) b = `{${b}}`;
      return `for(${init}${cond};${step})${b}`;
    }
    if (tt === "id" && tv in _GM) return decl(true);
    const [c] = expr();
    if (pk()[1] === ";") nx();
    return c + ";";
  };

  const expr = () => {
    let [lc, lt] = ternary();
    const tv = pk()[1];
    if (tv === "=" || tv === "+=" || tv === "-=" || tv === "*=" || tv === "/=") {
      nx();
      let [rc, rt] = expr();
      if (tv === "=" || tv === "+=" || tv === "-=") rc = _ct(rc, rt, lt);
      else if (rt === "i" && (lt === "f" || _iv(lt))) rc = _ct(rc, rt, "f");
      return [`${lc}${tv}${rc}`, lt];
    }
    return [lc, lt];
  };
  const ternary = () => {
    const [cc, ct] = bin(1);
    if (pk()[1] === "?") {
      nx(); const [tc, tt] = expr(); ex(":"); const [fc, ft] = ternary();
      const ot = _iv(tt) ? tt : ft;
      return [`select(${_ct(fc, ft, ot)},${_ct(tc, tt, ot)},${cc})`, ot];
    }
    return [cc, ct];
  };
  const bin = (minP) => {
    let [lc, lt] = unary();
    while (true) {
      const op = pk()[1], p = _PREC[op];
      if (!p || p < minP) break;
      nx();
      let [rc, rt] = bin(p + 1);
      let ot = lt;
      if (p <= 4) {
        if (lt === "f" && rt === "i") rc = _ct(rc, rt, "f");
        else if (lt === "i" && rt === "f") lc = _ct(lc, lt, "f");
        ot = "b";
      } else if (p === 5) {
        if (_iv(lt) && (rt === "f" || rt === "i")) rc = _ct(rc, rt, lt);
        else if (_iv(rt) && (lt === "f" || lt === "i")) { lc = _ct(lc, lt, rt); ot = rt; }
        else if (lt === "f" && rt === "i") rc = _ct(rc, rt, "f");
        else if (lt === "i" && rt === "f") { lc = _ct(lc, lt, "f"); ot = "f"; }
      } else {
        if (_iv(lt) && rt === "i") rc = _ct(rc, rt, "f");
        else if (_iv(rt) && lt === "i") { lc = _ct(lc, lt, "f"); ot = rt; }
        else if (_iv(rt) && !_iv(lt)) ot = rt;
        else if (lt === "f" && rt === "i") rc = _ct(rc, rt, "f");
        else if (lt === "i" && rt === "f") { lc = _ct(lc, lt, "f"); ot = "f"; }
      }
      lc = `(${lc}${op}${rc})`; lt = ot;
    }
    return [lc, lt];
  };
  const unary = () => {
    const tv = pk()[1];
    if (tv === "-" || tv === "!" || tv === "+") { nx(); const [c, t] = unary(); return [tv === "+" ? c : `(${tv}${c})`, t]; }
    let [c, t] = primary();
    while (true) {
      const v = pk()[1];
      if (v === ".") { nx(); const sw = nx()[1]; c = `${c}.${sw}`; t = sw.length === 1 ? "f" : String(sw.length); continue; }
      if (v === "++" || v === "--") { nx(); return [`${c}=${c}${v[0]}${t === "i" ? "1" : "1.0"}`, t]; }
      break;
    }
    return [c, t];
  };
  const primary = () => {
    const [tt, tv] = pk();
    if (tv === "(") { nx(); const [c, t] = expr(); ex(")"); return [`(${c})`, t]; }
    if (tt === "f") { nx(); let v = tv; if (v[0] === ".") v = "0" + v; if (v[v.length - 1] === ".") v += "0"; return [v, "f"]; }
    if (tt === "i") { nx(); return [tv, "i"]; }
    if (tt === "id") { nx(); return pk()[1] === "(" ? call(tv) : [_sv(tv), lu(tv)]; }
    throw new Error(`GLSL->WGSL unexpected '${tv}'`);
  };
  const call = (fn) => {
    ex("(");
    const args = [];
    if (pk()[1] !== ")") while (true) { args.push(expr()); if (pk()[1] === ",") { nx(); continue; } break; }
    ex(")");
    used.add(fn);
    if (fn === "float") return [`f32(${args[0][0]})`, "f"];
    if (fn === "int") return [`i32(${args[0][0]})`, "i"];
    if (fn in _GM) { const wt = _GM[fn]; return [`${_TM[wt]}(${args.map(([c, t]) => t === "i" ? _ct(c, t, "f") : c).join(",")})`, wt]; }
    if (fn in _SIGS) {
      const [ret, ps] = _SIGS[fn].split(":");
      const ac = args.map(([c, t], i) => ps[i] === "&" ? "&" + c : _ct(c, t, ps[i]));
      return [fn === "emit" ? `return emit_out(${ac.join(",")})` : `${fn}(${ac.join(",")})`, ret];
    }
    const vt = args.find(([, t]) => _iv(t));
    const ot = vt ? vt[1] : "f";
    if (fn === "mod") return [`${ot === "f" ? "g_mod" : "g_m2"}(${_ct(args[0][0], args[0][1], ot)},${_ct(args[1][0], args[1][1], ot)})`, ot];
    if (fn === "smoothstep") return [`g_sm(${args.map(([c, t]) => _ct(c, t, ot)).join(",")})`, ot];
    if (fn === "pow") {
      const a0 = _ct(args[0][0], args[0][1], ot), a1 = _ct(args[1][0], args[1][1], ot);
      return [ot === "f" ? `g_pow(${a0},${a1})` : `pow(max(${a0},${_TM[ot]}(0.0)),${a1})`, ot];
    }
    if (fn === "min" || fn === "max" || fn === "step" || fn === "clamp") return [`${fn}(${args.map(([c, t]) => _ct(c, t, ot)).join(",")})`, ot];
    if (fn === "mix") {
      const mt = _iv(args[0][1]) ? args[0][1] : (_iv(args[1][1]) ? args[1][1] : "f");
      const a2 = (args[2][1] === "f" || args[2][1] === mt) ? args[2][0] : _ct(args[2][0], args[2][1], "f");
      return [`mix(${_ct(args[0][0], args[0][1], mt)},${_ct(args[1][0], args[1][1], mt)},${a2})`, mt];
    }
    if (fn === "sat") {
      const t0 = args[0][1] === "i" ? "f" : args[0][1], c0 = _ct(args[0][0], args[0][1], t0);
      return [t0 === "f" ? `sat(${c0})` : `clamp(${c0},${_TM[t0]}(0.0),${_TM[t0]}(1.0))`, t0];
    }
    if (fn === "length" || fn === "dot") return [`${fn}(${args.map(([c]) => c).join(",")})`, "f"];
    const t0 = args[0][1] === "i" ? "f" : args[0][1];
    return [`${fn}(${_ct(args[0][0], args[0][1], t0)})`, t0];
  };

  const bodyWgsl = block();
  const needPdmg = used.has("paintDmg");
  const needScr = needPdmg || used.has("scr");
  const needVor = needPdmg || used.has("vor");
  const needRust = used.has("rustMask");
  const needSm = needPdmg || needScr || needRust || used.has("smoothstep");
  let hdr = _S_BASE;
  if (used.has("mod")) hdr += _S_MOD;
  if (needSm) hdr += _S_SM;
  if (used.has("pow")) hdr += _S_POW;
  if (used.has("L")) hdr += _S_L;
  if (needVor) hdr += _S_VOR;
  if (needScr) hdr += _S_SCR;
  if (needRust) hdr += _S_RUST;
  if (needPdmg) hdr += _S_PDMG;
  return `${hdr}\n@fragment fn fs_surf(frag:VO)->SO{let uv=frag.uv;let uP=_su.uP;let uSeed=_su.p.x;let uTexel=_su.p.y;\n${bodyWgsl}\n}`;
}

const _FULL_HDR_BYTES = _S_BASE.length + _S_MOD.length + _S_SM.length + _S_POW.length + _S_L.length + _S_VOR.length + _S_SCR.length + _S_RUST.length + _S_PDMG.length;

export class WebGPUTextureBaker {
  constructor(device, mipPipeline, mipSampler) {
    this.device = device;
    this.mipPipeline = mipPipeline;
    this.mipSampler = mipSampler;
    this._surfPipeCache = new Map();
    this._ownedTemp = new Set();
    this._retained = new Set();
    this.stats = { surfPasses: 0, normalPasses: 0, totalMs: 0, savedWgslBytes: 0, fullWgslBytes: 0 };

    this._repLin = device.createSampler({
      addressModeU: "repeat", addressModeV: "repeat",
      magFilter: "linear", minFilter: "linear", mipmapFilter: "linear",
    });

    const uU = GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST;
    this._surfUBuf = device.createBuffer({ size: 32, usage: uU });
    this._passUBuf = device.createBuffer({ size: 16, usage: uU });
    this._surfF32 = new Float32Array(8);
    this._passF32 = new Float32Array(4);

    const F = GPUShaderStage.FRAGMENT;
    const mkBGL = (es) => device.createBindGroupLayout({ entries: es });
    this._surfBGL = mkBGL([{ binding: 0, visibility: F, buffer: { type: "uniform" } }]);
    this._surfBG = device.createBindGroup({ layout: this._surfBGL, entries: [{ binding: 0, resource: { buffer: this._surfUBuf } }] });
    this._surfPL = device.createPipelineLayout({ bindGroupLayouts: [this._surfBGL] });

    this._oneBGL = mkBGL([
      { binding: 0, visibility: F, buffer: { type: "uniform" } },
      { binding: 1, visibility: F, texture: { sampleType: "float" } },
      { binding: 2, visibility: F, sampler: { type: "filtering" } },
    ]);
    const onePL = device.createPipelineLayout({ bindGroupLayouts: [this._oneBGL] });
    this._normalPipe = this._mkPipe(onePL, device.createShaderModule({ code: NORMAL_WGSL }), "fs_normal", ["rgba8unorm"]);
  }

  _mkPipe(layout, module, entryPoint, fmts) {
    return this.device.createRenderPipeline({
      layout,
      vertex: { module, entryPoint: "vs_quad" },
      fragment: { module, entryPoint, targets: fmts.map((format) => ({ format })) },
      primitive: { topology: "triangle-list" },
    });
  }

  _mkTex(w, h, mips, format = "rgba8unorm") {
    const tex = this.device.createTexture({
      size: [w, h, 1], mipLevelCount: mips, format,
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_DST,
    });
    this._ownedTemp.add(tex);
    return tex;
  }

  _mipCount(w, h) { return Math.floor(Math.log2(Math.max(w, h))) + 1; }

  _runPass(enc, views, pipe, bg, cv = { r: 0, g: 0, b: 0, a: 1 }) {
    const rp = enc.beginRenderPass({ colorAttachments: views.map((view) => ({ view, loadOp: "clear", storeOp: "store", clearValue: cv })) });
    rp.setPipeline(pipe); rp.setBindGroup(0, bg); rp.draw(3); rp.end();
  }

  _encodeMipmaps(enc, tex, mips) {
    if (mips <= 1 || !this.mipPipeline) return;
    const lay = this.mipPipeline.getBindGroupLayout(0);
    for (let m = 1; m < mips; m++) {
      const bg = this.device.createBindGroup({
        layout: lay,
        entries: [
          { binding: 0, resource: tex.createView({ dimension: "2d", baseMipLevel: m - 1, mipLevelCount: 1 }) },
          { binding: 1, resource: this.mipSampler },
        ],
      });
      this._runPass(enc, [tex.createView({ dimension: "2d", baseMipLevel: m, mipLevelCount: 1 })], this.mipPipeline, bg, { r: 0, g: 0, b: 0, a: 0 });
    }
  }

  _getSurfPipe(fragSrc) {
    let p = this._surfPipeCache.get(fragSrc);
    if (p) return p;
    const wgsl = transpileGlslSurfToWgsl(fragSrc);
    const hdrEnd = wgsl.indexOf("@fragment fn fs_surf");
    if (hdrEnd > 0) {
      this.stats.fullWgslBytes += _FULL_HDR_BYTES;
      this.stats.savedWgslBytes += Math.max(0, _FULL_HDR_BYTES - hdrEnd);
    }
    p = this._mkPipe(this._surfPL, this.device.createShaderModule({ code: wgsl }), "fs_surf", ["rgba8unorm", "rgba8unorm", "rgba8unorm"]);
    this._surfPipeCache.set(fragSrc, p);
    return p;
  }

  _oneBG(srcGpu, samp) {
    return this.device.createBindGroup({
      layout: this._oneBGL,
      entries: [
        { binding: 0, resource: { buffer: this._passUBuf } },
        { binding: 1, resource: srcGpu.createView() },
        { binding: 2, resource: samp },
      ],
    });
  }

  retainTexture(tex) { if (tex) this._retained.add(tex); }

  // 纯 WebGPU 零依赖程序化 PBR 贴图烘焙：输入 GLSL 风格 surf(vec2 uv) 源码，直接输出带完整 Mipmap 的 GPU 纹理 { albedo, orm, normal }
  bakeSurfacePBR({ width = 1024, height = 1024, fragmentShader, params = [0, 0, 0, 0], seed = 1.0, normalStrength = [2.4, 2.4] } = {}) {
    if (!this.device || !fragmentShader) return null;
    const t0 = performance.now();
    const W = Math.max(64, width | 0);
    const H = Math.max(64, height | 0);
    const mips = this._mipCount(W, H);

    const albTex = this._mkTex(W, H, mips);
    const ormTex = this._mkTex(W, H, mips);
    const hgtTex = this._mkTex(W, H, 1);
    const nrmTex = this._mkTex(W, H, mips);

    const f = this._surfF32;
    f[0] = params[0] || 0; f[1] = params[1] || 0; f[2] = params[2] || 0; f[3] = params[3] || 0;
    f[4] = seed; f[5] = 1.0 / Math.max(W, H); f[6] = 0; f[7] = 0;
    this.device.queue.writeBuffer(this._surfUBuf, 0, f);

    const nf = this._passF32;
    nf[0] = normalStrength[0] || 2.4;
    nf[1] = normalStrength[1] || 2.4;
    nf[2] = 1.0 / Math.max(W, H);
    nf[3] = 0;
    this.device.queue.writeBuffer(this._passUBuf, 0, nf);

    const enc = this.device.createCommandEncoder();
    const mip0 = (t) => t.createView({ dimension: "2d", baseMipLevel: 0, mipLevelCount: 1 });
    this._runPass(enc, [mip0(albTex), mip0(ormTex), mip0(hgtTex)], this._getSurfPipe(fragmentShader), this._surfBG);
    this._runPass(enc, [mip0(nrmTex)], this._normalPipe, this._oneBG(hgtTex, this._repLin), { r: 0.5, g: 0.5, b: 1, a: 1 });
    this._encodeMipmaps(enc, albTex, mips);
    this._encodeMipmaps(enc, ormTex, mips);
    this._encodeMipmaps(enc, nrmTex, mips);
    this.device.queue.submit([enc.finish()]);

    this.retainTexture(albTex);
    this.retainTexture(ormTex);
    this.retainTexture(nrmTex);
    this.stats.surfPasses++;
    this.stats.normalPasses++;
    this.stats.totalMs += performance.now() - t0;

    return {
      albedo: { gpuTex: albTex, gpuView: albTex.createView(), width: W, height: H },
      orm:    { gpuTex: ormTex, gpuView: ormTex.createView(), width: W, height: H },
      normal: { gpuTex: nrmTex, gpuView: nrmTex.createView(), width: W, height: H },
    };
  }

  destroy() {
    this._surfPipeCache.clear();
    const dead = [];
    for (const t of this._ownedTemp) if (!this._retained.has(t)) dead.push(t);
    this._ownedTemp.clear(); this._retained.clear();
    const bufs = [this._surfUBuf, this._passUBuf];
    this._surfUBuf = this._passUBuf = null;
    const dev = this.device; this.device = null;
    const freeAll = () => { for (const t of dead) t.destroy(); for (const b of bufs) if (b) b.destroy(); };
    if (dev && dev.queue && typeof dev.queue.onSubmittedWorkDone === "function") dev.queue.onSubmittedWorkDone().then(freeAll, freeAll);
    else freeAll();
  }
}
