#!/bin/bash
# Build and optionally push the NanoClaw orchestrator container image

set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

TAG="${1:-latest}"
IMAGE_NAME="${REGISTRY:-gitea.lab1.lan/homelab}/nanoclaw-orchestrator"

echo "Building NanoClaw orchestrator image..."
echo "Image: ${IMAGE_NAME}:${TAG}"

docker build -t "${IMAGE_NAME}:${TAG}" -f Dockerfile .

echo ""
echo "Build complete: ${IMAGE_NAME}:${TAG}"

if [ "${PUSH:-}" = "1" ]; then
  echo "Pushing ${IMAGE_NAME}:${TAG}..."
  docker push "${IMAGE_NAME}:${TAG}"
  echo "Push complete."
fi
