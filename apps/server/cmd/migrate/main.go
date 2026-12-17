// Command migrate applies MAROVE's forward-only SQL migrations from
// db/migrations/ using a repo-owned runner. It is intentionally separate from
// the sync server binary and never runs automatically on server boot.
//
// Subcommands:
//
//	up      apply all pending migrations in filename order
//	status  print applied vs. pending migrations (no secrets)
//	verify  checksum-check applied migrations against files on disk
package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"os/signal"
	"path/filepath"
	"sort"
	"strings"
	"syscall"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/mahitss/Marove/apps/server/internal/db"
)

const (
	// migrationSchema is the migrator ledger table.
	migrationSchema = "private.schema_migrations"
	// advisoryLockKey is a fixed PostgreSQL advisory lock so two runners
	// cannot apply concurrently. Arbitrary but stable; documented in ADR-002.
	advisoryLockKey int64 = 0x4D41524F56455F4D // "MAROVE_M"
)

// migrationsDir is the canonical migration directory. It is a var (not a
// const) so tests can point it at a temporary directory.
var migrationsDir = "db/migrations"

var (
	errNoPending    = errors.New("no pending migrations")
	errChecksum     = errors.New("applied migration checksum mismatch")
	errMissingFile  = errors.New("applied migration file is missing")
	errVersionOrder = errors.New("migration versions are not in ascending order")
)

// migration represents a single on-disk SQL migration.
type migration struct {
	version  string // filename prefix without .sql, e.g. "202612170001_initial_schema"
	name     string // human-readable portion
	path     string
	checksum string // SHA-256 hex of file bytes
}

// appliedRow mirrors a row in private.schema_migrations.
type appliedRow struct {
	version     string
	name        string
	checksum    string
	appliedAt   string
	appliedBy   string
	executionMs int
}

func main() {
	logger := slog.New(slog.NewTextHandler(os.Stderr, nil))
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	if err := run(ctx, logger, os.Args[1:]); err != nil {
		logger.Error("migrate exited with error", "error", err)
		os.Exit(1)
	}
}

func run(ctx context.Context, logger *slog.Logger, args []string) error {
	if ctx == nil {
		return errors.New("context is nil")
	}
	if logger == nil {
		return errors.New("logger is nil")
	}
	if len(args) == 0 {
		return errors.New("usage: migrate <up|status|verify>")
	}

	dsn := os.Getenv("MIGRATION_DATABASE_URL")
	if dsn == "" {
		return errors.New("MIGRATION_DATABASE_URL is required")
	}

	pool, err := db.OpenMigration(ctx, dsn)
	if err != nil {
		return fmt.Errorf("open migration database: %w", err)
	}
	defer db.Close(pool)

	switch args[0] {
	case "up":
		return runUp(ctx, pool, logger)
	case "status":
		return runStatus(ctx, pool, logger)
	case "verify":
		return runVerify(ctx, pool, logger)
	default:
		return fmt.Errorf("unknown subcommand %q (expected up, status, or verify)", args[0])
	}
}

func runUp(ctx context.Context, pool *pgxpool.Pool, logger *slog.Logger) error {
	migrations, err := loadMigrations()
	if err != nil {
		return err
	}

	conn, err := pool.Acquire(ctx)
	if err != nil {
		return fmt.Errorf("acquire connection: %w", err)
	}
	defer conn.Release()

	// Advisory lock serializes concurrent runners.
	if _, err := conn.Exec(ctx, "SELECT pg_advisory_lock($1)", advisoryLockKey); err != nil {
		return fmt.Errorf("acquire advisory lock: %w", err)
	}

	// Ensure schema ledger exists inside the same locked session.
	if _, err := conn.Exec(ctx, `
		CREATE SCHEMA IF NOT EXISTS private;
		CREATE TABLE IF NOT EXISTS private.schema_migrations (
			version text PRIMARY KEY CHECK (version ~ '^[0-9]{14}_[a-z0-9_]+$'),
			name text NOT NULL,
			checksum text NOT NULL CHECK (checksum ~ '^[a-f0-9]{64}$'),
			applied_at timestamptz NOT NULL DEFAULT now(),
			applied_by text NOT NULL,
			execution_ms integer NOT NULL CHECK (execution_ms >= 0)
		);
		REVOKE ALL ON private.schema_migrations FROM PUBLIC, pg_read_all_data, pg_write_all_data;
	`); err != nil {
		return fmt.Errorf("ensure schema ledger: %w", err)
	}

	applied, err := loadApplied(ctx, conn)
	if err != nil {
		return err
	}

	appliedMap := make(map[string]appliedRow, len(applied))
	for _, row := range applied {
		appliedMap[row.version] = row
	}

	// Detect checksum drift on already-applied migrations.
	if err := driftCheck(migrations, applied); err != nil {
		return err
	}

	pending := filterPending(migrations, appliedMap)
	if len(pending) == 0 {
		logger.Info("no pending migrations", "count", len(migrations))
		return nil
	}

	for _, m := range pending {
		if err := applyOne(ctx, conn, m, logger); err != nil {
			return fmt.Errorf("apply %s: %w", m.version, err)
		}
	}

	logger.Info("migrations applied", "count", len(pending))
	return nil
}

