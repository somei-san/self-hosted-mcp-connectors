# infra（Terraform）

コネクタを動かすためのクラウド側の設定を、Terraform でまとめて作ります。
コードのデプロイ（`wrangler deploy`）は今まで通り wrangler に任せ、Terraform は「器」だけを受け持ちます。

| Terraform が作るもの | 置き場 |
| --- | --- |
| OAuth 状態用の KV（`OAUTH_KV`） | Cloudflare |
| Cookie 暗号鍵（`COOKIE_ENCRYPTION_KEY`、32バイト乱数） | state の中 |
| アプリ登録（個人用アカウント対応、リダイレクト URI、Graph の委任権限） | Microsoft Entra |
| クライアントシークレット（365日でローテーション、期限はその30日後） | Microsoft Entra / state の中 |

できたあとの値は `scripts/sync-onenote.sh` で、コミットしない `onenote/wrangler.local.jsonc` と Worker のシークレットへ流し込みます。

```
infra/
  versions.tf / providers.tf / variables.tf / main.tf / outputs.tf
  modules/
    worker-storage/        KV と Cookie 鍵（workers-oauth-provider を使う Worker に共通。Discord でも使う）
    microsoft-oauth-app/   Entra のアプリ登録とシークレット（OneNote 用）
  scripts/sync-onenote.sh  Terraform の出力 → wrangler.local.jsonc とシークレット（OneNote）
  scripts/sync-google-tasks.sh  同（Google Tasks）
  scripts/sync-discord.sh  同（Discord）
  tests/mock.tftest.hcl    実環境に触らずに組み立てを確かめるテスト
```

## 手順

