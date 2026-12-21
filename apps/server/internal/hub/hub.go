// Package hub implements MAROVE's authoritative in-memory room hub and
// WebSocket protocol. State is intentionally ephemeral; persistence and
// authenticated identity/RBAC arrive in later milestones.
package hub

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/url"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/coder/websocket"

	"github.com/mahitss/Marove/apps/server/internal/auth"
	"github.com/mahitss/Marove/apps/server/internal/security"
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
	// MaxQueueItems caps the number of items in a room's queue to prevent
	// memory exhaustion.
	MaxQueueItems = 50
	// DefaultRoomEvictGrace is how long an empty room is retained after its
	// last member disconnects before the in-memory playback and queue state
	// is evicted. This allows a client that reconnects (e.g. after a browser
	// refresh) to rehydrate the existing room state instead of starting from
	// an empty room.
	DefaultRoomEvictGrace = 30 * time.Second
	// DefaultHostDisconnectGrace is how long the current host role is reserved
	// after the host's WebSocket disconnects before transferring host to another
	// connected authenticated member. Prevents host flapping on mobile networks.
	DefaultHostDisconnectGrace = 120 * time.Second
	// DefaultPingInterval is how often the hub sends WebSocket pings to detect
	// half-open / dead mobile or browser sockets promptly.
	DefaultPingInterval = 12 * time.Second
	// DefaultPongTimeout bounds how long the hub waits for a pong response
	// before closing and evicting an unresponsive socket (~22s worst case).
	DefaultPongTimeout = 10 * time.Second
	// authExchangeTimeout is how long a client has to complete auth:exchange
	// before the connection is treated as a guest.
	authExchangeTimeout = 30 * time.Second
)

var roomIDPattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$`)

// videoIDPattern matches an exact 11-character YouTube video ID. Raw URLs and
// arbitrary strings are rejected; clients must extract and validate the ID
// before sending it.
var videoIDPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{11}$`)

func isValidDirectMediaURL(raw string) bool {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return false
	}
	parsed, err := url.Parse(trimmed)
	if err != nil {
		return false
	}
	if parsed.Scheme != "https" && parsed.Scheme != "http" {
		return false
	}
	if parsed.Host == "" || parsed.User != nil {
		return false
	}
	return true
}

func sanitizeTrackTitle(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if len(trimmed) > 200 {
		return trimmed[:200]
	}
	return trimmed
}

