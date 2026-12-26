use std::fs;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use crate::json::{obj, Value};

const HARD_SKIP_DIRS: &[&str] = &[".git", "node_modules", "target", "dist", "release"];

#[derive(Clone, Debug)]
struct IgnoreRule {
    pattern: String,
    dir_only: bool,
    anchored: bool,
    negated: bool,
}

impl IgnoreRule {
    fn parse(raw_line: &str) -> Option<Self> {
        let trimmed = raw_line.trim_end_matches(&['\r', '\n'][..]);
        if trimmed.is_empty() || trimmed.starts_with('#') {
            return None;
        }
        let mut s = trimmed.trim();
        if s.is_empty() {
            return None;
        }
        let negated = if let Some(rest) = s.strip_prefix('!') {
            s = rest;
            true
        } else {
            false
        };
        let dir_only = if let Some(rest) = s.strip_suffix('/') {
            s = rest;
            true
        } else {
            false
        };
        let anchored = if let Some(rest) = s.strip_prefix('/') {
            s = rest;
            true
        } else {
            s.contains('/')
        };
        if s.is_empty() {
            return None;
        }
        Some(Self {
            pattern: s.to_string(),
            dir_only,
            anchored,
            negated,
        })
    }

    fn matches(&self, rel_path: &str, is_dir: bool) -> bool {
        if self.dir_only && !is_dir {
            return false;
        }
        if self.anchored {
            glob_match(&self.pattern, rel_path)
        } else {
            // Match against basename or any trailing segment
            let name = rel_path.rsplit('/').next().unwrap_or(rel_path);
            glob_match(&self.pattern, name) || glob_match(&self.pattern, rel_path)
        }
    }
}

fn glob_match(pat: &str, text: &str) -> bool {
    let p = pat.as_bytes();
    let t = text.as_bytes();
    let (mut pi, mut ti) = (0usize, 0usize);
    let mut star_pi: Option<usize> = None;
    let mut star_ti: usize = 0;

    while ti < t.len() {
        if pi < p.len() {
            if p[pi] == b'*' {
                if pi + 1 < p.len() && p[pi + 1] == b'*' {
                    // ** matches across path separators
                    pi += 2;
                    if pi < p.len() && p[pi] == b'/' {
                        pi += 1;
                    }
                    let rest = &pat[pi..];
                    if rest.is_empty() {
                        return true;
                    }
                    let mut idx = ti;
                    while idx <= t.len() {
                        if glob_match(rest, &text[idx..]) {
                            return true;
                        }
                        if idx == t.len() {
                            break;
                        }
                        idx += 1;
                    }
                    return false;
                }
                star_pi = Some(pi);
                star_ti = ti;
                pi += 1;
                continue;
            } else if p[pi] == b'?' && t[ti] != b'/' {
                pi += 1;
                ti += 1;
                continue;
            } else if p[pi] == t[ti] {
                pi += 1;
                ti += 1;
                continue;
            }
        }
        if let Some(sp) = star_pi {
            if t[star_ti] == b'/' {
                return false;
            }
            star_ti += 1;
            ti = star_ti;
            pi = sp + 1;
        } else {
            return false;
        }
    }

    while pi < p.len() && p[pi] == b'*' {
        pi += 1;
    }
    pi == p.len()
}

fn load_gitignore(dir: &Path) -> Vec<IgnoreRule> {
    let path = dir.join(".gitignore");
    let content = match fs::read_to_string(path) {
        Ok(c) => c,
        Err(_) => return Vec::new(),
    };
    content.lines().filter_map(IgnoreRule::parse).collect()
}

fn is_ignored(rel_path: &str, is_dir: bool, rules: &[(String, Vec<IgnoreRule>)]) -> bool {
    let mut ignored = false;
    for (base, dir_rules) in rules {
        let local_rel = if base.is_empty() {
            rel_path
        } else if let Some(rest) = rel_path.strip_prefix(base).and_then(|r| r.strip_prefix('/')) {
            rest
        } else {
            continue;
        };
        for rule in dir_rules {
            if rule.matches(local_rel, is_dir) {
                ignored = !rule.negated;
            }
        }
    }
    ignored
}

#[derive(Clone, Debug)]
pub struct FileEntry {
    pub abs_path: PathBuf,
    pub rel_path: String,
    pub size: u64,
    pub mtime_ms: u64,
}

