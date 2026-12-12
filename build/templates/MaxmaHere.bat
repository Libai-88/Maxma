@echo off
chcp 65001 >nul
setlocal EnableExtensions EnableDelayedExpansion
REM ---- MaxmaHere portable launcher -------------------------------------------
REM
REM Everything below is ASCII only. cmd reads this file as GBK until
REM "chcp 65001" takes effect, so multi-byte text inside REM or in echoed
REM lines desyncs the parser and turns the tail of a line into a command.
REM User-facing Chinese text lives in tools\precheck.ps1 and README.txt.
REM
REM Startup contract (see PROJECT_INDEX.md):
REM   1) decompress the bundled runtime on first launch
REM   2) run tools\precheck.ps1: required files, disk, write permission,
REM      runtime integrity, port ownership
REM   3) open the browser, then run the backend in THIS console (foreground
REM      child: closing the window stops the app)
set "SCRIPT_DIR=%~dp0"
set "MAXMA_BUNDLE_DIR=%SCRIPT_DIR%"
set "MAXMA_EXE_DIR=%SCRIPT_DIR%"
set "MAXMA_DATA_DIR=%SCRIPT_DIR%data"
set "PI_CODING_AGENT_DIR=%SCRIPT_DIR%data\pi"
set "MAXMA_ENV=production"
if "%MAXMA_API_PORT%"=="" set "MAXMA_API_PORT=8000"
set "MAXMA_BUN_PORT=%MAXMA_API_PORT%"

set "BUN_XZ=%SCRIPT_DIR%bun.exe.xz"
set "BUN_CACHE=%SCRIPT_DIR%data\runtime\bun.exe"
set "BUN_STAMP=%SCRIPT_DIR%data\runtime\.xz-stamp"
set "BUN_EXE=%SCRIPT_DIR%bun.exe"
if not exist "%BUN_XZ%" goto :have_bun
if not exist "%BUN_CACHE%" goto :extract_bun
REM Re-extract only when the .xz changed since the last extraction: compare
REM size, not timestamps (cmd's string compare of dates is not reliable here).
for %%A in ("%BUN_XZ%") do set "XZ_SIZE=%%~zA"
set "OLD_SIZE="
if exist "%BUN_STAMP%" set /p OLD_SIZE=<"%BUN_STAMP%"
if not "%XZ_SIZE%"=="%OLD_SIZE%" goto :extract_bun
set "BUN_EXE=%BUN_CACHE%"
goto :have_bun
:extract_bun
echo Preparing runtime, first launch only...
if not exist "%SCRIPT_DIR%data\runtime" mkdir "%SCRIPT_DIR%data\runtime"
if not exist "%SCRIPT_DIR%tools\xz.exe" (
    echo [ERROR] tools\xz.exe is missing, cannot decompress bun.exe.xz
    echo         Re-extract the whole package, see README.txt
    pause
    exit /b 1
)
if not exist "%SCRIPT_DIR%tools\liblzma-5.dll" (
    echo [ERROR] tools\liblzma-5.dll is missing ^(xz.exe runtime dependency^)
    echo         Re-extract the whole package, see README.txt
    pause
    exit /b 1
)
"%SCRIPT_DIR%tools\xz.exe" -d -c "%BUN_XZ%" > "%BUN_CACHE%"
if errorlevel 1 (
    echo [ERROR] Failed to decompress bun.exe.xz
    echo         The file may be corrupted or blocked by your antivirus.
    echo         Delete data\runtime and re-extract the package.
    pause
    exit /b 1
)
REM A truncated runtime is the classic symptom of antivirus eating the
REM archive: a decompress that looks successful but leaves a tiny file.
set "BUN_SIZE="
for %%A in ("%BUN_CACHE%") do set "BUN_SIZE=%%~zA"
if "%BUN_SIZE%"=="" goto :extract_ok
set /a BUN_BYTES=!BUN_SIZE!
if !BUN_BYTES! LSS 80000000 (
    echo [ERROR] Extracted runtime is only !BUN_BYTES! bytes - the file was
    echo         truncated - antivirus or a cancelled extraction.
    echo         Delete data\runtime and re-extract the package.
    pause
    exit /b 1
)
for %%A in ("%BUN_XZ%") do >"%BUN_STAMP%" echo %%~zA
set "BUN_EXE=%BUN_CACHE%"
:extract_ok

:have_bun
REM ---- preflight ------------------------------------------------------------
set "PRECHECK=%SCRIPT_DIR%tools\precheck.ps1"
set "PC_RC=3"
if not exist "%PRECHECK%" (
    echo [ERROR] Startup self-check is missing: tools\precheck.ps1
    echo         The package was extracted incompletely. Re-extract it.
    echo         See README.txt for details.
    pause
    exit /b 1
)
where powershell >nul 2>&1
if not errorlevel 1 (
    powershell -NoProfile -ExecutionPolicy Bypass -File "%PRECHECK%"
    set "PC_RC=!ERRORLEVEL!"
)
if "!PC_RC!"=="2" (
    echo MaxmaHere is already running on http://127.0.0.1:%MAXMA_API_PORT%/
    start "" "http://127.0.0.1:%MAXMA_API_PORT%/"
    exit /b 0
)
if not "!PC_RC!"=="0" (
    if "!PC_RC!"=="3" (
        echo [WARN] Startup self-check unavailable - continuing with minimal checks.
        echo        Details are in data\logs\precheck.log when available.
    )
    echo.
    echo MaxmaHere did not start. Reason printed above; full log:
    echo   %SCRIPT_DIR%data\logs\precheck.log
    echo See README.txt for the failure table.
    pause
    exit /b 1
)

echo Starting MaxmaHere on http://127.0.0.1:%MAXMA_API_PORT% ...
echo Keep this window open while you use MaxmaHere. Closing it stops the app.
REM Open the browser first: the frontend retries until the backend answers,
REM so it tolerates the backend not answering for the first second or two.
start "" "http://127.0.0.1:%MAXMA_API_PORT%/"
REM Foreground child on purpose: closing this console stops the backend.
REM A detached start left an orphan bun.exe behind on every launch.
"%BUN_EXE%" run "%SCRIPT_DIR%server.js"
echo.
echo MaxmaHere stopped.
pause
