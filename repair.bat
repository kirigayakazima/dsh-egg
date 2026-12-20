@echo off
setlocal EnableExtensions
chcp 65001 >nul

rem dsh-egg repair entry. Add new fixes as scripts\repair\repair-<issue>.mjs
rem Usage: repair.bat [issue] [options]
rem   (no args) / workbuddy / wb  : refresh WorkBuddy credential vault and verify gateway
rem   workbuddy --check           : check current vault token only, do not rescan
rem   list                        : list available repair modules

set "NODE_EXE=node"
if defined DSH_NODE_EXE set "NODE_EXE=%DSH_NODE_EXE%"
if not "%NODE_EXE%"=="node" if not exist "%NODE_EXE%" set "NODE_EXE=node"
set "REPAIR_DIR=%~dp0scripts\repair"
set "ISSUE=%~1"
if "%ISSUE%"=="" set "ISSUE=workbuddy"
if /I "%ISSUE%"=="wb" set "ISSUE=workbuddy"
if /I "%ISSUE%"=="help" goto :list
if /I "%ISSUE%"=="list" goto :list

set "SCRIPT=%REPAIR_DIR%\repair-%ISSUE%.mjs"
if not exist "%SCRIPT%" (
  echo [repair] Unknown issue "%ISSUE%": "%SCRIPT%" was not found.
  echo Run "%~nx0 list" to see available repair modules.
  exit /b 2
)

shift
"%NODE_EXE%" "%SCRIPT%" %1 %2 %3 %4 %5 %6 %7 %8 %9
exit /b %ERRORLEVEL%

:list
echo Usage: %~nx0 [issue] [options]
echo   (no args) / workbuddy / wb : refresh WorkBuddy vault and verify gateway
echo   workbuddy --check          : check current vault token only
echo   list                       : list available repair modules
echo.
echo Available repair modules:
for %%F in ("%REPAIR_DIR%\repair-*.mjs") do echo   %%~nF
exit /b 0
