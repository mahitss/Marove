package hub

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/mahitss/Marove/apps/server/internal/auth"
	"github.com/mahitss/Marove/apps/server/internal/security"
)

// TestAuthExchangeBindsAuthenticatedIdentity verifies that a valid single-use
// ticket exchanged via auth:exchange binds the authenticated user identity to
// the WebSocket session and that session:ready reflects Authenticated=true.
func TestAuthExchangeBindsAuthenticatedIdentity(t *testing.T) {
	ticketStore := auth.NewTicketStore()
	ticket, _, err := ticketStore.Mint("user-123", "user-123", "https://app.example.com")
	if err != nil {
		t.Fatalf("mint ticket: %v", err)
	}

	env := newTestHubEnv(t, WithClock(fixedTestClock()), WithTicketStore(ticketStore))
	client := dialHubClient(t, env)

	writeHubMessage(t, client.conn, map[string]any{
		"type":   TypeAuthExchange,
		"ticket": ticket,
	})

	var ready SessionReadyMessage
	msgType := readHubMessage(t, client.conn, &ready)
	if msgType != TypeSessionReady || ready.Type != TypeSessionReady {
		t.Fatalf("message type = %q (payload type %q), want %q", msgType, ready.Type, TypeSessionReady)
	}
	if !ready.Authenticated {
		t.Fatal("session:ready after auth:exchange should be authenticated")
	}
	if ready.UserID != "user-123" {
		t.Fatalf("userId = %q, want user-123", ready.UserID)
	}
	if ready.PlatformRole != "user" {
		t.Fatalf("platformRole = %q, want user", ready.PlatformRole)
	}
	if ready.ClientID != client.id {
		t.Fatalf("clientId changed after auth:exchange: %q vs %q", ready.ClientID, client.id)
	}
}

// TestAuthExchangeRejectsExpiredTicket verifies that an expired ticket is
// rejected with error:unauthorized and the client remains a guest.
func TestAuthExchangeRejectsExpiredTicket(t *testing.T) {
	ticketStore := auth.NewTicketStore()
	env := newTestHubEnv(t, WithClock(fixedTestClock()), WithTicketStore(ticketStore))
	client := dialHubClient(t, env)

	ticket, _, err := ticketStore.Mint("user-123", "user-123", "https://app.example.com")
	if err != nil {
		t.Fatalf("mint ticket: %v", err)
	}
	if _, _, _, err := ticketStore.Consume(ticket); err != nil {
		t.Fatalf("first consume: %v", err)
	}

	writeHubMessage(t, client.conn, map[string]any{
		"type":   TypeAuthExchange,
		"ticket": ticket,
	})

	var errMsg ErrorMessage
	msgType := readHubMessage(t, client.conn, &errMsg)
	if msgType != TypeErrorUnauthorized || errMsg.Type != TypeErrorUnauthorized {
		t.Fatalf("replayed ticket response type = %q (payload type %q), want %q", msgType, errMsg.Type, TypeErrorUnauthorized)
	}
	if errMsg.Code != "unauthorized" {
		t.Fatalf("error code = %q, want unauthorized", errMsg.Code)
	}

	writeHubMessage(t, client.conn, map[string]any{
		"type":   TypeAuthExchange,
		"ticket": "totally-unknown-ticket",
	})
	msgType = readHubMessage(t, client.conn, &errMsg)
	if msgType != TypeErrorUnauthorized || errMsg.Type != TypeErrorUnauthorized {
		t.Fatalf("unknown ticket response type = %q (payload type %q), want %q", msgType, errMsg.Type, TypeErrorUnauthorized)
	}
}

// TestAuthExchangeWithoutTicketStore verifies that when the hub has no ticket
// store, auth:exchange is rejected as unauthorized.
func TestAuthExchangeWithoutTicketStore(t *testing.T) {
	env := newTestHubEnv(t)
	client := dialHubClient(t, env)

	writeHubMessage(t, client.conn, map[string]any{
		"type":   TypeAuthExchange,
		"ticket": "any-ticket",
	})

	var errMsg ErrorMessage
	msgType := readHubMessage(t, client.conn, &errMsg)
	if msgType != TypeErrorUnauthorized || errMsg.Type != TypeErrorUnauthorized {
		t.Fatalf("no ticket store response type = %q (payload type %q), want %q", msgType, errMsg.Type, TypeErrorUnauthorized)
	}
}

