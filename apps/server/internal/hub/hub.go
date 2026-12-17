// Package hub implements MAROVE's authoritative in-memory room hub and
// WebSocket protocol. State is intentionally ephemeral for M001.3; persistence
// and authenticated identity/RBAC arrive in later milestones.
package hub

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"regexp"
	"sync"
	"time"

	"github.com/coder/websocket"
)

const (
	// DefaultReadLimit is the maximum size of a single inbound WebSocket
	// message in bytes. Protocol payloads are tiny; the limit prevents
	// memory-exhaustion attempts.
	DefaultReadLimit int64 = 4096
	// DefaultSendBuffer is the bounded per-client outbound queue length.
	DefaultSendBuffer = 32
	// DefaultWriteTimeout bounds each WebSocket write.
	DefaultWriteTimeout = 5 * time.Second
	// PlaybackLeadTime schedules playback:sync slightly in the future so
	// clients can align local players to the same server timestamp.
	PlaybackLeadTime = 250 * time.Millisecond
)

var roomIDPattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$`)

// videoIDPattern matches an exact 11-character YouTube video ID. Raw URLs and
// arbitrary strings are rejected; clients must extract and validate the ID
// before sending it.
var videoIDPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{11}$`)

// Options configures a Hub. Zero values are replaced with safe defaults.
type Options struct {
	ReadLimit    int64
	SendBuffer   int
	WriteTimeout time.Duration
	Clock        func() time.Time
	IDGenerator  func() (string, error)
}

// Option modifies Hub construction options.
type Option func(*Options)

// WithReadLimit overrides the per-message read limit in bytes.
func WithReadLimit(limit int64) Option {
	return func(o *Options) {
		if limit > 0 {
			o.ReadLimit = limit
		}
	}
}

// WithSendBuffer overrides the bounded per-client outbound queue length.
func WithSendBuffer(size int) Option {
	return func(o *Options) {
		if size > 0 {
			o.SendBuffer = size
		}
	}
}

// WithWriteTimeout overrides the per-write timeout.
func WithWriteTimeout(timeout time.Duration) Option {
	return func(o *Options) {
		if timeout > 0 {
			o.WriteTimeout = timeout
		}
	}
}

// WithClock injects a clock for deterministic tests. It must be safe for
// concurrent use.
func WithClock(clock func() time.Time) Option {
	return func(o *Options) {
		if clock != nil {
			o.Clock = clock
		}
	}
}

// WithIDGenerator injects a client ID generator for deterministic tests.
// Generated IDs must be non-empty and unique among active clients.
func WithIDGenerator(generator func() (string, error)) Option {
	return func(o *Options) {
		if generator != nil {
			o.IDGenerator = generator
		}
	}
}

// Hub owns all rooms and active connections. All mutable room and membership
// state is guarded by mu. Client outbound channels are bounded and never closed
// by the Hub; cancellation stops writes and triggers disconnect cleanup.
type Hub struct {
	mu           sync.Mutex
	rooms        map[string]*room
	clients      map[string]*client
	closed       bool
	readLimit    int64
	sendBuffer   int
	writeTimeout time.Duration
	now          func() time.Time
	newID        func() (string, error)
}

type room struct {
	id       string
	revision uint64
	hostID   string
	members  []*client
	playback PlaybackState
}

type client struct {
	id     string
	conn   *websocket.Conn
	send   chan []byte
	ctx    context.Context
	cancel context.CancelFunc

	// roomID is guarded by Hub.mu.
	roomID string
}

// New creates an in-memory Hub with bounded per-client queues and a strict
// read limit.
func New(options ...Option) *Hub {
	opts := Options{
		ReadLimit:    DefaultReadLimit,
		SendBuffer:   DefaultSendBuffer,
		WriteTimeout: DefaultWriteTimeout,
		Clock:        time.Now,
		IDGenerator:  generateClientID,
	}
	for _, option := range options {
		if option != nil {
			option(&opts)
		}
	}
	if opts.ReadLimit <= 0 {
		opts.ReadLimit = DefaultReadLimit
	}
	if opts.SendBuffer <= 0 {
		opts.SendBuffer = DefaultSendBuffer
	}
	if opts.WriteTimeout <= 0 {
		opts.WriteTimeout = DefaultWriteTimeout
	}
	if opts.Clock == nil {
		opts.Clock = time.Now
	}
	if opts.IDGenerator == nil {
		opts.IDGenerator = generateClientID
	}
	return &Hub{
		rooms:        make(map[string]*room),
		clients:      make(map[string]*client),
		readLimit:    opts.ReadLimit,
		sendBuffer:   opts.SendBuffer,
		writeTimeout: opts.WriteTimeout,
		now:          opts.Clock,
		newID:        opts.IDGenerator,
	}
}