// Options configures a Hub. Zero values are replaced with safe defaults.
type Options struct {
	ReadLimit    int64
	SendBuffer   int
	WriteTimeout time.Duration
	Clock        func() time.Time
	IDGenerator  func() (string, error)
	// TicketStore is optional; when nil, all connections run as unauthenticated
	// guests. When set, auth:exchange tickets are consumed here.
	TicketStore *auth.TicketStore
	// RateLimiter is optional; when nil, no per-client message rate limiting
	// is applied (only the read limit protects the server).
	RateLimiter *security.RateLimiter
	// RoomEvictGrace is how long an empty room is retained after its last
	// member disconnects before eviction. Zero uses DefaultRoomEvictGrace.
	RoomEvictGrace time.Duration
	// HostDisconnectGrace is how long the current host role stays reserved
	// after the host disconnects. Zero uses DefaultHostDisconnectGrace.
	HostDisconnectGrace time.Duration
	// PingInterval is how often the hub sends WebSocket pings. Zero uses
	// DefaultPingInterval.
	PingInterval time.Duration
	// PongTimeout bounds how long the hub waits for a pong before closing a
	// dead socket. Zero uses DefaultPongTimeout.
	PongTimeout time.Duration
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

// WithTicketStore sets the ticket store for auth:exchange consumption.
func WithTicketStore(store *auth.TicketStore) Option {
	return func(o *Options) {
		if store != nil {
			o.TicketStore = store
		}
	}
}

// WithRateLimiter sets the rate limiter for per-client message limits.
func WithRateLimiter(limiter *security.RateLimiter) Option {
	return func(o *Options) {
		if limiter != nil {
			o.RateLimiter = limiter
		}
	}
}

// WithRoomEvictGrace sets how long an empty room is retained after its last
// member disconnects before the playback and queue state is evicted.
func WithRoomEvictGrace(d time.Duration) Option {
	return func(o *Options) {
		if d > 0 {
			o.RoomEvictGrace = d
		}
	}
}

// WithHostDisconnectGrace sets how long the host role remains reserved after
// the host disconnects before transferring host to another eligible member.
func WithHostDisconnectGrace(d time.Duration) Option {
	return func(o *Options) {
		if d > 0 {
			o.HostDisconnectGrace = d
		}
	}
}

// WithPingInterval overrides how often WebSocket ping heartbeats are sent.
func WithPingInterval(d time.Duration) Option {
	return func(o *Options) {
		if d > 0 {
			o.PingInterval = d
		}
	}
}

// WithPongTimeout overrides the pong wait timeout before evicting dead sockets.
func WithPongTimeout(d time.Duration) Option {
	return func(o *Options) {
		if d > 0 {
			o.PongTimeout = d
		}
	}
}

// Hub owns all rooms and active connections. All mutable room and membership
// state is guarded by mu. Client outbound channels are bounded and never closed
// by the Hub; cancellation stops writes and triggers disconnect cleanup.
type Hub struct {
	mu                  sync.Mutex
	rooms               map[string]*room
	clients             map[string]*client
	closed              bool
	readLimit           int64
	sendBuffer          int
	writeTimeout        time.Duration
	now                 func() time.Time
	newID               func() (string, error)
	ticketStore         *auth.TicketStore
	rateLimiter         *security.RateLimiter
	roomEvictGrace      time.Duration
	hostDisconnectGrace time.Duration
	pingInterval        time.Duration
	pongTimeout         time.Duration
}

type room struct {
	id            string
	revision      uint64
	hostID        string
	hostUserID    string
	members       []*client
	playback      PlaybackState
	queue         []*queueItem
	queueRevision uint64
	// emptySince is non-zero when the room has no members and is awaiting
	// eviction after the grace period. Zero (the zero value of time.Time)
	// means the room has at least one member.
	emptySince time.Time
	evictTimer *time.Timer
	// hostDisconnectedSince is non-zero when the current host's socket has
	// disconnected and the host slot is reserved pending reconnection or
	// grace-period expiration.
	hostDisconnectedSince time.Time
	hostTimer             *time.Timer
}

type client struct {
	id            string
	userID        string // verified user ID (empty for guest)
	displayName   string
	platformRole  string
	authenticated bool
	conn          *websocket.Conn
	send          chan []byte
	ctx           context.Context
	cancel        context.CancelFunc

	// roomID and votes are guarded by Hub.mu.
	roomID string
	votes  map[string]string // itemID -> direction (up/down)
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
	if opts.RoomEvictGrace <= 0 {
		opts.RoomEvictGrace = DefaultRoomEvictGrace
	}
	if opts.HostDisconnectGrace <= 0 {
		opts.HostDisconnectGrace = DefaultHostDisconnectGrace
	}
	if opts.PingInterval <= 0 {
		opts.PingInterval = DefaultPingInterval
	}
	if opts.PongTimeout <= 0 {
		opts.PongTimeout = DefaultPongTimeout
	}
	if opts.Clock == nil {
		opts.Clock = time.Now
	}
	if opts.IDGenerator == nil {
		opts.IDGenerator = generateClientID
	}
	return &Hub{
		rooms:               make(map[string]*room),
		clients:             make(map[string]*client),
		readLimit:           opts.ReadLimit,
		sendBuffer:          opts.SendBuffer,
		writeTimeout:        opts.WriteTimeout,
		now:                 opts.Clock,
		newID:               opts.IDGenerator,
		ticketStore:         opts.TicketStore,
		rateLimiter:         opts.RateLimiter,
		roomEvictGrace:      opts.RoomEvictGrace,
		hostDisconnectGrace: opts.HostDisconnectGrace,
		pingInterval:        opts.PingInterval,
		pongTimeout:         opts.PongTimeout,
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

	pingDone := make(chan struct{})
	go func() {
		defer close(pingDone)
		h.pingLoop(c)
	}()

	h.readLoop(c)

	c.cancel()
	_ = conn.CloseNow()
	<-writerDone
	<-pingDone
	h.removeClient(c)
}

func (h *Hub) pingLoop(c *client) {
	ticker := time.NewTicker(h.pingInterval)
	defer ticker.Stop()
	for {
		select {
		case <-c.ctx.Done():
			return
		case <-ticker.C:
			pingCtx, cancel := context.WithTimeout(c.ctx, h.pongTimeout)
			err := c.conn.Ping(pingCtx)
			cancel()
			if err != nil {
				c.cancel()
				_ = c.conn.CloseNow()
				return
			}
		}
	}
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
		Type:          TypeSessionReady,
		ClientID:      id,
		ServerTs:      h.nowMs(),
		Authenticated: false,
	})
	if err != nil {
		cancel()
		return nil, fmt.Errorf("marshal session ready: %w", err)
	}

	c := &client{
		id:            id,
		authenticated: false,
		conn:          conn,
		send:          make(chan []byte, h.sendBuffer),
		ctx:           ctx,
		cancel:        cancel,
		votes:         make(map[string]string),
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

	// Rate limit per-client message processing (skip auth:exchange which is
	// handled separately before any room traffic).
	if h.rateLimiter != nil && msg.Type != TypeAuthExchange {
		key := fmt.Sprintf("msg:%s:%s", msg.Type, c.id)
		if !h.rateLimiter.Allow(key) {
			h.sendToClient(c, ErrorMessage{
				Type:    TypeErrorRateLimited,
				Code:    "rate_limited",
				Message: "too many requests; slow down",
			})
			return
		}
	}

	switch msg.Type {
	case TypeAuthExchange:
		h.handleAuthExchange(c, msg.Ticket)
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
	case TypeQueueAdd:
		h.handleQueueAdd(c, msg)
	case TypeQueueVote:
		h.handleQueueVote(c, msg)
	case TypeQueueRemove:
		h.handleQueueRemove(c, msg)
	case TypeQueueSkip:
		h.handleQueueSkip(c, msg)
	default:
		h.sendErrorMessage(c, "unknown_type", "unsupported message type")
	}
}

// handleAuthExchange consumes a single-use ticket and binds the verified
// identity to the client session. Invalid, expired, or replayed tickets result
// in error:unauthorized; the client remains a guest (downgrade, never silent
// escalation).
func (h *Hub) handleAuthExchange(c *client, ticket string) {
	var stale []*client
	defer func() {
		for _, old := range stale {
			old.cancel()
			_ = old.conn.CloseNow()
		}
	}()
	if h.ticketStore == nil {
		h.sendToClient(c, ErrorMessage{
			Type:    TypeErrorUnauthorized,
			Code:    "unauthorized",
			Message: "server is not configured for authentication",
		})
		return
	}

	userID, _, _, err := h.ticketStore.Consume(ticket)
	if err != nil {
		h.sendToClient(c, ErrorMessage{
			Type:    TypeErrorUnauthorized,
			Code:    "unauthorized",
			Message: "invalid, expired, or replayed ticket",
		})
		return
	}

	h.mu.Lock()
	defer h.mu.Unlock()
	c.userID = userID
	c.displayName = "" // resolved from profile in a later milestone
	c.platformRole = "user"
	c.authenticated = true

	// Re-emit session:ready with authenticated identity.
	ready, _ := json.Marshal(SessionReadyMessage{
		Type:          TypeSessionReady,
		ClientID:      c.id,
		ServerTs:      h.nowMs(),
		UserID:        c.userID,
		DisplayName:   c.displayName,
		PlatformRole:  c.platformRole,
		Authenticated: true,
	})
	_ = c.enqueue(ready)

	// If the client already joined a room before authenticating, record their
	// verified userID if they own the host slot, restore a reserved host slot
	// belonging to this userID, or claim a vacant host slot.
	if c.roomID != "" {
		if activeRoom := h.rooms[c.roomID]; activeRoom != nil {
			stale = h.deduplicateUserLocked(activeRoom, c)
			if len(stale) > 0 {
				activeRoom.revision++
				h.broadcastRoomStateLocked(activeRoom, h.nowMs())
			} else if activeRoom.hostID == c.id {
				activeRoom.hostUserID = c.userID
				h.cancelHostGraceLocked(activeRoom)
			} else if !activeRoom.hostDisconnectedSince.IsZero() && activeRoom.hostUserID != "" && activeRoom.hostUserID == c.userID {
				h.cancelHostGraceLocked(activeRoom)
				activeRoom.hostID = c.id
				activeRoom.hostUserID = c.userID
				activeRoom.revision++
				h.broadcastRoomStateLocked(activeRoom, h.nowMs())
			} else if activeRoom.hostID == "" {
				h.cancelHostGraceLocked(activeRoom)
				activeRoom.hostID = c.id
				activeRoom.hostUserID = c.userID
				activeRoom.revision++
				h.broadcastRoomStateLocked(activeRoom, h.nowMs())
			}
		}
	}
}

// deduplicateUserLocked evicts any older socket in the same room belonging to
// the same authenticated userID, transferring hostID seamlessly if the older
// socket was the host. Callers must cancel and close the returned clients
// after releasing h.mu.
func (h *Hub) deduplicateUserLocked(r *room, current *client) []*client {
	if !current.authenticated || current.userID == "" {
		return nil
	}
	var stale []*client
	kept := r.members[:0]
	for _, member := range r.members {
		if member != current && member.authenticated && member.userID == current.userID {
			if r.hostID == member.id {
				h.cancelHostGraceLocked(r)
				r.hostID = current.id
				r.hostUserID = current.userID
			}
			member.roomID = ""
			delete(h.clients, member.id)
			stale = append(stale, member)
			continue
		}
		kept = append(kept, member)
	}
	r.members = kept
	return stale
}

// isAuthorizedForPlayback reports whether the client may control playback in
// the given room: host or DJ delegate when dj_mode=delegated. M002.3 uses
// host-only authority; DJ grants arrive with persistence.
func (h *Hub) isAuthorizedForPlayback(room *room, c *client) bool {
	return room.hostID == c.id
}

// isAuthorizedForQueueWrite reports whether the client may modify the queue.
func (h *Hub) isAuthorizedForQueueWrite(room *room, c *client) bool {
	return room.hostID == c.id
}

func (h *Hub) handleRoomJoin(c *client, roomID string) {
	if !roomIDPattern.MatchString(roomID) {
		h.sendErrorMessage(c, "invalid_room_id", "roomId must be 1-64 characters: letters, digits, underscore, or hyphen, starting with a letter or digit")
		return
	}

	var stale []*client
	defer func() {
		for _, old := range stale {
			old.cancel()
			_ = old.conn.CloseNow()
		}
	}()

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
			h.sendQueueStateToLocked(existing, c, h.nowMs())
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
		hostUserID := ""
		if c.authenticated {
			hostUserID = c.userID
		}
		activeRoom = &room{
			id:         roomID,
			hostID:     c.id,
			hostUserID: hostUserID,
			playback: PlaybackState{
				Action:          ActionPause,
				Position:        0,
				StartAtServerTs: 0,
			},
		}
		h.rooms[roomID] = activeRoom
	} else {
		if !activeRoom.emptySince.IsZero() {
			// A client is joining a room that was empty and retained within the
			// eviction grace period (e.g. after a browser refresh). Cancel the
			// pending eviction so the existing playback and queue state survive.
			activeRoom.emptySince = time.Time{}
			if activeRoom.evictTimer != nil {
				activeRoom.evictTimer.Stop()
				activeRoom.evictTimer = nil
			}
		}
		// Restore the host socket cleanly if the original host reconnects
		// during the grace period; otherwise keep hostID reserved for an
		// authenticated host until the grace timer expires.
		if !activeRoom.hostDisconnectedSince.IsZero() {
			if c.authenticated && activeRoom.hostUserID != "" && c.userID == activeRoom.hostUserID {
				h.cancelHostGraceLocked(activeRoom)
				activeRoom.hostID = c.id
				activeRoom.hostUserID = c.userID
			} else if activeRoom.hostUserID == "" && (c.authenticated || len(activeRoom.members) == 0) {
				// Unauthenticated room with no user identity to reserve for.
				h.cancelHostGraceLocked(activeRoom)
				activeRoom.hostID = c.id
				if c.authenticated {
					activeRoom.hostUserID = c.userID
				}
			}
		} else if activeRoom.hostID == "" && c.authenticated {
			activeRoom.hostID = c.id
			activeRoom.hostUserID = c.userID
		}
	}
	activeRoom.members = append(activeRoom.members, c)
	// Evict any older half-open socket belonging to the same authenticated user
	// so the Listeners panel never shows ghost duplicate entries.
	stale = h.deduplicateUserLocked(activeRoom, c)
	// Guarantee a non-empty room never stays leaderless if hostID is empty
	// or no longer connected (unless an authenticated host is in grace).
	h.ensureActiveHostLocked(activeRoom)
	activeRoom.revision++
	c.roomID = roomID
	h.broadcastRoomStateLocked(activeRoom, h.nowMs())
	// Only broadcast queue state when the queue is non-empty so new joiners
	// catch up on existing items; empty queues produce no extra traffic.
	if len(activeRoom.queue) > 0 {
		h.broadcastQueueStateLocked(activeRoom, h.nowMs())
	}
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

	// Unauthenticated clients (guests) cannot control playback, even if they
	// happen to be the first joiner / temporary host.
	if !c.authenticated {
		h.sendToClient(c, ErrorMessage{
			Type:    TypeErrorForbidden,
			Code:    "forbidden",
			Message: "authentication required to control playback",
		})
		return
	}

	// Authoritative host check: identity comes from the connection-bound ID,
	// never from a client-supplied role, host flag, or senderId field.
	// Authorization precedes payload validation so non-hosts always receive
	// error:forbidden.
	if !h.isAuthorizedForPlayback(room, c) {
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
	if msg.SourceType == SourceTypeDirect {
		if !isValidDirectMediaURL(msg.URL) {
			h.sendErrorMessage(c, "invalid_media_url", "url must be a valid http(s) media URL")
			return
		}
	} else if msg.VideoID != "" && !videoIDPattern.MatchString(msg.VideoID) {
		h.sendErrorMessage(c, "invalid_video_id", "videoId must be an 11-character YouTube video ID")
		return
	}

	now := h.nowMs()
	startAt := now + PlaybackLeadTime.Milliseconds()
	position := *msg.Position
	videoID := room.playback.VideoID
	sourceType := room.playback.SourceType
	mediaURL := room.playback.URL
	title := room.playback.Title
	if msg.SourceType == SourceTypeDirect {
		sourceType = SourceTypeDirect
		mediaURL = strings.TrimSpace(msg.URL)
		videoID = ""
		title = sanitizeTrackTitle(msg.Title)
	} else if msg.VideoID != "" {
		sourceType = SourceTypeYouTube
		videoID = msg.VideoID
		mediaURL = ""
		title = sanitizeTrackTitle(msg.Title)
	}

	room.revision++
	room.playback = PlaybackState{
		Action:          msg.Action,
		Position:        position,
		StartAtServerTs: startAt,
		VideoID:         videoID,
		SourceType:      sourceType,
		URL:             mediaURL,
		Title:           title,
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
		SourceType:      sourceType,
		URL:             mediaURL,
		Title:           title,
	})
}

