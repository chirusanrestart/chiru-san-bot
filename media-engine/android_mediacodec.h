#ifndef CHIRU_ANDROID_MEDIACODEC_H
#define CHIRU_ANDROID_MEDIACODEC_H

#include <stddef.h>
#include <stdint.h>

typedef struct ChiruMediaCodec ChiruMediaCodec;

typedef struct ChiruMediaCodecFrame {
    uint8_t *y;
    uint8_t *cb;
    uint8_t *cr;
    int32_t width;
    int32_t height;
    int64_t pts_ns;
} ChiruMediaCodecFrame;

ChiruMediaCodec *chiru_mediacodec_open(const char *path, char *error_message, size_t error_capacity);
int64_t chiru_mediacodec_duration_us(const ChiruMediaCodec *decoder);
int chiru_mediacodec_next(ChiruMediaCodec *decoder, ChiruMediaCodecFrame *frame, char *error_message, size_t error_capacity);
void chiru_mediacodec_release_frame(ChiruMediaCodecFrame *frame);
void chiru_mediacodec_close(ChiruMediaCodec *decoder);

#endif
