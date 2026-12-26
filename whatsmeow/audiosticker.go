package main

import (
	"context"
	"errors"
	"fmt"
	"os"

	"go.mau.fi/whatsmeow"
	"go.mau.fi/whatsmeow/proto/waE2E"
	"go.mau.fi/whatsmeow/types"
	"google.golang.org/protobuf/proto"

	"github.com/chirusanrestart/chiru-san-bot/whatsmeow/internal/mediacache"
)

const (
	maxAudioStickerPayloadBytes = 1_000_000
	maxAudioStickerAudioBytes   = 256_000
	audioStickerFrameHeaderBytes = 4
)

func validateAudioStickerPayload(sticker, audio []byte) error {
	if len(sticker) == 0 || len(audio) == 0 {
		return errors.New("a figurinha e o áudio precisam conter dados")
	}
	if len(audio) > maxAudioStickerAudioBytes {
		return fmt.Errorf("o áudio da figurinha ultrapassa %d bytes", maxAudioStickerAudioBytes)
	}
	if len(sticker)+len(audio)+audioStickerFrameHeaderBytes > maxAudioStickerPayloadBytes {
		return fmt.Errorf("a figurinha com áudio ultrapassa %d bytes", maxAudioStickerPayloadBytes)
	}
	if len(sticker) < 12 || string(sticker[:4]) != "RIFF" || string(sticker[8:12]) != "WEBP" {
		return errors.New("a mídia visual da FigSom não é um WebP válido")
	}
	if len(audio) < 4 || string(audio[:4]) != "OggS" {
		return errors.New("o áudio da FigSom não está no contêiner OGG")
	}
	return nil
}

func buildAudioStickerMessage(stickerUpload, audioUpload *waE2E.Message) (*waE2E.Message, error) {
	if stickerUpload == nil || stickerUpload.GetStickerMessage() == nil {
		return nil, errors.New("o upload não retornou uma figurinha WhatsApp")
	}
	if audioUpload == nil || audioUpload.GetAudioMessage() == nil {
		return nil, errors.New("o upload não retornou um áudio WhatsApp")
	}

	stickerMessage, ok := proto.Clone(stickerUpload.GetStickerMessage()).(*waE2E.StickerMessage)
	if !ok || stickerMessage == nil {
		return nil, errors.New("não foi possível copiar os metadados da figurinha")
	}
	audioMessage, ok := proto.Clone(audioUpload.GetAudioMessage()).(*waE2E.AudioMessage)
	if !ok || audioMessage == nil {
		return nil, errors.New("não foi possível copiar os metadados do áudio")
	}

	stickerMessage.Audio = &waE2E.StickerMessage_AudioMessage{
		AudioMessage: audioMessage,
	}
	return &waE2E.Message{StickerMessage: stickerMessage}, nil
}

func sendAudioSticker(
	ctx context.Context,
	client *whatsmeow.Client,
	mediaCache *mediacache.Cache,
	to types.JID,
	stickerPath string,
	audioPath string,
	stickerReferenceKey string,
	audioReferenceKey string,
) (whatsmeow.SendResponse, error) {
	if client == nil || !client.IsConnected() || !client.IsLoggedIn() {
		return whatsmeow.SendResponse{}, errors.New("WhatsApp ainda não está conectado")
	}
	if mediaCache == nil {
		return whatsmeow.SendResponse{}, errors.New("cache de mídia Whatsmeow indisponível")
	}
	if client.Store.ID == nil {
		return whatsmeow.SendResponse{}, errors.New("identidade da sessão WhatsApp indisponível")
	}
	if stickerPath == "" || audioPath == "" {
		return whatsmeow.SendResponse{}, errors.New("os caminhos da figurinha e do áudio são obrigatórios")
	}

	stickerData, err := os.ReadFile(stickerPath)
	if err != nil {
		return whatsmeow.SendResponse{}, fmt.Errorf("ler WebP da FigSom: %w", err)
	}
	audioData, err := os.ReadFile(audioPath)
	if err != nil {
		return whatsmeow.SendResponse{}, fmt.Errorf("ler OGG da FigSom: %w", err)
	}
	if err := validateAudioStickerPayload(stickerData, audioData); err != nil {
		return whatsmeow.SendResponse{}, err
	}

	sessionScope := client.Store.ID.String()
	stickerOptions := mediacache.MediaOptions{
		Mimetype:       "image/webp",
		StickerAnimated: true,
	}
	stickerKey := mediacache.KeyFor(sessionScope, mediacache.KindSticker, stickerData)
	stickerUpload, err := mediaCache.UploadMedia(
		ctx, client, sessionScope, mediacache.KindSticker, stickerKey, stickerData, stickerOptions,
	)
	if err != nil {
		return whatsmeow.SendResponse{}, fmt.Errorf("upload WebP da FigSom: %w", err)
	}

	audioOptions := mediacache.MediaOptions{
		Mimetype:    "audio/ogg; codecs=opus",
		PushToTalk: true,
	}
	audioKey := mediacache.KeyFor(sessionScope, mediacache.KindAudio, audioData)
	audioUpload, err := mediaCache.UploadMedia(
		ctx, client, sessionScope, mediacache.KindAudio, audioKey, audioData, audioOptions,
	)
	if err != nil {
		return whatsmeow.SendResponse{}, fmt.Errorf("upload OGG da FigSom: %w", err)
	}

	if stickerReferenceKey != "" {
		if cacheErr := mediaCache.SaveMediaReference(sessionScope, mediacache.KindSticker, stickerReferenceKey, stickerKey); cacheErr != nil {
			fmt.Fprintln(os.Stderr, "whatsmeow: could not save FigSom sticker reference:", cacheErr)
		}
	}
	if audioReferenceKey != "" {
		if cacheErr := mediaCache.SaveMediaReference(sessionScope, mediacache.KindAudio, audioReferenceKey, audioKey); cacheErr != nil {
			fmt.Fprintln(os.Stderr, "whatsmeow: could not save FigSom audio reference:", cacheErr)
		}
	}

	message, err := buildAudioStickerMessage(stickerUpload, audioUpload)
	if err != nil {
		return whatsmeow.SendResponse{}, err
	}
	response, err := client.SendMessage(ctx, to, message)
	if err != nil {
		return whatsmeow.SendResponse{}, fmt.Errorf("enviar figurinha com som: %w", err)
	}
	return response, nil
}
