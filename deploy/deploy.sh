#!/usr/bin/env bash
# Envia os arquivos estáticos para o servidor.  Uso: deploy/deploy.sh usuario@host
set -euo pipefail
HOST="${1:?uso: deploy/deploy.sh usuario@host}"
DIR="$(cd "$(dirname "$0")/.." && pwd)"
rsync -avz --include='index.html' --include='style.css' --include='app.js' --exclude='*' "$DIR/" "$HOST:/var/www/juniper-financial/"
echo "Enviado. Abra o site e recarregue (Ctrl+Shift+R)."
