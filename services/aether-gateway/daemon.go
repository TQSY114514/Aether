package main

import (
	"bytes"
	"encoding/json"
	"io"
	"mime"
	"net/http"
	"strings"
	"time"
)

const maxBroadcastBodyBytes = 1024 * 1024 // 1 MB

// publishEvent publishes an event through the SSE hub and increments the daemon counter.
func (s *GatewayServer) publishEvent(ev GatewayEvent) {
	s.hub.publish(ev)
	s.eventsPublished.Add(1)
}

func (s *GatewayServer) handleStatus(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"ok": false, "error": "method not allowed"})
		return
	}
	now := time.Now()
	writeJSON(w, http.StatusOK, GatewayStatus{
		OK:              true,
		Service:         "aether-gateway",
		SchemaVersion:   SchemaVersion,
		UptimeMs:        now.Sub(s.startedAt).Milliseconds(),
		ActiveStreams:   s.pool.activeStreams.Load(),
		Subscribers:     s.hub.subscriberCount(),
		EventsPublished: s.eventsPublished.Load(),
		Upstreams:       s.pool.statuses(now),
	})
}

func hasJSONContentType(header string) bool {
	if strings.TrimSpace(header) == "" {
		// Allow omitted Content-Type; the body is still strictly parsed as JSON.
		return true
	}
	mediaType, _, err := mime.ParseMediaType(header)
	if err != nil {
		return false
	}
	mediaType = strings.ToLower(mediaType)
	return mediaType == "application/json" || strings.HasSuffix(mediaType, "+json")
}

func isSafeEventType(evType string) bool {
	if evType == "" || len(evType) > 128 {
		return false
	}
	for _, r := range evType {
		if r < 0x20 || r == 0x7f || r == ':' {
			return false
		}
	}
	return true
}

func (s *GatewayServer) handleBroadcast(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"ok": false, "error": "method not allowed"})
		return
	}
	if !hasJSONContentType(r.Header.Get("Content-Type")) {
		writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "content-type must be application/json"})
		return
	}

	body, err := io.ReadAll(io.LimitReader(r.Body, maxBroadcastBodyBytes+1))
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "failed to read broadcast body"})
		return
	}
	if len(body) > maxBroadcastBodyBytes {
		writeJSON(w, http.StatusRequestEntityTooLarge, map[string]any{"ok": false, "error": "broadcast body exceeds 1 MB limit"})
		return
	}
	if len(bytes.TrimSpace(body)) == 0 {
		writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "broadcast body must be valid JSON"})
		return
	}

	var req BroadcastRequest
	dec := json.NewDecoder(bytes.NewReader(body))
	dec.UseNumber()
	if err := dec.Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "broadcast body must be valid JSON"})
		return
	}
	// Reject trailing garbage tokens after the JSON object.
	if err := dec.Decode(&struct{}{}); err != io.EOF {
		writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "broadcast body must contain a single JSON object"})
		return
	}

	evType := strings.TrimSpace(req.Type)
	if !isSafeEventType(evType) {
		writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "invalid or missing event type"})
		return
	}

	evID := strings.TrimSpace(req.ID)
	if strings.ContainsAny(evID, "\r\n\x00") {
		writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "invalid event id"})
		return
	}

	sanitizedData := redactPayload(req.Data)
	s.publishEvent(GatewayEvent{
		Type:      evType,
		ID:        evID,
		Timestamp: time.Now().UnixMilli(),
		Data:      sanitizedData,
	})

	writeJSON(w, http.StatusOK, BroadcastResponse{
		OK:          true,
		ID:          evID,
		Subscribers: s.hub.subscriberCount(),
	})
}
