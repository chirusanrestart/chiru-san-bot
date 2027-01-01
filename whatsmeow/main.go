package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"os"
	"os/signal"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"sync"
	"syscall"

	_ "github.com/mattn/go-sqlite3"
	"go.mau.fi/whatsmeow"
	"go.mau.fi/whatsmeow/proto/waE2E"
	"go.mau.fi/whatsmeow/store/sqlstore"
	"go.mau.fi/whatsmeow/types"
	"go.mau.fi/whatsmeow/types/events"
	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/proto"

	"github.com/chirusanrestart/chiru-san-bot/whatsmeow/internal/mediacache"
)

const (
	nodeSQLiteInputFD  = uintptr(4)
	nodeSQLiteOutputFD = uintptr(3)
)

var (
	stdoutMu    sync.Mutex
	phoneDigits = regexp.MustCompile(`[^0-9]`)
)

type runtimeCommand struct {
	Type        string `json:"type"`
	ID          uint64 `json:"id"`
	Action      string `json:"action"`
	PhoneNumber string `json:"phoneNumber,omitempty"`
	To          string `json:"to,omitempty"`
	Text               string          `json:"text,omitempty"`
	MessageID          string          `json:"messageId,omitempty"`
	MessageFromMe      bool            `json:"messageFromMe,omitempty"`
	MessageParticipant string          `json:"messageParticipant,omitempty"`
	MediaPath          string          `json:"mediaPath,omitempty"`
	StickerPath        string          `json:"stickerPath,omitempty"`
	AudioPath          string          `json:"audioPath,omitempty"`
	MediaKind    string          `json:"mediaKind,omitempty"`
	CacheReferenceKey string `json:"cacheReferenceKey,omitempty"`
	CacheStickerReferenceKey string `json:"cacheStickerReferenceKey,omitempty"`
	CacheAudioReferenceKey string `json:"cacheAudioReferenceKey,omitempty"`
	MediaOptions json.RawMessage `json:"mediaOptions,omitempty"`
	MediaMessage   json.RawMessage `json:"mediaMessage,omitempty"`
	StickerPack        json.RawMessage `json:"stickerPack,omitempty"`
	RawMessage         json.RawMessage `json:"rawMessage,omitempty"`
	Presence           string          `json:"presence,omitempty"`
	ChatPresence       string          `json:"chatPresence,omitempty"`
	ChatPresenceMedia  string          `json:"chatPresenceMedia,omitempty"`
	PollName           string          `json:"pollName,omitempty"`
	PollOptions        []string        `json:"pollOptions,omitempty"`
	SelectableCount    int             `json:"selectableCount,omitempty"`
}

type commandResult struct {
	Type   string `json:"type"`
	ID     uint64 `json:"id"`
	OK     bool   `json:"ok"`
	Error  string `json:"error,omitempty"`
	Result any    `json:"result,omitempty"`
}

func emit(payload any) {
	encoded, err := json.Marshal(payload)
	if err != nil {
		fmt.Fprintln(os.Stderr, "whatsmeow: could not encode runtime event:", err)
		return
	}

	stdoutMu.Lock()
	_, _ = fmt.Fprintln(os.Stdout, string(encoded))
	stdoutMu.Unlock()
}

func emitEvent(name string, fields map[string]any) {
	payload := map[string]any{
		"type":  "event",
		"event": name,
	}
	for key, value := range fields {
		payload[key] = value
	}
	emit(payload)
}

func sqliteDSN(databasePath string) string {
	query := url.Values{}
	query.Set("_foreign_keys", "on")
	query.Set("_busy_timeout", "5000")
	query.Set("_journal_mode", "WAL")
	return (&url.URL{
		Scheme:   "file",
		Path:     filepath.ToSlash(databasePath),
		RawQuery: query.Encode(),
	}).String()
}

func resolveWhatsmeowDatabasePath() (string, error) {
	configured := strings.TrimSpace(os.Getenv("WHATSMEOW_DB_FILE"))
	if configured == "" {
		configured = filepath.Join("data", "whatsmeow.sqlite")
	}
	absolute, err := filepath.Abs(configured)
	if err != nil {
		return "", fmt.Errorf("resolve WHATSMEOW_DB_FILE: %w", err)
	}

	baileysConfigured := strings.TrimSpace(os.Getenv("AUTH_DB_FILE"))
	if baileysConfigured == "" {
		baileysConfigured = filepath.Join("data", "auth.sqlite")
	}
	baileysAbsolute, err := filepath.Abs(baileysConfigured)
	if err != nil {
		return "", fmt.Errorf("resolve AUTH_DB_FILE for database separation: %w", err)
	}
	if filepath.Clean(absolute) == filepath.Clean(baileysAbsolute) {
		return "", fmt.Errorf(
			"WHATSMEOW_DB_FILE and AUTH_DB_FILE must point to different files (Whatsmeow: %s; Baileys: %s)",
			absolute,
			baileysAbsolute,
		)
	}

	if err := os.MkdirAll(filepath.Dir(absolute), 0o700); err != nil {
		return "", fmt.Errorf("create Whatsmeow database directory: %w", err)
	}
	return absolute, nil
}

