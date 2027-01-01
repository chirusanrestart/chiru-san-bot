#!/data/data/com.termux/files/usr/bin/bash
set -Eeuo pipefail

REPO="chirusanrestart/chiru-san-bot"
API="https://api.github.com/repos/${REPO}"
CLONE_URL="https://github.com/${REPO}.git"
SOURCE_REPO="${CHIRU_WHATSMEOW_REPO_DIR:-${HOME}/chiru-whatsmeow-test}"
PR_ROOT="${CHIRU_WHATSMEOW_PR_ROOT:-${HOME}/chiru-whatsmeow-prs}"
API_HEADERS=(-H "Accept: application/vnd.github+json" -H "X-GitHub-Api-Version: 2022-11-28")

fail() {
  printf '\nERRO: %s\n' "$*" >&2
  exit 1
}

for command_name in git curl jq sha256sum awk dpkg; do
  command -v "$command_name" >/dev/null 2>&1 ||
    fail "Comando '$command_name' não encontrado. Instale-o pelo Termux antes de continuar."
done

[ -d "$SOURCE_REPO/.git" ] ||
  fail "Clone principal não encontrado em $SOURCE_REPO. Execute primeiro o instalador normal."

SOURCE_REPO="$(cd "$SOURCE_REPO" && pwd -P)"
ORIGIN="$(git -C "$SOURCE_REPO" remote get-url origin 2>/dev/null)" ||
  fail "Não foi possível identificar o remoto do clone principal."

case "$ORIGIN" in
  "$CLONE_URL"|"https://github.com/${REPO}"|"git@github.com:${REPO}.git")
    ;;
  *)
    fail "O clone principal aponta para outro remoto ($ORIGIN). Nenhum arquivo foi alterado."
    ;;
esac

[ ! -L "$PR_ROOT" ] ||
  fail "O diretório de PRs não pode ser um link simbólico: $PR_ROOT"
mkdir -p "$PR_ROOT"
PR_ROOT="$(cd "$PR_ROOT" && pwd -P)"
case "$PR_ROOT/" in
  "$SOURCE_REPO/"*)
    fail "O diretório de PRs precisa ficar fora do clone principal."
    ;;
esac

ARCH="$(dpkg --print-architecture)"
case "$ARCH" in
  arm|armv7|armv7l)
    WHATS_ASSET="whatsmeow-android-armv7"
    MEDIA_ASSET="chiru-media-engine-android-armv7"
    VULKAN_ASSET="chiru-media-vulkan-android-armv7"
    MP4_ASSET="chiru-mp4-remux-android-armv7"
    ;;
  aarch64|arm64)
    WHATS_ASSET="whatsmeow-android-arm64"
    MEDIA_ASSET="chiru-media-engine-android-arm64"
    VULKAN_ASSET="chiru-media-vulkan-android-arm64"
    MP4_ASSET="chiru-mp4-remux-android-arm64"
    ;;
  *)
    fail "Arquitetura Termux não suportada para os binários Android: $ARCH"
    ;;
esac

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

printf 'Consultando todas as PRs abertas...\n'
curl -fLsS "${API_HEADERS[@]}" "$API/pulls?state=open&per_page=100" \
  -o "$TMP_DIR/pulls.json" ||
  fail "Não foi possível consultar as PRs abertas no GitHub."
jq -e 'type == "array"' "$TMP_DIR/pulls.json" >/dev/null ||
  fail "A resposta da API de PRs não tem o formato esperado."

PR_COUNT="$(jq 'length' "$TMP_DIR/pulls.json")"
[ "$PR_COUNT" -gt 0 ] || {
  printf 'Nenhuma PR aberta encontrada.\n'
  exit 0
}

RELEASES_AVAILABLE=1
if ! curl -fLsS "${API_HEADERS[@]}" "$API/releases?per_page=100" \
  -o "$TMP_DIR/releases.json"; then
  RELEASES_AVAILABLE=0
  printf 'AVISO: não foi possível consultar Releases. Os fontes serão baixados; os binários serão ignorados.\n'
fi

printf 'Buscando refs das PRs sem trocar a branch atual...\n'
git -C "$SOURCE_REPO" fetch --quiet --filter=blob:none origin \
  '+refs/pull/*/head:refs/remotes/origin/pr/*' ||
  fail "Falha ao buscar as refs das PRs. O checkout atual foi preservado."

COMMON_DIR="$(git -C "$SOURCE_REPO" rev-parse --path-format=absolute --git-common-dir)"
CREATED=0
ALREADY_CURRENT=0
SKIPPED=0
ASSET_GROUPS_OK=0
ASSET_GROUPS_MISSING=0
ASSET_GROUPS_FAILED=0

