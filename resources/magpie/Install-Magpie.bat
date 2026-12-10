@echo off
chcp 65001 >nul
setlocal EnableExtensions
REM Why this wrapper exists: the upstream installer is a 113 MB Go binary and
REM ships xz-compressed (25 MB smaller than the rest of the package). This
REM script expands it into data\runtime\ once and starts it.
REM Keep every REM line ASCII: cmd reads this file as GBK until chcp 65001.
set "HERE=%~dp0"
set "ROOT=%HERE%.."
set "PACKED=%HERE%magpie-windows-amd64.exe.xz"
set "PLAIN=%HERE%magpie-windows-amd64.exe"
set "XZ=%ROOT%\tools\xz.exe"
set "CACHE=%ROOT%\data\runtime\magpie-installer.exe"
set "STAMP=%ROOT%\data\runtime\.magpie-stamp"

REM Older builds shipped the plain exe; keep that path working.
if exist "%PLAIN%" goto :launch
if not exist "%PACKED%" (
    echo [ERROR] magpie-windows-amd64.exe.xz is missing next to this script.
    pause
    exit /b 1
)
if not exist "%XZ%" (
    echo [ERROR] tools\xz.exe is missing - is this the portable package root?
    pause
    exit /b 1
)
if not exist "%ROOT%\data\runtime" mkdir "%ROOT%\data\runtime"

for %%A in ("%PACKED%") do set "PACKED_SIZE=%%~zA"
set "OLD_SIZE="
if exist "%STAMP%" set /p OLD_SIZE=<"%STAMP%"
set "NEED_EXTRACT=1"
if exist "%CACHE%" if "%PACKED_SIZE%"=="%OLD_SIZE%" set "NEED_EXTRACT=0"
if "%NEED_EXTRACT%"=="0" goto :launch

echo Unpacking the Magpie installer ^(about 10 seconds, first run only^)...
"%XZ%" -d -c "%PACKED%" > "%CACHE%"
if errorlevel 1 (
    echo [ERROR] Failed to decompress the Magpie installer.
    pause
    exit /b 1
)
>"%STAMP%" echo %PACKED_SIZE%

:launch
echo Starting the Magpie installer...
start "" "%CACHE%"
exit /b 0
