#!/bin/bash
# Build and optionally push the NanoClaw agent container image

set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

TAG="${1:-latest}"
if [ -n "${REGISTRY:-}" ]; then
  IMAGE_NAME="${REGISTRY}/nanoclaw-agent"
else
  IMAGE_NAME="nanoclaw-agent"
fi
CONTAINER_RUNTIME="${CONTAINER_RUNTIME:-docker}"

echo "Building NanoClaw agent container image..."
echo "Image: ${IMAGE_NAME}:${TAG}"

${CONTAINER_RUNTIME} build --platform "${PLATFORM:-linux/amd64}" -t "${IMAGE_NAME}:${TAG}" .

echo ""
echo "Build complete: ${IMAGE_NAME}:${TAG}"

if [ "${PUSH:-}" = "1" ]; then
  echo "Pushing ${IMAGE_NAME}:${TAG}..."
  ${CONTAINER_RUNTIME} push "${IMAGE_NAME}:${TAG}"
  echo "Push complete."
fi

echo ""
echo "Test with:"
echo "  echo '{\"prompt\":\"What is 2+2?\",\"groupFolder\":\"test\",\"chatJid\":\"test@g.us\",\"isMain\":false}' | ${CONTAINER_RUNTIME} run -i ${IMAGE_NAME}:${TAG}"
