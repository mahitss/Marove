package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"os"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"

	"github.com/mahitss/Marove/apps/server/internal/hub"
)

func discardLogger() *slog.Logger {
	return slog.New(slog.NewTextHandler(io.Discard, nil))
}

func unsetEnvForTest(t *testing.T, key string) {
	t.Helper()
	oldValue, existed := os.LookupEnv(key)
	if err := os.Unsetenv(key); err != nil {
		t.Fatalf("unset %s: %v", key, err)
	}
	t.Cleanup(func() {
		if existed {
			_ = os.Setenv(key, oldValue)
			return
		}
		_ = os.Unsetenv(key)
	})
}

func TestRunFailsClosedOnInvalidConfig(t *testing.T) {
	tests := []struct {
		name         string
		appEnv       string
		port         string
		origins      string
		unsetOrigins bool
	}{
		{
			name:         "missing ALLOWED_ORIGINS",
			appEnv:       "production",
			port:         "8080",
			unsetOrigins: true,
		},
		{
			name:    "empty ALLOWED_ORIGINS",
			appEnv:  "production",
			port:    "8080",
			origins: "",
		},
		{
			name:    "wildcard ALLOWED_ORIGINS",
			appEnv:  "production",
			port:    "8080",
			origins: "https://*.example.com",
		},
		{
			name:    "single wildcard ALLOWED_ORIGINS",
			appEnv:  "production",
			port:    "8080",
			origins: "*",
		},
		{
			name:    "malformed ALLOWED_ORIGINS",
			appEnv:  "production",
			port:    "8080",
			origins: "https://app.example.com/path",
		},
		{
			name:    "http origin in production",
			appEnv:  "production",
			port:    "8080",
			origins: "http://localhost:3000",
		},
		{
			name:    "remote http origin in development",
			appEnv:  "development",
			port:    "8080",
			origins: "http://app.example.com",
		},
		{
			name:    "invalid APP_ENV",
			appEnv:  "staging",
			port:    "8080",
			origins: "https://app.example.com",
		},
		{
			name:    "invalid PORT",
			appEnv:  "production",
			port:    "70000",
			origins: "https://app.example.com",
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv("APP_ENV", tc.appEnv)
			t.Setenv("PORT", tc.port)
			if tc.unsetOrigins {
				unsetEnvForTest(t, "ALLOWED_ORIGINS")
			} else {
				t.Setenv("ALLOWED_ORIGINS", tc.origins)
			}

			err := run(context.Background(), discardLogger())
			if err == nil {
				t.Fatal("run succeeded with invalid configuration, want fail-closed error")
			}
			if !strings.Contains(err.Error(), "invalid configuration") {
				t.Fatalf("run error = %v, want invalid configuration error", err)
			}
		})
	}
}

func TestRunRejectsNilContextOrLogger(t *testing.T) {
	if err := run(nil, discardLogger()); err == nil {
		t.Fatal("run(nil, logger) succeeded, want error")
	}
	if err := run(context.Background(), nil); err == nil {
		t.Fatal("run(ctx, nil) succeeded, want error")
	}
}

func TestRunServesAndShutsDownGracefully(t *testing.T) {
	probe, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("reserve free port: %v", err)
	}
	port := probe.Addr().(*net.TCPAddr).Port
	if err := probe.Close(); err != nil {
		t.Fatalf("release probe listener: %v", err)
	}

	t.Setenv("APP_ENV", "development")
	t.Setenv("PORT", strconv.Itoa(port))
	t.Setenv("ALLOWED_ORIGINS", "http://localhost:3000")

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	runDone := make(chan error, 1)
	go func() {
		runDone <- run(ctx, discardLogger())
	}()

	baseURL := fmt.Sprintf("http://127.0.0.1:%d", port)
	client := &http.Client{Timeout: 500 * time.Millisecond}
	deadline := time.Now().Add(5 * time.Second)
	var healthBody string
	var lastHealthErr error
	for {
		resp, reqErr := client.Get(baseURL + "/healthz")
		if reqErr == nil {
			body, readErr := io.ReadAll(resp.Body)
			_ = resp.Body.Close()
			if readErr == nil && resp.StatusCode == http.StatusOK {
				healthBody = string(body)
				break
			}
			lastHealthErr = readErr
		} else {
			lastHealthErr = reqErr
		}
		select {
		case runErr := <-runDone:
			t.Fatalf("run exited before becoming healthy: %v", runErr)
		default:
		}
		if time.Now().After(deadline) {
			t.Fatalf("server did not become healthy before deadline: %v", lastHealthErr)
		}
		time.Sleep(20 * time.Millisecond)
	}
	if healthBody != "{\"status\":\"ok\"}\n" {
		t.Fatalf("healthz body = %q, want minimal status JSON", healthBody)
	}

	wsURL := fmt.Sprintf("ws://127.0.0.1:%d/ws", port)
	dialCtx, dialCancel := context.WithTimeout(context.Background(), 5*time.Second)
	conn, resp, err := websocket.Dial(dialCtx, wsURL, &websocket.DialOptions{
		HTTPHeader: http.Header{"Origin": []string{"http://localhost:3000"}},
	})
	dialCancel()
	if err != nil {
		if resp != nil && resp.Body != nil {
			_ = resp.Body.Close()
		}
		t.Fatalf("dial /ws: %v", err)
	}
	defer conn.CloseNow()

	readCtx, readCancel := context.WithTimeout(context.Background(), 5*time.Second)
	msgType, payload, err := conn.Read(readCtx)
	readCancel()
	if err != nil {
		t.Fatalf("read session:ready: %v", err)
	}
	if msgType != websocket.MessageText {
		t.Fatalf("session:ready message type = %v, want text", msgType)
	}
	var ready hub.SessionReadyMessage
	if err := json.Unmarshal(payload, &ready); err != nil {
		t.Fatalf("decode session:ready: %v", err)
	}
	if ready.Type != hub.TypeSessionReady || ready.ClientID == "" {
		t.Fatalf("session:ready = %+v, want type with clientId", ready)
	}

	// Canceling this context is the same shutdown path wired to SIGINT/SIGTERM
	// in main.
	cancel()
	select {
	case runErr := <-runDone:
		if runErr != nil {
			t.Fatalf("run returned error during graceful shutdown: %v", runErr)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("run did not complete bounded graceful shutdown")
	}

	readCtx, readCancel = context.WithTimeout(context.Background(), 2*time.Second)
	_, _, err = conn.Read(readCtx)
	readCancel()
	if err == nil {
		t.Fatal("active WebSocket remained open after graceful shutdown")
	}
}