func secureSQLiteFile(path string) {
	for _, candidate := range []string{path, path + "-wal", path + "-shm"} {
		if err := os.Chmod(candidate, 0o600); err != nil && !errors.Is(err, os.ErrNotExist) {
			fmt.Fprintln(os.Stderr, "whatsmeow: could not restrict SQLite file permissions:", err)
		}
	}
}

func startMediaCacheBridge() (*mediacache.Cache, error) {
	input := os.NewFile(nodeSQLiteInputFD, "node-sqlite-input")
	output := os.NewFile(nodeSQLiteOutputFD, "node-sqlite-output")
	if input == nil || output == nil {
		return nil, errors.New("Node SQLite bridge file descriptors 3 and 4 are unavailable")
	}

	cache, err := mediacache.OpenNodeSQLite(input, output)
	if err != nil {
		return nil, fmt.Errorf("open media cache through Node SQLite bridge: %w", err)
	}
	return cache, nil
}

func normalizePhoneNumber(value string) (string, error) {
	phone := phoneDigits.ReplaceAllString(value, "")
	if len(phone) < 8 || len(phone) > 15 {
		return "", errors.New("informe o número internacional com código do país, entre 8 e 15 dígitos")
	}
	if strings.HasPrefix(phone, "0") {
		return "", errors.New("o número precisa incluir o código do país e não pode começar com zero")
	}
	return phone, nil
}

func messageToNode(evt *events.Message) (map[string]any, error) {
	if evt == nil || evt.Info.IsFromMe {
		return nil, nil
	}

	unwrapped := evt.UnwrapRaw()
	if unwrapped == nil || unwrapped.Message == nil {
		return nil, nil
	}

	chat := evt.Info.Chat.String()
	if chat == "" || chat == "status@broadcast" ||
		strings.HasSuffix(chat, "@newsletter") ||
		strings.HasSuffix(chat, "@broadcast") {
		return nil, nil
	}

	rawMessage, err := protojson.Marshal(unwrapped.Message)
	if err != nil {
		return nil, fmt.Errorf("encode incoming WhatsApp message: %w", err)
	}

	message := make(map[string]any)
	if err := json.Unmarshal(rawMessage, &message); err != nil {
		return nil, fmt.Errorf("decode incoming WhatsApp message: %w", err)
	}

	key := map[string]any{
		"remoteJid": chat,
		"id":        string(evt.Info.ID),
		"fromMe":    false,
	}
	if evt.Info.IsGroup {
		key["participant"] = evt.Info.Sender.String()
		participantAlt := evt.Info.SenderAlt.String()
		if participantAlt != "" {
			key["participantAlt"] = participantAlt
		}
	}

	timestamp := evt.Info.Timestamp.Unix()
	if timestamp < 0 {
		timestamp = 0
	}

	return map[string]any{
		"type":             "message",
		"key":              key,
		"message":          message,
		"pushName":          evt.Info.PushName,
		"messageTimestamp": timestamp,
	}, nil
}

func groupInfoToMap(info *types.GroupInfo) map[string]any {
	if info == nil {
		return nil
	}

	participants := make([]map[string]any, 0, len(info.Participants))
	for _, participant := range info.Participants {
		admin := ""
		if participant.IsSuperAdmin {
			admin = "superadmin"
		} else if participant.IsAdmin {
			admin = "admin"
		}
		entry := map[string]any{
			"id":          participant.JID.String(),
			"admin":       admin,
			"isAdmin":     participant.IsAdmin,
			"isSuperAdmin": participant.IsSuperAdmin,
		}
		if !participant.PhoneNumber.IsEmpty() {
			entry["phoneNumber"] = participant.PhoneNumber.String()
		}
		if !participant.LID.IsEmpty() {
			entry["lid"] = participant.LID.String()
		}
		if participant.DisplayName != "" {
			entry["name"] = participant.DisplayName
		}
		participants = append(participants, entry)
	}

	owner := info.OwnerJID
	if owner.IsEmpty() {
		owner = info.OwnerPN
	}

	result := map[string]any{
		"id":           info.JID.String(),
		"subject":      info.Name,
		"desc":         info.Topic,
		"announce":     info.IsAnnounce,
		"restrict":     info.IsLocked,
		"size":         info.ParticipantCount,
		"participants": participants,
	}
	if !owner.IsEmpty() {
		result["owner"] = owner.String()
	}
	if !info.GroupCreated.IsZero() {
		result["creation"] = info.GroupCreated.Unix()
	}
	return result
}

