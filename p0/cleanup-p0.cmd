@echo off
chcp 65001 >nul
if exist "D:\AGY-Profiles\_P0-Test" (
    echo Removing D:\AGY-Profiles\_P0-Test ...
    rmdir /s /q "D:\AGY-Profiles\_P0-Test"
    if exist "D:\AGY-Profiles\_P0-Test" (
        echo Failed: please close the _P0-Test Antigravity window first.
    ) else (
        echo Done.
    )
) else (
    echo Nothing to clean up: D:\AGY-Profiles\_P0-Test does not exist.
)
echo.
pause