func generateClientID() (string, error) {
	var raw [12]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return "", fmt.Errorf("generate client id: %w", err)
	}
	return "c_" + hex.EncodeToString(raw[:]), nil
}

// CloseAll marks the hub closed, cancels every active client context, and
// closes every active WebSocket connection. It is safe to call during shutdown.
func (h *Hub) CloseAll() {
	h.mu.Lock()
	h.closed = true
	clients := make([]*client, 0, len(h.clients))
	for _, c := range h.clients {
		clients = append(clients, c)
		c.cancel()
	}
	h.mu.Unlock()

	for _, c := range clients {
		_ = c.conn.CloseNow()
	}
}

// Serve runs one upgraded WebSocket connection until it disconnects or the hub
// closes. It applies the strict read limit, starts a bounded writer goroutine,
// and guarantees context cancellation, connection close, and room cleanup.
func (h *Hub) Serve(conn *websocket.Conn) {
	if conn == nil {
		return
	}
	conn.SetReadLimit(h.readLimit)

	c, err := h.register(conn)
	if err != nil {
		_ = conn.CloseNow()
		return
	}
	defer conn.CloseNow()
	defer c.cancel()

	writerDone := make(chan struct{})
	go func() {
		defer close(writerDone)
		h.writeLoop(c)
	}()

	h.readLoop(c)

	c.cancel()
	_ = conn.CloseNow()
	<-writerDone
	h.removeClient(c)
}

func (h *Hub) register(conn *websocket.Conn) (*client, error) {
	ctx, cancel := context.WithCancel(context.Background())

	h.mu.Lock()
	defer h.mu.Unlock()
	if h.closed {
		cancel()
		return nil, errors.New("hub is closed")
	}

	id, err := h.newID()
	if err != nil {
		cancel()
		return nil, err
	}
	if id == "" {
		cancel()
		return nil, errors.New("id generator returned an empty id")
	}
	if _, exists := h.clients[id]; exists {
		cancel()
		return nil, errors.New("id generator returned a duplicate id")
	}

	ready, err := json.Marshal(SessionReadyMessage{
		Type:     TypeSessionReady,
		ClientID: id,
		ServerTs: h.nowMs(),
	})
	if err != nil {
		cancel()
		return nil, fmt.Errorf("marshal session ready: %w", err)
	}

	c := &client{
		id:     id,
		conn:   conn,
		send:   make(chan []byte, h.sendBuffer),
		ctx:    ctx,
		cancel: cancel,
	}
	// Capacity is at least 1, so the first message always enqueues.
	c.send <- ready
	h.clients[id] = c
	return c, nil
}

func (h *Hub) writeLoop(c *client) {
	for {
		select {
		case <-c.ctx.Done():
			return
		case payload := <-c.send:
			writeCtx, cancel := context.WithTimeout(c.ctx, h.writeTimeout)
			err := c.conn.Write(writeCtx, websocket.MessageText, payload)
			cancel()
			if err != nil {
				c.cancel()
				return
			}
		}
	}
}

func (h *Hub) readLoop(c *client) {
	for {
		messageType, payload, err := c.conn.Read(c.ctx)
		if err != nil {
			return
		}
		receivedAt := h.nowMs()
		if messageType != websocket.MessageText {
			h.sendErrorMessage(c, "invalid_message", "only text JSON messages are supported")
			continue
		}
		h.handleMessage(c, receivedAt, payload)
	}
}

