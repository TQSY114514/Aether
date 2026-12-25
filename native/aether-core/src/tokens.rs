use crate::json::{obj, Value};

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

/// Fast CJK/ASCII/code-aware token estimator.
/// - CJK ideographs/kana/hangul: ~0.65 tokens per char (roughly 1.5 chars/token, rounded up conservatively)
/// - ASCII words/identifiers: ~0.28 tokens per char (~3.6 chars/token)
/// - Punctuation/symbols/braces: ~0.55 tokens per char (code is denser than prose)
/// - Whitespace runs: lightly weighted (~0.2 tokens per newline/indent block)
pub fn estimate(text: &str) -> (usize, usize, usize) {
    if text.is_empty() {
        return (0, 0, 0);
    }

    let mut chars = 0usize;
    let mut lines = 1usize;
    let mut cjk = 0usize;
    let mut ascii_word = 0usize;
    let mut code_punct = 0usize;
    let mut whitespace = 0usize;

    for c in text.chars() {
        chars += 1;
        if c == '\n' {
            lines += 1;
            whitespace += 1;
        } else if is_cjk(c) {
            cjk += 1;
        } else if c.is_ascii_alphanumeric() || c == '_' {
            ascii_word += 1;
        } else if c.is_whitespace() {
            whitespace += 1;
        } else {
            code_punct += 1;
        }
    }

    let score = (cjk as f64) * 0.65
        + (ascii_word as f64) * 0.28
        + (code_punct as f64) * 0.55
        + (whitespace as f64) * 0.12;
    let tokens = (score.ceil() as usize).max(1);
    (tokens, chars, lines)
}

pub fn handle_estimate_tokens(req: &Value) -> Value {
    let text = req.get_str("text").unwrap_or("");
    let (tokens, chars, lines) = estimate(text);
    obj(vec![
        ("ok", Value::Bool(true)),
        ("tokens", Value::Number(tokens as f64)),
        ("chars", Value::Number(chars as f64)),
        ("lines", Value::Number(lines as f64)),
    ])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn handles_empty_ascii_cjk_and_code() {
        assert_eq!(estimate(""), (0, 0, 0));
        let (en_tok, en_chars, en_lines) = estimate("Hello world, this is a simple sentence.");
        assert_eq!(en_lines, 1);
        assert!(en_tok > 5 && en_tok < en_chars);

        let (zh_tok, zh_chars, _) = estimate("你好世界，这是一个用于测试令牌估算的中文句子。");
        assert!(zh_tok > 0);
        assert!(zh_tok as f64 / zh_chars as f64 > en_tok as f64 / en_chars as f64);

        let (code_tok, _, code_lines) = estimate("fn add(a: i32, b: i32) -> i32 {\n    a + b\n}");
        assert_eq!(code_lines, 3);
        assert!(code_tok >= 10);
    }
}