// TestGuestQueueAddForbidden verifies that an unauthenticated guest cannot
// add to the queue, vote, or control playback.
func TestGuestQueueAddForbidden(t *testing.T) {
	env := newTestHubEnv(t)
	guest := dialHubClient(t, env)
	const roomID = "room-guest"

	joinRoom(t, guest.conn, roomID)

	writeHubMessage(t, guest.conn, map[string]any{
		"type":    TypeQueueAdd,
		"videoId": "dQw4w9WgXcQ",
	})
	var errMsg ErrorMessage
	msgType := readHubMessage(t, guest.conn, &errMsg)
	if msgType != TypeErrorForbidden || errMsg.Type != TypeErrorForbidden {
		t.Fatalf("guest queue:add response type = %q (payload type %q), want %q", msgType, errMsg.Type, TypeErrorForbidden)
	}
	if errMsg.Code != "forbidden" {
		t.Fatalf("guest queue:add error code = %q, want forbidden", errMsg.Code)
	}

	writeHubMessage(t, guest.conn, map[string]any{
		"type":      TypeQueueVote,
		"itemId":    "some-item",
		"direction": VoteUp,
	})
	msgType = readHubMessage(t, guest.conn, &errMsg)
	if msgType != TypeErrorForbidden || errMsg.Type != TypeErrorForbidden {
		t.Fatalf("guest queue:vote response type = %q (payload type %q), want %q", msgType, errMsg.Type, TypeErrorForbidden)
	}

	writeHubMessage(t, guest.conn, map[string]any{
		"type":     TypePlaybackControl,
		"action":   ActionPlay,
		"position": 0,
	})
	msgType = readHubMessage(t, guest.conn, &errMsg)
	if msgType != TypeErrorForbidden || errMsg.Type != TypeErrorForbidden {
		t.Fatalf("guest playback:control response type = %q (payload type %q), want %q", msgType, errMsg.Type, TypeErrorForbidden)
	}
}