func run(ctx context.Context) error {
	sessionDatabasePath, err := resolveWhatsmeowDatabasePath()
	if err != nil {
		return err
	}

	container, err := sqlstore.New(ctx, "sqlite3", sqliteDSN(sessionDatabasePath), nil)
	if err != nil {
		return fmt.Errorf("initialize whatsmeow session store: %w", err)
	}
	defer func() {
		if err := container.Close(); err != nil {
			fmt.Fprintln(os.Stderr, "whatsmeow: failed to close session database:", err)
		}
	}()
	secureSQLiteFile(sessionDatabasePath)

	device, err := container.GetFirstDevice(ctx)
	if err != nil {
		return fmt.Errorf("load whatsmeow device session: %w", err)
	}

	mediaCache, err := startMediaCacheBridge()
	if err != nil {
		return err
	}
	defer func() {
		_ = mediaCache.Close()
	}()

	client := whatsmeow.NewClient(device, nil)
	var pairMu sync.Mutex
	pairCodeRequested := false
	pairPhoneNumber := ""

	generatePairingCode := func(rawPhone string, showPushNotification bool, refresh bool) (string, error) {
		phone := ""
		var err error
		if strings.TrimSpace(rawPhone) == "" {
			pairMu.Lock()
			phone = pairPhoneNumber
			pairMu.Unlock()
			if phone == "" {
				return "", errors.New("nenhum número foi informado para o pareamento")
			}
		} else {
			phone, err = normalizePhoneNumber(rawPhone)
			if err != nil {
				return "", err
			}
		}

		pairMu.Lock()
		if pairCodeRequested && !refresh {
			pairMu.Unlock()
			return "", errors.New("um código de pareamento já foi solicitado nesta conexão")
		}
		pairCodeRequested = true
		pairPhoneNumber = phone
		pairMu.Unlock()

		code, err := client.PairPhone(
			ctx,
			phone,
			showPushNotification,
			whatsmeow.PairClientChrome,
			"Chrome (Linux)",
		)
		if err != nil {
			pairMu.Lock()
			pairCodeRequested = false
			pairMu.Unlock()
			return "", fmt.Errorf("generate WhatsApp pairing code: %w", err)
		}

		emitEvent("pairing_code", map[string]any{"code": code})
		return code, nil
	}

	client.AddEventHandler(func(rawEvent any) {
		switch evt := rawEvent.(type) {
		case *events.Connected:
			go func() {
				if err := client.SendPresence(ctx, types.PresenceUnavailable); err != nil && ctx.Err() == nil {
					fmt.Fprintln(os.Stderr, "whatsmeow: could not set offline presence after connection:", err)
				}
			}()
			emitEvent("connected", map[string]any{
				"jid": func() string {
					if client.Store.ID == nil {
						return ""
					}
					return client.Store.ID.String()
				}(),
			})
		case *events.Disconnected:
			emitEvent("disconnected", nil)
		case *events.PairSuccess:
			emitEvent("pairing_success", map[string]any{"jid": evt.ID.String()})
		case *events.PairError:
			message := "falha ao concluir o pareamento"
			if evt.Error != nil {
				message = evt.Error.Error()
			}
			emitEvent("pairing_error", map[string]any{"error": message})
		case *events.PairCodeRefresh:
			if evt.ForceManualRefresh {
				emitEvent("pairing_code_refresh_required", nil)
				return
			}
			pairMu.Lock()
			phone := pairPhoneNumber
			pairMu.Unlock()
			if phone != "" {
				go func() {
					if _, err := generatePairingCode(phone, false, true); err != nil {
						emitEvent("pairing_error", map[string]any{"error": err.Error()})
					}
				}()
			}
		case *events.Message:
			message, err := messageToNode(evt)
			if err != nil {
				fmt.Fprintln(os.Stderr, "whatsmeow: failed to adapt incoming message:", err)
				return
			}
			if message != nil {
				emit(message)
			}
		}
	})

	var qrChannel <-chan whatsmeow.QRChannelItem
	if device.ID == nil {
		qrChannel, err = client.GetQRChannel(ctx)
		if err != nil {
			return fmt.Errorf("prepare WhatsApp pairing channel: %w", err)
		}

		go func() {
			pairingPromptSent := false
			for item := range qrChannel {
				switch item.Event {
				case "code":
					configuredPhone := strings.TrimSpace(os.Getenv("WHATSAPP_PHONE_NUMBER"))
					if configuredPhone != "" {
						go func() {
							if _, err := generatePairingCode(configuredPhone, true, false); err != nil {
								emitEvent("pairing_error", map[string]any{"error": err.Error()})
							}
						}()
					} else if !pairingPromptSent {
						pairingPromptSent = true
						emitEvent("pairing_required", nil)
					}
				case "success":
					emitEvent("pairing_success", nil)
				case "timeout":
					emitEvent("pairing_timeout", nil)
				case "error":
					message := "WhatsApp encerrou a tentativa de pareamento"
					if item.Error != nil {
						message = item.Error.Error()
					}
					emitEvent("pairing_error", map[string]any{"error": message})
				}
			}
		}()
	}

	go readCommands(ctx, client, mediaCache, generatePairingCode)

	if err := client.Connect(); err != nil {
		return fmt.Errorf("connect whatsmeow client: %w", err)
	}

	if device.ID == nil {
		emitEvent("pairing_waiting", nil)
	} else {
		emitEvent("connecting", nil)
	}

	<-ctx.Done()
	client.Disconnect()
	return nil
}

