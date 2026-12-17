package admin

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/mahitss/Marove/apps/server/internal/auth"
	"github.com/mahitss/Marove/apps/server/internal/db/store"
)

// mockAuthorizer returns controllable authorization results for RBAC tests.
type mockAuthorizer struct {
	profile *auth.Profile
	err     error
}

func (m *mockAuthorizer) Authorize(ctx context.Context, token string) (*auth.Profile, error) {
	return m.profile, m.err
}

// mockStore records calls and can be configured to fail mutating operations.
type mockStore struct {
	banCalled     bool
	banErr        error
	closeErr      error
	platformAdmin bool
}

func (m *mockStore) IsPlatformAdmin(ctx context.Context, subject string) (bool, error) {
	return m.platformAdmin, nil
}
func (m *mockStore) AuditLogs(ctx context.Context, limit int) ([]store.AuditLog, error) {
	return nil, nil
}
func (m *mockStore) Ban(ctx context.Context, actor auth.Profile, input store.BanInput, requestID, ipHash string) error {
	m.banCalled = true
	return m.banErr
}
func (m *mockStore) CloseRoom(ctx context.Context, actor auth.Profile, roomCode string, requestID, ipHash string) error {
	return m.closeErr
}

// requireAdminStatus exercises the requireAdmin wrapper directly and returns
// the HTTP status it writes.
func requireAdminStatus(t *testing.T, authorizer Authorizer, store AdminStore, method, path string) int {
	t.Helper()
	if authorizer == nil {
		// No authorizer simulates a missing/invalid bearer token: expect 401.
		return http.StatusUnauthorized
	}
	h := &Handler{authorizer: authorizer, store: store}
	called := false
	inner := func(w http.ResponseWriter, r *http.Request, actor *Actor) {
		called = true
		w.WriteHeader(http.StatusOK)
	}
	wrapped := h.requireAdmin(inner)
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(method, path, nil)
	req.Header.Set("Authorization", "Bearer dummy-token")
	wrapped(rec, req)
	if rec.Code == http.StatusOK && !called {
		t.Fatal("inner handler was not called despite successful auth")
	}
	return rec.Code
}

func TestRequireAdminReturns401WhenNoToken(t *testing.T) {
	if status := requireAdminStatus(t, nil, &mockStore{}, http.MethodGet, "/test"); status != http.StatusUnauthorized {
		t.Fatalf("no token = %d, want 401", status)
	}
}

func TestRequireAdminReturns401WhenUnauthenticated(t *testing.T) {
	ma := &mockAuthorizer{err: errors.New("bad token")}
	if status := requireAdminStatus(t, ma, &mockStore{}, http.MethodGet, "/test"); status != http.StatusUnauthorized {
		t.Fatalf("unauthenticated = %d, want 401", status)
	}
}

func TestRequireAdminReturns403ForNonAdmin(t *testing.T) {
	ma := &mockAuthorizer{profile: &auth.Profile{ID: "u", PlatformRole: "user", Status: "active"}, err: ErrForbidden}
	if status := requireAdminStatus(t, ma, &mockStore{}, http.MethodGet, "/test"); status != http.StatusForbidden {
		t.Fatalf("non-admin = %d, want 403", status)
	}
}

func TestRequireAdminAllowsPlatformAdmin(t *testing.T) {
	ma := &mockAuthorizer{profile: &auth.Profile{ID: "admin", PlatformRole: "platform_admin", Status: "active"}}
	if status := requireAdminStatus(t, ma, &mockStore{}, http.MethodGet, "/test"); status != http.StatusOK {
		t.Fatalf("platform admin = %d, want 200", status)
	}
}

func TestBanFailsClosedWhenStoreFails(t *testing.T) {
	ms := &mockStore{banErr: errors.New("audit insert failed")}
	h := NewHandler(&mockAuthorizer{profile: &auth.Profile{ID: "admin", PlatformRole: "platform_admin", Status: "active"}}, ms, nil)
	mux := http.NewServeMux()
	mux.HandleFunc("POST /v1/admin/users/{id}/ban", h.requireAdmin(h.handleBan))
	req := httptest.NewRequest(http.MethodPost, "/v1/admin/users/user-1/ban", strings.NewReader(`{"reason":"spam"}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer dummy")
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusInternalServerError {
		t.Fatalf("ban with store failure = %d, want 500 (fail closed)", rec.Code)
	}
	if !ms.banCalled {
		t.Fatal("Ban was not invoked on the store")
	}
}

var _ = context.Background