// TestListenerQueueAddAndVote verifies that an authenticated listener can add
// to the queue and vote (one vote per user per item), but cannot skip or
// control playback.
func TestListenerQueueAddAndVote(t *testing.T) {
	ticketStore := auth.NewTicketStore()
	env := newTestHubEnv(t, WithClock(fixedTestClock()), WithTicketStore(ticketStore))
	host := dialHubClient(t, env)
	listener := dialHubClient(t, env)
	const roomID = "room-queue"

	hostTicket, _, err := ticketStore.Mint("host-user", "host-user", "https://app.example.com")
	if err != nil {
		t.Fatalf("mint host ticket: %v", err)
	}
	listenerTicket, _, err := ticketStore.Mint("listener-user", "listener-user", "https://app.example.com")
	if err != nil {
		t.Fatalf("mint listener ticket: %v", err)
	}

	joinRoom(t, host.conn, roomID)
	writeHubMessage(t, host.conn, map[string]any{
		"type":   TypeAuthExchange,
		"ticket": hostTicket,
	})
	var ready SessionReadyMessage
	msgType := readHubMessage(t, host.conn, &ready)
	if msgType != TypeSessionReady {
		t.Fatalf("host auth response type = %q, want %q", msgType, TypeSessionReady)
	}
	if !ready.Authenticated {
		t.Fatal("host should be authenticated after ticket exchange")
	}

	joinRoom(t, listener.conn, roomID)
	var hostDrain RoomStateMessage
	msgType = readHubMessage(t, host.conn, &hostDrain)
	if msgType != TypeRoomState {
		t.Fatalf("host drain type = %q, want %q", msgType, TypeRoomState)
	}

	writeHubMessage(t, listener.conn, map[string]any{
		"type":   TypeAuthExchange,
		"ticket": listenerTicket,
	})
	msgType = readHubMessage(t, listener.conn, &ready)
	if msgType != TypeSessionReady {
		t.Fatalf("listener auth response type = %q, want %q", msgType, TypeSessionReady)
	}
	if !ready.Authenticated {
		t.Fatal("listener should be authenticated after ticket exchange")
	}

	writeHubMessage(t, listener.conn, map[string]any{
		"type":    TypeQueueAdd,
		"videoId": "dQw4w9WgXcQ",
	})
	var queueState QueueStateMessage
	msgType = readHubMessage(t, listener.conn, &queueState)
	if msgType != TypeQueueState || queueState.Type != TypeQueueState {
		t.Fatalf("queue:add broadcast type = %q (payload type %q), want %q", msgType, queueState.Type, TypeQueueState)
	}
	if len(queueState.Items) != 1 {
		t.Fatalf("queue items = %d, want 1", len(queueState.Items))
	}
	if queueState.Items[0].VideoID != "dQw4w9WgXcQ" {
		t.Fatalf("queue item videoId = %q, want dQw4w9WgXcQ", queueState.Items[0].VideoID)
	}
	if queueState.Items[0].AddedBy != "listener-user" {
		t.Fatalf("queue item addedBy = %q, want listener-user", queueState.Items[0].AddedBy)
	}
	if queueState.Items[0].Status != QueueStatusQueued {
		t.Fatalf("queue item status = %q, want queued", queueState.Items[0].Status)
	}
	itemID := queueState.Items[0].ID

	var hostQueueState QueueStateMessage
	msgType = readHubMessage(t, host.conn, &hostQueueState)
	if msgType != TypeQueueState || len(hostQueueState.Items) != 1 {
		t.Fatalf("host queue:add broadcast type = %q, items=%d, want %q/1", msgType, len(hostQueueState.Items), TypeQueueState)
	}
	if hostQueueState.Items[0].ID != itemID {
		t.Fatalf("host queue item ID = %q, want %q", hostQueueState.Items[0].ID, itemID)
	}

	writeHubMessage(t, listener.conn, map[string]any{
		"type":      TypeQueueVote,
		"itemId":    itemID,
		"direction": VoteUp,
	})
	msgType = readHubMessage(t, listener.conn, &queueState)
	t.Logf("vote:up response from listener: msgType=%q, items=%d", msgType, len(queueState.Items))
	if msgType != TypeQueueState {
		t.Fatalf("queue:vote broadcast type = %q, want %q", msgType, TypeQueueState)
	}
	if len(queueState.Items) != 1 || queueState.Items[0].VoteCount != 1 {
		t.Fatalf("vote count = %d, want 1", queueState.Items[0].VoteCount)
	}

	writeHubMessage(t, listener.conn, map[string]any{
		"type":      TypeQueueVote,
		"itemId":    itemID,
		"direction": VoteUp,
	})
	msgType = readHubMessage(t, host.conn, &queueState)
	if msgType != TypeQueueState {
		t.Fatalf("duplicate vote broadcast type = %q, want %q", msgType, TypeQueueState)
	}
	if queueState.Items[0].VoteCount != 1 {
		t.Fatalf("vote count after duplicate = %d, want 1 (deduplicated)", queueState.Items[0].VoteCount)
	}

	writeHubMessage(t, listener.conn, map[string]any{
		"type":      TypeQueueVote,
		"itemId":    itemID,
		"direction": VoteDown,
	})
	msgType = readHubMessage(t, listener.conn, &queueState)
	if msgType != TypeQueueState {
		t.Fatalf("vote change broadcast type = %q, want %q", msgType, TypeQueueState)
	}
	if queueState.Items[0].VoteCount != 0 {
		t.Fatalf("vote count after direction change = %d, want 0", queueState.Items[0].VoteCount)
	}

	writeHubMessage(t, listener.conn, map[string]any{
		"type": TypeQueueSkip,
	})
	var errMsg ErrorMessage
	msgType = readHubMessage(t, listener.conn, &errMsg)
	if msgType != TypeErrorForbidden || errMsg.Type != TypeErrorForbidden {
		t.Fatalf("listener queue:skip response type = %q (payload type %q), want %q", msgType, errMsg.Type, TypeErrorForbidden)
	}

	writeHubMessage(t, listener.conn, map[string]any{
		"type":     TypePlaybackControl,
		"action":   ActionPlay,
		"position": 0,
	})
	msgType = readHubMessage(t, listener.conn, &errMsg)
	if msgType != TypeErrorForbidden || errMsg.Type != TypeErrorForbidden {
		t.Fatalf("listener playback:control response type = %q (payload type %q), want %q", msgType, errMsg.Type, TypeErrorForbidden)
	}
}

