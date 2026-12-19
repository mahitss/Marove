// Package server wires the MAROVE HTTP endpoints: /healthz, the
// Origin-protected WebSocket endpoint /ws, the auth ticket endpoint, and the
// platform-admin API. The WebSocket endpoint remains protected by pre-upgrade
// exact Origin middleware plus exact OriginPatterns defense-in-depth.
package server

import (
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"

	"github.com/coder/websocket"

	"github.com/mahitss/Marove/apps/server/internal/admin"
	"github.com/mahitss/Marove/apps/server/internal/auth"
	"github.com/mahitss/Marove/apps/server/internal/hub"
	"github.com/mahitss/Marove/apps/server/internal/security"
)

const healthzBody = `{"status":"ok"}` + "\n"

// Server is the HTTP handler for the sync server.
type Server struct {
	policy *security.Policy
	hub    *hub.Hub
	auth   *auth.TicketIssuer
	admin  *admin.Handler
	mux    *http.ServeMux
	logger *slog.Logger
}

// New constructs the sync server handler. A non-nil policy is required so the
// WebSocket endpoint always has strict pre-upgrade Origin middleware and exact
// OriginPatterns defense-in-depth. auth and admin may be nil for DB-less
// ephemeral mode; their endpoints return 503 until wired.
func New(policy *security.Policy, h *hub.Hub, logger *slog.Logger, auth *auth.TicketIssuer, admin *admin.Handler) (*Server, error) {
	if policy == nil {
		return nil, errors.New("security policy is required")
	}
	if h == nil {
		return nil, errors.New("hub is required")
	}
	if logger == nil {
		return nil, errors.New("logger is required")
	}

	s := &Server{policy: policy, hub: h, auth: auth, admin: admin, logger: logger}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", s.handleHealthz)
	mux.HandleFunc("OPTIONS /healthz", s.handleHealthzOptions)
	mux.Handle("GET /ws", policy.Middleware(http.HandlerFunc(s.handleWS)))
	if auth != nil {
		mux.Handle("POST /v1/auth/ws-ticket", http.HandlerFunc(auth.ServeHTTP))
	} else {
		mux.HandleFunc("POST /v1/auth/ws-ticket", s.notConfigured)
	}
	if admin != nil {
		admin.Routes(mux)
	} else {
		mux.HandleFunc("/v1/admin/", s.notConfigured)
	}
	s.mux = mux
	return s, nil
}

func (s *Server) notConfigured(w http.ResponseWriter, r *http.Request) {
	writeJSONErr(w, http.StatusNotImplemented, "endpoint not configured")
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

func (s *Server) handleHealthzOptions(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	if origins := r.Header.Values("Origin"); len(origins) == 1 && s.policy.IsAllowed(origins[0]) {
		w.Header().Set("Access-Control-Allow-Origin", origins[0])
		w.Header().Set("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS")
		w.Header().Set("Access-Control-Allow-Headers", "Accept, Cache-Control, Pragma")
		w.Header().Add("Vary", "Origin")
		w.WriteHeader(http.StatusNoContent)
		return
	}
	w.WriteHeader(http.StatusForbidden)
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

func writeJSONErr(w http.ResponseWriter, status int, msg string) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_, _ = fmt.Fprintf(w, `{"error":"%s"}\n`, msg)
}
