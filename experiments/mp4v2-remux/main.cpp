#include <mp4v2/mp4v2.h>

#include <cstdio>
#include <cstring>
#include <iostream>
#include <string>
#include <sys/stat.h>
#include <unistd.h>

namespace {

void removeOutput(const std::string& path) {
    if (!path.empty()) {
        std::remove(path.c_str());
    }
}

int fail(const std::string& message, const std::string& output = "") {
    if (!output.empty()) removeOutput(output);
    std::cerr << "chiru-mp4-remux: " << message << "\n";
    return 1;
}

bool sameFile(const std::string& first, const std::string& second) {
    if (first == second) return true;

    struct stat firstStat {};
    struct stat secondStat {};
    if (stat(first.c_str(), &firstStat) != 0 ||
        stat(second.c_str(), &secondStat) != 0) {
        return false;
    }

    return firstStat.st_dev == secondStat.st_dev &&
           firstStat.st_ino == secondStat.st_ino;
}

} // namespace

int main(int argc, char** argv) {
    if (argc == 2 && std::strcmp(argv[1], "--version") == 0) {
        std::cout << "chiru-mp4-remux 1.0 (MP4v2 2.1.3)\n";
        return 0;
    }

    if (argc != 3) {
        std::cerr << "Usage: chiru-mp4-remux INPUT.mp4 OUTPUT.mp4\n";
        return 2;
    }

    const std::string inputPath(argv[1]);
    const std::string outputPath(argv[2]);

    if (inputPath.empty() || outputPath.empty()) {
        return fail("caminho de entrada ou saída vazio.");
    }

    if (sameFile(inputPath, outputPath)) {
        return fail("entrada e saída apontam para o mesmo arquivo.");
    }

    struct stat inputStat {};
    if (stat(inputPath.c_str(), &inputStat) != 0 ||
        !S_ISREG(inputStat.st_mode) ||
        inputStat.st_size <= 0) {
        return fail("o arquivo de entrada não existe ou está vazio.");
    }

    MP4FileHandle source = MP4Read(inputPath.c_str());
    if (source == MP4_INVALID_FILE_HANDLE) {
        return fail("não foi possível abrir o contêiner MP4 de entrada.");
    }

    const uint32_t videoCount =
        MP4GetNumberOfTracks(source, MP4_VIDEO_TRACK_TYPE);
    if (videoCount == 0) {
        MP4Close(source);
        return fail("nenhuma faixa de vídeo MP4 foi encontrada.");
    }

    const MP4TrackId sourceVideo =
        MP4FindTrackId(source, 0, MP4_VIDEO_TRACK_TYPE);
    if (sourceVideo == MP4_INVALID_TRACK_ID) {
        MP4Close(source);
        return fail("não foi possível identificar a primeira faixa de vídeo.");
    }

    const uint32_t audioCount =
        MP4GetNumberOfTracks(source, MP4_AUDIO_TRACK_TYPE);
    const MP4TrackId sourceAudio = audioCount > 0
        ? MP4FindTrackId(source, 0, MP4_AUDIO_TRACK_TYPE)
        : MP4_INVALID_TRACK_ID;

    if (audioCount > 0 && sourceAudio == MP4_INVALID_TRACK_ID) {
        MP4Close(source);
        return fail("não foi possível identificar a primeira faixa de áudio.");
    }

    MP4FileHandle destination = MP4Create(outputPath.c_str());
    if (destination == MP4_INVALID_FILE_HANDLE) {
        MP4Close(source);
        return fail("não foi possível criar o MP4 de saída.", outputPath);
    }

    const MP4TrackId destinationVideo =
        MP4CopyTrack(source, sourceVideo, destination, false);
    if (destinationVideo == MP4_INVALID_TRACK_ID) {
        MP4Close(destination);
        MP4Close(source);
        return fail("a cópia da faixa de vídeo falhou.", outputPath);
    }

    if (audioCount > 0) {
        const MP4TrackId destinationAudio =
            MP4CopyTrack(source, sourceAudio, destination, false);
        if (destinationAudio == MP4_INVALID_TRACK_ID) {
            MP4Close(destination);
            MP4Close(source);
            return fail("a cópia da faixa de áudio falhou.", outputPath);
        }
    }

    MP4Close(destination);
    MP4Close(source);

    // Keep the previous FFmpeg -movflags +faststart playback layout.
    // MP4Optimize copies media in chunks; it does not decode or re-encode samples.
    if (!MP4Optimize(outputPath.c_str())) {
        return fail("não foi possível otimizar o layout do MP4 para reprodução progressiva.", outputPath);
    }

    struct stat outputStat {};
    if (stat(outputPath.c_str(), &outputStat) != 0 ||
        !S_ISREG(outputStat.st_mode) ||
        outputStat.st_size <= 0) {
        return fail("o MP4 de saída ficou vazio ou inválido.", outputPath);
    }

    std::cout << "OK\n";
    return 0;
}
