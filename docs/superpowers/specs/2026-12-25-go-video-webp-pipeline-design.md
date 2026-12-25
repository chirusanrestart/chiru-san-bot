# Pipeline Go experimental de vídeo para WebP animado

## Objetivo

Adicionar ao media engine um caminho explícito, experimental e sem FFmpeg para transformar vídeos MP4/WebM em um único WebP animado. O caminho deve reutilizar o encoder Go já usado pelo conversor de GIF e o redimensionador Vulkan já usado pelo motor de imagens.

## Arquitetura

1. Abrir o arquivo com `github.com/go-avkit/avkit/container` e selecionar a primeira faixa de vídeo.
2. Decodificar os frames em streaming com `github.com/go-avkit/decode`, preservando os timestamps da faixa.
3. Aceitar inicialmente apenas frames YUV 4:2:0 de 8 bits. Rejeitar perfis/formats não suportados com erro explícito, sem chamar outro backend.
4. Amostrar a saída em até 15 FPS e limitar a duração a 15,1 segundos.
5. Converter os frames selecionados para RGBA, redimensionar lotes de até 32 frames usando o helper Vulkan existente e usar o redimensionador Go como fallback.
6. Montar um único WebP animado com `github.com/deepteams/webp/animation`.
7. Escrever atomicamente e respeitar o orçamento de bytes informado pelo chamador.

## Limites iniciais

- Entrada: arquivo regular, entre 1 byte e 64 MiB.
- Duração: no máximo 15,1 segundos.
- Frequência de saída: no máximo 15 FPS.
- Saída: no máximo 227 frames.
- Saída padrão: 1.000.000 bytes; o chamador pode passar um orçamento menor, por exemplo para FIGSOM.
- Lote Vulkan: até 32 frames, respeitando o limite de RGBA já definido pelo helper.

## Escopo e segurança de regressão

- O comando novo `video-sticker-webp` é experimental e explícito.
- O comando não invoca FFmpeg, ffprobe, shell ou outro processo de decodificação.
- O caminho atual de vídeos continua sendo o padrão do bot.
- A integração Node usa Go somente quando `CHIRU_VIDEO_STICKER_BACKEND=go` estiver definido.
- Sem seleção automática e sem fallback silencioso para FFmpeg quando Go foi solicitado explicitamente.
- O caminho de imagens estáticas, o conversor de GIF atual, a extração de áudio FIGSOM e o transporte WhatsApp permanecem sem alterações funcionais.
- Vídeos com codec, profundidade ou amostragem não suportados falham de forma clara. Não há fallback de compatibilidade dentro do comando novo.

## Validação

- Testes unitários para validação de frames, conversão YUV 4:2:0 de 8 bits para RGBA, amostragem de timestamps e limites.
- Teste do encoder garantindo saída WebP animada válida, dimensões 512×512 e contagem de frames.
- Testes do contrato CLI e do seletor de backend Node.
- CI: testes Go, `go vet`, build Linux AMD64 e cross-builds Android ARMv7/ARM64 e Linux ARMv7/ARM64.
- A CI de compilação não substitui a validação com arquivos MP4/WebM reais no A10s. O backend permanece opt-in até esses testes e medições.
