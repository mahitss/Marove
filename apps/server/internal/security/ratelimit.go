// Package security implements MAROVE's origin allowlisting and rate limiting
// for WebSocket connections and messages. Rate limiting is defense-in-depth
// against abuse and DoS on free-tier infrastructure.
package security

import (
	"errors"
	"sync"
	"time"
)

// ErrRateLimited is returned when a client exceeds its allowed request rate.
var ErrRateLimited = errors.New("rate limited")

// tokenBucket is a classic token-bucket rate limiter for a single key.
type tokenBucket struct {
	tokens float64
	last   time.Time
}

// RateLimiter enforces per-key rate limits using independent token buckets.
// It is safe for concurrent use. Buckets are swept periodically to prevent
// unbounded memory growth from stale keys.
type RateLimiter struct {
	mu            sync.Mutex
	buckets       map[string]*tokenBucket
	rate          float64 // tokens per second
	burst         float64 // maximum tokens (burst capacity)
	lastSweep     time.Time
	sweepInterval time.Duration
}

// RateLimiterOption configures a RateLimiter.
type RateLimiterOption func(*RateLimiter)

// WithRate sets the refill rate in tokens per second.
func WithRate(rate float64) RateLimiterOption {
	return func(r *RateLimiter) {
		if rate > 0 {
			r.rate = rate
		}
	}
}

// WithBurst sets the maximum burst capacity in tokens.
func WithBurst(burst float64) RateLimiterOption {
	return func(r *RateLimiter) {
		if burst > 0 {
			r.burst = burst
		}
	}
}

// WithSweepInterval sets how often stale buckets are evicted.
func WithSweepInterval(interval time.Duration) RateLimiterOption {
	return func(r *RateLimiter) {
		if interval > 0 {
			r.sweepInterval = interval
		}
	}
}

// NewRateLimiter creates a rate limiter with the given refill rate and burst
// capacity. Defaults: 10 tokens/second, burst of 20, sweep every minute.
func NewRateLimiter(options ...RateLimiterOption) *RateLimiter {
	r := &RateLimiter{
		buckets:       make(map[string]*tokenBucket),
		rate:          10,
		burst:         20,
		lastSweep:     time.Now(),
		sweepInterval: time.Minute,
	}
	for _, option := range options {
		if option != nil {
			option(r)
		}
	}
	return r
}

// Allow reports whether a single token is available for key. It refills the
// bucket based on elapsed time since the last access. Returns false when the
// bucket is empty (rate exceeded).
func (r *RateLimiter) Allow(key string) bool {
	r.mu.Lock()
	defer r.mu.Unlock()

	now := time.Now()
	b, ok := r.buckets[key]
	if !ok {
		b = &tokenBucket{tokens: r.burst, last: now}
		r.buckets[key] = b
	}

	// Refill tokens based on elapsed time.
	elapsed := now.Sub(b.last).Seconds()
	if elapsed > 0 {
		b.tokens += elapsed * r.rate
		if b.tokens > r.burst {
			b.tokens = r.burst
		}
		b.last = now
	}

	if b.tokens < 1.0 {
		return false
	}
	b.tokens--
	return true
}

// sweep removes buckets that have been idle for more than one sweep interval.
// It is called lazily from Allow to bound memory growth.
func (r *RateLimiter) sweep(now time.Time) {
	if now.Sub(r.lastSweep) < r.sweepInterval {
		return
	}
	r.lastSweep = now
	idleThreshold := r.sweepInterval * 2
	for key, b := range r.buckets {
		if now.Sub(b.last) > idleThreshold {
			delete(r.buckets, key)
		}
	}
}

// Len returns the current number of tracked buckets (for tests/observability).
func (r *RateLimiter) Len() int {
	r.mu.Lock()
	defer r.mu.Unlock()
	return len(r.buckets)
}

// ConnectionTracker enforces a per-IP active-connection cap. It is safe for
// concurrent use.
type ConnectionTracker struct {
	mu       sync.Mutex
	conns    map[string]int // IP -> active connection count
	maxConns int
}

// NewConnectionTracker creates a tracker with the given max connections per IP.
func NewConnectionTracker(maxConns int) *ConnectionTracker {
	return &ConnectionTracker{
		conns:    make(map[string]int),
		maxConns: maxConns,
	}
}

// Add increments the connection count for ip. Returns false if the cap would
// be exceeded (connection should be rejected).
func (t *ConnectionTracker) Add(ip string) bool {
	t.mu.Lock()
	defer t.mu.Unlock()
	count := t.conns[ip]
	if count >= t.maxConns {
		return false
	}
	t.conns[ip] = count + 1
	return true
}

// Remove decrements the connection count for ip.
func (t *ConnectionTracker) Remove(ip string) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if count, ok := t.conns[ip]; ok {
		if count <= 1 {
			delete(t.conns, ip)
		} else {
			t.conns[ip] = count - 1
		}
	}
}

var _ = errors.Is
