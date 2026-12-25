use std::fs;
use std::path::Path;

use crate::json::{obj, Value};

#[derive(Clone, Debug, PartialEq)]
pub struct SecretFinding {
    pub kind: &'static str,
    pub line: usize,
    pub preview: String,
    pub path: Option<String>,
}

fn redact_token(token: &str) -> String {
    let chars: Vec<char> = token.chars().collect();
    if chars.len() <= 8 {
        "[REDACTED]".to_string()
    } else {
        let prefix: String = chars.iter().take(4).collect();
        format!("{}...[REDACTED]", prefix)
    }
}

fn is_token_char(b: u8) -> bool {
    b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.' | b'+' | b'/' | b'=')
}

fn find_prefixed_token<'a>(line: &'a str, prefix: &str, min_rest: usize) -> Option<&'a str> {
    let bytes = line.as_bytes();
    let pbytes = prefix.as_bytes();
    let mut offset = 0usize;
    while let Some(rel) = line[offset..].find(prefix) {
        let start = offset + rel;
        let boundary_ok = start == 0 || !bytes[start - 1].is_ascii_alphanumeric();
        if boundary_ok {
            let mut end = start + pbytes.len();
            while end < bytes.len() && is_token_char(bytes[end]) {
                end += 1;
            }
            if end - (start + pbytes.len()) >= min_rest {
                return Some(&line[start..end]);
            }
        }
        offset = start + pbytes.len();
    }
    None
}

fn find_aws_key(line: &str) -> Option<&str> {
    let bytes = line.as_bytes();
    if bytes.len() < 20 {
        return None;
    }
    for i in 0..=bytes.len() - 20 {
        if i > 0 && bytes[i - 1].is_ascii_alphanumeric() {
            continue;
        }
        let slice = &bytes[i..i + 20];
        if (slice.starts_with(b"AKIA") || slice.starts_with(b"ASIA"))
            && slice[4..]
                .iter()
                .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit())
        {
            if i + 20 == bytes.len() || !bytes[i + 20].is_ascii_alphanumeric() {
                return std::str::from_utf8(slice).ok();
            }
        }
    }
    None
}

fn find_bearer_token(line: &str) -> Option<&str> {
    let lower = line.to_ascii_lowercase();
    let idx = lower.find("bearer ")?;
    let rest = line[idx + 7..].trim_start();
    let token_end = rest
        .bytes()
        .take_while(|b| is_token_char(*b))
        .count();
    if token_end >= 12 {
        let tok = &rest[..token_end];
        let tok_lower = tok.to_ascii_lowercase();
        if !tok_lower.contains("redacted")
            && !tok_lower.contains("example")
            && !tok_lower.contains("your_token")
            && !tok_lower.contains("placeholder")
        {
            return Some(tok);
        }
    }
    None
}

fn find_generic_assignment(line: &str) -> Option<(&'static str, &str)> {
    let lower = line.to_ascii_lowercase();
    let keys = [
        "api_key",
        "apikey",
        "secret_key",
        "webhook_secret",
        "access_token",
        "auth_token",
        "password",
    ];
    for key in keys {
        if let Some(pos) = lower.find(key) {
            let after_key = &line[pos + key.len()..];
            let trimmed = after_key.trim_start_matches(|c: char| c == ' ' || c == '\t' || c == '"' || c == '\'');
            let rest = if let Some(r) = trimmed.strip_prefix(':').or_else(|| trimmed.strip_prefix('=')) {
                r.trim_start()
            } else {
                continue;
            };
            let quoted = rest.starts_with('"') || rest.starts_with('\'');
            let val_start = if quoted { &rest[1..] } else { rest };
            let val_end = if quoted {
                let q = rest.as_bytes()[0];
                val_start.bytes().take_while(|b| *b != q).count()
            } else {
                val_start
                    .bytes()
                    .take_while(|b| !matches!(b, b' ' | b'\t' | b',' | b';' | b')' | b'}'))
                    .count()
            };
            if val_end >= 12 {
                let val = &val_start[..val_end];
                let vl = val.to_ascii_lowercase();
                if !vl.contains("redacted")
                    && !vl.contains("example")
                    && !vl.contains("placeholder")
                    && !vl.contains("changeme")
                    && !val.starts_with('$')
                    && !val.starts_with("process.env")
                    && !val.starts_with("os.environ")
                {
                    return Some(("generic_secret", val));
                }
            }
        }
    }
    None
}

