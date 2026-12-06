@echo off
call "C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\VC\Auxiliary\Build\vcvars64.bat"
if errorlevel 1 exit /b 1
rc.exe /nologo /D "PRWIN_ENV" /D "MSWindows" /fo "J:\AITUDONGHOA.VN\Bypass\KARAOKE MARK\resources\app\nle_bridge\adobe_prm\build\KaramaxImporter.res" "J:\AITUDONGHOA.VN\Bypass\KARAOKE MARK\resources\app\nle_bridge\adobe_prm\KaramaxImporter.rc"
if errorlevel 1 exit /b 1
cl.exe /nologo /O2 /MT /EHsc /std:c++17 /W3 /D "PRWIN_ENV" /D "MSWindows" /D "WIN32" /D "_WINDOWS" /D "NDEBUG" /I "C:\Premiere Pro 27.0 C++ SDK Windows\Premiere Pro 27.0 C++ SDK\Examples\Headers" /c "J:\AITUDONGHOA.VN\Bypass\KARAOKE MARK\resources\app\nle_bridge\adobe_prm\KaramaxImporter.cpp" /Fo"J:\AITUDONGHOA.VN\Bypass\KARAOKE MARK\resources\app\nle_bridge\adobe_prm\build\KaramaxImporter.obj"
if errorlevel 1 exit /b 1
link.exe /nologo /DLL /MACHINE:X64 /OPT:REF /OPT:ICF /OUT:"J:\AITUDONGHOA.VN\Bypass\KARAOKE MARK\resources\app\nle_bridge\adobe_prm\build\KaramaxImporter.prm" "J:\AITUDONGHOA.VN\Bypass\KARAOKE MARK\resources\app\nle_bridge\adobe_prm\build\KaramaxImporter.obj" "J:\AITUDONGHOA.VN\Bypass\KARAOKE MARK\resources\app\nle_bridge\adobe_prm\build\KaramaxImporter.res" advapi32.lib shlwapi.lib kernel32.lib user32.lib
if errorlevel 1 exit /b 1
dumpbin.exe /EXPORTS "J:\AITUDONGHOA.VN\Bypass\KARAOKE MARK\resources\app\nle_bridge\adobe_prm\build\KaramaxImporter.prm" | findstr /I "xImportEntry"