#!/usr/bin/env bash
set -euo pipefail

# macOS 原生壳构建：源码 + Web 资源 -> dist/VipVideo.app
# 默认构建 Universal 通用二进制（同时支持 Intel x86_64 与 Apple Silicon arm64）
# 用法:
#   ./build-mac.sh                 # universal（arm64 + x86_64）
#   ./build-mac.sh universal       # 同上
#   ./build-mac.sh arm64           # 仅 Apple 芯片
#   ./build-mac.sh x86_64          # 仅 Intel 芯片

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SRC="$ROOT/macos/VipVideo"
OUT="$ROOT/dist"
APP="$OUT/VipVideo.app"
CONTENTS="$APP/Contents"
MACOS="$CONTENTS/MacOS"
RESOURCES="$CONTENTS/Resources"

ARCH="${1:-universal}"
DEPLOY_TARGET="macos11.0"

case "$ARCH" in
  universal|arm64|x86_64) ;;
  *) echo "未知架构: $ARCH（可选 universal/arm64/x86_64）"; exit 1 ;;
esac

echo "[1/6] 清理旧产物"
rm -rf "$APP" "$OUT/.build-mac"
mkdir -p "$MACOS" "$RESOURCES" "$OUT/.build-mac"

# 编译单个架构的 Swift 二进制
compile_arch() {
  local arch="$1"
  local output="$2"
  swiftc \
    -O \
    -target "${arch}-apple-${DEPLOY_TARGET}" \
    -framework AppKit \
    -framework WebKit \
    -framework Foundation \
    "$SRC"/*.swift \
    -o "$output"
}

echo "[2/6] 编译 Swift 源码 ($ARCH)"
if [ "$ARCH" = "universal" ]; then
  compile_arch arm64   "$OUT/.build-mac/VipVideo-arm64"
  compile_arch x86_64  "$OUT/.build-mac/VipVideo-x86_64"
  echo "      合并通用二进制..."
  lipo -create \
    "$OUT/.build-mac/VipVideo-arm64" \
    "$OUT/.build-mac/VipVideo-x86_64" \
    -output "$MACOS/VipVideo"
else
  compile_arch "$ARCH" "$MACOS/VipVideo"
fi
echo "      架构: $(lipo -archs "$MACOS/VipVideo")"

echo "[3/6] 写入 Info.plist"
cp "$SRC/Info.plist" "$CONTENTS/Info.plist"

echo "[4/6] 复制 Web 资源与图标"
cp -R "$ROOT/web" "$RESOURCES/web"
cp "$ROOT/shared/vlist.json" "$RESOURCES/web/vlist.json"
cp "$ROOT/shared/icons/icon.icns" "$RESOURCES/icon.icns"          # App 图标（Info.plist 引用）
cp "$ROOT/shared/icons/iconStatus@2x.png" "$RESOURCES/iconStatus@2x.png"  # 托盘图标

echo "[5/6] 签名与清理隔离属性"
# ad-hoc 签名：消除"已损坏或不完整"提示（Gatekeeper 仍会提示身份不明，需右键打开）
codesign --force --deep --sign - "$APP" 2>/dev/null || echo "      [警告] ad-hoc 签名失败"
# 清除下载/传输带来的隔离属性
xattr -cr "$APP" 2>/dev/null || true

echo "[6/6] 清理中间产物"
rm -rf "$OUT/.build-mac"

echo "[7/7] 完成"
echo "产物: $APP"
echo "体积: $(du -sh "$APP" | cut -f1)"
echo "签名: $(codesign -dv "$APP" 2>&1 | grep -E 'Signature|flags' | head -1)"
