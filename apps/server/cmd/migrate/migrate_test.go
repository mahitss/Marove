package main

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"testing"
)

func TestLoadMigrationsOrderingAndParsing(t *testing.T) {
	dir := t.TempDir()
	files := map[string]string{
		"20261217000100_second.sql": "-- second migration\n",
		"20261217000000_first.sql":  "-- first migration\n",
		"20261217000200_third.sql":  "-- third migration\n",
		"not-a-migration.txt":       "ignore me\n",
	}
	for name, content := range files {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(content), 0o600); err != nil {
			t.Fatalf("write %s: %v", name, err)
		}
	}

	oldDir := migrationsDir
	migrationsDir = dir
	defer func() { migrationsDir = oldDir }()

	migrations, err := loadMigrations()
	if err != nil {
		t.Fatalf("loadMigrations = %v, want success", err)
	}
	if len(migrations) != 3 {
		t.Fatalf("loaded %d migrations, want 3 (only .sql with valid names)", len(migrations))
	}
	versions := []string{migrations[0].version, migrations[1].version, migrations[2].version}
	want := []string{"20261217000000", "20261217000100", "20261217000200"}
	for i := range versions {
		if versions[i] != want[i] {
			t.Fatalf("order[%d] = %q, want %q", i, versions[i], want[i])
		}
	}
	if migrations[0].name != "first" {
		t.Fatalf("name = %q, want first", migrations[0].name)
	}
	// Checksum is SHA-256 of file bytes.
	sum := sha256.Sum256([]byte("-- first migration\n"))
	if migrations[0].checksum != hex.EncodeToString(sum[:]) {
		t.Fatalf("checksum mismatch for first migration")
	}
}

func TestParsedMigrationVersionsMatchLedgerConstraint(t *testing.T) {
	dir := t.TempDir()
	files := []string{
		"20261217000100_initial_schema.sql",
		"20261217000200_rls_and_audit_immutability.sql",
	}
	for _, name := range files {
		if err := os.WriteFile(filepath.Join(dir, name), []byte("-- migration\n"), 0o600); err != nil {
			t.Fatalf("write %s: %v", name, err)
		}
	}

	oldDir := migrationsDir
	migrationsDir = dir
	defer func() { migrationsDir = oldDir }()

	migrations, err := loadMigrations()
	if err != nil {
		t.Fatalf("loadMigrations = %v, want success", err)
	}
	versionPattern := regexp.MustCompile(`^[0-9]{14}$`)
	for _, m := range migrations {
		if !versionPattern.MatchString(m.version) {
			t.Errorf("parsed version %q does not match ledger CHECK constraint %q", m.version, versionPattern.String())
		}
	}
}

func TestLoadMigrationsRejectsDuplicateVersion(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "20261217000100_a.sql"), []byte("-- a\n"), 0o600); err != nil {
		t.Fatalf("write: %v", err)
	}
	if err := os.WriteFile(filepath.Join(dir, "20261217000100_b.sql"), []byte("-- b\n"), 0o600); err != nil {
		t.Fatalf("write: %v", err)
	}

	oldDir := migrationsDir
	migrationsDir = dir
	defer func() { migrationsDir = oldDir }()

	if _, err := loadMigrations(); err == nil {
		t.Fatal("loadMigrations duplicate version = nil, want errVersionOrder")
	}
}

func TestDriftCheckDetectsChecksumMismatch(t *testing.T) {
	sumA := sha256.Sum256([]byte("-- v1 original\n"))
	sumB := sha256.Sum256([]byte("-- v1 tampered\n"))
	migrations := []migration{
		{version: "20261217000100", name: "first", checksum: hex.EncodeToString(sumA[:])},
	}
	applied := []appliedRow{
		{version: "20261217000100", name: "first", checksum: hex.EncodeToString(sumB[:])},
	}
	if err := driftCheck(migrations, applied); err == nil {
		t.Fatal("driftCheck mismatch = nil, want errChecksum")
	} else if !errors.Is(err, errChecksum) {
		t.Fatalf("driftCheck = %v, want errChecksum (wrapped)", err)
	}
}

func TestDriftCheckAcceptsMatchingChecksum(t *testing.T) {
	sum := sha256.Sum256([]byte("-- v1\n"))
	migrations := []migration{
		{version: "20261217000100", name: "first", checksum: hex.EncodeToString(sum[:])},
	}
	applied := []appliedRow{
		{version: "20261217000100", name: "first", checksum: hex.EncodeToString(sum[:])},
	}
	if err := driftCheck(migrations, applied); err != nil {
		t.Fatalf("driftCheck match = %v, want nil", err)
	}
}

func TestFilterPendingExcludesApplied(t *testing.T) {
	all := []migration{
		{version: "20261217000100", name: "first"},
		{version: "20261217000200", name: "second"},
		{version: "20261217000300", name: "third"},
	}
	applied := map[string]appliedRow{
		"20261217000100": {version: "20261217000100"},
		"20261217000300": {version: "20261217000300"},
	}
	pending := filterPending(all, applied)
	if len(pending) != 1 || pending[0].version != "20261217000200" {
		t.Fatalf("pending = %+v, want only 0002", pending)
	}
}
