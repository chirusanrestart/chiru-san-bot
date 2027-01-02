#!/data/data/com.termux/files/usr/bin/bash
set -Eeuo pipefail

REPO="chirusanrestart/chiru-san-bot"
API="https://api.github.com/repos/${REPO}"
CLONE_URL="https://github.com/${REPO}.git"
BRANCH="${CHIRU_WHATSMEOW_BRANCH:-feat/chiru-media-engine-go}"
PR="${CHIRU_WHATSMEOW_PR:-}"
if [ -n "$PR" ]; then
  [[ "$PR" =~ ^[0-9]+$ ]] || { printf 'ERRO: CHIRU_WHATSMEOW_PR deve conter somente o número da PR.\\n' >&2; exit 1; }
  SOURCE_REF="refs/pull/$PR/head"
  REMOTE_REF="refs/remotes/origin/pr/$PR"
  LOCAL_BRANCH="pr-$PR"
  SOURCE_LABEL="PR #$PR"
else
  SOURCE_REF="refs/heads/$BRANCH"
  REMOTE_REF="refs/remotes/origin/$BRANCH"
  LOCAL_BRANCH="$BRANCH"
  SOURCE_LABEL="branch $BRANCH"
fi
PR_FETCH_REFSPEC='+refs/pull/*/head:refs/remotes/origin/pr/*'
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
Por padrão, usa feat/chiru-media-engine-go (Mega PR #53). Para testar outra branch, defina CHIRU_WHATSMEOW_BRANCH; para instalar uma PR, use CHIRU_WHATSMEOW_PR=60. O clone registra refs de todas as PRs em origin/pr/* e deixa a referência escolhida com upstream para git pull.
Alterações locais em outros arquivos rastreados fazem a atualização parar. package.json, package-lock.json e .env são ignorados pela verificação e preservados.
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
need_command unzip unzip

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
  # Exclui manifests de dependências diretamente no Git pathspec: eles nem entram
  # na listagem usada pela proteção contra alterações locais.
  LOCAL_TRACKED_CHANGES="$(git -C "$TARGET" status --porcelain --untracked-files=no -- . \
    ':(exclude)package.json' \
    ':(exclude)package-lock.json' \
    ':(exclude)**/package.json' \
    ':(exclude)**/package-lock.json' \
    ':(exclude).env' \
    ':(exclude)**/.env')"
  while IFS= read -r change; do
    [ -n "$change" ] || continue
    changed_path="${change:3}"
    case "$changed_path" in
      package.json|package-lock.json|.env|scripts/install-whatsmeow-termux.sh|install-whatsmeow-termux.sh)
        ;;
      *)
        fail "Há alteração local em outro arquivo rastreado: $changed_path. package.json, package-lock.json e .env são ignorados nesta verificação."
        ;;
    esac
  done <<< "$LOCAL_TRACKED_CHANGES"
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
    VULKAN_ARTIFACT_NAME="chiru-media-engine-vulkan-android-arm64"
    MP4_REMUX_BINARY_NAME="chiru-mp4-remux-android-arm64"
    UTLS_BINARY_NAME="chiru-utls-bridge-android-arm64"
    INSTALL_CUSTOM_RUBY=1
    RUBY_PACKAGE_NAME="ruby-termux-arm64.deb"
    ;;
  arm|armv7|armv7l)
    BINARY_NAME="whatsmeow-android-armv7"
    MEDIA_ENGINE_BINARY_NAME="chiru-media-engine-android-armv7"
    VULKAN_HELPER_BINARY_NAME="chiru-media-vulkan-android-armv7"
    VULKAN_ARTIFACT_NAME="chiru-media-engine-vulkan-android-armv7"
    MP4_REMUX_BINARY_NAME="chiru-mp4-remux-android-armv7"
    UTLS_BINARY_NAME="chiru-utls-bridge-android-armv7"
    INSTALL_CUSTOM_RUBY=1
    RUBY_PACKAGE_NAME="ruby-termux-armv7.deb"
    ;;
  *)
    fail "Arquitetura Termux não suportada: $ARCH. Esperado: aarch64 ou arm."
    ;;
esac

printf 'Arquitetura detectada: %s\n' "$ARCH"
printf 'Binário escolhido: %s\n' "$BINARY_NAME"

