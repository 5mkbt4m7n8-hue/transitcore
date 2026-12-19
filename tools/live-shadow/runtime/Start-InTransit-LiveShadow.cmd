@echo off
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0Launch.ps1" -Action start
if errorlevel 1 (
  pause
  exit /b 1
)