// TestHostQueueRemoveAndSkip verifies that the host can remove items and skip.
func TestHostQueueRemoveAndSkip(t *testing.T) {
	ticketStore := auth.NewTicketStore()
	env := newTestHubEnv(t, WithClock(fixedTestClock()), WithTicketStore(ticketStore))
	host := dialHubClient(t, env)
	listener := dialHubClient(t, env)
	const roomID = "room-host-queue"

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
	msgType := readHubMessage(t, host.conn, &ready)
	if msgType != TypeSessionReady {
		t.Fatalf("host auth response type = %q, want %q", msgType, TypeSessionReady)
	}
	if !ready.Authenticated {
		t.Fatal("host should be authenticated after ticket exchange")
	}

	joinRoom(t, listener.conn, roomID)
	var hostDrain RoomStateMessage
	msgType = readHubMessage(t, host.conn, &hostDrain)
	if msgType != TypeRoomState {
		t.Fatalf("host drain type = %q, want %q", msgType, TypeRoomState)
	}

	writeHubMessage(t, host.conn, map[string]any{
		"type":    TypeQueueAdd,
		"videoId": "dQw4w9WgXcQ",
	})
	var queueState QueueStateMessage
	msgType = readHubMessage(t, host.conn, &queueState)
	if msgType != TypeQueueState || len(queueState.Items) != 1 {
		t.Fatalf("host queue:add broadcast type = %q, items=%d, want %q/1", msgType, len(queueState.Items), TypeQueueState)
	}
	itemID := queueState.Items[0].ID

	writeHubMessage(t, host.conn, map[string]any{
		"type": TypeQueueSkip,
	})
	// Skip broadcasts playback:sync (new item playing) followed by queue:state.
	var sync PlaybackSyncMessage
	msgType = readHubMessage(t, host.conn, &sync)
	if msgType != TypePlaybackSync || sync.VideoID != "dQw4w9WgXcQ" {
		t.Fatalf("host queue:skip playback:sync type = %q videoId=%q, want %q/dQw4w9WgXcQ", msgType, sync.VideoID, TypePlaybackSync)
	}
	if sync.Action != ActionPlay || sync.Position != 0 {
		t.Fatalf("host queue:skip playback:sync action=%q position=%v, want play/0", sync.Action, sync.Position)
	}
	msgType = readHubMessage(t, host.conn, &queueState)
	if msgType != TypeQueueState {
		t.Fatalf("host queue:skip broadcast type = %q, want %q", msgType, TypeQueueState)
	}

	writeHubMessage(t, host.conn, map[string]any{
		"type":   TypeQueueRemove,
		"itemId": itemID,
	})
	msgType = readHubMessage(t, host.conn, &queueState)
	if msgType != TypeQueueState {
		t.Fatalf("host queue:remove broadcast type = %q, want %q", msgType, TypeQueueState)
	}
	if len(queueState.Items) != 0 {
		t.Fatalf("queue items after removal = %d, want 0", len(queueState.Items))
	}
}

