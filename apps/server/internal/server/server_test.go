package server

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"

	"github.com/mahitss/Marove/apps/server/internal/hub"
	"github.com/mahitss/Marove/apps/server/internal/security"
)

const (
	allowedOrigin   = "https://app.example.com"
	secondaryOrigin = "https://player.example.com:8443"
)

type testServerEnv struct {
	srv      *Server
	hub      *hub.Hub
	httpSrv  *httptest.Server
	httpBase string
	wsURL    string
}

func newTestServerEnv(t *testing.T, production bool, origins ...string) *testServerEnv {
	t.Helper()

	policy, err := security.NewPolicy(production, origins)
	if err != nil {
		t.Fatalf("security.NewPolicy returned error: %v", err)
	}
	h := hub.New()
	srv, err := New(policy, h, slog.New(slog.NewTextHandler(io.Discard, nil)), nil, nil)
	if err != nil {
		t.Fatalf("New returned error: %v", err)
	}
	httpSrv := httptest.NewServer(srv)
	t.Cleanup(func() {
		h.CloseAll()
		httpSrv.Close()
	})
	return &testServerEnv{
		srv:      srv,
		hub:      h,
		httpSrv:  httpSrv,
		httpBase: httpSrv.URL,
		wsURL:    "ws" + strings.TrimPrefix(httpSrv.URL, "http") + "/ws",
	}
}

func originHeader(values ...string) http.Header {
	header := make(http.Header)
	for _, value := range values {
		header.Add("Origin", value)
	}
	return header
}

func TestHealthzReturnsMinimalJSON(t *testing.T) {
	env := newTestServerEnv(t, false, "http://localhost:3000")

	resp, err := env.httpSrv.Client().Get(env.httpBase + "/healthz")
	if err != nil {
		t.Fatalf("GET /healthz: %v", err)
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatalf("read /healthz body: %v", err)
	}

	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status = %d, want %d; body=%q", resp.StatusCode, http.StatusOK, body)
	}
	if got := string(body); got != "{\"status\":\"ok\"}\n" {
		t.Fatalf("body = %q, want minimal status JSON", got)
	}
	if got := resp.Header.Get("Content-Type"); got != "application/json; charset=utf-8" {
		t.Fatalf("Content-Type = %q", got)
	}
	if got := resp.Header.Get("Cache-Control"); got != "no-store" {
		t.Fatalf("Cache-Control = %q, want no-store", got)
	}
	if got := resp.Header.Get("X-Content-Type-Options"); got != "nosniff" {
		t.Fatalf("X-Content-Type-Options = %q, want nosniff", got)
	}
	if got := resp.Header.Get("X-Powered-By"); got != "" {
		t.Fatalf("X-Powered-By = %q, want empty", got)
	}

	var decoded map[string]any
	if err := json.Unmarshal(body, &decoded); err != nil {
		t.Fatalf("body is not valid JSON: %v", err)
	}
	if len(decoded) != 1 || decoded["status"] != "ok" {
		t.Fatalf("decoded body = %v, want only status=ok", decoded)
	}
	lowerBody := strings.ToLower(string(body))
	for _, leak := range []string{"version", "commit", "go1.", "build"} {
		if strings.Contains(lowerBody, leak) {
			t.Fatalf("/healthz leaks %q: %s", leak, body)
		}
	}
}

func TestHealthzEchoesOnlyAllowlistedOriginsForCORS(t *testing.T) {
	env := newTestServerEnv(t, true, allowedOrigin, secondaryOrigin)

	for _, tc := range []struct {
		name       string
		origin     string
		wantHeader bool
	}{
		{name: "allowed origin", origin: allowedOrigin, wantHeader: true},
		{name: "secondary allowed origin", origin: secondaryOrigin, wantHeader: true},
		{name: "deceptive suffix", origin: allowedOrigin + ".evil.example", wantHeader: false},
		{name: "attacker origin", origin: "https://evil.example", wantHeader: false},
		{name: "no origin", origin: "", wantHeader: false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			req, err := http.NewRequest(http.MethodGet, env.httpBase+"/healthz", nil)
			if err != nil {
				t.Fatalf("build request: %v", err)
			}
			if tc.origin != "" {
				req.Header.Set("Origin", tc.origin)
			}
			resp, err := env.httpSrv.Client().Do(req)
			if err != nil {
				t.Fatalf("GET /healthz: %v", err)
			}
			defer resp.Body.Close()
			if resp.StatusCode != http.StatusOK {
				t.Fatalf("status = %d, want %d", resp.StatusCode, http.StatusOK)
			}

			acao := resp.Header.Get("Access-Control-Allow-Origin")
			if tc.wantHeader {
				if acao != tc.origin {
					t.Fatalf("Access-Control-Allow-Origin = %q, want %q", acao, tc.origin)
				}
				if vary := resp.Header.Get("Vary"); vary != "Origin" {
					t.Fatalf("Vary = %q, want Origin", vary)
				}
			} else if acao != "" {
				t.Fatalf("Access-Control-Allow-Origin = %q, want empty", acao)
			}
		})
	}
}

