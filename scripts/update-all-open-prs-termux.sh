#!/data/data/com.termux/files/usr/bin/bash
set -Eeuo pipefail

REPO="chirusanrestart/chiru-san-bot"
API="https://api.github.com/repos/${REPO}"
CLONE_URL="https://github.com/${REPO}.git"
SOURCE_REPO="${CHIRU_WHATSMEOW_REPO_DIR:-${HOME}/chiru-whatsmeow-test}"
CACHE_ROOT=""
API_HEADERS=(-H "Accept: application/vnd.github+json" -H "X-GitHub-Api-Version: 2022-11-28")

fail() { printf '\nERRO: %s\n' "$*" >&2; exit 1; }
usage() {
  cat <<'EOF'
Uso:
  bash scripts/update-all-open-prs-termux.sh --update-all
  bash scripts/update-all-open-prs-termux.sh --select-pr NUMERO
  bash scripts/update-all-open-prs-termux.sh --list

Tudo fica no clone ~/chiru-whatsmeow-test. Nenhuma worktree é criada.
--update-all busca as refs e guarda releases verificadas em .chiru-pr-cache.
--select-pr troca o checkout único para a PR escolhida, sem merge.
EOF
}
MODE="${1:---update-all}"
shift || true
case "$MODE" in
  --help|-h) usage; exit 0 ;;
  --update-all|--list) [ "$#" -eq 0 ] || fail "$MODE não aceita argumentos." ;;
  --select-pr) [ "$#" -eq 1 ] && [[ "$1" =~ ^[0-9]+$ ]] || fail "Uso: --select-pr NUMERO"; PR_NUMBER="$1" ;;
  *) usage >&2; fail "Modo desconhecido: $MODE" ;;
esac

for c in git curl jq sha256sum awk dpkg; do command -v "$c" >/dev/null 2>&1 || fail "Comando '$c' ausente."; done
[ -d "$SOURCE_REPO/.git" ] || fail "Clone não encontrado: $SOURCE_REPO"
SOURCE_REPO="$(cd "$SOURCE_REPO" && pwd -P)"
ORIGIN="$(git -C "$SOURCE_REPO" remote get-url origin 2>/dev/null)" || fail "Não foi possível ler origin."
case "$ORIGIN" in
  "$CLONE_URL"|https://github.com/$REPO|git@github.com:$REPO.git) ;;
  *) fail "Origin inesperado: $ORIGIN" ;;
esac
CACHE_ROOT="$SOURCE_REPO/.chiru-pr-cache"
mkdir -p "$CACHE_ROOT"
[ -d "$SOURCE_REPO/.git" ] || fail "O clone precisa ter .git como diretório."
case "$0" in "$SOURCE_REPO/.git/chiru-pr-manager.sh") ;; *) cp "$0" "$SOURCE_REPO/.git/chiru-pr-manager.sh" ;; esac
TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT
curl -fLsS "${API_HEADERS[@]}" "$API/pulls?state=open&per_page=100" -o "$TMP_DIR/pulls.json" || fail "Falha ao consultar PRs."
jq -e 'type == "array"' "$TMP_DIR/pulls.json" >/dev/null || fail "Resposta de PRs inválida."

