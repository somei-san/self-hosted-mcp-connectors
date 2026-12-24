# AGENTS.md

AI エージェント（Claude Code など）向けの指示です。人向けの説明は [README.md](README.md) にあります。

このリポジトリは、claude.ai から自分のサービスを読み書きするためのリモート MCP コネクタ集です。
各コネクタは、使う人が **自分の Cloudflare アカウント** にデプロイし、自分のアカウントだけで使います。

ユーザーに「導入して」「セットアップして」と頼まれたら、下の「導入の手順」を上から順に案内・実行してください。

---

## 案内するときの決まり

### 秘密の値

- API トークン、クライアントシークレット、Bot のトークンなどの秘密の値を、チャットに貼らせない。ユーザーが貼ってしまったら、その値は使わず、作り直してもらう。
- 秘密の値は、macOS ならキーチェーン、ほかはパスワード管理アプリなどに入れてもらい、そこから環境変数に読み込む形にする。
- 秘密の値の入力が要るのは次の3か所だけ。どれもユーザーが自分の端末で入力する。
  - キーチェーンなどへの登録（下の「鍵の入れ方」）
  - 同期スクリプト（`infra/scripts/sync-*.sh`）の入力プロンプト（入力は画面に出ない）
  - 各サービスのログイン画面

### 鍵の入れ方（macOS）

