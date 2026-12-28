#!/usr/bin/env bash
set -euo pipefail

ROOT=$(CDPATH='' cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
: "${GITHUB_REF_NAME:?GITHUB_REF_NAME is required}"
: "${GITHUB_SERVER_URL:?GITHUB_SERVER_URL is required}"
: "${GITHUB_REPOSITORY:?GITHUB_REPOSITORY is required}"
: "${GITHUB_TOKEN:?GITHUB_TOKEN is required}"
TAG=$GITHUB_REF_NAME
if ! printf '%s\n' "$TAG" | grep -Eq '^v[0-9]+\.[0-9]+\.[0-9]+$'; then
	echo 'Expected a vX.Y.Z tag' >&2
	exit 1
fi
cd "$ROOT"
GITHUB_REF_TYPE=tag npm run version:check
out=$(mktemp -d)
response=$(mktemp)
assets=$(mktemp)
cleanup() { rm -rf -- "$out" "$response" "$assets"; }
trap cleanup EXIT
npm pack --ignore-scripts --pack-destination "$out"
for manifest in plugins/*/plugin.toml; do
	[[ -f "$manifest" ]] || continue
	name=$(basename "$(dirname "$manifest")")
	(cd plugins && zip -qr "$out/${name}-rune-plugin-${TAG}.zip" "$name")
done
api_base="${GITHUB_SERVER_URL%/}/api/v1/repos/${GITHUB_REPOSITORY}"
payload=$(TAG="$TAG" python3 -c 'import json, os; tag=os.environ["TAG"]; print(json.dumps({"tag_name":tag,"name":tag,"body":"Автоматический релиз из main","draft":False,"prerelease":False}, ensure_ascii=False))')
code=$(curl -sS -o "$response" -w '%{http_code}' --request POST --header "Authorization: token ${GITHUB_TOKEN}" --header 'Content-Type: application/json' --data "$payload" "$api_base/releases")
if [[ "$code" == 201 ]]; then
	release_id=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["id"])' "$response")
elif [[ "$code" == 409 ]]; then
	curl -fsS --header "Authorization: token ${GITHUB_TOKEN}" "$api_base/releases/tags/$TAG" -o "$response"
	release_id=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["id"])' "$response")
else
	echo "Could not create Forgejo release $TAG: HTTP $code" >&2
	exit 1
fi
curl -fsS --request PATCH --header "Authorization: token ${GITHUB_TOKEN}" --header 'Content-Type: application/json' --data "$payload" "$api_base/releases/$release_id" -o /dev/null
curl -fsS --header "Authorization: token ${GITHUB_TOKEN}" "$api_base/releases/$release_id/assets" -o "$assets"
for file in "$out"/*; do
	name=$(basename "$file")
	if ASSET_NAME="$name" python3 - "$assets" <<'PY'
import json, os, sys
names = {asset.get("name") for asset in json.load(open(sys.argv[1]))}
raise SystemExit(0 if os.environ["ASSET_NAME"] in names else 1)
PY
	then continue; fi
	curl -fsS --header "Authorization: token ${GITHUB_TOKEN}" --header 'Content-Type: application/octet-stream' --data-binary "@$file" "$api_base/releases/$release_id/assets?name=$name" >/dev/null
done
