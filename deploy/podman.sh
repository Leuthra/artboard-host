#!/bin/sh
# Builds the Artboard Host image and (re)starts the containers with Podman.
#
#   cp deploy/artboard.env.example deploy/artboard.env   # once, then edit
#   deploy/podman.sh            # build and start
#   deploy/podman.sh build      # build only
#   deploy/podman.sh run        # start an image that is already present
#
# With WITH_CONVERTER=1 in the env file, a Gotenberg container converts PowerPoint uploads to PDF.
# Data (SQLite database and uploaded files) lives in the "artboard-data" volume; see deploy/backup.sh.
set -eu

cd "$(dirname "$0")/.."

ENV_FILE=deploy/artboard.env
if [ ! -f "$ENV_FILE" ]; then
  echo "Missing $ENV_FILE. Copy deploy/artboard.env.example and edit it." >&2
  exit 1
fi

setting() { sed -n "s/^$1=//p" "$ENV_FILE" | tail -1; }
IMAGE=${IMAGE:-artboard-host:latest}
NAME=${NAME:-artboard-host}
VOLUME=${VOLUME:-artboard-data}
NETWORK=${NETWORK:-artboard-net}
BIND=$(setting BIND)
BIND=${BIND:-127.0.0.1:3870}
WITH_CONVERTER=$(setting WITH_CONVERTER)
ACTION=${1:-all}

build() {
  podman build -f Containerfile -t "$IMAGE" .
}

run() {
  podman network exists "$NETWORK" || podman network create "$NETWORK" >/dev/null
  converter_env=""
  if [ "$WITH_CONVERTER" = 1 ]; then
    if ! podman container exists artboard-converter; then
      podman run -d \
        --name artboard-converter \
        --restart=always \
        --network "$NETWORK" \
        --memory=1g \
        --security-opt=no-new-privileges \
        docker.io/gotenberg/gotenberg:8 >/dev/null
      echo "Converter started (Gotenberg)"
    fi
    converter_env="-e CONVERTER_URL=http://artboard-converter:3000"
  fi
  podman rm -f "$NAME" >/dev/null 2>&1 || true
  # shellcheck disable=SC2086
  podman run -d \
    --name "$NAME" \
    --restart=always \
    --network "$NETWORK" \
    --env-file "$ENV_FILE" \
    $converter_env \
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
