// Package admin implements MAROVE's platform-admin API. All endpoints require
// a verified Supabase JWT and an active Platform Admin profile
// (profiles.platform_role = 'platform_admin' AND status = 'active'). Mutating
// actions write to admin_audit_logs atomically with the state change and fail
// closed if the audit insert fails.
package admin

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/mahitss/Marove/apps/server/internal/auth"
	"github.com/mahitss/Marove/apps/server/internal/db/store"
)

// ErrUnauthenticated is surfaced as 401; ErrForbidden as 403.
var (
	ErrUnauthenticated = errors.New("unauthenticated")
	ErrForbidden       = errors.New("forbidden")
)

// Actor is an authenticated, authorized caller.
type Actor struct {
	Profile auth.Profile
}

// Authorizer resolves and authorizes an actor from a JWT.
type Authorizer interface {
	Authorize(ctx context.Context, token string) (*auth.Profile, error)
}

// JWTAuthorizer verifies a Bearer JWT and confirms Platform Admin status.
type JWTAuthorizer struct {
	verifier *auth.Verifier
	store    *store.Store
	logger   *slog.Logger
}

func NewJWTAuthorizer(verifier *auth.Verifier, store *store.Store, logger *slog.Logger) *JWTAuthorizer {
	if logger == nil {
		logger = slog.New(slog.NewTextHandler(io.Discard, nil))
	}
	return &JWTAuthorizer{verifier: verifier, store: store, logger: logger}
}

func (a *JWTAuthorizer) Authorize(ctx context.Context, token string) (*auth.Profile, error) {
	profile, err := a.verifier.VerifyToken(ctx, token)
	if err != nil {
		return nil, ErrUnauthenticated
	}
	if profile.PlatformRole != "platform_admin" {
		return nil, ErrForbidden
	}
	return profile, nil
}

// AdminStore is the subset of store operations used by the admin handler.
// It allows tests to inject a failing audit path for fail-closed verification.
type AdminStore interface {
	IsPlatformAdmin(ctx context.Context, subject string) (bool, error)
	AuditLogs(ctx context.Context, limit int) ([]store.AuditLog, error)
	Ban(ctx context.Context, actor auth.Profile, input store.BanInput, requestID, ipHash string) error
	CloseRoom(ctx context.Context, actor auth.Profile, roomCode string, requestID, ipHash string) error
}

// Handler routes /v1/admin/* endpoints.
type Handler struct {
	authorizer Authorizer
	store      AdminStore
	logger     *slog.Logger
}

func NewHandler(authorizer Authorizer, store AdminStore, logger *slog.Logger) *Handler {
	if logger == nil {
		logger = slog.New(slog.NewTextHandler(io.Discard, nil))
	}
	return &Handler{authorizer: authorizer, store: store, logger: logger}
}

// Routes registers admin endpoints on mux. Each wrapper authenticates the
// Bearer token, enforces Platform Admin, then dispatches.
func (h *Handler) Routes(mux *http.ServeMux) {
	mux.HandleFunc("GET /v1/admin/overview", h.requireAdmin(h.handleOverview))
	mux.HandleFunc("GET /v1/admin/audit-logs", h.requireAdmin(h.handleAuditLogs))
	mux.HandleFunc("POST /v1/admin/users/{id}/ban", h.requireAdmin(h.handleBan))
	mux.HandleFunc("POST /v1/admin/rooms/{code}/close", h.requireAdmin(h.handleCloseRoom))
}

// requireAdmin extracts the Bearer token, authorizes Platform Admin, and
// passes the Actor to the inner handler. Missing/invalid token -> 401;
// non-admin -> 403.
func (h *Handler) requireAdmin(next func(http.ResponseWriter, *http.Request, *Actor)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		token, ok := bearerToken(r)
		if !ok {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthenticated"})
			return
		}
		profile, err := h.authorizer.Authorize(r.Context(), token)
		if err != nil {
			if errors.Is(err, ErrForbidden) {
				writeJSON(w, http.StatusForbidden, map[string]string{"error": "forbidden"})
				return
			}
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthenticated"})
			return
		}
		next(w, r, &Actor{Profile: *profile})
	}
}

