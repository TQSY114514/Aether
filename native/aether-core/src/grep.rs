use std::fs::{self, File};
use std::io::Read;
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Mutex;
use std::thread;
use std::time::Instant;

use crate::json::{obj, Value};
use crate::walk::collect_files_with_options;

const MAX_FILE_BYTES: u64 = 10 * 1024 * 1024;
const BINARY_PROBE_BYTES: usize = 8192;
const MAX_LINE_PREVIEW_CHARS: usize = 400;

#[derive(Clone, Debug)]
pub struct Match {
    pub path: String,
    pub line: usize,
    pub column: usize,
    pub text: String,
}

fn truncate_chars(s: &str, max_chars: usize) -> String {
    let mut chars = s.chars();
    let taken: String = chars.by_ref().take(max_chars).collect();
    if chars.next().is_some() {
        format!("{}...", taken)
    } else {
        taken
    }
}

fn is_probably_binary(path: &Path) -> bool {
    let mut f = match File::open(path) {
        Ok(f) => f,
        Err(_) => return true,
    };
    let mut buf = [0u8; BINARY_PROBE_BYTES];
    match f.read(&mut buf) {
        Ok(n) => buf[..n].contains(&0),
        Err(_) => true,
    }
}

fn matches_extension(rel_path: &str, exts: &[String]) -> bool {
    if exts.is_empty() {
        return true;
    }
    let lower = rel_path.to_ascii_lowercase();
    exts.iter().any(|ext| {
        let e = ext.trim_start_matches('.').to_ascii_lowercase();
        lower.ends_with(&format!(".{}", e))
    })
}

fn is_trim_ws(c: char) -> bool {
    c.is_whitespace() || c == '\u{FEFF}'
}

fn search_file(
    abs_path: &Path,
    rel_path: &str,
    query: &str,
    query_lower: &str,
    case_sensitive: bool,
    remaining: usize,
) -> Vec<Match> {
    if is_probably_binary(abs_path) {
        return Vec::new();
    }
    let content = match fs::read_to_string(abs_path) {
        Ok(c) => c,
        Err(_) => return Vec::new(),
    };

    let mut out = Vec::new();
    for (idx, line) in content.lines().enumerate() {
        if out.len() >= remaining {
            break;
        }
        let trim_start = !query.chars().next().is_some_and(is_trim_ws);
        let trim_end = !query.chars().last().is_some_and(is_trim_ws);
        let mut preview_source = match (trim_start, trim_end) {
            (true, true) => line.trim_matches(is_trim_ws),
            (true, false) => line.trim_start_matches(is_trim_ws),
            (false, true) => line.trim_end_matches(is_trim_ws),
            (false, false) => line,
        };
        let found_col_idx = if case_sensitive {
            preview_source.find(query).map(|pos| preview_source[..pos].chars().count())
        } else {
            let preview_lower = preview_source.to_lowercase();
            preview_lower.find(query_lower).map(|pos| preview_lower[..pos].chars().count())
        };
        if let Some(mut col_idx) = found_col_idx {
            if !trim_start
                && col_idx + query.chars().count() > MAX_LINE_PREVIEW_CHARS
                && preview_source.chars().take(col_idx).all(is_trim_ws)
            {
                if let Some((byte_idx, _)) = preview_source.char_indices().nth(col_idx) {
                    preview_source = &preview_source[byte_idx..];
                    col_idx = 0;
                }
            }
            out.push(Match {
                path: rel_path.to_string(),
                line: idx + 1,
                column: col_idx + 1,
                text: truncate_chars(preview_source, MAX_LINE_PREVIEW_CHARS),
            });
        }
    }
    out
}

#[cfg(test)]
pub fn run_grep(
    root: &Path,
    query: &str,
    case_sensitive: bool,
    extensions: &[String],
    max_matches: usize,
    max_files: usize,
) -> Result<(Vec<Match>, bool, u64), String> {
    run_grep_with_options(root, query, case_sensitive, extensions, max_matches, max_files, false, false)
}

