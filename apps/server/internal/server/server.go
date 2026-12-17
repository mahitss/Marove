// Package server wires the MAROVE HTTP endpoints: /healthz and the
// Origin-protected WebSocket endpoint /ws.
package server

import (
	"errors"
	"io"
	"net/http"

	"github.com/coder/websocket"

	"github.com/mahitss/Marove/apps/server/internal/hub"
	"github.com/mahitss/Marove/apps/server/internal/security"
)

const healthzBody = `{"status":"ok"}` + "\n"

// Server is the HTTP handler for the sync server.
type Server struct {
	policy *security.Policy
	hub    *hub.Hub
	mux    *http.ServeMux
}

// New constructs the sync server handler. A non-nil policy is required so the
// WebSocket endpoint always has strict pre-upgrade Origin middleware and exact
// OriginPatterns defense-in-depth.
func New(policy *security.Policy, h *hub.Hub) (*Server, error) {
	if policy == nil {
		return nil, errors.New("security policy is required")
	}
	if h == nil {
		return nil, errors.New("hub is required")
	}

	s := &Server{policy: policy, hub: h}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", s.handleHealthz)
	mux.Handle("GET /ws", policy.Middleware(http.HandlerFunc(s.handleWS)))
	s.mux = mux
	return s, nil
}

// ServeHTTP dispatches HTTP requests.
func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	s.mux.ServeHTTP(w, r)
}

func (s *Server) handleHealthz(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	// /healthz is public, non-sensitive liveness data. Echo only exact
	// allowlisted origins so the browser web app can read health status
	// without widening the WebSocket origin policy.
	if origins := r.Header.Values("Origin"); len(origins) == 1 && s.policy.IsAllowed(origins[0]) {
		w.Header().Set("Access-Control-Allow-Origin", origins[0])
		w.Header().Add("Vary", "Origin")
	}
	w.WriteHeader(http.StatusOK)
	_, _ = io.WriteString(w, healthzBody)
}

func (s *Server) handleWS(w http.ResponseWriter, r *http.Request) {
	// The strict allowlist middleware has already rejected missing,
	// malformed, and non-matching Origins. OriginPatterns is passed as
	// defense-in-depth, and InsecureSkipVerify remains false.
	conn, err := websocket.Accept(w, r, s.acceptOptions())
	if err != nil {
		// websocket.Accept already wrote the HTTP error response.
		return
	}
	s.hub.Serve(conn)
}

func (s *Server) acceptOptions() *websocket.AcceptOptions {
	return &websocket.AcceptOptions{
		OriginPatterns:     s.policy.OriginPatterns(),
		InsecureSkipVerify: false,
	}
}
