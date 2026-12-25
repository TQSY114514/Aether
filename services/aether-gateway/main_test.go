package main

import (
	"bufio"
	"bytes"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestHealthz(t *testing.T) {
	gw := newGatewayServer(GatewayConfig{
		Upstreams: []string{"http://127.0.0.1:9999"},
		Cooldown:  5 * time.Second,
	})
	ts := httptest.NewServer(gw)
	defer ts.Close()

	resp, err := http.Get(ts.URL + "/healthz")
	if err != nil {
		t.Fatalf("healthz request failed: %v", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200, got %d", resp.StatusCode)
	}
	var body map[string]any
	if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
		t.Fatalf("decode failed: %v", err)
	}
	if body["ok"] != true {
		t.Fatalf("expected ok=true, got %#v", body)
	}
	upstreams, ok := body["upstreams"].([]any)
	if !ok || len(upstreams) != 1 {
		t.Fatalf("expected 1 upstream, got %#v", body["upstreams"])
	}
}

func TestProxySSEStreamingAndFailover(t *testing.T) {
	var badHits atomic.Int32
	badUpstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		badHits.Add(1)
		http.Error(w, "upstream overloaded", http.StatusBadGateway)
	}))
	defer badUpstream.Close()

	goodUpstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		flusher := w.(http.Flusher)
		fmt.Fprintf(w, "data: {\"delta\":\"hello \"}\n\n")
		flusher.Flush()
		fmt.Fprintf(w, "data: {\"delta\":\"world\"}\n\n")
		flusher.Flush()
		fmt.Fprintf(w, "data: [DONE]\n\n")
		flusher.Flush()
	}))
	defer goodUpstream.Close()

	gw := newGatewayServer(GatewayConfig{
		Token:     "gw-secret-token",
		Upstreams: []string{badUpstream.URL, goodUpstream.URL},
		Cooldown:  2 * time.Second,
	})
	ts := httptest.NewServer(gw)
	defer ts.Close()

	// Unauthenticated request must fail with 401
	unauthResp, err := http.Post(ts.URL+"/v1/proxy", "application/json", strings.NewReader(`{}`))
	if err != nil {
		t.Fatalf("unauth request failed: %v", err)
	}
	_ = unauthResp.Body.Close()
	if unauthResp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 without token, got %d", unauthResp.StatusCode)
	}

	// First authenticated request hits badUpstream (502), trips circuit breaker, fails over to goodUpstream
	req, _ := http.NewRequest(http.MethodPost, ts.URL+"/v1/proxy", strings.NewReader(`{"stream":true}`))
	req.Header.Set("Authorization", "Bearer gw-secret-token")
	req.Header.Set("Content-Type", "application/json")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("proxy request failed: %v", err)
	}
	raw, _ := io.ReadAll(resp.Body)
	_ = resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 after failover, got %d (%s)", resp.StatusCode, string(raw))
	}
	if !strings.Contains(string(raw), "hello ") || !strings.Contains(string(raw), "[DONE]") {
		t.Fatalf("unexpected SSE body: %s", string(raw))
	}
	if resp.Header.Get("X-Aether-Upstream") != goodUpstream.URL {
		t.Fatalf("expected failover upstream %s, got %s", goodUpstream.URL, resp.Header.Get("X-Aether-Upstream"))
	}
	if badHits.Load() != 1 {
		t.Fatalf("expected badUpstream to be hit once, got %d", badHits.Load())
	}

	// Second request should skip badUpstream because it is in cooldown
	req2, _ := http.NewRequest(http.MethodPost, ts.URL+"/v1/proxy", strings.NewReader(`{"stream":true}`))
	req2.Header.Set("X-Aether-Gateway-Token", "gw-secret-token")
	resp2, err := http.DefaultClient.Do(req2)
	if err != nil {
		t.Fatalf("second proxy request failed: %v", err)
	}
	_, _ = io.ReadAll(resp2.Body)
	_ = resp2.Body.Close()
	if badHits.Load() != 1 {
		t.Fatalf("expected circuit breaker to skip badUpstream, hits=%d", badHits.Load())
	}
}