func (h *Hub) handleMessage(c *client, receivedAt int64, payload []byte) {
	var msg inMessage
	if err := json.Unmarshal(payload, &msg); err != nil {
		h.sendErrorMessage(c, "invalid_message", "message must be a JSON object with a known type")
		return
	}

	switch msg.Type {
	case TypeTimePing:
		h.sendToClient(c, TimePongMessage{
			Type:         TypeTimePong,
			ClientSentAt: msg.ClientSentAt,
			ServerRecvAt: receivedAt,
			ServerSentAt: h.nowMs(),
		})
	case TypeRoomJoin:
		h.handleRoomJoin(c, msg.RoomID)
	case TypeRoomLeave:
		h.handleRoomLeave(c, msg.RoomID)
	case TypePlaybackControl:
		h.handlePlaybackControl(c, msg)
	default:
		h.sendErrorMessage(c, "unknown_type", "unsupported message type")
	}
}

func (h *Hub) handleRoomJoin(c *client, roomID string) {
	if !roomIDPattern.MatchString(roomID) {
		h.sendErrorMessage(c, "invalid_room_id", "roomId must be 1-64 characters: letters, digits, underscore, or hyphen, starting with a letter or digit")
		return
	}

	h.mu.Lock()
	defer h.mu.Unlock()
	if h.closed {
		h.sendErrorMessage(c, "server_closing", "server is shutting down")
		return
	}

	if c.roomID == roomID {
		// Re-joining the current room is idempotent: return a fresh snapshot
		// without changing membership or revision.
		if existing := h.rooms[roomID]; existing != nil {
			h.sendRoomStateToLocked(existing, c, h.nowMs())
		}
		return
	}
	if c.roomID != "" {
		// Switching rooms leaves the previous room first (without a separate
		// room:left acknowledgement) and cleans it up if it becomes empty.
		h.detachFromRoomLocked(c, false)
	}

	activeRoom := h.rooms[roomID]
	if activeRoom == nil {
		activeRoom = &room{
			id:     roomID,
			hostID: c.id,
			playback: PlaybackState{
				Action:          ActionPause,
				Position:        0,
				StartAtServerTs: 0,
			},
		}
		h.rooms[roomID] = activeRoom
	}
	activeRoom.members = append(activeRoom.members, c)
	activeRoom.revision++
	c.roomID = roomID
	h.broadcastRoomStateLocked(activeRoom, h.nowMs())
}

func (h *Hub) handleRoomLeave(c *client, roomID string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if c.roomID == "" {
		h.sendErrorMessage(c, "not_in_room", "client is not in a room")
		return
	}
	if roomID != "" && roomID != c.roomID {
		h.sendErrorMessage(c, "not_in_room", "client is not in the requested room")
		return
	}
	h.detachFromRoomLocked(c, true)
}

func (h *Hub) handlePlaybackControl(c *client, msg inMessage) {
	h.mu.Lock()
	defer h.mu.Unlock()

	if c.roomID == "" {
		h.sendErrorMessage(c, "not_in_room", "client must join a room before controlling playback")
		return
	}
	room := h.rooms[c.roomID]
	if room == nil {
		h.sendErrorMessage(c, "not_in_room", "client is not in an active room")
		return
	}

	// Authoritative host check: identity comes from the connection-bound ID,
	// never from a client-supplied role, host flag, or senderId field.
	// Authorization precedes payload validation so non-hosts always receive
	// error:forbidden.
	if room.hostID != c.id {
		h.sendToClient(c, ErrorMessage{
			Type:    TypeErrorForbidden,
			Code:    "forbidden",
			Message: "only the room host may control playback",
		})
		return
	}

	if msg.Action != ActionPlay && msg.Action != ActionPause && msg.Action != ActionSeek {
		h.sendErrorMessage(c, "invalid_action", "action must be play, pause, or seek")
		return
	}
	if msg.Position == nil || math.IsNaN(*msg.Position) || math.IsInf(*msg.Position, 0) || *msg.Position < 0 {
		h.sendErrorMessage(c, "invalid_position", "position must be a finite, non-negative number")
		return
	}
	if msg.VideoID != "" && !videoIDPattern.MatchString(msg.VideoID) {
		h.sendErrorMessage(c, "invalid_video_id", "videoId must be an 11-character YouTube video ID")
		return
	}

	now := h.nowMs()
	startAt := now + PlaybackLeadTime.Milliseconds()
	position := *msg.Position
	videoID := room.playback.VideoID
	if msg.VideoID != "" {
		videoID = msg.VideoID
	}

	room.revision++
	room.playback = PlaybackState{
		Action:          msg.Action,
		Position:        position,
		StartAtServerTs: startAt,
		VideoID:         videoID,
	}
	h.broadcastLocked(room, PlaybackSyncMessage{
		Type:            TypePlaybackSync,
		RoomID:          room.id,
		Revision:        room.revision,
		Action:          msg.Action,
		Position:        position,
		StartAtServerTs: startAt,
		SenderID:        c.id,
		ServerTs:        now,
		VideoID:         videoID,
	})
}

