<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/readme-hero-dark.png" />
  <source media="(prefers-color-scheme: light)" srcset="./assets/readme-hero-light.png" />
  <img src="./assets/readme-hero.png" width="900" alt="Aether — ローカルファースト AI コーディングワークベンチ：Arena 2.0・Plan/Act/YOLO ゲート・書き込み前スナップショット・AutoMemory" />
</picture>

# Aether

### 内蔵マルチモデル Arena・書き込み前スナップショット・`<2ms` SQLite メモリを備えたローカルファースト AI コーディングワークベンチ。

Windows デスクトップ・ターミナル TUI・ヘッドレス CLI・Electron 非依存 SDK —— 同一のエージェントランタイムとローカル SQLite ストアを共有。

[![release](https://img.shields.io/github/v/release/TQSY114514/Aether.svg?style=flat-square&color=8250df&labelColor=161b22&label=release)](https://github.com/TQSY114514/Aether/releases)
[![downloads](https://img.shields.io/github/downloads/TQSY114514/Aether/total?style=flat-square&color=3fb950&labelColor=161b22&logo=github&logoColor=white&label=downloads)](https://github.com/TQSY114514/Aether/releases)
[![npm downloads](https://img.shields.io/npm/dt/aetherai.svg?style=flat-square&color=3fb950&labelColor=161b22&logo=npm&logoColor=white&label=downloads)](https://www.npmjs.com/package/aetherai)
[![npm](https://img.shields.io/npm/v/aetherai.svg?style=flat-square&color=cb3837&labelColor=161b22&logo=npm&logoColor=white)](https://www.npmjs.com/package/aetherai)
[![ci](https://img.shields.io/github/actions/workflow/status/TQSY114514/Aether/ci.yml?branch=master&event=push&style=flat-square&label=ci&labelColor=161b22&logo=githubactions&logoColor=white)](https://github.com/TQSY114514/Aether/actions/workflows/ci.yml)
[![license](https://img.shields.io/badge/license-MIT-8b949e?style=flat-square&labelColor=161b22&label=license)](./LICENSE)
[![platform](https://img.shields.io/badge/platform-Windows-0078d4?style=flat-square&labelColor=161b22&logo=windows&logoColor=white)](#1-windows-デスクトップ版推奨)

[English](./README.md) · [简体中文](./README.zh-CN.md) · **[日本語](./README.ja.md)**

</div>

---

## Aether を選ぶ理由

多くのコーディングエージェントは単一モデルを盲信する設計です。Aether はモデルをプラグイン可能なエンジンとして扱い、**実タスクでの評価**・**ローカルプロジェクト記憶**・**安全に巻き戻せる編集実行**を一つにつなぎます。

- **実タスクでモデルを比較（Arena 2.0）**：同じプロンプトを 2〜4 モデルに並行送信して盲検投票し、意図別（`Coding` / `Reasoning` / `Translation`）のローカル ELO を更新。内蔵ベンチマークスイートと、勝者モデルの差分をワンクリックで実ディスクへ反映する `arena:apply-patch` に対応。
- **安心して編集・即座に復元（`Plan / Act / YOLO` + 書き込み前スナップショット）**：`Plan` は読み取り専用。`Act` はワークスペースおよび通常ディレクトリ（Soft-CWD）で中断なく自動実行し、書き込み前に Git ツリー / 増分スナップショットを保存してインライン Diff とワンクリック `[Revert]` を提供（機密ファイル `.env*` / `*.pem` / `*.key` と破壊的コマンドのみ確認）。`YOLO` は確認を省略しつつシステム破壊保護とプッシュ前ガードを維持。
- **邪魔にならないローカル記憶（AutoMemory）**：SQLite WAL + FTS5 + ナレッジグラフで `<2ms` のゼロラウンドトリップ先読みを実現。`[Memory · X hits]` カプセルから注入理由（*Why Injected*）を確認でき、削除・`AGENTS.md` ピン留め（realpath 検証付き）・`<untrusted_memory>` 隔離・`SKILL.md` 蒸留に対応。
- **キャッシュ安全・マルチクライアント統一ランタイム**：固定 10 個のトップレベル Schema でプロンプトキャッシュを安定化（ヒット率 `~100%`）。サブエージェント専用ツールプール、`call_extended_tool`、5 段階思考予算、Hashline 編集、コスト上限サーキットブレーカー、MCP stdio、Local / Docker 実行バックエンド（`app/electron/exec/` に SSH バックエンドモジュールも同梱）を GUI・`aether tui`・CLI・`aetherai/sdk` で共有。

---

## 位置づけ比較

| 機能 | 一般的な単一モデル CLI Agent | クラウド IDE アシスタント | **Aether** |
| :--- | :--- | :--- | :--- |
| モデル選択と比較 | 通常 1 プロバイダ/モデルに固定 | サブスク管理型 | **BYO API / Ollama + 内蔵 Arena 2.0** |
| 勝者差分のディスク反映 | 手動コピー＆ペースト | 手動 | **ワンクリック `arena:apply-patch`** |
| 編集安全性とロールバック | Git undo / 手動チェックポイント | エディタ履歴 | **書き込み前スナップショット + `[Revert]`** |
| ローカル長期メモリ | Markdown ルール中心 | クラウド / ワークスペース規則 | **SQLite FTS5 + KG（`<2ms`）+ `AGENTS.md`** |
| ランタイム共有クライアント | CLI のみ | エディタのみ | **Windows GUI + Ink TUI + CLI + Node SDK** |

Aether はローカルファースト設計です。セッション・メモリ・評価データ・暗号化された認証情報はローカル SQLite に保存されます（外部ホスティングモデルへの送信内容は各プロバイダのデータポリシーに従います）。

---

## クイックスタート

### 1. Windows デスクトップ版（推奨）

[GitHub Releases](https://github.com/TQSY114514/Aether/releases) からダウンロード：

- **`aetherai-setup-x.y.z.exe`**（標準インストーラー・自動更新対応・**推奨**）
- **`aetherai-x.y.z.exe`**（ポータブル単一ファイル版・インストール不要）

> **Windows SmartScreen について**：個人開発・商用コード署名証明書なしのため、初回起動時に「Windows によって PC が保護されました」と表示された場合は **詳細情報 → 実行** を選択してください（詳細：[docs/smart-screen-faq.md](./docs/smart-screen-faq.md)）。

### 2. ターミナル TUI・ヘッドレス CLI・SDK（Node.js ≥ 22）

```bash
# ヘッドレス CLI と Electron 非依存 SDK をグローバルインストール
npm install -g aetherai

# 設定済みモデル一覧を表示
aether --list-models

# ワンショットタスク
aether "テストスイートを実行して失敗したテストを修正" --model deepseek

# コマンドの権限判定をプレビュー（dry-run・実行時サンドボックス検証は含まず）
aether rules check "npm test" --mode plan

# 自動化向けヘッドレス JSONL RPC サーバー
aether --mode rpc

# ソースコードからインタラクティブ Ink 7 ターミナル TUI を起動（初回のみ app/ と app/tui/ の両方に依存をインストール）：
cd app && npm install
cd tui && npm install && cd ..
node cli.js tui
node cli.js tui --session 42
```

> **補足**：インタラクティブ Ink 7 ターミナル TUI（`app/tui/`）は現在ソースチェックアウトから `app/`（`better-sqlite3` と共通ランタイム用）と `app/tui/` の両方の依存関係をインストールして起動します。操作キーは [docs/tui-keys.md](./docs/tui-keys.md)（`Shift+Tab`、`Ctrl+O`、`/diff`、`/undo`、`/compact`、`/compress-fast`）を参照してください。公開中の `aetherai` npm パッケージにはヘッドレス CLI と Electron 非依存 SDK（`aetherai/sdk`）が同梱されます。

### 3. モデルプロバイダの設定

初回起動後、**設定 → プロバイダ (Providers)** から 1 つ以上のエンドポイントを追加してください（OpenAI Chat `/chat/completions`・Anthropic `/messages`・OpenAI Responses `/responses` に対応。Gemini は OpenRouter 等の OpenAI 互換エンドポイント経由で利用可能）：

| プロバイダ | 通信形式 | Base URL 例 | 主な用途 |
| :--- | :--- | :--- | :--- |
| **DeepSeek API** | OpenAI 互換 | `https://api.deepseek.com/v1` | 低コストで安定した日常コーディング・デバッグ |
| **OpenRouter** | OpenAI 互換 | `https://openrouter.ai/api/v1` | 単一キーで Claude / GPT / Gemini / Qwen を利用（**Arena** 比較に最適） |
| **Ollama / LM Studio** | OpenAI 互換 | `http://127.0.0.1:11434/v1` | API コストゼロの完全オフラインローカル推論 |

### 4. ソースコードからビルド・ローカル Demo

```bash
git clone https://github.com/TQSY114514/Aether.git
cd Aether

# Windows：依存インストール・ビルド・Electron 起動
.\start.bat          # PowerShell（git HEAD 変更時に自動再ビルド、--build で強制）

# macOS / Linux：初回に TUI 依存をインストール（app/ は start.sh が処理）してから TUI 起動（--desktop で GUI）
(cd app/tui && npm install)
./start.sh
./start.sh --desktop
```

ブラウザ上で試せるインタラクティブデモ（`45s Interactive Workbench Demo`）も [website/](./website/README.md) に同梱しています（先に `app/` で依存関係をインストールし、`cd website && npm ci && npm run dev`）。

---

## アーキテクチャ概要

```mermaid
flowchart LR
  Input["ユーザー入力"] --> Router["プレフィックスキャッシュ安全 Router<br/>(固定 10 Schema, ~100% キャッシュヒット)"]
  Router --> ModeCheck{"Plan / Act / YOLO ゲート"}
  ModeCheck -- "Plan" --> ReadOnly["読み取り専用ツール<br/>+ 構造化 session_plan"]
  ModeCheck -- "Act" --> RiskCheck{"高リスク検査<br/>(機密/破壊的 Shell)"}
  ModeCheck -- "YOLO" --> Snap["書き込み前スナップショット<br/>(Git ツリー / 増分)"]
  RiskCheck -- "高リスク検知" --> Confirm["手動確認カード"]
  RiskCheck -- "安全 / Soft-CWD" --> Snap
  Confirm -- "承認" --> Snap
  Snap --> Exec["実行バックエンド<br/>(Local / Docker)"]
  Exec --> InlineDiff["インライン Diff プレビュー<br/>+ ワンクリック [Revert]"]
  InlineDiff --> Sanitize["toolResultMiddleware<br/>(機密マスク + 出力退避)"]
  Sanitize --> Loop["次ターンループ"]
```

`CORE_10_TOOLS` の固定 10 Schema：
`read_file`, `edit_file`, `write_file`, `grep_search`, `glob_files`, `run_command`, `ask_user`, `session_plan`, `dispatch_subagent`, `call_extended_tool`.

---

## 主なサブシステム

<details>
<summary><strong>1. ワークベンチ UI・Soft-CWD・テーマ（6 種類 + Auto）</strong></summary>

- **2×3 サイドバーナビ + 常駐 38px アクティビティレール**：左下部ナビで `Chat / Arena / Models / Memory / Plugins / Settings` へ即移動。右レールは `Overview`（非同期 `gh` Pull Request・セッション分離サブエージェント・成果物・Git スナップショット）、`Changes`、`Agents`、`Files`、`Preview`、`Terminal` を常駐表示。
- **優先度順サイドバー & 検索**：`needsInput` → `running` → `attention` → `pinned` の順で自動整列し、`@tanstack/react-virtual` と FTS5 全文検索（`Ctrl+K`）を装備。
- **Soft-CWD & CodeMirror 6 ゴースト補完**：自由なディレクトリ移動・パスジャンプ、IME 安全な行内ゴースト補完、4 コントロール統合 HUD（`Plan/Act/YOLO`、モデル、思考深度、トークン/復元）。
- **6 テーマ + Auto**：**Archival Atelier (Light)**、**Obsidian Foundry (Dark)**、**Drafting Ledger** ほか（`docs/ui-design.md`）。

</details>

<details>
<summary><strong>2. AutoMemory・Arena 2.0・思考予算・拡張機能</strong></summary>

- **AutoMemory**：`project` / `preference` / `fact` / `context` / `review` の 5 種別、ルート `AGENTS.md` / `AETHER.md` 自動検出、ワークスペース隔離（`getMemoriesScoped`）、`<untrusted_memory>` 隔離、`SKILL.md` 自動蒸留。
- **Arena 2.0**：2〜4 モデル並行盲検、`Coding` / `Reasoning` / `Translation` 別 ELO、`objectiveArena.js` / `agentArena.js` 自動評価、`arena:apply-patch`、Markdown レポート出力。
- **適応型思考予算・Hashline 編集・自愈**：`minimal 1k`〜`max 32k tokens` の 5 段階思考制御、`patchEngine.js` ハッシュアンカー編集、孤立 `tool_calls` の自動修復、リアルタイムコスト上限停止。
- **Skills・MCP・マルチモーダル**：権限宣言付き `SKILL.md`、名前空間分離 MCP stdio、Local / Docker 実行バックエンド（`app/electron/exec/` に SSH バックエンドモジュールあり）、SQLite `message.attachment` 画像永続化。

</details>

<details>
<summary><strong>3. ゼロ依存ネイティブコア・サブエージェント受信箱・多ベンダー耐障害性</strong></summary>

- **ゼロ依存 Rust & Go コア**：任意の `native/aether-core`（Rust・外部 crate ゼロ）により `app/src`（197 ファイル）で `grep` **6.8×**・160 KB `estimateTokens` **2.7×**（`<4096` 文字は JS 高速経路）・`scanSecrets` **1.7×**・`walk` **1.6×** 高速化；`services/aether-gateway` は Go 標準ライブラリのみのサイドカー。
- **サブエージェント受信箱・チーム・墓標**：非割り込み未読通知（`send_agent_message` / `read_inbox`、`agent.subagentMailbox` フラグ制御）、明示的コラボチーム、書き込みリース競合ガード（`fileOwnership.js`）、再起動を跨ぐ `subagent_tombstones`。
- **ベンダー別思考制御 & 拒否パラメータ自動回避**：Moonshot/Kimi・Z.ai/GLM・Volcengine/Doubao・DeepSeek v3.1〜v4・Claude 4+ `output_config.effort`・明示 `off`/`disabled` に対応。HTTP 400/422 拒否パラメータ除外リトライ（`refusedParams.js`）および `AbortError` を除外した EOF/ソケット再試行を実装。
- **多言語 & 視覚監査**：14 言語生成（`en`/`zh-CN`/`zh-TW` 100%、他ロケールは `app/scripts/check-i18n.js` で追跡）、RTL 時のコードブロック LTR 固定、8 シナリオのヘッドレス Chrome マルチテーマ監査（`cd app && npm run build && npm run audit:ui`）。

</details>

<details>
<summary><strong>任意のサイドバー相棒（Aether ちゃん）</strong></summary>

<p align="center">
  <img src="./assets/readme-mascot.webp" width="220" alt="Aether ちゃん — 任意のサイドバーデスクトップ相棒" />
</p>

<p align="center">
  設定の <code>ux.mascotCompanion</code> からいつでもオン/オフできます。
</p>

</details>

---

## 謝辞 (Acknowledgements)

Aether の中核設計・マルチエージェント・UX は [Claude Code](https://claude.ai/code)、[OpenAI Codex CLI](https://github.com/openai/codex)、[pi (`pi-mono`)](https://github.com/badlogic/pi-mono)、[oh-my-pi (`omp`)](https://github.com/can1357/oh-my-pi)、[Aider](https://github.com/Aider-AI/aider)、[OpenClaw](https://github.com/openclaw/openclaw)、[Hermes Agent](https://github.com/NousResearch/hermes-agent)、[DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness)、[Qwen Code](https://github.com/QwenLM/qwen-code)、[OpenCode](https://github.com/sst/opencode)、[Alma](https://github.com/yetone/alma)、[springy-cursor](https://github.com/TQSY114514/springy-cursor) から着想を得ています。

また、セキュリティ検証と PR レビューを支える [GitHub CodeQL](https://codeql.github.com/)・[OSV-Scanner](https://github.com/google/osv-scanner)・[CodeRabbit](https://coderabbit.ai)・[Greptile](https://greptile.com)・[Sourcery](https://sourcery.ai)・[Amazon Q Developer](https://aws.amazon.com/q/developer/) にも感謝します。全一覧は [docs/acknowledgements.md](./docs/acknowledgements.md)、同梱 npm 本番依存は [THIRD-PARTY-NOTICES.md](./THIRD-PARTY-NOTICES.md) をご参照ください。

---

## コントリビューション・ライセンス

- **Issue / 要望**：[GitHub Issues](https://github.com/TQSY114514/Aether/issues/new)
- **ドキュメント**：[CONTRIBUTING.md](./CONTRIBUTING.md) · [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md) · [AGENTS.md](./AGENTS.md) · [docs/README.md](./docs/README.md) · [docs/roadmap.md](./docs/roadmap.md)
- **ライセンス**：[MIT](./LICENSE) © 2025–2026 Aether
