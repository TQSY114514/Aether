@echo off
title Aether Launcher
chcp 65001 >nul
cd /d "%~dp0"

:: Read version from package.json (works even if node_modules doesn't exist)
for /f "tokens=2 delims=:," %%v in ('findstr /c:"version" app\package.json 2^>nul') do set VERSION=%%v
set VERSION=%VERSION:"=%
set VERSION=%VERSION: =%
if "%VERSION%"=="" set VERSION=1.2.1

echo.
echo   Aether v%VERSION%
echo   =================
echo.

:: Check Node.js
where node 1>NUL 2>NUL
if %ERRORLEVEL% neq 0 (
    echo [!] Node.js is not installed.
    echo     Download from: https://nodejs.org
    pause & exit /b 1
)
node --version

:: Read current git commit SHA (empty if not a git checkout)
set CUR_SHA=
for /f "delims=" %%s in ('git rev-parse HEAD 2^>nul') do set CUR_SHA=%%s

:: Enter app directory
cd /d "%~dp0app"

:: Install dependencies if missing, or if package-lock.json is newer than the last
:: install (npm writes node_modules\.package-lock.json on every install). Without
:: the second check, pulling a change that adds a dependency fails at vite build.
set NEED_INSTALL=0
if not exist "node_modules" set NEED_INSTALL=1
if "%NEED_INSTALL%"=="0" (
    powershell -NoProfile -Command "if (-not (Test-Path 'node_modules\.package-lock.json')) { exit 1 }; if ((Get-Item 'package-lock.json').LastWriteTime -gt (Get-Item 'node_modules\.package-lock.json').LastWriteTime) { exit 1 }" >nul 2>nul
    if errorlevel 1 set NEED_INSTALL=1
)
if "%NEED_INSTALL%"=="1" (
    echo.
    echo [1/2] Installing dependencies...
    call npm install --no-audit --no-fund
    if errorlevel 1 (
        if exist "node_modules\.package-lock.json" del /q "node_modules\.package-lock.json"
        echo [!] npm install failed
        pause & exit /b 1
    )
)

:: Rebuild frontend if --build is passed, dist is missing, or git HEAD changed since last build
if "%~1"=="--build" goto do_build
if not exist "dist\index.html" goto do_build
if not "%CUR_SHA%"=="" goto compare_sha
goto after_build

:compare_sha
setlocal enabledelayedexpansion
set BUILT_SHA=
if exist "dist\.build-sha" set /p BUILT_SHA=<"dist\.build-sha"
if "!BUILT_SHA!"=="%CUR_SHA%" (
    endlocal
    goto after_build
)
endlocal
goto do_build

:do_build
echo.
echo [2/2] Building frontend...
call npx vite build --logLevel error
if %ERRORLEVEL% neq 0 (
  echo [!] Build failed
  pause & exit /b 1
)
if not "%CUR_SHA%"=="" (
    > "dist\.build-sha" echo %CUR_SHA%
)

:after_build

:: Ensure Windows icons and AppUserModelID shortcut exist
if not exist "resources\icon.ico" (
    echo [2.5] Generating icons and shortcuts...
    call node build-icons.js
)

echo.
echo   Starting Aether...
call npx electron .
if %ERRORLEVEL% neq 0 (
  echo.
  echo [!] Aether exited with code %ERRORLEVEL%
  pause
)
