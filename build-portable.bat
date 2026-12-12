@echo off
chcp 65001 >nul
setlocal EnableExtensions EnableDelayedExpansion

REM MaxmaHere portable build (Web distribution, Bun backend).
REM Stage 2.6: the PyInstaller/Tauri chain is removed; the deliverable is a
REM self-contained Web folder that runs `bun.exe run server.js` and serves the
REM frontend from the same process (WEB-HOST-001).

set "PROJECT_ROOT=%~dp0"
set "PORTABLE_DIR=%PROJECT_ROOT%dist\web-portable"
set "SERVER_DIR=%PROJECT_ROOT%dist\bun-server"

echo.
echo ========================================
echo   MaxmaHere Portable Build (Web / Bun)
echo ========================================
echo.

cd /d "%PROJECT_ROOT%"
if errorlevel 1 (
    echo [ERROR] Cannot enter project root.
    exit /b 1
)

REM Remove the previous portable output before the build scans for artifacts.
if exist "%PORTABLE_DIR%\" (
    echo [INFO] Removing previous portable output: %PORTABLE_DIR%
    rmdir /s /q "%PORTABLE_DIR%"
    if errorlevel 1 (
        echo [ERROR] Cannot remove previous portable output.
        exit /b 1
    )
)

echo [1/3] Building Bun backend bundle (server.js + runtime)...
call build\build-server.bat
if errorlevel 1 (
    echo [ERROR] Bun backend build failed.
    exit /b 1
)
if not exist "%SERVER_DIR%\server.js" (
    echo [ERROR] server.js not produced: %SERVER_DIR%\server.js
    exit /b 1
)
if not exist "%SERVER_DIR%\bun.exe" (
    echo [ERROR] bun.exe not staged: %SERVER_DIR%\bun.exe
    exit /b 1
)

echo [2/3] Assembling portable layout...
mkdir "%PORTABLE_DIR%"
if errorlevel 1 (
    echo [ERROR] Cannot create portable output directory.
    exit /b 1
)

REM Rebuild the built-in sticker index before copying it, so the web package
REM never ships a stale index.db from a previous source tree.
echo [2/3] Rebuilding built-in sticker index...
"%SERVER_DIR%\bun.exe" run "scripts\build-sticker-pack.ts"
if errorlevel 1 (
    echo [ERROR] Built-in sticker index rebuild failed.
    exit /b 1
)
if not exist "%PROJECT_ROOT%config\stickers\index.db" (
    echo [ERROR] Built-in sticker index missing after rebuild.
    exit /b 1
)

REM Backend runtime bundle (server.js + bun.exe + sharp native node_modules)
xcopy /e /i /q "%SERVER_DIR%" "%PORTABLE_DIR%" >nul
if errorlevel 1 (
    echo [ERROR] Failed to copy backend bundle.
    exit /b 1
)

REM Frontend dist (served by the backend; bundleDir()/web/dist)
mkdir "%PORTABLE_DIR%\web" 2>nul
xcopy /e /i /q "%PROJECT_ROOT%web\dist" "%PORTABLE_DIR%\web\dist" >nul
if errorlevel 1 (
    echo [ERROR] Failed to copy frontend dist.
    exit /b 1
)

