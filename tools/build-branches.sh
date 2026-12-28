#!/usr/bin/env bash
# build-branches.sh — 按 git 分支构建目遇手环 rpk
#
# 六分支模型（对齐电子书 yeyu-band）：
#   band/o66/n67/p67/rw/o62 各分支自带该设备的 manifest(designWidth/minPlatformVersion)
#   与固定 px 坐标页面，零 @media，由框架按 designWidth 自动缩放。
#   构建直接取分支源码，不做二次 patch。
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
AIOT="$ROOT/../tools/node_modules/.bin/aiot"
OUT="${3:-$ROOT/dist-branches}"
VER="${2:-$(date +%y.%m.%d)}"
mkdir -p "$OUT"
BRANCHES="${1:-band o66 n67 p67 rw o62}"
for b in $BRANCHES; do
  echo "=== 构建分支 $b ==="
  TMP="$(mktemp -d /tmp/ocula_br_${b}_XXXX)"
  git -C "$ROOT" archive "$b" | tar -x -C "$TMP"
  cp -r "$ROOT/sign" "$TMP/" 2>/dev/null || true
  cp "$ROOT/quickapp.config.js" "$ROOT/package.json" "$TMP/"
  ln -s "$ROOT/../tools/node_modules" "$TMP/node_modules"
  (cd "$TMP" && "$AIOT" release --enable-jsc > "$TMP/build.log" 2>&1) || {
    echo "构建失败 $b:"; tail -30 "$TMP/build.log"; exit 1;
  }
  RPK="$(find "$TMP" -path '*/dist/*.rpk' | head -1)"
  cp "$RPK" "$OUT/Ocula-$VER-$b.rpk"
  echo "  ✓ $OUT/Ocula-$VER-$b.rpk ($(du -h "$OUT/Ocula-$VER-$b.rpk" | cut -f1))"
  rm -rf "$TMP"
done
echo "完成: $(ls "$OUT"/*.rpk | wc -l) 个分支"
