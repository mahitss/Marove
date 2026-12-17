// Package db provides PostgreSQL query helpers for MAROVE's sync server.
// It wraps pgxpool with Render Free / Supabase Free-safe defaults and exposes
// the profile, ban, room, and audit-log operations used by auth and admin.
package db

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/url"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

const (
	// DefaultMaxConns is the default runtime pool cap. Render Free (512 MB)
	// runs at most one instance in the baseline, so a small pool leaves
	// headroom for Supabase Free connection limits and the migrator.
	DefaultMaxConns = 6

	// HardMaxConns is the absolute ceiling enforced on the runtime pool.
	HardMaxConns = 8

	// DefaultAcquireTimeout bounds per-operation pool acquisition.
	DefaultAcquireTimeout = 3 * time.Second

	// defaultMaxConnLifetime recycles connections before pooler restarts.
	defaultMaxConnLifetime = 30 * time.Minute
	// defaultMaxConnLifetimeJitter desynchronizes connection recycling.
	defaultMaxConnLifetimeJitter = 5 * time.Minute
	// defaultMaxConnIdleTime releases idle connections back to Supabase.
	defaultMaxConnIdleTime = 5 * time.Minute
	// defaultHealthCheckPeriod drops dead connections before use.
	defaultHealthCheckPeriod = 30 * time.Second
)

// OpenRuntime opens a runtime pgxpool configured for Supavisor transaction
// pooling: transaction-only prepared statements, no session state, bounded
// size, and recycled connections. It does not run migrations; those use
// OpenMigration.
func OpenRuntime(ctx context.Context, dsn string, maxConns int) (*pgxpool.Pool, error) {
	if dsn == "" {
		return nil, errors.New("DATABASE_URL is required")
	}
	if _, err := url.ParseRequestURI(dsn); err != nil {
		return nil, fmt.Errorf("invalid DATABASE_URL: %w", err)
	}

	max := DefaultMaxConns
	if maxConns > 0 && maxConns <= HardMaxConns {
		max = maxConns
	} else if maxConns > HardMaxConns {
		max = HardMaxConns
	} else if maxConns < 0 {
		return nil, errors.New("maxConns must not be negative")
	}

	config, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		return nil, fmt.Errorf("parse DATABASE_URL: %w", err)
	}

	// Supavisor transaction pooler multiplexes transactions across backend
	// connections, so the runtime must never rely on session-level state.
	config.MaxConns = int32(max)
	config.MinConns = 0
	config.MaxConnLifetime = defaultMaxConnLifetime
	config.MaxConnLifetimeJitter = defaultMaxConnLifetimeJitter
	config.MaxConnIdleTime = defaultMaxConnIdleTime
	config.HealthCheckPeriod = defaultHealthCheckPeriod
	config.ConnConfig.DefaultQueryExecMode = pgx.QueryExecModeExec

	pool, err := pgxpool.NewWithConfig(ctx, config)
	if err != nil {
		return nil, fmt.Errorf("create pgxpool: %w", err)
	}

	// Fail closed quickly if the database is unreachable at startup.
	if err := pool.Ping(ctx); err != nil {
		pool.Close()
		return nil, fmt.Errorf("database ping failed: %w", err)
	}

	return pool, nil
}

// OpenMigration opens a direct/session connection for the migration runner.
// Runtime secrets never flow through this path; the caller supplies a separate
// MIGRATION_DATABASE_URL.
func OpenMigration(ctx context.Context, dsn string) (*pgxpool.Pool, error) {
	if dsn == "" {
		return nil, errors.New("MIGRATION_DATABASE_URL is required")
	}
	if _, err := url.ParseRequestURI(dsn); err != nil {
		return nil, fmt.Errorf("invalid MIGRATION_DATABASE_URL: %w", err)
	}

	config, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		return nil, fmt.Errorf("parse MIGRATION_DATABASE_URL: %w", err)
	}

	// Migrations need session-level state (DDL + advisory lock); do not share
	// this pool with the transaction-pooler-safe runtime.
	config.MaxConns = 1
	config.MinConns = 0
	config.MaxConnLifetime = defaultMaxConnLifetime
	config.MaxConnIdleTime = defaultMaxConnIdleTime
	config.HealthCheckPeriod = defaultHealthCheckPeriod

	pool, err := pgxpool.NewWithConfig(ctx, config)
	if err != nil {
		return nil, fmt.Errorf("create migration pgxpool: %w", err)
	}

	if err := pool.Ping(ctx); err != nil {
		pool.Close()
		return nil, fmt.Errorf("migration database ping failed: %w", err)
	}

	return pool, nil
}

// Close logs nothing sensitive and releases all pool connections.
func Close(pool *pgxpool.Pool) {
	if pool != nil {
		pool.Close()
	}
}

// MaxConnsFor returns the clamped max connections for a requested value.
func MaxConnsFor(requested int) int {
	if requested < 0 {
		return DefaultMaxConns
	}
	if requested > HardMaxConns {
		return HardMaxConns
	}
	if requested == 0 {
		return DefaultMaxConns
	}
	return requested
}

// ErrDSNLeak is returned by callers that would otherwise log a DSN.
var ErrDSNLeak = errors.New("database DSN must not be logged")

// SanitizeDSN returns a secret-free summary of a connection string for logs.
// It drops credentials and the host portion when they may contain private
// details; only scheme and path remain.
func SanitizeDSN(dsn string) string {
	u, err := url.Parse(dsn)
	if err != nil {
		return "<unparseable>"
	}
	u.User = nil
	u.Host = ""
	return strings.TrimRight(u.String(), ":/")
}

// Ensure DB imports are referenced so unused-import lint does not fire when
// callers use only subsets of this package.
var _ = sql.DB{}
var _ = pgx.Conn{}
