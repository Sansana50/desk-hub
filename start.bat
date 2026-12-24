@echo off
chcp 65001 >nul
title Desk Hub - Windows Dashboard
cd /d "%~dp0"

set "NODE_BIN="
if exist "%ProgramFiles%\nodejs\node.exe" set "NODE_BIN=%ProgramFiles%\nodejs\node.exe"
if "%NODE_BIN%"=="" (
  where node >nul 2>nul
  if not errorlevel 1 set "NODE_BIN=node"
)

if "%NODE_BIN%"=="" (
  echo [ERROR] Node.js not found. Please install Node.js 22.5+ from https://nodejs.org/
  echo [错误] 未检测到 Node.js，请先安装 Node.js 22.5+ 后再启动。
  pause
  exit /b 1
)

"%NODE_BIN%" "%~dp0server.js"
if errorlevel 1 (
  echo.
  echo [DeskHub] Server exited with an error. Check the log above.
  pause
)