TMP_DIR="$(mktemp -d)"
PACKAGE_JSON_BACKUP=""
PACKAGE_LOCK_BACKUP=""
HAD_PACKAGE_JSON=0
HAD_PACKAGE_LOCK=0
PACKAGE_MANIFESTS_BACKED_UP=0

cleanup_installer() {
  # Mesmo se o checkout falhar, restaura os manifests locais antes de apagar
  # os backups temporários. Em instalação inicial, não remove arquivos.
  if [ "$PACKAGE_MANIFESTS_BACKED_UP" -eq 1 ]; then
    if [ "$HAD_PACKAGE_JSON" -eq 1 ]; then
      cp -p "$PACKAGE_JSON_BACKUP" "$TARGET/package.json"
    else
      rm -f "$TARGET/package.json"
    fi
    if [ "$HAD_PACKAGE_LOCK" -eq 1 ]; then
      cp -p "$PACKAGE_LOCK_BACKUP" "$TARGET/package-lock.json"
    else
      rm -f "$TARGET/package-lock.json"
    fi
  fi
  rm -rf "$TMP_DIR"
}
trap cleanup_installer EXIT

printf 'Consultando o commit atual da %s...\\n' "$SOURCE_LABEL"
COMMIT="$(git ls-remote "$CLONE_URL" "$SOURCE_REF" | cut -f1)" ||
  fail "Não foi possível consultar a referência pública da $SOURCE_LABEL."
[[ "$COMMIT" =~ ^[0-9a-f]{40}$ ]] ||
  fail "O GitHub não retornou um commit válido para a $SOURCE_LABEL."

# Os executáveis podem ser reutilizados quando o commit novo altera somente
# o instalador. A origem dos binários fica explícita e validada separadamente.
ARTIFACT_COMMIT="${CHIRU_WHATSMEOW_ARTIFACT_COMMIT:-$COMMIT}"
[[ "$ARTIFACT_COMMIT" =~ ^[0-9a-f]{40}$ ]] ||
  fail "CHIRU_WHATSMEOW_ARTIFACT_COMMIT deve conter um SHA Git completo de 40 caracteres."
UTLS_ARTIFACT_COMMIT="${CHIRU_UTLS_ARTIFACT_COMMIT:-$COMMIT}"
[[ "$UTLS_ARTIFACT_COMMIT" =~ ^[0-9a-f]{40}$ ]] ||
  fail "CHIRU_UTLS_ARTIFACT_COMMIT deve conter um SHA Git completo de 40 caracteres."
RUBY_ARTIFACT_COMMIT="${CHIRU_RUBY_ARTIFACT_COMMIT:-$COMMIT}"
[[ "$RUBY_ARTIFACT_COMMIT" =~ ^[0-9a-f]{40}$ ]] ||
  fail "CHIRU_RUBY_ARTIFACT_COMMIT deve conter um SHA Git completo de 40 caracteres."

printf 'Commit do código: %s\n' "$COMMIT"
printf 'Commit de origem dos binários: %s\n' "$ARTIFACT_COMMIT"
printf 'Commit de origem da ponte uTLS: %s\n' "$UTLS_ARTIFACT_COMMIT"
printf 'Commit de origem do Ruby: %s\n' "$RUBY_ARTIFACT_COMMIT"