// TestHostQueueSkipAdvancesToNextVideo verifies that queue:skip advances past
// the currently playing video, pops the first queued item, marks it playing,
// and broadcasts playback:sync with the next video's ID, ActionPlay, position 0.
func TestHostQueueSkipAdvancesToNextVideo(t *testing.T) {
	ticketStore := auth.NewTicketStore()
	env := newTestHubEnv(t, WithClock(fixedTestClock()), WithTicketStore(ticketStore))
	host := dialHubClient(t, env)
	const roomID = "room-skip-advance"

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

	// Add three queued items.
	addItem := func(videoID string) {
		writeHubMessage(t, host.conn, map[string]any{
			"type":    TypeQueueAdd,
			"videoId": videoID,
		})
		var qs QueueStateMessage
		if msgType := readHubMessage(t, host.conn, &qs); msgType != TypeQueueState {
			t.Fatalf("queue:add type = %q, want %q", msgType, TypeQueueState)
		}
		found := false
		for _, item := range qs.Items {
			if item.VideoID == videoID && item.Status == QueueStatusQueued {
				found = true
				break
			}
		}
		if !found {
			t.Fatalf("queued item %q not found in %+v", videoID, qs.Items)
		}
	}
	addItem("dQw4w9WgXcQ")
	addItem("oHg5SJYRHA0")
	addItem("j5-YBxxgBjQ")

	// Load the first video via playback:control so an item is playing.
	writeHubMessage(t, host.conn, map[string]any{
		"type":     TypePlaybackControl,
		"action":   ActionPlay,
		"position": 0,
		"videoId":  "dQw4w9WgXcQ",
	})
	var sync PlaybackSyncMessage
	if msgType := readHubMessage(t, host.conn, &sync); msgType != TypePlaybackSync || sync.VideoID != "dQw4w9WgXcQ" {
		t.Fatalf("initial playback:sync = type %q videoId %q, want videoId dQw4w9WgXcQ", msgType, sync.VideoID)
	}

	// Skip: advance past item1 (dQw4w9WgXcQ) to item2 (oHg5SJYRHA0).
	writeHubMessage(t, host.conn, map[string]any{
		"type": TypeQueueSkip,
	})
	if msgType := readHubMessage(t, host.conn, &sync); msgType != TypePlaybackSync {
		t.Fatalf("skip playback:sync type = %q, want %q", msgType, TypePlaybackSync)
	}
	if sync.VideoID != "oHg5SJYRHA0" {
		t.Fatalf("skip playback:sync videoId = %q, want oHg5SJYRHA0 (next queued item)", sync.VideoID)
	}
	if sync.Action != ActionPlay {
		t.Fatalf("skip playback:sync action = %q, want %q", sync.Action, ActionPlay)
	}
	if sync.Position != 0 {
		t.Fatalf("skip playback:sync position = %v, want 0", sync.Position)
	}
	if sync.StartAtServerTs == 0 {
		t.Fatal("skip playback:sync startAtServerTs is zero, want a fresh timestamp")
	}

	// Queue state should reflect item1 played, item2 playing, item3 queued.
	var hostQueue QueueStateMessage
	if msgType := readHubMessage(t, host.conn, &hostQueue); msgType != TypeQueueState {
		t.Fatalf("skip queue:state type = %q, want %q", msgType, TypeQueueState)
	}
	statuses := map[string]string{}
	for _, item := range hostQueue.Items {
		statuses[item.VideoID] = item.Status
	}
	if statuses["dQw4w9WgXcQ"] != QueueStatusPlayed {
		t.Fatalf("item1 status = %q, want %q", statuses["dQw4w9WgXcQ"], QueueStatusPlayed)
	}
	if statuses["oHg5SJYRHA0"] != QueueStatusPlaying {
		t.Fatalf("item2 status = %q, want %q", statuses["oHg5SJYRHA0"], QueueStatusPlaying)
	}
	if statuses["j5-YBxxgBjQ"] != QueueStatusQueued {
		t.Fatalf("item3 status = %q, want %q", statuses["j5-YBxxgBjQ"], QueueStatusQueued)
	}

	// Skip again: item2 -> item3.
	writeHubMessage(t, host.conn, map[string]any{
		"type": TypeQueueSkip,
	})
	if msgType := readHubMessage(t, host.conn, &sync); msgType != TypePlaybackSync || sync.VideoID != "j5-YBxxgBjQ" {
		t.Fatalf("second skip playback:sync videoId = %q, want j5-YBxxgBjQ", sync.VideoID)
	}
	if sync.Action != ActionPlay || sync.Position != 0 {
		t.Fatalf("second skip action=%q position=%v, want play/0", sync.Action, sync.Position)
	}

	// Queue: item1 played, item2 played, item3 playing.
	if msgType := readHubMessage(t, host.conn, &hostQueue); msgType != TypeQueueState {
		t.Fatalf("second skip queue:state type = %q, want %q", msgType, TypeQueueState)
	}
	statuses = map[string]string{}
	for _, item := range hostQueue.Items {
		statuses[item.VideoID] = item.Status
	}
	if statuses["dQw4w9WgXcQ"] != QueueStatusPlayed {
		t.Fatalf("item1 status = %q, want %q", statuses["dQw4w9WgXcQ"], QueueStatusPlayed)
	}
	if statuses["oHg5SJYRHA0"] != QueueStatusPlayed {
		t.Fatalf("item2 status = %q, want %q", statuses["oHg5SJYRHA0"], QueueStatusPlayed)
	}
	if statuses["j5-YBxxgBjQ"] != QueueStatusPlaying {
		t.Fatalf("item3 status = %q, want %q", statuses["j5-YBxxgBjQ"], QueueStatusPlaying)
	}

	// Skip again: no more queued items, nothing advances. A queue:state is
	// still broadcast (no changes) but no playback:sync.
	writeHubMessage(t, host.conn, map[string]any{
		"type": TypeQueueSkip,
	})
	if msgType := readHubMessage(t, host.conn, &hostQueue); msgType != TypeQueueState {
		t.Fatalf("final skip queue:state type = %q, want %q", msgType, TypeQueueState)
	}
	// Confirm no playback:sync follows (nothing to advance to).
	ctx, cancel := context.WithTimeout(context.Background(), 100*time.Millisecond)
	defer cancel()
	_, _, err = host.conn.Read(ctx)
	if err == nil {
		t.Fatal("expected no playback:sync after skip with empty queue, got one")
	}
}

