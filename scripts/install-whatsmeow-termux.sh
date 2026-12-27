#!/data/data/com.termux/files/usr/bin/bash
set -Eeuo pipefail

REPO="chirusanrestart/chiru-san-bot"
API="https://api.github.com/repos/${REPO}"
CLONE_URL="https://github.com/${REPO}.git"
BRANCH="${CHIRU_WHATSMEOW_BRANCH:-feat/chiru-media-engine-go}"
TARGET="${HOME}/chiru-whatsmeow-test"
API_HEADERS=(-H "Accept: application/vnd.github+json" -H "X-GitHub-Api-Version: 2022-11-28")
UPDATE_MODE=0

fail() {
  printf '\nERRO: %s\n' "$*" >&2
  exit 1
}

need_command() {
  command -v "$1" >/dev/null 2>&1 || fail "Comando '$1' não encontrado. Instale-o com: pkg install $2"
}

api_get() {
  local url="$1"
  local output="$2"
  local status
  status="$(curl -sS -L "${API_HEADERS[@]}" -o "$output" -w '%{http_code}' "$url")" ||
    fail "Falha de rede ao consultar a API pública do GitHub."
  [ "$status" = "200" ] ||
    fail "A API pública do GitHub respondeu HTTP $status. Verifique a conexão e tente novamente mais tarde."
}

usage() {
  cat <<'EOF'
Uso:
  bash install-whatsmeow-termux.sh
  bash install-whatsmeow-termux.sh --update

Sem argumentos, prepara a cópia isolada quando ela ainda não existe.
Com --update, atualiza uma cópia criada por este instalador, preservando .env,
bancos SQLite e outros arquivos locais não rastreados pelo Git.
Por padrão, usa feat/chiru-media-engine-go (Mega PR #53). Para testar outra branch, defina CHIRU_WHATSMEOW_BRANCH.
Alterações locais em arquivos rastreados fazem a atualização parar sem sobrescrever.
EOF
}

if [ "${1:-}" = "--help" ] || [ "${1:-}" = "-h" ]; then
  usage
  exit 0
fi
if [ "${1:-}" = "--update" ]; then
  UPDATE_MODE=1
  shift
fi
[ "$#" -eq 0 ] || {
  usage >&2
  fail "Argumento desconhecido."
}

printf '== Preparando o ambiente completo de teste do Chiru no Termux ==\n'

need_command pkg pkg
MISSING_PACKAGES=()
command -v git >/dev/null 2>&1 || MISSING_PACKAGES+=(git)
command -v curl >/dev/null 2>&1 || MISSING_PACKAGES+=(curl)
command -v jq >/dev/null 2>&1 || MISSING_PACKAGES+=(jq)
command -v node >/dev/null 2>&1 || MISSING_PACKAGES+=(nodejs-lts)
command -v npm >/dev/null 2>&1 || MISSING_PACKAGES+=(nodejs-lts)

if [ "${#MISSING_PACKAGES[@]}" -gt 0 ]; then
  printf 'Instalando dependências ausentes do Termux: %s\n' "${MISSING_PACKAGES[*]}"
  pkg install -y "${MISSING_PACKAGES[@]}" ||
    fail "Não foi possível instalar as dependências pelo Termux."
fi

need_command git git
need_command curl curl
need_command jq jq
need_command node nodejs-lts
need_command npm nodejs-lts
need_command dpkg dpkg
need_command sha256sum coreutils

node -e '
  const [major, minor] = process.versions.node.split(".").map(Number);
  if (major < 22 || (major === 22 && minor < 13)) {
    console.error("Node.js 22.13 ou superior é obrigatório. Node.js atual: " + process.version);
    process.exit(1);
  }
' || fail "Atualize o Node.js para a versão 22.13 ou superior (Node.js 24 LTS recomendado)."

EXISTING_TARGET=0
if [ -e "$TARGET" ]; then
  [ "$UPDATE_MODE" -eq 1 ] ||
    fail "A pasta $TARGET já existe. Para atualizar sem apagar .env e bancos locais, execute: bash install-whatsmeow-termux.sh --update"
  [ -d "$TARGET/.git" ] ||
    fail "A pasta existente não é um clone Git reconhecido. Não vou sobrescrever uma instalação desconhecida."
  ORIGIN="$(git -C "$TARGET" remote get-url origin 2>/dev/null)" ||
    fail "Não foi possível identificar o repositório remoto da instalação existente."
  case "$ORIGIN" in
    "$CLONE_URL"|"https://github.com/${REPO}"|"git@github.com:${REPO}.git")
      ;;
    *)
      fail "A pasta existente aponta para outro remoto ($ORIGIN). Nenhum arquivo foi alterado."
      ;;
  esac
  if ! git -C "$TARGET" diff --quiet -- . ':(exclude)scripts/install-whatsmeow-termux.sh' ||
     ! git -C "$TARGET" diff --cached --quiet -- . ':(exclude)scripts/install-whatsmeow-termux.sh'; then
    fail "Há alterações locais em arquivos rastreados pelo Git (exceto este instalador). Salve-as ou reverta-as antes de atualizar; nada foi sobrescrito."
  fi
  EXISTING_TARGET=1
  printf 'Instalação existente reconhecida. .env e arquivos de dados locais serão preservados.\n'
elif [ "$UPDATE_MODE" -eq 1 ]; then
  printf 'A cópia de teste ainda não existe; --update fará uma instalação inicial.\n'
fi

