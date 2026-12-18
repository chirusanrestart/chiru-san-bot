# Painel de comandos do dono e limite do Rank

## Intent
Permitir que o dono controle comandos diretamente pelo WhatsApp, sem editar arquivos nem reiniciar o bot, e evitar consultas excessivas ao ranking de cada grupo.

## Behavior
- `.painel` é exclusivo do dono e só altera o grupo em que foi enviado.
- Sem argumentos, mostra o estado do Rank, o limite atual e a ajuda dos subcomandos.
- `.painel rank on|off` ativa ou desativa o comando Rank no grupo atual.
- `.painel comando <nome> on|off` ativa ou desativa um comando no grupo atual.
- Nomes alternativos são resolvidos para o nome canônico do comando. Os comandos especiais `mp3` e `mp4` também podem ser controlados.
- O painel não pode desativar a si próprio nem os comandos essenciais de controle: `on`, `off`, `identificador`, `ban`, `kick` e `remover`.
- `.painel ranklimite <1-100|off>` define o número máximo de consultas por usuário em uma janela móvel de 60 minutos. O padrão é 3; `off` remove o limite para aquele grupo.
- O limite é independente por usuário e por grupo. O dono não consome cota.
- O estado dos comandos usa o serviço existente `commandLimiter.js`; a configuração e os horários de uso do Rank são persistidos em `data/rank-command-limits.json`.
- O painel continua disponível quando o bot está desligado no grupo.
- As alterações entram em vigor imediatamente, sem reinicialização.

## Constraints and non-goals
- Não alterar a coleta nem o formato dos dados de `groupRanking.js`.
- Não adicionar dependências.
- Não reestruturar o carregador de comandos.
- Não alterar a autenticação de dono existente; reutilizar `isOwnerMessage`.
- Não permitir alterações em grupos diferentes do grupo atual.

## Approaches
1. Criar um serviço único novo para controlar todos os comandos. Rejeitado porque duplicaria o serviço existente de limites por grupo.
2. Reutilizar `commandLimiter.js` para ativar/desativar comandos e adicionar um serviço pequeno e separado para a cota móvel do Rank. Escolhido porque preserva o formato existente de `command-limits.json`, mantém cada responsabilidade isolada e reduz o risco de regressão.
3. Colocar o controle diretamente no `CommandHandler`. Rejeitado porque misturaria a interface do painel com persistência e regras específicas do Rank.

## Acceptance
- O dono consegue controlar o Rank e outros comandos no grupo atual.
- Usuários comuns não conseguem usar o painel.
- O limite padrão permite três consultas em 60 minutos móveis por usuário/grupo; a quarta é recusada até a primeira consulta expirar.
- Configurar outro limite ou `off` persiste e funciona após reinício.
- O dono ignora a cota.
- O painel funciona com o bot desligado no grupo e não pode bloquear seus próprios controles.
- Testes existentes de comandos, proprietário e ranking continuam compatíveis.
