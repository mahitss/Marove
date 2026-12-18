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

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/mahitss/Marove/apps/server/internal/admin"
	"github.com/mahitss/Marove/apps/server/internal/auth"
	"github.com/mahitss/Marove/apps/server/internal/config"
	"github.com/mahitss/Marove/apps/server/internal/db"
	"github.com/mahitss/Marove/apps/server/internal/db/store"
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

// run validates configuration, optionally opens the database, builds the auth
// and admin layers, starts the HTTP server, and blocks until either the server
// fails or ctx is canceled. Cancellation triggers a bounded graceful shutdown.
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

	// Rate limiter for per-client WebSocket message limits. Defaults are
	// conservative for Render Free (512 MB): 10 tokens/sec, burst 20 per key.
	rateLimiter := security.NewRateLimiter(
		security.WithRate(10),
		security.WithBurst(20),
		security.WithSweepInterval(time.Minute),
	)

	var ticketStore *auth.TicketStore
	var ticketIssuer *auth.TicketIssuer
	var adminHandler *admin.Handler

	// Optional database wiring. When DATABASE_URL is absent (ephemeral/local
	// demo mode), auth/admin endpoints return 503 and the server runs without
	// persistence. In production, DATABASE_URL is required and its absence is
	// a fail-closed deployment error.
	var pool *pgxpool.Pool
	if dsn := os.Getenv("DATABASE_URL"); dsn != "" {
		maxConns := db.MaxConnsFor(mustAtoi(os.Getenv("DB_POOL_MAX")))
		pool, err = db.OpenRuntime(ctx, dsn, maxConns)
		if err != nil {
			return fmt.Errorf("open database: %w", err)
		}
		defer db.Close(pool)
	} else if cfg.AppEnv == config.EnvProduction {
		return errors.New("DATABASE_URL is required in production")
	}

	if pool != nil {
		str := store.NewStore(pool)
		jwksURL := os.Getenv("SUPABASE_JWKS_URL")
		audience := os.Getenv("SUPABASE_JWT_AUDIENCE")
		issuer := os.Getenv("SUPABASE_JWT_ISSUER")
		verifier, err := auth.NewVerifier(jwksURL, audience, issuer, str, logger)
		if err != nil {
			return fmt.Errorf("auth verifier: %w", err)
		}
		ticketStore = auth.NewTicketStore()
		ticketIssuer = auth.NewTicketIssuer(verifier, ticketStore, logger)

		authorizer := admin.NewJWTAuthorizer(verifier, str, logger)
		adminHandler = admin.NewHandler(authorizer, str, logger)

		// Background ticket sweep.
		go sweepTickets(ctx, ticketStore)
	}

	h := hub.New(
		hub.WithTicketStore(ticketStore),
		hub.WithRateLimiter(rateLimiter),
	)

	handler, err := server.New(policy, h, logger, ticketIssuer, adminHandler)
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
		logger.Info("MAROVE sync server listening", "addr", httpServer.Addr, "env", cfg.AppEnv, "db", pool != nil)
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

	h.CloseAll()
	if err := httpServer.Shutdown(shutdownCtx); err != nil {
		_ = httpServer.Close()
		return fmt.Errorf("graceful shutdown failed: %w", err)
	}

	logger.Info("MAROVE sync server stopped")
	return nil
}

func mustAtoi(s string) int {
	n, err := strconv.Atoi(s)
	if err != nil || n < 0 {
		return 0
	}
	return n
}

func sweepTickets(ctx context.Context, tickets *auth.TicketStore) {
	ticker := time.NewTicker(10 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			tickets.Sweep()
		}
	}
}
