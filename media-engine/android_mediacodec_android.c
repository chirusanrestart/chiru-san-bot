//go:build android && cgo

#include "android_mediacodec.h"

#include <android/native_window.h>
#include <media/NdkImage.h>
#include <media/NdkImageReader.h>
#include <media/NdkMediaCodec.h>
#include <media/NdkMediaExtractor.h>
#include <media/NdkMediaFormat.h>

#include <errno.h>
#include <fcntl.h>
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <unistd.h>

struct ChiruMediaCodec {
    int fd;
    AMediaExtractor *extractor;
    AMediaCodec *codec;
    AImageReader *image_reader;
    ANativeWindow *window;
    ssize_t track_index;
    int64_t duration_us;
    int input_eos;
    int output_eos;
};

static void set_error(char *buffer, size_t capacity, const char *message) {
    if (buffer == NULL || capacity == 0) return;
    snprintf(buffer, capacity, "%s", message == NULL ? "unknown MediaCodec error" : message);
}

static void set_status_error(char *buffer, size_t capacity, const char *operation, media_status_t status) {
    if (buffer == NULL || capacity == 0) return;
    snprintf(buffer, capacity, "%s failed with Media NDK status %d", operation, (int)status);
}

static void destroy_decoder(ChiruMediaCodec *decoder) {
    if (decoder == NULL) return;
    if (decoder->codec != NULL) {
        (void)AMediaCodec_stop(decoder->codec);
        (void)AMediaCodec_delete(decoder->codec);
        decoder->codec = NULL;
    }
    if (decoder->image_reader != NULL) {
        AImageReader_delete(decoder->image_reader);
        decoder->image_reader = NULL;
        decoder->window = NULL;
    }
    if (decoder->extractor != NULL) {
        AMediaExtractor_delete(decoder->extractor);
        decoder->extractor = NULL;
    }
    if (decoder->fd >= 0) {
        close(decoder->fd);
        decoder->fd = -1;
    }
    free(decoder);
}

