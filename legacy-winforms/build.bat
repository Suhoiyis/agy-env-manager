@echo off
chcp 65001 >nul
setlocal

set "CSC=C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if not exist "%CSC%" set "CSC=C:\Windows\Microsoft.NET\Framework\v4.0.30319\csc.exe"
if not exist "%CSC%" (
    echo [ERROR] Built-in .NET Framework 4.x csc.exe not found.
    if /i not "%~1"=="--nopause" pause
    exit /b 1
)

echo Compiling AgyEnvManager.exe ...
"%CSC%" /nologo /target:winexe /optimize+ ^
    /out:"%~dp0AgyEnvManager.exe" ^
    /r:System.dll ^
    /r:System.Core.dll ^
    /r:System.Drawing.dll ^
    /r:System.Windows.Forms.dll ^
    /r:System.Management.dll ^
    /r:System.Web.Extensions.dll ^
    "%~dp0src\Program.cs"

if errorlevel 1 (
    echo.
    echo [FAILED] Compilation failed. Check errors above.
    if /i not "%~1"=="--nopause" pause
    exit /b 1
)

echo.
echo [OK] Built: %~dp0AgyEnvManager.exe
if /i not "%~1"=="--nopause" pause