download_asset_group() {
  local tag="$1"
  local destination="$2"
  shift 2
  local release_json="$TMP_DIR/release-${tag}.json"
  local sums_url sums_file group_tmp asset_url expected actual asset

  [ "$RELEASES_AVAILABLE" -eq 1 ] || return 2
  if ! jq -e --arg tag "$tag" 'any(.[]; .tag_name == $tag)' "$TMP_DIR/releases.json" >/dev/null; then
    return 2
  fi

  jq -c --arg tag "$tag" '.[] | select(.tag_name == $tag)' \
    "$TMP_DIR/releases.json" > "$release_json"

  sums_url="$(jq -er '.assets[] | select(.name == "SHA256SUMS") | .browser_download_url' \
    "$release_json" 2>/dev/null)" || {
      printf '  AVISO: release %s sem SHA256SUMS.\n' "$tag"
      return 1
    }

  group_tmp="$TMP_DIR/assets-${tag}"
  mkdir -p "$group_tmp"
  sums_file="$group_tmp/SHA256SUMS"
  curl -fLsS "$sums_url" -o "$sums_file" || {
    printf '  AVISO: não foi possível baixar SHA256SUMS de %s.\n' "$tag"
    return 1
  }

  if [ -f "$destination/SHA256SUMS" ] &&
     ! cmp -s "$destination/SHA256SUMS" "$sums_file"; then
    printf '  AVISO: manifesto em cache diverge para %s; preservando os arquivos existentes.\n' "$tag"
    return 1
  fi

  for asset in "$@"; do
    [[ "$asset" != */* ]] || return 1
    asset_url="$(jq -er --arg name "$asset" \
      '.assets[] | select(.name == $name) | .browser_download_url' \
      "$release_json" 2>/dev/null)" || {
        printf '  AVISO: release %s não contém %s.\n' "$tag" "$asset"
        return 1
      }

    expected="$(awk -v name="$asset" '
      NF >= 2 {
        filename = $NF
        sub(/\r$/, "", filename)
        sub(/^\*/, "", filename)
        while ((slash = index(filename, "/")) > 0) filename = substr(filename, slash + 1)
        if (filename == name) { print $1; exit }
      }
    ' "$sums_file")"
    [[ "$expected" =~ ^[[:xdigit:]]{64}$ ]] || {
      printf '  AVISO: checksum ausente ou inválido para %s (%s).\n' "$asset" "$tag"
      return 1
    }

    if [ -f "$destination/$asset" ]; then
      actual="$(sha256sum "$destination/$asset" | cut -d ' ' -f 1)"
      [ "$actual" = "$expected" ] || {
        printf '  AVISO: arquivo em cache não confere: %s/%s. Não será sobrescrito.\n' "$destination" "$asset"
        return 1
      }
      continue
    fi

    curl -fLsS "$asset_url" -o "$group_tmp/$asset" || {
      printf '  AVISO: falha ao baixar %s da release %s.\n' "$asset" "$tag"
      return 1
    }
    actual="$(sha256sum "$group_tmp/$asset" | cut -d ' ' -f 1)"
    [ "$actual" = "$expected" ] || {
      printf '  AVISO: checksum inválido para %s (%s). Arquivo rejeitado.\n' "$asset" "$tag"
      return 1
    }
  done

  mkdir -p "$destination" || {
    printf '  AVISO: não foi possível criar o cache %s.\n' "$destination"
    return 1
  }
  for asset in "$@"; do
    if [ -f "$group_tmp/$asset" ]; then
      mv "$group_tmp/$asset" "$destination/$asset" || {
        printf '  AVISO: não foi possível guardar %s no cache.\n' "$asset"
        return 1
      }
    fi
  done
  if [ ! -f "$destination/SHA256SUMS" ]; then
    cp "$sums_file" "$destination/SHA256SUMS" || {
      printf '  AVISO: não foi possível guardar SHA256SUMS no cache.\n'
      return 1
    }
  fi
  return 0
}