REM Bundle resources the backend reads at runtime (templates only, never user
REM data): config/personas templates, config/rules, built-in stickers,
REM macros, version.py, bun-sidecar/package.json.
mkdir "%PORTABLE_DIR%\config\personas" 2>nul
xcopy /e /i /q "%PROJECT_ROOT%config\personas\AGENTS.md" "%PORTABLE_DIR%\config\personas" >nul
xcopy /e /i /q "%PROJECT_ROOT%config\personas\MAXMA.md" "%PORTABLE_DIR%\config\personas" >nul
xcopy /e /i /q "%PROJECT_ROOT%config\personas\SOUL.example.md" "%PORTABLE_DIR%\config\personas" >nul
xcopy /e /i /q "%PROJECT_ROOT%config\personas\USER.example.md" "%PORTABLE_DIR%\config\personas" >nul
REM SOUL.md is the user's local persona (gitignored): never ship it.
REM Generate the default from the committed example instead, so packaging
REM never leaks the developer's or a user's private persona.
REM
REM NOTE: keep batch-file comments ASCII. cmd advances its file pointer by
REM characters rather than bytes under "chcp 65001", so a run of multi-byte
REM characters can desync the pointer into the middle of a later line and
REM execute the remainder as a command. Observed right after [2/3]: the tail
REM of a Chinese comment line was executed as a command.
copy /y "%PROJECT_ROOT%config\personas\SOUL.example.md" "%PORTABLE_DIR%\config\personas\SOUL.md" >nul
if not exist "%PROJECT_ROOT%config\personas\SOUL.饱饱.md" (
    echo [ERROR] Missing built-in persona: SOUL.饱饱.md
    exit /b 1
)
xcopy /y /q "%PROJECT_ROOT%config\personas\SOUL.饱饱.md" "%PORTABLE_DIR%\config\personas" >nul
for %%P in (SOUL.md SOUL.饱饱.md) do (
    if not exist "%PORTABLE_DIR%\config\personas\%%P" (
        echo [ERROR] Built-in persona missing from portable output: %%P
        exit /b 1
    )
)
xcopy /e /i /q "%PROJECT_ROOT%config\rules" "%PORTABLE_DIR%\config\rules" >nul
xcopy /e /i /q "%PROJECT_ROOT%config\stickers" "%PORTABLE_DIR%\config\stickers" >nul
REM custom stickers are user uploads - never ship them
if exist "%PORTABLE_DIR%\config\stickers\custom" rmdir /s /q "%PORTABLE_DIR%\config\stickers\custom"
xcopy /e /i /q "%PROJECT_ROOT%.maxma\skills" "%PORTABLE_DIR%\.maxma\skills" >nul
for %%S in (coding-starter office-starter debugging-starter document-starter spreadsheet-starter mcp-starter execution-playbook cost-aware research-evidence document-quality security-review clarify-before-action repo-onboarding release-notes meeting-notes writing-polish genui canvas) do (
    if not exist "%PROJECT_ROOT%.maxma\skills\%%S\SKILL.md" (
        echo [ERROR] Bundled skill missing from source: %%S
        exit /b 1
    )
    if not exist "%PORTABLE_DIR%\.maxma\skills\%%S\SKILL.md" (
        echo [ERROR] Bundled skill missing from portable output: %%S
        exit /b 1
    )
)
if exist "%PROJECT_ROOT%macros\" xcopy /e /i /q "%PROJECT_ROOT%macros" "%PORTABLE_DIR%\macros" >nul
copy /y "%PROJECT_ROOT%version.py" "%PORTABLE_DIR%\version.py" >nul
mkdir "%PORTABLE_DIR%\bun-sidecar" 2>nul
copy /y "%PROJECT_ROOT%bun-sidecar\package.json" "%PORTABLE_DIR%\bun-sidecar\package.json" >nul

echo [3/3] Portable marker, launcher and data directory...
REM portable.flag: app-paths.ts + the launcher detect this to write data beside
REM the executable (data/) instead of %APPDATA%.
for /f "tokens=2 delims==" %%V in ('findstr /c:"__version__" "%PROJECT_ROOT%version.py"') do set "APP_VERSION=%%V"
set "APP_VERSION=%APP_VERSION: =%"
set "APP_VERSION=%APP_VERSION:"=%"
(echo MaxmaHere Portable Mode Marker
echo version=!APP_VERSION!
echo built=%DATE% %TIME%) > "%PORTABLE_DIR%\portable.flag"
if not exist "%PORTABLE_DIR%\portable.flag" (
    echo [ERROR] Failed to create portable.flag marker.
    exit /b 1
)