func (h *Hub) handleQueueAdd(c *client, msg inMessage) {
	h.mu.Lock()
	defer h.mu.Unlock()

	if c.roomID == "" {
		h.sendErrorMessage(c, "not_in_room", "client must join a room before modifying the queue")
		return
	}
	room := h.rooms[c.roomID]
	if room == nil {
		h.sendErrorMessage(c, "not_in_room", "client is not in an active room")
		return
	}

	// Unauthenticated clients (guests) cannot modify the queue.
	if !c.authenticated {
		h.sendToClient(c, ErrorMessage{
			Type:    TypeErrorForbidden,
			Code:    "forbidden",
			Message: "authentication required to modify the queue",
		})
		return
	}

	sourceType := SourceTypeYouTube
	mediaURL := ""
	videoID := msg.VideoID
	if msg.SourceType == SourceTypeDirect {
		if !isValidDirectMediaURL(msg.URL) {
			h.sendErrorMessage(c, "invalid_media_url", "url must be a valid http(s) media URL")
			return
		}
		sourceType = SourceTypeDirect
		mediaURL = strings.TrimSpace(msg.URL)
		videoID = ""
	} else if !videoIDPattern.MatchString(msg.VideoID) {
		h.sendErrorMessage(c, "invalid_video_id", "videoId must be an 11-character YouTube video ID")
		return
	}

	if len(room.queue) >= MaxQueueItems {
		h.sendErrorMessage(c, "queue_full", "room queue is full")
		return
	}

	item := &queueItem{
		ID:         c.id + "-" + fmt.Sprintf("%d", h.nowMs()),
		VideoID:    videoID,
		SourceType: sourceType,
		URL:        mediaURL,
		Title:      sanitizeTrackTitle(msg.Title),
		AddedBy:    c.userID,
		Position:   len(room.queue),
		VoteCount:  0,
		Status:     QueueStatusQueued,
		Votes:      make(map[string]string),
	}
	room.queue = append(room.queue, item)
	room.queueRevision++

	h.broadcastQueueStateLocked(room, h.nowMs())
}

