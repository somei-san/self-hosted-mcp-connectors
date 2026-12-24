# self-hosted-mcp-connectors

claude.ai（スマホ含む）から自分のサービスを読み書きするための、自作リモート MCP コネクタ集です。
コネクタごとに独立した Cloudflare Worker として、**自分の Cloudflare アカウント** にデプロイして使います。作者のサーバーを借りる形ではないので、自分のデータに触れるのは自分のアカウントだけです。

## コネクタ

| コネクタ | できること | できないこと |
| --- | --- | --- |
| [OneNote](onenote/README.md) | ノートブック・セクション・ページの読み取り。許可した場所のページへの追記と、段落・箇条書きの置き換え（プレビューと確認フォームつき） | ページやセクションの削除・移動、表や画像の書き込み |
| [Google Tasks](google-tasks/README.md) | リストとタスクの読み取り、タスクの追加・更新・完了 | タスクの削除、繰り返しの設定、期限の時刻 |
| [Discord](discord/README.md) | 許可したサーバー・チャンネルのメッセージの読み取りと、Bot の名前での投稿 | メッセージの編集・削除、DM、自分の名前での投稿、サーバーの管理 |

使うコネクタだけを選んで導入できます（OneNote は Terraform の設定の土台になっているため必須です）。

## 必要なもの

| もの | 用途 | 費用の目安 |
| --- | --- | --- |
| Cloudflare アカウント | Worker と KV を置く | 個人で使う分は無料プランの範囲 |
| 使うサービスのアカウント | Microsoft（OneNote）、Google、Discord | 無料。OneNote には Azure のディレクトリ（無料）も要る |
| claude.ai アカウント | コネクタを追加する側 | カスタムコネクタが使えるプラン |
| 手元の PC | Git、Node.js 22.19 以上、Terraform 1.6 以上、（OneNote なら）Azure CLI | — |

導入はおよそ1時間です（初めての場合）。

## 始め方

導入は、Claude Code などの AI エージェントにガイドしてもらう前提で手順を書いています。

1. このリポジトリを clone する。
2. Claude Code でリポジトリを開き、「導入して」と頼む。
3. AI が手順（[AGENTS.md](AGENTS.md)）に沿って進めます。あなたがやるのは、各サービスのダッシュボードでの操作、ログイン、秘密の値の入力だけです。

秘密の値（API トークンやクライアントシークレット）はチャットに貼らず、キーチェーンなどに入れたうえで、スクリプトの入力欄にだけ入力します。

AI を使わずに進める場合も、[AGENTS.md](AGENTS.md) の「導入の手順」を上から順に行えば導入できます。

## 安全策

- **ログインは許可制**：`allowed_users` に入れたアカウントだけが使えます。空なら誰も使えません。
- **書ける場所を限定**：OneNote は許可したノートブック・セクションだけ、Discord は許可したサーバー・チャンネルだけ。
- **確認フォーム**：OneNote の書き込みと書き込み許可の変更は、反映の前に claude.ai に確認フォームが出て、本人が選んだときだけ反映されます。
- **削除しない**：どのコネクタにも、既存のデータを消すツールはありません。
- **鍵をリポジトリに入れない**：自分の環境の値やシークレットは、コミットしないファイルか Worker のシークレットに入ります。

しくみ、認証情報の置き場、取り消し方は [docs/architecture.md](docs/architecture.md) にあります。

## ドキュメント

- [AGENTS.md](AGENTS.md)：導入と運用の手順（AI 向けだが、人が読んでもよい）
- [docs/architecture.md](docs/architecture.md)：しくみ・構成図・認証情報の置き場・取り消し方・書き込みの安全策
- [infra/README.md](infra/README.md)：Terraform で作るもの、state の置き場（R2）
- 各コネクタの README：ツールの一覧、決まり、上流サービスでの手作業
- [packages/auth/README.md](packages/auth/README.md)：全コネクタ共通の認証まわり（開発する人向け）
- [docs/notes/](docs/notes/README.md)：設計時の調査メモ

## ライセンス

[MIT](LICENSE)。セキュリティ上の問題の報告は [SECURITY.md](SECURITY.md) を見てください。
