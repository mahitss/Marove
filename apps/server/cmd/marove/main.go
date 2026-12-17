// Command marove runs the MAROVE real-time sync server.
package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"syscall"
	"time"

	"github.com/mahitss/Marove/apps/server/internal/config"
	"github.com/mahitss/Marove/apps/server/internal/hub"
	"github.com/mahitss/Marove/apps/server/internal/security"
	"github.com/mahitss/Marove/apps/server/internal/server"
)

const (
	readHeaderTimeout = 5 * time.Second
	idleTimeout       = 60 * time.Second
	shutdownTimeout   = 5 * time.Second
)

func main() {
	logger := slog.New(slog.NewTextHandler(os.Stderr, nil))
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	if err := run(ctx, logger); err != nil {
		logger.Error("server exited with error", "error", err)
		os.Exit(1)
	}
}

// run validates configuration, starts the HTTP server, and blocks until either
// the server fails or ctx is canceled. Cancellation triggers a bounded graceful
// shutdown: active WebSockets are closed first, then HTTP is drained.
func run(ctx context.Context, logger *slog.Logger) error {
	if ctx == nil {
		return errors.New("shutdown context is nil")
	}
	if logger == nil {
		return errors.New("logger is nil")
	}

	cfg, err := config.Load()
	if err != nil {
		return fmt.Errorf("invalid configuration: %w", err)
	}

	policy, err := security.NewPolicy(cfg.AppEnv == config.EnvProduction, cfg.AllowedOrigins)
	if err != nil {
		return fmt.Errorf("invalid origin policy: %w", err)
	}

	h := hub.New()
	handler, err := server.New(policy, h)
	if err != nil {
		return err
	}

	httpServer := &http.Server{
		Addr:              ":" + strconv.Itoa(cfg.Port),
		Handler:           handler,
		ReadHeaderTimeout: readHeaderTimeout,
		IdleTimeout:       idleTimeout,
	}

	serveErr := make(chan error, 1)
	go func() {
		logger.Info("MAROVE sync server listening", "addr", httpServer.Addr, "env", cfg.AppEnv)
		serveErr <- httpServer.ListenAndServe()
	}()

	select {
	case err := <-serveErr:
		if errors.Is(err, http.ErrServerClosed) {
			return nil
		}
		return fmt.Errorf("http server: %w", err)
	case <-ctx.Done():
	}

	logger.Info("shutdown signal received")
	shutdownCtx, cancel := context.WithTimeout(context.Background(), shutdownTimeout)
	defer cancel()

	// WebSocket connections are hijacked and are not waited on by
	// http.Server.Shutdown, so close them explicitly before draining HTTP.
	h.CloseAll()
	if err := httpServer.Shutdown(shutdownCtx); err != nil {
		_ = httpServer.Close()
		return fmt.Errorf("graceful shutdown failed: %w", err)
	}

	logger.Info("MAROVE sync server stopped")
	return nil
}
