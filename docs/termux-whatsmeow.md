# Testar o Whatsmeow no Termux

O instalador prepara uma cópia isolada do bot em `~/chiru-whatsmeow-test`. Ele não altera a instalação existente em `~/chiru-san-bot`.

## Pré-requisitos

No Termux, instale Git, curl, jq, unzip e Node.js:

```bash
pkg update
pkg install git curl jq coreutils nodejs-lts -y
```

O projeto exige Node.js 22.13 ou superior; Node.js 24 LTS é recomendado.

**Não precisa instalar GitHub CLI, fazer login nem criar token.** O instalador consulta os endpoints públicos do GitHub e baixa o artefato público do Actions sem autenticação. A API pública tem limite de requisições; se ele for atingido, aguarde e tente novamente.

## Instalação

Baixe o instalador diretamente da branch de migração e execute:

```bash
curl -fsSL https://raw.githubusercontent.com/chirusanrestart/chiru-san-bot/migration/video-media-cache/scripts/install-whatsmeow-termux.sh -o install-whatsmeow-termux.sh
bash install-whatsmeow-termux.sh
```

O instalador:

1. Detecta a arquitetura do Termux (`aarch64` ou `arm`).
2. Consulta a execução Android mais recente concluída com sucesso na branch `migration/video-media-cache`, usando a API pública do GitHub.
3. Localiza o artefato Android correspondente e verifica se ele ainda não expirou.
4. Baixa o código-fonte no mesmo commit exato da compilação, evitando misturar código e binário de commits diferentes.
5. Instala o executável em `whatsmeow/dist/whatsmeow`.
6. Cria um `.env` separado, ativa `WHATSAPP_ENGINE=whatsmeow` e mantém os bancos em `data/`.
7. Instala as dependências Node.js e executa as verificações de sintaxe e os testes de estado/SQLite.

## Iniciar

Depois que o instalador terminar sem erros:

```bash
cd ~/chiru-whatsmeow-test
npm start
```

O pareamento é feito pelo código exibido no terminal. Não inicie duas cópias usando o mesmo diretório de teste ao mesmo tempo.

## Bancos de sessão separados

A autenticação do Baileys permanece em `data/auth.sqlite`. A sessão vinculada
do Whatsmeow usa exclusivamente `data/whatsmeow.sqlite`, configurável por
`WHATSMEOW_DB_FILE`. O instalador configura esse caminho sem alterar o banco
do Baileys. Esta separação não copia nem apaga dados de `auth.sqlite`; se uma
versão experimental anterior tiver gravado uma sessão Whatsmeow nesse arquivo,
ela não será migrada automaticamente.

## Atualizar a cópia de teste

Para atualizar o código e o binário Go sem apagar o pareamento, as configurações ou os bancos SQLite:

```bash
bash install-whatsmeow-termux.sh --update
```

O modo de atualização confirma que a pasta pertence a este repositório, exige que os arquivos rastreados pelo Git estejam sem alterações locais e busca o commit exato da branch. Preserva o arquivo `.env`, os bancos em `data/` e arquivos locais não rastreados. Não executa `git clean`. Se encontrar alterações locais em arquivos rastreados ou commits locais divergentes, interrompe a atualização sem descartá-los.

O instalador só aceita uma release cujo nome contém o mesmo SHA completo do código baixado e verifica o SHA-256 do binário antes de instalá-lo. A workflow Android publica uma release para cada commit enviado às branches de teste, mantendo código e executável sincronizados.

Se a compilação do commit atual ainda não estiver publicada, aguarde o job `Publish public Termux test binaries` terminar e rode o instalador novamente.

## Observações

- O repositório e os artefatos precisam continuar públicos para que o download sem autenticação funcione.
- A API pública do GitHub tem limite de requisições não autenticadas. Em caso de HTTP 403/429, aguarde antes de tentar novamente.
- Os artefatos do Actions têm prazo de retenção. Um artefato expirado precisa ser compilado novamente.
- O teste fica isolado da instalação original. A conexão real com o WhatsApp só é validada quando o bot é iniciado no dispositivo e o pareamento é concluído.
