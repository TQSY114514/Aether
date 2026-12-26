package main

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"strings"
)

const redactedMarker = "[REDACTED]"

// isSecretHeader reports whether an HTTP header name must be stripped before
// forwarding webhook metadata to downstream LLM prompts or event subscribers.
func isSecretHeader(name string) bool {
	lower := strings.ToLower(strings.TrimSpace(name))
	switch lower {
	case "authorization", "proxy-authorization", "x-api-key", "x-webhook-secret", "cookie", "set-cookie", "x-aether-gateway-token":
		return true
	}
	return strings.HasPrefix(lower, "x-hub-signature")
}

// sanitizeHeaders returns a new map containing only non-secret headers.
func sanitizeHeaders(src http.Header) map[string]string {
	out := make(map[string]string)
	for k, vals := range src {
		if isSecretHeader(k) {
			continue
		}
		if len(vals) == 1 {
			out[strings.ToLower(k)] = vals[0]
		} else if len(vals) > 1 {
			out[strings.ToLower(k)] = strings.Join(vals, ", ")
		}
	}
	return out
}

func isSecretKey(key string) bool {
	trimmed := strings.ToLower(strings.TrimSpace(key))
	normalized := strings.NewReplacer("_", "", "-", "").Replace(trimmed)
	switch normalized {
	case "secret", "password", "passwd", "token", "accesstoken", "refreshtoken",
		"authtoken", "apikey", "xapikey", "authorization",
		"proxyauthorization", "xaethergatewaytoken",
		"cookie", "setcookie", "privatekey", "webhooksecret", "clientsecret",
		"signature", "xhubsignature", "xhubsignature256":
		return true
	}
	return strings.Contains(normalized, "secret") ||
		strings.Contains(normalized, "apikey") ||
		strings.Contains(normalized, "password") ||
		strings.Contains(normalized, "privatekey") ||
		strings.HasSuffix(normalized, "token") ||
		strings.HasPrefix(trimmed, "x-hub-signature")
}

// redactPayload recursively replaces secret-bearing JSON keys with [REDACTED].
// json.Number values are preserved verbatim to avoid float64 rounding of 64-bit integers.
func redactPayload(v any) any {
	switch val := v.(type) {
	case json.Number:
		return val
	case map[string]any:
		out := make(map[string]any, len(val))
		for k, item := range val {
			if isSecretKey(k) {
				out[k] = redactedMarker
			} else {
				out[k] = redactPayload(item)
			}
		}
		return out
	case []any:
		out := make([]any, len(val))
		for i, item := range val {
			out[i] = redactPayload(item)
		}
		return out
	default:
		return val
	}
}

// verifyHMACSHA256 verifies a webhook HMAC-SHA256 signature in constant time.
// Accepts both raw hex and GitHub-style "sha256=<hex>".
func verifyHMACSHA256(secret string, body []byte, sigHeader string) bool {
	if secret == "" {
		return true
	}
	sig := strings.TrimSpace(sigHeader)
	if sig == "" {
		return false
	}
	if strings.HasPrefix(strings.ToLower(sig), "sha256=") {
		sig = sig[7:]
	}
	got, err := hex.DecodeString(sig)
	if err != nil {
		return false
	}
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write(body)
	expected := mac.Sum(nil)
	return hmac.Equal(got, expected)
}