download_actions_artifact() {
  local commit="$1" workflow_id="$2" artifact_name="$3" output_path="$4" label="$5" entry_name="${6:-$3}"
  local runs_json="$TMP_DIR/${label}-runs.json" artifacts_json="$TMP_DIR/${label}-artifacts.json"
  local run_id artifact_id artifact_digest zip_path entry actual_digest
  [[ "$commit" =~ ^[0-9a-f]{40}$ ]] || fail "Commit inválido para $artifact_name."
  printf "Localizando build Actions de %s no commit %s...\\n" "$label" "$commit"
  api_get "$API/actions/workflows/$workflow_id/runs?head_sha=$commit&status=success&per_page=100" "$runs_json"
  run_id="$(jq -er --arg sha "$commit" '.workflow_runs | map(select(.head_sha == $sha and .conclusion == "success")) | sort_by(.run_number) | last | .id' "$runs_json")" ||
    fail "Não existe workflow concluído com sucesso para $label no commit $commit."
  api_get "$API/actions/runs/$run_id/artifacts?per_page=100" "$artifacts_json"
  artifact_id="$(jq -er --arg name "$artifact_name" '.artifacts[] | select(.name == $name and .expired == false) | .id' "$artifacts_json")" ||
    fail "O build $label não contém $artifact_name ou o artefato expirou."
  artifact_digest="$(jq -r --arg name "$artifact_name" '.artifacts[] | select(.name == $name and .expired == false) | .digest // empty' "$artifacts_json")"
  zip_path="$TMP_DIR/${label}-${artifact_id}.zip"
  printf "Baixando artefato Actions %s...\\n" "$artifact_name"
  curl -fLsS "${API_HEADERS[@]}" "$API/actions/artifacts/$artifact_id/zip" -o "$zip_path" || fail "Falha ao baixar $artifact_name pela API do GitHub Actions."
  if [[ "$artifact_digest" =~ ^sha256:[[:xdigit:]]{64}$ ]]; then
    actual_digest="sha256:$(sha256sum "$zip_path" | cut -d " " -f 1)"
    [ "$actual_digest" = "$artifact_digest" ] || fail "Checksum inválido no ZIP de $artifact_name."
  fi
  entry="$(unzip -Z1 "$zip_path" | awk -v name="$entry_name" '$0 == name || $0 ~ ("/" name "$") { print; exit }')"
  [ -n "$entry" ] || fail "O ZIP de $artifact_name não contém o arquivo esperado ($entry_name)."
  unzip -p "$zip_path" "$entry" > "$output_path" || fail "Falha ao extrair $artifact_name."
  [ -s "$output_path" ] || fail "O arquivo extraído de $artifact_name está vazio."
}

download_actions_artifact "$ARTIFACT_COMMIT" 464720147 "$BINARY_NAME" "$TMP_DIR/$BINARY_NAME" "whatsmeow"
download_actions_artifact "$ARTIFACT_COMMIT" 467005623 "$MEDIA_ENGINE_BINARY_NAME" "$TMP_DIR/$MEDIA_ENGINE_BINARY_NAME" "media-engine"
download_actions_artifact "$ARTIFACT_COMMIT" 467005623 "$VULKAN_ARTIFACT_NAME" "$TMP_DIR/$VULKAN_HELPER_BINARY_NAME" "vulkan" "$VULKAN_HELPER_BINARY_NAME"
download_actions_artifact "$ARTIFACT_COMMIT" 467005623 "$MP4_REMUX_BINARY_NAME" "$TMP_DIR/$MP4_REMUX_BINARY_NAME" "mp4-remux"

for binary in "$BINARY_NAME" "$MEDIA_ENGINE_BINARY_NAME" "$VULKAN_HELPER_BINARY_NAME" "$MP4_REMUX_BINARY_NAME"; do chmod 700 "$TMP_DIR/$binary"; done


INSTALL_UTLS_BRIDGE=0
if [ "$EXISTING_TARGET" -eq 1 ] && [ -f "$TARGET/.env" ] &&
   grep -Eq '^(CHIRU_UTLS_YTDLP|CHIRU_WREQ_YTDLP)=1$' "$TARGET/.env"; then
  INSTALL_UTLS_BRIDGE=1
fi

if [ "$INSTALL_UTLS_BRIDGE" -eq 1 ]; then
  download_actions_artifact "$UTLS_ARTIFACT_COMMIT" 469719229 "$UTLS_BINARY_NAME" "$TMP_DIR/$UTLS_BINARY_NAME" "utls"
  chmod 700 "$TMP_DIR/$UTLS_BINARY_NAME"
fi

if [ "$INSTALL_CUSTOM_RUBY" -eq 1 ]; then
  download_actions_artifact "$RUBY_ARTIFACT_COMMIT" 467396140 "${RUBY_PACKAGE_NAME%.deb}" "$TMP_DIR/$RUBY_PACKAGE_NAME" "ruby" "$RUBY_PACKAGE_NAME"
fi


