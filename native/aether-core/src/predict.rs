use std::collections::{HashMap, HashSet};
use std::time::Instant;

use crate::json::{obj, Value};

const DEFAULT_MAX_SUGGESTIONS: usize = 3;
const MAX_SUGGESTIONS_CAP: usize = 5;

fn is_cjk(c: char) -> bool {
    matches!(
        c as u32,
        0x2E80..=0x2EFF
            | 0x3000..=0x303F
            | 0x3040..=0x30FF
            | 0x3400..=0x4DBF
            | 0x4E00..=0x9FFF
            | 0xAC00..=0xD7AF
            | 0xF900..=0xFAFF
            | 0xFF00..=0xFFEF
    )
}

fn is_word_char(c: char) -> bool {
    c.is_alphanumeric() && !is_cjk(c) || matches!(c, '_' | '-' | '/' | '.')
}

/// Tokenize text into lowercase tokens safely across UTF-8 / CJK boundaries.
/// - CJK ideographs/kana/hangul become individual char tokens so bigrams/trigrams
///   capture natural CJK phrase transitions.
/// - Contiguous word/identifier/path runs become a single lowercased token.
pub fn tokenize(text: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    let mut current = String::new();

    for c in text.chars() {
        if is_cjk(c) {
            if !current.is_empty() {
                tokens.push(current.to_lowercase());
                current.clear();
            }
            tokens.push(c.to_string());
        } else if is_word_char(c) {
            current.push(c);
        } else if !current.is_empty() {
            tokens.push(current.to_lowercase());
            current.clear();
        }
    }
    if !current.is_empty() {
        tokens.push(current.to_lowercase());
    }
    tokens
}

fn join_continuation(prefix: &str, next_tok: &str) -> String {
    let prev_char = prefix.chars().last();
    let next_char = next_tok.chars().next();
    let needs_space = match (prev_char, next_char) {
        (None, _) | (_, None) => false,
        (Some(p), _) if p.is_whitespace() => false,
        (Some(p), Some(n)) if is_cjk(p) && is_cjk(n) => false,
        _ => true,
    };
    if needs_space {
        format!("{} {}", prefix, next_tok)
    } else {
        format!("{}{}", prefix, next_tok)
    }
}

fn push_ranked(
    scores: &mut HashMap<String, (String, f64)>,
    candidate: &str,
    score: f64,
) {
    let trimmed = candidate.trim();
    if trimmed.is_empty() {
        return;
    }
    let key = trimmed.to_lowercase();
    match scores.get_mut(&key) {
        Some((existing_text, existing_score)) => {
            if score > *existing_score {
                *existing_text = trimmed.to_string();
                *existing_score = score;
            }
        }
        None => {
            scores.insert(key, (trimmed.to_string(), score));
        }
    }
}

