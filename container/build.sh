#!/bin/bash
# Build the NanoClaw agent container image
#
# Usage:
#   ./build.sh                  # Build with git SHA tag + latest
#   ./build.sh <tag>            # Build with explicit tag (no latest re-tag)
#   REGISTRY=registry/org ./build.sh  # Build and push to registry
#
# The default (no args) always produces two tags:
#   nanoclaw-agent:<git-short-sha>   — immutable, traceable to source commit
#   nanoclaw-agent:latest            — always points to most recent build
#
# To roll back: re-tag or redeploy with a previous SHA tag.

set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$SCRIPT_DIR"

IMAGE_NAME="${REGISTRY:+${REGISTRY}/}nanoclaw-agent"
CONTAINER_RUNTIME="${CONTAINER_RUNTIME:-docker}"

# Derive SHA tag from git if no explicit tag provided
if [ -n "$1" ]; then
  SHA_TAG="$1"
  TAG_LATEST=false
else
  SHA_TAG="$(git -C "$REPO_ROOT" rev-parse --short HEAD 2>/dev/null || echo "unknown")"
  TAG_LATEST=true
fi

echo "Building NanoClaw agent container image..."
echo "Image: ${IMAGE_NAME}:${SHA_TAG}"

${CONTAINER_RUNTIME} build --platform "${PLATFORM:-linux/amd64}" -t "${IMAGE_NAME}:${SHA_TAG}" .

if [ "$TAG_LATEST" = true ]; then
  echo "Tagging as latest..."
  ${CONTAINER_RUNTIME} tag "${IMAGE_NAME}:${SHA_TAG}" "${IMAGE_NAME}:latest"
fi

if [ -n "$REGISTRY" ]; then
  echo "Pushing to registry..."
  ${CONTAINER_RUNTIME} push "${IMAGE_NAME}:${SHA_TAG}"
  if [ "$TAG_LATEST" = true ]; then
    ${CONTAINER_RUNTIME} push "${IMAGE_NAME}:latest"
  fi
fi

echo ""
echo "Build complete!"
echo "  SHA tag : ${IMAGE_NAME}:${SHA_TAG}"
if [ "$TAG_LATEST" = true ]; then
  echo "  Latest  : ${IMAGE_NAME}:latest"
fi
echo ""
echo "Test with:"
echo "  echo '{\"prompt\":\"What is 2+2?\",\"groupFolder\":\"test\",\"chatJid\":\"test@g.us\",\"isMain\":false}' | ${CONTAINER_RUNTIME} run -i ${IMAGE_NAME}:${SHA_TAG}"
echo ""
echo "Rollback:"
echo "  ${CONTAINER_RUNTIME} tag ${IMAGE_NAME}:<previous-sha> ${IMAGE_NAME}:latest"