func bearerToken(r *http.Request) (string, bool) {
	auth := r.Header.Get("Authorization")
	if auth == "" {
		return "", false
	}
	parts := strings.SplitN(auth, " ", 2)
	if len(parts) != 2 || !strings.EqualFold(parts[0], "Bearer") {
		return "", false
	}
	return parts[1], true
}

func writeJSON(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body)
}

func (h *Handler) handleOverview(w http.ResponseWriter, r *http.Request, actor *Actor) {
	ctx := r.Context()
	adminActive, err := h.store.IsPlatformAdmin(ctx, actor.Profile.ID)
	if err != nil {
		h.logger.Error("admin check failed", "error", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal error"})
		return
	}
	if !adminActive {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "forbidden"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{
		"actor": actor.Profile.ID,
		"role":  actor.Profile.PlatformRole,
		"ts":    time.Now().UTC().Format(time.RFC3339),
	})
}

func (h *Handler) handleAuditLogs(w http.ResponseWriter, r *http.Request, actor *Actor) {
	ctx := r.Context()
	limit := 100
	if v := r.URL.Query().Get("limit"); v != "" {
		if n, err := strconv.Atoi(v); err == nil && n > 0 && n <= 1000 {
			limit = n
		}
	}
	logs, err := h.store.AuditLogs(ctx, limit)
	if err != nil {
		h.logger.Error("audit log read failed", "error", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal error"})
		return
	}
	type logItem struct {
		ID        string `json:"id"`
		AdminID   string `json:"admin_id"`
		Action    string `json:"action"`
		Target    string `json:"target"`
		Outcome   string `json:"outcome"`
		RequestID string `json:"request_id"`
		CreatedAt string `json:"created_at"`
	}
	items := make([]logItem, 0, len(logs))
	for _, l := range logs {
		items = append(items, logItem{
			ID:        l.ID,
			AdminID:   l.AdminID,
			Action:    l.Action,
			Target:    l.TargetType + ":" + l.TargetID.String,
			Outcome:   l.Outcome,
			RequestID: l.RequestID,
			CreatedAt: l.CreatedAt.UTC().Format(time.RFC3339),
		})
	}
	writeJSON(w, http.StatusOK, map[string]any{"logs": items, "count": len(items)})
}

func (h *Handler) handleBan(w http.ResponseWriter, r *http.Request, actor *Actor) {
	ctx := r.Context()
	id := r.PathValue("id")
	if id == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "missing user id"})
		return
	}
	body, err := io.ReadAll(r.Body)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid body"})
		return
	}
	var req struct {
		Reason string `json:"reason"`
	}
	if err := json.Unmarshal(body, &req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid body"})
		return
	}
	reason := strings.TrimSpace(req.Reason)
	if reason == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "reason is required"})
		return
	}
	if len(reason) > 1000 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "reason too long"})
		return
	}

	ipHash := hashIP(clientIP(r))
	input := store.BanInput{
		BannedBy: actor.Profile.ID,
		UserID:   id,
		Reason:   reason,
	}
	if err := h.store.Ban(ctx, actor.Profile, input, "req-ban", ipHash); err != nil {
		h.logger.Error("ban failed", "error", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal error"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{
		"user_id": id,
		"action":  "ban",
		"actor":   actor.Profile.ID,
	})
}

func (h *Handler) handleCloseRoom(w http.ResponseWriter, r *http.Request, actor *Actor) {
	ctx := r.Context()
	code := r.PathValue("code")
	if code == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "missing room code"})
		return
	}
	ipHash := hashIP(clientIP(r))
	if err := h.store.CloseRoom(ctx, actor.Profile, code, "req-room-close", ipHash); err != nil {
		if errors.Is(err, store.ErrRoomNotFound) {
			writeJSON(w, http.StatusNotFound, map[string]string{"error": "room not found"})
			return
		}
		h.logger.Error("room close failed", "error", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal error"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{
		"room_code": code,
		"action":    "close",
		"actor":     actor.Profile.ID,
	})
}

func clientIP(r *http.Request) string {
	ip := r.RemoteAddr
	if xff := r.Header.Get("X-Forwarded-For"); xff != "" {
		ip = strings.TrimSpace(strings.Split(xff, ",")[0])
	}
	return ip
}

func hashIP(ip string) string {
	sum := sha256.Sum256([]byte(ip))
	return hex.EncodeToString(sum[:])
}