// detachFromRoomLocked removes c from its current room. The caller must hold
// h.mu. If the room becomes empty it is deleted; otherwise the revision is
// incremented, a departed host is replaced by the earliest remaining member,
// and the new room snapshot is broadcast to remaining members.
func (h *Hub) detachFromRoomLocked(c *client, notifyClient bool) {
	oldRoomID := c.roomID
	if oldRoomID == "" {
		return
	}
	c.roomID = ""
	if notifyClient {
		h.sendToClient(c, RoomLeftMessage{Type: TypeRoomLeft, RoomID: oldRoomID})
	}

	room := h.rooms[oldRoomID]
	if room == nil {
		return
	}
	for i, member := range room.members {
		if member == c {
			room.members = append(room.members[:i], room.members[i+1:]...)
			break
		}
	}
	if len(room.members) == 0 {
		delete(h.rooms, oldRoomID)
		return
	}

	room.revision++
	if room.hostID == c.id {
		// Temporary pre-auth host continuity: promote the earliest remaining
		// member until M002 supplies authenticated ownership.
		room.hostID = room.members[0].id
	}
	h.broadcastRoomStateLocked(room, h.nowMs())
}

func (h *Hub) removeClient(c *client) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if _, exists := h.clients[c.id]; !exists {
		return
	}
	delete(h.clients, c.id)
	if c.roomID != "" {
		h.detachFromRoomLocked(c, false)
	}
}

func (h *Hub) sendErrorMessage(c *client, code, message string) {
	h.sendToClient(c, ErrorMessage{Type: TypeError, Code: code, Message: message})
}

func (h *Hub) sendToClient(c *client, message any) {
	payload, err := json.Marshal(message)
	if err != nil {
		return
	}
	if !c.enqueue(payload) {
		c.cancel()
	}
}

func (h *Hub) broadcastLocked(room *room, message any) {
	payload, err := json.Marshal(message)
	if err != nil {
		return
	}
	for _, member := range room.members {
		if !member.enqueue(payload) {
			// Slow or dead consumer: cancel it. Its read loop exits and
			// removeClient cleans up its room membership.
			member.cancel()
		}
	}
}

func (h *Hub) broadcastRoomStateLocked(room *room, now int64) {
	message := RoomStateMessage{
		Type:         TypeRoomState,
		RoomID:       room.id,
		Revision:     room.revision,
		HostID:       room.hostID,
		Participants: roomParticipantIDs(room),
		Playback:     room.playback,
		ServerTs:     now,
	}
	h.broadcastLocked(room, message)
}

func (h *Hub) sendRoomStateToLocked(room *room, c *client, now int64) {
	h.sendToClient(c, RoomStateMessage{
		Type:         TypeRoomState,
		RoomID:       room.id,
		Revision:     room.revision,
		HostID:       room.hostID,
		Participants: roomParticipantIDs(room),
		Playback:     room.playback,
		ServerTs:     now,
	})
}

func roomParticipantIDs(room *room) []string {
	participants := make([]string, len(room.members))
	for i, member := range room.members {
		participants[i] = member.id
	}
	return participants
}

// enqueue performs a non-blocking send to the bounded per-client queue. It
// returns false when the client is canceled or the queue is full.
func (c *client) enqueue(payload []byte) bool {
	select {
	case <-c.ctx.Done():
		return false
	default:
	}
	select {
	case c.send <- payload:
		return true
	default:
		return false
	}
}

func (h *Hub) nowMs() int64 {
	return h.now().UnixMilli()
}
