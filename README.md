# onenote-mcp

OneNote を claude.ai（スマホ含む）から読み書きできるようにするための、リモート MCP サーバーの調査・検討リポジトリ。

構成は TypeScript + Cloudflare Workers + workers-oauth-provider に決めた。実装は [server/](server/README.md) にあり、今は読み取り（ノートブック・セクション・ページの一覧とページ本文）まで。書き込みは後段で足す。

## 目的

- OneNote で管理している筋トレメニュー（計画）を、Claude から読んだり数字を書き換えたりできるようにする
- 筋トレの記録（実績）は自作の iOS アプリで管理しているので、このリポジトリの対象外

## ドキュメント

- [server/README.md](server/README.md)：サーバーのしくみとセットアップ手順（Azure・Cloudflare）

- [docs/research.md](docs/research.md)：現状、既存 OSS の調査、足りない点
- [docs/open-questions.md](docs/open-questions.md)：決めることの一覧
