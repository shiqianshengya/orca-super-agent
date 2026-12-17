@echo off
setlocal
set "ORCA_NODE=node.exe"
if exist "%LOCALAPPDATA%\OrcaSuperAgent-PLC\node-path.txt" set /p ORCA_NODE=<"%LOCALAPPDATA%\OrcaSuperAgent-PLC\node-path.txt"
if not exist "%ORCA_NODE%" set "ORCA_NODE=node.exe"
"%ORCA_NODE%" "%~dp0open.mjs"
if errorlevel 1 (
  pause
  exit /b 1
)
if not "%~1"=="--no-browser" start "" "http://127.0.0.1:47631/"