func TestWebhookHMACAndSecretRedactionAndEventFanout(t *testing.T) {
	secret := "super-hmac-secret"
	gw := newGatewayServer(GatewayConfig{
		Token:         "events-token",
		WebhookSecret: secret,
	})
	ts := httptest.NewServer(gw)
	defer ts.Close()

	// Subscribe to /v1/events SSE stream
	evReq, _ := http.NewRequest(http.MethodGet, ts.URL+"/v1/events", nil)
	evReq.Header.Set("Authorization", "Bearer events-token")
	evResp, err := http.DefaultClient.Do(evReq)
	if err != nil {
		t.Fatalf("events subscribe failed: %v", err)
	}
	defer evResp.Body.Close()
	reader := bufio.NewReader(evResp.Body)
	// Read initial connected event
	for i := 0; i < 3; i++ {
		if _, err := reader.ReadString('\n'); err != nil {
			t.Fatalf("failed reading initial SSE event: %v", err)
		}
	}

	payload := []byte(`{"message":"deploy complete","api_key":"top-secret-key","nested":{"password":"hunter2","safe":"ok"}}`)

	// Unauthenticated webhook request must be rejected with 401
	unauthHookReq, _ := http.NewRequest(http.MethodPost, ts.URL+"/v1/webhook/github", bytes.NewReader(payload))
	unauthHookResp, err := http.DefaultClient.Do(unauthHookReq)
	if err != nil {
		t.Fatalf("unauth webhook request failed: %v", err)
	}
	_ = unauthHookResp.Body.Close()
	if unauthHookResp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 for unauthenticated webhook, got %d", unauthHookResp.StatusCode)
	}

	// Bad signature must be rejected
	badReq, _ := http.NewRequest(http.MethodPost, ts.URL+"/v1/webhook/github", bytes.NewReader(payload))
	badReq.Header.Set("Authorization", "Bearer events-token")
	badReq.Header.Set("X-Hub-Signature-256", "sha256=deadbeef")
	badResp, err := http.DefaultClient.Do(badReq)
	if err != nil {
		t.Fatalf("bad webhook request failed: %v", err)
	}
	_ = badResp.Body.Close()
	if badResp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 for bad signature, got %d", badResp.StatusCode)
	}

	// Non-JSON webhook body must be rejected with 400
	nonJSONBody := []byte("plain-text-secret=hunter2")
	nonJSONMac := hmac.New(sha256.New, []byte(secret))
	nonJSONMac.Write(nonJSONBody)
	nonJSONSig := "sha256=" + hex.EncodeToString(nonJSONMac.Sum(nil))
	nonJSONReq, _ := http.NewRequest(http.MethodPost, ts.URL+"/v1/webhook/github", bytes.NewReader(nonJSONBody))
	nonJSONReq.Header.Set("Authorization", "Bearer events-token")
	nonJSONReq.Header.Set("X-Hub-Signature-256", nonJSONSig)
	nonJSONResp, err := http.DefaultClient.Do(nonJSONReq)
	if err != nil {
		t.Fatalf("non-JSON webhook request failed: %v", err)
	}
	_ = nonJSONResp.Body.Close()
	if nonJSONResp.StatusCode != http.StatusBadRequest {
		t.Fatalf("expected 400 for non-JSON webhook body, got %d", nonJSONResp.StatusCode)
	}

	// Valid HMAC signature + secret headers
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write(payload)
	sig := "sha256=" + hex.EncodeToString(mac.Sum(nil))

	okReq, _ := http.NewRequest(http.MethodPost, ts.URL+"/v1/webhook/github", bytes.NewReader(payload))
	okReq.Header.Set("Content-Type", "application/json")
	okReq.Header.Set("Authorization", "Bearer events-token")
	okReq.Header.Set("X-Api-Key", "leak-key")
	okReq.Header.Set("X-Hub-Signature-256", sig)
	okReq.Header.Set("X-Webhook-Secret", "leak-hook")
	okReq.Header.Set("Cookie", "sid=leak-cookie")
	okReq.Header.Set("X-Custom-Info", "keep-me")

	okResp, err := http.DefaultClient.Do(okReq)
	if err != nil {
		t.Fatalf("valid webhook request failed: %v", err)
	}
	_ = okResp.Body.Close()
	if okResp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 for valid webhook, got %d", okResp.StatusCode)
	}

	// Read webhook SSE event from /v1/events
	var dataLine string
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		line, err := reader.ReadString('\n')
		if err != nil {
			t.Fatalf("failed reading webhook SSE event: %v", err)
		}
		if strings.HasPrefix(line, "data: ") {
			dataLine = strings.TrimPrefix(strings.TrimSpace(line), "data: ")
			break
		}
	}
	if dataLine == "" {
		t.Fatal("did not receive webhook SSE event")
	}

	// Ensure zero raw secrets appear in broadcast event
	for _, secretVal := range []string{"events-token", "leak-key", "leak-hook", "leak-cookie", "top-secret-key", "hunter2"} {
		if strings.Contains(dataLine, secretVal) {
			t.Fatalf("secret %q leaked in SSE event: %s", secretVal, dataLine)
		}
	}
	if !strings.Contains(dataLine, "keep-me") || !strings.Contains(dataLine, "deploy complete") || !strings.Contains(dataLine, "[REDACTED]") {
		t.Fatalf("expected sanitized fields in SSE event: %s", dataLine)
	}
}

func TestProxyRejectsUnsafeSubpath(t *testing.T) {
	gw := newGatewayServer(GatewayConfig{
		Token:     "gw-token",
		Upstreams: []string{"http://127.0.0.1:9999"},
	})
	ts := httptest.NewServer(gw)
	defer ts.Close()

	for _, bad := range []string{"/../etc/passwd", "/@evil.com/x", "/v1/a?b=c", "//evil.com/v1", "/a#b"} {
		req, _ := http.NewRequest(http.MethodPost, ts.URL+"/v1/proxy?path="+strings.ReplaceAll(bad, "#", "%23"), strings.NewReader(`{}`))
		req.Header.Set("Authorization", "Bearer gw-token")
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatalf("request failed for %q: %v", bad, err)
		}
		_ = resp.Body.Close()
		if resp.StatusCode != http.StatusBadRequest {
			t.Fatalf("expected 400 for bad path %q, got %d", bad, resp.StatusCode)
		}
	}
}