printf '\nPreparando worktrees isoladas em: %s\n' "$PR_ROOT"
while IFS=$'\t' read -r PR_NUMBER HEAD_SHA HEAD_REF TITLE; do
  [ -n "$PR_NUMBER" ] || continue
  [[ "$PR_NUMBER" =~ ^[0-9]+$ && "$HEAD_SHA" =~ ^[0-9a-f]{40}$ ]] || {
    printf 'PR com metadados inválidos ignorada.\n'
    SKIPPED=$((SKIPPED + 1))
    continue
  }

  PR_REF="refs/remotes/origin/pr/$PR_NUMBER"
  FETCHED_SHA="$(git -C "$SOURCE_REPO" rev-parse "$PR_REF^{commit}" 2>/dev/null || true)"
  if [ "$FETCHED_SHA" != "$HEAD_SHA" ]; then
    printf 'PR #%s: ref ausente ou SHA divergente; ignorada.\n' "$PR_NUMBER"
    SKIPPED=$((SKIPPED + 1))
    continue
  fi

  PR_DIR="$PR_ROOT/pr-$PR_NUMBER"
  WORKTREE_READY=0

  if [ -e "$PR_DIR" ]; then
    if [ -f "$PR_DIR/.git" ] || [ -d "$PR_DIR/.git" ]; then
      WT_COMMON="$(git -C "$PR_DIR" rev-parse --path-format=absolute --git-common-dir 2>/dev/null || true)"
      if [ "$WT_COMMON" = "$COMMON_DIR" ]; then
        CURRENT_SHA="$(git -C "$PR_DIR" rev-parse HEAD 2>/dev/null || true)"
        if [ "$CURRENT_SHA" = "$HEAD_SHA" ]; then
          printf 'PR #%s: já está baixada no commit atual.\n' "$PR_NUMBER"
          WORKTREE_READY=1
          ALREADY_CURRENT=$((ALREADY_CURRENT + 1))
        else
          printf 'PR #%s: já existe em outro commit; preservada sem sobrescrever.\n' "$PR_NUMBER"
          SKIPPED=$((SKIPPED + 1))
        fi
      else
        printf 'PR #%s: caminho ocupado por outro repositório; preservado.\n' "$PR_NUMBER"
        SKIPPED=$((SKIPPED + 1))
      fi
    else
      printf 'PR #%s: diretório já existe e não é worktree reconhecida; preservado.\n' "$PR_NUMBER"
      SKIPPED=$((SKIPPED + 1))
    fi
  else
    if git -C "$SOURCE_REPO" worktree add --detach "$PR_DIR" "$PR_REF" >/dev/null; then
      printf 'PR #%s: baixada (%s).\n' "$PR_NUMBER" "$HEAD_REF"
      WORKTREE_READY=1
      CREATED=$((CREATED + 1))
    else
      printf 'PR #%s: falha ao criar worktree; próxima PR continuará.\n' "$PR_NUMBER"
      SKIPPED=$((SKIPPED + 1))
    fi
  fi

  [ "$WORKTREE_READY" -eq 1 ] || continue

  if [ "$RELEASES_AVAILABLE" -eq 1 ]; then
    ARTIFACT_DIR="$PR_ROOT/_artifacts/$HEAD_SHA"
    WHATS_TAG="whatsmeow-test-$HEAD_SHA"
    MEDIA_TAG="chiru-media-engine-$HEAD_SHA"

    if download_asset_group "$WHATS_TAG" "$ARTIFACT_DIR/whatsmeow" "$WHATS_ASSET"; then
      printf '  Binário Whatsmeow: baixado/verificado.\n'
      ASSET_GROUPS_OK=$((ASSET_GROUPS_OK + 1))
    else
      result=$?
      if [ "$result" -eq 2 ]; then
        printf '  Binário Whatsmeow: release exata não publicada.\n'
        ASSET_GROUPS_MISSING=$((ASSET_GROUPS_MISSING + 1))
      else
        printf '  Binário Whatsmeow: falha de validação/download.\n'
        ASSET_GROUPS_FAILED=$((ASSET_GROUPS_FAILED + 1))
      fi
    fi

    if download_asset_group "$MEDIA_TAG" "$ARTIFACT_DIR/media-engine" \
      "$MEDIA_ASSET" "$VULKAN_ASSET" "$MP4_ASSET"; then
      printf '  Media Engine + Vulkan + MP4v2: baixados/verificados.\n'
      ASSET_GROUPS_OK=$((ASSET_GROUPS_OK + 1))
    else
      result=$?
      if [ "$result" -eq 2 ]; then
        printf '  Media Engine: release exata não publicada.\n'
        ASSET_GROUPS_MISSING=$((ASSET_GROUPS_MISSING + 1))
      else
        printf '  Media Engine: pacote incompleto ou falha de validação/download.\n'
        ASSET_GROUPS_FAILED=$((ASSET_GROUPS_FAILED + 1))
      fi
    fi
  fi
done < <(jq -r '.[] | [.number, .head.sha, .head.ref, ((.title // "") | gsub("[\t\r\n]"; " "))] | @tsv' "$TMP_DIR/pulls.json")

printf '\n===== RESUMO =====\n'
printf 'PRs abertas encontradas: %s\n' "$PR_COUNT"
printf 'Worktrees novas: %s\n' "$CREATED"
printf 'Worktrees já atualizadas: %s\n' "$ALREADY_CURRENT"
printf 'PRs preservadas/ignoradas: %s\n' "$SKIPPED"
if [ "$RELEASES_AVAILABLE" -eq 1 ]; then
  printf 'Pacotes de binários baixados/verificados: %s\n' "$ASSET_GROUPS_OK"
  printf 'Releases exatas não publicadas: %s\n' "$ASSET_GROUPS_MISSING"
  printf 'Pacotes incompletos ou com erro: %s\n' "$ASSET_GROUPS_FAILED"
fi
printf '\nFontes: %s/pr-N\n' "$PR_ROOT"
printf 'Cache de binários verificados: %s/_artifacts/COMMIT/{whatsmeow,media-engine}\n' "$PR_ROOT"
printf 'Nenhum .env, banco SQLite, node_modules ou configuração de CPU foi copiado.\n'
printf 'Nenhuma PR foi mesclada e a branch atual do clone principal não foi trocada.\n'