func runStatus(ctx context.Context, pool *pgxpool.Pool, logger *slog.Logger) error {
	migrations, err := loadMigrations()
	if err != nil {
		return err
	}

	conn, err := pool.Acquire(ctx)
	if err != nil {
		return fmt.Errorf("acquire connection: %w", err)
	}
	defer conn.Release()

	if _, err := conn.Exec(ctx, `CREATE SCHEMA IF NOT EXISTS private`); err != nil {
		return fmt.Errorf("ensure private schema: %w", err)
	}

	applied, err := loadApplied(ctx, conn)
	if err != nil {
		return err
	}

	appliedSet := make(map[string]struct{}, len(applied))
	for _, row := range applied {
		appliedSet[row.version] = struct{}{}
	}

	pendingCount := 0
	for _, m := range migrations {
		status := "applied"
		if _, ok := appliedSet[m.version]; !ok {
			status = "pending"
			pendingCount++
		}
		logger.Info(migrationStatusLine(m, status))
	}

	if pendingCount == 0 {
		logger.Info("all migrations applied", "count", len(migrations))
	} else {
		logger.Info("pending migrations", "count", pendingCount)
	}
	return nil
}

func runVerify(ctx context.Context, pool *pgxpool.Pool, logger *slog.Logger) error {
	migrations, err := loadMigrations()
	if err != nil {
		return err
	}

	conn, err := pool.Acquire(ctx)
	if err != nil {
		return fmt.Errorf("acquire connection: %w", err)
	}
	defer conn.Release()

	if _, err := conn.Exec(ctx, `CREATE SCHEMA IF NOT EXISTS private`); err != nil {
		return fmt.Errorf("ensure private schema: %w", err)
	}

	applied, err := loadApplied(ctx, conn)
	if err != nil {
		return err
	}

	appliedMap := make(map[string]appliedRow, len(applied))
	for _, row := range applied {
		appliedMap[row.version] = row
	}

	// Applied but file missing.
	for _, row := range applied {
		if _, ok := findMigration(migrations, row.version); !ok {
			return fmt.Errorf("%s: %w (no file on disk)", row.version, errMissingFile)
		}
	}

	// File present but checksum drift.
	for _, m := range migrations {
		if row, ok := appliedMap[m.version]; ok && row.checksum != m.checksum {
			return fmt.Errorf("%s: %w", m.version, errChecksum)
		}
	}

	logger.Info("migration checksums verified", "count", len(migrations))
	return nil
}

func loadMigrations() ([]migration, error) {
	entries, err := os.ReadDir(migrationsDir)
	if err != nil {
		return nil, fmt.Errorf("read %s: %w", migrationsDir, err)
	}

	var files []string
	for _, entry := range entries {
		if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".sql") {
			continue
		}
		files = append(files, entry.Name())
	}
	sort.Strings(files)

	var migrations []migration
	for _, file := range files {
		m, err := parseMigration(filepath.Join(migrationsDir, file))
		if err != nil {
			return nil, err
		}
		migrations = append(migrations, m)
	}

	// Enforce ascending version order (lexicographic on fixed-width timestamps).
	for i := 1; i < len(migrations); i++ {
		if migrations[i].version <= migrations[i-1].version {
			return nil, fmt.Errorf("%w: %s before %s", errVersionOrder,
				migrations[i-1].version, migrations[i].version)
		}
	}

	return migrations, nil
}