REM Launcher comes from a template file rather than being echo-generated:
REM the extraction logic has goto labels and nested blocks, which are
REM painful to emit through echo escaping and easy to break silently.
REM Template is ASCII-only on purpose (see the note inside it).
copy /y "%PROJECT_ROOT%build\templates\MaxmaHere.bat" "%PORTABLE_DIR%\MaxmaHere.bat" >nul
REM Startup self-check and the Chinese guide: both are the user's first
REM line of defense when extraction or startup fails (see README.txt).
xcopy /e /i /q "%PROJECT_ROOT%build\templates\tools" "%PORTABLE_DIR%\tools" >nul
REM GUI launcher: compiled with the .NET Framework compiler bundled in Windows
REM (no SDK). MaxmaHere.exe is the primary entry; MaxmaHere.bat stays as fallback.
copy /y "%PROJECT_ROOT%build\templates\MaxmaHere.png" "%PORTABLE_DIR%\MaxmaHere.png" >nul
call "%PROJECT_ROOT%build\compile-launcher.bat" "%PORTABLE_DIR%"
if errorlevel 1 (
    echo [ERROR] Failed to build the launcher MaxmaHere.exe.
    exit /b 1
)
if errorlevel 1 (
    echo [ERROR] Failed to stage tools\precheck.ps1.
    exit /b 1
)
copy /y "%PROJECT_ROOT%build\templates\README.txt" "%PORTABLE_DIR%\README.txt" >nul
if errorlevel 1 (
    echo [ERROR] Failed to stage README.txt.
    exit /b 1
)

REM Stop script: kills the MaxmaHere backend listening on the portable port.
REM Needed when the console window itself was force-killed (Task Manager) or
REM when cleaning up strays left by the old detached-start launcher.
REM
REM The null guard is load-bearing: after a normal exit the launcher's
REM foreground child is already gone, so Get-NetTCPConnection returns nothing
REM and .OwningProcess is $null. Passing that straight to Stop-Process raises a
REM PARAMETER BINDING error (NullNotAllowed), which -ErrorAction cannot
REM suppress -- the user sees red PowerShell noise just for double-checking
REM that the app really stopped (reported on port 8000).
REM Only kill a process named bun: the default port 8000 is also a common dev
REM port, so a stop-script click must not destroy some unrelated server.
(
    echo @echo off
    echo chcp 65001 ^>nul
    echo setlocal EnableExtensions
    echo if "%%MAXMA_API_PORT%%"=="" set "MAXMA_API_PORT=8000"
    echo powershell -NoProfile -Command "$p = (Get-NetTCPConnection -LocalPort %%MAXMA_API_PORT%% -State Listen -ErrorAction SilentlyContinue).OwningProcess; if (-not $p) { Write-Host 'No MaxmaHere backend is running on port %%MAXMA_API_PORT%%.' } elseif ((Get-Process -Id $p -ErrorAction SilentlyContinue).ProcessName -eq 'bun') { Stop-Process -Id $p -Force -ErrorAction SilentlyContinue; Write-Host 'MaxmaHere backend on port %%MAXMA_API_PORT%% stopped.' } else { Write-Host 'Port %%MAXMA_API_PORT%% is held by another program; not stopping it.' }"
    echo pause
) > "%PORTABLE_DIR%\Stop MaxmaHere.bat"

REM Pre-create the data root + seed default configs for first-run UX.
REM
REM Wipe data\ unconditionally first. The portable dir is rmdir'd above, but
REM that step can fail (file lock, antivirus, a stray process holding the DB)
REM and then a stale data\ from a previous run -- or the developer's own pi
REM sessions, auth.json and dsh credentials -- would ship inside the package.
REM Never trust the directory state: data\ is user state, and a build must
REM always emit an empty one.
if exist "%PORTABLE_DIR%\data\" (
    echo [3/3] Clearing stale data directory from previous run...
    rmdir /s /q "%PORTABLE_DIR%\data"
    if exist "%PORTABLE_DIR%\data\" (
        echo [ERROR] Cannot clear %PORTABLE_DIR%\data -- a file is locked.
        echo         Refusing to ship a package that may contain local user data.
        exit /b 1
    )
)
if not exist "%PORTABLE_DIR%\data\" mkdir "%PORTABLE_DIR%\data"
set "API_DATA_DIR=%PORTABLE_DIR%\data\api\data"
if not exist "%API_DATA_DIR%" mkdir "%API_DATA_DIR%"
REM pi user extension directory. The launcher points PI_CODING_AGENT_DIR at
REM data\pi, so extensions land in data\pi\extensions -- NOT pi CLI's
REM ~/.pi/agent/extensions. Maxma deliberately keeps sessions/credentials/
REM extensions inside the package. Pre-create it so a user who installs a
REM third-party extension has a real target directory from the first launch.
REM
REM ASCII-only on purpose: see the note above about chcp 65001 desync.
if not exist "%PORTABLE_DIR%\data\pi\extensions" mkdir "%PORTABLE_DIR%\data\pi\extensions"
if exist "%PROJECT_ROOT%resources\default-config\mcp_servers.yaml" (
    if not exist "%API_DATA_DIR%\mcp_servers.yaml" copy /y "%PROJECT_ROOT%resources\default-config\mcp_servers.yaml" "%API_DATA_DIR%\mcp_servers.yaml" >nul 2>&1
)
if exist "%PROJECT_ROOT%api\data\news.yaml" (
    if not exist "%API_DATA_DIR%\news.yaml" copy /y "%PROJECT_ROOT%api\data\news.yaml" "%API_DATA_DIR%\news.yaml" >nul 2>&1
)