// TestQueueRejectsInvalidVideoID verifies that queue:add rejects invalid
// YouTube IDs.
func TestQueueRejectsInvalidVideoID(t *testing.T) {
	ticketStore := auth.NewTicketStore()
	env := newTestHubEnv(t, WithClock(fixedTestClock()), WithTicketStore(ticketStore))
	host := dialHubClient(t, env)
	const roomID = "room-invalid-video"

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
		t.Fatalf("host auth response type = %q, authenticated=%v, want %q/authenticated", msgType, ready.Authenticated, TypeSessionReady)
	}

	for _, invalidVideoID := range []string{
		"short",
		"https://youtu.be/dQw4w9WgXcQ",
		"dQw4w9WgXcQ!",
		"dQw4w9WgXcQQ",
		"",
	} {
		writeHubMessage(t, host.conn, map[string]any{
			"type":    TypeQueueAdd,
			"videoId": invalidVideoID,
		})
		var errMsg ErrorMessage
		msgType := readHubMessage(t, host.conn, &errMsg)
		if msgType != TypeError || errMsg.Code != "invalid_video_id" {
			t.Fatalf("invalid videoId %q: response type=%q code=%q, want error/invalid_video_id", invalidVideoID, msgType, errMsg.Code)
		}
	}
}

// TestQueueEnforcesMaxSize verifies that the queue rejects items beyond
// MaxQueueItems to prevent memory exhaustion.
func TestQueueEnforcesMaxSize(t *testing.T) {
	ticketStore := auth.NewTicketStore()
	env := newTestHubEnv(t, WithClock(fixedTestClock()), WithTicketStore(ticketStore))
	host := dialHubClient(t, env)
	const roomID = "room-full-queue"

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
		t.Fatalf("host auth response type = %q, authenticated=%v, want %q/authenticated", msgType, ready.Authenticated, TypeSessionReady)
	}

	for i := 0; i < MaxQueueItems; i++ {
		videoID := strings.Repeat("a", 10) + string(rune('0'+i%10))
		writeHubMessage(t, host.conn, map[string]any{
			"type":    TypeQueueAdd,
			"videoId": videoID,
		})
		var queueState QueueStateMessage
		msgType := readHubMessage(t, host.conn, &queueState)
		if msgType != TypeQueueState {
			t.Fatalf("queue:add #%d broadcast type = %q, want %q", i, msgType, TypeQueueState)
		}
		if len(queueState.Items) != i+1 {
			t.Fatalf("queue items after add #%d = %d, want %d", i, len(queueState.Items), i+1)
		}
	}

	writeHubMessage(t, host.conn, map[string]any{
		"type":    TypeQueueAdd,
		"videoId": "zzzzzzzzzzz",
	})
	var errMsg ErrorMessage
	msgType := readHubMessage(t, host.conn, &errMsg)
	if msgType != TypeError || errMsg.Code != "queue_full" {
		t.Fatalf("queue full response type=%q code=%q, want error/queue_full", msgType, errMsg.Code)
	}
}

