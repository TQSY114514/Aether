package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"sync"
	"time"
)

// GatewayEvent is a sanitized event broadcast to SSE subscribers.
type GatewayEvent struct {
	Type      string `json:"type"`
	ID        string `json:"id,omitempty"`
	Timestamp int64  `json:"timestamp"`
	Data      any    `json:"data"`
}

// EventHub manages live SSE fan-out subscriptions.
type EventHub struct {
	mu   sync.RWMutex
	subs map[chan GatewayEvent]struct{}
}

func newEventHub() *EventHub {
	return &EventHub{
		subs: make(map[chan GatewayEvent]struct{}),
	}
}

func (h *EventHub) subscribe() (chan GatewayEvent, func()) {
	ch := make(chan GatewayEvent, 32)
	h.mu.Lock()
	h.subs[ch] = struct{}{}
	h.mu.Unlock()
	unsub := func() {
		h.mu.Lock()
		if _, ok := h.subs[ch]; ok {
			delete(h.subs, ch)
			close(ch)
		}
		h.mu.Unlock()
	}
	return ch, unsub
}

func (h *EventHub) publish(ev GatewayEvent) {
	if ev.Timestamp == 0 {
		ev.Timestamp = time.Now().UnixMilli()
	}
	h.mu.RLock()
	defer h.mu.RUnlock()
	for ch := range h.subs {
		select {
		case ch <- ev:
		default:
			// Drop event for slow consumers rather than blocking publishers.
		}
	}
}

func (h *EventHub) subscriberCount() int {
	h.mu.RLock()
	defer h.mu.RUnlock()
	return len(h.subs)
}

func (h *EventHub) serveSSE(w http.ResponseWriter, r *http.Request) {
	flusher, ok := w.(http.Flusher)
	if !ok {
		http.Error(w, `{"error":"streaming unsupported"}`, http.StatusInternalServerError)
		return
	}

	w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache, no-transform")
	w.Header().Set("Connection", "keep-alive")
	w.Header().Set("X-Accel-Buffering", "no")

	ch, unsub := h.subscribe()
	defer unsub()

	// Send an initial connected comment/event so clients know the stream is live.
	fmt.Fprintf(w, "event: connected\ndata: {\"ok\":true}\n\n")
	flusher.Flush()

	heartbeat := time.NewTicker(15 * time.Second)
	defer heartbeat.Stop()

	ctx := r.Context()
	for {
		select {
		case <-ctx.Done():
			return
		case ev, open := <-ch:
			if !open {
				return
			}
			payload, err := json.Marshal(ev)
			if err != nil {
				continue
			}
			evType := ev.Type
			if evType == "" {
				evType = "message"
			}
			fmt.Fprintf(w, "event: %s\ndata: %s\n\n", evType, payload)
			flusher.Flush()
		case <-heartbeat.C:
			fmt.Fprintf(w, ": heartbeat\n\n")
			flusher.Flush()
		}
	}
}
