package hub

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"

	"github.com/mahitss/Marove/apps/server/internal/auth"
)

const (
	hubTestOrigin   = "https://hub-test.example"
	testFixedMs     = int64(1700000000000)
	testReadTimeout = 5 * time.Second
)

type testHubEnv struct {
	hub   *Hub
	wsURL string
}

type hubClient struct {
	conn *websocket.Conn
	id   string
}

func fixedTestClock() func() time.Time {
	return func() time.Time { return time.UnixMilli(testFixedMs) }
}

func newTestHubEnv(t *testing.T, options ...Option) *testHubEnv {
	t.Helper()

	h := New(options...)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{
			OriginPatterns: []string{hubTestOrigin},
		})
		if err != nil {
			return
		}
		h.Serve(conn)
	}))
	env := &testHubEnv{
		hub:   h,
		wsURL: "ws" + strings.TrimPrefix(srv.URL, "http") + "/ws",
	}
	t.Cleanup(func() {
		h.CloseAll()
		srv.Close()
	})
	return env
}

func dialHubClient(t *testing.T, env *testHubEnv) *hubClient {
	t.Helper()

	ctx, cancel := context.WithTimeout(context.Background(), testReadTimeout)
	defer cancel()

	conn, resp, err := websocket.Dial(ctx, env.wsURL, &websocket.DialOptions{
		HTTPHeader: http.Header{"Origin": []string{hubTestOrigin}},
	})
	if err != nil {
		if resp != nil && resp.Body != nil {
			_ = resp.Body.Close()
		}
		t.Fatalf("dial test hub: %v", err)
	}
	t.Cleanup(func() { _ = conn.CloseNow() })

	var ready SessionReadyMessage
	msgType := readHubMessage(t, conn, &ready)
	if msgType != TypeSessionReady || ready.Type != TypeSessionReady {
		t.Fatalf("first message type = %q (payload type %q), want %q", msgType, ready.Type, TypeSessionReady)
	}
	if ready.ClientID == "" {
		t.Fatal("session:ready returned empty clientId")
	}
	return &hubClient{conn: conn, id: ready.ClientID}
}

func writeJSONContext(ctx context.Context, conn *websocket.Conn, message any) error {
	payload, err := json.Marshal(message)
	if err != nil {
		return fmt.Errorf("marshal websocket message: %w", err)
	}
	if err := conn.Write(ctx, websocket.MessageText, payload); err != nil {
		return fmt.Errorf("write websocket message: %w", err)
	}
	return nil
}

func readTextContext(ctx context.Context, conn *websocket.Conn) ([]byte, error) {
	msgType, payload, err := conn.Read(ctx)
	if err != nil {
		return nil, err
	}
	if msgType != websocket.MessageText {
		return nil, fmt.Errorf("unexpected websocket message type %v, want text", msgType)
	}
	return payload, nil
}

func writeHubMessage(t *testing.T, conn *websocket.Conn, message any) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), testReadTimeout)
	defer cancel()
	if err := writeJSONContext(ctx, conn, message); err != nil {
		t.Fatalf("write hub message: %v", err)
	}
}

func readHubMessage(t *testing.T, conn *websocket.Conn, dst any) string {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), testReadTimeout)
	defer cancel()
	payload, err := readTextContext(ctx, conn)
	if err != nil {
		t.Fatalf("read hub message: %v", err)
	}
	var envelope struct {
		Type string `json:"type"`
	}
	if err := json.Unmarshal(payload, &envelope); err != nil {
		t.Fatalf("decode hub message envelope from %s: %v", payload, err)
	}
	if envelope.Type == "" {
		t.Fatalf("hub message missing type: %s", payload)
	}
	if dst != nil {
		if err := json.Unmarshal(payload, dst); err != nil {
			t.Fatalf("decode hub message type %q from %s: %v", envelope.Type, payload, err)
		}
	}
	return envelope.Type
}

func joinRoom(t *testing.T, conn *websocket.Conn, roomID string) RoomStateMessage {
	t.Helper()
	writeHubMessage(t, conn, map[string]any{
		"type":   TypeRoomJoin,
		"roomId": roomID,
	})
	var state RoomStateMessage
	msgType := readHubMessage(t, conn, &state)
	if msgType != TypeRoomState {
		t.Fatalf("message type after room:join = %q, want %q", msgType, TypeRoomState)
	}
	return state
}

func closeClientGracefully(t *testing.T, client *hubClient) {
	t.Helper()
	if err := client.conn.Close(websocket.StatusNormalClosure, "test complete"); err != nil {
		t.Fatalf("graceful client close: %v", err)
	}
}

func hubCounts(h *Hub) (clients int, rooms int) {
	h.mu.Lock()
	defer h.mu.Unlock()
	return len(h.clients), len(h.rooms)
}

func roomSnapshot(h *Hub, roomID string) (exists bool, revision uint64, hostID string, members int) {
	h.mu.Lock()
	defer h.mu.Unlock()
	activeRoom, ok := h.rooms[roomID]
	if !ok {
		return false, 0, "", 0
	}
	return true, activeRoom.revision, activeRoom.hostID, len(activeRoom.members)
}

func waitForCondition(t *testing.T, timeout time.Duration, description string, condition func() bool) {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for {
		if condition() {
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %s", description)
		}
		time.Sleep(5 * time.Millisecond)
	}
}

