// Package config loads and validates the MAROVE sync server configuration.
// Startup validation is fail-closed: missing or unsafe values return an error
// and the process must not start.
package config

import (
	"errors"
	"fmt"
	"os"
	"strconv"
	"strings"

	"github.com/mahitss/Marove/apps/server/internal/security"
)

const (
	EnvDevelopment = "development"
	EnvProduction  = "production"
	DefaultPort    = 8080
)

// Config is the validated runtime configuration for the sync server.
type Config struct {
	AppEnv         string
	Port           int
	AllowedOrigins []string
}

// LookupFunc matches os.LookupEnv and is injectable for tests.
type LookupFunc func(string) (string, bool)

// Load reads configuration from the process environment.
func Load() (Config, error) {
	return LoadFrom(os.LookupEnv)
}

// LoadFrom validates APP_ENV, PORT, and ALLOWED_ORIGINS using lookup.
//
// APP_ENV must be "development" or "production". PORT defaults to 8080 when
// unset or empty and must otherwise be an integer in [1, 65535].
// ALLOWED_ORIGINS is required, comma-separated, and every entry must be a valid
// exact scheme://host[:port] origin. http:// is rejected in production.
func LoadFrom(lookup LookupFunc) (Config, error) {
	if lookup == nil {
		return Config{}, errors.New("environment lookup function is nil")
	}

	rawEnv, _ := lookup("APP_ENV")
	appEnv := strings.ToLower(strings.TrimSpace(rawEnv))
	switch appEnv {
	case EnvDevelopment, EnvProduction:
	default:
		return Config{}, fmt.Errorf("APP_ENV must be %q or %q", EnvDevelopment, EnvProduction)
	}
	production := appEnv == EnvProduction

	port := DefaultPort
	if rawPort, ok := lookup("PORT"); ok && strings.TrimSpace(rawPort) != "" {
		parsed, err := strconv.Atoi(strings.TrimSpace(rawPort))
		if err != nil || parsed < 1 || parsed > 65535 {
			return Config{}, errors.New("PORT must be an integer between 1 and 65535")
		}
		port = parsed
	}

	rawOrigins, ok := lookup("ALLOWED_ORIGINS")
	if !ok || strings.TrimSpace(rawOrigins) == "" {
		return Config{}, errors.New("ALLOWED_ORIGINS is required and must contain at least one exact origin")
	}

	parts := strings.Split(rawOrigins, ",")
	origins := make([]string, 0, len(parts))
	seen := make(map[string]struct{}, len(parts))
	for _, part := range parts {
		candidate := strings.TrimSpace(part)
		if candidate == "" {
			return Config{}, errors.New("ALLOWED_ORIGINS contains an empty entry")
		}
		normalized, err := security.NormalizeOrigin(candidate, production)
		if err != nil {
			return Config{}, fmt.Errorf("ALLOWED_ORIGINS entry %q is invalid: %w", candidate, err)
		}
		if _, duplicate := seen[normalized]; duplicate {
			return Config{}, fmt.Errorf("ALLOWED_ORIGINS contains duplicate origin %q", normalized)
		}
		seen[normalized] = struct{}{}
		origins = append(origins, normalized)
	}

	return Config{
		AppEnv:         appEnv,
		Port:           port,
		AllowedOrigins: origins,
	}, nil
}
