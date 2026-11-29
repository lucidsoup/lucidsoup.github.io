@echo off
rem USB Scope launcher: double-click to list every USB device on this PC.
rem https://www.lucidsoup.com/usb/
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0usb-scope.ps1" %*
echo.
pause