func (h *Hub) handleQueueVote(c *client, msg inMessage) {
	h.mu.Lock()
	defer h.mu.Unlock()

	if c.roomID == "" {
		h.sendErrorMessage(c, "not_in_room", "client must join a room before voting")
		return
	}
	room := h.rooms[c.roomID]
	if room == nil {
		h.sendErrorMessage(c, "not_in_room", "client is not in an active room")
		return
	}

	// Unauthenticated clients (guests) cannot vote.
	if !c.authenticated {
		h.sendToClient(c, ErrorMessage{
			Type:    TypeErrorForbidden,
			Code:    "forbidden",
			Message: "authentication required to vote",
		})
		return
	}

	if msg.Direction != VoteUp && msg.Direction != VoteDown {
		h.sendErrorMessage(c, "invalid_direction", "direction must be 'up' or 'down'")
		return
	}

	// Find the item.
	var target *queueItem
	found := false
	for _, item := range room.queue {
		if item.ID == msg.ItemID {
			target = item
			found = true
			break
		}
	}
	if !found {
		h.sendErrorMessage(c, "not_found", "queue item not found")
		return
	}

	// One vote per user per item; changing direction replaces the prior vote.
	if prevDir, voted := target.Votes[c.userID]; voted {
		if prevDir == msg.Direction {
			// Same vote again is a no-op.
			return
		}
		// Change direction: remove old vote, apply new.
		if prevDir == VoteUp {
			target.VoteCount--
		} else {
			target.VoteCount++
		}
	} else {
		// New vote.
		if msg.Direction == VoteUp {
			target.VoteCount++
		} else {
			target.VoteCount--
		}
	}
	target.Votes[c.userID] = msg.Direction

	room.queueRevision++
	h.broadcastQueueStateLocked(room, h.nowMs())
}

