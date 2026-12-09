#!/usr/bin/env bash
set -Eeuo pipefail
IFS=$'\n\t'

ROOT=$(CDPATH='' cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
CONFIG="$ROOT/.version-bump.json"

[[ -f "$CONFIG" ]] || { printf '%s\n' "Ошибка: отсутствует .version-bump.json" >&2; exit 1; }

python3 "$ROOT/.deploy/version-manifest.py" validate "$ROOT" "$CONFIG" "${CI_COMMIT_TAG-}"