#[allow(clippy::too_many_arguments)]
pub fn run_grep_with_options(
    root: &Path,
    query: &str,
    case_sensitive: bool,
    extensions: &[String],
    max_matches: usize,
    max_files: usize,
    include_ignored: bool,
    skip_hidden: bool,
) -> Result<(Vec<Match>, bool, u64), String> {
    let start = Instant::now();
    if query.is_empty() {
        return Err("Query must not be empty".to_string());
    }

    let (all_files, walk_truncated) =
        collect_files_with_options(root, max_files, include_ignored, skip_hidden)?;
    let candidates: Vec<_> = all_files
        .into_iter()
        .filter(|f| f.size <= MAX_FILE_BYTES && matches_extension(&f.rel_path, extensions))
        .collect();

    let query_lower = query.to_lowercase();
    let num_threads = thread::available_parallelism()
        .map(|n| n.get().clamp(1, 8))
        .unwrap_or(2)
        .min(candidates.len().max(1));

    let next_idx = AtomicUsize::new(0);
    let found_count = AtomicUsize::new(0);
    let truncated = AtomicBool::new(walk_truncated);
    let matches = Mutex::new(Vec::<Match>::new());

    thread::scope(|s| {
        for _ in 0..num_threads {
            s.spawn(|| {
                let mut local = Vec::new();
                loop {
                    if found_count.load(Ordering::Relaxed) >= max_matches {
                        truncated.store(true, Ordering::Relaxed);
                        break;
                    }
                    let i = next_idx.fetch_add(1, Ordering::Relaxed);
                    if i >= candidates.len() {
                        break;
                    }
                    let entry = &candidates[i];
                    let current = found_count.load(Ordering::Relaxed);
                    if current >= max_matches {
                        truncated.store(true, Ordering::Relaxed);
                        break;
                    }
                    let budget = max_matches - current;
                    let hits = search_file(
                        &entry.abs_path,
                        &entry.rel_path,
                        query,
                        &query_lower,
                        case_sensitive,
                        budget,
                    );
                    if !hits.is_empty() {
                        let new_total = found_count.fetch_add(hits.len(), Ordering::Relaxed) + hits.len();
                        local.extend(hits);
                        if new_total >= max_matches {
                            truncated.store(true, Ordering::Relaxed);
                            break;
                        }
                    }
                }
                if !local.is_empty() {
                    let mut guard = matches.lock().unwrap_or_else(|e| e.into_inner());
                    guard.extend(local);
                }
            });
        }
    });

    let mut result = matches.into_inner().unwrap_or_else(|e| e.into_inner());
    result.sort_by(|a, b| a.path.cmp(&b.path).then(a.line.cmp(&b.line)));
    if result.len() > max_matches {
        result.truncate(max_matches);
        truncated.store(true, Ordering::Relaxed);
    }

    let duration_ms = start.elapsed().as_millis() as u64;
    Ok((result, truncated.load(Ordering::Relaxed), duration_ms))
}

