package main

import (
	"bufio"
	"context"
	"crypto/subtle"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"sync/atomic"
	"syscall"
	"time"
)

type GatewayConfig struct {
	Listen        string
	Token         string
	Upstreams     []string
	WebhookSecret string
	Cooldown      time.Duration
	ParentWatch   bool
}

type GatewayServer struct {
	cfg             GatewayConfig
	startedAt       time.Time
	pool            *UpstreamPool
	hub             *EventHub
	mux             *http.ServeMux
	eventsPublished atomic.Int64
}

func newGatewayServer(cfg GatewayConfig) *GatewayServer {
	s := &GatewayServer{
		cfg:       cfg,
		startedAt: time.Now(),
		pool:      newUpstreamPool(cfg.Upstreams, cfg.Cooldown),
		hub:       newEventHub(),
		mux:       http.NewServeMux(),
	}
	s.mux.HandleFunc("/healthz", s.handleHealthz)
	s.mux.HandleFunc("/v1/status", s.withAuth(s.handleStatus))
	s.mux.HandleFunc("/v1/broadcast", s.withAuth(s.handleBroadcast))
	s.mux.HandleFunc("/v1/proxy", s.withAuth(s.pool.handleProxy))
	s.mux.HandleFunc("/v1/events", s.withAuth(s.handleEvents))
	s.mux.HandleFunc("/v1/webhook/", s.withAuth(s.handleWebhook))
	return s
}

func (s *GatewayServer) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	s.mux.ServeHTTP(w, r)
}

func (s *GatewayServer) checkAuth(r *http.Request) bool {
	if s.cfg.Token == "" {
		return true
	}
	candidate := r.Header.Get("X-Aether-Gateway-Token")
	if candidate == "" {
		auth := r.Header.Get("Authorization")
		if len(auth) > 7 && strings.EqualFold(auth[:7], "Bearer ") {
			candidate = strings.TrimSpace(auth[7:])
		}
	}
	if candidate == "" {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(candidate), []byte(s.cfg.Token)) == 1
}

func (s *GatewayServer) withAuth(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !s.checkAuth(r) {
			writeJSON(w, http.StatusUnauthorized, map[string]any{"ok": false, "error": "unauthorized"})
			return
		}
		next(w, r)
	}
}

func (s *GatewayServer) handleHealthz(w http.ResponseWriter, r *http.Request) {
	now := time.Now()
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":            true,
		"service":       "aether-gateway",
		"uptimeMs":      now.Sub(s.startedAt).Milliseconds(),
		"activeStreams": s.pool.activeStreams.Load(),
		"subscribers":   s.hub.subscriberCount(),
		"upstreams":     s.pool.statuses(now),
	})
}

func (s *GatewayServer) handleEvents(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"ok": false, "error": "method not allowed"})
		return
	}
	s.hub.serveSSE(w, r)
}

func (s *GatewayServer) handleWebhook(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"ok": false, "error": "method not allowed"})
		return
	}
	hookID := strings.TrimPrefix(r.URL.Path, "/v1/webhook/")
	hookID = strings.TrimSpace(strings.Trim(hookID, "/"))
	if hookID == "" {
		writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "missing webhook id"})
		return
	}

	body, err := io.ReadAll(io.LimitReader(r.Body, 4*1024*1024))
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "failed to read webhook body"})
		return
	}

	if s.cfg.WebhookSecret != "" {
		sig := r.Header.Get("X-Hub-Signature-256")
		if sig == "" {
			sig = r.Header.Get("X-Webhook-Signature")
		}
		if !verifyHMACSHA256(s.cfg.WebhookSecret, body, sig) {
			writeJSON(w, http.StatusUnauthorized, map[string]any{"ok": false, "error": "invalid webhook signature"})
			return
		}
	}

	var parsed any
	if len(body) > 0 {
		if err := json.Unmarshal(body, &parsed); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "webhook body must be valid JSON"})
			return
		}
	} else {
		parsed = map[string]any{}
	}

	sanitizedHeaders := sanitizeHeaders(r.Header)
	sanitizedPayload := redactPayload(parsed)

	s.publishEvent(GatewayEvent{
		Type:      "webhook",
		ID:        hookID,
		Timestamp: time.Now().UnixMilli(),
		Data: map[string]any{
			"webhookId": hookID,
			"headers":   sanitizedHeaders,
			"payload":   sanitizedPayload,
		},
	})

	writeJSON(w, http.StatusOK, map[string]any{
		"ok":       true,
		"id":       hookID,
		"redacted": true,
	})
}

func splitUpstreams(raw string) []string {
	if strings.TrimSpace(raw) == "" {
		return nil
	}
	parts := strings.Split(raw, ",")
	out := make([]string, 0, len(parts))
	for _, p := range parts {
		if t := strings.TrimSpace(p); t != "" {
			out = append(out, t)
		}
	}
	return out
}

func main() {
	listen := flag.String("listen", "127.0.0.1:0", "Address to listen on")
	token := flag.String("token", os.Getenv("AETHER_GATEWAY_TOKEN"), "Optional bearer auth token")
	upstreamsRaw := flag.String("upstreams", "", "Comma-separated upstream base URLs")
	webhookSecret := flag.String("webhook-secret", os.Getenv("AETHER_WEBHOOK_SECRET"), "Optional HMAC-SHA256 webhook secret")
	cooldownMs := flag.Int("cooldown-ms", 15000, "Upstream circuit-breaker cooldown in ms")
	parentWatch := flag.Bool("parent-watch", false, "Exit gracefully when stdin reaches EOF")
	flag.Parse()

	cfg := GatewayConfig{
		Listen:        *listen,
		Token:         *token,
		Upstreams:     splitUpstreams(*upstreamsRaw),
		WebhookSecret: *webhookSecret,
		Cooldown:      time.Duration(*cooldownMs) * time.Millisecond,
		ParentWatch:   *parentWatch,
	}

	ln, err := net.Listen("tcp", cfg.Listen)
	if err != nil {
		fmt.Fprintf(os.Stderr, "listen failed: %v\n", err)
		os.Exit(1)
	}

	srv := &http.Server{
		Handler:           newGatewayServer(cfg),
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       30 * time.Second,
		IdleTimeout:       120 * time.Second,
		// Global WriteTimeout is intentionally omitted so long-lived SSE streams
		// on /v1/events and /v1/proxy are not terminated mid-stream.
	}

	readyJSON, _ := json.Marshal(map[string]any{
		"event": "ready",
		"addr":  ln.Addr().String(),
		"pid":   os.Getpid(),
	})
	fmt.Println(string(readyJSON))
	_ = os.Stdout.Sync()

	done := make(chan struct{})
	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, syscall.SIGINT, syscall.SIGTERM)
	go func() {
		select {
		case <-sigCh:
		case <-done:
		}
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = srv.Shutdown(ctx)
	}()

	if cfg.ParentWatch {
		go func() {
			scanner := bufio.NewScanner(os.Stdin)
			for scanner.Scan() {
				// Ignore control lines; wait for EOF.
			}
			close(done)
		}()
	}

	if err := srv.Serve(ln); err != nil && err != http.ErrServerClosed {
		fmt.Fprintf(os.Stderr, "server error: %v\n", err)
		os.Exit(1)
	}
}