func waitForCounts(t *testing.T, h *Hub, wantClients, wantRooms int) {
	t.Helper()
	waitForCondition(t, 5*time.Second, fmt.Sprintf("hub counts clients=%d rooms=%d", wantClients, wantRooms), func() bool {
		clients, rooms := hubCounts(h)
		return clients == wantClients && rooms == wantRooms
	})
}

func TestTimePingReturnsValidPong(t *testing.T) {
	env := newTestHubEnv(t)
	client := dialHubClient(t, env)

	const clientSentAt = int64(1700000000123)
	before := time.Now().UnixMilli()
	writeHubMessage(t, client.conn, map[string]any{
		"type":         TypeTimePing,
		"clientSentAt": clientSentAt,
	})

	var pong TimePongMessage
	msgType := readHubMessage(t, client.conn, &pong)
	after := time.Now().UnixMilli()

	if msgType != TypeTimePong || pong.Type != TypeTimePong {
		t.Fatalf("message type = %q (payload type %q), want %q", msgType, pong.Type, TypeTimePong)
	}
	if pong.ClientSentAt != clientSentAt {
		t.Fatalf("clientSentAt = %d, want %d", pong.ClientSentAt, clientSentAt)
	}
	if pong.ServerRecvAt < before || pong.ServerRecvAt > after {
		t.Fatalf("serverRecvAt = %d, want within [%d, %d]", pong.ServerRecvAt, before, after)
	}
	if pong.ServerSentAt < pong.ServerRecvAt || pong.ServerSentAt > after {
		t.Fatalf("serverSentAt = %d, want within [serverRecvAt=%d, %d]", pong.ServerSentAt, pong.ServerRecvAt, after)
	}
}

func TestNonHostPlaybackControlForbidden(t *testing.T) {
	env := newTestHubEnv(t, WithClock(fixedTestClock()))
	host := dialHubClient(t, env)
	listener := dialHubClient(t, env)
	const roomID = "room-auth"

	hostState := joinRoom(t, host.conn, roomID)
	if hostState.Revision != 1 || hostState.HostID != host.id {
		t.Fatalf("initial host state = %+v, want revision 1 hostId %q", hostState, host.id)
	}
	if !slices.Equal(hostState.Participants, []string{host.id}) {
		t.Fatalf("initial participants = %v, want [%s]", hostState.Participants, host.id)
	}

	listenerState := joinRoom(t, listener.conn, roomID)
	if listenerState.Revision != 2 || listenerState.HostID != host.id {
		t.Fatalf("listener state = %+v, want revision 2 hostId %q", listenerState, host.id)
	}
	wantParticipants := []string{host.id, listener.id}
	if !slices.Equal(listenerState.Participants, wantParticipants) {
		t.Fatalf("participants = %v, want %v", listenerState.Participants, wantParticipants)
	}

	// The host also receives the updated room snapshot for the listener join.
	var hostBroadcast RoomStateMessage
	if msgType := readHubMessage(t, host.conn, &hostBroadcast); msgType != TypeRoomState {
		t.Fatalf("host message type = %q, want %q", msgType, TypeRoomState)
	}
	if hostBroadcast.Revision != 2 || !slices.Equal(hostBroadcast.Participants, wantParticipants) {
		t.Fatalf("host broadcast = %+v, want revision 2 participants %v", hostBroadcast, wantParticipants)
	}

	// Attempt privilege escalation with forged client-supplied identity/role
	// fields. Server identity comes only from the connection.
	writeHubMessage(t, listener.conn, map[string]any{
		"type":     TypePlaybackControl,
		"action":   ActionPlay,
		"position": 42.5,
		"senderId": host.id,
		"hostId":   host.id,
		"host":     true,
		"role":     "host",
	})

	var forbidden ErrorMessage
	msgType := readHubMessage(t, listener.conn, &forbidden)
	if msgType != TypeErrorForbidden || forbidden.Type != TypeErrorForbidden {
		t.Fatalf("non-host response type = %q (payload type %q), want %q", msgType, forbidden.Type, TypeErrorForbidden)
	}
	if forbidden.Code != "forbidden" {
		t.Fatalf("error code = %q, want forbidden", forbidden.Code)
	}
	if forbidden.Message == "" {
		t.Fatal("forbidden error message is empty")
	}

	// Confirming the next host message is a time:pong proves no playback:sync
	// was broadcast to the room after the rejected command.
	writeHubMessage(t, host.conn, map[string]any{
		"type":         TypeTimePing,
		"clientSentAt": int64(7),
	})
	var pong TimePongMessage
	if msgType := readHubMessage(t, host.conn, &pong); msgType != TypeTimePong {
		t.Fatalf("host next message type = %q, want %q (rejected command must not broadcast)", msgType, TypeTimePong)
	}

	// Playback state and revision must be untouched.
	refreshed := joinRoom(t, listener.conn, roomID)
	if refreshed.Revision != 2 {
		t.Fatalf("revision after forbidden command = %d, want 2", refreshed.Revision)
	}
	if refreshed.Playback != (PlaybackState{Action: ActionPause, Position: 0, StartAtServerTs: 0}) {
		t.Fatalf("playback after forbidden command = %+v, want default paused state", refreshed.Playback)
	}
	if refreshed.HostID != host.id {
		t.Fatalf("hostId after forbidden command = %q, want %q", refreshed.HostID, host.id)
	}
}

