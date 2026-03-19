@echo off
:: 移除 MyRoute 開機自動啟動

net session >nul 2>&1
if %errorlevel% neq 0 (
    echo 請以系統管理員身分執行此批次檔！
    pause
    exit /b 1
)

schtasks /delete /tn "MyRoute" /f

if %errorlevel% equ 0 (
    echo.
    echo [成功] 已移除 MyRoute 開機自動啟動
) else (
    echo.
    echo [失敗] 找不到排程工作或無法移除
)

pause
