package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestDaemonAuthRequired(t *testing.T) {
	gw := newGatewayServer(GatewayConfig{
		Token: "daemon-secret-token",
	})
	ts := httptest.NewServer(gw)
	defer ts.Close()

	// Unauthenticated GET /v1/status must return 401
	statusResp, err := http.Get(ts.URL + "/v1/status")
	if err != nil {
		t.Fatalf("status request failed: %v", err)
	}
	_ = statusResp.Body.Close()
	if statusResp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 for unauthenticated /v1/status, got %d", statusResp.StatusCode)
	}

	// Unauthenticated POST /v1/broadcast must return 401
	bResp, err := http.Post(ts.URL+"/v1/broadcast", "application/json", strings.NewReader(`{"type":"ping","data":{}}`))
	if err != nil {
		t.Fatalf("broadcast request failed: %v", err)
	}
	_ = bResp.Body.Close()
	if bResp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 for unauthenticated /v1/broadcast, got %d", bResp.StatusCode)
	}
}

func TestDaemonStatusFieldsAndMethods(t *testing.T) {
	gw := newGatewayServer(GatewayConfig{
		Token:     "status-token",
		Upstreams: []string{"http://127.0.0.1:8123"},
		Cooldown:  5 * time.Second,
	})
	ts := httptest.NewServer(gw)
	defer ts.Close()

	// POST /v1/status must return 405
	badReq, _ := http.NewRequest(http.MethodPost, ts.URL+"/v1/status", nil)
	badReq.Header.Set("Authorization", "Bearer status-token")
	badResp, err := http.DefaultClient.Do(badReq)
	if err != nil {
		t.Fatalf("POST status failed: %v", err)
	}
	_ = badResp.Body.Close()
	if badResp.StatusCode != http.StatusMethodNotAllowed {
		t.Fatalf("expected 405 for POST /v1/status, got %d", badResp.StatusCode)
	}

	// GET /v1/status with valid token returns expected GatewayStatus contract
	req, _ := http.NewRequest(http.MethodGet, ts.URL+"/v1/status", nil)
	req.Header.Set("X-Aether-Gateway-Token", "status-token")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("GET status failed: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 for /v1/status, got %d", resp.StatusCode)
	}

	var status GatewayStatus
	if err := json.NewDecoder(resp.Body).Decode(&status); err != nil {
		t.Fatalf("failed to decode GatewayStatus: %v", err)
	}
	if !status.OK {
		t.Fatalf("expected ok=true, got %#v", status)
	}
	if status.Service != "aether-gateway" {
		t.Fatalf("expected service=aether-gateway, got %q", status.Service)
	}
	if status.SchemaVersion != SchemaVersion {
		t.Fatalf("expected schemaVersion=%q, got %q", SchemaVersion, status.SchemaVersion)
	}
	if status.UptimeMs < 0 {
		t.Fatalf("expected non-negative uptimeMs, got %d", status.UptimeMs)
	}
	if status.ActiveStreams != 0 || status.Subscribers != 0 || status.EventsPublished != 0 {
		t.Fatalf("expected zero counters initially, got %#v", status)
	}
	if len(status.Upstreams) != 1 || status.Upstreams[0].URL != "http://127.0.0.1:8123" || !status.Upstreams[0].Healthy {
		t.Fatalf("unexpected upstreams: %#v", status.Upstreams)
	}
}

