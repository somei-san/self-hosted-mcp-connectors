# Google Tasks コネクタ（Cloudflare Workers）

claude.ai から自分の Google Tasks のタスクを読み書きするためのリモート MCP サーバーです。
認証まわりは全コネクタ共通の [packages/auth/](../packages/auth/README.md) を使い、ここには Google 用の設定とツールだけを書いています。

## できること

| ツール | 内容 |
| --- | --- |
| `list_tasklists` | タスクリストの一覧 |
| `list_tasks` | リスト内のタスク（既定は未完了だけ。期限の範囲で絞れる） |
| `add_task` | タスクを追加（メモ・期限・サブタスクも可） |
| `update_task` | タイトル・メモ・期限を変える（渡した項目だけ。変更前後を返す） |
| `complete_task` | 完了にする／未完了に戻す |

### 決まり

- **削除はできません。** 削除や「完了したタスクを消去」のツールは置いていません（Google の権限 `tasks` 自体は削除もできるので、ツール側で持たない作りです）。
- **タスクの中身を書き換えるとき（`update_task`）は、実行の前に確認します。** claude.ai に確認フォーム（変更前後のタイトル・メモ・期限）を出してもらい、「変更する」を選んだときだけ書き込みます。確認フォームを出せないクライアントからは変更しません。確認をなくしたい場合は、Worker の変数 `EDIT_CONFIRMATION` を `off` にします。
- **タスクの追加（`add_task`）と完了（`complete_task`）は確認しません。** 追加は既存のタスクに触れず、完了は `complete_task` でいつでも未完了に戻せるためです。
- 別のリストへの移動はできません（Google Tasks の API では、移動は別のリストに作り直して元を消すことになるため）。
- `ALLOWED_TASKLIST_IDS` にリストの id を入れると、そのリストだけを読み書きできます。空ならすべてのリストです。リストの id は接続後に `list_tasklists` で分かります。
- ログインできるのは `ALLOWED_USERS`（シークレット）に入れた Google アカウントだけです。メールアドレスが確認済みのアカウントでだけ照合します。
- 期限は日付（`YYYY-MM-DD`）だけです。Google Tasks の API は期限の時刻を扱えません（アプリで時刻を付けても API からは見えません）。
- 繰り返しタスクの設定は API から触れません。
- 実際の Google アカウントではまだ試していません（ツールの動きは API を模したテストで確認済み）。

## しくみ

```mermaid
flowchart LR
    C["claude.ai"] -- "Worker が発行したトークン" --> W["Worker（google-tasks-mcp）<br/>/mcp"]
    W -- "Google のアクセストークン" --> T["Google Tasks API"]
    C -. "/authorize → Google ログイン → /callback" .-> W
    W --- KV[("KV（OAUTH_KV）<br/>Google のトークンは暗号化して保存")]
```

- Worker は claude.ai に対しては OAuth サーバー、Google に対しては OAuth クライアントです（OneNote と同じ。詳しくは [docs/architecture.md](../docs/architecture.md)）。
- Google のアクセストークンは約1時間で切れます。claude.ai に渡すトークンの寿命をそれに合わせ、claude.ai が更新しに来たときに Google 側もリフレッシュトークンで更新します。
- Google にはログインのたびに同意画面を出してもらい（`prompt=consent`）、確実にリフレッシュトークンを受け取ります。

```
src/
  index.ts        入口（@mcp-connectors/auth/worker で組み立てる）
  google.ts       Google 用の設定（URL・scope・ユーザー情報・許可の判定）
  tasks-api.ts    Google Tasks API の薄いラッパー（削除系は無し）
  rules.ts        期限の形・リストの許可など、API を呼ばずに決まること
  tools.ts        MCP ツール定義
test/             vitest（npm test）
```

## セットアップ

### 1. Google Cloud で OAuth クライアントを作る（手作業）

Google の OAuth クライアントは API や Terraform で作れないため、ここだけ手で作ります。

