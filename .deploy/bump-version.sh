#!/usr/bin/env bash
set -Eeuo pipefail
IFS=$'\n\t'

ROOT=$(CDPATH='' cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
CONFIG="$ROOT/.version-bump.json"
TARGET=${1-}

if [[ -z "$TARGET" ]]; then
	printf '%s\n' "Использование: .deploy/bump-version.sh X.Y.Z[-prerelease][+build]" >&2
	exit 2
fi

python3 "$ROOT/.deploy/version-manifest.py" bump "$ROOT" "$CONFIG" "$TARGET"