func (h *Hub) handleQueueRemove(c *client, msg inMessage) {
	h.mu.Lock()
	defer h.mu.Unlock()

	if c.roomID == "" {
		h.sendErrorMessage(c, "not_in_room", "client must join a room before modifying the queue")
		return
	}
	room := h.rooms[c.roomID]
	if room == nil {
		h.sendErrorMessage(c, "not_in_room", "client is not in an active room")
		return
	}

	// Unauthenticated clients (guests) cannot remove items.
	if !c.authenticated {
		h.sendToClient(c, ErrorMessage{
			Type:    TypeErrorForbidden,
			Code:    "forbidden",
			Message: "authentication required to remove queue items",
		})
		return
	}

	// Only the host may remove items.
	if !h.isAuthorizedForQueueWrite(room, c) {
		h.sendToClient(c, ErrorMessage{
			Type:    TypeErrorForbidden,
			Code:    "forbidden",
			Message: "only the room host may remove queue items",
		})
		return
	}

	var target *queueItem
	found := false
	for _, item := range room.queue {
		if item.ID == msg.ItemID {
			target = item
			found = true
			break
		}
	}
	if !found {
		h.sendErrorMessage(c, "not_found", "queue item not found")
		return
	}

	target.Status = QueueStatusRemoved
	room.queueRevision++

	// Renumber remaining active items.
	pos := 0
	for _, item := range room.queue {
		if item.Status == QueueStatusQueued || item.Status == QueueStatusPlaying {
			item.Position = pos
			pos++
		}
	}

	h.broadcastQueueStateLocked(room, h.nowMs())
}

