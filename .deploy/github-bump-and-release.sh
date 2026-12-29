#!/usr/bin/env bash
set -euo pipefail

ROOT=$(CDPATH='' cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
CONFIG="$ROOT/.version-bump.json"
MANIFEST="$ROOT/.deploy/version-manifest.py"
: "${GITHUB_SHA:?GITHUB_SHA is required}"
: "${GITHUB_REPOSITORY:?GITHUB_REPOSITORY is required}"
: "${GH_TOKEN:?GH_TOKEN is required}"
cd "$ROOT"
[[ $(git rev-parse HEAD) == "$GITHUB_SHA" ]] || {
	echo 'HEAD does not match the checked commit' >&2
	exit 1
}
git config user.name 'github-actions[bot]'
git config user.email '41898282+github-actions[bot]@users.noreply.github.com'
git fetch --no-tags origin '+refs/tags/v*:refs/tags/v*'
current_version=$(python3 "$MANIFEST" version "$ROOT" "$CONFIG")
next_patch() { python3 "$MANIFEST" next-patch "$ROOT" "$CONFIG"; }
tag_commit() {
	git ls-remote --tags origin "refs/tags/$1" "refs/tags/$1^{}" |
		awk -v plain="refs/tags/$1" -v peeled="refs/tags/$1^{}" '$2 == peeled {commit=$1} $2 == plain {raw=$1} END {if (commit != "") print commit; else print raw}'
}
version=$current_version
tag="v${version}"
existing=$(tag_commit "$tag")
release_ref=$GITHUB_SHA
if [[ -n "$existing" && "$existing" != "$GITHUB_SHA" ]]; then
	version=$(next_patch)
	tag="v${version}"
	[[ -z $(tag_commit "$tag") ]] || {
		echo "tag $tag already exists" >&2
		exit 1
	}
	"$ROOT/.deploy/bump-version.sh" "$version"
	mapfile -d '' -t paths < <(python3 "$MANIFEST" paths "$ROOT" "$CONFIG")
	for path in "${paths[@]}"; do git add -f -- "$path"; done
	git commit -m "Подготовил выпуск v${version} [skip ci]"
	release_ref=$(git rev-parse HEAD)
	git push origin "${release_ref}:refs/heads/main"
fi
if [[ -z "$existing" || "$existing" != "$GITHUB_SHA" ]]; then
	git tag -a "$tag" "$release_ref" -m "Релиз $tag"
	git push origin "refs/tags/$tag"
fi
out="$RUNNER_TEMP/packages"
rm -rf -- "$out"
mkdir -p "$out"
npm pack --ignore-scripts --pack-destination "$out"
for manifest in plugins/*/plugin.toml; do
	[[ -f "$manifest" ]] || continue
	name=$(basename "$(dirname "$manifest")")
	(cd plugins && zip -qr "$out/${name}-opencode-plugin-${tag}.zip" "$name")
done
body='Автоматический релиз из main'
if gh release view "$tag" -R "$GITHUB_REPOSITORY" >/dev/null 2>&1; then
	gh release edit "$tag" -R "$GITHUB_REPOSITORY" --title "$tag" --notes "$body"
	gh release upload "$tag" -R "$GITHUB_REPOSITORY" "$out"/* --clobber
else
	gh release create "$tag" -R "$GITHUB_REPOSITORY" "$out"/* --title "$tag" --notes "$body" --verify-tag
fi
