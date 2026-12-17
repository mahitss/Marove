package auth

import (
	"context"
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"
)

func TestVerifyTokenRejectsEmpty(t *testing.T) {
	v := &Verifier{}
	if _, err := v.VerifyToken(context.Background(), ""); !errors.Is(err, ErrUnauthenticated) {
		t.Fatalf("empty token = %v, want ErrUnauthenticated", err)
	}
}

func TestVerifyTokenRejectsMalformed(t *testing.T) {
	v := &Verifier{}
	for _, bad := range []string{"not-a-jwt", "a.b", "a.b.c.d"} {
		if _, err := v.VerifyToken(context.Background(), bad); !errors.Is(err, ErrUnauthenticated) {
			t.Fatalf("token %q = %v, want ErrUnauthenticated", bad, err)
		}
	}
}

func TestVerifyTokenRejectsNoneAndHS256(t *testing.T) {
	v := &Verifier{}
	none := makeJWT(t, map[string]any{"alg": "none", "typ": "JWT"}, map[string]any{})
	if _, err := v.VerifyToken(context.Background(), none); err == nil {
		t.Fatalf("alg:none = %v, want error", err)
	}
	hs := makeJWT(t, map[string]any{"alg": "HS256", "typ": "JWT"}, map[string]any{})
	if _, err := v.VerifyToken(context.Background(), hs); err == nil {
		t.Fatalf("HS256 = %v, want error", err)
	}
}

func TestVerifyTokenRejectsExpired(t *testing.T) {
	priv := mustRSA(t)
	ts := jwkTestServer(t, &priv.PublicKey, "kid1")
	defer ts.Close()
	v := &Verifier{
		issuer:     ts.URL + "/.well-known/jwks.json",
		audience:   "authenticated",
		httpClient: ts.Client(),
	}
	expired := makeSignedJWT(t, priv, map[string]any{"alg": "RS256", "kid": "kid1", "typ": "JWT"},
		map[string]any{
			"iss":  ts.URL + "/.well-known/jwks.json",
			"aud":  "authenticated",
			"sub":  "user-1",
			"role": "authenticated",
			"exp":  time.Now().Add(-time.Hour).Unix(),
		})
	if _, err := v.VerifyToken(context.Background(), expired); err == nil {
		t.Fatalf("expired = %v, want error", err)
	}
}

func TestVerifyTokenRejectsWrongIssuerAudience(t *testing.T) {
	priv := mustRSA(t)
	ts := jwkTestServer(t, &priv.PublicKey, "kid1")
	defer ts.Close()
	goodIss := ts.URL + "/.well-known/jwks.json"
	v := &Verifier{
		issuer:     goodIss,
		audience:   "authenticated",
		httpClient: ts.Client(),
	}
	cases := map[string]struct {
		iss, aud string
	}{
		"wrong iss": {"https://evil.supabase.co/auth/v1", "authenticated"},
		"wrong aud": {goodIss, "other"},
	}
	for name, tc := range cases {
		tok := makeSignedJWT(t, priv, map[string]any{"alg": "RS256", "kid": "kid1", "typ": "JWT"},
			map[string]any{
				"iss": tc.iss, "aud": tc.aud, "sub": "user-1", "role": "authenticated",
				"exp": time.Now().Add(time.Hour).Unix(),
			})
		if _, err := v.VerifyToken(context.Background(), tok); err == nil {
			t.Fatalf("%s = %v, want error", name, err)
		}
	}
}

func TestVerifyTokenRejectsAnonAndServiceRole(t *testing.T) {
	priv := mustRSA(t)
	ts := jwkTestServer(t, &priv.PublicKey, "kid1")
	defer ts.Close()
	v := &Verifier{
		issuer:     ts.URL + "/.well-known/jwks.json",
		audience:   "authenticated",
		httpClient: ts.Client(),
	}
	for _, role := range []string{"anon", "service_role"} {
		tok := makeSignedJWT(t, priv, map[string]any{"alg": "RS256", "kid": "kid1", "typ": "JWT"},
			map[string]any{
				"iss":  ts.URL + "/.well-known/jwks.json",
				"aud":  "authenticated",
				"sub":  "user-1",
				"role": role,
				"exp":  time.Now().Add(time.Hour).Unix(),
			})
		if _, err := v.VerifyToken(context.Background(), tok); err == nil {
			t.Fatalf("role %q = %v, want error", role, err)
		}
	}
}

