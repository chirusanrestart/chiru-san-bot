# Design: migração da persistência do Chiru para SQLite

Data: 2026-12-20  
Branch: `feat/sqlite-persistence`  
Base inspecionada: `main` em `6e1084f00ce6e71da4f3b7c81b363ac11d6051e6`

## Intenção

Concentrar a persistência mutável do Chiru em um único banco local `data/chiru.sqlite`, substituindo arquivos JSON que representam estado de runtime. O objetivo é reduzir leituras e gravações de objetos completos, evitar atualizações perdidas entre comandos simultâneos e tornar operações econômicas e de configuração atômicas.

## Objetivos

- Usar um único arquivo SQLite local para estado persistente mutável.
- Atualizar somente as linhas relacionadas à operação, com índices para JIDs, chaves e timestamps consultados frequentemente.
- Tornar compras, vendas, invocações, treinamento, batalhas e alterações de relacionamento transações atômicas.
- Preservar os contratos públicos dos serviços e os resultados esperados pelos comandos existentes.
- Preservar dados e compatibilidade com o Node 24, Termux e hosts Linux usados pelo bot.
- Migrar JSON legado de forma idempotente, verificável e sem apagar os originais.
- Manter o event loop do Baileys livre de operações SQLite síncronas.

## Fora do escopo

- Não alterar fluxo, comandos, regras, preços, chances, limites ou balanceamento de Gacha.
- Não alterar Baileys, criptografia, fila de mensagens, processamento de mídia, FFmpeg ou API de figurinhas.
- Não migrar arquivos de sessão/autenticação administrados pelo Baileys.
- Não converter JSON usado como payload de rede, metadados internos de mídia, manifests do Node ou arquivos de catálogo estáticos em tabelas.
- Não introduzir Redis, servidor de banco externo ou dependência de rede.

## Abordagens consideradas

1. **Tabelas relacionais por domínio (escolhida).** Jogadores, personagens, batalhas, rankings, limites, memórias, sessões e configurações ficam em tabelas próprias. Leituras e gravações são pontuais e indexáveis. É a abordagem que resolve a reserialização de objetos inteiros e permite transações entre saldo e inventário.
2. **Uma tabela genérica chave/valor contendo JSON.** Mais fácil de adaptar, mas preserva boa parte do custo de serializar e substituir objetos inteiros e não oferece consultas/indexação adequadas para os dados mais usados. Rejeitada.
3. **Manter JSON para os estados mais simples.** Menor esforço inicial, porém deixa vários arquivos e caminhos concorrentes de persistência, contrariando o objetivo pedido. Rejeitada para estado mutável; arquivos estáticos e de autenticação ficam fora da migração.

## Arquitetura escolhida

### Acesso ao banco

- Criar um módulo central de banco e um único Worker Thread proprietário da conexão SQLite.
- No Worker, usar `DatabaseSync` de `node:sqlite`, prepared statements reutilizáveis e transações curtas.
- Expor uma API assíncrona tipada ao processo principal para operações de leitura, escrita e lotes transacionais. Não permitir que serviços executem SQL concatenando dados do usuário.
- O Worker serializa as operações na conexão única; o processo principal aguarda Promises sem bloquear o event loop. Não manter transações abertas durante chamadas à IA, WhatsApp ou serviços externos.
- Configurar `PRAGMA journal_mode=WAL`, `foreign_keys=ON`, `busy_timeout` com espera limitada e `synchronous=FULL` inicialmente, priorizando durabilidade dos dados econômicos. O custo real será medido antes de qualquer ajuste de durabilidade.
- Caminho padrão: `data/chiru.sqlite`; permitir substituição por `CHIRU_DB_PATH`.
- O módulo central cria o diretório, inicializa o schema versionado e valida a abertura na inicialização. Falha de persistência não pode virar sucesso silencioso em memória para operações econômicas.
- A API `node:sqlite` no Node 24 está marcada como Release Candidate; ela é nativa, mas ainda tem essa classificação. A implementação fica isolada no Worker para concentrar qualquer adaptação futura sem espalhar dependências por todos os serviços. Fonte: documentação oficial do Node 24.

### Organização de dados

O schema será normalizado por domínio, evitando salvar um objeto completo em uma única coluna:

- **Gacha principal:** perfis de jogador, coleção/personagens por jogador e batalhas. Saldo, fragmentos, níveis, XP, equipamento e estatísticas ficam em colunas apropriadas.
- **MultiRPG:** perfis por mundo/jogo, personagens desbloqueados e batalhas, com chave composta por mundo e jogador.
- **Ranking de grupos:** grupos, membros e contadores por tipo de mensagem. O texto/conteúdo de mensagens não será armazenado.
- **Limites:** ativação de comandos por grupo, configuração do limite de uso do `.rank` e eventos de uso com timestamp, indexados por grupo, usuário e horário.
- **Configurações:** estado habilitado/desabilitado por grupo, boas-vindas, auto-sticker, nome do menu e preferências de modelo por usuário.
- **Relacionamentos:** casamento e amante por grupo e usuário, mantendo simetria e regras atuais.
- **IA e memória:** memória curta, memórias duradouras, seleção de personagem, sessões, mensagens de conversa e contadores de turnos. Mensagens serão linhas individuais ordenadas, preservando o limite atual de histórico.
- **Megapack:** catálogo/histórico com nome normalizado, primeira/última solicitação e contador; estado do scanner; lotes pendentes e textos das mensagens em linhas separadas, preservando retomada após reinício.
- **Cache persistente de metadados:** tabela TTL com chave, valor serializado e expiração. O cache continua em RAM primeiro; o banco é apenas persistência opcional, sem armazenar mídia ou conteúdo de mensagens.

