<div align="center">

<img src="./assets/readme-mascot.webp" width="240" alt="Aether（エーテル）全身キャラクターアート — System Operator。サイドバー companion（Desktop Pet）は任意。" />

# Aether

### 高確信度のローカルファースト AI エンジニアリングワークベンチ。Zero Slop。

モデルの実証評価、プロジェクト作業スペースの文脉、受控されたエージェント実行をシームレスに統合するポストデジタル・ミニマリズム開発ワークベンチ。

プレフィックスキャッシュ安全な二層ツールルーティング · Plan / Act / YOLO ゲートと Soft-CWD による即時スナップショットロールバック · 邪魔にならない不可視メモリ · 高コントラストな白黒インダストリアルデザイン。

[![release](https://img.shields.io/github/v/release/TQSY114514/Aether.svg?style=flat-square&color=8250df&labelColor=161b22&label=release)](https://github.com/TQSY114514/Aether/releases)
[![downloads](https://img.shields.io/github/downloads/TQSY114514/Aether/total?style=flat-square&color=3fb950&labelColor=161b22&logo=github&logoColor=white&label=downloads)](https://github.com/TQSY114514/Aether/releases)
[![npm downloads](https://img.shields.io/npm/dt/aetherai.svg?style=flat-square&color=3fb950&labelColor=161b22&logo=npm&logoColor=white&label=downloads)](https://www.npmjs.com/package/aetherai)
[![npm](https://img.shields.io/npm/v/aetherai.svg?style=flat-square&color=cb3837&labelColor=161b22&logo=npm&logoColor=white)](https://www.npmjs.com/package/aetherai)
[![ci](https://img.shields.io/github/actions/workflow/status/TQSY114514/Aether/ci.yml?branch=master&event=push&style=flat-square&label=ci&labelColor=161b22&logo=githubactions&logoColor=white)](https://github.com/TQSY114514/Aether/actions/workflows/ci.yml)
[![license](https://img.shields.io/badge/license-MIT-8b949e?style=flat-square&labelColor=161b22&label=license)](./LICENSE)
[![platform](https://img.shields.io/badge/platform-Windows-0078d4?style=flat-square&labelColor=161b22&logo=windows&logoColor=white)](#デスクトップ版-windows--推奨)

[English](./README.md) · [简体中文](./README.zh-CN.md) · **[日本語](./README.ja.md)**

</div>

---

## 60 秒でわかる Aether

市販の多くの AI コーディングツールは単一のモデルを選択して盲信することを求めます。Aether はモデルをプラグイン可能なコンピュートエンジンとして扱い、コントロール権を常にあなたへ提供します:

1. **実際のタスクで実測（Arena 2.0）。** 内蔵の**アリーナ (Arena)** を開き、1つのプロンプトを複数のモデルに並行して送信し、最良の回答に投票。タスク種別（コーディング、推論、翻訳）ごとにローカル ELO レーティングがリアルタイムに更新され、勝者モデルの生成差分（Diff）をワンクリックで実ディスクに反映（`arena:apply-patch`）できます。
2. **Plan / Act / YOLO 実行ゲート、Soft-CWD & 書き込み前スナップショット。** 煩雑な 6 軸権限マトリクスを廃止し、`Plan`（読み取り専用の計画探索）、`Act`（Soft-CWD により通常ディレクトリを含め中断なし自動実行し、機密認証ファイルや破壊的コマンドのみ確認）、`YOLO`（確認ポップアップ完全省略・システム破壊保護とプッシュ前ガード維持）の 3 モードに集約。ファイル変更前に軽量 Git ツリー/増分スナップショットを作成し、インライン差分カードとワンクリック `[Revert]` 復元を提供。
3. **プレフィックスキャッシュ安全な二層ツールルーティング。** 10 個の固定トップレベル Schema により、フェーズ切り替えによる API プロンプトキャッシュの破棄を完全に防止（キャッシュヒット率 ~100%）。サブエージェント専用ツールプールとセカンダリゲートウェイを活用。
4. **邪魔にならない不可視メモリ（AutoMemory）。** 独立した管理画面を廃止し、アシスタントヘッダーに `[Memory · X hits]` カプセルを表示。注入理由（Why Injected）を確認し、ワンクリックで削除や `AGENTS.md` へのピン留め（シンボリックリンク防御付き）が可能。再利用可能なワークフローはインラインで `SKILL.md` に蒸留。
5. **Soft-CWD ワークベンチ、AGY 風概要パネル、常駐アクティビティレール & 多言語コア。** ステータス優先のチャットサイドバーに 2×3 下部ナビ（`Chat` / `Arena` / `Models` / `Memory` / `Plugins` / `Settings`）を備え、右側に常駐 38px のアクティビティレール（`Overview` / `Changes` / `Agents` / `Files` / `Preview` / `Terminal`）を配置。AGY 風概要パネル（非同期 `gh` Pull Request、セッション単位で厳格に分離されたサブエージェント、成果物、Git スナップショット）、脱テンプレートの 3 テーマ（**Archival Atelier** / **Obsidian Foundry** / **Drafting Ledger**）、再設定可能な 120 秒アイドルタイムアウト（DeepSeek 等の長文推論対応）、CodeMirror 6 行内ゴースト補完、任意の **Aether ちゃん**（`ux.mascotCompanion`）、およびゼロ依存の多言語コア（Rust / Go / Python `uv` / WebAssembly）を統合。

<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/readme-hero-dark.png" />
  <source media="(prefers-color-scheme: light)" srcset="./assets/readme-hero-light.png" />
  <img src="./assets/readme-hero.png" width="930" alt="Aether — Local-first Multi-Model AI Workbench: Arena 2.0, Plan/Act gate, pre-write rollback, AutoMemory" />
</picture>

</div>

---

## ダウンロードとクイックスタート

> **推奨エディション**: Aether の開発重心およびすべての主要機能（ビジュアル Arena、知識グラフ管理、インライン Diff レビュー）は **Windows デスクトップ版** に集約されています。通常の利用では **Windows デスクトップ版のダウンロードを強く推奨します**。

### デスクトップ版 (Windows · 推奨)

[GitHub Releases](https://github.com/TQSY114514/Aether/releases) から最新リリースをダウンロードしてください:

- **`aetherai-setup-x.y.z.exe`**（インストーラー、推奨、自動更新対応）
- **`aetherai-x.y.z.exe`**（ポータブル版、インストール不要）

> **Windows SmartScreen の警告について**: Aether は商用コード署名証明書を持たない個人開発者によって開発されています。Windows 11 / Defender で「Windows によって PC が保護されました」と表示された場合は、**詳細情報 → 実行** をクリックしてください。プロジェクトは 100% オープンソースです。

### ターミナル版 & CLI (Node.js ≥ 22)

```bash
# グローバルインストール
npm install -g aetherai

# インタラクティブターミナル UI の起動
aether tui

# ワンショットタスク
aether "テストスイートを実行して失敗したテストを修正" --model deepseek

# 自動化用のヘッドレス JSONL RPC
aether --mode rpc
```

### ソースコードから実行

```powershell
git clone https://github.com/TQSY114514/Aether.git
cd Aether
.\start.bat      # PowerShell（git HEAD 変更時にフロントエンドを自動再ビルド、--build で強制）
```

---

## コア機能

- **Soft-CWD & ディレクトリ制限なしのファイルジャンプ (`CwdNavigator.tsx` / `FileTree.tsx`)**: 現在の起点ディレクトリ（お気に入り ⭐、エクスプローラー表示、`cd` コピー）を維持しつつ、ロックのないファイルツリー閲覧とメッセージ内のファイルパスからの即時ジャンプに対応。
- **CodeMirror 6 ゴースト補完・優先度順サイドバー & 任意マスコット**: IME 対応の行内ゴーストテキスト＋Tab 補完（スラッシュ引数チェーン対応）、`needsInput → running → attention → pinned` の優先並び替えと仮想スクロール、FTS5 全文検索（`Ctrl+K`）、および任意で有効化できるサイドバー相棒 **Aether ちゃん**（`ux.mascotCompanion`）を搭載。
- **マルチモデルアリーナ 2.0 (Arena)**: リアルタイム並行生成、自動評価ベンチマーク（`objectiveArena.js` / `agentArena.js`）、タスク意図（コーディング/推論/翻訳）別の ELO ランキング、勝者コードパッチのワンクリック実ディスク反映（`arena:apply-patch`）。
- **プレフィックスキャッシュ安全な二層ツールルーティング**: 10 個の固定トップレベル Schema により、フェーズ切り替えによる API プロンプトキャッシュの破棄を完全に防止（キャッシュヒット率 ~100%）。
- **Plan / Act / YOLO 実行ゲート、Soft-CWD & 書き込み前スナップショット**: `Plan`（読み取り専用）、`Act`（Soft-CWD による通常ディレクトリの自動実行・機密ファイルと破壊的コマンドのみ確認）、`YOLO`（全確認スキップ・システム破壊保護維持）の 3 モードとインライン差分 `[Revert]` 即時ロールバック。
- **5段階の適応型思考予算制御 (Thinking Depth)**: `minimal 1k` から `max 32k tokens` まで、モデルの推論深度を直観的にダイヤル調整（Claude 3.7 / DeepSeek R1 / Gemini 2.5 / OpenAI o-series 対応）。
- **Hashline ハッシュアンカー編集 (Hashline Edits)**: `patchEngine.js` による行内容ハッシュアンカー編集。複数ファイルや長文コンテキストでの同時編集時の行番号ドリフトとパッチ競合を根絶。
- **ターミナル TUI & リアルタイムストリーミング実行**: `aether tui`（Ink v5 駆動）によるターミナル対話インターフェース。ツール呼び出しブロック内で標準出力をリアルタイムストリーミング、即時中断に対応。
- **コンテキスト圧縮 (Compaction)**: ツール呼び出しのペアと重要な技術的決定を完全に保持した履歴の自動要約。
- **MCP エコシステム拡張**: プレフィックス名前空間衝突防止を備えた任意の Model Context Protocol stdio サーバーをシームレスに接続。
- **不可視 AutoMemory とスキル蒸留**: アシスタントヘッダーに埋め込まれた `[Memory · X hits]` カプセル、透明な注入理由 Popover、`AGENTS.md` へのピン留め（シンボリックリンク防御付き）、および `SKILL.md` へのインライン自動蒸留。
- **合一 HUD・2×3 サイドバーナビ & 常駐アクティビティレール**: 入力欄 HUD（Plan/Act/YOLO、モデル、思考深度、トークン/費用と即時ロールバック）、2×3 下部ナビ（Chat / Arena / Models / Memory / Plugins / Settings）、および右側の常駐 38px アクティビティレール。
- **マルチモーダル原生対応 & SQLite 画像永続化**: 入力欄でのクリップボード画像貼り付け（`Ctrl+V`）やドラッグ＆ドロップに対応。添付画像は外部ストレージに依存せず SQLite `message.attachment` に安全に永続化され、ユーザーメッセージ気泡内でレスポンシブなサムネイルとして復元・表示。

---

## 謝辞 (Acknowledgements)

Aether の設計とコードベースは、以下のオープンソースプロジェクトやエンジニアリング実践から具体的な知見を得ています:

### Agent ランタイムとコーディングハーネス
- **[Claude Code](https://claude.ai/code) (Anthropic)** — カスケード型 `AGENTS.md` 探索（`projectInstructions.js`）、圧縮後の重要ファイル再水和（`compaction.js`）、検証デバッグループ（`debugAgent.js`）、10 点ライフサイクルフック（`hooks.js`）、段階的権限モデル（`trustEngine.js`）、`Ctrl+T` タスクパネル、`ask_user` 構造化プロンプト、およびインライン Diff プレビュー（`toolImpact.js`）。
- **[OpenAI Codex CLI](https://github.com/openai/codex)** — テストと Git Diff の証拠に基づく検証ループ（`toolLoop.js`）、カスケード型指示探索、TUI コンパクト実行タイマー、単一キー権限ショートカット（`y/s/a/n`）、およびチェックポイント巻き戻し（`rewind`）UX。
- **[pi (`pi-mono`)](https://github.com/badlogic/pi-mono) (Mario Zechner)** — `AgentMessage` UI・通信層分離抽象化、統合イベントストリームテレメトリ（`agentEvents.js`）、実行中の動的ステアリング（`steering.js`）、および巨大出力の `$TMPDIR` ディスク退避と末尾プレビュー（`toolResultMiddleware.js`）。
- **[OpenCode](https://github.com/sst/opencode)** — ターミナル TUI キーボード状態マシンと Timed Leader Key（`keyHandlers.js`）、ウィンドウ化 `DialogSelect` リスト、コンパイル時プロンプトキャッシュポリシー（`cachePolicy.js`）、およびコンテキストバジェットマネージャー（`contextBudget.js`）。
- **[oh-my-pi (`omp`)](https://github.com/can1357/oh-my-pi) & [robomp](https://github.com/can1357/oh-my-pi/tree/main/python/robomp)** (Can Bölük / Stencil Labs, [omp.sh](https://omp.sh)) — ターミナル AI コーディングハーネス、自動 Triage/PR ワークフロー（`robomp`）、`omp-edit` ハッシュアンカー編集（`patchEngine.js` の Hashline Edits）、`tools.commands` プレフィックスキャッシュ Schema 最適化 & `advisor` ターンレビュー（`toolLoop.js`）、`pi-mnemopi` 着想のメモリ運用、デフォルト有効のアイドル次入力予測（`Tab` / `ArrowRight` 採用、`poorMode`/`plan` 自動スキップ）、LSP/DAP シンボル認識コードインテリジェンス、およびマルチ Worktree サブエージェントオーケストレーション。
- **[Aider](https://github.com/Aider-AI/aider)** — `<<<<<<< SEARCH ... >>>>>>> REPLACE` 耐障害パッチパーサー（`patchEngine.js`）、Git ワークフロー統合、およびコンテキスト圧縮ハンドオフ設計。
- **[ZCode](https://github.com/zai-org/ZCode) (Z.ai)** — 8 段階カスケードファジー編集マッチャー（`editMatchers.js`）、書き込み前の読み取りタイムスタンプ鮮度ガード（`sessionContext.js` `readFileState`）、バックグラウンドタスクの `branchGeneration` 分離と通知集約（`backgroundTasks.js`）、`CommandPalette` カテゴリタブ・ワークスペースファイルジャンプ、サイドバー 2×3 下部ナビ、組み込みマルチ Agent ロールとワークフローテンプレート（`.aether/agents`、`.aether/workflows`）、および GitHub URL / `owner/repo` スキルインストーラー（`skills.js`）。
- **[Alma](https://github.com/yetone/alma) (`yetone/alma`)** — Go `server-go` sidecar 構成に着想を得たゼロ依存標準ライブラリ Go ゲートウェイ（`services/aether-gateway/`）、サイドバー下部ナビ構成（`SidebarFooterNav.tsx`）、および `desktop-native/` の UI・モーション設計（コンパクトなサイドバーヘッダーと細線アクティブカード、1 秒自動折り返しと `mask-image` シマー付き `ThinkingBlock`、上方向ホイールでの追従即解除、コピー時のフラットウォッシュ演出）。
- **[Gemini CLI](https://github.com/google-gemini/gemini-cli) & [aichat](https://github.com/sigoden/aichat)** — トークンバジェット見積もり（`contextBudget.js`）、承認モード切り替え、および 50ms イベントストリームデバウンス集約（`runSession.js`）。
- **[Cline](https://github.com/cline/cline)、[Roo Code](https://github.com/RooVetGit/Roo-Code) & [Continue](https://github.com/continuedev/continue)** — ツール出力の折りたたみ・トリミング戦略（`compaction.js`）、可視化サブステップ追跡、および宣言的設定スキーマ（`.aether/config.json`）。
- **[Cursor](https://cursor.com) & [Trae](https://trae.ai)** — クリップボード画像の直接貼り付け（`Ctrl+V`）、複数画像のドラッグ＆ドロップ吸着、およびレスポンシブな吹き出し内メディアプレビューの人間工学（`MessageBubble.tsx`）。
- **[Crush](https://github.com/charmbracelet/crush) (Charmbracelet)** — ゼロ設定の LSP セマンティックレーダー（`lsp_definition`、`lsp_references`、`lsp_diagnostics` の ripgrep/正規表現フォールバック）、ゼロ依存の書き込み後インメモリ構文チェック `fastSyntaxCheck`、構造化プロセスクラッシュ抽出（`processTap.js`）、および低ノイズなターミナル出力 UX。
- **[Search](https://github.com/driceroland/Search) (`driceroland/Search`)** — マルチ粒度ローカルリポジトリ検索とコンテキスト認識コード検索パイプラインの設計着想（`registry.js`、`repoMap.js`）。
- **[Warp Agent CLI](https://www.warp.dev/agent-cli)** — 宣言的タスク別モデルルーティングルール（`projectConfig.js` の `routingRules`、`chat-send.handler.js`）とカスタム正規表現による機密情報マスキング（`toolResultMiddleware.js` の `redactPatterns`）。

### コンテキスト・メモリ・安全機構
- **[OpenClaw](https://github.com/openclaw/openclaw)** — コンテキスト圧縮アルゴリズム（`compaction.js`）、不正なツール呼び出し自動修復（`toolCallRepair.js`）、読み取り専用ツールキャッシュ（`toolCache.js`）、意味的無限ループハッシュ検知（`toolResultHash.js`）、およびツール結果サニタイズミドルウェア（`toolResultMiddleware.js`）。
- **[Hermes Agent](https://github.com/NousResearch/hermes-agent)** — 反復バジェット制御とグレースフル終了（`iterationBudget.js`）、SQLite + FTS5 長期メモリ（`autoMemory.js`）、エンティティ関係知識グラフ（`knowledgeGraph.js`）、対話軌跡圧縮（`trajectory.js`）、長期スキル習得（`habitLearner.js`）、および **v1.0.0（"The Olympus Release"）** の Prompt Cache テレメトリ・5 分キャッシュウォームウィンドウカウントダウン（ローカル推定、キープアライブ通信なし）、`cache_write_tokens` 整合、ターミナル・`pythonBridge.js` における機密環境変数除去。
- **[AgentMemoryRepo](https://github.com/AgentMemoryRepo/agentmemoryrepo)** — メモリ出典メタデータに着想を得た `[source: session:<id>; added: YYYY-MM-DD]` の出典注釈（再インポート時に自動除去、`memoryProjector.js`）。
- **[Wish](https://github.com/WindustH/wish-core) (WindustH)** — プロンプトキャッシュを保護するオンデマンド CLI ブリッジ、Windows Win32 Job Object によるカーネルレベルのプロセスツリー統治、および Fetch ベースの高耐障害性ストリーム状態マシン。
- **[DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness)** — ローカルゲートウェイのループバックバインドおよび HTTP Host ヘッダー検証による DNS Rebinding 防御（QVD-2026-57410 防御実践）、ホバースクロールバー、サイドバー密度、ワークスペースパネル構成、およびバッジ行の視覚規約。
- **[Open Math Harness](https://github.com/openmathmodel/open-math-harness) (SAIR Foundation)** — マイクロカーネルアーキテクチャ不変条件とヘッドレス隔離（`architecture.rs` の静的解析に着想を得た 5 重の `check-architecture.js` ゲート、および `database.js` の Electron 依存分離）。

### 評価・コードレビュー・マルチ Agent オーケストレーション
- **[Qwen Code](https://github.com/QwenLM/qwen-code) & [Qwen-Coder](https://github.com/QwenLM/Qwen3-Coder)** (Alibaba Cloud) — Agent Arena マルチモデル並行競合実行と Git Worktree 隔離実行（`/arena` に着想を得た `shadowGit.js` および `arena:apply-patch`）、`qwencoder-eval` 評価設計、および思考パラメータ適応（`reasoning.js` の `enable_thinking`）。
- **[LMSYS Chatbot Arena](https://chat.lmsys.org/) & [SWE-bench](https://www.swebench.com/)** — 組み込みローカルモデルアリーナ（`arena.handler.js`）、ブラインドペア ELO ランキングシステム、およびコーディング能力評価ハーネス。
- **[Paperclip](https://github.com/paperclipai/paperclip)** — Agent ランタイム制御プレーンガバナンス（`AgentSettings.tsx`）、ロール分離されたマルチ Agent 交差検証（`securityAudit.js` における `Hunter != Verifier`、`agentRoles.js`）、および計画ステップの自動進行（`planning.js`）。
- **[OpenHands](https://github.com/All-Hands-AI/OpenHands) (All-Hands AI)** — マルチバックエンド実行抽象化（`backend.js`、`dockerBackend.js`、`sshBackend.js`）と永続的なサブエージェントサンドボックスワークフロー。
- **[Jules](https://jules.google.com)** (Google Labs)、**[Grok Build](https://x.ai)**、**[Amp](https://ampcode.com)** & **[Devin Desktop (Windsurf)](https://windsurf.com)** — 非同期バックグラウンドコーディング Agent、特化型サブ Agent ロール定義（`agentRoles.js`）、バックグラウンドタスク実行状態マシン（`backgroundTasks.js`）、および実行タイムラインドロワーの設計着想。
- **[Kiro](https://aws.amazon.com/q/developer/)** — 適応型推論深度制御（`reasoning.js` / `EffortControl.tsx`）およびインラインサブエージェント実行ビジュアル（`SubagentDeck.tsx`）。
- **[DS4](https://gist.github.com/antirez) (Salvatore Sanfilippo)** & **[Evolver](https://github.com/EvoMap/evolver)** — 実行前の階層的タスク分解（`planning.js`）およびゲノム進化プロトコル (GEP) 戦略内省アーキテクチャ。
- **[CodeRabbit](https://coderabbit.ai), [Sourcery](https://sourcery.ai) & [Greptile](https://greptile.com)** — 自動 PR 行単位コードレビュー、添付ファイル逆シリアル化の正規化防御（`normalizeLoadedMessages`）、AST 認識の高リスク API 遮断（`.coderabbit.yaml`）、リアルタイムコードリファクタリング提案、およびリポジトリ全体のセマンティックグラフ回帰防御。
- **[Amazon Q Developer](https://aws.amazon.com/q/developer/)、[Kilo Code](https://kilocode.ai) & [GitHub CodeQL](https://codeql.github.com/)** — 自動 PR 変更検証、セッション間データ整合性チェック、高度なセマンティックコード解析、および継続的静的セキュリティスキャン (SAST)。

### コアインフラストラクチャと UI エコシステム
- **ランタイム・ビルド・多言語コア**：[Electron](https://www.electronjs.org) · [better-sqlite3](https://github.com/WiseLibs/better-sqlite3) (Joshua Wise) · [Ink v5](https://github.com/vadimdemedes/ink) (Vadim Demedes) · [React](https://react.dev) · [Zustand](https://github.com/pmndrs/zustand) (Poimandres) · [Tailwind CSS](https://tailwindcss.com) · [Vite](https://vite.dev) / [Rolldown](https://rolldown.rs) · [Rust](https://www.rust-lang.org) · [Go](https://go.dev) · [Python](https://www.python.org)（[uv](https://docs.astral.sh/uv/)）· [WebAssembly](https://webassembly.org)。
- **テスト・検証基盤**：[Vitest](https://vitest.dev) · [Playwright](https://playwright.dev)。
- **UI・エディタ・描画パイプライン**：[CodeMirror 6](https://codemirror.net) · [TanStack Virtual](https://tanstack.com/virtual) · [highlight.js](https://highlightjs.org) · [Lucide Icons](https://lucide.dev) · [DOMPurify](https://github.com/cure53/DOMPurify) · [Marked](https://marked.js.org) · [KaTeX](https://katex.org)。
- **デザインエンジニアリング・モーション**：[Microsoft Fluent 2](https://fluent2.microsoft.design/layout) · [IBM Carbon](https://carbondesignsystem.com/building-blocks/foundations/spacing/overview)（`DESIGN.md` 4px グリッドと高密度デスクトップ設計）· [affectUI](https://github.com/flohoeller/affectui)（Trace Waterfall・Context Map・コンテナクエリ Agent UI パターン）· [Emil Kowalski](https://emilkowal.ski)（イージング曲線・起点認識ポップオーバー・押下マイクロインタラクション）· [Anthropic Frontend Aesthetics](https://platform.claude.com/cookbook/coding-prompting-for-frontend-aesthetics)（`docs/ui-design.md` の反 AI-Slop 設計指針）。
- **コンポーネントとプロトコル設計**：[Model Context Protocol (MCP)](https://modelcontextprotocol.io) · [shadcn/ui](https://github.com/shadcn-ui/ui) · [Magic UI](https://github.com/magicuidesign/magicui) · [cc-switch](https://github.com/farion1231/cc-switch) · [new-api](https://github.com/QuantumNous/new-api)。
- **自律型 Agent パートナー**：[Google DeepMind Antigravity](https://deepmind.google) — 右上 `WorkspaceQuickMenu`、AGY 風 `OverviewPanel`（PR・セッション分離サブエージェント・成果物・Git スナップショット）、常駐 38px `WorkspaceRail`、原生マルチモーダル画像のダブルクリック拡大 Lightbox モーダル表示とスプリング微アニメーション（`MessageBubble.tsx`）、エンドツーエンドの自律 Agent ワークフロー制御、およびコードベース継続進化パートナー。

---

## コントリビューション

貢献を歓迎します！問題の発見やアイデアがあれば、Issue や Pull Request をお寄せください。

- **バグの報告**: [GitHub Issues](https://github.com/TQSY114514/Aether/issues/new) から送信してください。
- **コントリビューション**: 大きなアーキテクチャ変更を行う前に [CONTRIBUTING.md](./CONTRIBUTING.md) および [docs/roadmap.md](./docs/roadmap.md) をご確認ください。

---

## ライセンス

[MIT](./LICENSE) © 2025-2026 Aether