REM Magpie: ship the OFFICIAL upstream installer unchanged, plus the MIT notice.
REM We distribute it, we do not author it: no repack, no rename, no silent install.
REM A missing installer must NOT fail the build -- Magpie is optional, and a
REM user who already runs it needs nothing from us. The notice file is required
REM though: dropping the attribution while shipping the binary is the one thing
REM MIT does not allow.
set "MAGPIE_SRC=%PROJECT_ROOT%resources\magpie"
set "MAGPIE_OUT=%PORTABLE_DIR%\magpie"
if exist "%MAGPIE_SRC%\magpie-windows-amd64.exe" (
    echo [3/3] Bundling Magpie installer ^(third-party, MIT; xz-compressed^)...
    mkdir "%MAGPIE_OUT%" 2>nul
    REM The 113MB Go binary is 36MB after xz -9 -- the single largest item in the
    REM package. Compression takes ~60s, so cache it under resources\magpie and
    REM re-compress only when the source exe size changes (i.e. a new version).
    for %%A in ("%MAGPIE_SRC%\magpie-windows-amd64.exe") do set "MAGPIE_EXE_SIZE=%%~zA"
    set "MAGPIE_OLD_SIZE="
    if exist "%MAGPIE_SRC%\.exe-size" set /p MAGPIE_OLD_SIZE=<"%MAGPIE_SRC%\.exe-size"
    set "MAGPIE_NEED_PACK=1"
    if exist "%MAGPIE_SRC%\magpie-windows-amd64.exe.xz" if "!MAGPIE_EXE_SIZE!"=="!MAGPIE_OLD_SIZE!" set "MAGPIE_NEED_PACK=0"
    REM Delayed expansion is required here: these values are set inside this block.
    if "!MAGPIE_NEED_PACK!"=="1" (
        echo       compressing installer to .xz ^(about 60s, cached until it changes^)...
        "%PROJECT_ROOT%resources\xz\xz.exe" -9 -T0 -k -f -c "%MAGPIE_SRC%\magpie-windows-amd64.exe" > "%MAGPIE_SRC%\magpie-windows-amd64.exe.xz"
        if errorlevel 1 (
            echo [ERROR] Magpie installer compression failed.
            exit /b 1
        )
        >"%MAGPIE_SRC%\.exe-size" echo !MAGPIE_EXE_SIZE!
    )
    copy /y "%MAGPIE_SRC%\magpie-windows-amd64.exe.xz" "%MAGPIE_OUT%\magpie-windows-amd64.exe.xz" >nul
    if not exist "%MAGPIE_OUT%\magpie-windows-amd64.exe.xz" (
        echo [ERROR] Magpie installer copy failed.
        exit /b 1
    )
    REM Single-click entry: expands to data\runtime and launches it, so the user
    REM never has to know what .xz is.
    xcopy /e /i /q "%MAGPIE_SRC%\Install-Magpie.bat" "%MAGPIE_OUT%" >nul
    if not exist "%MAGPIE_OUT%\Install-Magpie.bat" (
        echo [ERROR] Magpie Install-Magpie.bat missing from portable output.
        exit /b 1
    )
    xcopy /e /i /q "%MAGPIE_SRC%\THIRD-PARTY-NOTICE.md" "%MAGPIE_OUT%" >nul
    if exist "%MAGPIE_SRC%\README.md" xcopy /e /i /q "%MAGPIE_SRC%\README.md" "%MAGPIE_OUT%" >nul
    if not exist "%MAGPIE_OUT%\THIRD-PARTY-NOTICE.md" (
        echo [ERROR] Magpie THIRD-PARTY-NOTICE.md missing from portable output.
        echo         Refusing to ship a third-party binary without its MIT notice.
        exit /b 1
    )
    if exist "%MAGPIE_SRC%\SOURCE.json" xcopy /e /i /q "%MAGPIE_SRC%\SOURCE.json" "%MAGPIE_OUT%" >nul
    echo       magpie installer bundled ^(xz^)
) else (
    echo [3/3] Magpie installer not present, skipping ^(optional^).
    echo       To bundle it: node scripts\fetch-magpie-installer.mjs
)