func TestHostPlaybackControlBroadcastsScheduledSync(t *testing.T) {
	ticketStore := auth.NewTicketStore()
	env := newTestHubEnv(t, WithClock(fixedTestClock()), WithTicketStore(ticketStore))
	host := dialHubClient(t, env)
	listener := dialHubClient(t, env)
	const roomID = "room-sync"

	// Authenticate the host.
	hostTicket, _, err := ticketStore.Mint("host-user", "host-user", "https://app.example.com")
	if err != nil {
		t.Fatalf("mint host ticket: %v", err)
	}
	joinRoom(t, host.conn, roomID)
	joinRoom(t, listener.conn, roomID)
	var hostDrain RoomStateMessage
	if msgType := readHubMessage(t, host.conn, &hostDrain); msgType != TypeRoomState {
		t.Fatalf("host broadcast type = %q, want %q", msgType, TypeRoomState)
	}
	writeHubMessage(t, host.conn, map[string]any{
		"type":   TypeAuthExchange,
		"ticket": hostTicket,
	})
	var ready SessionReadyMessage
	if msgType := readHubMessage(t, host.conn, &ready); msgType != TypeSessionReady || !ready.Authenticated {
		t.Fatalf("host auth response type = %q, authenticated=%v", msgType, ready.Authenticated)
	}

	wantStartAt := testFixedMs + PlaybackLeadTime.Milliseconds()
	steps := []struct {
		action       string
		position     float64
		wantRevision uint64
	}{
		{action: ActionPlay, position: 42.5, wantRevision: 3},
		{action: ActionPause, position: 42.5, wantRevision: 4},
		{action: ActionSeek, position: 12.25, wantRevision: 5},
	}

	for _, step := range steps {
		writeHubMessage(t, host.conn, map[string]any{
			"type":     TypePlaybackControl,
			"action":   step.action,
			"position": step.position,
		})
		for _, recipient := range []*hubClient{host, listener} {
			var syncMessage PlaybackSyncMessage
			msgType := readHubMessage(t, recipient.conn, &syncMessage)
			if msgType != TypePlaybackSync || syncMessage.Type != TypePlaybackSync {
				t.Fatalf("message type = %q (payload type %q), want %q", msgType, syncMessage.Type, TypePlaybackSync)
			}
			if syncMessage.RoomID != roomID {
				t.Fatalf("sync roomId = %q, want %q", syncMessage.RoomID, roomID)
			}
			if syncMessage.Revision != step.wantRevision {
				t.Fatalf("sync revision = %d, want %d", syncMessage.Revision, step.wantRevision)
			}
			if syncMessage.Action != step.action || syncMessage.Position != step.position {
				t.Fatalf("sync action/position = %q/%v, want %q/%v", syncMessage.Action, syncMessage.Position, step.action, step.position)
			}
			if syncMessage.StartAtServerTs != wantStartAt {
				t.Fatalf("startAtServerTs = %d, want %d", syncMessage.StartAtServerTs, wantStartAt)
			}
			if syncMessage.SenderID != host.id {
				t.Fatalf("senderId = %q, want host %q", syncMessage.SenderID, host.id)
			}
			if syncMessage.ServerTs != testFixedMs {
				t.Fatalf("serverTs = %d, want %d", syncMessage.ServerTs, testFixedMs)
			}
		}
	}

	// Invalid host payloads are rejected without broadcasting or bumping the
	// revision.
	invalidCases := []struct {
		name     string
		message  map[string]any
		wantCode string
	}{
		{
			name: "invalid action",
			message: map[string]any{
				"type":     TypePlaybackControl,
				"action":   "stop",
				"position": 1,
			},
			wantCode: "invalid_action",
		},
		{
			name: "missing position",
			message: map[string]any{
				"type":   TypePlaybackControl,
				"action": ActionPlay,
			},
			wantCode: "invalid_position",
		},
		{
			name: "negative position",
			message: map[string]any{
				"type":     TypePlaybackControl,
				"action":   ActionSeek,
				"position": -1,
			},
			wantCode: "invalid_position",
		},
	}
	for _, tc := range invalidCases {
		writeHubMessage(t, host.conn, tc.message)
		var errMsg ErrorMessage
		msgType := readHubMessage(t, host.conn, &errMsg)
		if msgType != TypeError || errMsg.Code != tc.wantCode {
			t.Fatalf("%s: response = type %q code %q, want type %q code %q", tc.name, msgType, errMsg.Code, TypeError, tc.wantCode)
		}
	}

	// A fresh snapshot reflects the last valid control at revision 5. Any
	// accidental broadcast from invalid commands would arrive here first and
	// fail the expected room:state type check.
	snapshot := joinRoom(t, listener.conn, roomID)
	if snapshot.Revision != 5 {
		t.Fatalf("snapshot revision = %d, want 5", snapshot.Revision)
	}
	wantPlayback := PlaybackState{
		Action:          ActionSeek,
		Position:        12.25,
		StartAtServerTs: wantStartAt,
	}
	if snapshot.Playback != wantPlayback {
		t.Fatalf("snapshot playback = %+v, want %+v", snapshot.Playback, wantPlayback)
	}
}