ARCH="$(dpkg --print-architecture)"
case "$ARCH" in
  aarch64|arm64)
    BINARY_NAME="whatsmeow-android-arm64"
    MEDIA_ENGINE_BINARY_NAME="chiru-media-engine-android-arm64"
    VULKAN_HELPER_BINARY_NAME="chiru-media-vulkan-android-arm64"
    RUST_BINARY_NAME="chiru-http-probe-android-arm64"
    UTLS_BINARY_NAME="chiru-utls-bridge-android-arm64"
    INSTALL_CUSTOM_RUBY=0
    ;;
  arm|armv7|armv7l)
    BINARY_NAME="whatsmeow-android-armv7"
    MEDIA_ENGINE_BINARY_NAME="chiru-media-engine-android-armv7"
    VULKAN_HELPER_BINARY_NAME="chiru-media-vulkan-android-armv7"
    RUST_BINARY_NAME="chiru-http-probe-android-armv7"
    UTLS_BINARY_NAME="chiru-utls-bridge-android-armv7"
    INSTALL_CUSTOM_RUBY=1
    ;;
  *)
    fail "Arquitetura Termux não suportada: $ARCH. Esperado: aarch64 ou arm."
    ;;
esac

printf 'Arquitetura detectada: %s\n' "$ARCH"
printf 'Binário escolhido: %s\n' "$BINARY_NAME"

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

printf 'Consultando o commit atual da branch de teste...\n'
COMMIT="$(git ls-remote "$CLONE_URL" "refs/heads/$BRANCH" | cut -f1)" ||
  fail "Não foi possível consultar a branch pública $BRANCH."
[[ "$COMMIT" =~ ^[0-9a-f]{40}$ ]] ||
  fail "O GitHub não retornou um commit válido para a branch $BRANCH."

printf 'Commit do código e do binário: %s\n' "$COMMIT"

RELEASE_TAG="whatsmeow-test-$COMMIT"
RELEASE_JSON="$TMP_DIR/release.json"
printf 'Consultando a publicação pública da compilação...\n'
RELEASE_STATUS="$(curl -sS -L "${API_HEADERS[@]}" -o "$RELEASE_JSON" -w '%{http_code}' "$API/releases/tags/$RELEASE_TAG")" ||
  fail "Falha de rede ao consultar a API pública do GitHub."

if [ "$RELEASE_STATUS" = "404" ]; then
  # GitHub pode retornar 404 no endpoint por tag mesmo quando a release já
  # aparece na listagem pública. Tenta localizar a mesma tag pela coleção.
  printf 'Endpoint por tag retornou 404; procurando a mesma tag na lista pública...\n'
  api_get "$API/releases?per_page=100" "$TMP_DIR/releases.json"
  jq -e --arg tag "$RELEASE_TAG" '
    .[] | select(.tag_name == $tag)
  ' "$TMP_DIR/releases.json" > "$RELEASE_JSON" ||
    fail "A compilação $RELEASE_TAG não aparece na lista pública de releases."
elif [ "$RELEASE_STATUS" != "200" ]; then
  fail "A API pública do GitHub respondeu HTTP $RELEASE_STATUS ao consultar a release."
fi

BINARY_URL="$(jq -er --arg name "$BINARY_NAME" '
  .assets[] | select(.name == $name) | .browser_download_url
' "$RELEASE_JSON" 2>/dev/null)" ||
  fail "A compilação foi encontrada, mas o binário ainda não foi publicado. Aguarde o job 'Publish public Termux test binaries' terminar e execute novamente."

CHECKSUM_URL="$(jq -er '
  .assets[] | select(.name == "SHA256SUMS") | .browser_download_url
' "$RELEASE_JSON" 2>/dev/null)" ||
  fail "A publicação não contém o arquivo de checksums. Não vou instalar um binário sem validação."

printf 'Baixando o binário público %s...\n' "$BINARY_NAME"
curl -fLsS "$BINARY_URL" -o "$TMP_DIR/$BINARY_NAME" ||
  fail "Não foi possível baixar o binário público da release."

curl -fLsS "$CHECKSUM_URL" -o "$TMP_DIR/SHA256SUMS" ||
  fail "Não foi possível baixar o arquivo de checksums."

EXPECTED_SHA256="$(
  awk -v name="$BINARY_NAME" '
    NF >= 2 {
      filename = $NF
      sub(/\r$/, "", filename)
      sub(/^\*/, "", filename)
      while ((slash = index(filename, "/")) > 0) {
        filename = substr(filename, slash + 1)
      }
      if (filename == name) {
        print $1
        exit
      }
    }
  ' "$TMP_DIR/SHA256SUMS"
)"
[[ "$EXPECTED_SHA256" =~ ^[[:xdigit:]]{64}$ ]] ||
  fail "O checksum do binário $BINARY_NAME não foi encontrado ou é inválido."

ACTUAL_SHA256="$(sha256sum "$TMP_DIR/$BINARY_NAME" | cut -d ' ' -f 1)"
[ "$ACTUAL_SHA256" = "$EXPECTED_SHA256" ] ||
  fail "O checksum do binário não confere. O arquivo baixado foi rejeitado."

MEDIA_ENGINE_RELEASE_TAG="chiru-media-engine-$COMMIT"
MEDIA_ENGINE_RELEASE_JSON="$TMP_DIR/media-engine-release.json"
printf 'Consultando o motor multimídia compilado para o mesmo commit...\n'
MEDIA_ENGINE_RELEASE_STATUS="$(curl -sS -L "${API_HEADERS[@]}" -o "$MEDIA_ENGINE_RELEASE_JSON" -w '%{http_code}' "$API/releases/tags/$MEDIA_ENGINE_RELEASE_TAG")" ||
  fail "Falha de rede ao consultar a release do Chiru Media Engine."

