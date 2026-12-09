#!/usr/bin/env bash
# Forgejo Actions: на main — тег текущей версии или patch-bump + тег/release.
# Логика как ai-environment bump-and-tag; push как в xray.
# Важно: origin URL не трогаем — AUTH_REMOTE только в явных git/curl вызовах.
set -Eeuo pipefail
IFS=$'\n\t'

ROOT=$(CDPATH='' cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
CONFIG="$ROOT/.version-bump.json"
DRY_RUN=0

if [[ "${1-}" == "--dry-run" ]]; then
  DRY_RUN=1
fi

log() { printf '%s\n' "$*" >&2; }

die() {
  log "Ошибка: $*"
  exit 1
}

require_cmd() {
  command -v "$1" >/dev/null 2>&1 || die "нужна команда $1"
}

require_cmd git
require_cmd python3
require_cmd curl

[[ -f "$CONFIG" ]] || die "нет $CONFIG"

TOKEN="${GITHUB_TOKEN:-${FORGEJO_TOKEN:-${TEA_TOKEN:-}}}"
SERVER_URL="${GITHUB_SERVER_URL:-${FORGEJO_SERVER_URL:-}}"
REPOSITORY="${GITHUB_REPOSITORY:-}"
COMMIT_SHA="${GITHUB_SHA:-}"
BRANCH="${GITHUB_REF_NAME:-main}"

[[ -n "$TOKEN" ]] || die "нужен GITHUB_TOKEN (или FORGEJO_TOKEN)"
[[ -n "$SERVER_URL" ]] || die "нужен GITHUB_SERVER_URL"
[[ -n "$REPOSITORY" ]] || die "нужен GITHUB_REPOSITORY"
[[ -n "$COMMIT_SHA" ]] || COMMIT_SHA="$(git -C "$ROOT" rev-parse HEAD)"

OWNER="${REPOSITORY%%/*}"
REPO="${REPOSITORY#*/}"
API_BASE="${SERVER_URL%/}/api/v1/repos/${OWNER}/${REPO}"

auth_host="${SERVER_URL#https://}"
auth_host="${auth_host#http://}"
AUTH_REMOTE="https://token:${TOKEN}@${auth_host}/${REPOSITORY}.git"

current_version() {
  python3 -c 'import json; print(json.load(open("'"$CONFIG"'", encoding="utf-8"))["version"])'
}

next_patch() {
  python3 -c 'import json; v=json.load(open("'"$CONFIG"'", encoding="utf-8"))["version"]; c=v.split("-",1)[0].split("+",1)[0]; M,m,p=c.split("."); print(f"{M}.{m}.{int(p)+1}")'
}

manifest_paths() {
  python3 - <<'PY' "$CONFIG"
import json, sys
config = json.load(open(sys.argv[1], encoding="utf-8"))
paths = [".version-bump.json"]
seen = {".version-bump.json"}
for item in config["files"]:
    path = item["path"]
    if path in seen:
        continue
    seen.add(path)
    paths.append(path)
print("\n".join(paths))
PY
}

tag_commit() {
  local tag=$1
  git ls-remote --tags "$AUTH_REMOTE" "refs/tags/${tag}" "refs/tags/${tag}^{}" |
    awk '$2 ~ /\^\{\}$/ {peeled=$1} $2 !~ /\^\{\}$/ {raw=$1} END {if (peeled != "" || raw != "") print (peeled != "" ? peeled : raw)}'
}

configure_git_identity() {
  # Только identity для commit в CI; remote origin не меняем.
  git -C "$ROOT" config user.name "forgejo-actions[bot]"
  git -C "$ROOT" config user.email "forgejo-actions[bot]@users.noreply.local"
}

create_release() {
  local tag=$1
  local ref=$2
  local payload code body
  payload="$(TAG="$tag" REF="$ref" python3 -c 'import json,os; t=os.environ["TAG"]; r=os.environ["REF"]; print(json.dumps({"tag_name":t,"target_commitish":r,"name":"Релиз "+t,"body":"Автоматический релиз из "+r}, ensure_ascii=False))')"
  body="$(mktemp)"
  code="$(curl -sS -o "$body" -w '%{http_code}' \
    --request POST \
    --header "Authorization: token ${TOKEN}" \
    --header "Content-Type: application/json" \
    --data "$payload" \
    "${API_BASE}/releases")"
  case "$code" in
    201)
      log "Release ${tag}: HTTP ${code}"
      rm -f "$body"
      return 0
      ;;
    409)
      rm -f "$body"
      curl -fsS --header "Authorization: token ${TOKEN}" "${API_BASE}/releases/tags/${tag}" |
        python3 -c 'import json, sys; r=json.load(sys.stdin); sys.exit(r.get("tag_name") != sys.argv[1] or r.get("draft") is not False)' "$tag" ||
        die "конфликт, но опубликованный релиз ${tag} не найден"
      log "Релиз ${tag} уже опубликован"
      return 0
      ;;
    *)
      log "Ошибка create release ${tag}: HTTP ${code}"
      cat "$body" >&2 || true
      printf '\n' >&2
      rm -f "$body"
      return 1
      ;;
  esac
}

