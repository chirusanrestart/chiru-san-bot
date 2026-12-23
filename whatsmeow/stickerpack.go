package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strings"
	"time"

	"go.mau.fi/whatsmeow"
	"go.mau.fi/whatsmeow/proto/waE2E"
	"go.mau.fi/whatsmeow/types"
	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/proto"
)

const (
	maxStickerPackUploadBytes = 128 << 20
	maxStickerPackThumbBytes  = 8 << 20
	maxStickerPackMetadata    = 1 << 20
	maxStickerPackItems       = 60
)

type stickerPackUploadRequest struct {
	PackPath                  string          `json:"packPath"`
	PackFileEncSHA256          string          `json:"packFileEncSHA256"`
	PackFileSHA256             string          `json:"packFileSHA256"`
	PackMediaKey               string          `json:"packMediaKey"`
	PackFileLength             uint64          `json:"packFileLength"`
	ThumbnailPath              string          `json:"thumbnailPath"`
	ThumbnailFileEncSHA256     string          `json:"thumbnailFileEncSHA256"`
	ThumbnailFileSHA256        string          `json:"thumbnailFileSHA256"`
	Metadata                   json.RawMessage `json:"metadata"`
}

func decodeStickerPackHash(value, name string) ([]byte, error) {
	decoded, err := base64.StdEncoding.DecodeString(strings.TrimSpace(value))
	if err != nil {
		return nil, fmt.Errorf("%s inválido: %w", name, err)
	}
	if len(decoded) != 32 {
		return nil, fmt.Errorf("%s precisa ter exatamente 32 bytes", name)
	}
	return decoded, nil
}

func decodeStickerPackMetadata(raw json.RawMessage) (*waE2E.StickerPackMessage, error) {
	if len(raw) == 0 || len(raw) > maxStickerPackMetadata {
		return nil, errors.New("metadados do pacote ausentes ou acima de 1 MiB")
	}

	var pack waE2E.StickerPackMessage
	if err := protojson.Unmarshal(raw, &pack); err != nil {
		return nil, fmt.Errorf("decode StickerPackMessage metadata: %w", err)
	}
	if strings.TrimSpace(pack.GetStickerPackID()) == "" {
		return nil, errors.New("ID do pacote de figurinhas ausente")
	}
	stickers := pack.GetStickers()
	if len(stickers) == 0 || len(stickers) > maxStickerPackItems {
		return nil, fmt.Errorf("o pacote precisa conter entre 1 e %d figurinhas", maxStickerPackItems)
	}
	if strings.TrimSpace(pack.GetTrayIconFileName()) == "" {
		return nil, errors.New("nome do ícone do pacote ausente")
	}
	for index, sticker := range stickers {
		if sticker == nil || strings.TrimSpace(sticker.GetFileName()) == "" {
			return nil, fmt.Errorf("metadados da figurinha %d estão incompletos", index+1)
		}
		if sticker.GetMimetype() != "image/webp" && sticker.GetMimetype() != "application/wasm" {
			return nil, fmt.Errorf("tipo de mídia não suportado na figurinha %d: %q", index+1, sticker.GetMimetype())
		}
	}
	return &pack, nil
}

func uploadStickerPackFile(
	ctx context.Context,
	client *whatsmeow.Client,
	filePath string,
	encryptedHash []byte,
	mediaType whatsmeow.MediaType,
	maxBytes int64,
	label string,
) (string, error) {
	if strings.TrimSpace(filePath) == "" {
		return "", fmt.Errorf("caminho de %s ausente", label)
	}

	file, err := os.Open(filePath)
	if err != nil {
		return "", fmt.Errorf("abrir %s: %w", label, err)
	}
	defer file.Close()

	info, err := file.Stat()
	if err != nil {
		return "", fmt.Errorf("inspecionar %s: %w", label, err)
	}
	if !info.Mode().IsRegular() || info.Size() <= 0 || info.Size() > maxBytes {
		return "", fmt.Errorf("%s precisa ser um arquivo regular entre 1 byte e %d bytes", label, maxBytes)
	}

	response := whatsmeow.UploadResponse{}
	err = client.DangerousInternals().RawUpload(
		ctx,
		file,
		uint64(info.Size()),
		encryptedHash,
		mediaType,
		false,
		&response,
	)
	if err != nil {
		return "", fmt.Errorf("upload de %s ao WhatsApp: %w", label, err)
	}
	if strings.TrimSpace(response.DirectPath) == "" {
		return "", fmt.Errorf("WhatsApp não retornou o caminho remoto de %s", label)
	}
	return response.DirectPath, nil
}

