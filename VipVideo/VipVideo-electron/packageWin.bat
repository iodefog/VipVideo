@echo off
chcp 65001 >nul
cd /d "%~dp0"

echo ==========================================
echo  VipVideo Windows 打包（Windows 本机运行）
echo  产出 2 个独立架构包，分目录存放：
echo    dist\win-x64\   64 位
echo    dist\win-ia32\  32 位（Electron 43.7.5）
echo  格式: NSIS 安装包 + Portable 便携版
echo ==========================================

where node >nul 2>nul
if errorlevel 1 (
  echo [错误] 未找到 node，请先安装 Node.js: https://nodejs.org
  pause
  exit /b 1
)

where yarn >nul 2>nul
if errorlevel 1 (
  echo [错误] 未找到 yarn，请先安装: npm install -g yarn
  pause
  exit /b 1
)

REM 国内网络加速：从 npmmirror 下载 Electron，避免 github 超时
set ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/
set CSC_IDENTITY_AUTO_DISCOVERY=false

if not exist "node_modules\electron-builder" (
  echo 安装依赖...
  call yarn install
  if errorlevel 1 (
    echo [错误] 依赖安装失败
    pause
    exit /b 1
  )
)

if exist "dist\win-x64" rmdir /s /q "dist\win-x64"
if exist "dist\win-ia32" rmdir /s /q "dist\win-ia32"
if exist "dist\win-unpacked" rmdir /s /q "dist\win-unpacked"
if exist "dist\win-ia32-unpacked" rmdir /s /q "dist\win-ia32-unpacked"
del /q "dist\*.exe" 2>nul
del /q "dist\*.exe.blockmap" 2>nul

echo.
echo [1/2] 打包 64 位 (x64)...
call npx electron-builder --win --x64 --publish never
if errorlevel 1 (
  echo [错误] 64 位打包失败
  pause
  exit /b 1
)
if not exist "dist\win-x64" mkdir "dist\win-x64"
for %%f in ("dist\*.exe" "dist\*.exe.blockmap") do move /y "%%f" "dist\win-x64\" >nul

echo.
echo [2/2] 打包 32 位 (ia32)，使用 Electron 43.7.5...
call npx electron-builder --win --ia32 --config.electronVersion=43.7.5 --publish never
if errorlevel 1 (
  echo [警告] 32 位打包失败，64 位产物不受影响
) else (
  if not exist "dist\win-ia32" mkdir "dist\win-ia32"
  for %%f in ("dist\*.exe" "dist\*.exe.blockmap") do move /y "%%f" "dist\win-ia32\" >nul
)

echo.
echo 产物列表:
echo [64位] dist\win-x64\
dir /b "dist\win-x64\*.exe" 2>nul
echo [32位] dist\win-ia32\
dir /b "dist\win-ia32\*.exe" 2>nul
echo.
echo 已打开 dist 目录
start "" dist

pause
