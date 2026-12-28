@echo off
title SoupJam Helper
cd /d "%~dp0"
echo Starting SoupJam with your plug-ins. Keep this window open while you jam.
echo Close it to stop.
set "MORE="
rem A folder dropped on this file: look for plug-ins in it too, from now on.
if not "%~1"=="" set MORE=--add-folder "%~1"
set "OPEN="
:run
pluginhost\pluginhost.exe %MORE% %OPEN%
rem A plug-in crash gives a negative exit code: start again.
if %errorlevel% GEQ 0 goto done
echo.
echo A plug-in crashed. Starting the helper again - then reload the SoupJam page.
set "OPEN=--no-open"
timeout /t 2 /nobreak >nul
goto run
:done
pause
