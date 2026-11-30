#!/bin/sh
# Builds the Artboard Host image and (re)starts the container with Podman.
#
#   cp deploy/artboard.env.example deploy/artboard.env   # once, then edit
#   deploy/podman.sh            # build and start
#   deploy/podman.sh build      # build only
#   deploy/podman.sh run        # start an image that is already present
#
# Data (SQLite database and uploaded prototypes) lives in the "artboard-data" volume.
# Back it up with: podman volume export artboard-data > artboard-data.tar
set -eu

cd "$(dirname "$0")/.."

ENV_FILE=deploy/artboard.env
if [ ! -f "$ENV_FILE" ]; then
  echo "Missing $ENV_FILE. Copy deploy/artboard.env.example and edit it." >&2
  exit 1
fi

IMAGE=${IMAGE:-artboard-host:latest}
NAME=${NAME:-artboard-host}
VOLUME=${VOLUME:-artboard-data}
BIND=$(sed -n 's/^BIND=//p' "$ENV_FILE")
BIND=${BIND:-127.0.0.1:3870}
ACTION=${1:-all}

build() {
  podman build -f Containerfile -t "$IMAGE" .
}

run() {
  podman rm -f "$NAME" >/dev/null 2>&1 || true
  podman run -d \
    --name "$NAME" \
    --restart=always \
    --env-file "$ENV_FILE" \
    --cap-drop=ALL \
    --security-opt=no-new-privileges \
    --memory=512m \
    --pids-limit=256 \
    -v "$VOLUME:/data" \
    -p "$BIND:8080" \
    "$IMAGE"
  echo "Artboard Host is running on $BIND"
}

case "$ACTION" in
  build) build ;;
  run) run ;;
  all) build && run ;;
  *) echo "Usage: $0 [build|run]" >&2; exit 1 ;;
esac
