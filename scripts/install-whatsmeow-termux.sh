#!/data/data/com.termux/files/usr/bin/bash
set -Eeuo pipefail

REPO="chirusanrestart/chiru-san-bot"
CLONE_URL="https://github.com/${REPO}.git"
BRANCH="migration/video-media-cache"
WORKFLOW="go-android.yml"
TARGET="${HOME}/chiru-whatsmeow-test"

fail() {
  printf '\nERRO: %s\n' "$*" >&2
  exit 1
}

need_command() {
  command -v "$1" >/dev/null 2>&1 || fail "Comando '$1' não encontrado. Instale-o com: pkg install $2"
}

printf '== Preparando teste do Chiru com Whatsmeow no Termux ==\n'

need_command git git
need_command gh gh
need_command node nodejs-lts
need_command npm nodejs-lts
need_command dpkg dpkg

node -e '
  const [major, minor] = process.versions.node.split(".").map(Number);
  if (major < 22 || (major === 22 && minor < 13)) {
    console.error("Node.js 22.13 ou superior é obrigatório. Node.js atual: " + process.version);
    process.exit(1);
  }
' || fail "Atualize o Node.js para a versão 22.13 ou superior (Node.js 24 LTS recomendado)."

gh auth status --hostname github.com >/dev/null 2>&1 ||
  fail "Faça login no GitHub primeiro com: gh auth login"

if [ -e "$TARGET" ]; then
  fail "A pasta $TARGET já existe. Nada foi sobrescrito. Renomeie ou remova essa pasta manualmente se quiser uma instalação limpa."
fi

ARCH="$(dpkg --print-architecture)"
case "$ARCH" in
  aarch64|arm64)
    ARTIFACT="whatsmeow-android-arm64"
    BINARY_NAME="whatsmeow-android-arm64"
    ;;
  arm|armv7|armv7l)
    ARTIFACT="whatsmeow-android-armv7"
    BINARY_NAME="whatsmeow-android-armv7"
    ;;
  *)
    fail "Arquitetura Termux não suportada: $ARCH. Esperado: aarch64 ou arm."
    ;;
esac

printf 'Arquitetura detectada: %s\n' "$ARCH"
printf 'Artefato escolhido: %s\n' "$ARTIFACT"

RUN_DATA="$(
  gh run list \
    --repo "$REPO" \
    --workflow "$WORKFLOW" \
    --branch "$BRANCH" \
    --status success \
    --limit 100 \
    --json databaseId,headSha \
    --jq ".[0] | [.databaseId, .headSha] | @tsv"
)"

[ -n "$RUN_DATA" ] || fail "Não encontrei uma execução bem-sucedida do workflow $WORKFLOW na branch $BRANCH."

IFS=$'\t' read -r RUN_ID COMMIT <<< "$RUN_DATA"
[ -n "$RUN_ID" ] && [ -n "$COMMIT" ] || fail "O GitHub não retornou o ID da execução e o commit correspondente."

printf 'Execução Android selecionada: %s\n' "$RUN_ID"
printf 'Commit do código e do binário: %s\n' "$COMMIT"

git clone --single-branch --branch "$BRANCH" "$CLONE_URL" "$TARGET"
git -C "$TARGET" checkout --detach "$COMMIT"

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

mkdir -p "$TMP_DIR/artifact"
printf 'Baixando %s da execução %s...\n' "$ARTIFACT" "$RUN_ID"
gh run download "$RUN_ID" \
  --repo "$REPO" \
  --name "$ARTIFACT" \
  --dir "$TMP_DIR/artifact"

BINARY_SOURCE="$(find "$TMP_DIR/artifact" -type f -name "$BINARY_NAME" -print -quit)"
[ -n "$BINARY_SOURCE" ] || fail "O artefato foi baixado, mas o executável $BINARY_NAME não foi encontrado dentro dele."

mkdir -p "$TARGET/whatsmeow/dist" "$TARGET/data"
install -m 700 "$BINARY_SOURCE" "$TARGET/whatsmeow/dist/whatsmeow"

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