if [ "$MEDIA_ENGINE_RELEASE_STATUS" = "404" ]; then
  printf 'Release por tag ainda não localizada; consultando a lista pública...\n'
  api_get "$API/releases?per_page=100" "$TMP_DIR/media-engine-releases.json"
  jq -e --arg tag "$MEDIA_ENGINE_RELEASE_TAG" '
    .[] | select(.tag_name == $tag)
  ' "$TMP_DIR/media-engine-releases.json" > "$MEDIA_ENGINE_RELEASE_JSON" ||
    fail "A compilação do motor multimídia $MEDIA_ENGINE_RELEASE_TAG ainda não foi publicada."
elif [ "$MEDIA_ENGINE_RELEASE_STATUS" != "200" ]; then
  fail "A API pública do GitHub respondeu HTTP $MEDIA_ENGINE_RELEASE_STATUS ao consultar o motor multimídia."
fi

MEDIA_ENGINE_BINARY_URL="$(jq -er --arg name "$MEDIA_ENGINE_BINARY_NAME" '
  .assets[] | select(.name == $name) | .browser_download_url
' "$MEDIA_ENGINE_RELEASE_JSON" 2>/dev/null)" ||
  fail "A release foi encontrada, mas não contém $MEDIA_ENGINE_BINARY_NAME."

MEDIA_ENGINE_CHECKSUM_URL="$(jq -er '
  .assets[] | select(.name == "SHA256SUMS") | .browser_download_url
' "$MEDIA_ENGINE_RELEASE_JSON" 2>/dev/null)" ||
  fail "A release do motor multimídia não contém SHA256SUMS."

printf 'Baixando o motor multimídia %s...\n' "$MEDIA_ENGINE_BINARY_NAME"
curl -fLsS "$MEDIA_ENGINE_BINARY_URL" -o "$TMP_DIR/$MEDIA_ENGINE_BINARY_NAME" ||
  fail "Não foi possível baixar o motor multimídia."

curl -fLsS "$MEDIA_ENGINE_CHECKSUM_URL" -o "$TMP_DIR/media-engine-SHA256SUMS" ||
  fail "Não foi possível baixar o checksum do motor multimídia."

EXPECTED_MEDIA_ENGINE_SHA256="$(
  awk -v name="$MEDIA_ENGINE_BINARY_NAME" '
    NF >= 2 {
      filename = $NF
      sub(/\r$/, "", filename)
      sub(/^\*/, "", filename)
      while ((slash = index(filename, "/")) > 0) {
        filename = substr(filename, slash + 1)
      }
      if (filename == name) {
        print $1
        exit
      }
    }
  ' "$TMP_DIR/media-engine-SHA256SUMS"
)"
[[ "$EXPECTED_MEDIA_ENGINE_SHA256" =~ ^[[:xdigit:]]{64}$ ]] ||
  fail "O checksum do motor multimídia está ausente ou inválido."

ACTUAL_MEDIA_ENGINE_SHA256="$(sha256sum "$TMP_DIR/$MEDIA_ENGINE_BINARY_NAME" | cut -d ' ' -f 1)"
[ "$ACTUAL_MEDIA_ENGINE_SHA256" = "$EXPECTED_MEDIA_ENGINE_SHA256" ] ||
  fail "O checksum do motor multimídia não confere. O arquivo foi rejeitado."

VULKAN_HELPER_URL="$(jq -er --arg name "$VULKAN_HELPER_BINARY_NAME" '
  .assets[] | select(.name == $name) | .browser_download_url
' "$MEDIA_ENGINE_RELEASE_JSON" 2>/dev/null)" ||
  fail "A release do Media Engine ainda não contém $VULKAN_HELPER_BINARY_NAME."

printf 'Baixando o helper Vulkan %s...\n' "$VULKAN_HELPER_BINARY_NAME"
curl -fLsS "$VULKAN_HELPER_URL" -o "$TMP_DIR/$VULKAN_HELPER_BINARY_NAME" ||
  fail "Não foi possível baixar o helper Vulkan."

EXPECTED_VULKAN_SHA256="$(
  awk -v name="$VULKAN_HELPER_BINARY_NAME" '
    NF >= 2 {
      filename = $NF
      sub(/\r$/, "", filename)
      sub(/^\*/, "", filename)
      while ((slash = index(filename, "/")) > 0) {
        filename = substr(filename, slash + 1)
      }
      if (filename == name) {
        print $1
        exit
      }
    }
  ' "$TMP_DIR/media-engine-SHA256SUMS"
)"
[[ "$EXPECTED_VULKAN_SHA256" =~ ^[[:xdigit:]]{64}$ ]] ||
  fail "O checksum do helper Vulkan está ausente ou inválido."

ACTUAL_VULKAN_SHA256="$(sha256sum "$TMP_DIR/$VULKAN_HELPER_BINARY_NAME" | cut -d ' ' -f 1)"
[ "$ACTUAL_VULKAN_SHA256" = "$EXPECTED_VULKAN_SHA256" ] ||
  fail "O checksum do helper Vulkan não confere. O arquivo foi rejeitado."



