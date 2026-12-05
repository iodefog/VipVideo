#!/usr/bin/env bash
set -euo pipefail

# 在 macOS / Linux 上交叉编译 Windows 32位与64位版本
# 依赖：.NET 8 SDK（https://dotnet.microsoft.com/download/dotnet/8.0）
# 说明：框架依赖发布（--self-contained false）不需要 Windows 本机工具链，
#       可在 Mac 上直接交叉编译；目标机器只需装 .NET 8 运行时 + Edge（WebView2）。
#
# 用法:
#   ./build-win.sh              # 同时构建 x86(32位) 与 x64(64位)
#   ./build-win.sh x86          # 仅 32 位
#   ./build-win.sh x64          # 仅 64 位

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PROJ="$ROOT/windows/VipVideo/VipVideo.csproj"
OUT="$ROOT/dist"

TARGET="${1:-all}"
case "$TARGET" in
  all|x86|x64) ;;
  *) echo "未知架构: $TARGET（可选 all/x86/x64）"; exit 1 ;;
esac

# 定位 dotnet：优先 PATH，其次 ~/.dotnet（dotnet-install.sh 默认安装位置）
DOTNET_BIN=""
if command -v dotnet >/dev/null 2>&1; then
  DOTNET_BIN="$(command -v dotnet)"
elif [ -x "$HOME/.dotnet/dotnet" ]; then
  DOTNET_BIN="$HOME/.dotnet/dotnet"
  export DOTNET_ROOT="$HOME/.dotnet"
  export PATH="$HOME/.dotnet:$PATH"
else
  echo "错误：未找到 dotnet，请先安装 .NET 8 SDK"
  echo "  macOS: /tmp/dotnet-install.sh --channel 8.0 --install-dir ~/.dotnet"
  echo "  或:    https://dotnet.microsoft.com/download/dotnet/8.0"
  exit 1
fi

echo "dotnet 版本: $("$DOTNET_BIN" --version)"

build_arch() {
  local rid="$1"
  local dir="$OUT/win-${rid#win-}"
  echo "--- 构建 ${rid} ---"
  rm -rf "$dir"
  "$DOTNET_BIN" publish "$PROJ" \
    -c Release \
    -r "$rid" \
    --self-contained false \
    -p:PublishSingleFile=false \
    -o "$dir"
  echo "产物: $dir/VipVideo.exe"
}

if [ "$TARGET" = "all" ] || [ "$TARGET" = "x86" ]; then
  build_arch win-x86
fi
if [ "$TARGET" = "all" ] || [ "$TARGET" = "x64" ]; then
  build_arch win-x64
fi

echo ""
echo "=== 完成 ==="
echo "Windows 32位: $OUT/win-x86/VipVideo.exe"
echo "Windows 64位: $OUT/win-x64/VipVideo.exe"
echo "体积: $(du -sh "$OUT"/win-x86 "$OUT"/win-x64 2>/dev/null | tr '\n' ' ')"
