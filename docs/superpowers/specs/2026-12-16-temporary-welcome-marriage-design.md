# Temporary, welcome e casamento em grupo

## Objetivo
Adicionar o comando `.temporary` para exibir o tempo acumulado de permanência dos participantes de cada grupo, corrigir o envio automático de boas-vindas e permitir casamentos com mais de duas pessoas.

## Comportamento
- `.temporary` só funciona em grupos e lista participantes atuais com tempo de permanência.
- O tempo acumula enquanto o participante está no grupo. Ao sair, pausa; ao retornar, retoma o acumulado anterior.
- O estado é persistido em `data/group-temporary.json`, com gravação agrupada e atômica. O relógio de parede permite recuperar o intervalo desde o último estado salvo quando o bot reinicia.
- A inicialização reconcilia o estado salvo com os grupos dos quais o socket participa. Participantes novos começam no momento em que são observados.
- `.bemvindo on` já persiste a preferência por grupo. O evento Baileys `group-participants.update` com ação `add` deve enviar a mensagem e mencionar os novos participantes.
- `.casar @pessoa` mantém a arte existente para duas pessoas. Com duas ou mais pessoas marcadas, a certidão é enviada como texto, sem tentar gerar uma arte que só suporta dois retratos.
- Os participantes do casamento são quem executa o comando mais todas as menções válidas, sem duplicatas ou auto-casamento.

## Abordagens
- Alterar somente os comandos: insuficiente para boas-vindas, pois o evento de entrada não passa pelo handler de mensagens.
- Centralizar os eventos no construtor do CommandHandler e manter serviços isolados: escolhido por reutilizar o socket já disponível, sem alterar o fluxo de conexão em `app.js`.
- Reaproveitar o serviço de ranking: descartado porque o estado e a semântica são diferentes.

## Restrições
- Manter dependências atuais e o estilo ESM/Node.
- Preservar o comportamento e a renderização de casamento para duas pessoas.
- Evitar gravação por segundo; persistir com debounce/intervalo e flush no encerramento.
- Não reprocessar histórico de mensagens para inferir entradas antigas.
