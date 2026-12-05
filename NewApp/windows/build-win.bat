@echo off
chcp 65001 >nul
setlocal

REM Windows 原生壳构建：dotnet publish（框架依赖，不打包 .NET 运行时）
REM 用法:
REM   build-win.bat          构建 x86(32位) + x64(64位)
REM   build-win.bat x86      仅 32 位
REM   build-win.bat x64      仅 64 位

set ROOT=%~dp0..
set PROJ=%ROOT%\windows\VipVideo\VipVideo.csproj
set OUT=%ROOT%\dist
set TARGET=%1
if "%TARGET%"=="" set TARGET=all

where dotnet >nul 2>nul
if errorlevel 1 (
  echo 错误：未找到 dotnet，请先安装 .NET 8 SDK
  exit /b 1
)

echo dotnet 版本:
dotnet --version

if "%TARGET%"=="all" if exist "%OUT%\win-x86" rmdir /s /q "%OUT%\win-x86"
if "%TARGET%"=="x86" if exist "%OUT%\win-x86" rmdir /s /q "%OUT%\win-x86"
if "%TARGET%"=="all" if exist "%OUT%\win-x64" rmdir /s /q "%OUT%\win-x64"
if "%TARGET%"=="x64" if exist "%OUT%\win-x64" rmdir /s /q "%OUT%\win-x64"

if "%TARGET%"=="all" goto build_x86
if "%TARGET%"=="x86" goto build_x86
goto build_x64

:build_x86
echo [1/2] 构建 win-x86 (32位)
dotnet publish "%PROJ%" -c Release -r win-x86 --self-contained false -o "%OUT%\win-x86"
if "%TARGET%"=="x86" goto done

:build_x64
echo [2/2] 构建 win-x64 (64位)
dotnet publish "%PROJ%" -c Release -r win-x64 --self-contained false -o "%OUT%\win-x64"

:done
echo.
echo === 完成 ===
echo 32位: %OUT%\win-x86\VipVideo.exe
echo 64位: %OUT%\win-x64\VipVideo.exe
