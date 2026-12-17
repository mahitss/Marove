// Package store provides PostgreSQL queries used by auth and admin. It is a
// thin layer over pgxpool: all SQL is parameterized, RLS is enforced by the
// database, and the Go layer performs RBAC and atomic audit writes.
package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/mahitss/Marove/apps/server/internal/auth"
)

// ErrRoomNotFound is returned when a room does not exist or is inactive.
var ErrRoomNotFound = errors.New("room not found or already inactive")

// Store wraps a pgxpool and exposes profile, ban, room, and audit operations.
type Store struct {
	pool *pgxpool.Pool
}

// NewStore constructs a Store from a runtime pool.
func NewStore(pool *pgxpool.Pool) *Store {
	return &Store{pool: pool}
}

// Pool returns the underlying pool (for health checks / tests).
func (s *Store) Pool() *pgxpool.Pool {
	return s.pool
}

// Close releases the pool.
func (s *Store) Close() {
	if s.pool != nil {
		s.pool.Close()
	}
}

// Profile matches auth.Profile plus the raw DB id.
type Profile struct {
	ID           string
	DisplayName  string
	PlatformRole string
	Status       string
}

// BySubject loads a profile by Supabase Auth subject (UUID). Implements
// auth.ProfileRepository.
func (s *Store) BySubject(ctx context.Context, subject string) (*auth.Profile, error) {
	if s.pool == nil {
		return nil, errors.New("store pool is nil")
	}
	var p Profile
	err := s.pool.QueryRow(ctx, `
		SELECT id, display_name, platform_role, status
		FROM public.profiles
		WHERE id = $1
	`, subject).Scan(&p.ID, &p.DisplayName, &p.PlatformRole, &p.Status)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, nil
		}
		return nil, fmt.Errorf("query profile: %w", err)
	}
	return &auth.Profile{
		ID:           p.ID,
		DisplayName:  p.DisplayName,
		PlatformRole: p.PlatformRole,
		Status:       p.Status,
	}, nil
}

// IsPlatformAdmin reports whether the subject is an active Platform Admin.
func (s *Store) IsPlatformAdmin(ctx context.Context, subject string) (bool, error) {
	var active bool
	err := s.pool.QueryRow(ctx, `
		SELECT EXISTS (
			SELECT 1 FROM public.profiles
			WHERE id = $1 AND platform_role = 'platform_admin' AND status = 'active'
		)
	`, subject).Scan(&active)
	if err != nil {
		return false, fmt.Errorf("query platform admin: %w", err)
	}
	return active, nil
}

// IsBanned reports whether the subject has an active (non-revoked, unexpired) ban.
func (s *Store) IsBanned(ctx context.Context, subject string) (bool, error) {
	var banned bool
	err := s.pool.QueryRow(ctx, `
		SELECT EXISTS (
			SELECT 1 FROM public.moderation_bans
			WHERE user_id = $1
			  AND revoked_at IS NULL
			  AND (expires_at IS NULL OR expires_at > now())
		)
	`, subject).Scan(&banned)
	if err != nil {
		return false, fmt.Errorf("query ban: %w", err)
	}
	return banned, nil
}

// Room represents a persisted room row.
type Room struct {
	ID                string
	Code              string
	HostID            string
	Visibility        string
	DJMode            string
	CurrentVideoID    sql.NullString
	PlaybackStatus    string
	PlaybackPosition  float64
	PlaybackStartedAt sql.NullTime
	PlaybackRevision  int64
	IsActive          bool
	ClosedAt          sql.NullTime
}

// RoomByCode loads an active room by code.
func (s *Store) RoomByCode(ctx context.Context, code string) (*Room, error) {
	var r Room
	err := s.pool.QueryRow(ctx, `
		SELECT id, code, host_id, visibility, dj_mode, current_video_id,
		       playback_status, playback_position_seconds, playback_started_at,
		       playback_revision, is_active, closed_at
		FROM public.rooms
		WHERE code = $1 AND is_active = true
	`, code).Scan(
		&r.ID, &r.Code, &r.HostID, &r.Visibility, &r.DJMode, &r.CurrentVideoID,
		&r.PlaybackStatus, &r.PlaybackPosition, &r.PlaybackStartedAt,
		&r.PlaybackRevision, &r.IsActive, &r.ClosedAt,
	)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, nil
		}
		return nil, fmt.Errorf("query room: %w", err)
	}
	return &r, nil
}

// HasActiveDJGrant reports whether the user holds an active DJ grant for the room.
func (s *Store) HasActiveDJGrant(ctx context.Context, roomID, userID string) (bool, error) {
	var ok bool
	err := s.pool.QueryRow(ctx, `
		SELECT EXISTS (
			SELECT 1 FROM public.room_dj_grants
			WHERE room_id = $1 AND user_id = $2 AND revoked_at IS NULL
		)
	`, roomID, userID).Scan(&ok)
	if err != nil {
		return false, fmt.Errorf("query dj grant: %w", err)
	}
	return ok, nil
}

// IsRoomOwner reports whether the user is the room's host/owner.
func (s *Store) IsRoomOwner(ctx context.Context, roomID, userID string) (bool, error) {
	var ok bool
	err := s.pool.QueryRow(ctx, `
		SELECT EXISTS (
			SELECT 1 FROM public.rooms
			WHERE id = $1 AND host_id = $2 AND is_active = true
		)
	`, roomID, userID).Scan(&ok)
	if err != nil {
		return false, fmt.Errorf("query room owner: %w", err)
	}
	return ok, nil
}

// BanInput carries fields for banning a user.
type BanInput struct {
	BannedBy  string
	UserID    string
	Reason    string
	ExpiresAt *time.Time
}

