# Testar o Whatsmeow no Termux

O instalador prepara uma cópia isolada do bot em `~/chiru-whatsmeow-test`. Ele não altera a instalação existente em `~/chiru-san-bot`.

## Pré-requisitos

No Termux, instale Git, GitHub CLI, curl e Node.js:

```bash
pkg update
pkg install git gh curl nodejs-lts -y
```

O projeto exige Node.js 22.13 ou superior; Node.js 24 LTS é recomendado.

Autentique o GitHub CLI uma vez:

```bash
gh auth login
```

## Instalação

Baixe o instalador diretamente da branch de migração e execute:

```bash
curl -fsSL https://raw.githubusercontent.com/chirusanrestart/chiru-san-bot/migration/video-media-cache/scripts/install-whatsmeow-termux.sh -o install-whatsmeow-termux.sh
bash install-whatsmeow-termux.sh
```

O instalador:

1. Detecta a arquitetura do Termux (`aarch64` ou `arm`).
2. Localiza a execução Android mais recente concluída com sucesso na branch `migration/video-media-cache`.
3. Baixa o código-fonte no mesmo commit exato da compilação, evitando misturar código e binário de commits diferentes.
4. Baixa o artefato Android correspondente pelo GitHub CLI e instala o executável em `whatsmeow/dist/whatsmeow`.
5. Cria um `.env` separado, ativa `WHATSAPP_ENGINE=whatsmeow` e mantém os bancos em `data/`.
6. Instala as dependências Node.js e executa as verificações de sintaxe e os testes de estado/SQLite.

## Iniciar

Depois que o instalador terminar sem erros:

```bash
cd ~/chiru-whatsmeow-test
npm start
```

O pareamento é feito pelo código exibido no terminal. Não inicie duas cópias usando o mesmo diretório de teste ao mesmo tempo.

Se não houver uma execução bem-sucedida disponível, aguarde o GitHub Actions concluir e execute o instalador novamente. Se a pasta de teste já existir, o instalador não a sobrescreve; preserve ou renomeie a pasta manualmente antes de uma instalação limpa.

## Observações

- O instalador usa `gh run download`, portanto o GitHub CLI precisa estar autenticado.
- Os artefatos do Actions têm prazo de retenção. Um artefato expirado precisa ser compilado novamente.
- O teste fica isolado da instalação original. A conexão real com o WhatsApp só é validada quando o bot é iniciado no dispositivo e o pareamento é concluído.
