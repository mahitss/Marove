// Package security implements MAROVE's origin allowlisting for WebSocket
// handshakes. Origin validation is CSRF protection, not authentication.
package security

import (
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
)

const originDeniedBody = `{"error":"origin_not_allowed"}`

// NormalizeOrigin validates raw as an exact scheme://host[:port] origin and
// returns its canonical lowercase form.
//
// It rejects credentials, paths, queries, fragments, wildcard or glob
// metacharacters, invalid host labels, and invalid ports. In production only
// https origins are permitted. In development, http is permitted only for
// loopback hosts (localhost, 127.0.0.1).
func NormalizeOrigin(raw string, production bool) (string, error) {
	if raw == "" {
		return "", errors.New("origin is empty")
	}
	if strings.TrimSpace(raw) != raw {
		return "", errors.New("origin contains leading or trailing whitespace")
	}
	// path.Match is used by coder/websocket for OriginPatterns, and a browser
	// Origin must never contain wildcard or glob metacharacters. IPv6 bracket
	// literals are intentionally rejected here to keep OriginPatterns literal.
	if strings.ContainsAny(raw, "*?[]\\") {
		return "", errors.New("origin contains wildcard or glob metacharacters")
	}
	if strings.ContainsAny(raw, " \t\r\n#") {
		return "", errors.New("origin contains whitespace or a fragment")
	}

	parsed, err := url.Parse(raw)
	if err != nil {
		return "", fmt.Errorf("origin is not a valid URL: %w", err)
	}
	scheme := strings.ToLower(parsed.Scheme)
	if scheme != "http" && scheme != "https" {
		return "", errors.New("origin scheme must be http or https")
	}
	if parsed.Opaque != "" || parsed.User != nil || parsed.Path != "" || parsed.RawPath != "" ||
		parsed.RawQuery != "" || parsed.ForceQuery || parsed.Fragment != "" {
		return "", errors.New("origin must not contain credentials, a path, query, or fragment")
	}

	host := strings.ToLower(parsed.Host)
	if host == "" {
		return "", errors.New("origin host is empty")
	}
	if strings.ContainsAny(host, "[]") || strings.Count(host, ":") > 1 {
		return "", errors.New("origin host is invalid")
	}

	hostname := host
	port := ""
	if colon := strings.IndexByte(host, ':'); colon >= 0 {
		hostname = host[:colon]
		port = host[colon+1:]
		if port == "" {
			return "", errors.New("origin port is empty")
		}
		portNumber, err := strconv.Atoi(port)
		if err != nil || portNumber < 1 || portNumber > 65535 || strconv.Itoa(portNumber) != port {
			return "", errors.New("origin port is invalid")
		}
	}
	if !validHostname(hostname) {
		return "", errors.New("origin host is invalid")
	}

	switch scheme {
	case "http":
		if production {
			return "", errors.New("http origins are not allowed in production")
		}
		if hostname != "localhost" && hostname != "127.0.0.1" {
			return "", errors.New("http origins are only allowed for localhost in development")
		}
	case "https":
		// Always allowed once host/port syntax is valid.
	}

	if port != "" {
		return scheme + "://" + hostname + ":" + port, nil
	}
	return scheme + "://" + hostname, nil
}

func validHostname(host string) bool {
	if host == "" || len(host) > 253 {
		return false
	}
	labels := strings.Split(host, ".")
	for _, label := range labels {
		if len(label) == 0 || len(label) > 63 {
			return false
		}
		if label[0] == '-' || label[len(label)-1] == '-' {
			return false
		}
		for _, r := range label {
			if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') || r == '-' {
				continue
			}
			return false
		}
	}
	return true
}

// Policy is an exact, pre-validated origin allowlist. It is safe for
// concurrent use after construction.
type Policy struct {
	allowed    []string
	allowedSet map[string]struct{}
}

// NewPolicy builds an exact origin allowlist. It re-validates every origin so
// an unvalidated caller cannot enable wildcard or insecure production origins.
func NewPolicy(production bool, origins []string) (*Policy, error) {
	if len(origins) == 0 {
		return nil, errors.New("allowed origins must not be empty")
	}
	allowed := make([]string, 0, len(origins))
	allowedSet := make(map[string]struct{}, len(origins))
	for _, raw := range origins {
		normalized, err := NormalizeOrigin(raw, production)
		if err != nil {
			return nil, fmt.Errorf("invalid allowed origin %q: %w", raw, err)
		}
		if _, duplicate := allowedSet[normalized]; duplicate {
			return nil, fmt.Errorf("duplicate allowed origin %q", normalized)
		}
		allowedSet[normalized] = struct{}{}
		allowed = append(allowed, normalized)
	}
	return &Policy{allowed: allowed, allowedSet: allowedSet}, nil
}

// AllowedOrigins returns a copy of the canonical exact allowlist.
func (p *Policy) AllowedOrigins() []string {
	if p == nil {
		return nil
	}
	return append([]string(nil), p.allowed...)
}

// OriginPatterns returns the exact scheme-qualified origins to pass to
// websocket.AcceptOptions.OriginPatterns as defense-in-depth.
func (p *Policy) OriginPatterns() []string {
	return p.AllowedOrigins()
}

// IsAllowed reports whether rawOrigin exactly matches a configured origin
// after canonical scheme/host validation. Missing, malformed, wildcard, or
// non-matching origins are denied.
func (p *Policy) IsAllowed(rawOrigin string) bool {
	if p == nil || rawOrigin == "" || strings.TrimSpace(rawOrigin) != rawOrigin {
		return false
	}
	// Production=false only canonicalizes http://localhost so a development
	// policy can match it; production policies never contain such entries.
	normalized, err := NormalizeOrigin(rawOrigin, false)
	if err != nil {
		return false
	}
	_, ok := p.allowedSet[normalized]
	return ok
}

// Middleware rejects requests before the wrapped handler runs (and therefore
// before websocket.Accept) unless exactly one Origin header is present and
// exactly matches the allowlist.
func (p *Policy) Middleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		origins := r.Header.Values("Origin")
		if len(origins) != 1 || !p.IsAllowed(origins[0]) {
			writeOriginDenied(w)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func writeOriginDenied(w http.ResponseWriter) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(http.StatusForbidden)
	_, _ = io.WriteString(w, originDeniedBody)
}
