package security

import (
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
)

func TestNormalizeOriginValid(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name       string
		raw        string
		production bool
		want       string
	}{
		{
			name:       "production https lowercases host",
			raw:        "https://App.Example.COM",
			production: true,
			want:       "https://app.example.com",
		},
		{
			name:       "production https explicit port",
			raw:        "https://app.example.com:8443",
			production: true,
			want:       "https://app.example.com:8443",
		},
		{
			name:       "production https explicit default port preserved",
			raw:        "https://app.example.com:443",
			production: true,
			want:       "https://app.example.com:443",
		},
		{
			name:       "production https ipv4",
			raw:        "https://127.0.0.1:8443",
			production: true,
			want:       "https://127.0.0.1:8443",
		},
		{
			name:       "development http localhost",
			raw:        "http://localhost:3000",
			production: false,
			want:       "http://localhost:3000",
		},
		{
			name:       "development http loopback ipv4",
			raw:        "http://127.0.0.1:3000",
			production: false,
			want:       "http://127.0.0.1:3000",
		},
		{
			name:       "development https allowed",
			raw:        "https://app.example.com",
			production: false,
			want:       "https://app.example.com",
		},
		{
			name:       "hyphenated hostname",
			raw:        "https://my-app.example.com",
			production: true,
			want:       "https://my-app.example.com",
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			got, err := NormalizeOrigin(tc.raw, tc.production)
			if err != nil {
				t.Fatalf("NormalizeOrigin(%q, %v) returned error: %v", tc.raw, tc.production, err)
			}
			if got != tc.want {
				t.Fatalf("NormalizeOrigin(%q, %v) = %q, want %q", tc.raw, tc.production, got, tc.want)
			}
		})
	}
}

func TestNormalizeOriginRejectsInvalid(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name       string
		raw        string
		production bool
	}{
		{name: "empty", raw: "", production: false},
		{name: "whitespace only", raw: "   ", production: false},
		{name: "leading whitespace", raw: " https://app.example.com", production: true},
		{name: "trailing whitespace", raw: "https://app.example.com ", production: true},
		{name: "wildcard star", raw: "*", production: false},
		{name: "wildcard subdomain", raw: "https://*.example.com", production: true},
		{name: "wildcard path", raw: "https://app.example.com/*", production: true},
		{name: "glob question mark", raw: "https://app?.example.com", production: true},
		{name: "glob brackets", raw: "https://app[0].example.com", production: true},
		{name: "backslash", raw: `https://app.example.com\evil`, production: true},
		{name: "credentials userinfo", raw: "https://user:pass@app.example.com", production: true},
		{name: "username only", raw: "https://user@app.example.com", production: true},
		{name: "path", raw: "https://app.example.com/room", production: true},
		{name: "trailing slash", raw: "https://app.example.com/", production: true},
		{name: "query", raw: "https://app.example.com?x=1", production: true},
		{name: "empty query", raw: "https://app.example.com?", production: true},
		{name: "fragment", raw: "https://app.example.com#frag", production: true},
		{name: "empty fragment", raw: "https://app.example.com#", production: true},
		{name: "unsupported scheme ftp", raw: "ftp://app.example.com", production: false},
		{name: "unsupported scheme ws", raw: "ws://app.example.com", production: false},
		{name: "javascript scheme", raw: "javascript:alert(1)", production: false},
		{name: "missing host", raw: "https://", production: true},
		{name: "empty port", raw: "https://app.example.com:", production: true},
		{name: "port zero", raw: "https://app.example.com:0", production: true},
		{name: "port above max", raw: "https://app.example.com:65536", production: true},
		{name: "port negative", raw: "https://app.example.com:-1", production: true},
		{name: "port non-numeric", raw: "https://app.example.com:abc", production: true},
		{name: "port leading zero", raw: "https://app.example.com:0443", production: true},
		{name: "multiple ports", raw: "https://app.example.com:443:8443", production: true},
		{name: "ipv6 bracketed", raw: "https://[::1]:8443", production: true},
		{name: "leading hyphen host", raw: "https://-bad.example.com", production: true},
		{name: "trailing hyphen host", raw: "https://bad-.example.com", production: true},
		{name: "empty host label", raw: "https://bad..example.com", production: true},
		{name: "trailing dot host", raw: "https://example.com.", production: true},
		{name: "underscore host", raw: "https://bad_host.example.com", production: true},
		{name: "http remote in development", raw: "http://app.example.com", production: false},
		{name: "http localhost lookalike in development", raw: "http://localhost.evil.example:3000", production: false},
		{name: "http loopback lookalike in development", raw: "http://127.0.0.1.evil.example:3000", production: false},
		{name: "http private ip in development", raw: "http://192.168.1.10:3000", production: false},
		{name: "http localhost in production", raw: "http://localhost:3000", production: true},
		{name: "http loopback in production", raw: "http://127.0.0.1:3000", production: true},
		{name: "http remote in production", raw: "http://app.example.com", production: true},
		{name: "missing scheme", raw: "app.example.com", production: true},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			got, err := NormalizeOrigin(tc.raw, tc.production)
			if err == nil {
				t.Fatalf("NormalizeOrigin(%q, %v) = %q, want error", tc.raw, tc.production, got)
			}
			if got != "" {
				t.Fatalf("NormalizeOrigin(%q, %v) returned %q alongside error", tc.raw, tc.production, got)
			}
		})
	}
}

