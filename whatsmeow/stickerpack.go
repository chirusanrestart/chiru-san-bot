package main

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"image/jpeg"
	"io"
	"os"
	"path"
	"strings"

	"go.mau.fi/whatsmeow"
	"go.mau.fi/whatsmeow/proto/waE2E"
	"go.mau.fi/whatsmeow/types"
	"github.com/chirusanrestart/chiru-san-bot/whatsmeow/internal/mediacache"
	"google.golang.org/protobuf/encoding/protojson"
)

const (
	maxStickerPackUploadBytes = 128 << 20
	maxStickerPackThumbBytes  = 8 << 20
	maxStickerPackMetadata    = 1 << 20
	maxStickerPackItems       = 60
	maxStickerPackEntryBytes  = 1 << 20
)

type stickerPackUploadRequest struct {
	PackPath      string          `json:"packPath"`
	ThumbnailPath string          `json:"thumbnailPath"`
	Metadata      json.RawMessage `json:"metadata"`
	CacheReferenceKey string `json:"cacheReferenceKey,omitempty"`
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
		if path.Base(sticker.GetFileName()) != sticker.GetFileName() {
			return nil, fmt.Errorf("nome de arquivo inválido na figurinha %d", index+1)
		}
	}
	if path.Base(pack.GetTrayIconFileName()) != pack.GetTrayIconFileName() {
		return nil, errors.New("nome de arquivo inválido para o ícone do pacote")
	}
	return &pack, nil
}

func validateStickerPackArchive(filePath string, pack *waE2E.StickerPackMessage) error {
	reader, err := zip.OpenReader(filePath)
	if err != nil {
		return fmt.Errorf("abrir ZIP do pacote: %w", err)
	}
	defer reader.Close()

	expected := make(map[string]struct{}, len(pack.GetStickers())+1)
	expected[pack.GetTrayIconFileName()] = struct{}{}
	for _, sticker := range pack.GetStickers() {
		expected[sticker.GetFileName()] = struct{}{}
	}

	found := make(map[string]struct{}, len(reader.File))
	for _, entry := range reader.File {
		if entry.FileInfo().IsDir() || path.Base(entry.Name) != entry.Name || entry.Name == "" {
			return fmt.Errorf("entrada inválida no ZIP do pacote: %q", entry.Name)
		}
		if entry.UncompressedSize64 == 0 || entry.UncompressedSize64 > maxStickerPackEntryBytes {
			return fmt.Errorf("entrada %q excede o limite de tamanho permitido", entry.Name)
		}
		if _, exists := expected[entry.Name]; !exists {
			return fmt.Errorf("entrada não declarada nos metadados do pacote: %q", entry.Name)
		}
		if _, duplicate := found[entry.Name]; duplicate {
			return fmt.Errorf("entrada duplicada no ZIP do pacote: %q", entry.Name)
		}
		found[entry.Name] = struct{}{}
	}
	if len(found) != len(expected) {
		for name := range expected {
			if _, ok := found[name]; !ok {
				return fmt.Errorf("arquivo declarado não encontrado no ZIP do pacote: %q", name)
			}
		}
	}
	return nil
}

func readStickerPackZIP(filePath string) (*os.File, error) {
	if strings.TrimSpace(filePath) == "" {
		return nil, errors.New("caminho do ZIP do pacote ausente")
	}
	file, err := os.Open(filePath)
	if err != nil {
		return nil, fmt.Errorf("abrir ZIP do pacote: %w", err)
	}
	info, err := file.Stat()
	if err != nil {
		file.Close()
		return nil, fmt.Errorf("inspecionar ZIP do pacote: %w", err)
	}
	if !info.Mode().IsRegular() || info.Size() <= 0 || info.Size() > maxStickerPackUploadBytes {
		file.Close()
		return nil, fmt.Errorf("ZIP do pacote precisa ser um arquivo regular entre 1 byte e %d bytes", maxStickerPackUploadBytes)
	}
	return file, nil
}