if [ "$MODE" = "--select-pr" ]; then
  PR_JSON="$(jq -c --argjson n "$PR_NUMBER" '.[] | select(.number == $n)' "$TMP_DIR/pulls.json")"
  [ -n "$PR_JSON" ] || fail "PR #$PR_NUMBER não está aberta."
  HEAD_SHA="$(printf '%s' "$PR_JSON" | jq -r '.head.sha')"
  HEAD_REF="$(printf '%s' "$PR_JSON" | jq -r '.head.ref')"
  git -C "$SOURCE_REPO" fetch --quiet --filter=blob:none origin '+refs/pull/*/head:refs/remotes/origin/pr/*' || fail "Falha ao buscar refs."
  FETCHED="$(git -C "$SOURCE_REPO" rev-parse "refs/remotes/origin/pr/$PR_NUMBER^{commit}" 2>/dev/null || true)"
  [ "$FETCHED" = "$HEAD_SHA" ] || fail "SHA da PR diverge da API. Nada foi trocado."
  CHANGES="$(git -C "$SOURCE_REPO" status --porcelain --untracked-files=no -- . \\
    ':(exclude)package.json' ':(exclude)package-lock.json' ':(exclude)**/package.json' ':(exclude)**/package-lock.json' ':(exclude).env' ':(exclude)**/.env' \\
    ':(exclude)scripts/install-whatsmeow-termux.sh' ':(exclude)scripts/update-all-open-prs-termux.sh')"
  [ -z "$CHANGES" ] || { printf '%s\n' "$CHANGES"; fail "Há alterações em arquivos rastreados. Salve ou descarte antes de selecionar uma PR."; }
  LOCAL_BRANCH="pr-$PR_NUMBER"
  for local_file in .env package.json package-lock.json; do
    if [ -f "$SOURCE_REPO/$local_file" ]; then
      mkdir -p "$TMP_DIR/preserve"
      cp -p "$SOURCE_REPO/$local_file" "$TMP_DIR/preserve/$local_file"
    fi
  done
  git -C "$SOURCE_REPO" checkout -f -B "$LOCAL_BRANCH" "$FETCHED" || fail "Falha ao selecionar PR."
  for local_file in .env package.json package-lock.json; do
    if [ -f "$TMP_DIR/preserve/$local_file" ]; then
      cp -p "$TMP_DIR/preserve/$local_file" "$SOURCE_REPO/$local_file"
    fi
  done
  printf 'PR #%s selecionada no clone único.\nBranch: %s\nCommit: %s\n' "$PR_NUMBER" "$LOCAL_BRANCH" "$HEAD_SHA"
  printf 'Nenhum merge foi feito. .env e arquivos não rastreados foram preservados.\n'
  exit 0
fi

git -C "$SOURCE_REPO" fetch --quiet --filter=blob:none origin '+refs/pull/*/head:refs/remotes/origin/pr/*' || fail "Falha ao buscar refs."
if [ "$MODE" = "--list" ]; then
  jq -r '.[] | [.number, .head.sha, .head.ref, .title] | @tsv' "$TMP_DIR/pulls.json"
  exit 0
fi

ARCH="$(dpkg --print-architecture)"
case "$ARCH" in
  arm|armv7|armv7l) WHATS_ASSET="whatsmeow-android-armv7"; MEDIA_ASSET="chiru-media-engine-android-armv7"; VULKAN_ASSET="chiru-media-vulkan-android-armv7"; MP4_ASSET="chiru-mp4-remux-android-armv7" ;;
  aarch64|arm64) WHATS_ASSET="whatsmeow-android-arm64"; MEDIA_ASSET="chiru-media-engine-android-arm64"; VULKAN_ASSET="chiru-media-vulkan-android-arm64"; MP4_ASSET="chiru-mp4-remux-android-arm64" ;;
  *) fail "Arquitetura não suportada: $ARCH" ;;
esac
if ! curl -fLsS "${API_HEADERS[@]}" "$API/releases?per_page=100" -o "$TMP_DIR/releases.json"; then
  printf 'AVISO: releases indisponíveis; refs das PRs foram atualizadas, sem binários.\n'
  exit 0
fi

