# Chiru-san Bot 🌸

**Chiru-san Bot é um bot de WhatsApp desenvolvido em Node.js com Baileys, com criação de figurinhas com som (áudio), figurinhas animadas, inteligência artificial e personagens interativos.** O projeto também reúne comandos para mídia, automação e gerenciamento de grupos.

Se você procura um **bot de WhatsApp para criar figurinha com som**, converter vídeos em figurinhas animadas ou conversar com personagens por IA, conheça os recursos do Chiru-san Bot.

## ✨ Funcionalidades

- 🔊 **Figurinhas com som:** cria uma figurinha animada a partir de um vídeo e envia o áudio associado pelo comando `.figsom`.
- 🎨 Criação, conversão e envio de figurinhas estáticas.
- 🎞️ Conversão de vídeos em GIF no WhatsApp.
- 🤖 Conversas com IA e personagens configuráveis.
- 🧠 Histórico e memória organizados por usuário, conversa e personagem.
- 🎭 Seleção e criação de personagens.
- 📦 Criação e envio de pacotes de figurinhas.
- 🎬 Processamento de mídia com FFmpeg.
- 🔎 Recursos de pesquisa e obtenção de mídia.
- 🔌 IA via Melissa API com rotação das chaves Groq no servidor e seleção individual de modelos gratuitos pelo comando `.list-ia`.
- 🌐 Pesquisa na web por meio do Tavily.
- 🏆 Ranking automático de participação independente por grupo.
- 🎮 Gacha de personagens com coleção, progressão e batalhas PvP por turnos.
- 🌌 RPG de Genshin Impact com 131 personagens, equipe de quatro e reações elementais.

> Os recursos disponíveis podem variar conforme a configuração local, as dependências e as chaves de API configuradas.

## 🔊 Como criar uma figurinha com som

O comando `.figsom` cria uma figurinha animada com o áudio de um vídeo:

1. Envie um vídeo no WhatsApp ou responda a uma mensagem que contenha um vídeo.
2. Use o comando `.figsom`.
3. O bot processa o vídeo e envia a figurinha com o áudio associado.

O áudio é extraído do vídeo com duração limitada a cinco segundos. A disponibilidade do recurso depende das versões e dos recursos de mídia suportados pelo WhatsApp e pelas dependências instaladas.

## 📋 Requisitos

- Node.js compatível com as dependências do projeto
- npm
- Melissa API configurada em `MELISSA_API` para processamento remoto de mídia; FFmpeg local é opcional e serve como fallback
- Uma conta do WhatsApp
- Chaves de API para os serviços externos que você decidir utilizar

**O yt-dlp é opcional.** O bot inicia normalmente sem ele. Recursos de download que tenham uma API compatível podem usá-la sem depender do yt-dlp; os recursos que precisem exclusivamente do executável local não estarão disponíveis se ele estiver ausente. O bot não deve tentar instalar essa ferramenta automaticamente.

## 🚀 Instalação

```bash
git clone https://github.com/chirusanrestart/chiru-san-bot.git
cd chiru-san-bot
npm install
```

Crie sua configuração local com base no modelo disponível, quando aplicável:

```bash
cp .env.example .env
```

Edite o arquivo `.env` e preencha apenas as variáveis necessárias para os recursos que pretende usar. Não publique chaves reais.

Inicie o bot:

```bash
npm start
```

Na primeira execução, siga as instruções exibidas no terminal para conectar sua conta do WhatsApp.

## 🕹️ Exemplos de comandos

Os comandos usam o prefixo `.`. Alguns exemplos:

```text
.menu
.ia
.list-ia
.personagens
.personagem Furina
.falar Oi!
.novaconversa
.pack Furina
.rank
.rank 30
.togif
.togif 4
.figsom
.gacha
.invocar
.invocar10
.colecao
.ficha Sans
.equipar Sans
.batalha @pessoa
.genshin
.genwish
.genwish10
.gencolecao
.genficha Furina
.genequipar Furina 1
.genteam
.genbatalha
```

Use `.menu` no próprio bot para consultar os comandos disponíveis na versão instalada.

Em grupos, `.casar @pessoa` celebra um casamento virtual imediatamente e cria uma arte com as fotos de perfil, quando disponíveis.

O `.rank` mostra os dez membros mais ativos do grupo; `.rank 30` amplia a lista para até trinta. A contagem automática começa com as mensagens novas após a atualização, sem reprocessar o histórico. Os totais são salvos localmente em `data/group-rankings.json`, sem armazenar o conteúdo das mensagens.

O `.togif` responde a um vídeo ou pode ser enviado na legenda do próprio vídeo. Ele converte os primeiros seis segundos por padrão; use `.togif 4` para escolher de um a seis segundos. O resultado é enviado no modo GIF do WhatsApp, sem áudio. O limite de entrada é 64 MiB.

## 🎮 Gacha e batalhas

O Chiru Gacha é um minijogo gratuito de coleção inspirado em RPGs por turnos. Cada jogador começa com 300 moedas. Uma invocação custa 100 moedas e dez custam 900. O comando `.diario` entrega 250 moedas a cada 24 horas. Duplicatas viram fragmentos, usados junto com moedas para treinar personagens até o nível 50.

