@echo off
:: 檢查是否以系統管理員身份執行
net session >nul 2>&1
if %errorlevel% neq 0 (
    echo 需要系統管理員權限，正在重新以管理員身份執行...
    powershell -Command "Start-Process '%~f0' -Verb RunAs"
    exit /b
)

cd /d %~dp0
echo 啟動 MyRoute...
node server.js
pause
