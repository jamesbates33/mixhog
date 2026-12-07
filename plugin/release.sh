#!/usr/bin/env bash
# Build the Windows installer on GitHub, wait for it, and put it on the site
# (prod-files/downloads/, which the sftp watch uploads).
# Usage: plugin/release.sh [branch]      start a build and publish it
#        plugin/release.sh --resume ID   wait for / publish an existing run
set -euo pipefail
cd "$(dirname "$0")/.."
id=""
if [ "${1:-}" = "--resume" ]; then id="${2:?run id}"; else ref="${1:-main}"; fi

if [ -z "$id" ]; then
git fetch -q origin "$ref"
if [ -n "$(git log "origin/$ref..$ref" --oneline 2>/dev/null)" ]; then
  echo "You have commits that aren't pushed; GitHub builds what's on origin/$ref. Push first." >&2
  exit 1
fi

before=$(gh run list --workflow plugin.yml --limit 1 --json databaseId -q '.[0].databaseId // 0')
gh workflow run plugin.yml --ref "$ref"
echo "Waiting for the run to start…"
for _ in $(seq 30); do
  id=$(gh run list --workflow plugin.yml --limit 1 --json databaseId -q '.[0].databaseId // 0')
  [ "$id" != "$before" ] && break
  sleep 2
done
fi
echo "Building: https://github.com/$(gh repo view --json nameWithOwner -q .nameWithOwner)/actions/runs/$id"
# poll instead of `gh run watch`, which gives up on a single API hiccup
while :; do
  st=$(gh run view "$id" --json status,conclusion -q '.status + " " + .conclusion' 2>/dev/null || echo "unknown")
  case "$st" in
    "completed success") break ;;
    completed*) echo "Build failed ($st): gh run view $id --log-failed" >&2; exit 1 ;;
  esac
  sleep 20
done

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
gh run download "$id" -D "$tmp"
exe=$(find "$tmp" -name '*.exe' | head -n 1)
mkdir -p prod-files/downloads
rm -f prod-files/downloads/*.exe
cp "$exe" prod-files/downloads/
echo "Published $(basename "$exe") → Admin → Settings → Mix bus plugin (newest .exe is offered)."
