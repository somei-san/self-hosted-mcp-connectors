# self-hosted-mcp-connectors

claude.ai（スマホ含む）から自分のサービスを読み書きするための、自作リモート MCP コネクタ集です。
コネクタごとにフォルダを分け、それぞれ独立した Cloudflare Worker としてデプロイします。

## コネクタ

| フォルダ | 対象 | 状態 |
| --- | --- | --- |
| [onenote/](onenote/README.md) | OneNote | 読み取り4ツールと、プレビュー付きの書き込み（追記・置き換え、表は対象外）を実装済み。実ログインは未検証（Azure アプリ登録待ち） |
| [google-tasks/](google-tasks/README.md) | Google ToDo（Google Tasks） | 一覧・追加・更新・完了（削除なし）を実装済み。実ログインは未検証（Google の OAuth クライアント作成待ち） |
| [discord/](discord/README.md) | Discord | 許可したサーバー・チャンネルのメッセージの読み取りと投稿（Bot 方式）を実装済み。用途は仮置き。実環境は未検証 |

## 共通の構成

- TypeScript + Cloudflare Workers + [workers-oauth-provider](https://github.com/cloudflare/workers-oauth-provider)
- Worker は claude.ai に対しては OAuth サーバー、各サービスに対しては OAuth クライアントとして動きます（くわしくは [onenote/README.md](onenote/README.md#しくみ)）
- ログインできるアカウントは `ALLOWED_USERS` で許可制にします
- KV・Azure のアプリ登録・シークレットは [infra/](infra/README.md) の Terraform で作り、コードのデプロイは wrangler で行います（Google の OAuth クライアントのように Terraform で作れないものは手作業で、手順は各コネクタの README）

## しくみと認証の扱い

claude.ai → この Worker → Microsoft Graph → OneNote の流れ、ログインの流れ、どの認証情報がどこに置かれるか、取り消しの方法、書き込みの安全策を、図つきで [docs/architecture.md](docs/architecture.md) にまとめています。

## 自分用にデプロイする

初めての人向けの詳しい手順（アカウントの準備、tfvars の例、claude.ai への追加、よくあるエラー、片付け）は [docs/setup-guide.md](docs/setup-guide.md) にあります。以下は要点です。

コードは公開していますが、Worker は各自の Cloudflare アカウントにデプロイして、自分のアカウントだけで使う前提です。
OneNote の場合の流れは次のとおりです（くわしくは [infra/README.md](infra/README.md) と [onenote/README.md](onenote/README.md)）。

1. 用意するもの：Cloudflare アカウント、Microsoft アカウント（OneNote）、Azure のディレクトリ（無料登録でできる）、Node.js、Terraform、Azure CLI
2. `infra/terraform.tfvars.example` を `infra/terraform.tfvars` にコピーし、アカウントID・テナントID・公開ホスト名・ログインを許すメールアドレスを入れる
3. `cd infra && terraform init && terraform apply` で KV・Azure のアプリ登録・シークレットを作る
4. `./scripts/sync-onenote.sh` で `onenote/wrangler.local.jsonc` を作り、デプロイし、シークレットを登録する
5. claude.ai の「設定 → コネクタ → カスタムコネクタを追加」に `https://<公開ホスト名>/mcp` を入れる

自分の環境の値（KV の id、ドメイン、メールアドレス、シークレット）は、どれもコミットしないファイルか Worker のシークレットに入ります。
コミットされる `onenote/wrangler.jsonc` はひな形なので、書き換えないでください。

## 認証まわりの共有

認証まわり（claude.ai 向けの OAuth サーバー、上流サービスへのログイン、トークンの更新、承認画面）は、どのコネクタでも同じなので [packages/auth/](packages/auth/README.md) に共有パッケージ `@mcp-connectors/auth` として置いています。
リポジトリ直下が npm workspaces になっていて、各コネクタはこれに乗っています。コネクタごとに書くのは、上流サービスの設定（URL・scope・ユーザー情報の取り方・許可の判定）とツールだけです。

```sh
npm install          # リポジトリ直下で。全コネクタと packages/ の依存がまとめて入る
npm run type-check   # 全ワークスペース
npm test             # 全ワークスペース
```

## CI

GitHub Actions（`.github/workflows/ci.yml`）で、全ワークスペース（packages/・各コネクタ）の型チェックとテスト、infra の `terraform fmt`・`validate`・`test`（モック）を流します。実環境へのデプロイはしません。

## 目的と対象外

- 自分の OneNote・Google ToDo リスト・Discord などを、claude.ai（スマホ含む）から読み書きできるようにする
- 自分専用に動かす前提（許可したアカウントだけが使える）。多人数向けの公開サービスは対象外

## ドキュメント

- [docs/architecture.md](docs/architecture.md)：しくみ・構成図・認証情報の置き場・取り消し方
- [docs/setup-guide.md](docs/setup-guide.md)：自分用にデプロイして使う手順書
- [onenote/README.md](onenote/README.md)：OneNote コネクタのしくみとセットアップ手順（Azure・Cloudflare）
- [infra/README.md](infra/README.md)：Terraform で作るもの、手順、state の置き場
- [docs/research.md](docs/research.md)：OneNote の現状、最初の OSS 調査（一部は oss-survey.md で更新）
- [docs/oss-survey.md](docs/oss-survey.md)：類似 OSS・サービスと Graph API の制約の最新調査
- [docs/options.md](docs/options.md)：観点ごとの選択肢、セキュリティ、推奨候補
- [docs/open-questions.md](docs/open-questions.md)：OneNote で決めることの一覧

## ライセンス

[MIT](LICENSE)。セキュリティ上の問題の報告は [SECURITY.md](SECURITY.md) を見てください。