func TestDaemonBroadcastRedactionSSEAndCounter(t *testing.T) {
	gw := newGatewayServer(GatewayConfig{
		Token: "hub-token",
	})
	ts := httptest.NewServer(gw)
	defer ts.Close()

	// Subscribe to /v1/events SSE stream
	evReq, _ := http.NewRequest(http.MethodGet, ts.URL+"/v1/events", nil)
	evReq.Header.Set("Authorization", "Bearer hub-token")
	evResp, err := http.DefaultClient.Do(evReq)
	if err != nil {
		t.Fatalf("events subscribe failed: %v", err)
	}
	defer evResp.Body.Close()

	reader := bufio.NewReader(evResp.Body)
	for i := 0; i < 3; i++ {
		if _, err := reader.ReadString('\n'); err != nil {
			t.Fatalf("failed reading initial connected SSE event: %v", err)
		}
	}

	// Broadcast event containing sensitive fields
	payload := `{"type":"agent.task","id":"evt-42","data":{"note":"build done","api_key":"secret-api-value","nested":{"password":"secret-password","client_secret":"secret-client","safe":"visible"}}}`
	bReq, _ := http.NewRequest(http.MethodPost, ts.URL+"/v1/broadcast", strings.NewReader(payload))
	bReq.Header.Set("Authorization", "Bearer hub-token")
	bReq.Header.Set("Content-Type", "application/json; charset=utf-8")
	bResp, err := http.DefaultClient.Do(bReq)
	if err != nil {
		t.Fatalf("broadcast request failed: %v", err)
	}
	defer bResp.Body.Close()

	if bResp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 from /v1/broadcast, got %d", bResp.StatusCode)
	}
	var ack BroadcastResponse
	if err := json.NewDecoder(bResp.Body).Decode(&ack); err != nil {
		t.Fatalf("decode BroadcastResponse failed: %v", err)
	}
	if !ack.OK || ack.ID != "evt-42" || ack.Subscribers != 1 {
		t.Fatalf("unexpected BroadcastResponse: %#v", ack)
	}

	// Read SSE event and verify redaction
	var eventLine, dataLine string
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		line, err := reader.ReadString('\n')
		if err != nil {
			t.Fatalf("failed reading SSE broadcast event: %v", err)
		}
		trimmed := strings.TrimSpace(line)
		if strings.HasPrefix(trimmed, "event: ") {
			eventLine = strings.TrimPrefix(trimmed, "event: ")
		} else if strings.HasPrefix(trimmed, "data: ") {
			dataLine = strings.TrimPrefix(trimmed, "data: ")
			break
		}
	}
	if eventLine != "agent.task" {
		t.Fatalf("expected SSE event name agent.task, got %q", eventLine)
	}
	for _, secretVal := range []string{"secret-api-value", "secret-password", "secret-client", "hub-token"} {
		if strings.Contains(dataLine, secretVal) {
			t.Fatalf("secret %q leaked in broadcast SSE event: %s", secretVal, dataLine)
		}
	}
	if !strings.Contains(dataLine, "build done") || !strings.Contains(dataLine, "visible") || !strings.Contains(dataLine, "[REDACTED]") {
		t.Fatalf("expected sanitized broadcast payload, got: %s", dataLine)
	}

	// Confirm /v1/status reflects eventsPublished == 1 and subscribers == 1
	sReq, _ := http.NewRequest(http.MethodGet, ts.URL+"/v1/status", nil)
	sReq.Header.Set("Authorization", "Bearer hub-token")
	sResp, err := http.DefaultClient.Do(sReq)
	if err != nil {
		t.Fatalf("status request failed: %v", err)
	}
	defer sResp.Body.Close()
	var status GatewayStatus
	if err := json.NewDecoder(sResp.Body).Decode(&status); err != nil {
		t.Fatalf("decode GatewayStatus failed: %v", err)
	}
	if status.EventsPublished != 1 {
		t.Fatalf("expected eventsPublished=1, got %d", status.EventsPublished)
	}
	if status.Subscribers != 1 {
		t.Fatalf("expected subscribers=1, got %d", status.Subscribers)
	}
}