func TestHostPlaybackControlSharesVideoID(t *testing.T) {
	ticketStore := auth.NewTicketStore()
	env := newTestHubEnv(t, WithClock(fixedTestClock()), WithTicketStore(ticketStore))
	host := dialHubClient(t, env)
	listener := dialHubClient(t, env)
	const roomID = "room-video"
	const videoID = "dQw4w9WgXcQ"

	// Authenticate the host.
	hostTicket, _, err := ticketStore.Mint("host-user", "host-user", "https://app.example.com")
	if err != nil {
		t.Fatalf("mint host ticket: %v", err)
	}

	joinRoom(t, host.conn, roomID)
	joinRoom(t, listener.conn, roomID)
	var hostDrain RoomStateMessage
	if msgType := readHubMessage(t, host.conn, &hostDrain); msgType != TypeRoomState {
		t.Fatalf("host broadcast type = %q, want %q", msgType, TypeRoomState)
	}
	writeHubMessage(t, host.conn, map[string]any{
		"type":   TypeAuthExchange,
		"ticket": hostTicket,
	})
	var ready SessionReadyMessage
	if msgType := readHubMessage(t, host.conn, &ready); msgType != TypeSessionReady || !ready.Authenticated {
		t.Fatalf("host auth response type = %q, authenticated=%v", msgType, ready.Authenticated)
	}

	// Host loads a video: the optional videoId travels with playback:control
	// and is included in the broadcast to every member, host included.
	writeHubMessage(t, host.conn, map[string]any{
		"type":     TypePlaybackControl,
		"action":   ActionPause,
		"position": 0,
		"videoId":  videoID,
	})
	for _, recipient := range []*hubClient{host, listener} {
		var syncMessage PlaybackSyncMessage
		if msgType := readHubMessage(t, recipient.conn, &syncMessage); msgType != TypePlaybackSync {
			t.Fatalf("message type = %q, want %q", msgType, TypePlaybackSync)
		}
		if syncMessage.Revision != 3 || syncMessage.VideoID != videoID {
			t.Fatalf("sync = revision %d videoId %q, want revision 3 videoId %q", syncMessage.Revision, syncMessage.VideoID, videoID)
		}
		if syncMessage.Action != ActionPause || syncMessage.Position != 0 {
			t.Fatalf("sync action/position = %q/%v, want pause/0", syncMessage.Action, syncMessage.Position)
		}
	}

	// Later controls without a videoId preserve the active room video.
	writeHubMessage(t, host.conn, map[string]any{
		"type":     TypePlaybackControl,
		"action":   ActionPlay,
		"position": 3.5,
	})
	for _, recipient := range []*hubClient{host, listener} {
		var syncMessage PlaybackSyncMessage
		if msgType := readHubMessage(t, recipient.conn, &syncMessage); msgType != TypePlaybackSync {
			t.Fatalf("message type = %q, want %q", msgType, TypePlaybackSync)
		}
		if syncMessage.Revision != 4 || syncMessage.VideoID != videoID {
			t.Fatalf("sync = revision %d videoId %q, want revision 4 videoId %q", syncMessage.Revision, syncMessage.VideoID, videoID)
		}
	}

	// Raw URLs and malformed IDs are rejected without broadcasting or
	// changing the room playback state.
	for _, invalidVideoID := range []string{
		"short",
		"https://youtu.be/" + videoID,
		"dQw4w9WgXcQ!",
		"dQw4w9WgXcQQ",
	} {
		writeHubMessage(t, host.conn, map[string]any{
			"type":     TypePlaybackControl,
			"action":   ActionPause,
			"position": 0,
			"videoId":  invalidVideoID,
		})
		var errMsg ErrorMessage
		msgType := readHubMessage(t, host.conn, &errMsg)
		if msgType != TypeError || errMsg.Type != TypeError || errMsg.Code != "invalid_video_id" {
			t.Fatalf("invalid videoId %q: response = type %q payload %+v, want error/invalid_video_id", invalidVideoID, msgType, errMsg)
		}
	}

	// The listener rejoining its current room gets a fresh snapshot proving
	// the rejected video IDs did not mutate playback state or revision.
	refreshed := joinRoom(t, listener.conn, roomID)
	if refreshed.Revision != 4 {
		t.Fatalf("revision after invalid video IDs = %d, want 4", refreshed.Revision)
	}
	if refreshed.Playback.VideoID != videoID || refreshed.Playback.Action != ActionPlay || refreshed.Playback.Position != 3.5 {
		t.Fatalf("playback after invalid video IDs = %+v, want play at 3.5 with videoId %q", refreshed.Playback, videoID)
	}

	// A late joiner receives the active video in its room:state snapshot.
	late := dialHubClient(t, env)
	lateState := joinRoom(t, late.conn, roomID)
	if lateState.Revision != 5 {
		t.Fatalf("late join revision = %d, want 5", lateState.Revision)
	}
	if lateState.Playback.VideoID != videoID {
		t.Fatalf("late join playback = %+v, want videoId %q", lateState.Playback, videoID)
	}
}

