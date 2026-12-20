export const MAX_ANIMATED_STICKER_BYTES = 1_000_000;
export const STICKER_METADATA_RESERVE_BYTES = 4_096;
export const MAX_ANIMATED_STICKER_ENCODED_BYTES =
    MAX_ANIMATED_STICKER_BYTES - STICKER_METADATA_RESERVE_BYTES;

export const MAX_FIGSOM_TOTAL_BYTES = 1_000_000;
export const FIGSOM_FRAME_HEADER_BYTES = 4;
export const MAX_FIGSOM_AUDIO_BYTES = 256_000;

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