キーチェーンへの登録は、コマンドより **キーチェーンアクセス（アプリ）** での手順を基本にする。コマンドを貼ってもらうと、コードブロックの記号（```）や説明文ごと貼られて失敗することがある。

1. アプリ「キーチェーンアクセス」を開く（Spotlight で「キーチェーン」）。
2. 左で「ログイン」キーチェーンを選び、メニューの「ファイル → 新規パスワード項目」。
3. 「キーチェーン項目名」に下の表の名前、「アカウント名」に macOS のユーザー名、「パスワード」に値を貼って「追加」。

| キーチェーン項目名 | 中身 | 要る場面 |
| --- | --- | --- |
| `self-hosted-mcp-connectors/cloudflare-api-token` | Terraform 用の Cloudflare API トークン | 必須 |
| `self-hosted-mcp-connectors/r2-access-key-id` | R2 のアクセスキー ID | state を R2 に置くときだけ |
| `self-hosted-mcp-connectors/r2-secret-access-key` | R2 のシークレットアクセスキー | state を R2 に置くときだけ |

`infra/.envrc.example` がこの名前で読み込む。

### コマンドを案内するとき

- AI が実行できるコマンドは AI が実行する。ユーザーに打ってもらうのは、ログインや秘密の入力を伴うものだけにする。
- ユーザーに打ってもらうコマンドは、1つのコードブロックに1行だけにし、コメントや説明はブロックの外に書く。

### AI がやること・ユーザーにしかできないこと

| AI がやる | ユーザーにしかできない |
| --- | --- |
| ツールの有無の確認、`npm install` | ブラウザでのダッシュボード操作（Cloudflare・Azure・Google Cloud・Discord） |
| `terraform.tfvars` の作成（ユーザーから聞いた秘密でない値で） | 各サービスへのログイン（`wrangler login`、`az login`、claude.ai） |
| `terraform init`・`plan`・`apply` | 秘密の値の登録と入力 |
| 同期スクリプトの実行（秘密の入力が要る所はユーザーに渡す） | claude.ai でのコネクタ追加と、ログイン・同意 |
| エラーの切り分け | Bot をサーバーに招くなど、各サービス側の許可 |

ユーザーに頼むときは、開く URL・押すボタン・控える値を具体的に書く。

### リポジトリに書かないもの

- 個人の値（アカウント ID、テナント ID、メールアドレス、ドメイン・サブドメイン、ノートブック・セクション・チャンネルなどの id）をコミットしない。自分の環境の値は、コミットしないファイル（`terraform.tfvars`、`wrangler.local.jsonc`、`.envrc`、`backend_override.tf`）か Worker のシークレットに入る。コミットされる `*/wrangler.jsonc` はひな形なので書き換えない。
- ドキュメント・issue・PR には、導入と運用に要る手順と決まりだけを書く。経緯や作業中の出来事、個人の用途は書かない。例の値は `<アカウントID>` のようなプレースホルダーにする。
- 同じ手順を複数の場所に書かない。導入の流れはこのファイル、Terraform の詳細は [infra/README.md](infra/README.md)、コネクタ固有のことは各コネクタの README。

---

## 導入の手順

### 0. 使うコネクタを決める

ユーザーに、どのコネクタを使うかを聞く。コネクタごとにできることは各 README にある。

| コネクタ | 上流で手作業が要るもの | README |
| --- | --- | --- |
| OneNote | Azure のディレクトリ（テナント）。アプリ登録は Terraform が作る | [onenote/README.md](onenote/README.md) |
| Google Tasks | Google Cloud の OAuth クライアント | [google-tasks/README.md](google-tasks/README.md) |
| Discord | Developer Portal のアプリと Bot | [discord/README.md](discord/README.md) |

Terraform の設定では OneNote が必須（`onenote` 変数）。Google Tasks と Discord は、`terraform.tfvars` に書いたときだけ作られる。

### 1. ツールを用意する

| ツール | 確認 | 入れ方（macOS） |
| --- | --- | --- |
| Git | `git --version` | `xcode-select --install` |
| Node.js 22.19 以上 | `node -v` | `brew install node` |
| Terraform 1.6 以上 | `terraform -version` | `brew tap hashicorp/tap` のあと `brew install hashicorp/tap/terraform`（Homebrew 本体の `terraform` は更新されない） |
| Azure CLI（OneNote を使うとき） | `az version` | `brew install azure-cli` |
| direnv（任意） | `direnv version` | `brew install direnv` |

direnv を使う場合は、シェルの設定にフックがあるか確かめる（`grep "direnv hook" ~/.zshrc`。bash なら `~/.bashrc`）。無ければ `eval "$(direnv hook zsh)"` を足し、シェルを開き直してもらう。フックが無いと `.envrc` は読まれない。

同期スクリプトは bash で書いてある。Windows なら WSL を使う。

リポジトリ直下で `npm install` を実行する（npm workspaces なので全コネクタの依存が入る）。

### 2. Cloudflare の準備

ユーザーに Cloudflare ダッシュボードで次をしてもらう。

1. 「Workers & Pages」を開き、**Account ID** と `<サブドメイン>.workers.dev` のサブドメインを控える（初めてならサブドメインをここで決める）。
2. 「My Profile → API Tokens → Create Token → Custom token」で、Terraform 用のトークンを作る。
3. トークンをキーチェーンに登録する（上の「鍵の入れ方」）。
4. `wrangler login` を実行してもらう（ブラウザでログイン）。Worker のデプロイは、このログインで行う。

Cloudflare で使う権限の一覧：

| 何に | 権限 | どう渡すか |
| --- | --- | --- |
| Terraform（KV の作成） | Account / Workers KV Storage / Edit | API トークン → 環境変数 `CLOUDFLARE_API_TOKEN` |
| wrangler（Worker のデプロイ、シークレット登録、KV の読み書き） | Workers Scripts・Workers KV Storage の Edit（自分のドメインを使うなら Workers Routes も） | `wrangler login`。トークンを使いたいときは、それらの権限で別のトークンを作り `WRANGLER_API_TOKEN` に入れる |
| Terraform の state を R2 に置く（任意） | R2 のバケット1つへの「オブジェクト読み取りと書き込み」 | R2 の API トークン（アクセスキー ID とシークレット）→ `AWS_ACCESS_KEY_ID`・`AWS_SECRET_ACCESS_KEY` |

同期スクリプトは `CLOUDFLARE_API_TOKEN`（KV の権限だけ）を wrangler に渡さないようにしている。wrangler を手で実行するときに `Authentication error [code: 10000]` が出たら、`env -u CLOUDFLARE_API_TOKEN npx wrangler ...` で実行する。

環境変数への読み込み：`infra/.envrc.example` を `infra/.envrc` にコピーし、`direnv allow` を実行してもらう。direnv を使わない場合は、`infra/` で作業する前に毎回 `export CLOUDFLARE_API_TOKEN=...` を設定する（キーチェーンから読むなら `.envrc.example` の行と同じ）。

公開ホスト名は、既定で `<Worker 名>.<サブドメイン>.workers.dev`（Worker 名は `onenote-mcp`・`google-tasks-mcp`・`discord-mcp`）。Cloudflare で管理している自分のドメインを使う場合は、そのホスト名を決めておく。

### 3. 各サービスのアプリを用意する

使うコネクタの分だけ行う。どれもユーザーのブラウザ操作。

- **OneNote**：Azure のディレクトリ（テナント）の **テナント ID** を [Entra 管理センターの概要](https://entra.microsoft.com/#view/Microsoft_AAD_IAM/TenantOverview.ReactView) で控える。個人用 Microsoft アカウントでもディレクトリが要る。無ければ Azure の無料アカウント登録で既定のディレクトリができる。アプリ登録とシークレットは Terraform が作る。ユーザーに `az login --allow-no-subscriptions --tenant <テナントID>` を実行してもらう。
- **Google Tasks**：[google-tasks/README.md の「1. Google Cloud で OAuth クライアントを作る」](google-tasks/README.md#1-google-cloud-で-oauth-クライアントを作る手作業)。クライアント ID を控え、シークレットは手順 6 で入力するまで手元に置いてもらう。
- **Discord**：[discord/README.md の「1. Discord Developer Portal でアプリと Bot を作る」](discord/README.md#1-discord-developer-portal-でアプリと-bot-を作る手作業)。Application ID・自分のユーザー ID・使うサーバーかチャンネルの id を控え、Client Secret と Bot のトークンは手順 6 で入力するまで手元に置いてもらう。

リダイレクト URI は `https://<公開ホスト名>/callback`。