func TestConcurrentJoinReceivesConsistentRoomState(t *testing.T) {
	env := newTestHubEnv(t, WithClock(fixedTestClock()))
	first := dialHubClient(t, env)
	second := dialHubClient(t, env)
	const roomID = "room-concurrent"

	type joinResult struct {
		state RoomStateMessage
		err   error
	}
	start := make(chan struct{})
	results := make(chan joinResult, 2)

	joinConcurrently := func(conn *websocket.Conn) {
		<-start
		ctx, cancel := context.WithTimeout(context.Background(), testReadTimeout)
		defer cancel()
		if err := writeJSONContext(ctx, conn, map[string]any{
			"type":   TypeRoomJoin,
			"roomId": roomID,
		}); err != nil {
			results <- joinResult{err: err}
			return
		}
		for {
			payload, err := readTextContext(ctx, conn)
			if err != nil {
				results <- joinResult{err: err}
				return
			}
			var envelope struct {
				Type string `json:"type"`
			}
			if err := json.Unmarshal(payload, &envelope); err != nil {
				results <- joinResult{err: err}
				return
			}
			if envelope.Type != TypeRoomState {
				continue
			}
			var state RoomStateMessage
			if err := json.Unmarshal(payload, &state); err != nil {
				results <- joinResult{err: err}
				return
			}
			if state.Revision == 2 && len(state.Participants) == 2 {
				results <- joinResult{state: state}
				return
			}
		}
	}

	go joinConcurrently(first.conn)
	go joinConcurrently(second.conn)
	close(start)

	var states [2]RoomStateMessage
	for i := range states {
		result := <-results
		if result.err != nil {
			t.Fatalf("concurrent join %d failed: %v", i, result.err)
		}
		states[i] = result.state
	}

	if states[0].RoomID != roomID || states[1].RoomID != roomID {
		t.Fatalf("room IDs = %q/%q, want %q", states[0].RoomID, states[1].RoomID, roomID)
	}
	if states[0].Revision != 2 || states[1].Revision != 2 {
		t.Fatalf("revisions = %d/%d, want 2", states[0].Revision, states[1].Revision)
	}
	if states[0].HostID != states[1].HostID {
		t.Fatalf("hostId mismatch: %q vs %q", states[0].HostID, states[1].HostID)
	}
	if states[0].HostID != first.id && states[0].HostID != second.id {
		t.Fatalf("hostId %q is not one of the joined clients", states[0].HostID)
	}
	if !slices.Equal(states[0].Participants, states[1].Participants) {
		t.Fatalf("participants mismatch: %v vs %v", states[0].Participants, states[1].Participants)
	}
	if !slices.Contains(states[0].Participants, first.id) || !slices.Contains(states[0].Participants, second.id) {
		t.Fatalf("participants = %v, want both %q and %q", states[0].Participants, first.id, second.id)
	}
	if !reflect.DeepEqual(states[0], states[1]) {
		t.Fatalf("concurrent join snapshots differ:\nfirst:  %+v\nsecond: %+v", states[0], states[1])
	}
	if states[0].ServerTs != testFixedMs {
		t.Fatalf("serverTs = %d, want %d", states[0].ServerTs, testFixedMs)
	}

	exists, revision, hostID, members := roomSnapshot(env.hub, roomID)
	if !exists || revision != 2 || hostID != states[0].HostID || members != 2 {
		t.Fatalf("room snapshot exists=%v revision=%d host=%q members=%d", exists, revision, hostID, members)
	}
	if clients, rooms := hubCounts(env.hub); clients != 2 || rooms != 1 {
		t.Fatalf("hub counts clients=%d rooms=%d, want 2 and 1", clients, rooms)
	}
}

func TestDisconnectRetainsEmptyRoomDuringGracePeriod(t *testing.T) {
	// Short grace period so the test stays fast while still exercising the
	// deferred-eviction path.
	env := newTestHubEnv(t, WithRoomEvictGrace(100*time.Millisecond))
	client := dialHubClient(t, env)
	const roomID = "room-grace"

	state := joinRoom(t, client.conn, roomID)
	if state.Revision != 1 || state.HostID != client.id {
		t.Fatalf("initial state = %+v, want revision 1 host %q", state, client.id)
	}
	if clients, rooms := hubCounts(env.hub); clients != 1 || rooms != 1 {
		t.Fatalf("hub counts clients=%d rooms=%d, want 1 and 1", clients, rooms)
	}

	closeClientGracefully(t, client)

	// The room must be retained immediately after the last member disconnects;
	// it is not evicted until the grace period elapses.
	exists, _, _, _ := roomSnapshot(env.hub, roomID)
	if !exists {
		t.Fatalf("room %q was evicted immediately on disconnect, want retention during grace period", roomID)
	}
	if clients, rooms := hubCounts(env.hub); clients != 0 || rooms != 1 {
		t.Fatalf("hub counts clients=%d rooms=%d, want 0 and 1 (room retained)", clients, rooms)
	}

	// After the grace period elapses, the empty room is evicted.
	waitForCounts(t, env.hub, 0, 0)

	exists, _, _, _ = roomSnapshot(env.hub, roomID)
	if exists {
		t.Fatalf("room %q still exists after grace period elapsed", roomID)
	}

	// Rejoining the same ID after eviction creates a fresh room with revision 1.
	replacement := dialHubClient(t, env)
	recreated := joinRoom(t, replacement.conn, roomID)
	if recreated.Revision != 1 || recreated.HostID != replacement.id {
		t.Fatalf("recreated state = %+v, want revision 1 host %q", recreated, replacement.id)
	}
	if !slices.Equal(recreated.Participants, []string{replacement.id}) {
		t.Fatalf("recreated participants = %v, want [%s]", recreated.Participants, replacement.id)
	}
	if recreated.Playback != (PlaybackState{Action: ActionPause, Position: 0, StartAtServerTs: 0}) {
		t.Fatalf("recreated playback = %+v, want default paused state", recreated.Playback)
	}

	closeClientGracefully(t, replacement)
	waitForCounts(t, env.hub, 0, 0)
}

