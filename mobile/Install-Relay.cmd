@echo off
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0Install-Relay.ps1"
if errorlevel 1 pause