func TestVerifyTokenAcceptsValid(t *testing.T) {
	priv := mustRSA(t)
	ts := jwkTestServer(t, &priv.PublicKey, "kid1")
	defer ts.Close()
	repo := &testProfileRepo{profiles: map[string]*Profile{
		"user-1": {ID: "user-1", DisplayName: "Alice", PlatformRole: "user", Status: "active"},
	}}
	v := &Verifier{
		jwksURL:     ts.URL + "/.well-known/jwks.json",
		issuer:      ts.URL + "/.well-known/jwks.json",
		audience:    "authenticated",
		httpClient:  ts.Client(),
		cachedKeys:  map[string]interface{}{"kid1": &priv.PublicKey},
		cachedAt:    time.Now(),
		profileRepo: repo,
	}
	tok := makeSignedJWT(t, priv, map[string]any{"alg": "RS256", "kid": "kid1", "typ": "JWT"},
		map[string]any{
			"iss":  ts.URL + "/.well-known/jwks.json",
			"aud":  "authenticated",
			"sub":  "user-1",
			"role": "authenticated",
			"exp":  time.Now().Add(time.Hour).Unix(),
		})
	p, err := v.VerifyToken(context.Background(), tok)
	if err != nil {
		t.Fatalf("valid token = %v, want success", err)
	}
	if p.ID != "user-1" || p.PlatformRole != "user" {
		t.Fatalf("profile = %+v, want user-1/user", p)
	}
}

func TestVerifyTokenRejectsSuspendedProfile(t *testing.T) {
	priv := mustRSA(t)
	ts := jwkTestServer(t, &priv.PublicKey, "kid1")
	defer ts.Close()
	repo := &testProfileRepo{profiles: map[string]*Profile{
		"user-1": {ID: "user-1", PlatformRole: "user", Status: "suspended"},
	}}
	v := &Verifier{
		jwksURL:     ts.URL + "/.well-known/jwks.json",
		issuer:      ts.URL + "/.well-known/jwks.json",
		audience:    "authenticated",
		httpClient:  ts.Client(),
		cachedKeys:  map[string]interface{}{"kid1": &priv.PublicKey},
		cachedAt:    time.Now(),
		profileRepo: repo,
	}
	tok := makeSignedJWT(t, priv, map[string]any{"alg": "RS256", "kid": "kid1", "typ": "JWT"},
		map[string]any{
			"iss":  ts.URL + "/.well-known/jwks.json",
			"aud":  "authenticated",
			"sub":  "user-1",
			"role": "authenticated",
			"exp":  time.Now().Add(time.Hour).Unix(),
		})
	if _, err := v.VerifyToken(context.Background(), tok); err == nil {
		t.Fatalf("suspended = %v, want error", err)
	}
}

