@echo off
chcp 65001 >nul
setlocal EnableExtensions
set "SCRIPT_DIR=%~dp0"
set "MAXMA_BUNDLE_DIR=%SCRIPT_DIR%"
set "MAXMA_EXE_DIR=%SCRIPT_DIR%"
set "MAXMA_DATA_DIR=%SCRIPT_DIR%data"
set "PI_CODING_AGENT_DIR=%SCRIPT_DIR%data\pi"
set "MAXMA_ENV=production"
if "%MAXMA_API_PORT%"=="" set "MAXMA_API_PORT=8000"
set "MAXMA_BUN_PORT=%MAXMA_API_PORT%"

REM Runtime decompression: bun.exe ships as .xz, expanded on first launch.
REM Why: bun.exe is 94MB, the second largest item in the portable package.
REM UPX cannot compress it (JSC engine has self-modifying code; packed binary
REM crashes with a segfault). xz -9 gets it to 25MB and expands in ~1.2s,
REM byte-identical. Expanded binary goes to data\runtime\ and is only
REM re-expanded when the .xz is newer.
REM
REM NOTE: keep every REM line ASCII. cmd reads this file as GBK until the
REM "chcp 65001" line takes effect, so multi-byte characters here desync
REM the parser and produce "'xxx' is not recognized" errors.
set "BUN_EXE=%SCRIPT_DIR%bun.exe"
set "BUN_XZ=%SCRIPT_DIR%bun.exe.xz"
set "BUN_CACHE=%SCRIPT_DIR%data\runtime\bun.exe"
set "BUN_STAMP=%SCRIPT_DIR%data\runtime\.xz-stamp"
if not exist "%BUN_XZ%" goto :have_bun
if not exist "%BUN_CACHE%" goto :extract_bun
REM Re-extract only when the .xz changed since the last extraction.
REM Comparing file timestamps with LSS in cmd is a string compare and does
REM not work here, so stamp the .xz size instead.
for %%A in ("%BUN_XZ%") do set "XZ_SIZE=%%~zA"
set "OLD_SIZE="
if exist "%BUN_STAMP%" set /p OLD_SIZE=<"%BUN_STAMP%"
if not "%XZ_SIZE%"=="%OLD_SIZE%" goto :extract_bun
set "BUN_EXE=%BUN_CACHE%"
goto :have_bun
:extract_bun
echo Preparing runtime (first launch only)...
if not exist "%SCRIPT_DIR%data\runtime" mkdir "%SCRIPT_DIR%data\runtime"
"%SCRIPT_DIR%tools\xz.exe" -d -c "%BUN_XZ%" > "%BUN_CACHE%"
if errorlevel 1 (
    echo [ERROR] Failed to decompress bun.exe.xz
    pause
    exit /b 1
)
for %%A in ("%BUN_XZ%") do >"%BUN_STAMP%" echo %%~zA
set "BUN_EXE=%BUN_CACHE%"
:have_bun

REM Single instance: if a healthy backend already answers, just open the browser.
REM Spawning a second one would only fail to bind the port and leave a
REM short-lived process behind on every launch.
curl -s --fail http://127.0.0.1:%MAXMA_API_PORT%/api/health >nul 2>&1
if not errorlevel 1 (
    echo MaxmaHere is already running on http://127.0.0.1:%MAXMA_API_PORT%/
    start "" "http://127.0.0.1:%MAXMA_API_PORT%/"
    exit /b 0
)
echo Starting MaxmaHere on http://127.0.0.1:%MAXMA_API_PORT% ...
echo Keep this window open while you use MaxmaHere. Closing it stops the app.
REM Open the browser first: the frontend retries until the backend answers,
REM so it tolerates the backend not answering for the first second or two.
start "" "http://127.0.0.1:%MAXMA_API_PORT%/"
REM Run the backend in THIS console on purpose. The old launcher used
REM   start "MaxmaHere" bun.exe run server.js
REM which detached the backend into its own console window: closing the
REM launcher, or the browser tab, never stopped it, so every launch left
REM a bun.exe running in the background. With a foreground child, closing
REM this window terminates the backend via CTRL_CLOSE_EVENT.
"%BUN_EXE%" run "%SCRIPT_DIR%server.js"
echo.
echo MaxmaHere stopped.
pause