ChiruMediaCodec *chiru_mediacodec_open(const char *path, char *error_message, size_t error_capacity) {
    struct stat file_info;
    ChiruMediaCodec *decoder = NULL;
    AMediaFormat *track_format = NULL;
    const char *mime = NULL;
    int32_t width = 0, height = 0;
    int64_t duration_us = 0;
    media_status_t status;

    if (path == NULL || path[0] == '\0') {
        set_error(error_message, error_capacity, "video input path is empty");
        return NULL;
    }
    decoder = (ChiruMediaCodec *)calloc(1, sizeof(*decoder));
    if (decoder == NULL) {
        set_error(error_message, error_capacity, "allocate MediaCodec decoder failed");
        return NULL;
    }
    decoder->fd = -1;
    decoder->track_index = -1;

    decoder->fd = open(path, O_RDONLY | O_CLOEXEC);
    if (decoder->fd < 0) {
        char message[256];
        snprintf(message, sizeof(message), "open video input failed: %s", strerror(errno));
        set_error(error_message, error_capacity, message);
        destroy_decoder(decoder);
        return NULL;
    }
    if (fstat(decoder->fd, &file_info) != 0 || !S_ISREG(file_info.st_mode) ||
        file_info.st_size <= 0 || file_info.st_size > (64LL << 20)) {
        set_error(error_message, error_capacity, "video input must be a regular file between 1 byte and 64 MiB");
        destroy_decoder(decoder);
        return NULL;
    }

    decoder->extractor = AMediaExtractor_new();
    if (decoder->extractor == NULL) {
        set_error(error_message, error_capacity, "create MediaExtractor failed");
        destroy_decoder(decoder);
        return NULL;
    }
    status = AMediaExtractor_setDataSourceFd(decoder->extractor, decoder->fd, 0, (off64_t)file_info.st_size);
    if (status != AMEDIA_OK) {
        set_status_error(error_message, error_capacity, "set MediaExtractor data source", status);
        destroy_decoder(decoder);
        return NULL;
    }

    size_t track_count = AMediaExtractor_getTrackCount(decoder->extractor);
    for (size_t index = 0; index < track_count; index++) {
        AMediaFormat *candidate = AMediaExtractor_getTrackFormat(decoder->extractor, index);
        if (candidate == NULL) continue;
        const char *candidate_mime = NULL;
        bool has_mime = AMediaFormat_getString(candidate, AMEDIAFORMAT_KEY_MIME, &candidate_mime);
        if (has_mime && candidate_mime != NULL && strncmp(candidate_mime, "video/", 6) == 0) {
            decoder->track_index = (ssize_t)index;
            track_format = candidate;
            mime = candidate_mime;
            break;
        }
        AMediaFormat_delete(candidate);
    }
    if (track_format == NULL || decoder->track_index < 0 || mime == NULL) {
        set_error(error_message, error_capacity, "video track not found by MediaExtractor");
        destroy_decoder(decoder);
        return NULL;
    }

    if (!AMediaFormat_getInt32(track_format, AMEDIAFORMAT_KEY_WIDTH, &width) ||
        !AMediaFormat_getInt32(track_format, AMEDIAFORMAT_KEY_HEIGHT, &height) ||
        width <= 0 || height <= 0 || (int64_t)width * (int64_t)height > 16777216LL) {
        set_error(error_message, error_capacity, "MediaExtractor returned invalid video dimensions");
        AMediaFormat_delete(track_format);
        destroy_decoder(decoder);
        return NULL;
    }
    (void)AMediaFormat_getInt64(track_format, AMEDIAFORMAT_KEY_DURATION, &duration_us);
    if (duration_us > 0) decoder->duration_us = duration_us;

    status = AMediaExtractor_selectTrack(decoder->extractor, (size_t)decoder->track_index);
    if (status != AMEDIA_OK) {
        set_status_error(error_message, error_capacity, "select video track", status);
        AMediaFormat_delete(track_format);
        destroy_decoder(decoder);
        return NULL;
    }

    status = AImageReader_new(width, height, AIMAGE_FORMAT_YUV_420_888, 4, &decoder->image_reader);
    if (status != AMEDIA_OK || decoder->image_reader == NULL) {
        set_status_error(error_message, error_capacity, "create YUV_420_888 ImageReader", status);
        AMediaFormat_delete(track_format);
        destroy_decoder(decoder);
        return NULL;
    }
    status = AImageReader_getWindow(decoder->image_reader, &decoder->window);
    if (status != AMEDIA_OK || decoder->window == NULL) {
        set_status_error(error_message, error_capacity, "get ImageReader native window", status);
        AMediaFormat_delete(track_format);
        destroy_decoder(decoder);
        return NULL;
    }

    decoder->codec = AMediaCodec_createDecoderByType(mime);
    if (decoder->codec == NULL) {
        set_error(error_message, error_capacity, "create hardware decoder for video MIME failed");
        AMediaFormat_delete(track_format);
        destroy_decoder(decoder);
        return NULL;
    }
    status = AMediaCodec_configure(decoder->codec, track_format, decoder->window, NULL, 0);
    AMediaFormat_delete(track_format);
    if (status != AMEDIA_OK) {
        set_status_error(error_message, error_capacity, "configure MediaCodec", status);
        destroy_decoder(decoder);
        return NULL;
    }
    status = AMediaCodec_start(decoder->codec);
    if (status != AMEDIA_OK) {
        set_status_error(error_message, error_capacity, "start MediaCodec", status);
        destroy_decoder(decoder);
        return NULL;
    }
    return decoder;
}

int64_t chiru_mediacodec_duration_us(const ChiruMediaCodec *decoder) {
    return decoder == NULL ? 0 : decoder->duration_us;
}

static int copy_plane(
    const uint8_t *source, size_t source_length, int32_t row_stride, int32_t pixel_stride,
    int32_t start_x, int32_t start_y, int32_t width, int32_t height,
    uint8_t *destination, int32_t destination_stride
) {
    if (source == NULL || destination == NULL || row_stride <= 0 || pixel_stride <= 0 ||
        start_x < 0 || start_y < 0 || width <= 0 || height <= 0 || destination_stride < width) return -1;

    for (int32_t y = 0; y < height; y++) {
        for (int32_t x = 0; x < width; x++) {
            size_t row_offset = (size_t)(start_y + y) * (size_t)row_stride;
            size_t column_offset = (size_t)(start_x + x) * (size_t)pixel_stride;
            if (row_offset > source_length || column_offset >= source_length - row_offset) return -1;
            destination[(size_t)y * (size_t)destination_stride + (size_t)x] = source[row_offset + column_offset];
        }
    }
    return 0;
}