// TestRateLimiting verifies that exceeding per-client message limits results
// in error:rate_limited.
func TestRateLimiting(t *testing.T) {
	rateLimiter := security.NewRateLimiter(
		security.WithRate(1),
		security.WithBurst(1),
		security.WithSweepInterval(time.Minute),
	)
	env := newTestHubEnv(t, WithClock(fixedTestClock()), WithRateLimiter(rateLimiter))

	client := dialHubClient(t, env)
	t.Logf("got session:ready, sending pings")

	rateLimited := false
	for i := 0; i < 20; i++ {
		writeHubMessage(t, client.conn, map[string]any{
			"type":         TypeTimePing,
			"clientSentAt": int64(i),
		})
		ctx, cancel := context.WithTimeout(context.Background(), 100*time.Millisecond)
		payload, err := readTextContext(ctx, client.conn)
		cancel()
		if err != nil {
			break
		}
		var envelope struct {
			Type string `json:"type"`
			Code string `json:"code,omitempty"`
		}
		if err := json.Unmarshal(payload, &envelope); err != nil {
			continue
		}
		if envelope.Type == TypeErrorRateLimited && envelope.Code == "rate_limited" {
			rateLimited = true
			break
		}
	}
	if !rateLimited {
		t.Fatal("expected error:rate_limited after exceeding burst limit")
	}
}

// TestRateLimiterAllow verifies the RateLimiter unit behavior directly.
func TestRateLimiterAllow(t *testing.T) {
	limiter := security.NewRateLimiter(
		security.WithRate(10),
		security.WithBurst(2),
		security.WithSweepInterval(time.Minute),
	)

	if !limiter.Allow("key-1") {
		t.Fatal("first allow should succeed")
	}
	if !limiter.Allow("key-1") {
		t.Fatal("second allow should succeed (burst)")
	}
	if limiter.Allow("key-1") {
		t.Fatal("third allow should be denied (burst exhausted)")
	}
	if !limiter.Allow("key-2") {
		t.Fatal("different key should be allowed")
	}
	if got := limiter.Len(); got != 2 {
		t.Fatalf("limiter Len = %d, want 2", got)
	}
}

// TestQueueVoteRejectsInvalidDirection verifies that queue:vote with an
// invalid direction is rejected.
func TestQueueVoteRejectsInvalidDirection(t *testing.T) {
	ticketStore := auth.NewTicketStore()
	env := newTestHubEnv(t, WithClock(fixedTestClock()), WithTicketStore(ticketStore))
	host := dialHubClient(t, env)
	listener := dialHubClient(t, env)
	const roomID = "room-vote-invalid"

	listenerTicket, _, err := ticketStore.Mint("listener-user", "listener-user", "https://app.example.com")
	if err != nil {
		t.Fatalf("mint listener ticket: %v", err)
	}

	joinRoom(t, host.conn, roomID)
	joinRoom(t, listener.conn, roomID)
	var hostDrain RoomStateMessage
	msgType := readHubMessage(t, host.conn, &hostDrain)
	if msgType != TypeRoomState {
		t.Fatalf("host drain type = %q, want %q", msgType, TypeRoomState)
	}

	writeHubMessage(t, listener.conn, map[string]any{
		"type":   TypeAuthExchange,
		"ticket": listenerTicket,
	})
	var ready SessionReadyMessage
	if msgType := readHubMessage(t, listener.conn, &ready); msgType != TypeSessionReady || !ready.Authenticated {
		t.Fatalf("listener auth response type = %q, authenticated=%v", msgType, ready.Authenticated)
	}

	writeHubMessage(t, listener.conn, map[string]any{
		"type":    TypeQueueAdd,
		"videoId": "dQw4w9WgXcQ",
	})
	var queueState QueueStateMessage
	if msgType := readHubMessage(t, listener.conn, &queueState); msgType != TypeQueueState || len(queueState.Items) != 1 {
		t.Fatalf("queue:add broadcast type=%q items=%d, want %q/1", msgType, len(queueState.Items), TypeQueueState)
	}
	itemID := queueState.Items[0].ID

	writeHubMessage(t, listener.conn, map[string]any{
		"type":      TypeQueueVote,
		"itemId":    itemID,
		"direction": "sideways",
	})
	var errMsg ErrorMessage
	msgType = readHubMessage(t, listener.conn, &errMsg)
	if msgType != TypeError || errMsg.Code != "invalid_direction" {
		t.Fatalf("invalid direction response type=%q code=%q, want error/invalid_direction", msgType, errMsg.Code)
	}
}
