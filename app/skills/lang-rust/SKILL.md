---
name: lang-rust
description: Rust workspace scoping, cargo check/test/clippy workflow, and borrow-checker debugging tips.
---

# Rust Workflow Conventions

1. **Fast feedback loop**: run `cargo check` for quick type/borrow errors before full `cargo test` or `cargo build`.
2. **Workspace scoping**: in Cargo workspaces (`[workspace]`), pass `-p <crate>` to scope checks and tests to the changed crate.
3. **Lint before finishing**: run `cargo clippy` (no `--fix` unless asked) and avoid suppressing warnings with `#[allow(...)]` unless justified.
4. **Never publish from agent loop**: `cargo publish`, `cargo yank`, and `cargo owner` are blocked by the sandbox.