static int copy_image(AImage *image, ChiruMediaCodecFrame *frame, char *error_message, size_t error_capacity) {
    int32_t format = 0, image_width = 0, image_height = 0, plane_count = 0;
    AImageCropRect crop;
    int32_t row_stride[3] = {0, 0, 0}, pixel_stride[3] = {0, 0, 0};
    uint8_t *plane_data[3] = {NULL, NULL, NULL};
    int data_length[3] = {0, 0, 0};
    int64_t timestamp_ns = 0;
    memset(frame, 0, sizeof(*frame));

    if (AImage_getFormat(image, &format) != AMEDIA_OK || format != AIMAGE_FORMAT_YUV_420_888) {
        set_error(error_message, error_capacity, "MediaCodec output is not YUV_420_888");
        return -1;
    }
    if (AImage_getWidth(image, &image_width) != AMEDIA_OK ||
        AImage_getHeight(image, &image_height) != AMEDIA_OK ||
        AImage_getCropRect(image, &crop) != AMEDIA_OK ||
        AImage_getNumberOfPlanes(image, &plane_count) != AMEDIA_OK ||
        plane_count != 3 || AImage_getTimestamp(image, &timestamp_ns) != AMEDIA_OK) {
        set_error(error_message, error_capacity, "read MediaCodec output image metadata failed");
        return -1;
    }
    if (crop.left < 0 || crop.top < 0 || crop.right > image_width || crop.bottom > image_height ||
        crop.right <= crop.left || crop.bottom <= crop.top ||
        (crop.left & 1) != 0 || (crop.top & 1) != 0) {
        set_error(error_message, error_capacity, "MediaCodec output has an invalid or unaligned crop rectangle");
        return -1;
    }

    int32_t width = crop.right - crop.left;
    int32_t height = crop.bottom - crop.top;
    int32_t chroma_width = (width + 1) / 2;
    int32_t chroma_height = (height + 1) / 2;
    for (int plane = 0; plane < 3; plane++) {
        if (AImage_getPlaneData(image, plane, &plane_data[plane], &data_length[plane]) != AMEDIA_OK ||
            AImage_getPlaneRowStride(image, plane, &row_stride[plane]) != AMEDIA_OK ||
            AImage_getPlanePixelStride(image, plane, &pixel_stride[plane]) != AMEDIA_OK ||
            plane_data[plane] == NULL || data_length[plane] <= 0 ||
            row_stride[plane] <= 0 || pixel_stride[plane] <= 0) {
            set_error(error_message, error_capacity, "read YUV_420_888 plane metadata failed");
            return -1;
        }
    }

    frame->y = (uint8_t *)malloc((size_t)width * (size_t)height);
    frame->cb = (uint8_t *)malloc((size_t)chroma_width * (size_t)chroma_height);
    frame->cr = (uint8_t *)malloc((size_t)chroma_width * (size_t)chroma_height);
    if (frame->y == NULL || frame->cb == NULL || frame->cr == NULL) {
        set_error(error_message, error_capacity, "allocate MediaCodec YUV frame failed");
        chiru_mediacodec_release_frame(frame);
        return -1;
    }
    if (copy_plane(plane_data[0], (size_t)data_length[0], row_stride[0], pixel_stride[0],
                   crop.left, crop.top, width, height, frame->y, width) != 0 ||
        copy_plane(plane_data[1], (size_t)data_length[1], row_stride[1], pixel_stride[1],
                   crop.left / 2, crop.top / 2, chroma_width, chroma_height, frame->cb, chroma_width) != 0 ||
        copy_plane(plane_data[2], (size_t)data_length[2], row_stride[2], pixel_stride[2],
                   crop.left / 2, crop.top / 2, chroma_width, chroma_height, frame->cr, chroma_width) != 0) {
        set_error(error_message, error_capacity, "MediaCodec returned truncated or invalid YUV_420_888 planes");
        chiru_mediacodec_release_frame(frame);
        return -1;
    }
    frame->width = width;
    frame->height = height;
    frame->pts_ns = timestamp_ns;
    return 0;
}