- `.gacha` abre o menu e mostra seu saldo.
- `.invocar` e `.invocar10` fazem uma ou dez invocações.
- `.colecao [página]`, `.ficha NOME` e `.equipar NOME` gerenciam sua coleção.
- `.inventario`, `.diario`, `.treinar [NOME]` e `.rankgacha` mostram sua progressão.
- `.gachainfo` mostra chances, custos e personagens disponíveis.
- `.batalha @pessoa` envia um desafio no grupo. A pessoa marcada usa `.batalha aceitar` ou `.batalha recusar`. Durante a partida, use `.batalha atacar`, `.batalha habilidade`, `.batalha defender`, `.batalha status` ou `.batalha fugir`.

As chances por invocação são: Comum 55%, Raro 25%, Épico 13%, Lendário 6% e Mítico 1%. Desafios pendentes expiram em cinco minutos e turnos sem ação expiram em quinze minutos. O recurso não usa compras reais, e batalhas não exigem moedas para entrar.

O estado é salvo em `data/gacha.json`, arquivo local ignorado pelo Git. O serviço mantém uma cópia em RAM e grava alterações de forma agrupada e atômica. Em hosts sem permissão de escrita, continua funcionando em RAM durante o processo, mas os dados novos não sobrevivem ao reinício.

O comando `.personagem` continua reservado à seleção do personagem de IA. Para personagens do Gacha, use `.ficha`.


## 🌌 Genshin RPG

O Chiru Genshin RPG é um minijogo independente de coleção e batalhas PvE. O catálogo inicial acompanha os 131 personagens jogáveis listados até a versão 7.3, com HP, ATK, DEF, raridade e elemento. Os atributos numéricos são valores de balanceamento do bot, não estatísticas oficiais do jogo.

- `.genshin`: abre o menu e mostra os saldos.
- `.genwish NOME`: recruta o personagem escolhido. Personagens 4★ custam 160 Primogemas e 5★ custam 800.
- `.genwish10 NOME1;NOME2;...;NOME10`: recruta até dez personagens diferentes escolhidos pelo jogador.
- `.gencolecao [página]`, `.genficha NOME`: consultam a coleção e a ficha.
- `.genequipar NOME [1-4]` e `.genteam`: montam a equipe com quatro personagens diferentes.
- `.gendiario`: resgata 80 Primogemas e 1.000 Mora a cada 24 horas.
- `.gentreinar NOME`: usa Mora para evoluir um personagem até o nível 90.
- `.genbatalha`: enfrenta um Guardião Elemental com a equipe equipada.
- `.genrank` e `.geninfo`: mostram o ranking e as regras.

O recrutamento é direto, sem sorteios: o jogador escolhe os nomes que quer obter, e cada personagem pode entrar na coleção uma única vez. Personagens 4★ custam 160 Primogemas; personagens 5★ custam 800. Reações como Vaporizar, Fundir, Sobrecarga, Redemoinho e Cristalização multiplicam o dano na batalha. Vitórias e atividades diárias concedem mais Primogemas e Mora.

O modo é separado do Chiru Gacha de Undertale/ZZZ: usa seus próprios serviços e salva os dados em `data/genshin-gacha.json`. Primogemas e Mora são moedas internas gratuitas, sem compras ou conversão em dinheiro. Os dois gachas não compartilham saldos nem coleções.


## 🎭 Conversas com personagens

- `.personagens`: mostra os personagens configurados.
- `.personagem NOME`: seleciona um personagem por nome, ID ou alias.
- `.falar MENSAGEM`: conversa com o personagem selecionado.
- `.novaconversa`: inicia uma nova sessão para o personagem atual.

Os personagens são definidos em `src/ai/characters.js`. O comando `.list-ia` consulta a Melissa API, mostra os modelos de conversa gratuitos disponíveis na Groq e permite escolher um modelo por usuário. O padrão é `openai/gpt-oss-120b`. As chaves Groq e Tavily ficam somente nos Secrets do servidor. A configuração está documentada em `docs/ai-providers.md`.

## 🧪 Testes

O projeto inclui testes automatizados. Alguns comandos disponíveis são:

```bash
npm run check:syntax
npm run test:ai
npm run test:memory
npm run test:characters
npm run test:rank
npm run test:gif
npm run test:marriage
npm run test:gacha
```

## 🔐 Privacidade e segurança

- Mantenha o arquivo `.env`, a pasta `auth/`, cookies, sessões e dados de conversas apenas no ambiente local.
- Nunca envie chaves de API ou credenciais para commits públicos.
- A memória e o histórico locais podem conter informações privadas. Proteja os arquivos e faça cópias de segurança com cuidado.
- Se uma chave real for publicada acidentalmente, revogue-a no serviço correspondente e gere outra.

## 🗂️ Estrutura

O código principal fica em `src/`, dividido em comandos, serviços e módulos de IA. Arquivos locais de autenticação e dados são mantidos separados do código versionado.

## 📱 Termux

O projeto pode ser executado em ambientes Android com Termux, desde que a versão do Node.js, as dependências nativas e os utilitários necessários sejam compatíveis com o dispositivo. Alguns recursos podem exigir ajustes específicos.

## 📄 Licença e créditos

Projeto pessoal desenvolvido por **Chiru-san**. Consulte os arquivos do repositório e as licenças das dependências utilizadas antes de redistribuir componentes.

---

Se encontrar um problema, confira os logs do terminal e abra uma issue com os detalhes relevantes. **Não inclua tokens, chaves, números privados ou arquivos de sessão.**
