// Package auth implements MAROVE's server-side authentication for the sync
// server. It verifies Supabase-issued asymmetric JWTs via JWKS and mints
// short-lived single-use opaque WebSocket tickets. Long-lived JWTs are never
// accepted in WebSocket URLs or query strings.
package auth

import (
	"context"
	"crypto"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"math/big"
	"net/http"
	"strings"
	"sync"
	"time"
)

// ErrUnauthenticated is returned when a request carries no valid identity.
var ErrUnauthenticated = errors.New("unauthenticated")

// ErrForbidden is returned when an authenticated actor lacks required role.
var ErrForbidden = errors.New("forbidden")

// jwtClaims is the subset of Supabase JWT claims we verify.
type jwtClaims struct {
	Issuer    string `json:"iss"`
	Audience  string `json:"aud"`
	Subject   string `json:"sub"`
	Role      string `json:"role"`
	Expires   int64  `json:"exp"`
	NotBefore int64  `json:"nbf"`
	IssuedAt  int64  `json:"iat"`
	SessionID string `json:"sid"`
}

// jwtHeader captures the JWT header for algorithm/key selection.
type jwtHeader struct {
	Algorithm string `json:"alg"`
	KeyID     string `json:"kid"`
	Type      string `json:"typ"`
}

// jwk is a JSON Web Key from the Supabase JWKS endpoint.
type jwk struct {
	Kty string `json:"kty"`
	Kid string `json:"kid"`
	Use string `json:"use"`
	Alg string `json:"alg"`
	N   string `json:"n"`   // RSA modulus
	E   string `json:"e"`   // RSA exponent
	X   string `json:"x"`   // EC x coordinate
	Y   string `json:"y"`   // EC y coordinate
	Crv string `json:"crv"` // EC curve
}

// jwks is the JWKS document.
type jwks struct {
	Keys []jwk `json:"keys"`
}

// Profile is the authoritative actor record loaded from PostgreSQL.
type Profile struct {
	ID           string
	DisplayName  string
	PlatformRole string // "user" or "platform_admin"
	Status       string // "active", "suspended", "banned"
}

// ProfileRepository loads authoritative profile data for JWT verification.
type ProfileRepository interface {
	BySubject(ctx context.Context, subject string) (*Profile, error)
}

// Verifier validates Supabase JWTs and resolves authoritative roles from the
// profile store. It never trusts JWT user_metadata/app_metadata for roles.
type Verifier struct {
	mu          sync.RWMutex
	jwksURL     string
	audience    string
	issuer      string
	httpClient  *http.Client
	cachedKeys  map[string]interface{} // kid -> *rsa.PublicKey or *ecdsa.PublicKey
	cachedAt    time.Time
	profileRepo ProfileRepository
	logger      *slog.Logger
}

// NewVerifier constructs a JWT verifier. It fails closed if the JWKS URL,
// audience, or issuer are empty.
func NewVerifier(jwksURL, audience, issuer string, profileRepo ProfileRepository, logger *slog.Logger) (*Verifier, error) {
	if jwksURL == "" {
		return nil, errors.New("JWKS URL is required")
	}
	if audience == "" {
		return nil, errors.New("JWT audience is required")
	}
	if issuer == "" {
		return nil, errors.New("JWT issuer is required")
	}
	if profileRepo == nil {
		return nil, errors.New("profile repository is required")
	}
	if logger == nil {
		logger = slog.New(slog.NewTextHandler(io.Discard, nil))
	}
	return &Verifier{
		jwksURL:     jwksURL,
		audience:    audience,
		issuer:      issuer,
		httpClient:  &http.Client{Timeout: 10 * time.Second},
		cachedKeys:  make(map[string]interface{}),
		profileRepo: profileRepo,
		logger:      logger,
	}, nil
}