func (h *Hub) handleQueueSkip(c *client, msg inMessage) {
	h.mu.Lock()
	defer h.mu.Unlock()

	if c.roomID == "" {
		h.sendErrorMessage(c, "not_in_room", "client must join a room before skipping")
		return
	}
	room := h.rooms[c.roomID]
	if room == nil {
		h.sendErrorMessage(c, "not_in_room", "client is not in an active room")
		return
	}

	// Unauthenticated clients (guests) cannot skip.
	if !c.authenticated {
		h.sendToClient(c, ErrorMessage{
			Type:    TypeErrorForbidden,
			Code:    "forbidden",
			Message: "authentication required to skip",
		})
		return
	}

	// Only the host may skip.
	if !h.isAuthorizedForQueueWrite(room, c) {
		h.sendToClient(c, ErrorMessage{
			Type:    TypeErrorForbidden,
			Code:    "forbidden",
			Message: "only the room host may skip",
		})
		return
	}

	// Mark the currently playing queue item as played.
	if room.playback.VideoID != "" || room.playback.URL != "" {
		for _, item := range room.queue {
			if item.Status == QueueStatusRemoved {
				continue
			}
			if (room.playback.SourceType == SourceTypeDirect && item.URL == room.playback.URL) ||
				(room.playback.VideoID != "" && item.VideoID == room.playback.VideoID) {
				item.Status = QueueStatusPlayed
				break
			}
		}
	}

	// Start playing the next queued item if any.
	advanced := false
	for _, item := range room.queue {
		if item.Status == QueueStatusQueued {
			item.Status = QueueStatusPlaying
			room.playback = PlaybackState{
				Action:          ActionPlay,
				Position:        0,
				StartAtServerTs: h.nowMs(),
				VideoID:         item.VideoID,
				SourceType:      item.SourceType,
				URL:             item.URL,
				Title:           item.Title,
			}
			advanced = true
			break
		}
	}
	room.queueRevision++

	if advanced {
		room.revision++
		h.broadcastLocked(room, PlaybackSyncMessage{
			Type:            TypePlaybackSync,
			RoomID:          room.id,
			Revision:        room.revision,
			Action:          room.playback.Action,
			Position:        room.playback.Position,
			StartAtServerTs: room.playback.StartAtServerTs,
			SenderID:        c.id,
			ServerTs:        h.nowMs(),
			VideoID:         room.playback.VideoID,
			SourceType:      room.playback.SourceType,
			URL:             room.playback.URL,
			Title:           room.playback.Title,
		})
	}
	h.broadcastQueueStateLocked(room, h.nowMs())
}

