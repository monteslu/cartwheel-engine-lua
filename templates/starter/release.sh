#!/usr/bin/env bash
# Publish a release: tag the current commit and push it; CI packages the game for every platform and attaches the
# packages to the GitHub release.
#   ./release.sh v0.1.0
set -euo pipefail
cd "$(dirname "$0")"
tag="${1:-}"
[[ "$tag" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "usage: ./release.sh v<major>.<minor>.<patch> (e.g. v0.1.0)" >&2; exit 2; }
ver=$(sed -n 's/^ *version *= *//p' project.cwproj | head -1)
[ "v$ver" = "$tag" ] || { echo "project.cwproj says version = $ver: set it to ${tag#v} and commit first" >&2; exit 1; }
[ -z "$(git status --porcelain)" ] || { echo "commit your changes first (git status shows uncommitted work)" >&2; exit 1; }
git rev-parse -q --verify "refs/tags/$tag" >/dev/null && { echo "$tag already exists" >&2; exit 1; }
git tag "$tag"
git push origin HEAD "$tag"
echo "pushed $tag: the release appears on GitHub when CI finishes (the repository's Actions tab)"