RUST_RELEASE_TAG="chiru-rust-probe-$COMMIT"
RUST_RELEASE_JSON="$TMP_DIR/rust-release.json"
printf 'Consultando o binário Rust pré-compilado...\n'
RUST_RELEASE_STATUS="$(curl -sS -L "${API_HEADERS[@]}" -o "$RUST_RELEASE_JSON" -w '%{http_code}' "$API/releases/tags/$RUST_RELEASE_TAG")" ||
  fail "Falha de rede ao consultar a release do teste Rust."

if [ "$RUST_RELEASE_STATUS" = "404" ]; then
  api_get "$API/releases?per_page=100" "$TMP_DIR/rust-releases.json"
  jq -e --arg tag "$RUST_RELEASE_TAG" '.[] | select(.tag_name == $tag)' "$TMP_DIR/rust-releases.json" > "$RUST_RELEASE_JSON" ||
    fail "A compilação Rust $RUST_RELEASE_TAG ainda não foi publicada. Aguarde o workflow Rust terminar e execute novamente."
elif [ "$RUST_RELEASE_STATUS" != "200" ]; then
  fail "A API pública do GitHub respondeu HTTP $RUST_RELEASE_STATUS ao consultar o binário Rust."
fi

RUST_BINARY_URL="$(jq -er --arg name "$RUST_BINARY_NAME" '.assets[] | select(.name == $name) | .browser_download_url' "$RUST_RELEASE_JSON" 2>/dev/null)" ||
  fail "A release Rust não contém $RUST_BINARY_NAME."
RUST_CHECKSUM_URL="$(jq -er '.assets[] | select(.name == "SHA256SUMS") | .browser_download_url' "$RUST_RELEASE_JSON" 2>/dev/null)" ||
  fail "A release Rust não contém SHA256SUMS."

printf 'Baixando o teste Rust %s...\n' "$RUST_BINARY_NAME"
curl -fLsS "$RUST_BINARY_URL" -o "$TMP_DIR/$RUST_BINARY_NAME" ||
  fail "Não foi possível baixar o binário Rust."
curl -fLsS "$RUST_CHECKSUM_URL" -o "$TMP_DIR/rust-SHA256SUMS" ||
  fail "Não foi possível baixar os checksums Rust."

EXPECTED_RUST_SHA256="$(awk -v name="$RUST_BINARY_NAME" '
  NF >= 2 {
    filename = $NF
    sub(/\r$/, "", filename)
    sub(/^\*/, "", filename)
    while ((slash = index(filename, "/")) > 0) filename = substr(filename, slash + 1)
    if (filename == name) { print $1; exit }
  }
' "$TMP_DIR/rust-SHA256SUMS")"
[[ "$EXPECTED_RUST_SHA256" =~ ^[[:xdigit:]]{64}$ ]] ||
  fail "O checksum do binário Rust está ausente ou inválido."
ACTUAL_RUST_SHA256="$(sha256sum "$TMP_DIR/$RUST_BINARY_NAME" | cut -d ' ' -f 1)"
[ "$ACTUAL_RUST_SHA256" = "$EXPECTED_RUST_SHA256" ] ||
  fail "O checksum do binário Rust não confere. O arquivo foi rejeitado."




INSTALL_UTLS_BRIDGE=0
if [ "$EXISTING_TARGET" -eq 1 ] && [ -f "$TARGET/.env" ] &&
   grep -Eq '^(CHIRU_UTLS_YTDLP|CHIRU_WREQ_YTDLP)=1$' "$TARGET/.env"; then
  INSTALL_UTLS_BRIDGE=1
fi

if [ "$INSTALL_UTLS_BRIDGE" -eq 1 ]; then
  UTLS_RELEASE_TAG="chiru-utls-bridge-$COMMIT"
  UTLS_RELEASE_JSON="$TMP_DIR/utls-release.json"
  printf 'Consultando a ponte yt-dlp/uTLS Go pré-compilada...\n'
  UTLS_RELEASE_STATUS="$(curl -sS -L "${API_HEADERS[@]}" -o "$UTLS_RELEASE_JSON" -w '%{http_code}' "$API/releases/tags/$UTLS_RELEASE_TAG")" ||
    fail "Falha de rede ao consultar a release da ponte Go uTLS."

  if [ "$UTLS_RELEASE_STATUS" = "404" ]; then
    api_get "$API/releases?per_page=100" "$TMP_DIR/utls-releases.json"
    jq -e --arg tag "$UTLS_RELEASE_TAG" '.[] | select(.tag_name == $tag)' "$TMP_DIR/utls-releases.json" > "$UTLS_RELEASE_JSON" ||
      fail "A compilação da ponte Go uTLS $UTLS_RELEASE_TAG ainda não foi publicada. Aguarde o workflow Go uTLS yt-dlp bridge terminar e execute novamente."
  elif [ "$UTLS_RELEASE_STATUS" != "200" ]; then
    fail "A API pública do GitHub respondeu HTTP $UTLS_RELEASE_STATUS ao consultar a ponte Go uTLS."
  fi

  UTLS_BINARY_URL="$(jq -er --arg name "$UTLS_BINARY_NAME" '.assets[] | select(.name == $name) | .browser_download_url' "$UTLS_RELEASE_JSON" 2>/dev/null)" ||
    fail "A release da ponte Go uTLS não contém $UTLS_BINARY_NAME."
  UTLS_CHECKSUM_URL="$(jq -er '.assets[] | select(.name == "SHA256SUMS") | .browser_download_url' "$UTLS_RELEASE_JSON" 2>/dev/null)" ||
    fail "A release da ponte Go uTLS não contém SHA256SUMS."

  printf 'Baixando a ponte Go uTLS %s...\n' "$UTLS_BINARY_NAME"
  curl -fLsS "$UTLS_BINARY_URL" -o "$TMP_DIR/$UTLS_BINARY_NAME" ||
    fail "Não foi possível baixar a ponte Go uTLS."
  curl -fLsS "$UTLS_CHECKSUM_URL" -o "$TMP_DIR/utls-SHA256SUMS" ||
    fail "Não foi possível baixar os checksums da ponte Go uTLS."

  EXPECTED_UTLS_SHA256="$(awk -v name="$UTLS_BINARY_NAME" '
    NF >= 2 {
      filename = $NF
      sub(/\r$/, "", filename)
      sub(/^\*/, "", filename)
      while ((slash = index(filename, "/")) > 0) filename = substr(filename, slash + 1)
      if (filename == name) { print $1; exit }
    }
  ' "$TMP_DIR/utls-SHA256SUMS")"
  [[ "$EXPECTED_UTLS_SHA256" =~ ^[[:xdigit:]]{64}$ ]] ||
    fail "O checksum da ponte Go uTLS está ausente ou inválido."
  ACTUAL_UTLS_SHA256="$(sha256sum "$TMP_DIR/$UTLS_BINARY_NAME" | cut -d ' ' -f 1)"
  [ "$ACTUAL_UTLS_SHA256" = "$EXPECTED_UTLS_SHA256" ] ||
    fail "O checksum da ponte Go uTLS não confere. O arquivo foi rejeitado."
