package hub

// Protocol message types. Clients send the request types and receive the
// corresponding response/broadcast types. Identity is always bound by the
// server to the WebSocket connection; client-supplied host flags or sender IDs
// are never trusted.
const (
	TypeSessionReady    = "session:ready"
	TypeTimePing        = "time:ping"
	TypeTimePong        = "time:pong"
	TypeRoomJoin        = "room:join"
	TypeRoomLeave       = "room:leave"
	TypeRoomLeft        = "room:left"
	TypeRoomState       = "room:state"
	TypePlaybackControl = "playback:control"
	TypePlaybackSync    = "playback:sync"
	TypeError           = "error"
	TypeErrorForbidden  = "error:forbidden"
)

// Playback control actions accepted from a room's host.
const (
	ActionPlay  = "play"
	ActionPause = "pause"
	ActionSeek  = "seek"
)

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
}

// SessionReadyMessage is sent once after upgrade. ClientID is the temporary
// anonymous server-assigned identity used until M002 authentication.
type SessionReadyMessage struct {
	Type     string `json:"type"`
	ClientID string `json:"clientId"`
	ServerTs int64  `json:"serverTs"`
}

// TimePongMessage is the NTP-style clock calibration response. All timestamps
// are Unix milliseconds.
type TimePongMessage struct {
	Type         string `json:"type"`
	ClientSentAt int64  `json:"clientSentAt"`
	ServerRecvAt int64  `json:"serverRecvAt"`
	ServerSentAt int64  `json:"serverSentAt"`
}

// ErrorMessage reports a rejected command. Type is "error" for general errors
// and "error:forbidden" when a non-host attempts playback:control.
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
}
