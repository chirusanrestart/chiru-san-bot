#!/data/data/com.termux/files/usr/bin/bash
set -Eeuo pipefail

REPO="chirusanrestart/chiru-san-bot"
API="https://api.github.com/repos/${REPO}"
CLONE_URL="https://github.com/${REPO}.git"
BRANCH="migration/video-media-cache"
WORKFLOW="go-android.yml"
TARGET="${HOME}/chiru-whatsmeow-test"
API_HEADERS=(-H "Accept: application/vnd.github+json" -H "X-GitHub-Api-Version: 2022-11-28")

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

printf '== Preparando teste do Chiru com Whatsmeow no Termux ==\n'

need_command git git
need_command curl curl
need_command jq jq
need_command unzip unzip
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

if [ -e "$TARGET" ]; then
  fail "A pasta $TARGET já existe. Nada foi sobrescrito. Renomeie ou remova essa pasta manualmente se quiser uma instalação limpa."
fi

ARCH="$(dpkg --print-architecture)"
case "$ARCH" in
  aarch64|arm64)
    BINARY_NAME="whatsmeow-android-arm64"
    ;;
  arm|armv7|armv7l)
    BINARY_NAME="whatsmeow-android-armv7"
    ;;
  *)
    fail "Arquitetura Termux não suportada: $ARCH. Esperado: aarch64 ou arm."
    ;;
esac

printf 'Arquitetura detectada: %s\n' "$ARCH"
printf 'Artefato escolhido: %s\n' "$ARTIFACT"

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

RUNS_JSON="$TMP_DIR/runs.json"
RUNS_URL="$API/actions/workflows/$WORKFLOW/runs?branch=$BRANCH&status=success&per_page=20"
printf 'Consultando execuções públicas do GitHub Actions...\n'
api_get "$RUNS_URL" "$RUNS_JSON"

RUN_DATA="$(jq -er '
  [.workflow_runs[] | select(.conclusion == "success")][0]
  | [.id, .head_sha] | @tsv
' "$RUNS_JSON" 2>/dev/null)" ||
  fail "Não encontrei uma execução bem-sucedida do workflow $WORKFLOW na branch $BRANCH."

IFS=$'\t' read -r RUN_ID COMMIT <<< "$RUN_DATA"
[ -n "$RUN_ID" ] && [ -n "$COMMIT" ] || fail "O GitHub não retornou o ID da execução e o commit correspondente."

printf 'Execução Android selecionada: %s\n' "$RUN_ID"
printf 'Commit do código e do binário: %s\n' "$COMMIT"

RELEASE_TAG="whatsmeow-test-$COMMIT"
RELEASE_JSON="$TMP_DIR/release.json"
printf 'Consultando a publicação pública da compilação...\n'
api_get "$API/releases/tags/$RELEASE_TAG" "$RELEASE_JSON"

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

grep -E "  $BINARY_NAME$" "$TMP_DIR/SHA256SUMS" > "$TMP_DIR/binary-checksum.txt" ||
  fail "O checksum do binário $BINARY_NAME não foi encontrado."

(cd "$TMP_DIR" && sha256sum -c binary-checksum.txt) ||
  fail "O checksum do binário não confere. O arquivo baixado foi rejeitado."


unzip -tq "$TMP_DIR/artifact.zip" >/dev/null ||
  fail "O download recebido não é um ZIP válido."
mkdir -p "$TMP_DIR/artifact"
unzip -q "$TMP_DIR/artifact.zip" -d "$TMP_DIR/artifact"

BINARY_SOURCE="$(find "$TMP_DIR/artifact" -type f -name "$BINARY_NAME" -print -quit)"
[ -n "$BINARY_SOURCE" ] || fail "O artefato foi baixado, mas o executável $BINARY_NAME não foi encontrado dentro dele."

printf 'Baixando o código-fonte do mesmo commit...\n'
git clone --filter=blob:none --single-branch --branch "$BRANCH" "$CLONE_URL" "$TARGET"
git -C "$TARGET" checkout --detach "$COMMIT"

mkdir -p "$TARGET/whatsmeow/dist" "$TARGET/data"
install -m 700 "$TMP_DIR/$BINARY_NAME" "$TARGET/whatsmeow/dist/whatsmeow"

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
set_env "MEDIA_CACHE_DB_FILE" "data/media-cache.sqlite"

cd "$TARGET"
printf '\nInstalando dependências Node.js...\n'
npm install --no-audit --no-fund

printf '\nExecutando verificações de sintaxe...\n'
npm run check:syntax

printf '\nExecutando testes de estado e SQLite...\n'
npm run test:state

printf '\nInstalação preparada com sucesso!\n'
printf 'Código e executável estão juntos em: %s\n' "$TARGET"
printf 'Executável: %s/whatsmeow/dist/whatsmeow\n' "$TARGET"
printf '\nPara iniciar o bot de teste:\n'
printf '  cd "%s"\n' "$TARGET"
printf '  npm start\n'
printf '\nA pasta original ~/chiru-san-bot não foi alterada.\n'
