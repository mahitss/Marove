package config

import (
	"slices"
	"testing"
)

func mapLookup(values map[string]string) LookupFunc {
	return func(key string) (string, bool) {
		value, ok := values[key]
		return value, ok
	}
}

func validProductionEnv() map[string]string {
	return map[string]string{
		"APP_ENV":         "production",
		"PORT":            "8080",
		"ALLOWED_ORIGINS": "https://app.example.com",
	}
}

func TestLoadFromValid(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name        string
		env         map[string]string
		wantEnv     string
		wantPort    int
		wantOrigins []string
	}{
		{
			name: "production defaults port",
			env: map[string]string{
				"APP_ENV":         "production",
				"ALLOWED_ORIGINS": "https://App.Example.com, https://player.example.com:8443",
			},
			wantEnv:     EnvProduction,
			wantPort:    DefaultPort,
			wantOrigins: []string{"https://app.example.com", "https://player.example.com:8443"},
		},
		{
			name: "development localhost with explicit port",
			env: map[string]string{
				"APP_ENV":         "development",
				"PORT":            "9090",
				"ALLOWED_ORIGINS": "http://localhost:3000",
			},
			wantEnv:     EnvDevelopment,
			wantPort:    9090,
			wantOrigins: []string{"http://localhost:3000"},
		},
		{
			name: "empty port falls back to default",
			env: map[string]string{
				"APP_ENV":         "production",
				"PORT":            "",
				"ALLOWED_ORIGINS": "https://app.example.com",
			},
			wantEnv:     EnvProduction,
			wantPort:    DefaultPort,
			wantOrigins: []string{"https://app.example.com"},
		},
		{
			name: "development permits https and loopback",
			env: map[string]string{
				"APP_ENV":         "development",
				"PORT":            "3001",
				"ALLOWED_ORIGINS": "https://app.example.com,http://localhost:3000,http://127.0.0.1:3000",
			},
			wantEnv:     EnvDevelopment,
			wantPort:    3001,
			wantOrigins: []string{"https://app.example.com", "http://localhost:3000", "http://127.0.0.1:3000"},
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			cfg, err := LoadFrom(mapLookup(tc.env))
			if err != nil {
				t.Fatalf("LoadFrom returned error: %v", err)
			}
			if cfg.AppEnv != tc.wantEnv {
				t.Fatalf("AppEnv = %q, want %q", cfg.AppEnv, tc.wantEnv)
			}
			if cfg.Port != tc.wantPort {
				t.Fatalf("Port = %d, want %d", cfg.Port, tc.wantPort)
			}
			if !slices.Equal(cfg.AllowedOrigins, tc.wantOrigins) {
				t.Fatalf("AllowedOrigins = %v, want %v", cfg.AllowedOrigins, tc.wantOrigins)
			}
		})
	}
}

func TestLoadFromRejectsMissingOrEmptyAllowedOrigins(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name    string
		origins *string
	}{
		{name: "missing", origins: nil},
		{name: "empty", origins: stringPtr("")},
		{name: "whitespace", origins: stringPtr("   ")},
		{name: "comma only", origins: stringPtr(",")},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			env := validProductionEnv()
			if tc.origins == nil {
				delete(env, "ALLOWED_ORIGINS")
			} else {
				env["ALLOWED_ORIGINS"] = *tc.origins
			}
			cfg, err := LoadFrom(mapLookup(env))
			if err == nil {
				t.Fatalf("LoadFrom = %+v, want error", cfg)
			}
		})
	}
}

func TestLoadFromRejectsWildcardAllowedOrigins(t *testing.T) {
	t.Parallel()

	values := []string{
		"*",
		"https://*.example.com",
		"https://app.example.com/*",
		"https://app?.example.com",
		"https://app[0].example.com",
		"https://app.example.com,*",
	}
	for _, value := range values {
		t.Run(value, func(t *testing.T) {
			t.Parallel()
			env := validProductionEnv()
			env["ALLOWED_ORIGINS"] = value
			cfg, err := LoadFrom(mapLookup(env))
			if err == nil {
				t.Fatalf("LoadFrom with ALLOWED_ORIGINS=%q = %+v, want error", value, cfg)
			}
		})
	}
}