func sendStickerPack(
	ctx context.Context,
	client *whatsmeow.Client,
	to types.JID,
	raw json.RawMessage,
) (whatsmeow.SendResponse, error) {
	if client == nil || !client.IsConnected() || !client.IsLoggedIn() {
		return whatsmeow.SendResponse{}, errors.New("WhatsApp ainda não está conectado")
	}
	if to.IsEmpty() {
		return whatsmeow.SendResponse{}, errors.New("destinatário WhatsApp vazio")
	}

	var request stickerPackUploadRequest
	if err := json.Unmarshal(raw, &request); err != nil {
		return whatsmeow.SendResponse{}, fmt.Errorf("decode sticker-pack upload request: %w", err)
	}
	if request.PackFileLength == 0 || request.PackFileLength > maxStickerPackUploadBytes {
		return whatsmeow.SendResponse{}, errors.New("tamanho original do ZIP do pacote inválido")
	}

	packFileEncSHA256, err := decodeStickerPackHash(request.PackFileEncSHA256, "hash criptográfico do ZIP")
	if err != nil {
		return whatsmeow.SendResponse{}, err
	}
	packFileSHA256, err := decodeStickerPackHash(request.PackFileSHA256, "hash original do ZIP")
	if err != nil {
		return whatsmeow.SendResponse{}, err
	}
	packMediaKey, err := decodeStickerPackHash(request.PackMediaKey, "chave de mídia do pacote")
	if err != nil {
		return whatsmeow.SendResponse{}, err
	}
	thumbnailFileEncSHA256, err := decodeStickerPackHash(request.ThumbnailFileEncSHA256, "hash criptográfico da miniatura")
	if err != nil {
		return whatsmeow.SendResponse{}, err
	}
	thumbnailFileSHA256, err := decodeStickerPackHash(request.ThumbnailFileSHA256, "hash original da miniatura")
	if err != nil {
		return whatsmeow.SendResponse{}, err
	}

	packMessage, err := decodeStickerPackMetadata(request.Metadata)
	if err != nil {
		return whatsmeow.SendResponse{}, err
	}

	packDirectPath, err := uploadStickerPackFile(
		ctx, client, request.PackPath, packFileEncSHA256,
		whatsmeow.MediaStickerPack, maxStickerPackUploadBytes, "ZIP do pacote",
	)
	if err != nil {
		return whatsmeow.SendResponse{}, err
	}

	thumbnailDirectPath, err := uploadStickerPackFile(
		ctx, client, request.ThumbnailPath, thumbnailFileEncSHA256,
		whatsmeow.MediaStickerPackThumbnail, maxStickerPackThumbBytes, "miniatura do pacote",
	)
	if err != nil {
		return whatsmeow.SendResponse{}, err
	}

	packMessage.FileLength = proto.Uint64(request.PackFileLength)
	packMessage.FileSHA256 = packFileSHA256
	packMessage.FileEncSHA256 = packFileEncSHA256
	packMessage.MediaKey = packMediaKey
	packMessage.DirectPath = proto.String(packDirectPath)
	packMessage.MediaKeyTimestamp = proto.Int64(time.Now().Unix())
	packMessage.StickerPackSize = proto.Uint64(request.PackFileLength)
	packMessage.ThumbnailDirectPath = proto.String(thumbnailDirectPath)
	packMessage.ThumbnailSHA256 = thumbnailFileSHA256
	packMessage.ThumbnailEncSHA256 = thumbnailFileEncSHA256
	packMessage.ThumbnailHeight = proto.Uint32(252)
	packMessage.ThumbnailWidth = proto.Uint32(252)

	response, err := client.SendMessage(ctx, to, &waE2E.Message{
		StickerPackMessage: packMessage,
	})
	if err != nil {
		return whatsmeow.SendResponse{}, fmt.Errorf("enviar StickerPackMessage: %w", err)
	}
	return response, nil
}