func TestHealthzOptionsPreflightPolicy(t *testing.T) {
	env := newTestServerEnv(t, true, allowedOrigin)

	for _, tc := range []struct {
		name       string
		origin     string
		wantStatus int
		wantACAO   string
	}{
		{name: "allowed origin", origin: allowedOrigin, wantStatus: http.StatusNoContent, wantACAO: allowedOrigin},
		{name: "disallowed origin", origin: "https://evil.example", wantStatus: http.StatusForbidden, wantACAO: ""},
		{name: "missing origin", origin: "", wantStatus: http.StatusForbidden, wantACAO: ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			req, err := http.NewRequest(http.MethodOptions, env.httpBase+"/healthz", nil)
			if err != nil {
				t.Fatalf("build OPTIONS request: %v", err)
			}
			if tc.origin != "" {
				req.Header.Set("Origin", tc.origin)
				req.Header.Set("Access-Control-Request-Method", "GET")
			}
			resp, err := env.httpSrv.Client().Do(req)
			if err != nil {
				t.Fatalf("OPTIONS /healthz: %v", err)
			}
			defer resp.Body.Close()
			if resp.StatusCode != tc.wantStatus {
				t.Fatalf("status = %d, want %d", resp.StatusCode, tc.wantStatus)
			}
			if got := resp.Header.Get("Access-Control-Allow-Origin"); got != tc.wantACAO {
				t.Fatalf("Access-Control-Allow-Origin = %q, want %q", got, tc.wantACAO)
			}
			if tc.wantACAO != "" {
				if got := resp.Header.Get("Access-Control-Allow-Methods"); !strings.Contains(got, "GET") {
					t.Fatalf("Access-Control-Allow-Methods = %q, want GET", got)
				}
			}
		})
	}
}

