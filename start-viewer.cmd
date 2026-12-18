@echo off
setlocal
cd /d "%~dp0"
title Shiny Scenario Workshop

rem This is the interactive local launcher, not a detached background service.
rem Do not inherit the no-browser setting used by development/test helpers.
set "SSV_NO_BROWSER=0"
echo Starting Shiny Scenario Workshop and opening the workshop page...
echo Keep this window open while using the workshop.
echo Closing this window stops this local server. Finish exports first.
echo.

where py >nul 2>nul
if not errorlevel 1 goto use_py

where python >nul 2>nul
if not errorlevel 1 goto use_python

echo Python was not found. Install Python or add it to PATH first.
pause
exit /b 1

:use_py
py -3 -X utf8 -B -u "%~dp0serve-viewer.py"
goto finished

:use_python
python -X utf8 -B -u "%~dp0serve-viewer.py"

:finished
if errorlevel 1 pause