func TestDaemonBroadcastValidation(t *testing.T) {
	gw := newGatewayServer(GatewayConfig{Token: "val-token"})
	ts := httptest.NewServer(gw)
	defer ts.Close()

	cases := []struct {
		name        string
		method      string
		contentType string
		body        []byte
		wantStatus  int
	}{
		{"wrong method", http.MethodGet, "application/json", nil, http.StatusMethodNotAllowed},
		{"non-json body", http.MethodPost, "application/json", []byte("not json at all"), http.StatusBadRequest},
		{"non-json content-type", http.MethodPost, "text/plain", []byte(`{"type":"ok","data":{}}`), http.StatusBadRequest},
		{"empty body", http.MethodPost, "application/json", []byte("   "), http.StatusBadRequest},
		{"missing type", http.MethodPost, "application/json", []byte(`{"data":{"a":1}}`), http.StatusBadRequest},
		{"sse newline injection in type", http.MethodPost, "application/json", []byte(`{"type":"bad\nevent:evil","data":{}}`), http.StatusBadRequest},
		{"trailing garbage", http.MethodPost, "application/json", []byte(`{"type":"ok","data":{}}{}`), http.StatusBadRequest},
		{"oversized body", http.MethodPost, "application/json", bytes.Repeat([]byte("a"), maxBroadcastBodyBytes+10), http.StatusRequestEntityTooLarge},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			req, _ := http.NewRequest(tc.method, ts.URL+"/v1/broadcast", bytes.NewReader(tc.body))
			req.Header.Set("Authorization", "Bearer val-token")
			if tc.contentType != "" {
				req.Header.Set("Content-Type", tc.contentType)
			}
			resp, err := http.DefaultClient.Do(req)
			if err != nil {
				t.Fatalf("request failed: %v", err)
			}
			_ = resp.Body.Close()
			if resp.StatusCode != tc.wantStatus {
				t.Fatalf("expected HTTP %d, got %d", tc.wantStatus, resp.StatusCode)
			}
		})
	}
}

func TestDaemonBroadcastPreservesLargeJSONInteger(t *testing.T) {
	gw := newGatewayServer(GatewayConfig{Token: "num-token"})
	ts := httptest.NewServer(gw)
	defer ts.Close()

	evReq, _ := http.NewRequest(http.MethodGet, ts.URL+"/v1/events", nil)
	evReq.Header.Set("Authorization", "Bearer num-token")
	evResp, err := http.DefaultClient.Do(evReq)
	if err != nil {
		t.Fatalf("events subscribe failed: %v", err)
	}
	defer evResp.Body.Close()

	reader := bufio.NewReader(evResp.Body)
	for i := 0; i < 3; i++ {
		if _, err := reader.ReadString('\n'); err != nil {
			t.Fatalf("failed reading initial connected SSE event: %v", err)
		}
	}

	payload := `{"type":"ledger.id","id":"evt-num","data":{"bigInt":9007199254740993,"nested":[{"maxInt64":9223372036854775807}]}}`
	bReq, _ := http.NewRequest(http.MethodPost, ts.URL+"/v1/broadcast", strings.NewReader(payload))
	bReq.Header.Set("Authorization", "Bearer num-token")
	bReq.Header.Set("Content-Type", "application/json")
	bResp, err := http.DefaultClient.Do(bReq)
	if err != nil {
		t.Fatalf("broadcast request failed: %v", err)
	}
	defer bResp.Body.Close()
	if bResp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 from /v1/broadcast, got %d", bResp.StatusCode)
	}

	var dataLine string
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		line, err := reader.ReadString('\n')
		if err != nil {
			t.Fatalf("failed reading SSE broadcast event: %v", err)
		}
		trimmed := strings.TrimSpace(line)
		if strings.HasPrefix(trimmed, "data: ") {
			dataLine = strings.TrimPrefix(trimmed, "data: ")
			break
		}
	}
	if !strings.Contains(dataLine, "9007199254740993") {
		t.Fatalf("expected large integer 9007199254740993 preserved verbatim, got: %s", dataLine)
	}
	if !strings.Contains(dataLine, "9223372036854775807") {
		t.Fatalf("expected int64 max 9223372036854775807 preserved verbatim, got: %s", dataLine)
	}

	// Verify direct redactPayload preserves json.Number.
	raw := redactPayload(map[string]any{"n": json.Number("9007199254740993")})
	gotNum, ok := raw.(map[string]any)["n"].(json.Number)
	if !ok || gotNum.String() != "9007199254740993" {
		t.Fatalf("expected json.Number(9007199254740993), got %#v", raw)
	}
}

