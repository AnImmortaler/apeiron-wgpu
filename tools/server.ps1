$root = [System.IO.Path]::GetFullPath((Split-Path -Parent $PSScriptRoot))
$listener = $null
$url = ""

for ($port = 8080; $port -le 8099; $port++) {
  try {
    $tryUrl = "http://localhost:$port/"
    $tmp = New-Object System.Net.HttpListener
    $tmp.Prefixes.Add($tryUrl)
    $tmp.Start()
    $listener = $tmp
    $url = $tryUrl
    break
  } catch {
    if ($tmp) { $tmp.Close() }
  }
}

if (-not $listener) {
  Write-Host "启动失败：8080-8099 端口均被占用或无监听权限。" -ForegroundColor Red
  exit 1
}

Write-Host "APEIRON-WGPU v0.0.1 本地开发服务已启动: $url" -ForegroundColor Green
Write-Host "保持此窗口开启，关闭窗口即停止服务。" -ForegroundColor Yellow
Start-Process "${url}examples/starter/index.html"

$mime = @{
  ".html" = "text/html; charset=utf-8"
  ".js"   = "application/javascript; charset=utf-8"
  ".mjs"  = "application/javascript; charset=utf-8"
  ".css"  = "text/css; charset=utf-8"
  ".wgsl" = "text/plain; charset=utf-8"
  ".md"   = "text/markdown; charset=utf-8"
  ".json" = "application/json; charset=utf-8"
  ".glb"  = "model/gltf-binary"
  ".gltf" = "model/gltf+json; charset=utf-8"
  ".bin"  = "application/octet-stream"
  ".png"  = "image/png"
  ".jpg"  = "image/jpeg"
  ".webp" = "image/webp"
  ".wasm" = "application/wasm"
}

$indexHtml = @"
<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>APEIRON-WGPU 无限 v0.0.1 本地控制台</title>
<style>
  body { margin:0; font-family: system-ui, 'Microsoft YaHei', sans-serif; background:#070b11; color:#e2e8f0; display:grid; place-items:center; min-height:100vh; padding:16px; }
  .card { background:#0f1724; border:1px solid #26344a; border-radius:14px; padding:26px 28px; width:min(560px, 100%); }
  .badge { display:inline-block; font-size:12px; padding:3px 10px; border-radius:999px; background:#153152; color:#79c0ff; margin-bottom:12px; font-weight:700; }
  h1 { margin:0 0 8px; font-size:22px; }
  p { margin:0 0 18px; color:#94a3b8; font-size:13.5px; line-height:1.6; }
  a { display:block; text-decoration:none; padding:13px 16px; border-radius:10px; margin-bottom:10px; font-weight:600; background:#1d4ed8; color:#fff; }
  a.sec { background:#162033; color:#93c5fd; border:1px solid #293a56; }
  a:hover { filter:brightness(1.1); }
</style>
</head>
<body>
  <div class="card">
    <div class="badge">APEIRON-WGPU v0.0.1 · Pure WebGPU + WGSL · Zero Dependencies · MIT</div>
    <h1>APEIRON-WGPU（无限）本地预览</h1>
    <p>纯原生 WebGPU 3D 引擎开源模板：零第三方运行时依赖，内置程序化 PBR 烘焙器、4x MSAA、2048 CSM 阴影、平面反射、Hi-Z 遮挡剔除与 F3 性能诊断面板。</p>
    <a href="/examples/starter/index.html">启动 Starter 3D 示例（默认自动环绕 + 交互漫游）</a>
    <a class="sec" href="/examples/starter/index.html?bench=1&profile=1">启动 Starter + F3 中文性能瓶颈诊断面板</a>
    <a class="sec" href="/examples/starter/index.html?bench=1&profile=1&record=30">启动 Starter + 自动录制 30 秒完整诊断报告</a>
  </div>
</body>
</html>
"@

try {
  while ($listener.IsListening) {
    $ctx = $listener.GetContext()
    $req = $ctx.Request
    $res = $ctx.Response
    $res.Headers.Add("Cache-Control", "no-store")

    $relPath = [Uri]::UnescapeDataString($req.Url.AbsolutePath)
    if ($relPath -eq "/" -or $relPath -eq "") {
      $bytes = [System.Text.Encoding]::UTF8.GetBytes($indexHtml)
      $res.ContentType = "text/html; charset=utf-8"
      $res.ContentLength64 = $bytes.Length
      $res.OutputStream.Write($bytes, 0, $bytes.Length)
      $res.Close()
      continue
    }

    $safeRel = $relPath.TrimStart("/").Replace("/", "\")
    $fullPath = [System.IO.Path]::GetFullPath((Join-Path $root $safeRel))
    if ($fullPath.StartsWith($root, [System.StringComparison]::OrdinalIgnoreCase) -and (Test-Path $fullPath -PathType Leaf)) {
      $ext = [System.IO.Path]::GetExtension($fullPath).ToLower()
      $res.ContentType = if ($mime.ContainsKey($ext)) { $mime[$ext] } else { "application/octet-stream" }
      $bytes = [System.IO.File]::ReadAllBytes($fullPath)
      $res.ContentLength64 = $bytes.Length
      $res.OutputStream.Write($bytes, 0, $bytes.Length)
    } else {
      $res.StatusCode = 404
      $bytes = [System.Text.Encoding]::UTF8.GetBytes("404 Not Found: $relPath")
      $res.ContentLength64 = $bytes.Length
      $res.OutputStream.Write($bytes, 0, $bytes.Length)
    }
    $res.Close()
  }
} finally {
  $listener.Stop()
}