func TestTicketSingleUseAndExpiry(t *testing.T) {
	store := NewTicketStore()
	ticket, exp, err := store.Mint("user-1", "sess-1", "https://app.example.com")
	if err != nil {
		t.Fatalf("Mint = %v, want success", err)
	}
	if ticket == "" || exp.IsZero() || !exp.After(time.Now()) {
		t.Fatalf("Mint returned ticket=%q exp=%v, want non-empty future", ticket, exp)
	}

	userID, sessionID, origin, err := store.Consume(ticket)
	if err != nil {
		t.Fatalf("first Consume = %v, want success", err)
	}
	if userID != "user-1" || sessionID != "sess-1" || origin != "https://app.example.com" {
		t.Fatalf("consume = %q %q %q, want bound values", userID, sessionID, origin)
	}

	if _, _, _, err := store.Consume(ticket); !errors.Is(err, ErrTicketInvalid) {
		t.Fatalf("replay = %v, want ErrTicketInvalid", err)
	}
	if _, _, _, err := store.Consume(""); !errors.Is(err, ErrTicketInvalid) {
		t.Fatalf("empty = %v, want ErrTicketInvalid", err)
	}
	if _, _, _, err := store.Consume("totally-unknown-ticket"); !errors.Is(err, ErrTicketInvalid) {
		t.Fatalf("unknown = %v, want ErrTicketInvalid", err)
	}
	// Consume removes the entry immediately; Len is 0 until sweep.
	if store.Len() != 0 {
		t.Fatalf("Len after consume = %d, want 0", store.Len())
	}
}

func TestTicketSweepRemovesConsumed(t *testing.T) {
	store := NewTicketStore()
	ticket, _, err := store.Mint("u", "s", "https://x")
	if err != nil {
		t.Fatalf("mint = %v", err)
	}
	if _, _, _, err := store.Consume(ticket); err != nil {
		t.Fatalf("consume = %v", err)
	}
	store.Sweep()
	if store.Len() != 0 {
		t.Fatalf("Len after sweep = %d, want 0", store.Len())
	}
}

// ---------- test helpers ----------

func jwkTestServer(t *testing.T, pub *rsa.PublicKey, kid string) *httptest.Server {
	t.Helper()
	jwkEntry := rsaJWK(pub, kid)
	mux := http.NewServeMux()
	mux.HandleFunc("/.well-known/jwks.json", func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(jwks{Keys: []jwk{jwkEntry}})
	})
	return httptest.NewServer(mux)
}

func rsaJWK(pub *rsa.PublicKey, kid string) jwk {
	nBytes := pub.N.Bytes()
	if len(nBytes) > 0 && nBytes[0] == 0 {
		nBytes = nBytes[1:]
	}
	eBytes := encodeInt(uint64(pub.E))
	return jwk{
		Kty: "RSA", Kid: kid, Use: "sig", Alg: "RS256",
		N: base64.RawURLEncoding.EncodeToString(nBytes),
		E: base64.RawURLEncoding.EncodeToString(eBytes),
	}
}

func encodeInt(n uint64) []byte {
	var b []byte
	for n > 0 {
		b = append([]byte{byte(n & 0xff)}, b...)
		n >>= 8
	}
	if len(b) == 0 {
		b = []byte{0}
	}
	return b
}

func mustRSA(t *testing.T) *rsa.PrivateKey {
	t.Helper()
	priv, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatalf("generate RSA: %v", err)
	}
	return priv
}

func makeJWT(t *testing.T, header, claims map[string]any) string {
	return signJWT(t, nil, header, claims)
}

func makeSignedJWT(t *testing.T, priv *rsa.PrivateKey, header, claims map[string]any) string {
	return signJWT(t, priv, header, claims)
}

func signJWT(t *testing.T, priv *rsa.PrivateKey, header, claims map[string]any) string {
	t.Helper()
	h, _ := json.Marshal(header)
	c, _ := json.Marshal(claims)
	signingInput := base64.RawURLEncoding.EncodeToString(h) + "." + base64.RawURLEncoding.EncodeToString(c)
	var sig []byte
	if priv != nil {
		h2 := sha256.New()
		h2.Write([]byte(signingInput))
		sig, _ = rsa.SignPKCS1v15(rand.Reader, priv, crypto.SHA256, h2.Sum(nil))
	}
	sigB64 := base64.RawURLEncoding.EncodeToString(sig)
	return signingInput + "." + sigB64
}

type testProfileRepo struct {
	profiles map[string]*Profile
	mu       sync.Mutex
}

func (r *testProfileRepo) BySubject(ctx context.Context, subject string) (*Profile, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.profiles[subject], nil
}
