@echo off
rem El Capitan USB maker: double-click. Windows asks for administrator rights.
rem https://www.lucidsoup.com/usb/
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0Make-ElCapitanUSB.ps1" %*
