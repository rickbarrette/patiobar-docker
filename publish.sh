#!/bin/bash
# Builds the Patiobar image and pushes it to Docker Hub, tagged with its version and latest:
#   ./publish.sh            (asks before pushing)
#   ./publish.sh -y         (pushes without asking)
#
# Built for Raspberry Pis (linux/arm64 on a 64-bit OS, linux/arm/v7 on a 32-bit one) and PCs (linux/amd64)
# as one image: Docker picks the right one. Building the Pi ones here needs QEMU emulation on the Docker host,
# registered once per boot (as root): docker run --privileged --rm tonistiigi/binfmt --install arm64,arm
# Set PLATFORMS=linux/arm64 to build only that one.
#
# The version is the VERSION file. Publish only a committed, tagged version, so every image matches a tag
# in git: commit, bump VERSION, add it to CHANGELOG.md, tag it (git tag 2026.11.1), then run this.
# The unit tests run first, in a throwaway container, and a failure stops it.
set -euo pipefail

IMAGE="${IMAGE:-barrettefab/patiobar}"
PLATFORMS="${PLATFORMS:-linux/arm64,linux/arm/v7,linux/amd64}"
BUILDER=patiobar-multiarch
cd "$(dirname "$0")"

VERSION=$(tr -d '[:space:]' < VERSION)
[ -n "$VERSION" ] || { echo "VERSION is empty" >&2; exit 1; }

if [ -n "$(git status --porcelain)" ]; then
  echo "There are uncommitted changes: commit them first" >&2; exit 1
fi
if [ "$(git rev-parse HEAD)" != "$(git rev-parse -q --verify "refs/tags/$VERSION^{commit}" || true)" ]; then
  echo "HEAD isn't tagged $VERSION: bump VERSION, commit and tag it first" >&2; exit 1
fi

echo "Testing $VERSION..."
for script in app/bin/* docker/entrypoint.sh publish.sh; do sh -n "$script"; done
git archive HEAD app | docker run --rm -i node:20-bookworm-slim sh -c \
  'mkdir /t && cd /t && tar -xf - && cd app && npm ci --no-audit --no-fund >/dev/null && npm test'

# Several platforms need a docker-container builder, which pushes as it builds
if ! docker buildx inspect "$BUILDER" >/dev/null 2>&1; then
  docker buildx create --name "$BUILDER" --driver docker-container >/dev/null
fi
supported=$(docker buildx inspect --bootstrap "$BUILDER" | sed -n 's/^Platforms: *//p' | tr -d '*')
for platform in ${PLATFORMS//,/ }; do
  case ", $supported," in
    *", $platform,"*) ;;
    *) echo "This Docker host can't build $platform: register QEMU emulation first (see the top of this script)" >&2
       exit 1 ;;
  esac
done

if [ "${1:-}" != "-y" ]; then
  read -r -p "Build and push $IMAGE:$VERSION and :latest ($PLATFORMS) to Docker Hub? [y/N] " answer
  [ "$answer" = "y" ] || { echo "Not pushed"; exit 0; }
fi
echo "Building $IMAGE:$VERSION ($PLATFORMS)..."
docker buildx build --builder "$BUILDER" --platform "$PLATFORMS" --push \
  --label org.opencontainers.image.version="$VERSION" \
  --label org.opencontainers.image.revision="$(git rev-parse HEAD)" \
  -t "$IMAGE:$VERSION" -t "$IMAGE:latest" .
echo "Published $IMAGE:$VERSION"