if [ "$EXISTING_TARGET" -eq 1 ]; then
  ENV_BACKUP=""
  if [ -f "$TARGET/.env" ]; then
    ENV_BACKUP="$TMP_DIR/user.env"
    cp -p "$TARGET/.env" "$ENV_BACKUP"
  fi
  if [ -f "$TARGET/package.json" ]; then
    HAD_PACKAGE_JSON=1
    PACKAGE_JSON_BACKUP="$TMP_DIR/user.package.json"
    cp -p "$TARGET/package.json" "$PACKAGE_JSON_BACKUP"
  fi
  if [ -f "$TARGET/package-lock.json" ]; then
    HAD_PACKAGE_LOCK=1
    PACKAGE_LOCK_BACKUP="$TMP_DIR/user.package-lock.json"
    cp -p "$TARGET/package-lock.json" "$PACKAGE_LOCK_BACKUP"
  fi
  PACKAGE_MANIFESTS_BACKED_UP=1

  if ! git -C "$TARGET" config --get-all remote.origin.fetch | grep -Fqx "$PR_FETCH_REFSPEC"; then
    git -C "$TARGET" config --add remote.origin.fetch "$PR_FETCH_REFSPEC"
  fi
  printf 'Buscando o commit exato da %s...\\n' "$SOURCE_LABEL"
  git -C "$TARGET" fetch --quiet --filter=blob:none origin "+$SOURCE_REF:$REMOTE_REF" ||
    fail "Não foi possível buscar a referência remota. A instalação existente foi mantida."

  FETCHED_COMMIT="$(git -C "$TARGET" rev-parse FETCH_HEAD)"
  [ "$FETCHED_COMMIT" = "$COMMIT" ] ||
    fail "A branch avançou durante a atualização (esperado $COMMIT, recebido $FETCHED_COMMIT). Execute o instalador novamente."

  # Os arquivos package são dados locais: não alinhar ao remoto.
  # O checkout forçado abaixo só é permitido após a verificação dos demais
  # arquivos rastreados; os conteúdos originais serão restaurados em seguida.

  CURRENT_HEAD="$(git -C "$TARGET" rev-parse HEAD)"
  if git -C "$TARGET" merge-base --is-ancestor "$COMMIT" "$CURRENT_HEAD"; then
    printf 'O commit remoto já está integrado. Preservando o histórico e o código atual.\n'
  elif git -C "$TARGET" merge-base --is-ancestor "$CURRENT_HEAD" "$COMMIT"; then
    printf 'Atualizando somente os arquivos rastreados pelo Git...\n'
    git -C "$TARGET" checkout -f -B "$LOCAL_BRANCH" "$COMMIT" ||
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
  if [ "$HAD_PACKAGE_JSON" -eq 1 ]; then
    cp -p "$PACKAGE_JSON_BACKUP" "$TARGET/package.json"
  else
    rm -f "$TARGET/package.json"
  fi
  if [ "$HAD_PACKAGE_LOCK" -eq 1 ]; then
    cp -p "$PACKAGE_LOCK_BACKUP" "$TARGET/package-lock.json"
  else
    rm -f "$TARGET/package-lock.json"
  fi
else
  printf 'Baixando a base do código-fonte...\\n'
  git clone --filter=blob:none --single-branch --branch "$BRANCH" "$CLONE_URL" "$TARGET"
  if ! git -C "$TARGET" config --get-all remote.origin.fetch | grep -Fqx "$PR_FETCH_REFSPEC"; then
    git -C "$TARGET" config --add remote.origin.fetch "$PR_FETCH_REFSPEC"
  fi
  git -C "$TARGET" fetch --quiet --filter=blob:none origin "+$SOURCE_REF:$REMOTE_REF" ||
    fail "Não foi possível buscar a referência selecionada ($SOURCE_LABEL)."
  FETCHED_COMMIT="$(git -C "$TARGET" rev-parse "$REMOTE_REF")"
  [ "$FETCHED_COMMIT" = "$COMMIT" ] ||
    fail "A referência avançou durante a instalação (esperado $COMMIT, recebido $FETCHED_COMMIT). Execute o instalador novamente."
  git -C "$TARGET" checkout -B "$LOCAL_BRANCH" "$REMOTE_REF"
fi
CURRENT_BRANCH="$(git -C "$TARGET" symbolic-ref --quiet --short HEAD || true)"
if [ "$CURRENT_BRANCH" != "$LOCAL_BRANCH" ]; then
  if git -C "$TARGET" show-ref --verify --quiet "refs/heads/$LOCAL_BRANCH"; then
    fail "A branch local $LOCAL_BRANCH já existe e não está selecionada. Troque de branch manualmente antes de mudar a referência do instalador."
  fi
  git -C "$TARGET" checkout -b "$LOCAL_BRANCH" ||
    fail "Não foi possível criar a branch local para acompanhar a referência selecionada."