// VerifyToken parses and verifies a Supabase access JWT. It returns the
// authoritative profile on success. It rejects alg:none, HS256, anon, and
// service_role tokens, and verifies signature, issuer, audience, expiry,
// not-before, and clock skew.
func (v *Verifier) VerifyToken(ctx context.Context, token string) (*Profile, error) {
	if token == "" {
		return nil, ErrUnauthenticated
	}

	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		return nil, ErrUnauthenticated
	}

	headerJSON, err := base64.RawURLEncoding.DecodeString(parts[0])
	if err != nil {
		return nil, ErrUnauthenticated
	}
	var header jwtHeader
	if err := json.Unmarshal(headerJSON, &header); err != nil {
		return nil, ErrUnauthenticated
	}

	// Reject insecure algorithms outright.
	switch header.Algorithm {
	case "none", "":
		return nil, errors.New("insecure JWT algorithm")
	case "HS256", "HS384", "HS512":
		return nil, errors.New("symmetric JWT algorithms are not accepted")
	}

	claimsJSON, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return nil, ErrUnauthenticated
	}
	var claims jwtClaims
	if err := json.Unmarshal(claimsJSON, &claims); err != nil {
		return nil, ErrUnauthenticated
	}

	now := time.Now().Unix()
	const skewSeconds = 60
	if claims.Expires != 0 && now-skewSeconds > claims.Expires {
		return nil, errors.New("token expired")
	}
	if claims.NotBefore != 0 && now+skewSeconds < claims.NotBefore {
		return nil, errors.New("token not yet valid")
	}
	if claims.Issuer != v.issuer {
		return nil, errors.New("token issuer mismatch")
	}
	if !audienceMatches(claims.Audience, v.audience) {
		return nil, errors.New("token audience mismatch")
	}
	if claims.Subject == "" {
		return nil, errors.New("token subject is empty")
	}
	if claims.Role != "authenticated" {
		// anon and service_role tokens are never end-user identities.
		return nil, errors.New("token role is not authenticated")
	}

	pubKey, err := v.publicKey(header.KeyID, header.Algorithm)
	if err != nil {
		return nil, fmt.Errorf("resolve signing key: %w", err)
	}

	if err := verifySignature(header.Algorithm, pubKey, parts[0], parts[1], parts[2]); err != nil {
		return nil, ErrUnauthenticated
	}

	profile, err := v.profileRepo.BySubject(ctx, claims.Subject)
	if err != nil {
		return nil, fmt.Errorf("load profile: %w", err)
	}
	if profile == nil {
		return nil, ErrUnauthenticated
	}
	if profile.Status != "active" {
		return nil, errors.New("profile is not active")
	}
	return profile, nil
}

// TicketIssuer mints short-lived single-use WS tickets for authenticated
// actors. It is used by the POST /v1/auth/ws-ticket handler.
type TicketIssuer struct {
	verifier *Verifier
	tickets  *TicketStore
	logger   *slog.Logger
}

func NewTicketIssuer(verifier *Verifier, tickets *TicketStore, logger *slog.Logger) *TicketIssuer {
	if logger == nil {
		logger = slog.New(slog.NewTextHandler(io.Discard, nil))
	}
	return &TicketIssuer{verifier: verifier, tickets: tickets, logger: logger}
}

// ticketResponse is the body of POST /v1/auth/ws-ticket.
type ticketResponse struct {
	Ticket    string    `json:"ticket"`
	ExpiresAt time.Time `json:"expires_at"`
}

// ServeHTTP handles POST /v1/auth/ws-ticket. It verifies the Bearer JWT,
// resolves the authoritative profile, mints a 30s single-use ticket, and
// returns it. It never logs the ticket or JWT.
func (ti *TicketIssuer) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		w.WriteHeader(http.StatusMethodNotAllowed)
		_, _ = w.Write([]byte(`{"error":"method not allowed"}`))
		return
	}

	token, ok := bearerToken(r)
	if !ok {
		writeJSONErr(w, http.StatusUnauthorized, "unauthenticated")
		return
	}

	profile, err := ti.verifier.VerifyToken(r.Context(), token)
	if err != nil {
		writeJSONErr(w, http.StatusUnauthorized, "unauthenticated")
		return
	}

	// Reject banned/suspended (already checked in VerifyToken, but re-check
	// status for defense in depth).
	if profile.Status != "active" {
		writeJSONErr(w, http.StatusForbidden, "forbidden")
		return
	}

	// The Origin is bound to the ticket so a ticket minted for one origin
	// cannot be replayed from another.
	origin := r.Header.Get("Origin")
	if origin == "" {
		writeJSONErr(w, http.StatusBadRequest, "origin header is required")
		return
	}

	// sessionID from JWT sid claim if available; we don't parse it here, so
	// bind to the profile ID. The store binds userID = profile.ID.
	ticket, expiresAt, err := ti.tickets.Mint(profile.ID, profile.ID, origin)
	if err != nil {
		ti.logger.Error("ticket mint failed", "error", err)
		writeJSONErr(w, http.StatusInternalServerError, "internal error")
		return
	}

	writeJSON(w, http.StatusOK, ticketResponse{Ticket: ticket, ExpiresAt: expiresAt.UTC()})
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

func writeJSONErr(w http.ResponseWriter, status int, msg string) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_, _ = fmt.Fprintf(w, `{"error":"%s"}\n`, msg)
}

func writeJSON(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body)
}