OK=0; MISSING=0; FAILED=0
download_group() {
  local tag="$1" dest="$2"; shift 2
  local rel sums group asset url expected actual
  rel="$TMP_DIR/release.json"
  jq -c --arg tag "$tag" '.[] | select(.tag_name == $tag)' "$TMP_DIR/releases.json" > "$rel"
  [ -s "$rel" ] || return 2
  url="$(jq -er '.assets[] | select(.name=="SHA256SUMS") | .browser_download_url' "$rel")" || return 1
  group="$TMP_DIR/group-$tag"; mkdir -p "$group"
  curl -fLsS "$url" -o "$group/SHA256SUMS" || return 1
  mkdir -p "$dest"
  if [ -f "$dest/SHA256SUMS" ] && ! cmp -s "$dest/SHA256SUMS" "$group/SHA256SUMS"; then
    printf 'Manifesto divergente no cache: %s\n' "$dest" >&2; return 1
  fi
  for asset in "$@"; do
    url="$(jq -er --arg a "$asset" '.assets[] | select(.name==$a) | .browser_download_url' "$rel")" || return 1
    expected="$(awk -v a="$asset" 'NF>=2 {f=$NF; sub(/^\*/, "", f); sub(/^.*\//, "", f); if(f==a){print $1;exit}}' "$group/SHA256SUMS")"
    [[ "$expected" =~ ^[[:xdigit:]]{64}$ ]] || return 1
    if [ -f "$dest/$asset" ]; then
      actual="$(sha256sum "$dest/$asset" | awk '{print $1}')"
      [ "$actual" = "$expected" ] || { printf 'Hash divergente: %s\n' "$dest/$asset" >&2; return 1; }
    else
      curl -fLsS "$url" -o "$group/$asset" || return 1
      actual="$(sha256sum "$group/$asset" | awk '{print $1}')"
      [ "$actual" = "$expected" ] || { printf 'Hash inválido: %s\n' "$asset" >&2; return 1; }
    fi
  done
  for asset in "$@"; do if [ -f "$group/$asset" ]; then mv "$group/$asset" "$dest/$asset" || return 1; fi; done
  [ -f "$dest/SHA256SUMS" ] || cp "$group/SHA256SUMS" "$dest/SHA256SUMS"
  return 0
}

TOTAL="$(jq 'length' "$TMP_DIR/pulls.json")"
printf 'PRs abertas: %s\n' "$TOTAL"
while IFS=$'\t' read -r n sha ref; do
  [ -n "$n" ] || continue
  [ "$(git -C "$SOURCE_REPO" rev-parse "refs/remotes/origin/pr/$n^{commit}")" = "$sha" ] || { FAILED=$((FAILED+1)); continue; }
  printf 'PR #%s (%s): ' "$n" "$ref"
  base="$CACHE_ROOT/$sha"
  if download_group "whatsmeow-test-$sha" "$base/whatsmeow" "$WHATS_ASSET"; then
    printf 'Whatsmeow OK; '; OK=$((OK+1))
  else
    rc=$?; if [ "$rc" -eq 2 ]; then printf 'Whatsmeow sem release; '; MISSING=$((MISSING+1)); else printf 'Whatsmeow erro; '; FAILED=$((FAILED+1)); fi
  fi
  if download_group "chiru-media-engine-$sha" "$base/media-engine" "$MEDIA_ASSET" "$VULKAN_ASSET" "$MP4_ASSET"; then
    printf 'Media Engine OK\n'; OK=$((OK+1))
  else
    rc=$?; if [ "$rc" -eq 2 ]; then printf 'Media Engine sem release\n'; MISSING=$((MISSING+1)); else printf 'Media Engine erro\n'; FAILED=$((FAILED+1)); fi
  fi
done < <(jq -r '.[] | [.number,.head.sha,.head.ref] | @tsv' "$TMP_DIR/pulls.json")
printf '\nResumo: %s PRs; grupos verificados: %s; releases ausentes: %s; erros: %s\n' "$TOTAL" "$OK" "$MISSING" "$FAILED"
printf 'Refs Git: %s/.git (origin/pr/*)\nCache verificado: %s\n' "$SOURCE_REPO" "$CACHE_ROOT"
printf 'Nenhuma worktree ou pasta pr-N foi criada; nenhum .env, banco, node_modules ou ajuste de CPU foi alterado.\n'
[ "$FAILED" -eq 0 ] || exit 1
