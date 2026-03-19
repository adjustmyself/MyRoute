@echo off
:: 安裝 MyRoute 為開機自動啟動的排程工作（需要以系統管理員身分執行）

net session >nul 2>&1
if %errorlevel% neq 0 (
    echo 請以系統管理員身分執行此批次檔！
    echo 右鍵 -^> 以系統管理員身分執行
    pause
    exit /b 1
)

:: 移除舊的排程（如果存在）
schtasks /delete /tn "MyRoute" /f >nul 2>&1

:: 建立排程工作：開機時以最高權限執行
schtasks /create /tn "MyRoute" /tr "node \"%~dp0server.js\"" /sc onlogon /rl highest /f

if %errorlevel% equ 0 (
    echo.
    echo [成功] MyRoute 已設定為開機自動啟動
    echo 排程名稱: MyRoute
    echo 觸發條件: 使用者登入時
    echo 權限等級: 最高（系統管理員）
    echo.
    echo 如需移除，請執行 uninstall-task.bat
) else (
    echo.
    echo [失敗] 無法建立排程工作
)

pause
