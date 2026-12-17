package db

import (
	"testing"
)

func TestMaxConnsForClamps(t *testing.T) {
	if got := MaxConnsFor(0); got != DefaultMaxConns {
		t.Fatalf("MaxConnsFor(0) = %d, want default %d", got, DefaultMaxConns)
	}
	if got := MaxConnsFor(6); got != 6 {
		t.Fatalf("MaxConnsFor(6) = %d, want 6", got)
	}
	if got := MaxConnsFor(8); got != HardMaxConns {
		t.Fatalf("MaxConnsFor(8) = %d, want hard cap %d", got, HardMaxConns)
	}
	if got := MaxConnsFor(100); got != HardMaxConns {
		t.Fatalf("MaxConnsFor(100) = %d, want hard cap %d", got, HardMaxConns)
	}
	if got := MaxConnsFor(-1); got != DefaultMaxConns {
		t.Fatalf("MaxConnsFor(-1) = %d, want default %d", got, DefaultMaxConns)
	}
}