REM Runtime integrity manifest. Antivirus truncating/quarantining the
REM bundled runtime is the single most common "startup failure" report; the
REM launcher's precheck.ps1 compares the SHA-256 of the extracted bun.exe
REM against this list and tells the user to re-extract instead of a cryptic
REM crash. Computed here, before bun.exe gets deleted and replaced by the .xz.
set "BUN_SHA="
REM Take ONLY the hex line: certutil ends with "CertUtil: -hashfile ...", and a
REM plain "skip=1 tokens=1" loop overwrites the hash with that last line.
for /f "delims=" %%S in ('certutil -hashfile "%SERVER_DIR%\bun.exe" SHA256 ^| findstr /r /x /c:"[0-9a-f][0-9a-f]*"') do set "BUN_SHA=%%S"
REM Anything shorter than 64 hex chars is not a SHA-256: drop it.
if "!BUN_SHA:~63,1!"=="" set "BUN_SHA="
if not defined BUN_SHA (
    echo [ERROR] Failed to compute the runtime integrity manifest.
    exit /b 1
)
echo bun.exe=!BUN_SHA! > "%PORTABLE_DIR%\tools\runtime-manifest.txt"
if not exist "%PORTABLE_DIR%\tools\runtime-manifest.txt" (
    echo [ERROR] Failed to write the runtime integrity manifest.
    exit /b 1
)

REM Compress bun.exe with xz: 94MB -> ~25MB, expanded on first launch.
REM UPX is not an option (JSC has self-modifying code; packed binary segfaults).
REM tools\xz.exe + tools\liblzma-5.dll ship alongside so no external dependency is
REM needed. xz.exe is dynamically linked to liblzma-5.dll; shipping only the exe
REM passes on this dev box (MSYS2 DLL is on PATH) but fails on a clean Windows
REM machine with 0xC0000139. They must stay in the same directory.
echo [3/3] Compressing runtime (bun.exe -^> bun.exe.xz)...
if not exist "%PORTABLE_DIR%\tools" mkdir "%PORTABLE_DIR%\tools"
copy /y "%PROJECT_ROOT%resources\xz\xz.exe" "%PORTABLE_DIR%\tools\xz.exe" >nul
if errorlevel 1 (
    echo [ERROR] Failed to stage tools\xz.exe.
    exit /b 1
)
copy /y "%PROJECT_ROOT%resources\xz\liblzma-5.dll" "%PORTABLE_DIR%\tools\liblzma-5.dll" >nul
if errorlevel 1 (
    echo [ERROR] Failed to stage tools\liblzma-5.dll - xz.exe runtime dependency.
    exit /b 1
)
copy /y "%PROJECT_ROOT%resources\xz\SOURCE.json" "%PORTABLE_DIR%\tools\SOURCE.json" >nul
if not exist "%PORTABLE_DIR%\bun.exe" (
    echo [ERROR] bun.exe missing before compression.
    exit /b 1
)
"%PORTABLE_DIR%\tools\xz.exe" -9 -T0 -k -f -c "%PORTABLE_DIR%\bun.exe" > "%PORTABLE_DIR%\bun.exe.xz"
if errorlevel 1 (
    echo [ERROR] xz compression of bun.exe failed.
    exit /b 1
)
if not exist "%PORTABLE_DIR%\bun.exe.xz" (
    echo [ERROR] bun.exe.xz not produced.
    exit /b 1
)
REM The expanded binary is regenerated at first launch into data\runtime\,
REM so the 94MB original must not ship: it would defeat the compression.
del /q "%PORTABLE_DIR%\bun.exe"
if exist "%PORTABLE_DIR%\bun.exe" (
    echo [ERROR] Failed to remove uncompressed bun.exe.
    exit /b 1
)
echo       runtime compressed (bun.exe.xz)