func TestHealthzRejectsUnsupportedMethods(t *testing.T) {
	env := newTestServerEnv(t, false, "http://localhost:3000")

	req, err := http.NewRequest(http.MethodPost, env.httpBase+"/healthz", nil)
	if err != nil {
		t.Fatalf("build POST request: %v", err)
	}
	resp, err := env.httpSrv.Client().Do(req)
	if err != nil {
		t.Fatalf("POST /healthz: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusMethodNotAllowed {
		t.Fatalf("status = %d, want %d", resp.StatusCode, http.StatusMethodNotAllowed)
	}
}

func TestNewRequiresPolicyAndHub(t *testing.T) {
	policy, err := security.NewPolicy(true, []string{allowedOrigin})
	if err != nil {
		t.Fatalf("security.NewPolicy returned error: %v", err)
	}
	if srv, err := New(nil, hub.New(), slog.New(slog.NewTextHandler(io.Discard, nil)), nil, nil); err == nil || srv != nil {
		t.Fatalf("New(nil, hub) = %+v, %v; want nil, error", srv, err)
	}
	if srv, err := New(policy, nil, slog.New(slog.NewTextHandler(io.Discard, nil)), nil, nil); err == nil || srv != nil {
		t.Fatalf("New(policy, nil) = %+v, %v; want nil, error", srv, err)
	}
}

func TestAcceptOptionsUseExactOriginPatternsWithoutInsecureSkipVerify(t *testing.T) {
	policy, err := security.NewPolicy(true, []string{allowedOrigin, secondaryOrigin})
	if err != nil {
		t.Fatalf("security.NewPolicy returned error: %v", err)
	}
	srv, err := New(policy, hub.New(), slog.New(slog.NewTextHandler(io.Discard, nil)), nil, nil)
	if err != nil {
		t.Fatalf("New returned error: %v", err)
	}

	opts := srv.acceptOptions()
	if opts.InsecureSkipVerify {
		t.Fatal("AcceptOptions.InsecureSkipVerify must remain false")
	}
	want := []string{allowedOrigin, secondaryOrigin}
	if !slices.Equal(opts.OriginPatterns, want) {
		t.Fatalf("OriginPatterns = %v, want exact allowlist %v", opts.OriginPatterns, want)
	}
	for _, pattern := range opts.OriginPatterns {
		if strings.ContainsAny(pattern, "*?[]\\") {
			t.Fatalf("OriginPatterns contains wildcard/glob pattern %q", pattern)
		}
		if !strings.Contains(pattern, "://") {
			t.Fatalf("OriginPatterns entry %q is not scheme-qualified", pattern)
		}
	}

	// Mutating the returned slice must not affect future Accept options.
	opts.OriginPatterns[0] = "*"
	if got := srv.acceptOptions().OriginPatterns; !slices.Equal(got, want) {
		t.Fatalf("OriginPatterns mutated through returned slice: %v", got)
	}
}

func TestWebSocketRejectsDisallowedOriginsBeforeUpgrade(t *testing.T) {
	env := newTestServerEnv(t, true, allowedOrigin, secondaryOrigin)
	parsedHTTP, err := url.Parse(env.httpBase)
	if err != nil {
		t.Fatalf("parse test server URL: %v", err)
	}

	tests := []struct {
		name    string
		headers http.Header
	}{
		{name: "missing origin", headers: originHeader()},
		{name: "empty origin", headers: originHeader("")},
		{name: "attacker origin", headers: originHeader("https://evil.example")},
		{name: "deceptive suffix", headers: originHeader("https://app.example.com.evil.example")},
		{name: "deceptive suffix no dot", headers: originHeader("https://app.example.comevil.example")},
		{name: "deceptive prefix", headers: originHeader("https://evilapp.example.com")},
		{name: "deceptive subdomain", headers: originHeader("https://evil.app.example.com")},
		{name: "port mismatch", headers: originHeader("https://app.example.com:8443")},
		{name: "explicit default port differs", headers: originHeader("https://app.example.com:443")},
		{name: "scheme mismatch", headers: originHeader("http://app.example.com")},
		{name: "credentialed origin", headers: originHeader("https://user:pass@app.example.com")},
		{name: "path in origin", headers: originHeader("https://app.example.com/ws")},
		{name: "query in origin", headers: originHeader("https://app.example.com?x=1")},
		{name: "fragment in origin", headers: originHeader("https://app.example.com#frag")},
		{name: "null origin", headers: originHeader("null")},
		{name: "wildcard origin", headers: originHeader("*")},
		{name: "duplicate allowed origin headers", headers: originHeader(allowedOrigin, allowedOrigin)},
		{name: "allowed plus attacker origin", headers: originHeader(allowedOrigin, "https://evil.example")},
		{
			name: "forwarded host spoof ignored",
			headers: func() http.Header {
				header := originHeader("https://evil.example")
				header.Set("X-Forwarded-Host", "app.example.com")
				header.Set("X-Forwarded-Proto", "https")
				return header
			}(),
		},
		{
			// coder/websocket automatically allows Origin == request Host.
			// The pre-upgrade middleware must reject it because it is not in
			// the explicit allowlist.
			name:    "same host origin not in allowlist",
			headers: originHeader("http://" + parsedHTTP.Host),
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()

			conn, resp, err := websocket.Dial(ctx, env.wsURL, &websocket.DialOptions{HTTPHeader: tc.headers})
			if err == nil {
				_ = conn.CloseNow()
				t.Fatal("WebSocket dial succeeded for disallowed origin")
			}
			if resp == nil {
				t.Fatalf("expected HTTP denial response, got nil response (err=%v)", err)
			}
			defer resp.Body.Close()
			body, readErr := io.ReadAll(resp.Body)
			if readErr != nil {
				t.Fatalf("read denial body: %v", readErr)
			}

			if resp.StatusCode != http.StatusForbidden {
				t.Fatalf("status = %d, want %d; body=%q", resp.StatusCode, http.StatusForbidden, body)
			}
			if got := string(body); got != `{"error":"origin_not_allowed"}` {
				t.Fatalf("body = %q, want origin_not_allowed JSON", got)
			}
			if got := resp.Header.Get("Content-Type"); got != "application/json; charset=utf-8" {
				t.Fatalf("Content-Type = %q", got)
			}
			if got := resp.Header.Get("Cache-Control"); got != "no-store" {
				t.Fatalf("Cache-Control = %q, want no-store", got)
			}
			if got := resp.Header.Get("X-Content-Type-Options"); got != "nosniff" {
				t.Fatalf("X-Content-Type-Options = %q, want nosniff", got)
			}
			if got := resp.Header.Get("Upgrade"); got != "" {
				t.Fatalf("denied response included Upgrade header %q; request may have upgraded", got)
			}
			if got := resp.Header.Get("Sec-WebSocket-Accept"); got != "" {
				t.Fatalf("denied response included Sec-WebSocket-Accept %q; request upgraded", got)
			}
		})
	}
}