/// Pure local zero-token N-gram + prefix-continuation predictor.
/// Assumes `history` is ordered oldest -> newest.
pub fn predict_next(history: &[String], prefix: &str, max_suggestions: usize) -> Vec<String> {
    if max_suggestions == 0 {
        return Vec::new();
    }
    let limit = max_suggestions.min(MAX_SUGGESTIONS_CAP);
    let cleaned: Vec<&str> = history
        .iter()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .collect();
    if cleaned.is_empty() {
        return Vec::new();
    }

    let n = cleaned.len();
    let prefix_trimmed = prefix.trim();
    let prefix_trimmed_lower = prefix_trimmed.to_lowercase();
    let prefix_match = prefix.trim_start();
    let prefix_match_lower = prefix_match.to_lowercase();

    // Frequency and most-recent index for each normalized prompt.
    let mut freq: HashMap<String, usize> = HashMap::new();
    let mut last_idx: HashMap<String, usize> = HashMap::new();
    let mut canonical: HashMap<String, &str> = HashMap::new();

    for (i, item) in cleaned.iter().enumerate() {
        let key = item.to_lowercase();
        *freq.entry(key.clone()).or_insert(0) += 1;
        last_idx.insert(key.clone(), i);
        canonical.insert(key, item);
    }

    // Prompt-level bigram and trigram Markov transition tables.
    let mut prompt_bigram: HashMap<String, HashMap<String, usize>> = HashMap::new();
    let mut prompt_trigram: HashMap<(String, String), HashMap<String, usize>> = HashMap::new();

    for i in 0..n {
        if i + 1 < n {
            let p1 = cleaned[i].to_lowercase();
            let next = cleaned[i + 1].to_lowercase();
            *prompt_bigram
                .entry(p1)
                .or_default()
                .entry(next)
                .or_insert(0) += 1;
        }
        if i + 2 < n {
            let p2 = cleaned[i].to_lowercase();
            let p1 = cleaned[i + 1].to_lowercase();
            let next = cleaned[i + 2].to_lowercase();
            *prompt_trigram
                .entry((p2, p1))
                .or_default()
                .entry(next)
                .or_insert(0) += 1;
        }
    }

    let mut ranked: HashMap<String, (String, f64)> = HashMap::new();

    if !prefix_trimmed_lower.is_empty() {
        // 1. Direct history prefix continuation (recency + frequency).
        for (key, orig) in &canonical {
            if key == &prefix_match_lower || key == &prefix_trimmed_lower {
                continue;
            }
            let r = (*last_idx.get(key).unwrap_or(&0) + 1) as f64 / n as f64;
            let f = (*freq.get(key).unwrap_or(&1)) as f64;
            if key.starts_with(&prefix_match_lower) {
                let score = 100.0 + r * 12.0 + f.ln_1p() * 18.0;
                push_ranked(&mut ranked, orig, score);
            } else if prefix_trimmed.chars().count() >= 2 && key.contains(&prefix_match_lower) {
                let score = 40.0 + r * 8.0 + f.ln_1p() * 10.0;
                push_ranked(&mut ranked, orig, score);
            }
        }

        // 2. Token-level bigram/trigram Markov next-token continuation for short/novel prefixes.
        if ranked.len() < limit {
            let mut tok_bigram: HashMap<String, HashMap<String, usize>> = HashMap::new();
            let mut tok_trigram: HashMap<(String, String), HashMap<String, usize>> = HashMap::new();
            for item in &cleaned {
                let toks = tokenize(item);
                for i in 0..toks.len() {
                    if i + 1 < toks.len() {
                        *tok_bigram
                            .entry(toks[i].clone())
                            .or_default()
                            .entry(toks[i + 1].clone())
                            .or_insert(0) += 1;
                    }
                    if i + 2 < toks.len() {
                        *tok_trigram
                            .entry((toks[i].clone(), toks[i + 1].clone()))
                            .or_default()
                            .entry(toks[i + 2].clone())
                            .or_insert(0) += 1;
                    }
                }
            }

            let ptoks = tokenize(prefix_trimmed);
            let mut next_scores: HashMap<String, f64> = HashMap::new();
            if ptoks.len() >= 2 {
                let key = (ptoks[ptoks.len() - 2].clone(), ptoks[ptoks.len() - 1].clone());
                if let Some(table) = tok_trigram.get(&key) {
                    for (tok, count) in table {
                        *next_scores.entry(tok.clone()).or_insert(0.0) += 25.0 + (*count as f64) * 10.0;
                    }
                }
            }
            if let Some(last) = ptoks.last() {
                if let Some(table) = tok_bigram.get(last) {
                    for (tok, count) in table {
                        *next_scores.entry(tok.clone()).or_insert(0.0) += 10.0 + (*count as f64) * 5.0;
                    }
                }
            }

            let mut sorted_next: Vec<(String, f64)> = next_scores.into_iter().collect();
            sorted_next.sort_by(|a, b| b.1.total_cmp(&a.1).then_with(|| a.0.cmp(&b.0)));

            for (tok, sc) in sorted_next.into_iter().take(limit * 2) {
                let cand = join_continuation(prefix, &tok);
                if cand.trim().to_lowercase() != prefix_trimmed_lower {
                    // Monotonic saturation in (15, 39): preserves trigram/frequency ordering
                    // without tying at 20 or exceeding substring (40+) / prefix (100+) tiers.
                    push_ranked(&mut ranked, &cand, 15.0 + (sc / (sc + 20.0)) * 24.0);
                }
            }
        }
    } else {
        // Empty prefix: predict likely follow-up prompt using trigram -> bigram -> recency/frequency.
        let prev1 = cleaned[n - 1].to_lowercase();
        if n >= 2 {
            let prev2 = cleaned[n - 2].to_lowercase();
            if let Some(table) = prompt_trigram.get(&(prev2, prev1.clone())) {
                for (next_key, count) in table {
                    if let Some(orig) = canonical.get(next_key) {
                        let r = (*last_idx.get(next_key).unwrap_or(&0) + 1) as f64 / n as f64;
                        let score = 80.0 + (*count as f64) * 15.0 + r * 5.0;
                        push_ranked(&mut ranked, orig, score);
                    }
                }
            }
        }
        if let Some(table) = prompt_bigram.get(&prev1) {
            for (next_key, count) in table {
                if let Some(orig) = canonical.get(next_key) {
                    let r = (*last_idx.get(next_key).unwrap_or(&0) + 1) as f64 / n as f64;
                    let score = 50.0 + (*count as f64) * 10.0 + r * 5.0;
                    push_ranked(&mut ranked, orig, score);
                }
            }
        }
        // Fallback fill by frequency + recency (avoid repeating the exact last prompt if alternatives exist).
        for (key, orig) in &canonical {
            if key == &prev1 && canonical.len() > 1 {
                continue;
            }
            let r = (*last_idx.get(key).unwrap_or(&0) + 1) as f64 / n as f64;
            let f = (*freq.get(key).unwrap_or(&1)) as f64;
            let score = 10.0 + r * 10.0 + f.ln_1p() * 8.0;
            push_ranked(&mut ranked, orig, score);
        }
    }

    let mut items: Vec<(String, f64)> = ranked.into_values().collect();
    items.sort_by(|a, b| b.1.total_cmp(&a.1).then_with(|| a.0.cmp(&b.0)));

    let mut seen = HashSet::new();
    let mut out = Vec::with_capacity(limit);
    for (text, _) in items {
        let k = text.to_lowercase();
        if seen.insert(k) {
            out.push(text);
            if out.len() >= limit {
                break;
            }
        }
    }
    out
}