push_tag() {
  local tag=$1
  local ref=$2
  local local_ref
  local_ref=$(git rev-parse --verify --quiet "refs/tags/${tag}^{commit}" || true)
  if [[ -n "$local_ref" ]]; then
    [[ "$local_ref" == "$ref" ]] || die "локальный тег ${tag} указывает на другой коммит"
  else
    git tag -a "$tag" "$ref" -m "Релиз ${tag}"
  fi
  git -C "$ROOT" push "$AUTH_REMOTE" "refs/tags/${tag}"
}

cd "$ROOT"
current="$(current_version)"
version="$current"
ref="$COMMIT_SHA"

if [[ "$DRY_RUN" -eq 1 ]]; then
  next="$(next_patch)"
  log "[dry-run] текущая версия ${current} (origin не трогаем)"
  log "[dry-run] если тега нет или тег указывает на ${ref} → публикую недостающее без bump"
  log "[dry-run] если тег указывает на другой коммит → bump ${next}, commit [skip ci], tag/release"
  exit 0
fi

[[ "$(git rev-parse HEAD)" == "$COMMIT_SHA" ]] || die "HEAD не совпадает с проверенным коммитом"
configure_git_identity

# При повторе на исходном SHA CI мог уже отправить bump-коммит и тег.
git fetch --quiet --no-tags "$AUTH_REMOTE" "refs/heads/${BRANCH}"
remote_head=$(git rev-parse FETCH_HEAD)
current_ref=$(tag_commit "$current")
if [[ "$remote_head" != "$COMMIT_SHA" && "$current_ref" != "$COMMIT_SHA" ]]; then
  next=$(next_patch)
  if [[ "$(git rev-list --parents -n 1 "$remote_head")" != "$remote_head $COMMIT_SHA" ||
        "$(git show -s --format=%s "$remote_head")" != "Поднял версию до ${next} [skip ci]" ]]; then
    log "В ${BRANCH} есть новый коммит — пропускаю устаревший выпуск"
    exit 0
  fi
  bumped_version=$(git show "${remote_head}:.version-bump.json" | python3 -c 'import json, sys; print(json.load(sys.stdin)["version"])')
  [[ "$bumped_version" == "$next" ]] || die "версия в опубликованном bump-коммите не совпадает с ${next}"
  ref=$remote_head
  version=$next
  log "Восстанавливаю выпуск ${version} из ${ref} без нового bump"
elif [[ -n "$current_ref" && "$current_ref" != "$COMMIT_SHA" ]]; then
  version=$(next_patch)
  next_ref=$(tag_commit "$version")
  [[ -z "$next_ref" ]] || die "тег ${version} уже занят"
  chmod +x .deploy/bump-version.sh
  .deploy/bump-version.sh "$version"
  mapfile -t paths < <(manifest_paths)
  git add -- "${paths[@]}"
  if git diff --cached --quiet; then
    die "bump ${version} не изменил манифесты"
  fi
  git commit -m "Поднял версию до ${version} [skip ci]"
  git push "$AUTH_REMOTE" "HEAD:refs/heads/${BRANCH}"
  ref=$(git rev-parse HEAD)
fi

published_ref=$(tag_commit "$version")
if [[ -z "$published_ref" ]]; then
  push_tag "$version" "$ref"
elif [[ "$published_ref" != "$ref" ]]; then
  die "удалённый тег ${version} указывает на другой коммит"
fi

create_release "$version" "$ref"
log "Готово: ${version}"
