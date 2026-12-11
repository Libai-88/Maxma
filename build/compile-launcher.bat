@echo off
REM Compile the portable launcher (MaxmaHere.exe) with the .NET Framework compiler
REM shipped with Windows. No SDK required.
REM Usage: compile-launcher.bat [output-dir]   (default: dist\web-portable)
setlocal
set "CSC=%WINDIR%\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if not exist "%CSC%" (
    echo [ERROR] csc.exe not found: %CSC%
    exit /b 1
)
set "ROOT=%~dp0.."
set "OUTDIR=%~1"
if "%OUTDIR%"=="" set "OUTDIR=%ROOT%\dist\web-portable"
if not exist "%OUTDIR%" mkdir "%OUTDIR%"
cd /d "%OUTDIR%" || (
    echo [ERROR] cannot enter output dir: %OUTDIR%
    exit /b 1
)
REM No /out path: compile in the target dir so spaces in paths can never split args.
"%CSC%" /nologo /target:winexe /codepage:65001 /optimize+ /win32icon:"%ROOT%\build\templates\MaxmaHere.ico" /out:MaxmaHere.exe "%ROOT%\build\templates\launcher\MaxmaHere.cs"
if errorlevel 1 exit /b 1
if not exist "MaxmaHere.exe" (
    echo [ERROR] launcher output missing in %CD%
    exit /b 1
)
echo [OK] launcher built: %CD%\MaxmaHere.exe
