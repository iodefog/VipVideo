#!/usr/bin/env bash
set -euo pipefail

# 从 Electron 版导入用户数据到原生版
# Electron 用户数据目录:
#   macOS:   ~/Library/Application Support/VipVideo
#   Windows: %APPDATA%/VipVideo
# 原生版目录:
#   macOS:   ~/Library/Application Support/VipVideo
#   Windows: %APPDATA%/VipVideo
# 两边目录名一致，因此脚本主要做"存在性检查 + 备份提示"。

OS="$(uname -s)"
case "$OS" in
  Darwin) DEST="$HOME/Library/Application Support/VipVideo" ;;
  MINGW*|MSYS*|CYGWIN*) DEST="${APPDATA}/VipVideo" ;;
  *) echo "仅支持 macOS/Windows，当前: $OS"; exit 1 ;;
esac

echo "原生版用户数据目录: $DEST"
mkdir -p "$DEST"

for f in vlist.json history.json; do
  if [ -f "$DEST/$f" ]; then
    echo "[跳过] $f 已存在（原生版首次启动会自动从内置默认配置初始化）"
  else
    echo "[提示] $f 不存在，原生版会在首次启动时自动创建"
  fi
done

echo ""
echo "说明："
echo "1. Electron 版和原生版使用相同的用户数据目录名 VipVideo，"
echo "   若旧数据已在其中，原生版启动时会自动复用（含配置增量合并与历史）。"
echo "2. 若你改过 Electron 的用户数据目录，请手动把 vlist.json / history.json"
echo "   复制到上面的目录。"
echo "3. 原生版不会修改旧文件结构，字段完全兼容。"
