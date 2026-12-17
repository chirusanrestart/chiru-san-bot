# Integrações de IA

O Chiru envia as conversas e as pesquisas para a Melissa Downloader API. As chaves Groq e Tavily ficam somente nos Secrets do servidor, não no Termux.

## Configuração do bot

| Variável | Uso |
| --- | --- |
| `MELISSA_API` | Chave de autenticação, igual à `API_KEY` configurada no servidor |
| `GROQ_MODEL` | Modelo solicitado pelo bot; padrão: `openai/gpt-oss-120b` |
| `GROQ_API_KEY` | Opcional, usada localmente apenas para transcrição de áudio pelo Whisper |

No servidor configure `GROQ_API_1`, `GROQ_API_2`, `GROQ_API_3` e `PESQUISA_API`. O servidor alterna as chaves Groq por solicitação e tenta as demais quando uma chave falha. A pesquisa web usa Tavily.

## Fluxo

- Conversas normais, respostas detalhadas e personagens usam `POST /ai/chat`.
- A ferramenta `search_web` usa `POST /ai/search`.
- O bot mantém o histórico/memória e decide quando a pesquisa é necessária.
- A API mantém as credenciais dos provedores. O bot conhece somente a chave de autenticação da própria API.

## Provedor de fallback

O gerenciador ainda aceita provedores OpenAI-compatíveis configurados separadamente. Por padrão, `AI_PROVIDER_ORDER=groq`, que aponta para a Melissa API. Não configure chaves de provedores no bot se a intenção for manter as credenciais centralizadas no servidor.

## Ajustes opcionais

    AI_CONCURRENCY=2
    AI_QUEUE_MAX=100
    AI_TIMEOUT_MS=30000
    AI_RETRIES=2

## Testes

    npm run test:ai
    npm run check:syntax