func readCommands(
	ctx context.Context,
	client *whatsmeow.Client,
	mediaCache *mediacache.Cache,
	generatePairingCode func(string, bool, bool) (string, error),
) {
	scanner := bufio.NewScanner(os.Stdin)
	scanner.Buffer(make([]byte, 64*1024), 4*1024*1024)

	for scanner.Scan() {
		select {
		case <-ctx.Done():
			return
		default:
		}

		var command runtimeCommand
		if err := json.Unmarshal(scanner.Bytes(), &command); err != nil {
			fmt.Fprintln(os.Stderr, "whatsmeow: invalid command from Node:", err)
			continue
		}
		if command.Type != "command" || command.ID == 0 {
			continue
		}

		go func(command runtimeCommand) {
			result, err := handleCommand(ctx, client, mediaCache, command, generatePairingCode)
			response := commandResult{
				Type: "command_result",
				ID:   command.ID,
				OK:   err == nil,
				Result: result,
			}
			if err != nil {
				response.Error = err.Error()
			}
			emit(response)
		}(command)
	}

	if err := scanner.Err(); err != nil {
		fmt.Fprintln(os.Stderr, "whatsmeow: Node command input ended with an error:", err)
	}
}

func decodeDownloadableMessage(kind string, raw json.RawMessage) (whatsmeow.DownloadableMessage, error) {
	if len(raw) == 0 || string(raw) == "null" {
		return nil, errors.New("mensagem de mídia ausente")
	}

	switch kind {
	case "image":
		var message waE2E.ImageMessage
		if err := protojson.Unmarshal(raw, &message); err != nil {
			return nil, fmt.Errorf("decode image message: %w", err)
		}
		return &message, nil
	case "video":
		var message waE2E.VideoMessage
		if err := protojson.Unmarshal(raw, &message); err != nil {
			return nil, fmt.Errorf("decode video message: %w", err)
		}
		return &message, nil
	case "audio":
		var message waE2E.AudioMessage
		if err := protojson.Unmarshal(raw, &message); err != nil {
			return nil, fmt.Errorf("decode audio message: %w", err)
		}
		return &message, nil
	case "document":
		var message waE2E.DocumentMessage
		if err := protojson.Unmarshal(raw, &message); err != nil {
			return nil, fmt.Errorf("decode document message: %w", err)
		}
		return &message, nil
	case "sticker":
		var message waE2E.StickerMessage
		if err := protojson.Unmarshal(raw, &message); err != nil {
			return nil, fmt.Errorf("decode sticker message: %w", err)
		}
		return &message, nil
	case "sticker_pack":
		var message waE2E.StickerPackMessage
		if err := protojson.Unmarshal(raw, &message); err != nil {
			return nil, fmt.Errorf("decode sticker pack message: %w", err)
		}
		return &message, nil
	default:
		return nil, fmt.Errorf("tipo de mídia recebida não suportado: %q", kind)
	}
}

func createTemporaryMediaDownload(data []byte) (map[string]any, error) {
	if len(data) == 0 {
		return nil, errors.New("WhatsApp retornou uma mídia vazia")
	}

	file, err := os.CreateTemp("", "whatsmeow-download-*")
	if err != nil {
		return nil, fmt.Errorf("create temporary media download: %w", err)
	}
	mediaPath := file.Name()
	removeTemporaryFile := true
	defer func() {
		if removeTemporaryFile {
			_ = os.Remove(mediaPath)
		}
	}()

	if _, err := file.Write(data); err != nil {
		_ = file.Close()
		return nil, fmt.Errorf("write temporary media download: %w", err)
	}
	if err := file.Sync(); err != nil {
		_ = file.Close()
		return nil, fmt.Errorf("sync temporary media download: %w", err)
	}
	if err := file.Close(); err != nil {
		return nil, fmt.Errorf("close temporary media download: %w", err)
	}
	removeTemporaryFile = false
	return map[string]any{"mediaPath": mediaPath}, nil
}

