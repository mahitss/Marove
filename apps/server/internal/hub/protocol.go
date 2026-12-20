package hub

// Protocol message types. Clients send the request types and receive the
// corresponding response/broadcast types. Identity is always bound by the
// server to the WebSocket connection; client-supplied host flags or sender IDs
// are never trusted.
const (
	TypeSessionReady      = "session:ready"
	TypeTimePing          = "time:ping"
	TypeTimePong          = "time:pong"
	TypeRoomJoin          = "room:join"
	TypeRoomLeave         = "room:leave"
	TypeRoomLeft          = "room:left"
	TypeRoomState         = "room:state"
	TypePlaybackControl   = "playback:control"
	TypePlaybackSync      = "playback:sync"
	TypeAuthExchange      = "auth:exchange"
	TypeQueueAdd          = "queue:add"
	TypeQueueVote         = "queue:vote"
	TypeQueueRemove       = "queue:remove"
	TypeQueueSkip         = "queue:skip"
	TypeQueueState        = "queue:state"
	TypeError             = "error"
	TypeErrorForbidden    = "error:forbidden"
	TypeErrorUnauthorized = "error:unauthorized"
	TypeErrorRateLimited  = "error:rate_limited"
)

// Playback control actions accepted from a room's host.
const (
	ActionPlay  = "play"
	ActionPause = "pause"
	ActionSeek  = "seek"
)

// Queue vote directions.
const (
	VoteUp   = "up"
	VoteDown = "down"
)

// Queue item statuses.
const (
	QueueStatusQueued  = "queued"
	QueueStatusPlaying = "playing"
	QueueStatusPlayed  = "played"
	QueueStatusRemoved = "removed"
)

// Media source types supported by rooms and queues.
const (
	SourceTypeYouTube = "youtube"
	SourceTypeDirect  = "direct"
)

// AuthExchangeMessage is the client's first frame when authenticated. It
// carries a single-use opaque ticket minted by /v1/auth/ws-ticket. The ticket
// is never placed in a URL or query string.
type AuthExchangeMessage struct {
	Type   string `json:"type"`
	Ticket string `json:"ticket"`
}

// AuthResult is included in session:ready to reflect the client's authenticated
// identity. Empty/zero values mean the client is an unauthenticated guest.
type AuthResult struct {
	UserID        string `json:"userId,omitempty"`
	DisplayName   string `json:"displayName,omitempty"`
	PlatformRole  string `json:"platformRole,omitempty"`
	Authenticated bool   `json:"authenticated"`
}

// QueueItem is an entry in a room's collaborative queue.
type QueueItem struct {
	ID         string `json:"id"`
	VideoID    string `json:"videoId,omitempty"`
	SourceType string `json:"sourceType,omitempty"`
	URL        string `json:"url,omitempty"`
	Title      string `json:"title,omitempty"`
	AddedBy    string `json:"addedBy"`
	Position   int    `json:"position"`
	VoteCount  int    `json:"voteCount"`
	Status     string `json:"status"`
}

// queueItem is the internal representation with vote tracking.
type queueItem struct {
	ID         string
	VideoID    string
	SourceType string
	URL        string
	Title      string
	AddedBy    string
	Position   int
	VoteCount  int
	Status     string
	Votes      map[string]string // userID -> direction (up/down)
}

// QueueStateMessage is broadcast to every room member whenever the queue
// changes. Items are ordered by position.
type QueueStateMessage struct {
	Type     string      `json:"type"`
	RoomID   string      `json:"roomId"`
	Revision uint64      `json:"revision"`
	Items    []QueueItem `json:"items"`
	ServerTs int64       `json:"serverTs"`
}

// QueueAddMessage is sent by a client to add a video or direct media track to the room queue.
type QueueAddMessage struct {
	Type       string `json:"type"`
	VideoID    string `json:"videoId,omitempty"`
	SourceType string `json:"sourceType,omitempty"`
	URL        string `json:"url,omitempty"`
	Title      string `json:"title,omitempty"`
}

// QueueVoteMessage is sent by a client to vote on a queue item.
type QueueVoteMessage struct {
	Type      string `json:"type"`
	ItemID    string `json:"itemId"`
	Direction string `json:"direction"`
}

// QueueRemoveMessage is sent by a host/DJ to remove a queue item.
type QueueRemoveMessage struct {
	Type   string `json:"type"`
	ItemID string `json:"itemId"`
}

// QueueSkipMessage is sent by a host/DJ to skip the current queue item.
type QueueSkipMessage struct {
	Type string `json:"type"`
}