// publicKey returns the JWKS public key for kid, refreshing the cache if stale
// or missing. It is safe for concurrent use.
func (v *Verifier) publicKey(kid, alg string) (interface{}, error) {
	v.mu.RLock()
	key, ok := v.cachedKeys[kid]
	v.mu.RUnlock()
	if ok && time.Since(v.cachedAt) < 5*time.Minute {
		return key, nil
	}

	v.mu.Lock()
	defer v.mu.Unlock()
	if key, ok := v.cachedKeys[kid]; ok && time.Since(v.cachedAt) < 5*time.Minute {
		return key, nil
	}

	keys, err := v.fetchJWKS()
	if err != nil {
		return nil, err
	}
	for _, jwk := range keys {
		if jwk.Kid == kid && jwk.Alg == alg {
			pubKey, err := jwkToPublicKey(jwk)
			if err != nil {
				continue
			}
			v.cachedKeys[kid] = pubKey
			v.cachedAt = time.Now()
			return pubKey, nil
		}
	}
	return nil, errors.New("signing key not found in JWKS")
}

func (v *Verifier) fetchJWKS() ([]jwk, error) {
	resp, err := v.httpClient.Get(v.jwksURL)
	if err != nil {
		return nil, fmt.Errorf("fetch JWKS: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("JWKS endpoint returned %s", resp.Status)
	}
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, fmt.Errorf("read JWKS: %w", err)
	}
	var doc jwks
	if err := json.Unmarshal(body, &doc); err != nil {
		return nil, fmt.Errorf("parse JWKS: %w", err)
	}
	return doc.Keys, nil
}

func audienceClaims(claimsAudience string) []string {
	if strings.HasPrefix(claimsAudience, "[") {
		var arr []string
		if err := json.Unmarshal([]byte(claimsAudience), &arr); err == nil {
			return arr
		}
	}
	return []string{claimsAudience}
}

func audienceMatches(claimsAudience, expected string) bool {
	for _, aud := range audienceClaims(claimsAudience) {
		if aud == expected {
			return true
		}
	}
	return false
}

func jwkToPublicKey(j jwk) (interface{}, error) {
	switch j.Kty {
	case "RSA":
		if j.N == "" || j.E == "" {
			return nil, errors.New("RSA JWK missing n or e")
		}
		nBytes, err := base64.RawURLEncoding.DecodeString(j.N)
		if err != nil {
			return nil, err
		}
		eBytes, err := base64.RawURLEncoding.DecodeString(j.E)
		if err != nil {
			return nil, err
		}
		n := new(big.Int).SetBytes(nBytes)
		e := new(big.Int).SetBytes(eBytes)
		return &rsa.PublicKey{N: n, E: int(e.Int64())}, nil
	case "EC":
		if j.X == "" || j.Y == "" || j.Crv == "" {
			return nil, errors.New("EC JWK missing x, y, or crv")
		}
		var curve elliptic.Curve
		switch j.Crv {
		case "P-256":
			curve = elliptic.P256()
		case "P-384":
			curve = elliptic.P384()
		case "P-521":
			curve = elliptic.P521()
		default:
			return nil, fmt.Errorf("unsupported EC curve %q", j.Crv)
		}
		xBytes, err := base64.RawURLEncoding.DecodeString(j.X)
		if err != nil {
			return nil, err
		}
		yBytes, err := base64.RawURLEncoding.DecodeString(j.Y)
		if err != nil {
			return nil, err
		}
		x := new(big.Int).SetBytes(xBytes)
		y := new(big.Int).SetBytes(yBytes)
		return &ecdsa.PublicKey{Curve: curve, X: x, Y: y}, nil
	default:
		return nil, fmt.Errorf("unsupported JWK key type %q", j.Kty)
	}
}

func verifySignature(alg string, pubKey interface{}, headerB64, payloadB64, sigB64 string) error {
	signingInput := []byte(headerB64 + "." + payloadB64)
	sig, err := base64.RawURLEncoding.DecodeString(sigB64)
	if err != nil {
		return ErrUnauthenticated
	}
	switch alg {
	case "RS256":
		rsaKey, ok := pubKey.(*rsa.PublicKey)
		if !ok {
			return ErrUnauthenticated
		}
		h := sha256.New()
		h.Write(signingInput)
		if err := rsa.VerifyPKCS1v15(rsaKey, crypto.SHA256, h.Sum(nil), sig); err != nil {
			return ErrUnauthenticated
		}
		return nil
	case "ES256":
		ecdsaKey, ok := pubKey.(*ecdsa.PublicKey)
		if !ok {
			return ErrUnauthenticated
		}
		h := sha256.New()
		h.Write(signingInput)
		digest := h.Sum(nil)
		r := new(big.Int).SetBytes(sig[:len(sig)/2])
		s := new(big.Int).SetBytes(sig[len(sig)/2:])
		if !ecdsa.Verify(ecdsaKey, digest, r, s) {
			return ErrUnauthenticated
		}
		return nil
	default:
		return errors.New("unsupported JWT algorithm")
	}
}
