mod grep;
mod json;
mod predict;
mod secrets;
mod tokens;
mod walk;

use std::collections::BTreeMap;
use std::env;
use std::io::{self, BufRead, Write};

use json::{obj, Value};

const VERSION: &str = "0.1.0";

fn handle_ping() -> Value {
    obj(vec![
        ("ok", Value::Bool(true)),
        ("engine", Value::String("aether-core".into())),
        ("version", Value::String(VERSION.into())),
        (
            "capabilities",
            Value::Array(vec![
                Value::String("walk".into()),
                Value::String("grep".into()),
                Value::String("scan_secrets".into()),
                Value::String("estimate_tokens".into()),
                Value::String("predict_next".into()),
            ]),
        ),
    ])
}

fn dispatch(cmd: &str, req: &Value) -> Value {
    let mut res = match cmd {
        "ping" => handle_ping(),
        "walk" => walk::handle_walk(req),
        "grep" => grep::handle_grep(req),
        "scan_secrets" => secrets::handle_scan_secrets(req),
        "estimate_tokens" => tokens::handle_estimate_tokens(req),
        "predict_next" => predict::handle_predict_next(req),
        other => obj(vec![
            ("ok", Value::Bool(false)),
            ("error", Value::String(format!("Unknown command: {}", other))),
        ]),
    };

    if let (Some(id), Value::Object(ref mut map)) = (req.get("id"), &mut res) {
        map.insert("id".to_string(), id.clone());
    }
    res
}

fn run_stdio() -> io::Result<()> {
    let stdin = io::stdin();
    let stdout = io::stdout();
    let mut out = io::BufWriter::new(stdout.lock());

    for line in stdin.lock().lines() {
        let line = match line {
            Ok(l) => l,
            Err(_) => break,
        };
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let resp = match json::parse(trimmed) {
            Ok(val) => match val.get_str("cmd") {
                Some(cmd) => dispatch(cmd, &val),
                None => obj(vec![
                    ("ok", Value::Bool(false)),
                    ("error", Value::String("Missing 'cmd' field".into())),
                ]),
            },
            Err(err) => obj(vec![
                ("ok", Value::Bool(false)),
                ("error", Value::String(format!("Invalid JSON: {}", err))),
            ]),
        };
        writeln!(out, "{}", resp.to_json())?;
        out.flush()?;
    }
    Ok(())
}

fn main() {
    let args: Vec<String> = env::args().collect();
    if args.len() < 2 {
        eprintln!("Usage: aether-core --stdio | aether-core <cmd> [--json '<payload>']");
        std::process::exit(1);
    }

    if args[1] == "--stdio" {
        if let Err(err) = run_stdio() {
            eprintln!("stdio error: {}", err);
            std::process::exit(1);
        }
        return;
    }

    let cmd = args[1].as_str();
    let mut json_payload = "{}".to_string();
    let mut i = 2usize;
    while i < args.len() {
        if args[i] == "--json" && i + 1 < args.len() {
            json_payload = args[i + 1].clone();
            i += 2;
        } else {
            i += 1;
        }
    }

    let req = match json::parse(&json_payload) {
        Ok(v) => v,
        Err(err) => {
            let mut map = BTreeMap::new();
            map.insert("ok".to_string(), Value::Bool(false));
            map.insert("error".to_string(), Value::String(format!("Invalid JSON: {}", err)));
            println!("{}", Value::Object(map).to_json());
            std::process::exit(1);
        }
    };

    let resp = dispatch(cmd, &req);
    println!("{}", resp.to_json());
    if resp.get_bool("ok") == Some(false) {
        std::process::exit(1);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dispatch_ping_and_unknown() {
        let empty = obj(vec![]);
        let ping = dispatch("ping", &empty);
        assert_eq!(ping.get_bool("ok"), Some(true));
        assert_eq!(ping.get_str("engine"), Some("aether-core"));
        assert_eq!(ping.get_str("version"), Some(VERSION));
        assert_eq!(
            ping.get_str_vec("capabilities"),
            vec!["walk", "grep", "scan_secrets", "estimate_tokens", "predict_next"]
        );

        let with_id = obj(vec![("id", Value::Number(7.0))]);
        let unk = dispatch("nope", &with_id);
        assert_eq!(unk.get_bool("ok"), Some(false));
        assert_eq!(unk.get_u64("id"), Some(7));
    }
}
