# Collect the files Netlify needs into .\netlify-drop, then drag that folder onto Netlify Drop.
# Re-run after every change to index.html / sync.js / the icons.
$root = $PSScriptRoot
$out = Join-Path $root 'netlify-drop'
if (-not (Test-Path $out)) { New-Item -ItemType Directory $out | Out-Null }

$files = 'index.html', 'sync.js', 'manifest.json', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png', 'apple-touch-icon.png'
foreach ($f in $files) { Copy-Item (Join-Path $root $f) (Join-Path $out $f) -Force }

# sw.js is not copied as-is: its cache name gets stamped with a hash of the two
# files that actually change, so every deploy lands in a fresh cache. Without
# this an installed app can pin itself to an old version and never update.
$h1 = (Get-FileHash (Join-Path $root 'index.html') -Algorithm SHA256).Hash
$h2 = (Get-FileHash (Join-Path $root 'sync.js') -Algorithm SHA256).Hash
$stamp = ($h1.Substring(0, 8) + $h2.Substring(0, 8)).ToLower()
$sw = (Get-Content (Join-Path $root 'sw.js') -Raw) -replace 'tripsplit-v1', "tripsplit-$stamp"
# No BOM: this file is served as a script, not read back by PowerShell.
[System.IO.File]::WriteAllText((Join-Path $out 'sw.js'), $sw, (New-Object System.Text.UTF8Encoding($false)))

$api = (Select-String -Path (Join-Path $root 'sync.js') -Pattern 'var SYNC_API = "([^"]+)"').Matches[0].Groups[1].Value
Write-Host "ready to drag: $out"
Write-Host "SYNC_API: $api"
Write-Host "sw.js cache: tripsplit-$stamp"
if ($api -like '*tripsplit-sync.workers.dev*') {
  Write-Warning "SYNC_API is still the placeholder - deploy the worker and paste its URL into sync.js first, otherwise shared links will not work"
}
