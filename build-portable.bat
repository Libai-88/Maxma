@echo off
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0build-desktop-portable.ps1" %*
exit /b %errorlevel%
