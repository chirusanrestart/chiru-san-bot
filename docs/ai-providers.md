# Integração de IA

O Chiru-san Bot utiliza exclusivamente a API da Groq para geração de respostas. A chave fica somente no arquivo `.env` local; nunca publique nem compartilhe esse arquivo.

## Configuração

| Variável | Uso |
| --- | --- |
| `GROQ_API_KEY` | Chave de acesso à API da Groq |
| `TAVILY_API_KEY` | Pesquisa web usada pela IA quando necessário |

O modelo padrão é `openai/gpt-oss-120b`. Cada usuário pode selecionar outro modelo de conversa gratuito disponível usando `.list-ia`; a preferência fica salva individualmente em `src/data/ai-model-preferences.json`.

## Catálogo de modelos

O comando consulta `groq.models.list()` e cruza os modelos ativos com a lista de modelos de conversa do plano gratuito. O catálogo fica em cache na memória do processo por cinco minutos. A lista não inclui modelos de transcrição, voz ou classificação que não sejam modelos de conversa.

Modelos reconhecidos:
- `openai/gpt-oss-120b`
- `openai/gpt-oss-20b`
- `qwen/qwen3.8-27b`
- `openai/gpt-oss-safeguard-20b`

A disponibilidade e os limites exatos podem variar por organização. Consulte a [documentação oficial de modelos](https://console.groq.com/docs/models) e os [limites da Groq](https://console.groq.com/docs/rate-limits).

## Ajustes opcionais

    AI_CONCURRENCY=2
    AI_QUEUE_MAX=100
    AI_TIMEOUT_MS=30000
    AI_RETRIES=2

## Comandos

    .list-ia
    .list-ia 2

## Testes

    npm run test:ai