func readStickerPackThumbnail(filePath string) ([]byte, uint32, uint32, error) {
	if strings.TrimSpace(filePath) == "" {
		return nil, 0, 0, errors.New("caminho da miniatura do pacote ausente")
	}
	file, err := os.Open(filePath)
	if err != nil {
		return nil, 0, 0, fmt.Errorf("abrir miniatura do pacote: %w", err)
	}
	defer file.Close()

	info, err := file.Stat()
	if err != nil {
		return nil, 0, 0, fmt.Errorf("inspecionar miniatura do pacote: %w", err)
	}
	if !info.Mode().IsRegular() || info.Size() <= 0 || info.Size() > maxStickerPackThumbBytes {
		return nil, 0, 0, fmt.Errorf("miniatura precisa ser um JPEG regular entre 1 byte e %d bytes", maxStickerPackThumbBytes)
	}

	data, err := io.ReadAll(io.LimitReader(file, maxStickerPackThumbBytes+1))
	if err != nil {
		return nil, 0, 0, fmt.Errorf("ler miniatura do pacote: %w", err)
	}
	if len(data) == 0 || len(data) > maxStickerPackThumbBytes {
		return nil, 0, 0, errors.New("miniatura vazia ou acima do limite permitido")
	}

	config, err := jpeg.DecodeConfig(bytes.NewReader(data))
	if err != nil {
		return nil, 0, 0, fmt.Errorf("miniatura do pacote não é um JPEG válido: %w", err)
	}
	if config.Width != 252 || config.Height != 252 {
		return nil, 0, 0, fmt.Errorf("miniatura do pacote precisa ter 252x252 pixels; recebida %dx%d", config.Width, config.Height)
	}
	if _, err := jpeg.Decode(bytes.NewReader(data)); err != nil {
		return nil, 0, 0, fmt.Errorf("miniatura do pacote JPEG está incompleta ou corrompida: %w", err)
	}
	return data, uint32(config.Width), uint32(config.Height), nil
}

func sendStickerPack(
	ctx context.Context,
	client *whatsmeow.Client,
	mediaCache *mediacache.Cache,
	to types.JID,
	raw json.RawMessage,
) (whatsmeow.SendResponse, error) {
	if client == nil || !client.IsConnected() || !client.IsLoggedIn() {
		return whatsmeow.SendResponse{}, errors.New("WhatsApp ainda não está conectado")
	}
	if to.IsEmpty() {
		return whatsmeow.SendResponse{}, errors.New("destinatário WhatsApp vazio")
	}
	if mediaCache == nil {
		return whatsmeow.SendResponse{}, errors.New("cache de mídia Whatsmeow indisponível")
	}
	if client.Store == nil || client.Store.ID == nil {
		return whatsmeow.SendResponse{}, errors.New("identidade da sessão WhatsApp indisponível")
	}

	var request stickerPackUploadRequest
	if err := json.Unmarshal(raw, &request); err != nil {
		return whatsmeow.SendResponse{}, fmt.Errorf("decode sticker-pack upload request: %w", err)
	}

	packMessage, err := decodeStickerPackMetadata(request.Metadata)
	if err != nil {
		return whatsmeow.SendResponse{}, err
	}
	if err := validateStickerPackArchive(request.PackPath, packMessage); err != nil {
		return whatsmeow.SendResponse{}, err
	}

	zipFile, err := readStickerPackZIP(request.PackPath)
	if err != nil {
		return whatsmeow.SendResponse{}, err
	}
	defer zipFile.Close()

	thumbnailData, thumbnailWidth, thumbnailHeight, err := readStickerPackThumbnail(request.ThumbnailPath)
	if err != nil {
		return whatsmeow.SendResponse{}, err
	}

	zipInfo, err := zipFile.Stat()
	if err != nil {
		return whatsmeow.SendResponse{}, fmt.Errorf("inspecionar ZIP do sticker pack: %w", err)
	}
	zipHasher := sha256.New()
	if _, err := io.Copy(zipHasher, zipFile); err != nil {
		return whatsmeow.SendResponse{}, fmt.Errorf("calcular hash do ZIP do sticker pack: %w", err)
	}
	zipSHA256 := zipHasher.Sum(nil)
	if _, err := zipFile.Seek(0, io.SeekStart); err != nil {
		return whatsmeow.SendResponse{}, fmt.Errorf("reposicionar ZIP do sticker pack: %w", err)
	}

	sessionScope := client.Store.ID.String()
	cacheKey := mediacache.KeyForStickerPack(sessionScope, zipSHA256, uint64(zipInfo.Size()), thumbnailData)
	cachedPack, err := mediaCache.UploadStickerPack(
		ctx,
		client,
		sessionScope,
		cacheKey,
		zipFile,
		uint64(zipInfo.Size()),
		zipSHA256,
		thumbnailData,
		thumbnailWidth,
		thumbnailHeight,
		mediacache.MediaOptions{StickerPackMetadata: packMessage},
	)
	if err != nil {
		return whatsmeow.SendResponse{}, fmt.Errorf("preparar sticker pack com cache: %w", err)
	}
	if strings.TrimSpace(request.CacheReferenceKey) != "" {
		if cacheErr := mediaCache.SaveMediaReference(
			sessionScope,
			mediacache.KindStickerPack,
			request.CacheReferenceKey,
			cacheKey,
		); cacheErr != nil {
			fmt.Fprintln(os.Stderr, "whatsmeow: could not save sticker-pack reference:", cacheErr)
		}
	}

	response, err := client.SendMessage(ctx, to, &waE2E.Message{
		StickerPackMessage: cachedPack,
	})
	if err != nil {
		return whatsmeow.SendResponse{}, fmt.Errorf("enviar StickerPackMessage: %w", err)
	}
	return response, nil
}