fi

if [ "$INSTALL_CUSTOM_RUBY" -eq 1 ]; then
  RUBY_RELEASE_TAG="chiru-ruby-termux-$COMMIT"
  RUBY_RELEASE_JSON="$TMP_DIR/ruby-release.json"
  printf 'Consultando o pacote Ruby Termux ARMv7 pré-compilado...\n'
  RUBY_RELEASE_STATUS="$(curl -sS -L "${API_HEADERS[@]}" -o "$RUBY_RELEASE_JSON" -w '%{http_code}' "$API/releases/tags/$RUBY_RELEASE_TAG")" ||
    fail "Falha de rede ao consultar a release Ruby Termux."

  if [ "$RUBY_RELEASE_STATUS" = "404" ]; then
    api_get "$API/releases?per_page=100" "$TMP_DIR/ruby-releases.json"
    jq -e --arg tag "$RUBY_RELEASE_TAG" '.[] | select(.tag_name == $tag)' "$TMP_DIR/ruby-releases.json" > "$RUBY_RELEASE_JSON" ||
      fail "O pacote Ruby ARMv7 $RUBY_RELEASE_TAG ainda não foi publicado. Aguarde o workflow Ruby terminar e execute novamente."
  elif [ "$RUBY_RELEASE_STATUS" != "200" ]; then
    fail "A API pública do GitHub respondeu HTTP $RUBY_RELEASE_STATUS ao consultar o pacote Ruby."
  fi

  RUBY_PACKAGE_URL="$(jq -er '.assets[] | select(.name == "ruby-termux-armv7.deb") | .browser_download_url' "$RUBY_RELEASE_JSON" 2>/dev/null)" ||
    fail "A release Ruby não contém ruby-termux-armv7.deb."
  RUBY_CHECKSUM_URL="$(jq -er '.assets[] | select(.name == "SHA256SUMS") | .browser_download_url' "$RUBY_RELEASE_JSON" 2>/dev/null)" ||
    fail "A release Ruby não contém SHA256SUMS."

  curl -fLsS "$RUBY_PACKAGE_URL" -o "$TMP_DIR/ruby-termux-armv7.deb" ||
    fail "Não foi possível baixar o pacote Ruby ARMv7."
  curl -fLsS "$RUBY_CHECKSUM_URL" -o "$TMP_DIR/ruby-SHA256SUMS" ||
    fail "Não foi possível baixar o checksum Ruby."

  EXPECTED_RUBY_SHA256="$(awk '$2 == "ruby-termux-armv7.deb" { print $1; exit }' "$TMP_DIR/ruby-SHA256SUMS")"
  [[ "$EXPECTED_RUBY_SHA256" =~ ^[[:xdigit:]]{64}$ ]] ||
    fail "O checksum do pacote Ruby está ausente ou inválido."
  ACTUAL_RUBY_SHA256="$(sha256sum "$TMP_DIR/ruby-termux-armv7.deb" | cut -d ' ' -f 1)"
  [ "$ACTUAL_RUBY_SHA256" = "$EXPECTED_RUBY_SHA256" ] ||
    fail "O checksum do pacote Ruby não confere. O pacote foi rejeitado."
fi



