#!/bin/sh
# Backs up Artboard Host: a consistent copy of the SQLite database plus all uploaded files,
# as one .tar.gz per day. Keeps KEEP_DAYS (default 14) days. Run daily, e.g. with deploy/systemd/.
#
# Restore: podman volume rm artboard-data && podman volume create artboard-data \
#          && gunzip -c artboard-YYYY-MM-DD.tar.gz | podman volume import artboard-data - \
#          && podman run --rm -v artboard-data:/data docker.io/library/alpine mv /data/backup.db /data/app.db
set -eu
DEST=${BACKUP_DIR:-$HOME/backups/artboard}
KEEP_DAYS=${KEEP_DAYS:-14}
NAME=${NAME:-artboard-host}
VOLUME=${VOLUME:-artboard-data}

mkdir -p "$DEST"
podman exec "$NAME" sh -c "rm -f /data/backup.db && node -e \"new (require('node:sqlite').DatabaseSync)('/data/app.db').exec(\\\"VACUUM INTO '/data/backup.db'\\\")\""
podman volume export "$VOLUME" | gzip > "$DEST/artboard-$(date +%F).tar.gz"
podman exec "$NAME" rm -f /data/backup.db
find "$DEST" -name 'artboard-*.tar.gz' -mtime +"$KEEP_DAYS" -delete
echo "Backup written to $DEST/artboard-$(date +%F).tar.gz"
