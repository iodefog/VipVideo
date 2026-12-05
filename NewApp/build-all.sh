#!/usr/bin/env bash
set -euo pipefail

# 统一构建脚本：逐个编译各平台/架构，产出对应的 .app/.exe 与 .zip 包
#
# 产物布局：
#   NewApp/dist/build/mac-universal/VipVideo.app   +  dist/packages/VipVideo-<ver>-mac-universal.zip
#   NewApp/dist/build/mac-arm64/VipVideo.app       +  dist/packages/VipVideo-<ver>-mac-arm64.zip
#   NewApp/dist/build/mac-x86_64/VipVideo.app      +  dist/packages/VipVideo-<ver>-mac-x86_64.zip
#   NewApp/dist/build/win-x86/VipVideo.exe         +  dist/packages/VipVideo-<ver>-win-x86.zip
#   NewApp/dist/build/win-x64/VipVideo.exe         +  dist/packages/VipVideo-<ver>-win-x64.zip
#
# 用法：
#   ./build-all.sh              # 全部（mac 三架构 + win 两架构）
#   ./build-all.sh mac          # 仅 macOS
#   ./build-all.sh win          # 仅 Windows

ROOT="$(cd "$(dirname "$0")" && pwd)"
DIST="$ROOT/dist"
PKGS="$DIST/packages"
BUILD="$DIST/build"
MAC_SRC="$ROOT/macos"
WIN_SRC="$ROOT/windows"

TARGET="${1:-all}"
case "$TARGET" in
  all|mac|win) ;;
  *) echo "未知参数: $TARGET（可选 all/mac/win）"; exit 1 ;;
esac

# 从 Info.plist 读取版本号
VERSION="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$MAC_SRC/VipVideo/Info.plist" 2>/dev/null | tr -d '\r' || true)"
[ -n "$VERSION" ] || VERSION="1.1.9"

mkdir -p "$PKGS" "$BUILD"

echo "=========================================="
echo " VipVideo $VERSION 构建与打包"
echo "=========================================="

# ---------- macOS ----------
pack_mac() {
  local arch="$1"
  local work="$BUILD/mac-$arch"
  local zip="$PKGS/VipVideo-${VERSION}-mac-${arch}.zip"

  echo ""
  echo ">>> 编译 macOS $arch ..."
  (cd "$MAC_SRC" && ./build-mac.sh "$arch" >/dev/null)

  rm -rf "$work"
  mkdir -p "$work"
  cp -R "$DIST/VipVideo.app" "$work/VipVideo.app"
  # 对副本重新签名并清除隔离属性，确保 zip 解压后仍可用
  codesign --force --deep --sign - "$work/VipVideo.app" 2>/dev/null || true
  xattr -cr "$work/VipVideo.app" 2>/dev/null || true

  rm -f "$zip"
  # 清理资源分支/扩展属性/ACL，生成干净的 zip（无 __MACOSX 与 ._ 文件）
  ditto -c -k --norsrc --noextattr --noacl --keepParent "$work/VipVideo.app" "$zip"

  echo "    app: $(du -sh "$work/VipVideo.app" | cut -f1)  ($(lipo -archs "$work/VipVideo.app/Contents/MacOS/VipVideo"))"
  echo "    zip: $zip  ($(du -sh "$zip" | cut -f1))"
}

# ---------- Windows ----------
pack_win() {
  local arch="$1"
  local src="$DIST/win-$arch"
  local work="$BUILD/win-$arch"
  local zip="$PKGS/VipVideo-${VERSION}-win-${arch}.zip"

  echo ""
  echo ">>> 编译 Windows $arch ..."
  (cd "$WIN_SRC" && ./build-win.sh "$arch" >/dev/null)

  rm -rf "$work"
  mkdir -p "$work"
  cp -R "$src/." "$work/"

  rm -f "$zip"
  # 排除第三方 XML 文档，减小分发体积
  (cd "$work" && zip -q -r "$zip" . -x "*.xml")

  echo "    exe: $work/VipVideo.exe"
  echo "    zip: $zip  ($(du -sh "$zip" | cut -f1))"
}

if [ "$TARGET" = "all" ] || [ "$TARGET" = "mac" ]; then
  echo ""
  echo "=== macOS (Intel + Apple 芯片) ==="
  # universal 放最后，确保 dist/VipVideo.app 保留为可直接在当前机器运行的通用版本
  for arch in x86_64 arm64 universal; do
    pack_mac "$arch"
  done
fi

if [ "$TARGET" = "all" ] || [ "$TARGET" = "win" ]; then
  echo ""
  echo "=== Windows (32位 + 64位) ==="
  if command -v dotnet >/dev/null 2>&1 || [ -x "$HOME/.dotnet/dotnet" ]; then
    for arch in x86 x64; do
      pack_win "$arch"
    done
  else
    echo "    [跳过] 本机未安装 dotnet，无法交叉编译 Windows。"
    echo "    安装: curl -fsSL https://dot.net/v1/dotnet-install.sh | bash -s -- --channel 8.0 --install-dir ~/.dotnet"
    echo "    然后重新运行：./build-all.sh win"
  fi
fi

echo ""
echo "=========================================="
echo " 完成，所有 zip 包："
echo "=========================================="
ls -lh "$PKGS"/*.zip 2>/dev/null || echo "（无 zip 产物）"