func TestPlainHTTPRequestToWSRejectedByOriginMiddleware(t *testing.T) {
	env := newTestServerEnv(t, true, allowedOrigin)

	req, err := http.NewRequest(http.MethodGet, env.httpBase+"/ws", nil)
	if err != nil {
		t.Fatalf("build request: %v", err)
	}
	req.Header.Set("Origin", "https://evil.example")
	resp, err := env.httpSrv.Client().Do(req)
	if err != nil {
		t.Fatalf("GET /ws: %v", err)
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatalf("read /ws body: %v", err)
	}

	// A 403 from our origin middleware proves it runs before websocket.Accept
	// (which would instead reject the missing upgrade headers with 400).
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("status = %d, want %d; body=%q", resp.StatusCode, http.StatusForbidden, body)
	}
	if got := string(body); got != `{"error":"origin_not_allowed"}` {
		t.Fatalf("body = %q, want origin_not_allowed JSON", got)
	}
}

func TestWebSocketAcceptsExactAllowedOrigin(t *testing.T) {
	env := newTestServerEnv(t, true, allowedOrigin, secondaryOrigin)

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	conn, resp, err := websocket.Dial(ctx, env.wsURL, &websocket.DialOptions{
		HTTPHeader: originHeader(allowedOrigin),
	})
	if err != nil {
		if resp != nil && resp.Body != nil {
			body, _ := io.ReadAll(resp.Body)
			t.Fatalf("dial with exact allowed origin failed: %v (status=%d body=%q)", err, resp.StatusCode, body)
		}
		t.Fatalf("dial with exact allowed origin failed: %v", err)
	}
	defer conn.CloseNow()
	if resp == nil || resp.StatusCode != http.StatusSwitchingProtocols {
		t.Fatalf("dial response = %+v, want status 101", resp)
	}

	readCtx, readCancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer readCancel()
	msgType, payload, err := conn.Read(readCtx)
	if err != nil {
		t.Fatalf("read session ready: %v", err)
	}
	if msgType != websocket.MessageText {
		t.Fatalf("message type = %v, want text", msgType)
	}
	var ready hub.SessionReadyMessage
	if err := json.Unmarshal(payload, &ready); err != nil {
		t.Fatalf("decode session ready: %v", err)
	}
	if ready.Type != hub.TypeSessionReady || ready.ClientID == "" {
		t.Fatalf("session ready = %+v, want type session:ready with clientId", ready)
	}

	writeCtx, writeCancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer writeCancel()
	joinPayload, err := json.Marshal(map[string]any{
		"type":   hub.TypeRoomJoin,
		"roomId": "room-allowed-origin",
	})
	if err != nil {
		t.Fatalf("marshal room join: %v", err)
	}
	if err := conn.Write(writeCtx, websocket.MessageText, joinPayload); err != nil {
		t.Fatalf("write room join: %v", err)
	}

	msgType, payload, err = conn.Read(readCtx)
	if err != nil {
		t.Fatalf("read room state: %v", err)
	}
	if msgType != websocket.MessageText {
		t.Fatalf("room state message type = %v, want text", msgType)
	}
	var state hub.RoomStateMessage
	if err := json.Unmarshal(payload, &state); err != nil {
		t.Fatalf("decode room state: %v", err)
	}
	if state.Type != hub.TypeRoomState || state.HostID != ready.ClientID || state.Revision != 1 {
		t.Fatalf("room state = %+v, want initial room:state hosted by %q at revision 1", state, ready.ClientID)
	}
}