func handleCommand(
	ctx context.Context,
	client *whatsmeow.Client,
	mediaCache *mediacache.Cache,
	command runtimeCommand,
	generatePairingCode func(string, bool, bool) (string, error),
) (any, error) {
	switch command.Action {
	case "pair_phone":
		code, err := generatePairingCode(command.PhoneNumber, true, true)
		if err != nil {
			return nil, err
		}
		return map[string]any{"pairingCode": code}, nil

	case "refresh_pairing_code":
		code, err := generatePairingCode("", false, true)
		if err != nil {
			return nil, err
		}
		return map[string]any{"pairingCode": code}, nil

	case "send_text":
		if !client.IsConnected() || !client.IsLoggedIn() {
			return nil, errors.New("WhatsApp ainda não está conectado")
		}
		if strings.TrimSpace(command.Text) == "" {
			return nil, errors.New("a mensagem de texto está vazia")
		}
		if len(command.Text) > 65536 {
			return nil, errors.New("a mensagem excede o limite interno de 65536 bytes")
		}
		to, err := types.ParseJID(strings.TrimSpace(command.To))
		if err != nil {
			return nil, fmt.Errorf("destinatário WhatsApp inválido: %w", err)
		}
		if to.IsEmpty() {
			return nil, errors.New("destinatário WhatsApp vazio")
		}

		response, err := client.SendMessage(ctx, to, &waE2E.Message{
			Conversation: proto.String(command.Text),
		})
		if err != nil {
			return nil, fmt.Errorf("send WhatsApp text message: %w", err)
		}
		return map[string]any{"messageId": string(response.ID)}, nil

	case "send_raw_message":
		if !client.IsConnected() || !client.IsLoggedIn() {
			return nil, errors.New("WhatsApp ainda não está conectado")
		}
		if len(command.RawMessage) == 0 || string(command.RawMessage) == "null" {
			return nil, errors.New("mensagem protobuf não informada")
		}
		to, err := types.ParseJID(strings.TrimSpace(command.To))
		if err != nil || to.IsEmpty() {
			return nil, fmt.Errorf("destinatário WhatsApp inválido: %q", command.To)
		}
		var message waE2E.Message
		if err := protojson.Unmarshal(command.RawMessage, &message); err != nil {
			return nil, fmt.Errorf("decode raw WhatsApp message: %w", err)
		}
		if proto.Size(&message) == 0 {
			return nil, errors.New("mensagem protobuf vazia")
		}
		response, err := client.SendMessage(ctx, to, &message)
		if err != nil {
			return nil, fmt.Errorf("send raw WhatsApp message: %w", err)
		}
		return map[string]any{"messageId": string(response.ID)}, nil

	case "send_poll":
		if !client.IsConnected() || !client.IsLoggedIn() {
			return nil, errors.New("WhatsApp ainda não está conectado")
		}
		to, err := types.ParseJID(strings.TrimSpace(command.To))
		if err != nil || to.IsEmpty() {
			return nil, fmt.Errorf("destinatário WhatsApp inválido: %q", command.To)
		}
		if strings.TrimSpace(command.PollName) == "" || len(command.PollOptions) < 2 {
			return nil, errors.New("enquete precisa de uma pergunta e pelo menos duas opções")
		}
		for _, option := range command.PollOptions {
			if strings.TrimSpace(option) == "" {
				return nil, errors.New("enquete contém uma opção vazia")
			}
		}
		if command.SelectableCount < 0 || command.SelectableCount > len(command.PollOptions) {
			return nil, errors.New("quantidade de opções selecionáveis inválida")
		}
		message := client.BuildPollCreation(command.PollName, command.PollOptions, command.SelectableCount)
		response, err := client.SendMessage(ctx, to, message)
		if err != nil {
			return nil, fmt.Errorf("send WhatsApp poll: %w", err)
		}
		return map[string]any{"messageId": string(response.ID)}, nil

	case "send_presence":
		if !client.IsConnected() || !client.IsLoggedIn() {
			return nil, errors.New("WhatsApp ainda não está conectado")
		}
		var presence types.Presence
		switch strings.ToLower(strings.TrimSpace(command.Presence)) {
		case "available":
			presence = types.PresenceAvailable
		case "unavailable":
			presence = types.PresenceUnavailable
		default:
			return nil, fmt.Errorf("presença não suportada: %q", command.Presence)
		}
		if err := client.SendPresence(ctx, presence); err != nil {
			return nil, fmt.Errorf("update WhatsApp presence: %w", err)
		}
		return map[string]any{"presence": string(presence)}, nil

	case "send_chat_presence":
		if !client.IsConnected() || !client.IsLoggedIn() {
			return nil, errors.New("WhatsApp ainda não está conectado")
		}
		to, err := types.ParseJID(strings.TrimSpace(command.To))
		if err != nil || to.IsEmpty() {
			return nil, fmt.Errorf("destinatário WhatsApp inválido: %q", command.To)
		}
		var state types.ChatPresence
		switch strings.ToLower(strings.TrimSpace(command.ChatPresence)) {
		case "composing":
			state = types.ChatPresenceComposing
		case "paused":
			state = types.ChatPresencePaused
		default:
			return nil, fmt.Errorf("estado de digitação não suportado: %q", command.ChatPresence)
		}
		var media types.ChatPresenceMedia
		switch strings.ToLower(strings.TrimSpace(command.ChatPresenceMedia)) {
		case "", "text":
			media = types.ChatPresenceMediaText
		case "audio":
			media = types.ChatPresenceMediaAudio
		default:
			return nil, fmt.Errorf("tipo de presença de chat não suportado: %q", command.ChatPresenceMedia)
		}
		if err := client.SendChatPresence(ctx, to, state, media); err != nil {
			return nil, fmt.Errorf("update WhatsApp chat presence: %w", err)
		}
		return map[string]any{"chat": to.String(), "state": string(state), "media": string(media)}, nil

	case "get_group_info":
		if !client.IsConnected() || !client.IsLoggedIn() {
			return nil, errors.New("WhatsApp ainda não está conectado")
		}
		to, err := types.ParseJID(strings.TrimSpace(command.To))
		if err != nil || to.IsEmpty() || to.Server != types.GroupServer {
			return nil, fmt.Errorf("JID de grupo inválido: %q", command.To)
		}
		info, err := client.GetGroupInfo(ctx, to)
		if err != nil {
			return nil, fmt.Errorf("get WhatsApp group info: %w", err)
		}
		return groupInfoToMap(info), nil

	case "get_joined_groups":
		if !client.IsConnected() || !client.IsLoggedIn() {
			return nil, errors.New("WhatsApp ainda não está conectado")
		}
		groups, err := client.GetJoinedGroups(ctx)
		if err != nil {
			return nil, fmt.Errorf("get joined WhatsApp groups: %w", err)
		}
		result := make([]map[string]any, 0, len(groups))
		for _, group := range groups {
			if group != nil {
				result = append(result, groupInfoToMap(group))
			}
		}
		return result, nil

	case "edit_text":
		if !client.IsConnected() || !client.IsLoggedIn() {
			return nil, errors.New("WhatsApp ainda não está conectado")
		}
		if strings.TrimSpace(command.MessageID) == "" {
			return nil, errors.New("ID da mensagem original não informado para edição")
		}
		if strings.TrimSpace(command.Text) == "" {
			return nil, errors.New("o texto da edição está vazio")
		}
		to, err := types.ParseJID(strings.TrimSpace(command.To))
		if err != nil {
			return nil, fmt.Errorf("destinatário WhatsApp inválido: %w", err)
		}
		if to.IsEmpty() {
			return nil, errors.New("destinatário WhatsApp vazio")
		}

		edited := client.BuildEdit(
			to,
			types.MessageID(command.MessageID),
			&waE2E.Message{Conversation: proto.String(command.Text)},
		)
		response, err := client.SendMessage(ctx, to, edited)
		if err != nil {
			return nil, fmt.Errorf("edit WhatsApp text message: %w", err)
		}
		return map[string]any{"messageId": string(response.ID)}, nil

	case "send_reaction":
		if !client.IsConnected() || !client.IsLoggedIn() {
			return nil, errors.New("WhatsApp ainda não está conectado")
		}
		if strings.TrimSpace(command.MessageID) == "" {
			return nil, errors.New("ID da mensagem original não informado para reação")
		}
		to, err := types.ParseJID(strings.TrimSpace(command.To))
		if err != nil {
			return nil, fmt.Errorf("destinatário WhatsApp inválido: %w", err)
		}
		if to.IsEmpty() {
			return nil, errors.New("destinatário WhatsApp vazio")
		}

		sender := to
		if command.MessageFromMe {
			if client.Store.ID == nil {
				return nil, errors.New("identidade da sessão WhatsApp indisponível para reagir à própria mensagem")
			}
			sender = *client.Store.ID
		} else if strings.TrimSpace(command.MessageParticipant) != "" {
			sender, err = types.ParseJID(strings.TrimSpace(command.MessageParticipant))
			if err != nil {
				return nil, fmt.Errorf("remetente da mensagem original inválido: %w", err)
			}
		}

		reaction := client.BuildReaction(
			to,
			sender,
			types.MessageID(command.MessageID),
			command.Text,
		)
		response, err := client.SendMessage(ctx, to, reaction)
		if err != nil {
			return nil, fmt.Errorf("send WhatsApp reaction: %w", err)
		}
		return map[string]any{"messageId": string(response.ID)}, nil

	case "send_sticker_pack":
		if !client.IsConnected() || !client.IsLoggedIn() {
			return nil, errors.New("WhatsApp ainda não está conectado")
		}
		to, err := types.ParseJID(strings.TrimSpace(command.To))
		if err != nil {
			return nil, fmt.Errorf("destinatário WhatsApp inválido: %w", err)
		}
		if to.IsEmpty() {
			return nil, errors.New("destinatário WhatsApp vazio")
		}
		response, err := sendStickerPack(ctx, client, mediaCache, to, command.StickerPack)
		if err != nil {
			return nil, fmt.Errorf("send WhatsApp sticker pack: %w", err)
		}
		return map[string]any{"messageId": string(response.ID)}, nil

	case "send_audio_sticker":
		if !client.IsConnected() || !client.IsLoggedIn() {
			return nil, errors.New("WhatsApp ainda não está conectado")
		}
		to, err := types.ParseJID(strings.TrimSpace(command.To))
		if err != nil {
			return nil, fmt.Errorf("destinatário WhatsApp inválido: %w", err)
		}
		if to.IsEmpty() {
			return nil, errors.New("destinatário WhatsApp vazio")
		}
		response, err := sendAudioSticker(
			ctx,
			client,
			mediaCache,
			to,
			command.StickerPath,
			command.AudioPath,
			command.CacheStickerReferenceKey,
			command.CacheAudioReferenceKey,
		)
		if err != nil {
			return nil, fmt.Errorf("send WhatsApp audio sticker: %w", err)
		}
		return map[string]any{"messageId": string(response.ID)}, nil

	case "send_cached_audio_sticker":
		if !client.IsConnected() || !client.IsLoggedIn() {
			return nil, errors.New("WhatsApp ainda não está conectado")
		}
		if mediaCache == nil || client.Store == nil || client.Store.ID == nil {
			return nil, errors.New("cache de mídia ou sessão WhatsApp indisponível")
		}
		if strings.TrimSpace(command.CacheStickerReferenceKey) == "" ||
			strings.TrimSpace(command.CacheAudioReferenceKey) == "" {
			return nil, errors.New("as duas chaves de referência da FigSom são obrigatórias")
		}
		to, err := types.ParseJID(strings.TrimSpace(command.To))
		if err != nil || to.IsEmpty() {
			return nil, fmt.Errorf("destinatário WhatsApp inválido: %q", command.To)
		}

		sessionScope := client.Store.ID.String()
		stickerMessage, err := mediaCache.GetMediaMessageByReference(
			sessionScope,
			mediacache.KindSticker,
			command.CacheStickerReferenceKey,
			mediacache.MediaOptions{Mimetype: "image/webp", StickerAnimated: true},
		)
		if errors.Is(err, mediacache.ErrCacheMiss) {
			return map[string]any{"cacheHit": false}, nil
		}
		if err != nil {
			return nil, fmt.Errorf("read FigSom sticker reference: %w", err)
		}

		audioMessage, err := mediaCache.GetMediaMessageByReference(
			sessionScope,
			mediacache.KindAudio,
			command.CacheAudioReferenceKey,
			mediacache.MediaOptions{Mimetype: "audio/ogg; codecs=opus", PushToTalk: true},
		)
		if errors.Is(err, mediacache.ErrCacheMiss) {
			return map[string]any{"cacheHit": false}, nil
		}
		if err != nil {
			return nil, fmt.Errorf("read FigSom audio reference: %w", err)
		}

		message, err := buildAudioStickerMessage(stickerMessage, audioMessage)
		if err != nil {
			_ = mediaCache.InvalidateMediaReference(sessionScope, mediacache.KindSticker, command.CacheStickerReferenceKey)
			_ = mediaCache.InvalidateMediaReference(sessionScope, mediacache.KindAudio, command.CacheAudioReferenceKey)
			return map[string]any{"cacheHit": false}, nil
		}
		response, err := client.SendMessage(ctx, to, message)
		if err != nil {
			if cacheErr := mediaCache.InvalidateMediaReference(sessionScope, mediacache.KindSticker, command.CacheStickerReferenceKey); cacheErr != nil {
				fmt.Fprintln(os.Stderr, "whatsmeow: could not invalidate FigSom sticker reference:", cacheErr)
			}
			if cacheErr := mediaCache.InvalidateMediaReference(sessionScope, mediacache.KindAudio, command.CacheAudioReferenceKey); cacheErr != nil {
				fmt.Fprintln(os.Stderr, "whatsmeow: could not invalidate FigSom audio reference:", cacheErr)
			}
			return map[string]any{"cacheHit": false}, nil
		}
		return map[string]any{"cacheHit": true, "messageId": string(response.ID)}, nil

	case "send_cached_media":
		if !client.IsConnected() || !client.IsLoggedIn() {
			return nil, errors.New("WhatsApp ainda não está conectado")
		}
		if mediaCache == nil || client.Store == nil || client.Store.ID == nil {
			return nil, errors.New("cache de mídia ou sessão WhatsApp indisponível")
		}
		if strings.TrimSpace(command.CacheReferenceKey) == "" {
			return nil, errors.New("chave de referência de mídia não informada")
		}
		to, err := types.ParseJID(strings.TrimSpace(command.To))
		if err != nil || to.IsEmpty() {
			return nil, fmt.Errorf("destinatário WhatsApp inválido: %q", command.To)
		}
		kind := mediacache.MediaKind(strings.TrimSpace(command.MediaKind))
		var options mediacache.MediaOptions
		if len(command.MediaOptions) > 0 && string(command.MediaOptions) != "null" {
			if err := json.Unmarshal(command.MediaOptions, &options); err != nil {
				return nil, fmt.Errorf("decode cached media send options: %w", err)
			}
		}
		message, err := mediaCache.GetMediaMessageByReference(
			client.Store.ID.String(),
			kind,
			command.CacheReferenceKey,
			options,
		)
		if errors.Is(err, mediacache.ErrCacheMiss) {
			return map[string]any{"cacheHit": false}, nil
		}
		if err != nil {
			return nil, fmt.Errorf("read WhatsApp media reference cache: %w", err)
		}
		response, err := client.SendMessage(ctx, to, message)
		if err != nil {
			if cacheErr := mediaCache.InvalidateMediaReference(
				client.Store.ID.String(), kind, command.CacheReferenceKey,
			); cacheErr != nil {
				fmt.Fprintln(os.Stderr, "whatsmeow: could not invalidate rejected media reference:", cacheErr)
			}
			// A reference rejected by WhatsApp is a cache miss. Let Node execute
			// the original download/processing/upload path instead of failing early.
			return map[string]any{"cacheHit": false}, nil
		}
		return map[string]any{"cacheHit": true, "messageId": string(response.ID)}, nil

	case "send_media":
		if !client.IsConnected() || !client.IsLoggedIn() {
			return nil, errors.New("WhatsApp ainda não está conectado")
		}
		if mediaCache == nil {
			return nil, errors.New("cache de mídia Whatsmeow indisponível")
		}
		if strings.TrimSpace(command.MediaPath) == "" {
			return nil, errors.New("caminho temporário da mídia não informado")
		}

		to, err := types.ParseJID(strings.TrimSpace(command.To))
		if err != nil {
			return nil, fmt.Errorf("destinatário WhatsApp inválido: %w", err)
		}
		if to.IsEmpty() {
			return nil, errors.New("destinatário WhatsApp vazio")
		}
		if client.Store.ID == nil {
			return nil, errors.New("identidade da sessão WhatsApp indisponível")
		}

		data, err := os.ReadFile(command.MediaPath)
		if err != nil {
			return nil, fmt.Errorf("read media file for upload: %w", err)
		}
		if len(data) == 0 {
			return nil, errors.New("arquivo de mídia vazio")
		}

		var options mediacache.MediaOptions
		if len(command.MediaOptions) > 0 && string(command.MediaOptions) != "null" {
			if err := json.Unmarshal(command.MediaOptions, &options); err != nil {
				return nil, fmt.Errorf("decode media send options: %w", err)
			}
		}

		sessionScope := client.Store.ID.String()
		kind := mediacache.MediaKind(strings.TrimSpace(command.MediaKind))
		cacheKey := mediacache.KeyFor(sessionScope, kind, data)
		response, err := mediaCache.SendMedia(
			ctx, client, to, sessionScope, kind, cacheKey, data, options,
		)
		if err != nil {
			return nil, fmt.Errorf("send WhatsApp %s: %w", kind, err)
		}
		if strings.TrimSpace(command.CacheReferenceKey) != "" {
			if cacheErr := mediaCache.SaveMediaReference(
				sessionScope, kind, command.CacheReferenceKey, cacheKey,
			); cacheErr != nil {
				fmt.Fprintln(os.Stderr, "whatsmeow: could not save logical media reference:", cacheErr)
			}
		}
		return map[string]any{"messageId": string(response.ID)}, nil

	case "download_media":
		if !client.IsConnected() || !client.IsLoggedIn() {
			return nil, errors.New("WhatsApp ainda não está conectado")
		}
		downloadable, err := decodeDownloadableMessage(command.MediaKind, command.MediaMessage)
		if err != nil {
			return nil, err
		}
		data, err := client.Download(ctx, downloadable)
		if err != nil {
			return nil, fmt.Errorf("download WhatsApp %s: %w", command.MediaKind, err)
		}
		return createTemporaryMediaDownload(data)

	case "download_sticker_pack_thumbnail":
		if !client.IsConnected() || !client.IsLoggedIn() {
			return nil, errors.New("WhatsApp ainda não está conectado")
		}
		if len(command.MediaMessage) == 0 || string(command.MediaMessage) == "null" {
			return nil, errors.New("mensagem de pacote de figurinhas ausente")
		}
		var message waE2E.StickerPackMessage
		if err := protojson.Unmarshal(command.MediaMessage, &message); err != nil {
			return nil, fmt.Errorf("decode sticker pack thumbnail message: %w", err)
		}
		data, err := client.DownloadThumbnail(ctx, &message)
		if err != nil {
			return nil, fmt.Errorf("download WhatsApp sticker pack thumbnail: %w", err)
		}
		return createTemporaryMediaDownload(data)

	default:
		return nil, fmt.Errorf("ação Whatsmeow não suportada: %q", command.Action)
	}
}

func main() {
	// Keep Go's automatic GOMAXPROCS selection enabled. Reading it with 0
	// reports effective parallelism without overriding CPU quota/affinity
	// detection or disabling the runtime's automatic updates.
	fmt.Fprintf(os.Stderr, "whatsmeow: Go parallelism: GOMAXPROCS=%d, detected CPUs=%d\n", runtime.GOMAXPROCS(0), runtime.NumCPU())

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	if err := run(ctx); err != nil {
		emitEvent("fatal", map[string]any{"error": err.Error()})
		fmt.Fprintln(os.Stderr, "whatsmeow:", err)
		os.Exit(1)
	}
}