As estruturas de batalha e outros estados que ainda precisem de campos flexíveis serão representadas por colunas explícitas sempre que o formato atual for estável. Um payload JSON dentro do banco só será aceito quando necessário para preservar um formato realmente variável, nunca como substituto de uma tabela inteira.

### Concorrência e consistência

- Cada mutação de domínio será uma transação curta.
- Operações econômicas atualizarão saldo e inventário na mesma transação, evitando saldo debitado sem personagem, ou venda sem crédito.
- Contadores de ranking poderão continuar agrupados em memória por uma janela curta, mas o flush gravará deltas em lote/transação, não o objeto global inteiro.
- Limites de uso serão verificados e consumidos atomicamente na mesma transação; a expiração será consultada por índice de timestamp, sem reescrever todas as listas de usuários.
- Locks de conversa que hoje usam arquivos serão substituídos por coordenação com chave e proprietário no banco, com aquisição/liberação atômicas e timeout, preservando a serialização por usuário/chat/personagem inclusive entre processos. Locks locais em RAM podem continuar como otimização.
- SQLite permite somente um escritor por vez; WAL melhora a coexistência entre leitores e escritor, não cria múltiplos escritores paralelos. O Worker único mantém a fila explícita e previsível.

## Migração dos JSON existentes

1. Na inicialização, verificar versão do schema e registrar migrações em uma tabela própria.
2. Para cada fonte legada existente, ler e validar o formato esperado, converter e inserir em uma transação.
3. Marcar a fonte como importada somente depois do commit bem-sucedido. Reexecuções não duplicam registros.
4. Se um arquivo estiver inválido ou uma importação falhar, interromper essa etapa com erro claro; não marcar como concluída e não substituir dados existentes no banco.
5. Manter os JSON originais intactos como cópias de segurança até a validação do usuário. O runtime deixa de escrever neles após a migração.
6. Respeitar os caminhos legados configuráveis atualmente (`GACHA_DATA_FILE`, `MULTIGACHA_DATA_FILE`, `GROUP_RANKINGS_FILE`, `COMMAND_LIMITS_FILE`, `RANK_COMMAND_LIMITS_FILE`, `RELATIONSHIP_DATA_FILE`, `WELCOME_SETTINGS_FILE`) como fontes de importação quando definidos; `CHIRU_DB_PATH` passa a ser o destino único.
7. Auditar também os arquivos JSON gerados localmente e ignorados pelo Git antes de fechar o inventário. Arquivos de autenticação Baileys e JSON puramente estáticos continuam fora do banco.

Fontes legadas identificadas no código atual incluem: Gacha, MultiRPG, ranking, limites de comandos e de `.rank`, relacionamentos, estados de grupo, boas-vindas, configurações do menu, auto-sticker, memória curta, memória duradoura, conversas de personagens, preferências de modelo, histórico e scanner do megapack, lotes pendentes do scanner e cache persistente de metadados de grupos. A auditoria do repositório confirmou os serviços correspondentes antes da implementação.

## Arquivos e interfaces esperados

- Novo módulo central `src/database/` com Worker, cliente assíncrono, schema/migrations e testes.
- Serviços existentes mantêm seus exports públicos sempre que possível; comandos não devem conhecer SQL nem caminho do banco.
- `package.json` continua sem dependência SQLite externa; Node 24 é requisito explícito para `node:sqlite`.
- Atualizar `.gitignore` para o banco e seus arquivos auxiliares `-wal`/`-shm`, além de manter cópias legadas e arquivos privados fora do Git.
- Atualizar README com caminho do banco, backup/restauração e processo de primeira migração.

## Verificação e critérios de aceite

- Testar abertura, criação de schema, migrations, prepared statements, rollback, reabertura e persistência após reinício.
- Testar importação JSON idempotente com arquivos ausentes, vazios, válidos e inválidos; assegurar que os originais não são removidos.
- Testar concorrência: comandos simultâneos de invocação, compra/venda/treino e uso de limites sem perda de saldo, personagens ou contadores.
- Testar que ranking mantém os totais atuais e não armazena texto de mensagens.
- Testar que conversa/memória mantém seleção, histórico, limites, ordenação e limpeza.
- Rodar todos os testes existentes, `npm run check:syntax` e os novos testes de persistência.
- Medir latência e uso de CPU/RAM em leituras/escritas representativas e em uma carga concorrente de Gacha + ranking. Não declarar ganho sem benchmark comparável.
- Confirmar por busca no código que nenhum serviço de estado migrado ainda lê ou grava seus antigos JSON.
- Nenhum comando ou regra de negócio muda; nenhuma fonte legada é apagada durante a implantação.

## Riscos e chamadas do implementador

- `node:sqlite` é Release Candidate no Node 24; manter o acesso encapsulado no Worker e cobrir a inicialização com teste de runtime.
- Um Worker introduz mensagens assíncronas; preservar retorno e ordem dos serviços com IDs de requisição, tratamento de erro e fechamento limpo.
- `synchronous=FULL` pode aumentar custo de gravação; manter inicialmente pela durabilidade do inventário/economia e medir antes de alterar.
- A migração de conversas e lotes pendentes pode ser volumosa; usar transações em lotes controlados sem carregar tudo na RAM.
- A instância deve possuir diretório gravável para o banco. Se indisponível, falhar com mensagem clara em vez de aceitar alterações que seriam perdidas ao reiniciar.
