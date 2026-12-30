@echo off
setlocal
call "C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\VC\Auxiliary\Build\vcvars64.bat"
if errorlevel 1 exit /b 2
cd /d "%~dp0.."
if "%~1"=="baseline" (
cl.exe /nologo /W4 /WX /O2 /EHsc /std:c++17 /DUNICODE /D_UNICODE /DBASELINE_MIXED_COUNTERS /Fe:"work\frame-counter-baseline.exe" /Fo:"work\frame-counter-baseline.obj" "review\frame-counters.test.cpp" /link d3d11.lib dxgi.lib windowsapp.lib user32.lib ole32.lib shell32.lib
) else (
cl.exe /nologo /W4 /WX /O2 /EHsc /std:c++17 /DUNICODE /D_UNICODE /Fe:"work\frame-counter-fixed.exe" /Fo:"work\frame-counter-fixed.obj" "review\frame-counters.test.cpp" /link d3d11.lib dxgi.lib windowsapp.lib user32.lib ole32.lib shell32.lib
)
exit /b %errorlevel%