// detachFromRoomLocked removes c from its current room. The caller must hold
// h.mu. If the room becomes empty it is retained for an eviction grace period
// (instead of being deleted immediately) so a reconnecting client can rehydrate
// the existing playback and queue state. Otherwise the revision is incremented,
// a departed host is replaced by the earliest remaining member, and the new
// room snapshot is broadcast to remaining members.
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
		if room.hostID == c.id {
			h.startHostGraceLocked(room)
		}
		// Retain the room for the eviction grace period so a reconnecting
		// client (e.g. after a browser refresh) can rehydrate the existing
		// playback and queue state instead of starting from an empty room.
		room.emptySince = h.now()
		room.evictTimer = time.AfterFunc(h.roomEvictGrace, func() {
			h.evictExpiredRoom(room.id)
		})
		return
	}

	room.revision++
	room.queueRevision++
	if room.hostID == c.id {
		if notifyClient || room.hostUserID == "" {
			// Explicit room:leave or unauthenticated host departure: promote
			// immediately so remaining members are never left leaderless.
			h.cancelHostGraceLocked(room)
			room.hostID = ""
			room.hostUserID = ""
			h.ensureActiveHostLocked(room)
		} else {
			// Reserve the host slot during the grace period so brief mobile
			// disconnects/reconnects do not flap the host role.
			h.startHostGraceLocked(room)
		}
	} else {
		h.ensureActiveHostLocked(room)
	}
	h.broadcastRoomStateLocked(room, h.nowMs())
	if len(room.queue) > 0 {
		h.broadcastQueueStateLocked(room, h.nowMs())
	}
}

// ensureActiveHostLocked guarantees that a non-empty room always has a live
// hostID pointing to a connected member, unless an authenticated host is
// currently reserved within the disconnect grace window.
func (h *Hub) ensureActiveHostLocked(r *room) bool {
	if len(r.members) == 0 {
		return false
	}
	if r.hostID != "" {
		for _, member := range r.members {
			if member.id == r.hostID {
				return false
			}
		}
		// Keep the reservation while an authenticated host is in the grace window.
		if !r.hostDisconnectedSince.IsZero() && r.hostUserID != "" {
			return false
		}
	}
	h.cancelHostGraceLocked(r)
	var nextHost *client
	for _, member := range r.members {
		if member.authenticated {
			nextHost = member
			break
		}
	}
	if nextHost == nil {
		nextHost = r.members[0]
	}
	r.hostID = nextHost.id
	if nextHost.authenticated {
		r.hostUserID = nextHost.userID
	} else {
		r.hostUserID = ""
	}
	return true
}

