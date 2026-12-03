#!/bin/bash
# VipVideo macOS 打包脚本（双击运行）
# 依次构建 Apple 芯片 (arm64) 与 Intel (x64)，各自输出独立 zip，分目录存放
# 兼容 zsh 直接执行：不使用未匹配即报错的通配符

cd "$(dirname "$0")" || exit 1

# zsh 下关闭 no-match 报错，bash 下此判断不会执行
if [ -n "$ZSH_VERSION" ]; then setopt NULL_GLOB 2>/dev/null || true; fi

mkdir -p dist
LOG="dist/build-mac.log"
: > "$LOG"
exec > >(tee -a "$LOG") 2>&1

failed=0

echo "=========================================="
echo " VipVideo macOS 打包"
echo " 顺序: [1/2] Apple 芯片 arm64 → [2/2] Intel x64"
echo " 产物: dist/packages/mac-arm64/ 与 dist/packages/mac-x64/"
echo " 日志: $LOG"
echo "=========================================="

if ! command -v node >/dev/null 2>&1; then
  echo "[错误] 未找到 node，请先安装 Node.js: https://nodejs.org"
  read -n 1 -s -r -p "按任意键关闭..."
  exit 1
fi
if ! command -v yarn >/dev/null 2>&1; then
  echo "[错误] 未找到 yarn，请先安装: npm install -g yarn"
  read -n 1 -s -r -p "按任意键关闭..."
  exit 1
fi

echo "node: $(node -v)   yarn: $(yarn -v)"
echo "未使用的语言资源会由 afterPack.js 在签名前自动裁剪（仅保留简体中文）"

if [ ! -d "node_modules/electron" ] || [ ! -d "node_modules/electron-builder" ]; then
  echo "安装依赖..."
  yarn install || { echo "[错误] 依赖安装失败"; read -n 1 -s -r -p "按任意键关闭..."; exit 1; }
fi

# 清理旧的 mac 产物（保留其它平台产物）
rm -rf dist/mac dist/mac-arm64 dist/mac-universal
rm -rf dist/packages/mac-arm64 dist/packages/mac-x64
find dist -maxdepth 1 -type f \( -name '*.zip' -o -name '*.zip.blockmap' \) -delete

move_arch_artifacts() {
  local arch="$1"
  local target_dir="dist/packages/mac-$arch"
  local moved=0
  local f base

  mkdir -p "$target_dir"
  while IFS= read -r f; do
    [ -n "$f" ] || continue
    base=$(basename "$f")
    case "$arch" in
      arm64)
        case "$base" in *arm64*) ;; *) continue ;; esac
        ;;
      x64)
        case "$base" in *arm64*) continue ;; esac
        ;;
    esac
    echo "  归档: $f → $target_dir/" >&2
    mv "$f" "$target_dir/"
    moved=$((moved + 1))
  done < <(find dist -maxdepth 1 -type f \( -name '*.zip' -o -name '*.zip.blockmap' \) -print)

  echo "$moved"
}

build_arch() {
  local arch="$1"
  local label="$2"
  local target_dir="dist/packages/mac-$arch"

  echo ""
  echo "=========================================="
  echo " $label"
  echo "=========================================="

  rm -rf dist/mac dist/mac-arm64 dist/mac-universal

  if ! npx electron-builder --mac "--$arch" --publish never; then
    echo "[错误] $arch 打包失败"
    failed=1
    return
  fi

  echo "[$arch] 构建命令已返回，开始查找 zip 产物..."
  find dist -maxdepth 1 -type f \( -name '*.zip' -o -name '*.zip.blockmap' \) -print

  local moved
  moved=$(move_arch_artifacts "$arch")
  if [ "$moved" -eq 0 ]; then
    echo "[错误] $arch 未找到 zip 产物"
    failed=1
    return
  fi

  echo "[完成] $arch 产物已放入 $target_dir/"
  ls -lh "$target_dir"
}

build_arch arm64 "[1/2] 打包 Apple 芯片 (arm64)"
build_arch x64 "[2/2] 打包 Intel (x64)"

echo ""
echo "=========================================="
echo " 产物列表"
echo "=========================================="
echo "[Apple 芯片] dist/packages/mac-arm64/:"
ls -lh dist/packages/mac-arm64/*.zip 2>/dev/null || echo "  （无）"
echo "[Intel] dist/packages/mac-x64/:"
ls -lh dist/packages/mac-x64/*.zip 2>/dev/null || echo "  （无）"

if [ "$failed" -ne 0 ]; then
  echo ""
  echo "[警告] 有架构打包失败，请查看日志 $LOG"
fi

echo ""
echo "已打开 dist 目录"
open dist

read -n 1 -s -r -p "按任意键关闭..."
echo ""