fi
git -C "$TARGET" branch --set-upstream-to="$REMOTE_REF" "$LOCAL_BRANCH" >/dev/null ||
  fail "Não foi possível configurar o acompanhamento Git da referência selecionada."
git -C "$TARGET" config pull.ff only

mkdir -p "$TARGET/whatsmeow/dist" "$TARGET/media-engine/dist" "$TARGET/data"
install -m 700 "$TMP_DIR/$BINARY_NAME" "$TARGET/whatsmeow/dist/whatsmeow"
install -m 700 "$TMP_DIR/$MEDIA_ENGINE_BINARY_NAME" "$TARGET/media-engine/dist/chiru-media-engine"
install -m 700 "$TMP_DIR/$VULKAN_HELPER_BINARY_NAME" "$TARGET/media-engine/dist/chiru-media-vulkan"
install -m 700 "$TMP_DIR/$MP4_REMUX_BINARY_NAME" "$TARGET/media-engine/dist/chiru-mp4-remux"
if [ "$INSTALL_UTLS_BRIDGE" -eq 1 ]; then
  mkdir -p "$TARGET/experiments/wreq-ytdlp-bridge/dist"
  install -m 700 "$TMP_DIR/$UTLS_BINARY_NAME" "$TARGET/experiments/wreq-ytdlp-bridge/dist/chiru-utls-bridge"
  rm -f "$TARGET/experiments/wreq-ytdlp-bridge/dist/chiru-wreq-bridge"
fi
if [ "$INSTALL_CUSTOM_RUBY" -eq 1 ]; then
  printf 'Instalando o pacote Ruby Termux ARMv7 verificado...\n'
  dpkg -i "$TMP_DIR/$RUBY_PACKAGE_NAME" ||
    apt-get install -f -y ||
    fail "Não foi possível concluir a instalação do pacote Ruby ARMv7."
else
  command -v ruby >/dev/null 2>&1 || pkg install -y ruby ||
    fail "Não foi possível instalar Ruby pelo Termux."
fi
command -v ruby >/dev/null 2>&1 || fail "Ruby não ficou disponível após a instalação."
command -v gem >/dev/null 2>&1 || fail "RubyGems não ficou disponível após a instalação."
ruby -e 'abort "Ruby não executou corretamente" unless !RUBY_VERSION.to_s.empty? && RUBY_VERSION.split(".").length >= 2 && RUBY_VERSION.split(".").first.to_i > 0' ||
  fail "O interpretador Ruby instalado não passou no teste básico."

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

if grep -q '^CHIRU_WREQ_YTDLP=1$' "$ENV_FILE"; then
  set_env "CHIRU_UTLS_YTDLP" "1"
  sed -i '/^CHIRU_WREQ_YTDLP=/d' "$ENV_FILE"
fi

if grep -q '^CHIRU_UTLS_YTDLP=1$' "$ENV_FILE"; then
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
npm install --no-audit --no-fund --package-lock=false

printf '\nExecutando testes de estado e SQLite...\n'
npm run test:state

printf '\nInstalação/atualização preparada com sucesso!\n'
printf 'Código e executável estão juntos em: %s\n' "$TARGET"
printf 'Commit dos binários: %s\n' "$ARTIFACT_COMMIT"
printf 'Commit do código instalado: %s\n' "$(git -C "$TARGET" rev-parse HEAD)"
printf 'Executável: %s/whatsmeow/dist/whatsmeow\n' "$TARGET"
printf 'Motor Go: %s/media-engine/dist/chiru-media-engine\n' "$TARGET"
printf 'Helper Vulkan: %s/media-engine/dist/chiru-media-vulkan\n' "$TARGET"
printf 'Ponte Go uTLS: %s/experiments/wreq-ytdlp-bridge/dist/chiru-utls-bridge\n' "$TARGET"
printf 'Ponte Go uTLS habilitada: %s\n' "$(grep -q '^CHIRU_UTLS_YTDLP=1$' "$ENV_FILE" && echo sim || echo não)"
printf 'Ruby instalado: %s\n' "$(ruby --version)"
printf '\nPara iniciar o bot de teste:\n'
printf '  cd "%s"\n' "$TARGET"
printf '  npm start\n'
printf '\nA pasta original ~/chiru-san-bot não foi alterada.\n'
if [ "$EXISTING_TARGET" -eq 1 ]; then
  printf 'Os bancos SQLite e os arquivos locais não rastreados pelo Git foram mantidos.\n'
fi