1. [Google Cloud コンソール](https://console.cloud.google.com/) でプロジェクトを作る（既存のものでも可）。
2. [Google Tasks API](https://console.cloud.google.com/apis/library/tasks.googleapis.com) を「有効にする」。
   （`gcloud services enable tasks.googleapis.com --project <プロジェクトID>` でも可）
3. 「Google Auth Platform」（旧「OAuth 同意画面」）を設定する。
   - ユーザーの種類：**外部**
   - アプリ名・サポートメール：自分のもの
   - データアクセス（スコープ）：`openid`・`.../auth/userinfo.email`・`.../auth/userinfo.profile`・`https://www.googleapis.com/auth/tasks`
   - 対象（テストユーザー）：自分の Google アカウントを追加
4. 「クライアント」で **ウェブ アプリケーション** の OAuth クライアントを作る。
   承認済みのリダイレクト URI に `https://google-tasks-mcp.<サブドメイン>.workers.dev/callback`（自分のドメインならそのホスト名）と、ローカル用に `http://localhost:8789/callback` を入れる。
5. クライアント ID とシークレットを控える。

> **公開ステータスに注意**：アプリが「テスト中」のままだと、Google のリフレッシュトークンが **7日で切れ**、週に1回 claude.ai でつなぎ直すことになります。
> 避けたい場合は「対象」で **アプリを公開**（本番環境）にします。自分しか使わないなら Google の審査は不要ですが、ログイン時に「Google はこのアプリを確認していません」と出るので、「詳細 → （アプリ名）に移動」で進みます。

### 2. Terraform と sync スクリプト

`infra/terraform.tfvars` に `google_tasks` を足します（例は `infra/terraform.tfvars.example`）。

```hcl
google_tasks = {
  hostname         = "google-tasks-mcp.<サブドメイン>.workers.dev"
  allowed_users    = ["you@gmail.com"]
  google_client_id = "1234567890-xxxx.apps.googleusercontent.com"
  # allowed_tasklist_ids = ["MDEx..."]   # 使うリストを絞る
}
```

```sh
cd infra
terraform apply                    # KV と Cookie 鍵を作る
./scripts/sync-google-tasks.sh     # wrangler.local.jsonc を作る → デプロイ → シークレット登録
                                   # （GOOGLE_CLIENT_SECRET はここで入力。state には入れない）
```

### 3. claude.ai に追加

claude.ai の「設定 → コネクタ → カスタムコネクタを追加」で URL に `https://google-tasks-mcp.<サブドメイン>.workers.dev/mcp` を入れます。
承認画面 → Google ログインと同意 → 完了で、ツールが使えるようになります。

### 手作業で作る場合（Terraform を使わない）

```sh
cd google-tasks
cp wrangler.jsonc wrangler.local.jsonc             # コミットしないファイル
npx wrangler kv namespace create OAUTH_KV          # 出た id を wrangler.local.jsonc の <Add-KV-ID> に
# wrangler.local.jsonc の MCP_RESOURCE を https://google-tasks-mcp.<サブドメイン>.workers.dev/mcp に
```

新しい Worker は、必須のシークレットが無いとデプロイできず、存在する前に `wrangler secret put` もできません。初回は、シークレットを書いたファイル `.env.deploy`（`.gitignore` 済み）をデプロイと一緒に渡し、終わったら消します。

```sh
touch .env.deploy && chmod 600 .env.deploy
echo "COOKIE_ENCRYPTION_KEY=$(openssl rand -hex 32)" >> .env.deploy
# エディタで .env.deploy に GOOGLE_CLIENT_ID・GOOGLE_CLIENT_SECRET・ALLOWED_USERS を1行ずつ足す（下の例）
npm run deploy -- --secrets-file .env.deploy
rm .env.deploy
```

```dotenv
GOOGLE_CLIENT_ID=<OAuth クライアント ID>
GOOGLE_CLIENT_SECRET=<クライアントシークレット>
ALLOWED_USERS=<ログインを許す Google アカウントのメールアドレス（カンマ区切り）>
```

値に `$` があるときは `\$` と書きます（変数として展開されるため）。2回目以降に1つだけ変えるときは `npx wrangler secret put <名前> -c wrangler.local.jsonc` が使えます。

## 取り消し

- claude.ai 側：コネクタを削除する。
- Google 側：[Google アカウントのサードパーティ接続](https://myaccount.google.com/connections) からこのアプリへのアクセスを削除すると、Worker が持っているリフレッシュトークンも使えなくなります。

## ローカル開発

依存はリポジトリ直下で `npm install` すると入ります（npm workspaces）。

```sh
cp .dev.vars.example .dev.vars   # 値を入れる
npm run dev                      # http://localhost:8789
npx @modelcontextprotocol/inspector   # URL に http://localhost:8789/mcp
```

`wrangler.jsonc` を変えたら `npm run cf-typegen` で型を作り直してください。
