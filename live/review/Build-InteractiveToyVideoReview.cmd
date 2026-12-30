@echo off
setlocal
call "C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\VC\Auxiliary\Build\vcvars64.bat"
if errorlevel 1 exit /b 2
cd /d "%~dp0.."
if not exist "work\video-review" exit /b 2
cl.exe /nologo /W4 /WX /O2 /EHsc /std:c++17 /DUNICODE /D_UNICODE /DORCA_REVIEW_INTERACTIVE_TOY /Fe:"work\video-review\InteractiveToyWgcReview.exe" /Fo:"work\video-review\InteractiveToyWgcReview.obj" "review\PrivateWgcVideoReview.cpp" /link d3d11.lib dxgi.lib windowsapp.lib user32.lib gdi32.lib ole32.lib shell32.lib
exit /b %errorlevel%