# onenote-mcp

OneNote を claude.ai（スマホ含む）から読み書きできるようにするための、リモート MCP サーバーの調査・検討リポジトリ。

まだ実装はなく、調査メモと論点の整理だけを置いている。方針はこれから詰める。

## 目的

- OneNote で管理している筋トレメニュー（計画）を、Claude から読んだり数字を書き換えたりできるようにする
- 筋トレの記録（実績）は自作の iOS アプリで管理しているので、このリポジトリの対象外

## ドキュメント

- [docs/research.md](docs/research.md)：現状、最初の OSS 調査（一部は oss-survey.md で更新）
- [docs/oss-survey.md](docs/oss-survey.md)：類似 OSS・サービスと Graph API の制約の最新調査
- [docs/options.md](docs/options.md)：観点ごとの選択肢、セキュリティ、推奨候補
- [docs/open-questions.md](docs/open-questions.md)：決めることの一覧