REM Strip git placeholders from the shipped tree.
for /r "%PORTABLE_DIR%" %%F in (.gitkeep) do del "%%F" 2>nul

echo.
echo ========================================
echo   Portable build complete
echo   Output: %PORTABLE_DIR%
echo     server.js / bun.exe / node_modules\
echo     web\dist\  config\  .maxma\skills\  macros\  version.py
echo     portable.flag  data\  MaxmaHere.bat
echo ========================================

REM Post-build verification
set "VERIFY_OK=1"
for %%F in (server.js bun.exe.xz portable.flag MaxmaHere.exe MaxmaHere.png MaxmaHere.bat tools\xz.exe tools\liblzma-5.dll tools\precheck.ps1 tools\required-files.txt tools\runtime-manifest.txt README.txt) do (
    if not exist "%PORTABLE_DIR%\%%F" (
        echo [VERIFY FAIL] %%F is missing
        set "VERIFY_OK=0"
    )
)
if not exist "%PORTABLE_DIR%\node_modules\sharp" (
    echo [VERIFY FAIL] node_modules\sharp is missing
    set "VERIFY_OK=0"
)
REM Plugin stack: these packages are deliberately kept OUT of server.js
REM (see bun-backend/build-server.mjs), so a missing copy only shows up when the
REM portable app starts and the plugin fails to load. Verify the manifest and the
REM two packages whose absence is hardest to diagnose.
if not exist "%PORTABLE_DIR%\externals.json" (
    echo [VERIFY FAIL] externals.json is missing ^(plugin runtime manifest^)
    set "VERIFY_OK=0"
)
if not exist "%PORTABLE_DIR%\node_modules\dsh-codearts-auth\package.json" (
    echo [VERIFY FAIL] node_modules\dsh-codearts-auth is missing ^(plugin body^)
    set "VERIFY_OK=0"
)
if not exist "%PORTABLE_DIR%\node_modules\@deepseek-ai\dsh-llm\package.json" (
    echo [VERIFY FAIL] node_modules\@deepseek-ai\dsh-llm is missing ^(reads its own ../package.json^)
    set "VERIFY_OK=0"
)
REM Magpie notice is required whenever its binary is shipped (MIT attribution).
if exist "%PORTABLE_DIR%\magpie\magpie-windows-amd64.exe.xz" (
    if not exist "%PORTABLE_DIR%\magpie\THIRD-PARTY-NOTICE.md" (
        echo [VERIFY FAIL] magpie\THIRD-PARTY-NOTICE.md is missing
        set "VERIFY_OK=0"
    )
    if not exist "%PORTABLE_DIR%\magpie\Install-Magpie.bat" (
        echo [VERIFY FAIL] magpie\Install-Magpie.bat is missing ^(no way to unpack the xz^)
        set "VERIFY_OK=0"
    )
    if not exist "%PORTABLE_DIR%\tools\xz.exe" (
        echo [VERIFY FAIL] tools\xz.exe is missing ^(Install-Magpie.bat needs it^)
        set "VERIFY_OK=0"
    )
    if not exist "%PORTABLE_DIR%\tools\liblzma-5.dll" (
        echo [VERIFY FAIL] tools\liblzma-5.dll is missing ^(xz.exe dependency^)
        set "VERIFY_OK=0"
    )
)
if not exist "%PORTABLE_DIR%\web\dist\index.html" (
    echo [VERIFY FAIL] web\dist\index.html is missing
    set "VERIFY_OK=0"
)
if not exist "%PORTABLE_DIR%\version.py" (
    echo [VERIFY FAIL] version.py is missing
    set "VERIFY_OK=0"
)
if not "%VERIFY_OK%"=="1" (
    echo [ERROR] Post-build verification failed. Portable layout is incomplete.
    exit /b 1
)
echo [VERIFY] All critical files present. Portable layout is complete.
endlocal & exit /b 0