func TestLoadFromRejectsMalformedAllowedOrigins(t *testing.T) {
	t.Parallel()

	values := []string{
		"not-a-url",
		"https://",
		"https://app.example.com/path",
		"https://app.example.com/",
		"https://user:pass@app.example.com",
		"https://user@app.example.com",
		"https://app.example.com?x=1",
		"https://app.example.com#frag",
		"https://app.example.com:0",
		"https://app.example.com:65536",
		"https://app.example.com:abc",
		"https://app.example.com:443:8443",
		"https://app..example.com",
		"https://app.example.com,",
		",https://app.example.com",
		"https://app.example.com,,https://player.example.com",
		"ftp://app.example.com",
		"ws://app.example.com",
		"https://[::1]:8443",
		"https://app.example.com,https://app.example.com",
		"https://app.example.com,HTTPS://APP.EXAMPLE.COM",
	}
	for _, value := range values {
		t.Run(value, func(t *testing.T) {
			t.Parallel()
			env := validProductionEnv()
			env["ALLOWED_ORIGINS"] = value
			cfg, err := LoadFrom(mapLookup(env))
			if err == nil {
				t.Fatalf("LoadFrom with ALLOWED_ORIGINS=%q = %+v, want error", value, cfg)
			}
		})
	}
}

func TestProductionRejectsHTTPOrigins(t *testing.T) {
	t.Parallel()

	values := []string{
		"http://app.example.com",
		"http://localhost:3000",
		"http://127.0.0.1:3000",
		"https://app.example.com,http://app.example.com",
		"http://app.example.com,http://localhost:3000",
	}
	for _, value := range values {
		t.Run(value, func(t *testing.T) {
			t.Parallel()
			env := validProductionEnv()
			env["ALLOWED_ORIGINS"] = value
			cfg, err := LoadFrom(mapLookup(env))
			if err == nil {
				t.Fatalf("production LoadFrom with ALLOWED_ORIGINS=%q = %+v, want error", value, cfg)
			}
		})
	}
}

func TestDevelopmentRejectsNonLoopbackHTTPOrigins(t *testing.T) {
	t.Parallel()

	values := []string{
		"http://app.example.com",
		"http://localhost.evil.example:3000",
		"http://127.0.0.1.evil.example:3000",
		"http://192.168.1.10:3000",
		"http://0.0.0.0:3000",
	}
	for _, value := range values {
		t.Run(value, func(t *testing.T) {
			t.Parallel()
			env := map[string]string{
				"APP_ENV":         "development",
				"ALLOWED_ORIGINS": value,
			}
			cfg, err := LoadFrom(mapLookup(env))
			if err == nil {
				t.Fatalf("development LoadFrom with ALLOWED_ORIGINS=%q = %+v, want error", value, cfg)
			}
		})
	}
}

func TestLoadFromRejectsInvalidAppEnvAndPort(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name string
		env  map[string]string
	}{
		{name: "missing APP_ENV", env: map[string]string{"ALLOWED_ORIGINS": "https://app.example.com"}},
		{name: "empty APP_ENV", env: map[string]string{"APP_ENV": "", "ALLOWED_ORIGINS": "https://app.example.com"}},
		{name: "unknown APP_ENV", env: map[string]string{"APP_ENV": "staging", "ALLOWED_ORIGINS": "https://app.example.com"}},
		{name: "port zero", env: map[string]string{"APP_ENV": "production", "PORT": "0", "ALLOWED_ORIGINS": "https://app.example.com"}},
		{name: "port too high", env: map[string]string{"APP_ENV": "production", "PORT": "65536", "ALLOWED_ORIGINS": "https://app.example.com"}},
		{name: "port negative", env: map[string]string{"APP_ENV": "production", "PORT": "-1", "ALLOWED_ORIGINS": "https://app.example.com"}},
		{name: "port non-numeric", env: map[string]string{"APP_ENV": "production", "PORT": "http", "ALLOWED_ORIGINS": "https://app.example.com"}},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			cfg, err := LoadFrom(mapLookup(tc.env))
			if err == nil {
				t.Fatalf("LoadFrom = %+v, want error", cfg)
			}
		})
	}
}

func TestLoadFromRejectsNilLookup(t *testing.T) {
	t.Parallel()
	if cfg, err := LoadFrom(nil); err == nil {
		t.Fatalf("LoadFrom(nil) = %+v, want error", cfg)
	}
}

func stringPtr(value string) *string {
	return &value
}
