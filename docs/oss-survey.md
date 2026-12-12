# 類似 OSS・サービス調査（2026-12-11）

[research.md](research.md) の表を、最新の調査で置き換えるもの。各 README・公式ドキュメントを読んだ結果で、**まだどれも動かしていない**。スター数や最終更新日は第三者ブログ（ContextBolt、2026-09 時点）の数字を含み、こちらでは確認できていない。

## 結論を先に

- 以前の理解「既存 OSS はどれも stdio で、既存ページの書き換えが無い」は**もう正しくない**。2026 年に入って、PATCH（既存ページの編集）と HTTP 化に対応した実装が複数出ている。
- 特に **Softeria/ms-365-mcp-server** は、OneNote の PATCH ツールを持ち、HTTP モードで OAuth を中継し、claude.ai のコールバック URL（`https://claude.ai/api/mcp/auth_callback`）を前提にしたデプロイ手順まで書かれている。コードを書かずに目的に届く可能性がある。
- 一方で、**OneNote の表のセルだけを書き換えることは Graph API の仕様上できない**（後述）。これは土台をどれにしても変わらない制約で、メニューの書き方の決め方に直結する。

## Graph API 由来の制約（どの実装でも共通）

| 制約 | 内容 | 出典 |
| --- | --- | --- |
| 表の行・セルは更新不可 | PATCH で `tr` / `td` は「どの更新操作も非対応」。表は生成 ID を target にして**表ごと replace** するしかない | [Update OneNote page content](https://learn.microsoft.com/en-us/graph/onenote-update-page) |
| 個人アカウントではさらに不安定 | patrikx3 版の作者が、個人アカウント（outlook.com 等）で `td`/`tr` を含む PATCH をすると表が壊れて `<p>` になると報告（2026-04-22 検証）。表ごと replace が個人アカウントで通るかは**未確認** | [patrikx3/onenote-mcp README](https://github.com/patrikx3/onenote-mcp) |
| 生成 ID は更新のたびに変わりうる | 書き換え前に毎回 `?includeIDs=true` で取り直す必要がある | 同上（公式） |
| `p`・`li`・`h1-6` は replace 可（生成 ID 指定） | 1 行ずつの段落や箇条書きなら、その行だけ置き換えられる | 同上（公式） |
| アプリ専用（app-only）認証は廃止 | 2025-03-31 で廃止。必ずユーザー委任（delegated）トークンを使う | [MC1011142](https://mc.merill.net/message/MC1011142) |
| スロットリング | 1 アプリ×1 ユーザーで 120 回/分、400 回/時、同時 5。429 に Retry-After が付かない | [Scalekit の解説](https://www.scalekit.com/blog/onenote-mcp-vs-api)（公式の数字の引用） |
| 変更通知・delta なし | 変更検知は `lastModifiedDateTime` を見るしかない | 同上 |
| 個人アカウントのスコープ | `Notes.ReadWrite`（`.All` なし）を使う。`.All` だと 401 やスコープ落ちが起きる | patrikx3 / singhAmandeep007 README |

## 実装の比較

### Graph API 経由（クラウドの OneNote を読む）

| 実装 | 言語 | 形態 | 認証 | 既存ページ編集 | claude.ai から使えるか | メモ |
| --- | --- | --- | --- | --- | --- | --- |
| **Softeria/ms-365-mcp-server** | TypeScript | stdio / **HTTP** | MSAL。HTTP では OAuth を中継（ステートレス、トークンを持たない）。CIMD 既定オン、DCR は任意 | **あり**（`update-onenote-page-content` = PATCH） | **使える見込み**。デプロイ文書に claude.ai のコールバック URL の登録手順あり | M365 全体のサーバー。`--preset onenote` で OneNote 系だけに絞れる。個人アカウントが既定。最も活発（ContextBolt 調べで約 950 スター、2026-09 時点で更新中） |
| **onelastcommit/onenote-mcp** | TypeScript | stdio / HTTP | デバイスコード（自前 Entra 登録）。HTTP 側は**固定 Bearer トークン** | **あり**（`update_page`、data-id 指定） | 条件付き。claude.ai の「固定ヘッダー認証」はベータで一部の組織のみ。個人プランでは OAuth が無いと繋がらない可能性が高い | Fly.io / Docker のデプロイ手順あり。1 デプロイ 1 アカウント |
| **patrikx3/onenote-mcp** | Node (mjs) | stdio | デバイスコード（自前 Entra 登録） | **あり**（`update_page`、`patch_cell` など表操作） | 不可 | 表操作に特化。ただし個人アカウントでは表の書き込みが壊れると明記 |
| **jacob-hartmann/onenote-mcp** | TypeScript | stdio のみ | 認可コード（client secret あり） | **あり**（`update-page`） | 不可 | 16 ツール＋リソース。CI・CodeQL あり。未マージ PR が多い |
| sandraschi/onenote-mcp | Python | stdio / HTTP | デバイスコード | 不明（26 ツール） | HTTP はあるが OAuth 中継は不明 | Web ダッシュボード付きの大きめな構成 |
| singhAmandeep007/onenote-mcp | TypeScript | stdio | デバイスコード、Microsoft ファーストパーティ client ID | なし（新規作成のみ） | 不可 | 以前のたたき台。ファーストパーティ ID 流用はリモート化では使えない |
| danosb/onenote-mcp | Node | stdio | デバイスコード | なし | 不可 | 2025-04 以降更新なし |
| purpleslurple/onenote-mcp-server | Python | stdio | デバイスコード | なし | 不可 | 2025-07 以降更新なし |
| ZubeidHendricks/azure-onenote-mcp-server | - | stdio | - | - | 不可 | 2025-05 以降更新なし。上 2 つの元 |

### ローカルの OneNote デスクトップを直接操作（COM、Windows 専用）

| 実装 | 内容 |
| --- | --- |
| chrispickford/onenote-mcp | COM 経由で読み書き。バックアップ・リストア、上書き検知、表編集あり。Graph も Azure 登録も不要 |
| umangnine/onenote-mcp、wgthomas/onenote-mcp | 同じく COM。Windows の OneNote デスクトップが必要 |

Windows の OneNote デスクトップが常に動いている前提になる。claude.ai からは使えず、Mac / iPhone 中心なら対象外。表を細かく書き換えられる点だけは Graph より強い。

### ホスト型サービス

| サービス | OneNote の編集 | メモ |
| --- | --- | --- |
| Composio | **あり**（`ONENOTE_UPDATE_ME_PAGE_CONTENT`） | 無料枠あり。トークンは Composio が保持。個人アカウントで動くかは文書が曖昧 |
| Zapier MCP | 追記（Append Note）のみ | 既存内容の置き換えは無い |
| Pipedream | ページ取得・作成など | 編集は未確認 |
| Scalekit | 一覧・作成、Graph への素通し（プロキシ） | 開発者向けの認証基盤 |

いずれも、OneNote の中身とトークンを第三者に預けることになる。

### Microsoft 公式

- Microsoft の公式 MCP カタログ（Work IQ / Agent 365 を含む）に **OneNote は無い**。Work IQ は Microsoft 365 Copilot ライセンスと組織テナントが前提。
- claude.ai の Microsoft 365 コネクタにも OneNote の機能は無い（確認済み、[research.md](research.md)）。

## claude.ai 側の前提（2026-12 時点）

[Claude の connector 認証ドキュメント](https://claude.com/docs/connectors/building/authentication.md) より。

- カスタムコネクタの認証は、OAuth（DCR か CIMD）、固定ヘッダー（**ベータ、一部の組織のみ**）、認証なし、の 3 種類。個人で確実に使えるのは OAuth。
- コールバック URL は `https://claude.ai/api/mcp/auth_callback`（Web・デスクトップ・モバイル共通）。Claude Code はループバック（`http://localhost:<任意ポート>/callback`）。
- Entra ID を**そのまま**認可サーバーにすると、MCP サーバーの URL を Application ID URI として登録する必要があり、検証済みドメインが要る。Entra は DCR も CIMD も無い。したがって、**自前の OAuth 層で Microsoft のログインを中継する**のが現実的（Softeria も Cloudflare のテンプレートもこの形）。
- MCP 仕様は 2026-07-28 版でステートレス化。Claude 側の対応は順次展開中。
- 社内ネットワークの MCP を繋ぐ「MCP tunnels」は Enterprise プラン限定で、今回は使えない。

## 参考

- https://github.com/Softeria/ms-365-mcp-server（docs/deployment.md に claude.ai 向け手順）
- https://github.com/onelastcommit/onenote-mcp
- https://github.com/patrikx3/onenote-mcp
- https://github.com/jacob-hartmann/onenote-mcp
- https://github.com/sandraschi/onenote-mcp
- https://github.com/chrispickford/onenote-mcp
- https://contextbolt.com/blog/onenote-mcp/
- https://www.scalekit.com/blog/onenote-mcp-vs-api
- https://composio.dev/toolkits/onenote
- https://zapier.com/mcp/microsoft-onenote
- https://learn.microsoft.com/en-us/graph/onenote-update-page
- https://mc.merill.net/message/MC1011142
- https://claude.com/docs/connectors/building/authentication.md
- https://claude.com/docs/connectors/mcp-tunnels/overview.md
- https://developers.cloudflare.com/changelog/post/2026-10-01-workers-oauth-provider-1x/