pub fn handle_grep(req: &Value) -> Value {
    let root_str = match req.get_str("root").or_else(|| req.get_str("path")) {
        Some(s) if !s.is_empty() => s,
        _ => return obj(vec![("ok", Value::Bool(false)), ("error", Value::String("Missing 'root' parameter".into()))]),
    };
    let query = match req.get_str("query") {
        Some(s) if !s.is_empty() => s,
        _ => return obj(vec![("ok", Value::Bool(false)), ("error", Value::String("Missing 'query' parameter".into()))]),
    };
    let case_sensitive = req.get_bool("caseSensitive").unwrap_or(false);
    let extensions = req.get_str_vec("extensions");
    let max_matches = req.get_u64("maxMatches").unwrap_or(500).clamp(1, 10_000) as usize;
    let max_files = req.get_u64("maxFiles").unwrap_or(10_000).clamp(1, 100_000) as usize;
    let include_ignored = req.get_bool("includeIgnored").unwrap_or(false);
    let skip_hidden = req.get_bool("skipHidden").unwrap_or(false);

    match run_grep_with_options(
        Path::new(root_str),
        query,
        case_sensitive,
        &extensions,
        max_matches,
        max_files,
        include_ignored,
        skip_hidden,
    ) {
        Ok((hits, truncated, duration_ms)) => {
            let matches = hits
                .into_iter()
                .map(|m| {
                    obj(vec![
                        ("path", Value::String(m.path)),
                        ("line", Value::Number(m.line as f64)),
                        ("column", Value::Number(m.column as f64)),
                        ("text", Value::String(m.text)),
                    ])
                })
                .collect();
            obj(vec![
                ("ok", Value::Bool(true)),
                ("matches", Value::Array(matches)),
                ("truncated", Value::Bool(truncated)),
                ("durationMs", Value::Number(duration_ms as f64)),
                ("includeIgnored", Value::Bool(include_ignored)),
                ("skipHidden", Value::Bool(skip_hidden)),
            ])
        }
        Err(err) => obj(vec![("ok", Value::Bool(false)), ("error", Value::String(err))]),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn searches_multithreaded_and_skips_binary() {
        let mut dir = std::env::temp_dir();
        dir.push(format!("aether-core-grep-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();

        fs::write(dir.join("a.rs"), "fn alpha() {\n  // Needle here\n}\n").unwrap();
        fs::write(dir.join("b.js"), "const x = 'needle';\n").unwrap();
        fs::write(dir.join("bin.dat"), b"needle\0binarydata").unwrap();

        let (ci_hits, truncated, _) = run_grep(&dir, "needle", false, &[], 50, 100).unwrap();
        assert!(!truncated);
        assert_eq!(ci_hits.len(), 2);
        assert_eq!(ci_hits[0].path, "a.rs");
        assert_eq!(ci_hits[0].line, 2);
        assert_eq!(ci_hits[1].path, "b.js");

        let (cs_hits, _, _) = run_grep(&dir, "Needle", true, &[], 50, 100).unwrap();
        assert_eq!(cs_hits.len(), 1);
        assert_eq!(cs_hits[0].path, "a.rs");

        let (ext_hits, _, _) =
            run_grep(&dir, "needle", false, &[".js".to_string()], 50, 100).unwrap();
        assert_eq!(ext_hits.len(), 1);
        assert_eq!(ext_hits[0].path, "b.js");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn propagates_walk_truncation_and_trims_leading_whitespace_before_slicing() {
        let mut dir = std::env::temp_dir();
        dir.push(format!("aether-core-grep-trunc-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();

        let padded = format!("{}needle_after_spaces", " ".repeat(450));
        fs::write(dir.join("a.txt"), format!("{}\n", padded)).unwrap();
        fs::write(dir.join("b.txt"), "needle_in_b\n").unwrap();

        let (hits, truncated, _) = run_grep(&dir, "needle_after_spaces", true, &[], 50, 1).unwrap();
        assert!(truncated, "walk max_files=1 should propagate truncated=true");
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].text, "needle_after_spaces");
        assert_eq!(hits[0].column, 1);

        fs::write(dir.join("indent.txt"), "    needle\n").unwrap();
        let (ind_hits, _, _) = run_grep(&dir, "needle", true, &[".txt".to_string()], 50, 10).unwrap();
        let ind = ind_hits.iter().find(|h| h.path == "indent.txt").unwrap();
        assert_eq!(ind.text, "needle");
        assert_eq!(ind.column, 1);

        let (ws_hits, _, _) = run_grep(&dir, "  needle", true, &[".txt".to_string()], 50, 10).unwrap();
        let ws = ws_hits.iter().find(|h| h.path == "indent.txt").unwrap();
        assert_eq!(ws.text, "    needle");
        assert_eq!(ws.column, 3);

        // UTF-8 BOM matches JS trim() semantics
        fs::write(dir.join("bom.txt"), "\u{FEFF}needle\n").unwrap();
        let (bom_hits, _, _) = run_grep(&dir, "needle", true, &[".txt".to_string()], 50, 10).unwrap();
        let bom = bom_hits.iter().find(|h| h.path == "bom.txt").unwrap();
        assert_eq!(bom.text, "needle");
        assert_eq!(bom.column, 1);

        // Deeply indented whitespace-prefixed query slices indentation so match remains visible
        let (deep_hits, _, _) =
            run_grep(&dir, "  needle_after_spaces", true, &[".txt".to_string()], 50, 10).unwrap();
        let deep = deep_hits.iter().find(|h| h.path == "a.txt").unwrap();
        assert_eq!(deep.text, "  needle_after_spaces");
        assert_eq!(deep.column, 1);

        let _ = fs::remove_dir_all(&dir);
    }
}
