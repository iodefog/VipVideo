#!/bin/bash
# VipVideo 精简打包（安全版）
# 语言资源裁剪已由 afterPack.js 在代码签名之前完成，
# 不再在打包后直接修改 .app，避免破坏代码签名。

cd "$(dirname "$0")" || exit 1

echo "清理之前的构建文件..."
rm -rf dist

echo "开始构建应用..."
if [[ "$OSTYPE" == "darwin"* ]]; then
  echo "在 macOS 上依次构建 arm64 + x64..."
  for arch in arm64 x64; do
    rm -rf dist/mac dist/mac-arm64 dist/mac-universal
    npx electron-builder --mac "--$arch" --publish never || exit 1
    mkdir -p "dist/packages/mac-$arch"
    while IFS= read -r f; do
      [ -n "$f" ] || continue
      base=$(basename "$f")
      case "$arch" in
        arm64) case "$base" in *arm64*) ;; *) continue ;; esac ;;
        x64) case "$base" in *arm64*) continue ;; esac ;;
      esac
      mv "$f" "dist/packages/mac-$arch/"
    done < <(find dist -maxdepth 1 -type f \( -name '*.zip' -o -name '*.zip.blockmap' \) -print)
  done
elif [[ "$OSTYPE" == "msys" ]] || [[ "$OSTYPE" == "win32" ]]; then
  echo "在 Windows 上构建 x64..."
  npx electron-builder --win --x64 --publish never
else
  echo "在 Linux 上构建 x64..."
  npx electron-builder --linux --x64 --publish never
fi

status=$?
if [ $status -ne 0 ]; then
  echo "[错误] 构建失败"
  exit $status
fi

echo "构建完成，产物位于 dist/ 目录中"
ls -lh dist