// SessionReadyMessage is sent once after upgrade. ClientID is the server-assigned
// identity. When authenticated, UserID/DisplayName/PlatformRole are populated
// and Authenticated is true; otherwise the client is a read-only guest.
type SessionReadyMessage struct {
	Type          string `json:"type"`
	ClientID      string `json:"clientId"`
	ServerTs      int64  `json:"serverTs"`
	UserID        string `json:"userId,omitempty"`
	DisplayName   string `json:"displayName,omitempty"`
	PlatformRole  string `json:"platformRole,omitempty"`
	Authenticated bool   `json:"authenticated"`
}

// TimePongMessage is the NTP-style clock calibration response. All timestamps
// are Unix milliseconds.
type TimePongMessage struct {
	Type         string `json:"type"`
	ClientSentAt int64  `json:"clientSentAt"`
	ServerRecvAt int64  `json:"serverRecvAt"`
	ServerSentAt int64  `json:"serverSentAt"`
}

// ErrorMessage reports a rejected command. Type is "error" for general errors,
// "error:forbidden" when authorization is denied, "error:unauthorized" when
// authentication is required or failed, and "error:rate_limited" when the
// client exceeds its rate limit.
type ErrorMessage struct {
	Type    string `json:"type"`
	Code    string `json:"code,omitempty"`
	Message string `json:"message"`
}

// RoomLeftMessage confirms that the recipient left a room.
type RoomLeftMessage struct {
	Type   string `json:"type"`
	RoomID string `json:"roomId"`
}

// PlaybackState is the authoritative room playback snapshot. StartAtServerTs is
// Unix milliseconds on the server clock; it is 0 before the first control.
// VideoID is the validated 11-character YouTube video ID, empty before the host
// selects a video.
type PlaybackState struct {
	Action          string  `json:"action"`
	Position        float64 `json:"position"`
	StartAtServerTs int64   `json:"startAtServerTs"`
	VideoID         string  `json:"videoId,omitempty"`
	SourceType      string  `json:"sourceType,omitempty"`
	URL             string  `json:"url,omitempty"`
	Title           string  `json:"title,omitempty"`
}

// RoomStateMessage is a full authoritative room snapshot. Revision increases
// monotonically for every membership or playback state change.
type RoomStateMessage struct {
	Type         string        `json:"type"`
	RoomID       string        `json:"roomId"`
	Revision     uint64        `json:"revision"`
	HostID       string        `json:"hostId"`
	Participants []string      `json:"participants"`
	Playback     PlaybackState `json:"playback"`
	ServerTs     int64         `json:"serverTs"`
}

// PlaybackSyncMessage is broadcast to every room member after the host issues
// a valid playback:control command. Playback takes effect at StartAtServerTs.
// VideoID is the active room video ID after applying the command.
type PlaybackSyncMessage struct {
	Type            string  `json:"type"`
	RoomID          string  `json:"roomId"`
	Revision        uint64  `json:"revision"`
	Action          string  `json:"action"`
	Position        float64 `json:"position"`
	StartAtServerTs int64   `json:"startAtServerTs"`
	SenderID        string  `json:"senderId"`
	ServerTs        int64   `json:"serverTs"`
	VideoID         string  `json:"videoId,omitempty"`
	SourceType      string  `json:"sourceType,omitempty"`
	URL             string  `json:"url,omitempty"`
	Title           string  `json:"title,omitempty"`
}

// inMessage is the client-to-server envelope. Unknown fields (for example
// forged role, host, or senderId claims) are ignored; the server derives the
// sender identity from the connection itself.
type inMessage struct {
	Type         string   `json:"type"`
	RoomID       string   `json:"roomId,omitempty"`
	Action       string   `json:"action,omitempty"`
	Position     *float64 `json:"position,omitempty"`
	ClientSentAt int64    `json:"clientSentAt,omitempty"`
	// VideoID optionally selects the YouTube video for the room. It must be an
	// exact 11-character YouTube video ID, never a raw URL.
	VideoID string `json:"videoId,omitempty"`
	// SourceType is "youtube" (default) or "direct" for uploaded audio/video files.
	SourceType string `json:"sourceType,omitempty"`
	// URL is the playable HTTP(S) URL for direct media tracks.
	URL string `json:"url,omitempty"`
	// Title is an optional display title for direct media tracks.
	Title string `json:"title,omitempty"`
	// Ticket is an opaque single-use auth ticket sent as the first frame.
	Ticket string `json:"ticket,omitempty"`
	// ItemID targets a specific queue item for vote/remove operations.
	ItemID string `json:"itemId,omitempty"`
	// Direction is the vote direction (up/down).
	Direction string `json:"direction,omitempty"`
}