func parseMigration(path string) (migration, error) {
	base := filepath.Base(path)
	name := strings.TrimSuffix(base, ".sql")
	parts := strings.SplitN(name, "_", 2)
	if len(parts) != 2 || len(parts[0]) != 14 {
		return migration{}, fmt.Errorf("invalid migration filename %q: expected YYYYMMDDHHMMSS_description.sql", base)
	}
	version := parts[0]
	display := parts[1]

	data, err := os.ReadFile(path)
	if err != nil {
		return migration{}, fmt.Errorf("read %s: %w", path, err)
	}
	sum := sha256.Sum256(data)

	return migration{
		version:  version,
		name:     display,
		path:     path,
		checksum: hex.EncodeToString(sum[:]),
	}, nil
}

func findMigration(migrations []migration, version string) (migration, bool) {
	for _, m := range migrations {
		if m.version == version {
			return m, true
		}
	}
	return migration{}, false
}

func filterPending(all []migration, applied map[string]appliedRow) []migration {
	var pending []migration
	for _, m := range all {
		if _, ok := applied[m.version]; !ok {
			pending = append(pending, m)
		}
	}
	return pending
}

// driftCheck reports an error if any already-applied migration's on-disk
// checksum differs from what was recorded when it was applied.
func driftCheck(migrations []migration, applied []appliedRow) error {
	appliedMap := make(map[string]appliedRow, len(applied))
	for _, row := range applied {
		appliedMap[row.version] = row
	}
	for _, m := range migrations {
		if row, ok := appliedMap[m.version]; ok {
			if row.checksum != m.checksum {
				return fmt.Errorf("%s: %w (applied %s, current %s)",
					m.version, errChecksum, row.checksum, m.checksum)
			}
		}
	}
	return nil
}

func loadApplied(ctx context.Context, conn *pgxpool.Conn) ([]appliedRow, error) {
	rows, err := conn.Query(ctx, `
		SELECT version, name, checksum, applied_at::text, applied_by, execution_ms
		FROM private.schema_migrations
		ORDER BY version
	`)
	if err != nil {
		// Ledger not yet created; treat as empty.
		if strings.Contains(err.Error(), `relation "private.schema_migrations" does not exist`) {
			return nil, nil
		}
		return nil, fmt.Errorf("load applied migrations: %w", err)
	}
	defer rows.Close()

	var applied []appliedRow
	for rows.Next() {
		var r appliedRow
		if err := rows.Scan(&r.version, &r.name, &r.checksum, &r.appliedAt, &r.appliedBy, &r.executionMs); err != nil {
			return nil, err
		}
		applied = append(applied, r)
	}
	return applied, rows.Err()
}

func applyOne(ctx context.Context, conn *pgxpool.Conn, m migration, logger *slog.Logger) error {
	sqlBytes, err := os.ReadFile(m.path)
	if err != nil {
		return fmt.Errorf("read migration: %w", err)
	}

	start := time.Now()
	tx, err := conn.Begin(ctx)
	if err != nil {
		return fmt.Errorf("begin transaction: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	if _, err := tx.Exec(ctx, string(sqlBytes)); err != nil {
		return fmt.Errorf("execute migration SQL: %w", err)
	}

	_, err = tx.Exec(ctx, `
		INSERT INTO private.schema_migrations
			(version, name, checksum, applied_at, applied_by, execution_ms)
		VALUES ($1, $2, $3, now(), $4, $5)
	`, m.version, m.name, m.checksum, "migrate", time.Since(start).Milliseconds())
	if err != nil {
		return fmt.Errorf("record migration: %w", err)
	}

	if err := tx.Commit(ctx); err != nil {
		return fmt.Errorf("commit migration: %w", err)
	}

	logger.Info("applied migration", "version", m.version, "name", m.name, "ms", time.Since(start).Milliseconds())
	return nil
}

func migrationStatusLine(m migration, status string) string {
	return fmt.Sprintf("  [%s] %s — %s", status, m.version, m.name)
}