// TestReconnectPreservesRoomState reproduces the browser-refresh scenario: the
// last client disconnects (room retained during grace period), a new client
// joins the same room before eviction, and the existing playback (current song)
// and queue are preserved instead of being reset to empty.
func TestReconnectPreservesRoomState(t *testing.T) {
	ticketStore := auth.NewTicketStore()
	// Longer grace period so the reconnect clearly happens within the window.
	env := newTestHubEnv(t, WithTicketStore(ticketStore), WithRoomEvictGrace(5*time.Second))
	const roomID = "room-rehydrate"
	const videoID = "dQw4w9WgXcQ"
	const queueVideoID = "oHg5SJYRHA0"

	// Host joins, authenticates, loads a video, and queues a second item.
	host := dialHubClient(t, env)
	hostTicket, _, err := ticketStore.Mint("host-user", "host-user", "https://app.example.com")
	if err != nil {
		t.Fatalf("mint host ticket: %v", err)
	}
	joinRoom(t, host.conn, roomID)
	writeHubMessage(t, host.conn, map[string]any{
		"type":   TypeAuthExchange,
		"ticket": hostTicket,
	})
	var ready SessionReadyMessage
	if msgType := readHubMessage(t, host.conn, &ready); msgType != TypeSessionReady || !ready.Authenticated {
		t.Fatalf("host auth response type = %q, authenticated=%v", msgType, ready.Authenticated)
	}

	// Host loads the current song.
	writeHubMessage(t, host.conn, map[string]any{
		"type":     TypePlaybackControl,
		"action":   ActionPlay,
		"position": 0,
		"videoId":  videoID,
	})
	for _, recipient := range []*hubClient{host} {
		var sync PlaybackSyncMessage
		if msgType := readHubMessage(t, recipient.conn, &sync); msgType != TypePlaybackSync || sync.VideoID != videoID {
			t.Fatalf("expected playback:sync with videoId %q, got type=%q videoId=%q", videoID, msgType, sync.VideoID)
		}
	}

	// Host queues a second item.
	writeHubMessage(t, host.conn, map[string]any{
		"type":    TypeQueueAdd,
		"videoId": queueVideoID,
	})
	var queueState QueueStateMessage
	if msgType := readHubMessage(t, host.conn, &queueState); msgType != TypeQueueState {
		t.Fatalf("expected queue:state after add, got %q", msgType)
	}
	if len(queueState.Items) != 1 || queueState.Items[0].VideoID != queueVideoID {
		t.Fatalf("queue items = %+v, want one item with videoId %q", queueState.Items, queueVideoID)
	}

	// Simulate a browser refresh: the host disconnects. The room is retained
	// (last member, within grace period).
	closeClientGracefully(t, host)
	exists, _, _, _ := roomSnapshot(env.hub, roomID)
	if !exists {
		t.Fatalf("room %q was evicted immediately on disconnect, want retention during grace period", roomID)
	}

	// The original host refreshes and reconnects before the grace period elapses.
	replacement := dialHubClient(t, env)
	replacementTicket, _, err := ticketStore.Mint("host-user", "host-user", "https://app.example.com")
	if err != nil {
		t.Fatalf("mint replacement ticket: %v", err)
	}
	writeHubMessage(t, replacement.conn, map[string]any{
		"type":   TypeAuthExchange,
		"ticket": replacementTicket,
	})
	var replacementReady SessionReadyMessage
	if msgType := readHubMessage(t, replacement.conn, &replacementReady); msgType != TypeSessionReady || !replacementReady.Authenticated {
		t.Fatalf("replacement auth response type = %q, authenticated=%v", msgType, replacementReady.Authenticated)
	}
	rehydrated := joinRoom(t, replacement.conn, roomID)
	if rehydrated.HostID != replacement.id {
		t.Fatalf("rehydrated hostId = %q, want rejoining host %q", rehydrated.HostID, replacement.id)
	}
	if rehydrated.Playback.VideoID != videoID {
		t.Fatalf("rehydrated playback videoId = %q, want %q (current song preserved)", rehydrated.Playback.VideoID, videoID)
	}
	if rehydrated.Playback.Action != ActionPlay {
		t.Fatalf("rehydrated playback action = %q, want %q", rehydrated.Playback.Action, ActionPlay)
	}

	// The queue state should also be delivered with the queued item preserved.
	var rehydratedQueue QueueStateMessage
	if msgType := readHubMessage(t, replacement.conn, &rehydratedQueue); msgType != TypeQueueState {
		t.Fatalf("expected queue:state on rejoin, got %q", msgType)
	}
	if len(rehydratedQueue.Items) != 1 || rehydratedQueue.Items[0].VideoID != queueVideoID {
		t.Fatalf("rehydrated queue items = %+v, want one item with videoId %q (queue preserved)", rehydratedQueue.Items, queueVideoID)
	}

	closeClientGracefully(t, replacement)
	waitForCounts(t, env.hub, 0, 0)
}