func TestNewPolicyValidation(t *testing.T) {
	t.Parallel()

	t.Run("canonicalizes and preserves order", func(t *testing.T) {
		t.Parallel()
		policy, err := NewPolicy(false, []string{"HTTP://LOCALHOST:3000", "https://App.Example.com"})
		if err != nil {
			t.Fatalf("NewPolicy returned error: %v", err)
		}
		want := []string{"http://localhost:3000", "https://app.example.com"}
		if got := policy.AllowedOrigins(); !slices.Equal(got, want) {
			t.Fatalf("AllowedOrigins() = %v, want %v", got, want)
		}
		if got := policy.OriginPatterns(); !slices.Equal(got, want) {
			t.Fatalf("OriginPatterns() = %v, want %v", got, want)
		}
	})

	rejected := []struct {
		name       string
		production bool
		origins    []string
	}{
		{name: "nil slice", production: false, origins: nil},
		{name: "empty slice", production: false, origins: []string{}},
		{name: "star wildcard", production: false, origins: []string{"*"}},
		{name: "subdomain wildcard", production: true, origins: []string{"https://*.example.com"}},
		{name: "path wildcard", production: true, origins: []string{"https://app.example.com/*"}},
		{name: "http in production", production: true, origins: []string{"http://localhost:3000"}},
		{name: "http remote in development", production: false, origins: []string{"http://app.example.com"}},
		{name: "malformed", production: true, origins: []string{"not-an-origin"}},
		{name: "duplicate after normalization", production: true, origins: []string{"https://app.example.com", "HTTPS://APP.EXAMPLE.COM"}},
		{name: "empty entry", production: true, origins: []string{"https://app.example.com", ""}},
	}

	for _, tc := range rejected {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			policy, err := NewPolicy(tc.production, tc.origins)
			if err == nil {
				t.Fatalf("NewPolicy(%v, %v) = %+v, want error", tc.production, tc.origins, policy)
			}
			if policy != nil {
				t.Fatalf("NewPolicy returned non-nil policy alongside error: %+v", policy)
			}
		})
	}
}

func TestPolicyOriginPatternsAreExactDefenseInDepth(t *testing.T) {
	t.Parallel()

	policy, err := NewPolicy(true, []string{"https://app.example.com", "https://player.example.com:8443"})
	if err != nil {
		t.Fatalf("NewPolicy returned error: %v", err)
	}

	patterns := policy.OriginPatterns()
	if len(patterns) != 2 {
		t.Fatalf("OriginPatterns() length = %d, want 2", len(patterns))
	}
	for _, pattern := range patterns {
		if strings.ContainsAny(pattern, "*?[]\\") {
			t.Fatalf("OriginPatterns() contains wildcard/glob pattern %q", pattern)
		}
		if !strings.Contains(pattern, "://") {
			t.Fatalf("OriginPatterns() entry %q is not scheme-qualified", pattern)
		}
	}

	// The returned slices must be defensive copies.
	patterns[0] = "*"
	allowed := policy.AllowedOrigins()
	allowed[0] = "https://evil.example"
	again := policy.OriginPatterns()
	want := []string{"https://app.example.com", "https://player.example.com:8443"}
	if !slices.Equal(again, want) {
		t.Fatalf("OriginPatterns() mutated through returned slice: %v", again)
	}
}

func TestPolicyMiddlewareAllowsExactOrigin(t *testing.T) {
	t.Parallel()

	policy, err := NewPolicy(true, []string{"https://app.example.com", "https://player.example.com:8443"})
	if err != nil {
		t.Fatalf("NewPolicy returned error: %v", err)
	}

	tests := []struct {
		name   string
		origin string
	}{
		{name: "primary origin", origin: "https://app.example.com"},
		{name: "secondary origin with port", origin: "https://player.example.com:8443"},
		{name: "host case canonicalized", origin: "https://APP.Example.com"},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			called := false
			handler := policy.Middleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				called = true
				w.WriteHeader(http.StatusNoContent)
			}))

			req := httptest.NewRequest(http.MethodGet, "http://sync.internal/ws", nil)
			req.Header.Set("Origin", tc.origin)
			rec := httptest.NewRecorder()
			handler.ServeHTTP(rec, req)

			if rec.Code != http.StatusNoContent {
				t.Fatalf("status = %d, want %d; body=%q", rec.Code, http.StatusNoContent, rec.Body.String())
			}
			if !called {
				t.Fatal("wrapped handler was not called for allowed origin")
			}
		})
	}
}

