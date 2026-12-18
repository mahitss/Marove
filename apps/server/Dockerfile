# syntax=docker/dockerfile:1

# --- Build stage: compile static Go binaries ---------------------------------
FROM golang:1.27.5-alpine AS build

WORKDIR /src

# Download module dependencies before copying source for better layer caching.
COPY go.mod go.sum ./
RUN go mod download

COPY cmd ./cmd
COPY internal ./internal

# Static binaries run on the minimal distroless runtime without libc.
RUN CGO_ENABLED=0 GOOS=linux go build -trimpath -ldflags="-s -w" -o /out/marove ./cmd/marove \
 && CGO_ENABLED=0 GOOS=linux go build -trimpath -ldflags="-s -w" -o /out/migrate ./cmd/migrate

# --- Runtime stage: minimal, non-root, no shell or package manager ----------
FROM gcr.io/distroless/static-debian12:nonroot

COPY --from=build /out/marove /marove
COPY --from=build /out/migrate /migrate

# Run as the unprivileged nonroot user (UID/GID 65532).
USER nonroot:nonroot

WORKDIR /

# The server reads PORT (default 8080) and listens on all interfaces.
EXPOSE 8080

# Server is the default entrypoint. The migrator is never run on container
# start and must be invoked explicitly with --entrypoint /migrate.
ENTRYPOINT ["/marove"]
