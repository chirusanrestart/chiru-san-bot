# Integração de IA

O Chiru-san Bot envia chat, pesquisa e consulta de modelos para a Melissa Downloader API. As chaves Groq e Tavily ficam somente nos Secrets do servidor, não no Termux.

## Configuração do bot

| Variável | Uso |
| --- | --- |
| `MELISSA_API` | Chave de autenticação, igual à `API_KEY` configurada no servidor |
| `GROQ_API_KEY` | Opcional, usada localmente apenas para transcrição de áudio pelo Whisper |

No servidor configure `groq_api_1`, `groq_api_2`, `groq_api_3` e `PESQUISA_API`. O servidor alterna as chaves Groq por solicitação e tenta as demais quando uma chave falha. `GROQ_MODEL` no servidor define o fallback, que é `openai/gpt-oss-120b`.

## Modelos e comandos

- `.list-ia`: consulta `POST /ai/models`, lista os modelos de conversa gratuitos ativos e mostra o modelo atual.
- `.list-ia 2`: seleciona o segundo modelo da lista.
- A escolha é individual por usuário e fica salva em `src/data/ai-model-preferences.json`.
- O padrão para quem ainda não escolheu é `openai/gpt-oss-120b`.

O catálogo do bot considera os modelos de conversa do plano gratuito e exclui modelos de transcrição, voz e classificação. A lista consultada é armazenada somente em memória por cinco minutos.

## Fluxo

- Conversas normais, respostas detalhadas e personagens usam `POST /ai/chat`.
- A ferramenta `search_web` usa `POST /ai/search`.
- A lista de modelos usa `POST /ai/models`.
- O bot mantém o histórico/memória e decide quando a pesquisa é necessária.
- A API mantém as credenciais dos provedores. O bot conhece somente a chave de autenticação da própria API.

## Ajustes opcionais

    AI_CONCURRENCY=2
    AI_QUEUE_MAX=100
    AI_TIMEOUT_MS=30000
    AI_RETRIES=2

## Testes

    npm run test:ai
    npm run check:syntax