func (h *Hub) startHostGraceLocked(r *room) {
	if r.hostTimer != nil {
		r.hostTimer.Stop()
	}
	r.hostDisconnectedSince = h.now()
	roomID := r.id
	r.hostTimer = time.AfterFunc(h.hostDisconnectGrace, func() {
		h.expireHostGrace(roomID)
	})
}

func (h *Hub) cancelHostGraceLocked(r *room) {
	r.hostDisconnectedSince = time.Time{}
	if r.hostTimer != nil {
		r.hostTimer.Stop()
		r.hostTimer = nil
	}
}

// expireHostGrace transfers host once to the earliest connected eligible
// (authenticated) member if the original host is still disconnected after
// the grace period.
func (h *Hub) expireHostGrace(roomID string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.closed {
		return
	}
	r := h.rooms[roomID]
	if r == nil || r.hostDisconnectedSince.IsZero() {
		return
	}
	if remaining := h.hostDisconnectGrace - h.now().Sub(r.hostDisconnectedSince); remaining > 0 {
		r.hostTimer = time.AfterFunc(remaining, func() {
			h.expireHostGrace(roomID)
		})
		return
	}
	r.hostDisconnectedSince = time.Time{}
	r.hostTimer = nil

	if len(r.members) == 0 {
		return
	}

	var nextHost *client
	for _, member := range r.members {
		if member.authenticated {
			nextHost = member
			break
		}
	}
	if nextHost == nil {
		// Fall back to the earliest connected member so a non-empty room is
		// never left leaderless. (Guests still cannot mutate playback.)
		nextHost = r.members[0]
	}
	r.hostID = nextHost.id
	if nextHost.authenticated {
		r.hostUserID = nextHost.userID
	} else {
		r.hostUserID = ""
	}
	r.revision++
	h.broadcastRoomStateLocked(r, h.nowMs())
}

// evictExpiredRoom deletes an empty room once its eviction grace period has
// elapsed. It is invoked by the eviction timer and acquires h.mu itself. If a
// member rejoined before the timer fired, the room is retained.
func (h *Hub) evictExpiredRoom(roomID string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	room := h.rooms[roomID]
	if room == nil {
		return
	}
	if room.emptySince.IsZero() {
		// A member rejoined; eviction was canceled.
		room.evictTimer = nil
		return
	}
	if remaining := h.roomEvictGrace - h.now().Sub(room.emptySince); remaining > 0 {
		// Grace period hasn't elapsed yet (clock skew or early fire).
		room.evictTimer = time.AfterFunc(remaining, func() {
			h.evictExpiredRoom(roomID)
		})
		return
	}
	h.cancelHostGraceLocked(room)
	delete(h.rooms, roomID)
	room.evictTimer = nil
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

func (h *Hub) broadcastQueueStateLocked(room *room, now int64) {
	items := make([]QueueItem, 0, len(room.queue))
	for _, item := range room.queue {
		if item.Status == QueueStatusRemoved {
			continue
		}
		items = append(items, QueueItem{
			ID:         item.ID,
			VideoID:    item.VideoID,
			SourceType: item.SourceType,
			URL:        item.URL,
			Title:      item.Title,
			AddedBy:    item.AddedBy,
			Position:   item.Position,
			VoteCount:  item.VoteCount,
			Status:     item.Status,
		})
	}
	message := QueueStateMessage{
		Type:     TypeQueueState,
		RoomID:   room.id,
		Revision: room.queueRevision,
		Items:    items,
		ServerTs: now,
	}
	h.broadcastLocked(room, message)
}

func (h *Hub) sendQueueStateToLocked(room *room, c *client, now int64) {
	items := make([]QueueItem, 0, len(room.queue))
	for _, item := range room.queue {
		if item.Status == QueueStatusRemoved {
			continue
		}
		items = append(items, QueueItem{
			ID:         item.ID,
			VideoID:    item.VideoID,
			SourceType: item.SourceType,
			URL:        item.URL,
			Title:      item.Title,
			AddedBy:    item.AddedBy,
			Position:   item.Position,
			VoteCount:  item.VoteCount,
			Status:     item.Status,
		})
	}
	h.sendToClient(c, QueueStateMessage{
		Type:     TypeQueueState,
		RoomID:   room.id,
		Revision: room.queueRevision,
		Items:    items,
		ServerTs: now,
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
