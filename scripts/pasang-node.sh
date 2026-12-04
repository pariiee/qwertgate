#!/usr/bin/env bash
# scripts/pasang-node.sh — pasang satu VPS sebagai node bot (tanpa DB, tanpa UI).
#
# Pakai (dari folder repo yang sudah di-clone di VPS node):
#   bash scripts/pasang-node.sh --id vps2 --kunci '<NODE_KEY>' --hub https://botgenk.biz.id
#
# Dapat NODE_KEY dari panel: Admin → Node → tombol "Perintah".
set -euo pipefail

ID=""; KUNCI=""; HUB=""; PORT="${NODE_PORT:-3101}"; NAMA=""
while [ $# -gt 0 ]; do
  case "$1" in
    --id)    ID="${2:-}"; shift 2 ;;
    --kunci) KUNCI="${2:-}"; shift 2 ;;
    --hub)   HUB="${2:-}"; shift 2 ;;
    --port)  PORT="${2:-}"; shift 2 ;;
    --nama)  NAMA="${2:-}"; shift 2 ;;
    -h|--help)
      sed -n '2,9p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "argumen tidak dikenal: $1" >&2; exit 1 ;;
  esac
done

[ -n "$ID" ]    || { echo "wajib: --id <id-node>" >&2; exit 1; }
[ -n "$KUNCI" ] || { echo "wajib: --kunci '<NODE_KEY>'" >&2; exit 1; }
[ -n "$HUB" ]   || { echo "wajib: --hub https://panel-anda" >&2; exit 1; }
[ -f package.json ] || { echo "jalankan dari folder repo (package.json tidak ada)" >&2; exit 1; }
command -v node >/dev/null 2>&1 || { echo "node belum terpasang di VPS ini" >&2; exit 1; }
command -v pm2  >/dev/null 2>&1 || NPM_PM2=1

NAMA="${NAMA:-node-$ID}"

echo "[1/4] menyiapkan environment node $ID"
umask 077
cat > ".env.node-$ID" <<EOF
# Digenerate scripts/pasang-node.sh — jangan di-commit.
MULTI_NODE=1
PERAN=node
NODE_ID=$ID
NODE_PORT=$PORT
HUB_URL=$HUB
NODE_KEY=$KUNCI
EOF

export MULTI_NODE=1 PERAN=node NODE_ID="$ID" NODE_PORT="$PORT" HUB_URL="$HUB" NODE_KEY="$KUNCI"

echo "[2/4] npm install"
if [ -f package-lock.json ]; then npm install --omit=dev --no-audit --no-fund; else npm install --omit=dev --no-audit --no-fund; fi

echo "[3/4] daftar ke pm2"
if [ "${NPM_PM2:-0}" = "1" ]; then npm install -g pm2 >/dev/null 2>&1 || true; fi
pm2 delete "$NAMA" >/dev/null 2>&1 || true
pm2 start node/main.js --name "$NAMA" --time --update-env
pm2 save >/dev/null 2>&1 || true

echo "[4/4] selesai. Cek log:"
echo "  pm2 logs $NAMA --lines 30"
echo "  → harus muncul baris 'SIAP id=$ID' dan 'tersambung' ke $HUB"
echo
echo "Kalau node di-reboot, pastikan pm2 ikut naik: pm2 startup  (lalu jalankan perintah yang dicetak)"