#[cfg(test)]
pub fn collect_files(root: &Path, max_files: usize) -> Result<(Vec<FileEntry>, bool), String> {
    collect_files_with_options(root, max_files, false, false)
}

pub fn collect_files_with_options(
    root: &Path,
    max_files: usize,
    include_ignored: bool,
    skip_hidden: bool,
) -> Result<(Vec<FileEntry>, bool), String> {
    if !root.exists() {
        return Err(format!("Path does not exist: {}", root.display()));
    }
    let mut results = Vec::new();
    let mut truncated = false;
    let mut rules_stack: Vec<(String, Vec<IgnoreRule>)> = Vec::new();

    walk_dir(
        root,
        root,
        "",
        max_files,
        include_ignored,
        skip_hidden,
        &mut rules_stack,
        &mut results,
        &mut truncated,
    );
    Ok((results, truncated))
}

#[allow(clippy::too_many_arguments)]
fn walk_dir(
    root: &Path,
    dir: &Path,
    rel_dir: &str,
    max_files: usize,
    include_ignored: bool,
    skip_hidden: bool,
    rules_stack: &mut Vec<(String, Vec<IgnoreRule>)>,
    results: &mut Vec<FileEntry>,
    truncated: &mut bool,
) {
    if results.len() >= max_files {
        *truncated = true;
        return;
    }

    let pushed = if include_ignored {
        false
    } else {
        let local_rules = load_gitignore(dir);
        let has_rules = !local_rules.is_empty();
        if has_rules {
            rules_stack.push((rel_dir.to_string(), local_rules));
        }
        has_rules
    };

    let entries = match fs::read_dir(dir) {
        Ok(e) => e,
        Err(_) => {
            if pushed {
                rules_stack.pop();
            }
            return;
        }
    };

    let mut sorted = Vec::new();
    for entry in entries.flatten() {
        sorted.push(entry);
    }
    sorted.sort_by_key(|e| e.file_name());

    for entry in sorted {
        if results.len() >= max_files {
            *truncated = true;
            break;
        }

        let name = entry.file_name().to_string_lossy().to_string();
        if skip_hidden && name.starts_with('.') {
            continue;
        }
        let file_type = match entry.file_type() {
            Ok(ft) => ft,
            Err(_) => continue,
        };
        if file_type.is_symlink() {
            continue;
        }

        let rel_path = if rel_dir.is_empty() {
            name.clone()
        } else {
            format!("{}/{}", rel_dir, name)
        };

        if file_type.is_dir() {
            if !include_ignored {
                if HARD_SKIP_DIRS.contains(&name.as_str()) {
                    continue;
                }
                if is_ignored(&rel_path, true, rules_stack) {
                    continue;
                }
            }
            walk_dir(
                root,
                &entry.path(),
                &rel_path,
                max_files,
                include_ignored,
                skip_hidden,
                rules_stack,
                results,
                truncated,
            );
        } else if file_type.is_file() {
            if !include_ignored && is_ignored(&rel_path, false, rules_stack) {
                continue;
            }
            let meta = match entry.metadata() {
                Ok(m) => m,
                Err(_) => continue,
            };
            let mtime_ms = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0);
            results.push(FileEntry {
                abs_path: entry.path(),
                rel_path,
                size: meta.len(),
                mtime_ms,
            });
        }
    }

    if pushed {
        rules_stack.pop();
    }
}