func TestPolicyMiddlewareRejectsDisallowedOrigins(t *testing.T) {
	t.Parallel()

	policy, err := NewPolicy(true, []string{"https://app.example.com", "https://player.example.com:8443"})
	if err != nil {
		t.Fatalf("NewPolicy returned error: %v", err)
	}

	tests := []struct {
		name    string
		origins []string // nil means no Origin header at all
	}{
		{name: "missing origin", origins: nil},
		{name: "empty origin", origins: []string{""}},
		{name: "whitespace origin", origins: []string{"   "}},
		{name: "null origin", origins: []string{"null"}},
		{name: "wildcard origin", origins: []string{"*"}},
		{name: "attacker origin", origins: []string{"https://evil.example"}},
		{name: "deceptive suffix", origins: []string{"https://app.example.com.evil.example"}},
		{name: "deceptive suffix no dot", origins: []string{"https://app.example.comevil.example"}},
		{name: "deceptive prefix", origins: []string{"https://evilapp.example.com"}},
		{name: "deceptive subdomain", origins: []string{"https://evil.app.example.com"}},
		{name: "port mismatch", origins: []string{"https://app.example.com:8443"}},
		{name: "explicit default port differs from implicit allowlist", origins: []string{"https://app.example.com:443"}},
		{name: "scheme mismatch http", origins: []string{"http://app.example.com"}},
		{name: "credentialed origin", origins: []string{"https://user@app.example.com"}},
		{name: "path in origin", origins: []string{"https://app.example.com/room"}},
		{name: "query in origin", origins: []string{"https://app.example.com?x=1"}},
		{name: "fragment in origin", origins: []string{"https://app.example.com#frag"}},
		{name: "trailing whitespace", origins: []string{"https://app.example.com "}},
		{name: "duplicate allowed origins", origins: []string{"https://app.example.com", "https://app.example.com"}},
		{name: "allowed plus attacker", origins: []string{"https://app.example.com", "https://evil.example"}},
		{name: "comma separated origins", origins: []string{"https://app.example.com, https://evil.example"}},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			called := false
			handler := policy.Middleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				called = true
				w.WriteHeader(http.StatusNoContent)
			}))

			req := httptest.NewRequest(http.MethodGet, "http://sync.internal/ws", nil)
			if tc.origins != nil {
				req.Header["Origin"] = append([]string(nil), tc.origins...)
			}
			// Host and forwarding headers are attacker-controlled and must not
			// influence the allowlist decision.
			req.Host = "app.example.com"
			req.Header.Set("X-Forwarded-Host", "app.example.com")
			rec := httptest.NewRecorder()
			handler.ServeHTTP(rec, req)

			if rec.Code != http.StatusForbidden {
				t.Fatalf("status = %d, want %d; body=%q", rec.Code, http.StatusForbidden, rec.Body.String())
			}
			if called {
				t.Fatal("wrapped handler was called for disallowed origin")
			}
			if got := rec.Body.String(); got != originDeniedBody {
				t.Fatalf("body = %q, want %q", got, originDeniedBody)
			}
			if got := rec.Header().Get("Content-Type"); got != "application/json; charset=utf-8" {
				t.Fatalf("Content-Type = %q", got)
			}
			if got := rec.Header().Get("Cache-Control"); got != "no-store" {
				t.Fatalf("Cache-Control = %q, want no-store", got)
			}
			if got := rec.Header().Get("X-Content-Type-Options"); got != "nosniff" {
				t.Fatalf("X-Content-Type-Options = %q, want nosniff", got)
			}
		})
	}
}

func TestPolicyIsAllowed(t *testing.T) {
	t.Parallel()

	policy, err := NewPolicy(true, []string{"https://app.example.com"})
	if err != nil {
		t.Fatalf("NewPolicy returned error: %v", err)
	}
	if !policy.IsAllowed("https://app.example.com") {
		t.Fatal("IsAllowed rejected exact allowed origin")
	}
	for _, candidate := range []string{
		"",
		"https://app.example.com.evil.example",
		"https://sub.app.example.com",
		"http://app.example.com",
		"https://app.example.com:443",
	} {
		if policy.IsAllowed(candidate) {
			t.Fatalf("IsAllowed(%q) = true, want false", candidate)
		}
	}

	var nilPolicy *Policy
	if nilPolicy.IsAllowed("https://app.example.com") {
		t.Fatal("nil Policy must deny by default")
	}
	if nilPolicy.AllowedOrigins() != nil || nilPolicy.OriginPatterns() != nil {
		t.Fatal("nil Policy must return nil origin lists")
	}
}