導入の流れ（ツールの準備、Cloudflare の API トークン、`terraform.tfvars`、`terraform apply`、同期スクリプト）は [AGENTS.md の「導入の手順」](../AGENTS.md#導入の手順) にあります。ここには Terraform まわりの決まりだけを書きます。

## 自分の環境の値をコミットしない

このリポジトリは公開できるように、個人の環境の値をコミット対象に入れない作りにしています。

| 値 | 置き場 |
| --- | --- |
| アカウントID・テナントID・ホスト名・許可するメールアドレス・書き込み先セクション | `infra/terraform.tfvars`（`.gitignore` 済み） |
| KV の id・`MCP_RESOURCE`・`MS_TENANT`・`WRITABLE_SECTION_IDS`・カスタムドメイン | `onenote/wrangler.local.jsonc`（`sync-onenote.sh` が作る。`.gitignore` 済み） |
| `ALLOWED_USERS`（許可するメールアドレス） | Worker のシークレット |
| クライアントシークレット・Cookie 暗号鍵 | Worker のシークレットと state（`.gitignore` 済み） |

コミットする `onenote/wrangler.jsonc` はひな形のままにしておきます。
許可するアカウントを変えたときは、`terraform.tfvars` を直して `terraform apply` → `./scripts/sync-onenote.sh --secrets-only` です。

## ホスト名について

`onenote.hostname` には Worker を公開するホスト名を入れます。リダイレクト URI と `MCP_RESOURCE` はここから作ります。

- workers.dev を使う場合：`onenote-mcp.<サブドメイン>.workers.dev`。サブドメインは Cloudflare ダッシュボードの Workers & Pages に出ています（初めてなら、そこで決められます）。
- 自分のドメインを使う場合：そのホスト名（例：`mcp.example.com`）を入れます。`sync-onenote.sh` が
  `wrangler.local.jsonc` に `"routes": [{ "pattern": "mcp.example.com", "custom_domain": true }]` を足します。
  ドメインの割り当ては Worker のデプロイと一緒に行う方が順番の問題が起きにくいので、Terraform ではなく wrangler 側に持たせています。

## シークレットのローテーション

クライアントシークレットは、作ってから365日が過ぎたあとの `terraform apply` で作り直されます（古い方は期限の30日後まで有効）。
作り直したら、シークレットだけ入れ直します。

```sh
terraform apply
./scripts/sync-onenote.sh --secrets-only
```

`terraform output -json onenote` の `secret_end_date` で期限を確認できます。

## state の置き場

既定ではこのフォルダの `terraform.tfstate`（ローカルファイル）です。1台のPCから触るならこれで十分です。

- state には **クライアントシークレットと Cookie 暗号鍵が平文で入ります**。`.gitignore` 済みなので、コミットしないでください。
- 失くした場合も、`terraform import` で KV とアプリ登録を取り込み直せば戻せます（シークレットは作り直しになるだけです）。

### Cloudflare R2 に置く（別のPCからも触れるようにする）

1. Cloudflare のダッシュボードで R2 を開き（初めてなら有効化）、バケット `self-hosted-mcp-connectors-tfstate` を作る。
2. R2 の「API トークンを管理」で、このバケットだけに「オブジェクト読み取りと書き込み」を許すトークンを作り、アクセスキー ID とシークレットアクセスキーを控える。
3. 2つをキーチェーンに入れ、`.envrc` で `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` に読み込む（[.envrc.example](.envrc.example)）。
4. `cp backend_override.tf.example backend_override.tf` して、`<アカウントID>` を自分の値にする（`backend_override.tf` はコミットしない）。
5. `terraform init -migrate-state` で、ローカルの state を R2 にコピーする（聞かれたら `yes`）。
6. `terraform plan` が「No changes」になれば移行完了。ローカルの `terraform.tfstate*` は消してよい。

#### 別の PC で使い始める

1. リポジトリを clone し、リポジトリ直下で `npm install`。
2. 上の 3（キーチェーンへの登録と `.envrc`）と 4（`backend_override.tf`）を行う。
3. `terraform.tfvars` を置く（コミットしないファイルなので、パスワード管理アプリなどに控えておく）。
4. `terraform init` のあと `terraform plan` が「No changes」になれば使えます。
5. デプロイもする場合は、`wrangler login` と（OneNote なら）`az login` をしてから同期スクリプトを実行します（`wrangler.local.jsonc` が作られる）。
ロック（同時実行の防止）は付けていません。1人で使う前提です。

## テスト

実環境に触らず、モックのプロバイダーで組み立て（リダイレクト URI、Graph の権限、`MS_TENANT` の対応など）を確かめます。認証情報は要りません。

```sh
terraform init -backend=false
terraform test
```

## Google Tasks コネクタ

`terraform.tfvars` に `google_tasks = { ... }` を書いたときだけ、KV と Cookie 鍵（`module.google_tasks_storage`）を作ります。書かなければ何も作りません。
Google の OAuth クライアントは API でも Terraform でも作れないため、Google Cloud コンソールで手作業です（[google-tasks/README.md](../google-tasks/README.md#1-google-cloud-で-oauth-クライアントを作る手作業)）。
クライアント ID だけを tfvars に入れ、シークレットは state に入れずに `./scripts/sync-google-tasks.sh` が入力を求めて Worker のシークレットへ直接入れます。

```sh
terraform apply
./scripts/sync-google-tasks.sh                  # 初回（wrangler.local.jsonc を作る → デプロイ → シークレット）
./scripts/sync-google-tasks.sh --secrets-only   # ALLOWED_USERS などを変えたとき
```

## Discord コネクタ

`terraform.tfvars` に `discord = { ... }` を書いたときだけ、KV と Cookie 鍵（`module.discord_storage`）を作ります。
Discord のアプリと Bot は Developer Portal で手作業です（[discord/README.md](../discord/README.md#1-discord-developer-portal-でアプリと-bot-を作る手作業)）。
Client ID だけを tfvars に入れ、Client Secret と Bot のトークンは `./scripts/sync-discord.sh` が入力を求めて Worker のシークレットへ直接入れます。スクリプトの最後に Bot の招待 URL が出ます。

## 別のコネクタを足すとき

`main.tf` に `modules/worker-storage` を使う module を1つ足せば、KV と Cookie 鍵ができます（`google_tasks` と同じく、変数が null なら作らない形にする）。
上流のアプリ登録が Terraform で作れないサービス（Discord など）は手作業にし、クライアントIDとシークレットは同期スクリプトで入力を求め、`wrangler deploy --secrets-file` でデプロイと一緒に Worker のシークレットへ入れます（`infra/scripts/lib-secrets.sh`）。
