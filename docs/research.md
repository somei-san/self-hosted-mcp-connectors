# 調査メモ（2026-12-11）

## 前提の整理

- **メニュー（計画）** と **記録（実績）** は別物として扱う
  - メニュー：OneNote で管理（このリポジトリの対象）
  - 記録：自作の iOS アプリで管理（対象外）

## 現状：今の Claude から OneNote に届くか

- OneNote の実体は OneDrive の `ドキュメント/<ノートブック名>/` にあり、セクションごとに `.one` ファイルがある（例：`ワークアウト.one` 約 3MB）
- claude.ai の Microsoft 365 コネクタで付与されている権限は Mail / Calendars / Files / People / User 系のみで、`Notes.*` は無い
- Files API 経由で `.one` を読もうとしても、コネクタは中身を取り出せず、ファイルとしても受け取れなかった
- `.one` は OneNote 独自のバイナリ形式で、OneNote 側の同期対象でもある。外から直接書き換えるとノートを壊すおそれがあるので、この経路は採らない
- 正攻法は Microsoft Graph の OneNote API（`/me/onenote/...`、`Notes.Read` / `Notes.ReadWrite`）

## 既存 OSS（未検証、各 README・記事ベース）

> 2026-12-11 追記：この表は古い。PATCH や HTTP に対応した実装が出ているので、最新は [oss-survey.md](oss-survey.md) を参照。

| 実装 | 言語 | 形態 | 認証 | 読み取り | 書き込み |
| --- | --- | --- | --- | --- | --- |
| danosb/onenote-mcp | Node | ローカル | デバイスコード、Azure 登録不要 | 一覧・取得・検索 | ページ新規作成のみ |
| singhAmandeep007/onenote-mcp | TypeScript | ローカル（stdio） | デバイスコード、Microsoft のファーストパーティ client ID、refresh token 対応 | 一覧・本文（テキスト化）・検索 | ページ新規作成（HTML） |
| purpleslurple/onenote-mcp-server | Python (FastMCP) | ローカル | デバイスコード、個人アカウント可（Azure 登録あり） | 一覧・本文 | 権限は Notes.ReadWrite だが書き込みツールは不明 |
| ZubeidHendricks/azure-onenote-mcp-server | - | ローカル | - | - | - |

ZubeidHendricks 版は上 2 つの元になった実装（中身は未確認）。

TypeScript 版の記事で挙がっていた注意点：

- 個人アカウントでは `.All` 付きのスコープで 401 になることがあった。最小権限（`Notes.ReadWrite`）にすると解決
- 個人アカウントのアクセストークンは JWT ではない（不透明トークン）。形式チェックをすると正しいトークンを弾く
- `offline_access` が無いと refresh token が出ず、1 時間ごとに再ログインが必要になる
- stdio では標準出力にログを書くと JSON-RPC が壊れる
- HTML→テキスト変換を正規表現でやっていて、構造が崩れる可能性がある

## 足りない点

1. **既存ページの書き換えができない**
   - どの実装も書き込みは「ページ新規作成」だけ
   - メニューの数字を直すには、Graph の `PATCH /me/onenote/pages/{id}/content`（`data-id` / 要素 ID を target にした更新）を呼ぶツールが必要
2. **claude.ai から使えない**
   - どれもローカルで動かす前提（Claude Desktop / Claude Code 向け）
   - claude.ai のカスタムコネクタにするには、HTTP（Streamable HTTP）で動き、OAuth で接続できるリモート MCP サーバーにする必要がある

## たたき台の案

- TypeScript 版をベースにフォーク、または参考に新規作成
- 追加するもの
  - ページ更新ツール（PATCH）
  - リモート化（Streamable HTTP + OAuth。Microsoft へのログインを中継する）
- 権限は `Notes.ReadWrite` + `offline_access` に絞る

## 参考

- https://mcpservers.org/servers/danosb/onenote-mcp
- https://dev.to/singhamandeep007/i-rewrote-a-onenote-mcp-server-in-typescript-heres-what-i-learned-about-microsoft-graph-auth-5933
- https://github.com/purpleslurple/onenote-mcp-server