func authenticateHubClient(t *testing.T, ticketStore *auth.TicketStore, client *hubClient, userID string) {
	t.Helper()
	ticket, _, err := ticketStore.Mint(userID, userID, "https://app.example.com")
	if err != nil {
		t.Fatalf("mint ticket for %s: %v", userID, err)
	}
	writeHubMessage(t, client.conn, map[string]any{
		"type":   TypeAuthExchange,
		"ticket": ticket,
	})
	var ready SessionReadyMessage
	if msgType := readHubMessage(t, client.conn, &ready); msgType != TypeSessionReady || !ready.Authenticated {
		t.Fatalf("auth response for %s: type=%q authenticated=%v", userID, msgType, ready.Authenticated)
	}
}

func TestHostDisconnectGraceRestoresOriginalHost(t *testing.T) {
	ticketStore := auth.NewTicketStore()
	env := newTestHubEnv(
		t,
		WithTicketStore(ticketStore),
		WithRoomEvictGrace(500*time.Millisecond),
		WithHostDisconnectGrace(200*time.Millisecond),
	)
	const roomID = "room-host-grace"

	host := dialHubClient(t, env)
	listener := dialHubClient(t, env)
	authenticateHubClient(t, ticketStore, host, "host-user")
	authenticateHubClient(t, ticketStore, listener, "listener-user")

	joinRoom(t, host.conn, roomID)
	joinRoom(t, listener.conn, roomID)
	var hostDrain RoomStateMessage
	if msgType := readHubMessage(t, host.conn, &hostDrain); msgType != TypeRoomState {
		t.Fatalf("host broadcast type = %q, want %q", msgType, TypeRoomState)
	}

	// Host disconnects briefly: host slot MUST remain reserved (no transfer).
	closeClientGracefully(t, host)
	var afterDisconnect RoomStateMessage
	if msgType := readHubMessage(t, listener.conn, &afterDisconnect); msgType != TypeRoomState {
		t.Fatalf("listener room:state after host disconnect = %q, want %q", msgType, TypeRoomState)
	}
	if afterDisconnect.HostID != host.id {
		t.Fatalf("hostId transferred early to %q, want reserved host %q", afterDisconnect.HostID, host.id)
	}

	// Original host reconnects with a new socket before grace period expires.
	reconnected := dialHubClient(t, env)
	authenticateHubClient(t, ticketStore, reconnected, "host-user")
	rejoined := joinRoom(t, reconnected.conn, roomID)
	if rejoined.HostID != reconnected.id {
		t.Fatalf("rejoined hostId = %q, want restored host %q", rejoined.HostID, reconnected.id)
	}

	var listenerUpdate RoomStateMessage
	if msgType := readHubMessage(t, listener.conn, &listenerUpdate); msgType != TypeRoomState {
		t.Fatalf("listener update after host reconnect = %q, want %q", msgType, TypeRoomState)
	}
	if listenerUpdate.HostID != reconnected.id {
		t.Fatalf("listener saw hostId = %q, want restored host %q", listenerUpdate.HostID, reconnected.id)
	}

	// Wait past the original grace period and verify host did NOT flap away.
	time.Sleep(260 * time.Millisecond)
	exists, _, hostID, members := roomSnapshot(env.hub, roomID)
	if !exists || hostID != reconnected.id || members != 2 {
		t.Fatalf("after grace elapsed: exists=%v hostID=%q (want %q) members=%d (want 2)", exists, hostID, reconnected.id, members)
	}

	closeClientGracefully(t, reconnected)
	closeClientGracefully(t, listener)
	waitForCounts(t, env.hub, 0, 0)
}

func TestHostDisconnectPromotesRemainingMember(t *testing.T) {
	ticketStore := auth.NewTicketStore()
	env := newTestHubEnv(
		t,
		WithTicketStore(ticketStore),
		WithRoomEvictGrace(100*time.Millisecond),
		WithHostDisconnectGrace(100*time.Millisecond),
	)
	host := dialHubClient(t, env)
	guest := dialHubClient(t, env)
	listener := dialHubClient(t, env)
	authenticateHubClient(t, ticketStore, host, "host-user")
	authenticateHubClient(t, ticketStore, listener, "listener-user")
	const roomID = "room-promote"

	joinRoom(t, host.conn, roomID)
	joinRoom(t, guest.conn, roomID)
	joinRoom(t, listener.conn, roomID)
	var drain RoomStateMessage
	readHubMessage(t, host.conn, &drain)  // guest join
	readHubMessage(t, host.conn, &drain)  // listener join
	readHubMessage(t, guest.conn, &drain) // listener join

	closeClientGracefully(t, host)

	// Immediate disconnect keeps host reserved while grace timer runs.
	var reserved RoomStateMessage
	if msgType := readHubMessage(t, listener.conn, &reserved); msgType != TypeRoomState {
		t.Fatalf("message after host disconnect type = %q, want %q", msgType, TypeRoomState)
	}
	if reserved.HostID != host.id {
		t.Fatalf("reserved hostId = %q, want original host %q while grace runs", reserved.HostID, host.id)
	}
	readHubMessage(t, guest.conn, &drain)

	// After grace period expires, host transfers ONCE to the earliest connected
	// authenticated member (listener), skipping the unauthenticated guest.
	var promoted RoomStateMessage
	if msgType := readHubMessage(t, listener.conn, &promoted); msgType != TypeRoomState {
		t.Fatalf("message after grace expiry type = %q, want %q", msgType, TypeRoomState)
	}
	if promoted.HostID != listener.id {
		t.Fatalf("promoted hostId = %q, want authenticated listener %q (not guest %q)", promoted.HostID, listener.id, guest.id)
	}
	if !slices.Equal(promoted.Participants, []string{guest.id, listener.id}) {
		t.Fatalf("promoted participants = %v, want [%s %s]", promoted.Participants, guest.id, listener.id)
	}
	if promoted.Playback != (PlaybackState{Action: ActionPause, Position: 0, StartAtServerTs: 0}) {
		t.Fatalf("promoted playback = %+v, want default paused state", promoted.Playback)
	}

	waitForCondition(t, 5*time.Second, "host transfer after grace expiry", func() bool {
		clients, rooms := hubCounts(env.hub)
		exists, _, hostID, members := roomSnapshot(env.hub, roomID)
		return clients == 2 && rooms == 1 && exists && hostID == listener.id && members == 2
	})

	closeClientGracefully(t, guest)
	closeClientGracefully(t, listener)
	waitForCounts(t, env.hub, 0, 0)
}