pub fn handle_walk(req: &Value) -> Value {
    let root_str = match req.get_str("root").or_else(|| req.get_str("path")) {
        Some(s) if !s.is_empty() => s,
        _ => return obj(vec![("ok", Value::Bool(false)), ("error", Value::String("Missing 'root' parameter".into()))]),
    };
    let max_files = req.get_u64("maxFiles").unwrap_or(5000).clamp(1, 100_000) as usize;
    let include_ignored = req.get_bool("includeIgnored").unwrap_or(false);
    let skip_hidden = req.get_bool("skipHidden").unwrap_or(false);
    let root = Path::new(root_str);

    match collect_files_with_options(root, max_files, include_ignored, skip_hidden) {
        Ok((entries, truncated)) => {
            let files = entries
                .into_iter()
                .map(|e| {
                    obj(vec![
                        ("path", Value::String(e.rel_path)),
                        ("size", Value::Number(e.size as f64)),
                        ("mtimeMs", Value::Number(e.mtime_ms as f64)),
                    ])
                })
                .collect();
            obj(vec![
                ("ok", Value::Bool(true)),
                ("files", Value::Array(files)),
                ("truncated", Value::Bool(truncated)),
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

    fn make_temp_dir(label: &str) -> PathBuf {
        let mut p = std::env::temp_dir();
        p.push(format!("aether-core-walk-{}-{}", label, std::process::id()));
        let _ = fs::remove_dir_all(&p);
        fs::create_dir_all(&p).unwrap();
        p
    }

    #[test]
    fn respects_gitignore_and_hard_skips() {
        let dir = make_temp_dir("ignore");
        fs::write(dir.join(".gitignore"), "*.log\nsecret/\n!keep.log\n").unwrap();
        fs::write(dir.join("main.rs"), "fn main() {}").unwrap();
        fs::write(dir.join("debug.log"), "noisy").unwrap();
        fs::write(dir.join("keep.log"), "important").unwrap();
        fs::create_dir_all(dir.join("node_modules/pkg")).unwrap();
        fs::write(dir.join("node_modules/pkg/index.js"), "x").unwrap();
        fs::create_dir_all(dir.join("secret")).unwrap();
        fs::write(dir.join("secret/key.txt"), "hidden").unwrap();

        let (files, truncated) = collect_files(&dir, 100).unwrap();
        let names: Vec<&str> = files.iter().map(|f| f.rel_path.as_str()).collect();
        assert!(!truncated);
        assert!(names.contains(&"main.rs"));
        assert!(names.contains(&"keep.log"));
        assert!(!names.contains(&"debug.log"));
        assert!(!names.iter().any(|n| n.starts_with("node_modules")));
        assert!(!names.iter().any(|n| n.starts_with("secret")));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn enforces_max_files_cap() {
        let dir = make_temp_dir("cap");
        for i in 0..10 {
            fs::write(dir.join(format!("f{}.txt", i)), "x").unwrap();
        }
        let (files, truncated) = collect_files(&dir, 4).unwrap();
        assert_eq!(files.len(), 4);
        assert!(truncated);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn include_ignored_includes_gitignored_and_hard_skip_dirs() {
        let dir = make_temp_dir("include-ignored");
        fs::write(dir.join(".gitignore"), "*.log\nsecret/\n").unwrap();
        fs::write(dir.join("debug.log"), "noisy").unwrap();
        fs::create_dir_all(dir.join("dist")).unwrap();
        fs::write(dir.join("dist/bundle.js"), "b").unwrap();
        fs::create_dir_all(dir.join("node_modules/pkg")).unwrap();
        fs::write(dir.join("node_modules/pkg/index.js"), "x").unwrap();
        fs::create_dir_all(dir.join("secret")).unwrap();
        fs::write(dir.join("secret/key.txt"), "s").unwrap();

        let (files, truncated) = collect_files_with_options(&dir, 100, true, false).unwrap();
        let names: Vec<&str> = files.iter().map(|f| f.rel_path.as_str()).collect();
        assert!(!truncated);
        assert!(names.contains(&"debug.log"));
        assert!(names.contains(&"dist/bundle.js"));
        assert!(names.contains(&"node_modules/pkg/index.js"));
        assert!(names.contains(&"secret/key.txt"));

        fs::create_dir_all(dir.join(".git/objects")).unwrap();
        fs::write(dir.join(".git/objects/blob"), "g").unwrap();
        fs::write(dir.join(".env"), "k").unwrap();

        let (no_hidden, _) = collect_files_with_options(&dir, 100, true, true).unwrap();
        let nh_names: Vec<&str> = no_hidden.iter().map(|f| f.rel_path.as_str()).collect();
        assert!(nh_names.contains(&"debug.log"));
        assert!(nh_names.contains(&"dist/bundle.js"));
        assert!(!nh_names.iter().any(|n| n.starts_with(".git")));
        assert!(!nh_names.contains(&".env"));
        assert!(!nh_names.contains(&".gitignore"));

        let _ = fs::remove_dir_all(&dir);
    }
}