if [ "$EXISTING_TARGET" -eq 1 ]; then
  ENV_BACKUP=""
  if [ -f "$TARGET/.env" ]; then
    ENV_BACKUP="$TMP_DIR/user.env"
    cp -p "$TARGET/.env" "$ENV_BACKUP"
  fi

  printf 'Buscando o commit exato da branch remota...\n'
  git -C "$TARGET" fetch --quiet --filter=blob:none origin "refs/heads/$BRANCH" ||
    fail "Não foi possível buscar a branch remota. A instalação existente foi mantida."

  FETCHED_COMMIT="$(git -C "$TARGET" rev-parse FETCH_HEAD)"
  [ "$FETCHED_COMMIT" = "$COMMIT" ] ||
    fail "A branch avançou durante a atualização (esperado $COMMIT, recebido $FETCHED_COMMIT). Execute o instalador novamente."

  CURRENT_HEAD="$(git -C "$TARGET" rev-parse HEAD)"
  if git -C "$TARGET" merge-base --is-ancestor "$COMMIT" "$CURRENT_HEAD"; then
    printf 'O commit remoto já está integrado. Preservando o histórico e o código atual.\n'
  elif git -C "$TARGET" merge-base --is-ancestor "$CURRENT_HEAD" "$COMMIT"; then
    printf 'Atualizando somente os arquivos rastreados pelo Git...\n'
    git -C "$TARGET" checkout --detach "$COMMIT" ||
      fail "O Git não conseguiu trocar para o commit novo. Arquivos não rastreados não foram limpos."
  else
    COMMON_BASE="$(git -C "$TARGET" merge-base "$CURRENT_HEAD" "$COMMIT")"
    if [ -n "$COMMON_BASE" ] &&
       git -C "$TARGET" diff --quiet "$COMMON_BASE" "$COMMIT" -- . ':(exclude)scripts/install-whatsmeow-termux.sh'; then
      printf 'A branch remota contém somente atualizações do instalador desde o código já integrado. Preservando o merge local.\n'
    else
      fail "Os históricos divergem ou incluem mudanças de código não integradas. Nenhum commit será descartado."
    fi
  fi
  if [ -n "$ENV_BACKUP" ]; then
    cp -p "$ENV_BACKUP" "$TARGET/.env"
  fi
else
  printf 'Baixando o código-fonte do mesmo commit...\n'
  git clone --filter=blob:none --single-branch --branch "$BRANCH" "$CLONE_URL" "$TARGET"
  FETCHED_COMMIT="$(git -C "$TARGET" rev-parse HEAD)"
  [ "$FETCHED_COMMIT" = "$COMMIT" ] ||
    fail "A branch avançou durante a instalação (esperado $COMMIT, recebido $FETCHED_COMMIT). Execute o instalador novamente."
  git -C "$TARGET" checkout --detach "$COMMIT"
fi

mkdir -p "$TARGET/whatsmeow/dist" "$TARGET/media-engine/dist" "$TARGET/data"
install -m 700 "$TMP_DIR/$BINARY_NAME" "$TARGET/whatsmeow/dist/whatsmeow"
install -m 700 "$TMP_DIR/$MEDIA_ENGINE_BINARY_NAME" "$TARGET/media-engine/dist/chiru-media-engine"
install -m 700 "$TMP_DIR/$VULKAN_HELPER_BINARY_NAME" "$TARGET/media-engine/dist/chiru-media-vulkan"
mkdir -p "$TARGET/experiments/wreq-armv7/dist"
install -m 700 "$TMP_DIR/$RUST_BINARY_NAME" "$TARGET/experiments/wreq-armv7/dist/chiru-http-probe"
if [ "$INSTALL_UTLS_BRIDGE" -eq 1 ]; then
  mkdir -p "$TARGET/experiments/wreq-ytdlp-bridge/dist"
  install -m 700 "$TMP_DIR/$UTLS_BINARY_NAME" "$TARGET/experiments/wreq-ytdlp-bridge/dist/chiru-utls-bridge"
  rm -f "$TARGET/experiments/wreq-ytdlp-bridge/dist/chiru-wreq-bridge"
fi
if [ "$INSTALL_CUSTOM_RUBY" -eq 1 ]; then
  printf 'Instalando o pacote Ruby Termux ARMv7 verificado...\n'
  dpkg -i "$TMP_DIR/ruby-termux-armv7.deb" ||
    apt-get install -f -y ||
    fail "Não foi possível concluir a instalação do pacote Ruby ARMv7."
else
  command -v ruby >/dev/null 2>&1 || pkg install -y ruby ||
    fail "Não foi possível instalar Ruby pelo Termux."
fi
command -v ruby >/dev/null 2>&1 || fail "Ruby não ficou disponível após a instalação."
command -v gem >/dev/null 2>&1 || fail "RubyGems não ficou disponível após a instalação."

ENV_FILE="$TARGET/.env"
[ -f "$ENV_FILE" ] || cp "$TARGET/.env.example" "$ENV_FILE"

set_env() {
  key="$1"
  value="$2"
  if grep -q "^$key=" "$ENV_FILE"; then
    sed -i "s|^$key=.*|$key=$value|" "$ENV_FILE"
  else
    printf '%s=%s\n' "$key" "$value" >> "$ENV_FILE"
  fi
}

set_env "WHATSAPP_ENGINE" "whatsmeow"
set_env "WHATSAPP_GO_BINARY" "whatsmeow/dist/whatsmeow"
set_env "GACHA_DB_FILE" "data/gacha.sqlite"
set_env "AUTH_DB_FILE" "data/auth.sqlite"
set_env "WHATSMEOW_DB_FILE" "data/whatsmeow.sqlite"
set_env "MEDIA_CACHE_DB_FILE" "data/media-cache.sqlite"

if grep -q '^CHIRU_WREQ_YTDLP=1

cd "$TARGET"
printf '\nInstalando dependências Node.js...\n'
npm install --no-audit --no-fund

printf '\nExecutando verificações de sintaxe...\n'
npm run check:syntax

printf '\nExecutando testes de estado e SQLite...\n'
npm run test:state

