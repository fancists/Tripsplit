# สลับชุดไอคอนที่ใช้อยู่:  .\icons\use.ps1 g-purple
# ชุดที่มี: g-purple (ใบเสร็จ พื้นม่วง — ใช้อยู่), v1 พายเต็มขอบ, v2 พื้นขาว, v3 ม่วง+฿, v4 หมึกเข้ม
param([Parameter(Mandatory=$true)][string]$Set)

$root = Split-Path $PSScriptRoot -Parent
$src  = Join-Path $PSScriptRoot $Set
if (-not (Test-Path $src)) {
  $available = (Get-ChildItem $PSScriptRoot -Directory | Select-Object -ExpandProperty Name) -join ', '
  throw "ไม่มีชุด '$Set' — ที่มีอยู่: $available"
}
foreach ($f in 'icon-192.png','icon-512.png','icon-maskable-512.png','apple-touch-icon.png','icon-source.svg') {
  Copy-Item (Join-Path $src $f) (Join-Path $root $f) -Force
}
Write-Host "ใช้ชุด $Set แล้ว — ถ้าติดตั้ง PWA ไว้ ต้องถอนแล้วติดตั้งใหม่ ระบบจึงล้างไอคอนเก่า"