int chiru_mediacodec_next(
    ChiruMediaCodec *decoder, ChiruMediaCodecFrame *frame,
    char *error_message, size_t error_capacity
) {
    if (decoder == NULL || frame == NULL) {
        set_error(error_message, error_capacity, "MediaCodec decoder or frame output is null");
        return -1;
    }
    memset(frame, 0, sizeof(*frame));

    const int max_polls = 1000;
    int eos_empty_polls = 0;
    for (int poll = 0; poll < max_polls; poll++) {
        AImage *image = NULL;
        media_status_t image_status = AImageReader_acquireNextImage(decoder->image_reader, &image);
        if (image_status == AMEDIA_OK && image != NULL) {
            int copy_status = copy_image(image, frame, error_message, error_capacity);
            AImage_delete(image);
            return copy_status == 0 ? 1 : -1;
        }
        if (image_status != AMEDIA_IMGREADER_NO_BUFFER_AVAILABLE && image_status != AMEDIA_OK) {
            set_status_error(error_message, error_capacity, "acquire MediaCodec output image", image_status);
            return -1;
        }
        if (decoder->output_eos && decoder->input_eos) {
            if (++eos_empty_polls >= 25) return 0;
        } else {
            eos_empty_polls = 0;
        }

        if (!decoder->input_eos) {
            ssize_t input_index = AMediaCodec_dequeueInputBuffer(decoder->codec, 0);
            if (input_index >= 0) {
                size_t input_capacity = 0;
                uint8_t *input_buffer = AMediaCodec_getInputBuffer(decoder->codec, (size_t)input_index, &input_capacity);
                if (input_buffer == NULL || input_capacity == 0) {
                    set_error(error_message, error_capacity, "get MediaCodec input buffer failed");
                    return -1;
                }

                ssize_t sample_size = -1;
                int64_t sample_time_us = 0;
                int have_video_sample = 0;
                while (1) {
                    ssize_t current_track = AMediaExtractor_getSampleTrackIndex(decoder->extractor);
                    if (current_track < 0) break;
                    if (current_track != decoder->track_index) {
                        if (!AMediaExtractor_advance(decoder->extractor)) break;
                        continue;
                    }
                    have_video_sample = 1;
                    sample_time_us = AMediaExtractor_getSampleTime(decoder->extractor);
                    sample_size = AMediaExtractor_readSampleData(decoder->extractor, input_buffer, input_capacity);
                    break;
                }

                if (!have_video_sample) {
                    media_status_t queue_status = AMediaCodec_queueInputBuffer(
                        decoder->codec, (size_t)input_index, 0, 0, 0, AMEDIACODEC_BUFFER_FLAG_END_OF_STREAM
                    );
                    if (queue_status != AMEDIA_OK) {
                        set_status_error(error_message, error_capacity, "queue MediaCodec end-of-stream", queue_status);
                        return -1;
                    }
                    decoder->input_eos = 1;
                } else {
                    if (sample_size < 0) {
                        set_error(error_message, error_capacity, "MediaExtractor could not read a selected video sample into the codec input buffer");
                        return -1;
                    }
                    if (sample_time_us < 0) {
                        set_error(error_message, error_capacity, "MediaExtractor returned a negative video timestamp");
                        return -1;
                    }
                    media_status_t queue_status = AMediaCodec_queueInputBuffer(
                        decoder->codec, (size_t)input_index, 0, (size_t)sample_size, (uint64_t)sample_time_us, 0
                    );
                    if (queue_status != AMEDIA_OK) {
                        set_status_error(error_message, error_capacity, "queue MediaCodec input sample", queue_status);
                        return -1;
                    }
                    (void)AMediaExtractor_advance(decoder->extractor);
                }
            }
        }

        AMediaCodecBufferInfo output_info;
        memset(&output_info, 0, sizeof(output_info));
        ssize_t output_index = AMediaCodec_dequeueOutputBuffer(decoder->codec, &output_info, 10000);
        if (output_index >= 0) {
            bool end_of_stream = (output_info.flags & AMEDIACODEC_BUFFER_FLAG_END_OF_STREAM) != 0;
            media_status_t release_status = AMediaCodec_releaseOutputBuffer(
                decoder->codec, (size_t)output_index, output_info.size > 0
            );
            if (release_status != AMEDIA_OK) {
                set_status_error(error_message, error_capacity, "release MediaCodec output buffer", release_status);
                return -1;
            }
            if (end_of_stream) decoder->output_eos = 1;
            continue;
        }
        if (output_index == AMEDIACODEC_INFO_OUTPUT_FORMAT_CHANGED ||
            output_index == AMEDIACODEC_INFO_OUTPUT_BUFFERS_CHANGED ||
            output_index == AMEDIACODEC_INFO_TRY_AGAIN_LATER) {
            continue;
        }
        set_error(error_message, error_capacity, "MediaCodec reported an unexpected output-buffer status");
        return -1;
    }

    if (decoder->output_eos && decoder->input_eos) return 0;
    set_error(error_message, error_capacity, "MediaCodec produced no output image before the bounded decode wait expired");
    return -1;
}

void chiru_mediacodec_release_frame(ChiruMediaCodecFrame *frame) {
    if (frame == NULL) return;
    free(frame->y);
    free(frame->cb);
    free(frame->cr);
    memset(frame, 0, sizeof(*frame));
}

void chiru_mediacodec_close(ChiruMediaCodec *decoder) {
    destroy_decoder(decoder);
}