pub fn scan_text(text: &str, path: Option<&str>) -> Vec<SecretFinding> {
    let mut findings = Vec::new();
    let path_owned = path.map(|s| s.to_string());

    for (idx, line) in text.lines().enumerate() {
        let line_no = idx + 1;
        let mut matched_on_line = false;

        if line.contains("-----BEGIN ") && line.contains("PRIVATE KEY-----") {
            findings.push(SecretFinding {
                kind: "private_key",
                line: line_no,
                preview: "-----BEGIN [REDACTED] PRIVATE KEY-----".to_string(),
                path: path_owned.clone(),
            });
            continue;
        }

        if let Some(tok) = find_prefixed_token(line, "sk-ant-", 16) {
            findings.push(SecretFinding {
                kind: "anthropic_key",
                line: line_no,
                preview: redact_token(tok),
                path: path_owned.clone(),
            });
            matched_on_line = true;
        } else if let Some(tok) = find_prefixed_token(line, "sk-", 20) {
            findings.push(SecretFinding {
                kind: "openai_key",
                line: line_no,
                preview: redact_token(tok),
                path: path_owned.clone(),
            });
            matched_on_line = true;
        }

        for (prefix, kind, min_rest) in [
            ("github_pat_", "github_token", 20),
            ("ghp_", "github_token", 16),
            ("gho_", "github_token", 16),
            ("ghu_", "github_token", 16),
            ("ghs_", "github_token", 16),
            ("ghr_", "github_token", 16),
        ] {
            if let Some(tok) = find_prefixed_token(line, prefix, min_rest) {
                findings.push(SecretFinding {
                    kind,
                    line: line_no,
                    preview: redact_token(tok),
                    path: path_owned.clone(),
                });
                matched_on_line = true;
            }
        }

        if let Some(tok) = find_aws_key(line) {
            findings.push(SecretFinding {
                kind: "aws_access_key",
                line: line_no,
                preview: redact_token(tok),
                path: path_owned.clone(),
            });
            matched_on_line = true;
        }

        if !matched_on_line {
            if let Some(tok) = find_bearer_token(line) {
                findings.push(SecretFinding {
                    kind: "bearer_token",
                    line: line_no,
                    preview: redact_token(tok),
                    path: path_owned.clone(),
                });
            } else if let Some((kind, val)) = find_generic_assignment(line) {
                findings.push(SecretFinding {
                    kind,
                    line: line_no,
                    preview: redact_token(val),
                    path: path_owned.clone(),
                });
            }
        }
    }

    findings
}

pub fn handle_scan_secrets(req: &Value) -> Value {
    let mut findings = Vec::new();

    if let Some(text) = req.get_str("text") {
        findings.extend(scan_text(text, None));
    }

    for p in req.get_str_vec("paths") {
        let path = Path::new(&p);
        if let Ok(content) = fs::read_to_string(path) {
            findings.extend(scan_text(&content, Some(&p)));
        }
    }

    let items = findings
        .into_iter()
        .map(|f| {
            let mut entries = vec![
                ("kind", Value::String(f.kind.to_string())),
                ("line", Value::Number(f.line as f64)),
                ("preview", Value::String(f.preview)),
            ];
            if let Some(p) = f.path {
                entries.push(("path", Value::String(p)));
            }
            obj(entries)
        })
        .collect();

    obj(vec![("ok", Value::Bool(true)), ("findings", Value::Array(items))])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_and_redacts_common_credentials() {
        let fake_oai = ["sk-", "1234567890abcdefghij1234"].concat();
        let fake_ant = ["sk-ant-", "api03-abcdefghijklmnop1234"].concat();
        let fake_gh = ["ghp_", "1234567890abcdef123456"].concat();
        let fake_aws = ["AKIA", "IOSFODNN7EXAMPLE"].concat();
        let sample = format!(
            "a={fake_oai}\nb={fake_ant}\nc={fake_gh}\nd={fake_aws}\n-----BEGIN RSA PRIVATE KEY-----\nAuthorization: Bearer supersecretvalue1234\napi_key = \"my_super_secret_key_999\"\n"
        );
        let findings = scan_text(&sample, None);
        let kinds: Vec<&str> = findings.iter().map(|f| f.kind).collect();
        assert!(kinds.contains(&"openai_key"));
        assert!(kinds.contains(&"anthropic_key"));
        assert!(kinds.contains(&"github_token"));
        assert!(kinds.contains(&"aws_access_key"));
        assert!(kinds.contains(&"private_key"));
        assert!(kinds.contains(&"bearer_token"));
        assert!(kinds.contains(&"generic_secret"));

        for f in &findings {
            assert!(!f.preview.contains(&fake_oai));
            assert!(!f.preview.contains(&fake_ant));
            assert!(!f.preview.contains(&fake_gh));
            assert!(!f.preview.contains(&fake_aws));
            assert!(!f.preview.contains("supersecretvalue1234"));
            assert!(!f.preview.contains("my_super_secret_key_999"));
            assert!(f.preview.contains("REDACTED"));
        }
    }
}
