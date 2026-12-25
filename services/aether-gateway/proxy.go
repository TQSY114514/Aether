package main

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

type upstreamState struct {
	mu            sync.Mutex
	url           string
	failures      int
	cooldownUntil time.Time
}

type UpstreamStatus struct {
	URL             string `json:"url"`
	Healthy         bool   `json:"healthy"`
	Failures        int    `json:"failures"`
	CooldownUntilMs int64  `json:"cooldownUntilMs,omitempty"`
}

type UpstreamPool struct {
	upstreams     []*upstreamState
	cooldown      time.Duration
	nextIdx       atomic.Uint64
	activeStreams atomic.Int64
	client        *http.Client
}

func newUpstreamPool(urls []string, cooldown time.Duration) *UpstreamPool {
	states := make([]*upstreamState, 0, len(urls))
	for _, raw := range urls {
		trimmed := strings.TrimRight(strings.TrimSpace(raw), "/")
		if trimmed == "" {
			continue
		}
		states = append(states, &upstreamState{url: trimmed})
	}
	if cooldown <= 0 {
		cooldown = 15 * time.Second
	}
	return &UpstreamPool{
		upstreams: states,
		cooldown:  cooldown,
		client: &http.Client{
			Timeout: 0, // Allow long-lived SSE streams; governed by request context.
		},
	}
}

func (p *UpstreamPool) statuses(now time.Time) []UpstreamStatus {
	out := make([]UpstreamStatus, len(p.upstreams))
	for i, u := range p.upstreams {
		u.mu.Lock()
		healthy := now.After(u.cooldownUntil) || u.cooldownUntil.IsZero()
		var untilMs int64
		if !healthy {
			untilMs = u.cooldownUntil.UnixMilli()
		}
		out[i] = UpstreamStatus{
			URL:             u.url,
			Healthy:         healthy,
			Failures:        u.failures,
			CooldownUntilMs: untilMs,
		}
		u.mu.Unlock()
	}
	return out
}

func (p *UpstreamPool) markFailure(u *upstreamState) {
	u.mu.Lock()
	u.failures++
	u.cooldownUntil = time.Now().Add(p.cooldown)
	u.mu.Unlock()
}

func (p *UpstreamPool) markSuccess(u *upstreamState) {
	u.mu.Lock()
	u.failures = 0
	u.cooldownUntil = time.Time{}
	u.mu.Unlock()
}

// candidateOrder returns healthy upstreams in round-robin order; if all are in
// cooldown it returns all of them so the caller can attempt recovery.
func (p *UpstreamPool) candidateOrder(now time.Time) []*upstreamState {
	n := len(p.upstreams)
	if n == 0 {
		return nil
	}
	start := int(p.nextIdx.Add(1)-1) % n
	healthy := make([]*upstreamState, 0, n)
	all := make([]*upstreamState, 0, n)
	for i := 0; i < n; i++ {
		u := p.upstreams[(start+i)%n]
		all = append(all, u)
		u.mu.Lock()
		ok := u.cooldownUntil.IsZero() || now.After(u.cooldownUntil)
		u.mu.Unlock()
		if ok {
			healthy = append(healthy, u)
		}
	}
	if len(healthy) > 0 {
		return healthy
	}
	return all
}

func isRetryableStatus(code int) bool {
	return code == http.StatusTooManyRequests || code >= 500
}

func isHopByHopHeader(name string) bool {
	switch strings.ToLower(name) {
	case "connection", "keep-alive", "proxy-authenticate", "proxy-authorization",
		"te", "trailers", "transfer-encoding", "upgrade", "host", "content-length":
		return true
	}
	return false
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

func (p *UpstreamPool) handleProxy(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"ok": false, "error": "method not allowed"})
		return
	}
	candidates := p.candidateOrder(time.Now())
	if len(candidates) == 0 {
		writeJSON(w, http.StatusServiceUnavailable, map[string]any{"ok": false, "error": "no upstreams configured"})
		return
	}

	body, err := io.ReadAll(io.LimitReader(r.Body, 16*1024*1024))
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "failed to read request body"})
		return
	}

	// Optional subpath override via query param ?path=/v1/chat/completions
	subPath := r.URL.Query().Get("path")
	if subPath != "" {
		if !strings.HasPrefix(subPath, "/") {
			subPath = "/" + subPath
		}
		if strings.HasPrefix(subPath, "//") ||
			strings.Contains(subPath, "..") ||
			strings.ContainsAny(subPath, "@?#\\\r\n\x00") {
			writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "invalid path"})
			return
		}
	}

	var lastStatus int
	var lastErr string

	for _, u := range candidates {
		targetURL := u.url + subPath
		baseParsed, bErr := url.Parse(u.url)
		targetParsed, tErr := url.Parse(targetURL)
		if bErr != nil || tErr != nil || targetParsed.Scheme != baseParsed.Scheme || targetParsed.Host != baseParsed.Host {
			writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "invalid path"})
			return
		}
		req, err := http.NewRequestWithContext(r.Context(), http.MethodPost, targetParsed.String(), bytes.NewReader(body))
		if err != nil {
			p.markFailure(u)
			lastErr = err.Error()
			continue
		}
		for k, vals := range r.Header {
			if isHopByHopHeader(k) || strings.EqualFold(k, "x-aether-gateway-token") {
				continue
			}
			for _, v := range vals {
				req.Header.Add(k, v)
			}
		}
		if req.Header.Get("Content-Type") == "" {
			req.Header.Set("Content-Type", "application/json")
		}

		resp, err := p.client.Do(req)
		if err != nil {
			p.markFailure(u)
			lastStatus = http.StatusBadGateway
			lastErr = err.Error()
			continue
		}

		if isRetryableStatus(resp.StatusCode) {
			p.markFailure(u)
			lastStatus = resp.StatusCode
			snippet, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
			_ = resp.Body.Close()
			lastErr = strings.TrimSpace(string(snippet))
			if lastErr == "" {
				lastErr = http.StatusText(resp.StatusCode)
			}
			continue
		}

		p.markSuccess(u)
		p.streamResponse(w, resp, u.url)
		_ = resp.Body.Close()
		return
	}

	if lastStatus == 0 {
		lastStatus = http.StatusBadGateway
	}
	writeJSON(w, http.StatusBadGateway, map[string]any{
		"ok":         false,
		"error":      "all upstreams failed",
		"lastStatus": lastStatus,
		"lastError":  lastErr,
	})
}

func (p *UpstreamPool) streamResponse(w http.ResponseWriter, resp *http.Response, upstreamURL string) {
	for k, vals := range resp.Header {
		if isHopByHopHeader(k) {
			continue
		}
		for _, v := range vals {
			w.Header().Add(k, v)
		}
	}
	w.Header().Set("X-Aether-Upstream", upstreamURL)

	isSSE := strings.Contains(strings.ToLower(resp.Header.Get("Content-Type")), "text/event-stream")
	if isSSE {
		w.Header().Set("X-Accel-Buffering", "no")
	}
	w.WriteHeader(resp.StatusCode)

	flusher, canFlush := w.(http.Flusher)
	if isSSE && canFlush {
		p.activeStreams.Add(1)
		defer p.activeStreams.Add(-1)
		buf := make([]byte, 4096)
		for {
			n, readErr := resp.Body.Read(buf)
			if n > 0 {
				if _, werr := w.Write(buf[:n]); werr != nil {
					return
				}
				flusher.Flush()
			}
			if readErr != nil {
				return
			}
		}
	}

	_, _ = io.Copy(w, resp.Body)
}