func TestHostExplicitLeaveTransfersImmediately(t *testing.T) {
	ticketStore := auth.NewTicketStore()
	env := newTestHubEnv(
		t,
		WithTicketStore(ticketStore),
		WithRoomEvictGrace(500*time.Millisecond),
		WithHostDisconnectGrace(120*time.Second),
	)
	const roomID = "room-explicit-leave"

	host := dialHubClient(t, env)
	listener := dialHubClient(t, env)
	authenticateHubClient(t, ticketStore, host, "host-user")
	authenticateHubClient(t, ticketStore, listener, "listener-user")

	joinRoom(t, host.conn, roomID)
	joinRoom(t, listener.conn, roomID)
	var drain RoomStateMessage
	readHubMessage(t, host.conn, &drain) // listener join

	writeHubMessage(t, host.conn, map[string]any{
		"type":   TypeRoomLeave,
		"roomId": roomID,
	})
	var left RoomLeftMessage
	if msgType := readHubMessage(t, host.conn, &left); msgType != TypeRoomLeft {
		t.Fatalf("host leave ack type = %q, want %q", msgType, TypeRoomLeft)
	}

	var promoted RoomStateMessage
	if msgType := readHubMessage(t, listener.conn, &promoted); msgType != TypeRoomState {
		t.Fatalf("listener room:state after explicit host leave = %q, want %q", msgType, TypeRoomState)
	}
	if promoted.HostID != listener.id {
		t.Fatalf("promoted hostId = %q, want %q immediately on explicit leave", promoted.HostID, listener.id)
	}

	closeClientGracefully(t, host)
	closeClientGracefully(t, listener)
	waitForCounts(t, env.hub, 0, 0)
}

func TestOversizedMessageClosedAndCleanedUp(t *testing.T) {
	env := newTestHubEnv(t, WithRoomEvictGrace(100*time.Millisecond))
	client := dialHubClient(t, env)
	const roomID = "room-oversize"
	joinRoom(t, client.conn, roomID)

	oversized := `{"type":"time:ping","padding":"` + strings.Repeat("x", int(DefaultReadLimit)) + `"}`
	ctx, cancel := context.WithTimeout(context.Background(), testReadTimeout)
	defer cancel()
	if err := client.conn.Write(ctx, websocket.MessageText, []byte(oversized)); err != nil {
		t.Fatalf("write oversized message: %v", err)
	}

	_, _, err := client.conn.Read(ctx)
	if err == nil {
		t.Fatal("oversized message did not close the connection")
	}
	if status := websocket.CloseStatus(err); status != websocket.StatusMessageTooBig {
		t.Fatalf("close status = %v, want %v (err=%v)", status, websocket.StatusMessageTooBig, err)
	}

	waitForCounts(t, env.hub, 0, 0)
}

func TestCloseAllDisconnectsClientsAndCleansRooms(t *testing.T) {
	env := newTestHubEnv(t, WithRoomEvictGrace(100*time.Millisecond))
	host := dialHubClient(t, env)
	listener := dialHubClient(t, env)
	const roomID = "room-shutdown"

	joinRoom(t, host.conn, roomID)
	joinRoom(t, listener.conn, roomID)
	var hostDrain RoomStateMessage
	if msgType := readHubMessage(t, host.conn, &hostDrain); msgType != TypeRoomState {
		t.Fatalf("host broadcast type = %q, want %q", msgType, TypeRoomState)
	}

	env.hub.CloseAll()

	for i, client := range []*hubClient{host, listener} {
		ctx, cancel := context.WithTimeout(context.Background(), testReadTimeout)
		_, _, err := client.conn.Read(ctx)
		cancel()
		if err == nil {
			t.Fatalf("client %d read succeeded after CloseAll, want connection closed", i)
		}
		if errors.Is(err, context.DeadlineExceeded) {
			t.Fatalf("client %d was not closed promptly by CloseAll: %v", i, err)
		}
	}

	waitForCounts(t, env.hub, 0, 0)
}