printf '\nInstalação/atualização preparada com sucesso!\n'
printf 'Código e executável estão juntos em: %s\n' "$TARGET"
printf 'Commit dos binários: %s\n' "$COMMIT"
printf 'Commit do código instalado: %s\n' "$(git -C "$TARGET" rev-parse HEAD)"
printf 'Executável: %s/whatsmeow/dist/whatsmeow\n' "$TARGET"
printf 'Motor Go: %s/media-engine/dist/chiru-media-engine\n' "$TARGET"
printf 'Helper Vulkan: %s/media-engine/dist/chiru-media-vulkan\n' "$TARGET"
printf 'Teste Rust: %s/experiments/wreq-armv7/dist/chiru-http-probe\n' "$TARGET"
printf 'Ponte Go uTLS: %s/experiments/wreq-ytdlp-bridge/dist/chiru-utls-bridge\n' "$TARGET"
printf 'Ponte Go uTLS habilitada: %s\n' "$(grep -q '^CHIRU_UTLS_YTDLP=1
printf 'Ruby instalado: %s\n' "$(ruby --version)"
printf '\nPara iniciar o bot de teste:\n'
printf '  cd "%s"\n' "$TARGET"
printf '  npm start\n'
printf '\nA pasta original ~/chiru-san-bot não foi alterada.\n'
if [ "$EXISTING_TARGET" -eq 1 ]; then
  printf 'Os bancos SQLite e os arquivos locais não rastreados pelo Git foram mantidos.\n'
fi
 "$ENV_FILE"; then
  set_env "CHIRU_UTLS_YTDLP" "1"
  sed -i '/^CHIRU_WREQ_YTDLP=/d' "$ENV_FILE"
fi

if grep -q '^CHIRU_UTLS_YTDLP=1

cd "$TARGET"
printf '\nInstalando dependências Node.js...\n'
npm install --no-audit --no-fund

printf '\nExecutando verificações de sintaxe...\n'
npm run check:syntax

printf '\nExecutando testes de estado e SQLite...\n'
npm run test:state

printf '\nInstalação/atualização preparada com sucesso!\n'
printf 'Código e executável estão juntos em: %s\n' "$TARGET"
printf 'Commit dos binários: %s\n' "$COMMIT"
printf 'Commit do código instalado: %s\n' "$(git -C "$TARGET" rev-parse HEAD)"
printf 'Executável: %s/whatsmeow/dist/whatsmeow\n' "$TARGET"
printf 'Motor Go: %s/media-engine/dist/chiru-media-engine\n' "$TARGET"
printf 'Helper Vulkan: %s/media-engine/dist/chiru-media-vulkan\n' "$TARGET"
printf 'Teste Rust: %s/experiments/wreq-armv7/dist/chiru-http-probe\n' "$TARGET"
printf 'Ponte wreq: %s/experiments/wreq-ytdlp-bridge/dist/chiru-wreq-bridge\n' "$TARGET"
printf 'Ponte wreq habilitada: %s\n' "$(grep -q '^CHIRU_WREQ_YTDLP=1$' "$ENV_FILE" && echo sim || echo não)"
printf 'Ruby instalado: %s\n' "$(ruby --version)"
printf '\nPara iniciar o bot de teste:\n'
printf '  cd "%s"\n' "$TARGET"
printf '  npm start\n'
printf '\nA pasta original ~/chiru-san-bot não foi alterada.\n'
if [ "$EXISTING_TARGET" -eq 1 ]; then
  printf 'Os bancos SQLite e os arquivos locais não rastreados pelo Git foram mantidos.\n'
fi
 "$ENV_FILE"; then
  printf 'Ponte Go uTLS ativada no .env: instalando Python e yt-dlp para o adaptador...\n'
  pkg install -y python python-yt-dlp ||
    fail "Não foi possível instalar Python e python-yt-dlp pelo Termux."
  command -v python3 >/dev/null 2>&1 ||
    fail "python3 não ficou disponível após a instalação."
  python3 -c '
import sys
import yt_dlp
from yt_dlp.version import __version__
expected = "2026.12.12"
if __version__ != expected:
    print(f"yt-dlp esperado: {expected}; instalado: {__version__}", file=sys.stderr)
    sys.exit(1)
' || fail "A ponte Go uTLS exige o módulo yt-dlp 2026.12.12. Atualize o pacote Termux python-yt-dlp antes de ativá-la."
fi

cd "$TARGET"
printf '\nInstalando dependências Node.js...\n'
npm install --no-audit --no-fund

printf '\nExecutando verificações de sintaxe...\n'
npm run check:syntax

printf '\nExecutando testes de estado e SQLite...\n'
npm run test:state

printf '\nInstalação/atualização preparada com sucesso!\n'
printf 'Código e executável estão juntos em: %s\n' "$TARGET"
printf 'Commit dos binários: %s\n' "$COMMIT"
printf 'Commit do código instalado: %s\n' "$(git -C "$TARGET" rev-parse HEAD)"
printf 'Executável: %s/whatsmeow/dist/whatsmeow\n' "$TARGET"
printf 'Motor Go: %s/media-engine/dist/chiru-media-engine\n' "$TARGET"
printf 'Helper Vulkan: %s/media-engine/dist/chiru-media-vulkan\n' "$TARGET"
printf 'Teste Rust: %s/experiments/wreq-armv7/dist/chiru-http-probe\n' "$TARGET"
printf 'Ponte wreq: %s/experiments/wreq-ytdlp-bridge/dist/chiru-wreq-bridge\n' "$TARGET"
printf 'Ponte wreq habilitada: %s\n' "$(grep -q '^CHIRU_WREQ_YTDLP=1$' "$ENV_FILE" && echo sim || echo não)"
printf 'Ruby instalado: %s\n' "$(ruby --version)"
printf '\nPara iniciar o bot de teste:\n'
printf '  cd "%s"\n' "$TARGET"
printf '  npm start\n'
printf '\nA pasta original ~/chiru-san-bot não foi alterada.\n'
if [ "$EXISTING_TARGET" -eq 1 ]; then
  printf 'Os bancos SQLite e os arquivos locais não rastreados pelo Git foram mantidos.\n'