func TestDaemonBroadcastRedactsGatewayAndProxyHeaders(t *testing.T) {
	gw := newGatewayServer(GatewayConfig{Token: "hdr-token"})
	ts := httptest.NewServer(gw)
	defer ts.Close()

	evReq, _ := http.NewRequest(http.MethodGet, ts.URL+"/v1/events", nil)
	evReq.Header.Set("Authorization", "Bearer hdr-token")
	evResp, err := http.DefaultClient.Do(evReq)
	if err != nil {
		t.Fatalf("events subscribe failed: %v", err)
	}
	defer evResp.Body.Close()

	reader := bufio.NewReader(evResp.Body)
	for i := 0; i < 3; i++ {
		if _, err := reader.ReadString('\n'); err != nil {
			t.Fatalf("failed reading initial connected SSE event: %v", err)
		}
	}

	payload := `{"type":"http.trace","id":"evt-hdr","data":{"X-Aether-Gateway-Token":"gw-top-secret","headers":{"Proxy-Authorization":"Basic c2VjcmV0","x-aether-gateway-token":"gw-nested-secret","Accept":"application/json"}}}`
	bReq, _ := http.NewRequest(http.MethodPost, ts.URL+"/v1/broadcast", strings.NewReader(payload))
	bReq.Header.Set("Authorization", "Bearer hdr-token")
	bReq.Header.Set("Content-Type", "application/json")
	bResp, err := http.DefaultClient.Do(bReq)
	if err != nil {
		t.Fatalf("broadcast request failed: %v", err)
	}
	defer bResp.Body.Close()
	if bResp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 from /v1/broadcast, got %d", bResp.StatusCode)
	}

	var dataLine string
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		line, err := reader.ReadString('\n')
		if err != nil {
			t.Fatalf("failed reading SSE broadcast event: %v", err)
		}
		trimmed := strings.TrimSpace(line)
		if strings.HasPrefix(trimmed, "data: ") {
			dataLine = strings.TrimPrefix(trimmed, "data: ")
			break
		}
	}
	for _, secretVal := range []string{"gw-top-secret", "Basic c2VjcmV0", "gw-nested-secret"} {
		if strings.Contains(dataLine, secretVal) {
			t.Fatalf("secret header value %q leaked in broadcast SSE event: %s", secretVal, dataLine)
		}
	}
	if !strings.Contains(dataLine, "application/json") || !strings.Contains(dataLine, redactedMarker) {
		t.Fatalf("expected non-secret header kept and secrets redacted, got: %s", dataLine)
	}
}

func TestDaemonBroadcastRedactsCamelCaseSecrets(t *testing.T) {
	input := map[string]any{
		"accessToken":   "tok-access-secret",
		"refreshToken":  "tok-refresh-secret",
		"authToken":     "tok-auth-secret",
		"privateKey":    "pem-private-secret",
		"apiKey":        "key-api-secret",
		"clientSecret":  "cli-secret-val",
		"userPassword":  "pwd-secret-val",
		"username":      "alice",
		"promptTokens":  json.Number("42"),
		"tokenCount":    json.Number("100"),
		"nested": map[string]any{
			"sessionToken": "tok-session-secret",
			"status":       "ok",
		},
		"items": []any{
			map[string]any{
				"bearerToken": "tok-item-secret",
				"label":       "kept-label",
			},
		},
	}

	out, ok := redactPayload(input).(map[string]any)
	if !ok {
		t.Fatalf("expected map[string]any, got %#v", out)
	}

	for _, k := range []string{"accessToken", "refreshToken", "authToken", "privateKey", "apiKey", "clientSecret", "userPassword"} {
		if out[k] != redactedMarker {
			t.Fatalf("expected %q to be redacted, got %#v", k, out[k])
		}
	}
	if out["username"] != "alice" || out["promptTokens"] != json.Number("42") || out["tokenCount"] != json.Number("100") {
		t.Fatalf("expected normal fields preserved, got %#v", out)
	}

	nested := out["nested"].(map[string]any)
	if nested["sessionToken"] != redactedMarker || nested["status"] != "ok" {
		t.Fatalf("unexpected nested redaction result: %#v", nested)
	}

	item := out["items"].([]any)[0].(map[string]any)
	if item["bearerToken"] != redactedMarker || item["label"] != "kept-label" {
		t.Fatalf("unexpected array item redaction result: %#v", item)
	}
}
