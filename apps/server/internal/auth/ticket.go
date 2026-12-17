// Package auth provides short-lived single-use opaque WebSocket tickets.
// Tickets are minted over authenticated HTTPS and delivered in the first
// WebSocket auth:exchange frame. They are never placed in URLs or query strings.
package auth

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"sync"
	"time"
)

// ErrTicketInvalid is returned when a WS ticket is missing, used, or expired.
var ErrTicketInvalid = errors.New("invalid or expired ticket")

const (
	// ticketTTL is how long a minted WS ticket remains valid.
	ticketTTL = 30 * time.Second
	// ticketEntropyBytes is the byte length of each ticket secret.
	ticketEntropyBytes = 32
	// maxTickets bounds the in-memory ticket store to prevent unbounded growth.
	maxTickets = 10000
)

// ticketEntry holds a single-use ticket's bound metadata and expiry.
type ticketEntry struct {
	hash      []byte // SHA-256 of the plaintext ticket (never stored plaintext)
	userID    string
	sessionID string
	origin    string
	expiresAt time.Time
	consumed  bool
}

// TicketStore is an in-memory, single-use, TTL-bounded ticket store.
type TicketStore struct {
	mu      sync.Mutex
	tickets map[string]*ticketEntry // key = SHA-256(plaintext ticket)
	order   []string                // insertion order for eviction
}

// NewTicketStore creates a bounded ticket store.
func NewTicketStore() *TicketStore {
	return &TicketStore{
		tickets: make(map[string]*ticketEntry),
	}
}

// Mint generates a cryptographically random opaque ticket bound to the given
// actor and origin. It returns the plaintext ticket (to send to the client)
// and its expiry. The plaintext is never stored or logged.
func (s *TicketStore) Mint(userID, sessionID, origin string) (ticket string, expiresAt time.Time, err error) {
	if userID == "" || origin == "" {
		return "", time.Time{}, errors.New("userID and origin are required")
	}

	secret := make([]byte, ticketEntropyBytes)
	if _, err := rand.Read(secret); err != nil {
		return "", time.Time{}, err
	}
	plaintext := base64.URLEncoding.WithPadding(base64.StdPadding).EncodeToString(secret)
	// Use raw URL-safe encoding without padding for the opaque ticket.
	plaintext = base64.RawURLEncoding.EncodeToString(secret)

	sum := sha256.Sum256([]byte(plaintext))
	hash := sum[:]
	expiresAt = time.Now().Add(ticketTTL)

	s.mu.Lock()
	defer s.mu.Unlock()

	// Evict oldest if at capacity.
	if len(s.tickets) >= maxTickets && len(s.order) > 0 {
		oldest := s.order[0]
		s.order = s.order[1:]
		delete(s.tickets, oldest)
	}

	key := hex.EncodeToString(hash)
	s.tickets[key] = &ticketEntry{
		hash:      hash,
		userID:    userID,
		sessionID: sessionID,
		origin:    origin,
		expiresAt: expiresAt,
	}
	s.order = append(s.order, key)

	return plaintext, expiresAt, nil
}

// Consume validates and single-use consumes a ticket. It returns the bound
// metadata on success. The ticket hash is deleted so it cannot be replayed.
func (s *TicketStore) Consume(ticket string) (userID, sessionID, origin string, err error) {
	if ticket == "" {
		return "", "", "", ErrTicketInvalid
	}

	sum := sha256.Sum256([]byte(ticket))
	key := hex.EncodeToString(sum[:])

	s.mu.Lock()
	defer s.mu.Unlock()

	entry, ok := s.tickets[key]
	if !ok {
		return "", "", "", ErrTicketInvalid
	}
	if entry.consumed {
		return "", "", "", ErrTicketInvalid
	}
	if time.Now().After(entry.expiresAt) {
		return "", "", "", ErrTicketInvalid
	}

	entry.consumed = true
	delete(s.tickets, key)
	return entry.userID, entry.sessionID, entry.origin, nil
}

// Sweep removes expired tickets. Call periodically (e.g. via a background
// ticker) to bound memory usage.
func (s *TicketStore) Sweep() {
	now := time.Now()
	s.mu.Lock()
	defer s.mu.Unlock()

	var kept []string
	for _, key := range s.order {
		entry, ok := s.tickets[key]
		if !ok || entry.consumed || now.After(entry.expiresAt) {
			delete(s.tickets, key)
			continue
		}
		kept = append(kept, key)
	}
	s.order = kept
}

// Len returns the current number of tracked tickets (for tests/observability).
func (s *TicketStore) Len() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.tickets)
}
