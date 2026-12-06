param(
  [string]$SdkRoot = "C:\Premiere Pro 27.0 C++ SDK Windows\Premiere Pro 27.0 C++ SDK",
  [switch]$InstallToMediaCore
)

$ErrorActionPreference = "Stop"
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$outDir = Join-Path $scriptDir "build"
New-Item -ItemType Directory -Force -Path $outDir | Out-Null

$sdkHeaders = Join-Path $sdkRoot "Examples\Headers"
if (-not (Test-Path (Join-Path $sdkHeaders "PrSDKImport.h"))) {
  throw "Khong tim thay PrSDKImport.h tai: $sdkHeaders"
}

$vsWhere = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
if (-not (Test-Path $vsWhere)) {
  throw "Khong tim thay vswhere.exe. Hay cai Visual Studio 2022 Build Tools (VCTools)."
}
$vsPath = & $vsWhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
if (-not $vsPath) {
  throw "Khong tim thay MSVC x64 Build Tools."
}
$vcvars = Join-Path $vsPath "VC\Auxiliary\Build\vcvars64.bat"
if (-not (Test-Path $vcvars)) {
  throw "Khong tim thay $vcvars"
}

$srcCpp = Join-Path $scriptDir "KaramaxImporter.cpp"
$srcRc  = Join-Path $scriptDir "KaramaxImporter.rc"
$resOut = Join-Path $outDir "KaramaxImporter.res"
$prmOut = Join-Path $outDir "KaramaxImporter.prm"
$objOut = Join-Path $outDir "KaramaxImporter.obj"

$batFile = Join-Path $outDir "compile.cmd"
$batContent = @"
@echo off
call "$vcvars"
if errorlevel 1 exit /b 1
rc.exe /nologo /D "PRWIN_ENV" /D "MSWindows" /fo "$resOut" "$srcRc"
if errorlevel 1 exit /b 1
cl.exe /nologo /O2 /MT /EHsc /std:c++17 /W3 /D "PRWIN_ENV" /D "MSWindows" /D "WIN32" /D "_WINDOWS" /D "NDEBUG" /I "$sdkHeaders" /c "$srcCpp" /Fo"$objOut"
if errorlevel 1 exit /b 1
link.exe /nologo /DLL /MACHINE:X64 /OPT:REF /OPT:ICF /OUT:"$prmOut" "$objOut" "$resOut" advapi32.lib shlwapi.lib kernel32.lib user32.lib
if errorlevel 1 exit /b 1
dumpbin.exe /EXPORTS "$prmOut" | findstr /I "xImportEntry"
"@
[System.IO.File]::WriteAllText($batFile, $batContent, (New-Object System.Text.ASCIIEncoding))

& cmd.exe /c $batFile
if ($LASTEXITCODE -ne 0) {
  throw "Build KaramaxImporter.prm that bai (exit $LASTEXITCODE)"
}

Write-Host "`nBUILT SUCCESSFULLY: $prmOut"
Get-Item $prmOut | Select-Object Name, Length, LastWriteTime

if ($InstallToMediaCore) {
  $mcDir = "C:\Program Files\Adobe\Common\Plug-ins\7.0\MediaCore"
  if (-not (Test-Path $mcDir)) { New-Item -ItemType Directory -Force -Path $mcDir | Out-Null }
  Copy-Item -Force $prmOut (Join-Path $mcDir "KaramaxImporter.prm")
  Write-Host "INSTALLED TO: $(Join-Path $mcDir 'KaramaxImporter.prm')"
}
