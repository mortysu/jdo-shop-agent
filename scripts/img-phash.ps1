# 视觉指纹(aHash):输入 = 图片路径列表文件(每行一个路径);输出 = "path`tvihash" 每行一条
# 用途:内容哈希只能去重完全相同的图;分辨率不同但画面相同的图靠 aHash 归同(visual_key)
param([Parameter(Mandatory=$true)][string]$ListFile)
Add-Type -AssemblyName System.Drawing
foreach ($p in [System.IO.File]::ReadAllLines($ListFile)) {
  if (-not $p -or -not (Test-Path $p)) { continue }
  try {
    $img = [System.Drawing.Image]::FromFile($p)
    $bmp = New-Object System.Drawing.Bitmap 8, 8
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.DrawImage($img, 0, 0, 8, 8)
    $grays = New-Object double[] 64
    $i = 0
    for ($y = 0; $y -lt 8; $y++) {
      for ($x = 0; $x -lt 8; $x++) {
        $c = $bmp.GetPixel($x, $y)
        $grays[$i++] = $c.R * 0.299 + $c.G * 0.587 + $c.B * 0.114
      }
    }
    $avg = ($grays | Measure-Object -Average).Average
    $bits = ($grays | ForEach-Object { if ($_ -gt $avg) { "1" } else { "0" } }) -join ""
    $hash = [Convert]::ToString([Convert]::ToInt64($bits, 2), 16).PadLeft(16, "0")
    $g.Dispose(); $bmp.Dispose(); $img.Dispose()
    Write-Output "$p`t$hash"
  } catch {
    Write-Output "$p`tERR"
  }
}
