export const MAX_ANIMATED_STICKER_BYTES = 1_000_000;
export const STICKER_METADATA_RESERVE_BYTES = 4_096;
export const MAX_ANIMATED_STICKER_ENCODED_BYTES =
    MAX_ANIMATED_STICKER_BYTES - STICKER_METADATA_RESERVE_BYTES;

export const MAX_FIGSOM_TOTAL_BYTES = 1_000_000;
export const FIGSOM_FRAME_HEADER_BYTES = 4;
export const MAX_FIGSOM_AUDIO_BYTES = 256_000;

export function getFigSomStickerBudget(audioBytes, totalBytes = MAX_FIGSOM_TOTAL_BYTES) {
  const safeAudioBytes = Number(audioBytes);
  const safeTotalBytes = Number(totalBytes);
  if (!Number.isSafeInteger(safeAudioBytes) || safeAudioBytes < 1) {
    throw new TypeError("O áudio da figurinha está vazio ou tem tamanho inválido.");
  }
  if (safeAudioBytes > MAX_FIGSOM_AUDIO_BYTES) {
    throw new RangeError("O áudio da figurinha ultrapassou 256.000 bytes.");
  }
  if (!Number.isSafeInteger(safeTotalBytes) || safeTotalBytes < 1) {
    throw new TypeError("O limite total da figurinha com áudio é inválido.");
  }

  const budget = safeTotalBytes -
    FIGSOM_FRAME_HEADER_BYTES -
    safeAudioBytes -
    STICKER_METADATA_RESERVE_BYTES;
  if (budget < 1) {
    throw new RangeError("O áudio da figurinha consome o orçamento disponível para o WebP.");
  }
  return budget;
}

export function assertFigSomPayloadSizes(stickerBytes, audioBytes) {
  const safeStickerBytes = Number(stickerBytes);
  const safeAudioBytes = Number(audioBytes);
  if (!Number.isSafeInteger(safeStickerBytes) || safeStickerBytes < 1 ||
      !Number.isSafeInteger(safeAudioBytes) || safeAudioBytes < 1) {
    throw new TypeError("A figurinha ou o áudio estão vazios ou têm tamanho inválido.");
  }
  if (safeAudioBytes > MAX_FIGSOM_AUDIO_BYTES) {
    throw new RangeError("O áudio da figurinha ultrapassou 256.000 bytes.");
  }

  const totalBytes = FIGSOM_FRAME_HEADER_BYTES + safeStickerBytes + safeAudioBytes;
  if (totalBytes > MAX_FIGSOM_TOTAL_BYTES) {
    throw new RangeError("A figurinha com áudio ultrapassou o limite total de 1.000.000 bytes.");
  }
  return totalBytes;
}
