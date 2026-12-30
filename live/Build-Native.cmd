@echo off
setlocal
if not exist "%~dp0bin" exit /b 2
call "C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\VC\Auxiliary\Build\vcvars64.bat"
if errorlevel 1 exit /b 2
cd /d "%~dp0"
cl.exe /nologo /W4 /WX /O2 /EHsc /std:c++17 /DUNICODE /D_UNICODE /Fe:"bin\CaptureHost.exe" /Fo:"bin\CaptureHost.obj" "src\CaptureHost.cpp" /link d3d11.lib dxgi.lib windowsapp.lib user32.lib ole32.lib shell32.lib
exit /b %errorlevel%