fn normalize_max_suggestions(raw: Option<&Value>) -> usize {
    match raw {
        Some(Value::Number(n)) if n.is_finite() => {
            let t = n.trunc();
            if t <= 0.0 {
                0
            } else {
                (t as usize).min(MAX_SUGGESTIONS_CAP)
            }
        }
        _ => DEFAULT_MAX_SUGGESTIONS,
    }
}

pub fn handle_predict_next(req: &Value) -> Value {
    let start = Instant::now();
    let history = req.get_str_vec("history");
    let prefix = req.get_str("prefix").unwrap_or("");
    let max_suggestions = normalize_max_suggestions(req.get("maxSuggestions"));

    let suggestions = predict_next(&history, prefix, max_suggestions);
    let duration_us = start.elapsed().as_micros() as u64;

    obj(vec![
        ("ok", Value::Bool(true)),
        (
            "suggestions",
            Value::Array(suggestions.into_iter().map(Value::String).collect()),
        ),
        ("source", Value::String("local_ngram".into())),
        ("durationUs", Value::Number(duration_us as f64)),
    ])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn empty_history_returns_empty() {
        let out = predict_next(&[], "", 3);
        assert!(out.is_empty());
        let resp = handle_predict_next(&obj(vec![]));
        assert_eq!(resp.get_bool("ok"), Some(true));
        assert_eq!(resp.get_str("source"), Some("local_ngram"));
        assert_eq!(resp.get_str_vec("suggestions"), Vec::<String>::new());
    }

    #[test]
    fn prefix_ranks_by_recency_and_frequency() {
        let history = vec![
            "run tests".to_string(),
            "run lint".to_string(),
            "run build".to_string(),
            "run tests".to_string(),
            "run tests".to_string(),
            "run build".to_string(),
        ];
        let out = predict_next(&history, "run ", 3);
        assert_eq!(out[0], "run tests");
        assert!(out.contains(&"run build".to_string()));
        assert!(out.contains(&"run lint".to_string()));
    }

    #[test]
    fn bigram_and_trigram_predict_follow_up_prompts() {
        let history = vec![
            "write code".to_string(),
            "run tests".to_string(),
            "fix bugs".to_string(),
            "write code".to_string(),
            "run tests".to_string(),
            "fix bugs".to_string(),
            "write code".to_string(),
            "run tests".to_string(),
        ];
        let out = predict_next(&history, "", 3);
        assert_eq!(out.first().map(|s| s.as_str()), Some("fix bugs"));
    }

    #[test]
    fn handles_cjk_and_multibyte_utf8_without_panic() {
        let history = vec![
            "修复登录界面样式".to_string(),
            "运行单元测试".to_string(),
            "修复登录界面样式".to_string(),
            "运行单元测试".to_string(),
            "提交代码 🚀".to_string(),
            "修复构建警告".to_string(),
        ];
        let p = predict_next(&history, "修复", 3);
        assert!(!p.is_empty());
        assert_eq!(p[0], "修复登录界面样式");

        let e = predict_next(&history, "运行", 3);
        assert!(e.iter().any(|s| s.starts_with("运行")));

        // Token-level CJK bigram fallback
        let m = predict_next(&history, "构建", 3);
        assert!(!m.is_empty());

        // Cap at 5
        let many: Vec<String> = (0..10).map(|i| format!("cmd item {}", i)).collect();
        let capped = predict_next(&many, "cmd ", 99);
        assert_eq!(capped.len(), 5);
    }

    #[test]
    fn trailing_space_prefix_does_not_match_longer_word() {
        let history = vec![
            "github".to_string(),
            "github actions".to_string(),
            "git status".to_string(),
            "git diff".to_string(),
        ];
        let out = predict_next(&history, "git ", 5);
        assert!(!out.iter().any(|s| s.to_lowercase() == "github"));
        assert!(!out.iter().any(|s| s.to_lowercase() == "github actions"));
        assert!(out.contains(&"git status".to_string()));
        assert!(out.contains(&"git diff".to_string()));
    }

    #[test]
    fn max_suggestions_truncates_and_honors_zero() {
        let history: Vec<String> = (0..6).map(|i| format!("cmd item {}", i)).collect();
        let hist_vals: Vec<Value> = history.iter().cloned().map(Value::String).collect();

        let zero = handle_predict_next(&obj(vec![
            ("history", Value::Array(hist_vals.clone())),
            ("prefix", Value::String("cmd ".into())),
            ("maxSuggestions", Value::Number(0.0)),
        ]));
        assert_eq!(zero.get_str_vec("suggestions"), Vec::<String>::new());

        let frac_zero = handle_predict_next(&obj(vec![
            ("history", Value::Array(hist_vals.clone())),
            ("prefix", Value::String("cmd ".into())),
            ("maxSuggestions", Value::Number(0.9)),
        ]));
        assert_eq!(frac_zero.get_str_vec("suggestions"), Vec::<String>::new());

        let frac_two = handle_predict_next(&obj(vec![
            ("history", Value::Array(hist_vals)),
            ("prefix", Value::String("cmd ".into())),
            ("maxSuggestions", Value::Number(2.5)),
        ]));
        assert_eq!(frac_two.get_str_vec("suggestions").len(), 2);
    }

    #[test]
    fn frequent_continuation_outranks_alphabetical_tie() {
        let history = vec![
            "foo run build zeta".to_string(),
            "foo run build zeta".to_string(),
            "foo run build zeta".to_string(),
            "bar run build beta".to_string(),
            "bar run build beta".to_string(),
        ];
        let out = predict_next(&history, "baz run build", 3);
        assert_eq!(out.first().map(String::as_str), Some("baz run build zeta"));
    }
}