### 4. `terraform.tfvars` を書く

`infra/terraform.tfvars.example` を `infra/terraform.tfvars` にコピーし、ユーザーから聞いた値を入れる（コミットしないファイル）。項目の意味は example のコメントと [infra/README.md](infra/README.md) にある。

- ログインを許すアカウント（`allowed_users`）は必ず入れる。空だと誰もログインできない。
- OneNote の書き込み先（`writable_section_ids`）は空のままでよい。接続後に claude.ai から切り替えられる（手順 8）。

### 5. Terraform を実行する

Terraform は、使う人がそれぞれ自分の Cloudflare（と Azure）に対して一度 `apply` する必要がある。

`infra/` で：

1. `terraform init`
2. `terraform plan`：KV、Cookie 用の鍵、（OneNote なら）Azure のアプリ登録とシークレットが作られることを確かめ、ユーザーに見せる。
3. `terraform apply`

state の置き場：

- 既定はローカルの `infra/terraform.tfstate`。1台の PC から触るならこれでよい。state にはクライアントシークレットと Cookie 用の鍵が平文で入るので、コミットしない（`.gitignore` 済み）。
- 別の PC からも触る場合は、Cloudflare R2 に置ける（任意）。移す手順と、別の PC で使い始める手順は [infra/README.md の「state の置き場」](infra/README.md#state-の置き場)。

### 6. 同期スクリプトでデプロイする

初回のデプロイは同期スクリプトで行う。`infra/` で、使うコネクタの分だけ実行する。

| コネクタ | コマンド | 入力を求められるもの |
| --- | --- | --- |
| OneNote | `./scripts/sync-onenote.sh` | なし |
| Google Tasks | `./scripts/sync-google-tasks.sh` | `GOOGLE_CLIENT_SECRET` |
| Discord | `./scripts/sync-discord.sh` | `DISCORD_CLIENT_SECRET`・`DISCORD_BOT_TOKEN` |

スクリプトは、Terraform の出力からコミットしない `<コネクタ>/wrangler.local.jsonc` を作り、Worker をデプロイし、シークレットを登録する。
秘密の入力が要るスクリプトは、ユーザーに自分の端末で実行してもらう（入力は画面に出ない。同じ名前の環境変数があればそれを使う）。

Discord は、スクリプトの最後に出る Bot の招待 URL をユーザーに開いてもらい、使うサーバーに Bot を招く。

### 7. claude.ai にコネクタを追加する

ユーザーに、claude.ai の「設定 → コネクタ → カスタムコネクタを追加」で、URL に `https://<公開ホスト名>/mcp` を入れてもらう（末尾の `/mcp` を忘れない）。
「接続」を押すと、Worker の承認画面 → 各サービスのログインと同意 → 完了、の順に進む。パスワードを入力するのは各サービスの画面だけ。

### 8. 動作確認

claude.ai の新しいチャットでコネクタを有効にして、ユーザーに頼んでもらう。

| コネクタ | 読み取りの確認 | 書き込みの確認 |
| --- | --- | --- |
| OneNote | 「ノートブックを一覧して」→ `list_notebooks` | 「○○ノートブックを書き込み可にして」→ `set_write_access` の確認フォームで「変える」。そのあと試し用のページに追記を頼み、プレビュー → 確認フォームで「書き込む」→ OneNote に反映されるか |
| Google Tasks | 「タスクリストを一覧して」→ `list_tasklists` | 試しのタスクを追加 → 完了にする |
| Discord | 「使えるチャンネルを一覧して」→ `list_channels` | 試しのチャンネルに投稿 |

確認フォームの有無：

- **OneNote の書き込み** と、書き込み許可の切り替えは、反映の前に claude.ai に確認フォームが出る。本人が選んだときだけ反映される。
- **Discord の投稿** は確認なしで投稿する（既存のメッセージの編集・削除はしないため）。毎回確認したい場合は Worker の変数 `POST_CONFIRMATION` を `require` にする。
- **Google Tasks** は、タスクの中身の書き換え（`update_task`）だけ確認フォームが出る。追加と完了は確認なし（削除のツールは無い）。確認をなくしたい場合は Worker の変数 `EDIT_CONFIRMATION` を `off` にする。

---

## 導入後の運用

- コードを更新したら、そのコネクタのフォルダで `npm run deploy`（`wrangler.local.jsonc` を使う）。`npx wrangler deploy` を直接打つと、ひな形の `wrangler.jsonc` を使ってしまい失敗する。
- `terraform.tfvars` を変えたら、`terraform apply` のあと同期スクリプトをもう一度実行する。シークレット（`allowed_users` など）だけ変えたときは `--secrets-only` を付ける。
- デプロイでツールが増えたり変わったりしたら、claude.ai でコネクタを一度オフ・オンするか、新しいチャットにすると新しいツールが出る。
- OneNote の書き込み先は、claude.ai から `set_write_access` で切り替えられる（再デプロイ不要）。今の設定は `get_write_access` で見られる。
- OneNote のクライアントシークレットは、作ってから365日が過ぎたあとの `terraform apply` で作り直される。そのあと `./scripts/sync-onenote.sh --secrets-only`。

## よくあるエラー

| 症状 | 原因と対処 |
| --- | --- |
| `terraform plan` が止まる・Azure の認証エラー | Azure CLI のログインが切れている、またはテナントが違う。`az login --allow-no-subscriptions --tenant <テナントID>` をやり直してもらう |
| `terraform apply` で Cloudflare の権限エラー | `CLOUDFLARE_API_TOKEN` が設定されていない、または Workers KV Storage / Edit が無い。direnv ならフックと `direnv allow` を確かめる |
| `.envrc` が読まれない | シェルの設定に direnv のフックが無い（手順 1） |
| `wrangler deploy` で `Authentication error [code: 10000]` | wrangler が Terraform 用のトークンを拾っている。`env -u CLOUDFLARE_API_TOKEN npx wrangler ...` で実行する |
| `wrangler deploy` で KV の id が無いと言われる | ひな形の `wrangler.jsonc` を使っている。`npm run deploy` を使う |
| 「このアカウント（…）はこのサーバーの利用を許可されていません」（403） | ログインしたアカウントが `allowed_users` に無い。足して `terraform apply` → 同期スクリプト `--secrets-only` |
| ログイン画面でリダイレクト URI が一致しない（Microsoft なら `AADSTS50011`） | `hostname` が実際の Worker の URL と違う、または上流のアプリに登録したリダイレクト URI が違う |
| Microsoft の画面で、アカウントの種類が合わない | `onenote.sign_in_audience` が使うアカウントと合っていない（個人用のみが既定。組織アカウントも使うなら `AzureADandPersonalMicrosoftAccount`） |
| 「Failed to sign in with the upstream provider」（502） | クライアントシークレットが違う・期限切れ。同期スクリプト `--secrets-only` で入れ直す。コネクタのフォルダで `npx wrangler tail -c wrangler.local.jsonc` を実行すると原因が出る |
| claude.ai で接続できない・すぐ切れる | URL の末尾が `/mcp` か。`wrangler.local.jsonc` の `MCP_RESOURCE` が `https://<公開ホスト名>/mcp` か（同期スクリプトをやり直せば直る） |
| 新しいツールが出てこない | claude.ai でコネクタを一度オフ・オンするか、新しいチャットにする |
| Google Tasks が7日ごとに切れる | Google の同意画面が「テスト中」のまま。[google-tasks/README.md](google-tasks/README.md#1-google-cloud-で-oauth-クライアントを作る手作業) の「公開ステータス」 |
| Discord でメッセージ本文が空 | Bot の Message Content Intent がオフ |

コネクタ固有のエラー（OneNote の書き込みが断られる理由など）は、各コネクタの README の「決まり」を見る。

## 取り消しと片付け

取り消し（失効）の方法は [docs/architecture.md](docs/architecture.md#取り消し失効の方法) と各コネクタの README の「取り消し」。

全部消すとき：

1. claude.ai でコネクタを外す。
2. Worker を消す（Worker は wrangler で作っているため）：各コネクタのフォルダで `npx wrangler delete -c wrangler.local.jsonc`。
3. `infra/` で `terraform destroy`（KV、Cookie 用の鍵、Azure のアプリ登録とシークレットが消える）。
4. 手作業で作ったもの（Google の OAuth クライアント、Discord のアプリ、Cloudflare の API トークン、R2 のバケットとトークン）は、要らなければ各ダッシュボードで消す。
5. 手元の `terraform.tfvars`・`terraform.tfstate*`・`*/wrangler.local.jsonc`・キーチェーンの項目を消す。

---

## 開発するとき

- 依存はリポジトリ直下で `npm install`。型チェックは `npm run type-check`、テストは `npm test`（全ワークスペース）。
- Terraform は `infra/` で `terraform fmt -recursive`。`terraform test` はモックで動く（`terraform init -backend=false` のあと）。
- CI（`.github/workflows/ci.yml`）は上の型チェック・テストと、`terraform fmt -check`・`validate`・`test` を流す。デプロイはしない。
- main はブランチ保護で、PR を通し、必須のチェック「CI の結果」（ci.yml の `result` ジョブ。全ジョブが通ったときだけ成功）が通らないとマージできない。CI にジョブを足したら `result` の `needs` にも足す。
- 認証まわりは全コネクタ共通の [packages/auth/](packages/auth/README.md)。各コネクタに書くのは上流の設定とツールだけ。
- 新しいコネクタを足すときは [infra/README.md の「別のコネクタを足すとき」](infra/README.md#別のコネクタを足すとき)。
- 既存のデータを消すツールは置かない。書き込みの安全策は [docs/architecture.md](docs/architecture.md#書き込みの安全策)。