fi
 "$ENV_FILE" && echo sim || echo não)"
printf 'Ruby instalado: %s\n' "$(ruby --version)"
printf '\nPara iniciar o bot de teste:\n'
printf '  cd "%s"\n' "$TARGET"
printf '  npm start\n'
printf '\nA pasta original ~/chiru-san-bot não foi alterada.\n'
if [ "$EXISTING_TARGET" -eq 1 ]; then
  printf 'Os bancos SQLite e os arquivos locais não rastreados pelo Git foram mantidos.\n'
fi
 "$ENV_FILE"; then
  set_env "CHIRU_UTLS_YTDLP" "1"
  sed -i '/^CHIRU_WREQ_YTDLP=/d' "$ENV_FILE"
fi

if grep -q '^CHIRU_UTLS_YTDLP=1

cd "$TARGET"
printf '\nInstalando dependências Node.js...\n'
npm install --no-audit --no-fund

printf '\nExecutando verificações de sintaxe...\n'
npm run check:syntax

printf '\nExecutando testes de estado e SQLite...\n'
npm run test:state

printf '\nInstalação/atualização preparada com sucesso!\n'
printf 'Código e executável estão juntos em: %s\n' "$TARGET"
printf 'Commit dos binários: %s\n' "$COMMIT"
printf 'Commit do código instalado: %s\n' "$(git -C "$TARGET" rev-parse HEAD)"
printf 'Executável: %s/whatsmeow/dist/whatsmeow\n' "$TARGET"
printf 'Motor Go: %s/media-engine/dist/chiru-media-engine\n' "$TARGET"
printf 'Helper Vulkan: %s/media-engine/dist/chiru-media-vulkan\n' "$TARGET"
printf 'Teste Rust: %s/experiments/wreq-armv7/dist/chiru-http-probe\n' "$TARGET"
printf 'Ponte wreq: %s/experiments/wreq-ytdlp-bridge/dist/chiru-wreq-bridge\n' "$TARGET"
printf 'Ponte wreq habilitada: %s\n' "$(grep -q '^CHIRU_WREQ_YTDLP=1$' "$ENV_FILE" && echo sim || echo não)"
printf 'Ruby instalado: %s\n' "$(ruby --version)"
printf '\nPara iniciar o bot de teste:\n'
printf '  cd "%s"\n' "$TARGET"
printf '  npm start\n'
printf '\nA pasta original ~/chiru-san-bot não foi alterada.\n'
if [ "$EXISTING_TARGET" -eq 1 ]; then
  printf 'Os bancos SQLite e os arquivos locais não rastreados pelo Git foram mantidos.\n'
fi
 "$ENV_FILE"; then
  printf 'Ponte Go uTLS ativada no .env: instalando Python e yt-dlp para o adaptador...\n'
  pkg install -y python python-yt-dlp ||
    fail "Não foi possível instalar Python e python-yt-dlp pelo Termux."
  command -v python3 >/dev/null 2>&1 ||
    fail "python3 não ficou disponível após a instalação."
  python3 -c '
import sys
import yt_dlp
from yt_dlp.version import __version__
expected = "2026.12.12"
if __version__ != expected:
    print(f"yt-dlp esperado: {expected}; instalado: {__version__}", file=sys.stderr)
    sys.exit(1)
' || fail "A ponte Go uTLS exige o módulo yt-dlp 2026.12.12. Atualize o pacote Termux python-yt-dlp antes de ativá-la."
fi

cd "$TARGET"
printf '\nInstalando dependências Node.js...\n'
npm install --no-audit --no-fund

printf '\nExecutando verificações de sintaxe...\n'
npm run check:syntax

printf '\nExecutando testes de estado e SQLite...\n'
npm run test:state

printf '\nInstalação/atualização preparada com sucesso!\n'
printf 'Código e executável estão juntos em: %s\n' "$TARGET"
printf 'Commit dos binários: %s\n' "$COMMIT"
printf 'Commit do código instalado: %s\n' "$(git -C "$TARGET" rev-parse HEAD)"
printf 'Executável: %s/whatsmeow/dist/whatsmeow\n' "$TARGET"
printf 'Motor Go: %s/media-engine/dist/chiru-media-engine\n' "$TARGET"
printf 'Helper Vulkan: %s/media-engine/dist/chiru-media-vulkan\n' "$TARGET"
printf 'Teste Rust: %s/experiments/wreq-armv7/dist/chiru-http-probe\n' "$TARGET"
printf 'Ponte wreq: %s/experiments/wreq-ytdlp-bridge/dist/chiru-wreq-bridge\n' "$TARGET"
printf 'Ponte wreq habilitada: %s\n' "$(grep -q '^CHIRU_WREQ_YTDLP=1$' "$ENV_FILE" && echo sim || echo não)"
printf 'Ruby instalado: %s\n' "$(ruby --version)"
printf '\nPara iniciar o bot de teste:\n'
printf '  cd "%s"\n' "$TARGET"
printf '  npm start\n'
printf '\nA pasta original ~/chiru-san-bot não foi alterada.\n'
if [ "$EXISTING_TARGET" -eq 1 ]; then
  printf 'Os bancos SQLite e os arquivos locais não rastreados pelo Git foram mantidos.\n'
fi