// Ban bans a user and writes an audit record atomically. Fails closed if the
// audit insert fails (transaction rolls back).
func (s *Store) Ban(ctx context.Context, actor auth.Profile, input BanInput, requestID, ipHash string) error {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return fmt.Errorf("begin transaction: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	if _, err := tx.Exec(ctx, `
		INSERT INTO public.moderation_bans (user_id, banned_by, reason, expires_at)
		VALUES ($1, $2, $3, $4)
	`, input.UserID, input.BannedBy, input.Reason, input.ExpiresAt); err != nil {
		return fmt.Errorf("insert ban: %w", err)
	}

	if err := insertAudit(ctx, tx, actor, "user.ban", "user", input.UserID, "success",
		input.Reason, requestID, ipHash, map[string]interface{}{
			"banned_by":  input.BannedBy,
			"expires_at": input.ExpiresAt,
		}); err != nil {
		return fmt.Errorf("audit insert failed (ban rolled back): %w", err)
	}

	if err := tx.Commit(ctx); err != nil {
		return fmt.Errorf("commit ban: %w", err)
	}
	return nil
}

// RevokeBan soft-revokes a ban and writes an audit record atomically.
func (s *Store) RevokeBan(ctx context.Context, actor auth.Profile, banID string, requestID, ipHash string) error {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return fmt.Errorf("begin transaction: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	if _, err := tx.Exec(ctx, `
		UPDATE public.moderation_bans
		SET revoked_at = now(), revoked_by = $2
		WHERE id = $1 AND revoked_at IS NULL
	`, banID, actor.ID); err != nil {
		return fmt.Errorf("revoke ban: %w", err)
	}

	if err := insertAudit(ctx, tx, actor, "ban.revoke", "ban", banID, "success",
		"", requestID, ipHash, map[string]interface{}{
			"revoked_by": actor.ID,
		}); err != nil {
		return fmt.Errorf("audit insert failed (ban revocation rolled back): %w", err)
	}

	if err := tx.Commit(ctx); err != nil {
		return fmt.Errorf("commit ban revocation: %w", err)
	}
	return nil
}

// CloseRoom marks a room inactive/closed and writes an audit record atomically.
func (s *Store) CloseRoom(ctx context.Context, actor auth.Profile, roomCode string, requestID, ipHash string) error {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return fmt.Errorf("begin transaction: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var roomID string
	if err := tx.QueryRow(ctx, `SELECT id FROM public.rooms WHERE code = $1 AND is_active = true`, roomCode).Scan(&roomID); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return errors.New("room not found or already inactive")
		}
		return fmt.Errorf("query room: %w", err)
	}

	if _, err := tx.Exec(ctx, `
		UPDATE public.rooms
		SET is_active = false, closed_at = now(), updated_at = now()
		WHERE id = $1
	`, roomID); err != nil {
		return fmt.Errorf("close room: %w", err)
	}

	if err := insertAudit(ctx, tx, actor, "room.takedown", "room", roomID, "success",
		"", requestID, ipHash, map[string]interface{}{
			"room_code": roomCode,
		}); err != nil {
		return fmt.Errorf("audit insert failed (room close rolled back): %w", err)
	}

	if err := tx.Commit(ctx); err != nil {
		return fmt.Errorf("commit room close: %w", err)
	}
	return nil
}

// AuditLog represents an audit row.
type AuditLog struct {
	ID         string
	AdminID    string
	AdminRole  string
	Action     string
	TargetType string
	TargetID   sql.NullString
	Outcome    string
	Reason     sql.NullString
	RequestID  string
	IPHash     sql.NullString
	Metadata   []byte
	CreatedAt  time.Time
}

// AuditLogs returns the most recent audit logs (admin read path).
func (s *Store) AuditLogs(ctx context.Context, limit int) ([]AuditLog, error) {
	rows, err := s.pool.Query(ctx, `
		SELECT id, admin_id, admin_role, action, target_type, target_id,
		       outcome, reason, request_id, ip_hash, metadata_json, created_at
		FROM public.admin_audit_logs
		ORDER BY created_at DESC
		LIMIT $1
	`, limit)
	if err != nil {
		return nil, fmt.Errorf("query audit logs: %w", err)
	}
	defer rows.Close()

	var logs []AuditLog
	for rows.Next() {
		var l AuditLog
		if err := rows.Scan(&l.ID, &l.AdminID, &l.AdminRole, &l.Action, &l.TargetType,
			&l.TargetID, &l.Outcome, &l.Reason, &l.RequestID, &l.IPHash, &l.Metadata, &l.CreatedAt); err != nil {
			return nil, err
		}
		logs = append(logs, l)
	}
	return logs, rows.Err()
}

// insertAudit writes an append-only audit record within tx. It is used only
// by mutating admin operations and is part of the same transaction so a failed
// audit write rolls back the state change (fail-closed).
func insertAudit(ctx context.Context, tx pgx.Tx, actor auth.Profile, action, targetType, targetID, outcome, reason, requestID, ipHash string, metadata map[string]interface{}) error {
	metaJSON, err := json.Marshal(metadata)
	if err != nil {
		return fmt.Errorf("marshal audit metadata: %w", err)
	}
	_, err = tx.Exec(ctx, `
		INSERT INTO public.admin_audit_logs
			(admin_id, admin_role, action, target_type, target_id, outcome,
			 reason, request_id, ip_hash, metadata_json)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
	`, actor.ID, actor.PlatformRole, action, targetType, targetID, outcome,
		reason, requestID, ipHash, metaJSON)
	if err != nil {
		return fmt.Errorf("insert audit log: %w", err)
	}
	return nil
}

var _ = json.Marshal
