# 自分用にデプロイして使う手順書（OneNote コネクタ）

このリポジトリのコードを使って、**自分の Cloudflare アカウントと自分の Microsoft アカウント** で OneNote コネクタを動かし、claude.ai から自分の OneNote を読み書きできるようにする手順です。
作者のサーバーを借りるのではなく、自分専用のサーバーを立てる形です。作者や他の人があなたの OneNote に触れることはありません。

しくみと、認証情報がどこに置かれるかは [architecture.md](architecture.md) にまとめてあります。先に目を通しておくと安心です。

所要時間の目安：初めてなら1時間ほど。

Google ToDo コネクタを足す場合は、この手順で infra を一度作ったあと [google-tasks/README.md のセットアップ](../google-tasks/README.md#セットアップ) を続けて行います（Google Cloud での OAuth クライアント作成 → tfvars に `google_tasks` → `terraform apply` → `./scripts/sync-google-tasks.sh`）。
Discord コネクタも同じく [discord/README.md のセットアップ](../discord/README.md#セットアップ) です（Developer Portal でアプリと Bot を作成 → tfvars に `discord` → `terraform apply` → `./scripts/sync-discord.sh` → Bot をサーバーに招く）。

---

## 1. 必要なアカウントとツール

### アカウント

| もの | 用途 | 費用 |
| --- | --- | --- |
| Cloudflare アカウント | Worker（サーバー）と KV（保存場所）を置く | 無料プランで足ります |
| Microsoft アカウント | OneNote が入っているアカウント。個人用（outlook.com・hotmail など）でも組織用でも可 | — |
| Azure のディレクトリ（テナント） | Microsoft にアプリを登録する場所。個人用アカウントでも必要 | 無料。持っていなければ Azure の無料アカウント登録で既定のディレクトリができます |
| claude.ai アカウント | コネクタを追加する側 | カスタムコネクタが使えるプラン |

### 手元のツール

| ツール | 入れ方の例（macOS） | 確認 |
| --- | --- | --- |
| Git | `xcode-select --install` | `git --version` |
| Node.js 20 以上 | `brew install node` | `node -v` |
| Terraform 1.6 以上 | `brew tap hashicorp/tap && brew install hashicorp/tap/terraform`（Homebrew 本体の `terraform` は古いまま更新されない） | `terraform -version` |
| Azure CLI | `brew install azure-cli` | `az version` |

Windows や Linux でも、それぞれの公式の入れ方で動きます（同期スクリプトは bash で書いてあるので、Windows なら WSL を使ってください）。

---

## 2. Terraform で作るものと、手作業でやるもの

| 項目 | 誰がやるか |
| --- | --- |
| Cloudflare の KV（`OAUTH_KV`） | Terraform |
| Cookie 用の鍵（32バイトの乱数） | Terraform |
| Azure のアプリ登録（リダイレクト URI、Graph の権限） | Terraform |
| Azure のクライアントシークレット（365日ごとに作り直し） | Terraform |
| Worker のデプロイ、Workers Secrets への登録 | 同期スクリプト（`infra/scripts/sync-onenote.sh`）が wrangler で行う |
| Cloudflare の API トークン作成、各サービスへのログイン | 手作業 |
| 公開ホスト名（workers.dev のサブドメイン）の確認 | 手作業 |
| claude.ai へのコネクタ追加、Microsoft での同意 | 手作業 |
| 書き込み先セクションの id 調べ | 手作業（接続後に Claude に聞く） |

Terraform を使いたくない場合は、[onenote/README.md の「手作業で作る場合」](../onenote/README.md#3-手作業で作る場合) の手順でも同じものが作れます。

---

## 3. コードを取ってくる

```sh
git clone https://github.com/somei-san/self-hosted-mcp-connectors.git
cd self-hosted-mcp-connectors
npm install   # リポジトリ直下で（npm workspaces なので全コネクタの依存がまとめて入る）
```

---

## 4. 事前に調べておく値

### Cloudflare のアカウントID と workers.dev のサブドメイン

1. Cloudflare ダッシュボードにログインし、左のメニューの「Workers & Pages」を開きます。
2. 右側に **Account ID** が出ています。控えます。
3. 同じ画面に `<サブドメイン>.workers.dev` が出ています。初めての場合はここでサブドメインを決めます。
   Worker の公開ホスト名は `onenote-mcp.<サブドメイン>.workers.dev` になります。

自分のドメイン（Cloudflare で管理しているもの）で公開したい場合は、`mcp.example.com` のようなホスト名を決めておきます。

### Cloudflare の API トークン

1. 右上のアイコン →「My Profile」→「API Tokens」→「Create Token」→「Custom token」。
2. 権限に **Account / Workers KV Storage / Edit** を付けて作成し、表示された値を控えます（一度しか表示されません）。

### Azure のテナントID

[Entra 管理センターの概要](https://entra.microsoft.com/#view/Microsoft_AAD_IAM/TenantOverview.ReactView) の「テナント ID」を控えます。
個人用 Microsoft アカウントで初めて使う場合は、先に Azure の無料アカウント登録をしてディレクトリを作ってください。

---

## 5. tfvars を書く

```sh
cd infra
cp terraform.tfvars.example terraform.tfvars
```

`terraform.tfvars` を開き、自分の値を入れます。このファイルは `.gitignore` 済みで、コミットされません。

### 例1：個人用 Microsoft アカウント + workers.dev

```hcl
cloudflare_account_id = "0123456789abcdef0123456789abcdef"
azure_tenant_id       = "00000000-0000-0000-0000-000000000000"

onenote = {
  hostname      = "onenote-mcp.your-subdomain.workers.dev"
  allowed_users = ["you@outlook.com"]
}
```

### 例2：組織アカウントも使う + 自分のドメイン + 書き込みも使う

```hcl
cloudflare_account_id = "0123456789abcdef0123456789abcdef"
azure_tenant_id       = "00000000-0000-0000-0000-000000000000"

onenote = {
  hostname             = "mcp.example.com"
  allowed_users        = ["you@example.com", "you@outlook.com"]
  sign_in_audience     = "AzureADandPersonalMicrosoftAccount"
  writable_section_ids = ["0-ABCDEF1234567890!12-ABCDEF1234567890!34"]
  allow_localhost      = false
}
```

| 項目 | 意味 |
| --- | --- |
| `hostname` | Worker の公開ホスト名。リダイレクト URI と MCP の URL はここから作られます。`.workers.dev` で終わらないときは、自分のドメインとして Worker に割り当てます |
| `allowed_users` | ログインを許す Microsoft アカウントのメールアドレス。ここに無いアカウントはログインの最後で断られます |
| `sign_in_audience` | 既定は `PersonalMicrosoftAccount`（個人用のみ）。組織アカウントも使うなら `AzureADandPersonalMicrosoftAccount` |
| `writable_section_ids` | 書き込みを許すセクションの id。最初は空のままにして、接続後に調べてから入れるのがおすすめです（9章） |
| `allow_localhost` | ローカル開発用のリダイレクト URI（`http://localhost:8788/callback`）も登録するか。使わないなら `false` |

---

## 6. Terraform で作る

```sh
# infra/ で
export CLOUDFLARE_API_TOKEN=<4章で作ったトークン>
az login --allow-no-subscriptions --tenant <テナントID>
(cd ../onenote && npx wrangler login)   # 同期スクリプトが wrangler を使うため

terraform init
terraform plan     # 作られるもの（KV、アプリ登録、シークレット、乱数）を確認
terraform apply    # yes と入力
```

### トークンを毎回入力しない（任意）

Terraform が見るのは環境変数 `CLOUDFLARE_API_TOKEN` だけです。どう設定するかは自由なので、使いやすい方法を選んでください。`infra/` に入ったときだけ自動で設定したいなら [direnv](https://direnv.net/) が便利です（macOS・Linux・WSL で使えます）。`.env` と `.envrc` は `.gitignore` 済みです。

direnv を初めて使うときは、入れたうえでシェルにフックを登録します（これが無いと `.envrc` が読まれません）。

```sh
brew install direnv                              # Linux はディストリのパッケージで
echo 'eval "$(direnv hook zsh)"' >> ~/.zshrc     # bash なら ~/.bashrc に direnv hook bash
exec $SHELL                                      # シェルを開き直す
```

**例1：`.env` に書いて direnv で読む（OS 共通）**

```sh
# infra/ で
echo 'CLOUDFLARE_API_TOKEN=<トークン>' > .env
echo 'dotenv' > .envrc
direnv allow
```

トークンがファイルに平文で残るので、ディスクの暗号化などは各自で。

**例2：パスワードマネージャーから読む（例：1Password CLI）**

```sh
# infra/.envrc
export CLOUDFLARE_API_TOKEN=$(op read "op://Private/Cloudflare API token/credential")
```

**例3：macOS のキーチェーンから読む**

```sh
security add-generic-password -a "$USER" -s self-hosted-mcp-connectors/cloudflare-api-token -w   # プロンプトにトークンを貼る
# infra/.envrc
export CLOUDFLARE_API_TOKEN=$(security find-generic-password -s self-hosted-mcp-connectors/cloudflare-api-token -w)
```

direnv を使わない場合は、上の `export` を毎回実行するか、シェルの起動ファイルに書いてください。

`terraform.tfstate` には **クライアントシークレットと Cookie 用の鍵が平文で入ります**。コミットしたり人に渡したりしないでください（`.gitignore` 済み）。

---

## 7. 同期スクリプトでデプロイする

```sh
# infra/ で
./scripts/sync-onenote.sh
```

これで次が行われます。

1. コミットされているひな形 `onenote/wrangler.jsonc` から、自分の値（KV の id、`MCP_RESOURCE`、`MS_TENANT`、書き込み先、自分のドメイン）を入れた `onenote/wrangler.local.jsonc` を作る（コミットしないファイル）
2. Worker をデプロイする
3. `MS_CLIENT_ID`・`MS_CLIENT_SECRET`・`COOKIE_ENCRYPTION_KEY`・`ALLOWED_USERS` を Workers Secrets に登録する

最後に表示される URL（`https://<hostname>`）を控えます。

以後、コードを更新してデプロイし直すときは `cd onenote && npm run deploy` です。
`terraform.tfvars` を変えたときは、`terraform apply` のあと `./scripts/sync-onenote.sh` をもう一度実行します（シークレットだけ変わったときは `--secrets-only`）。

---

## 8. claude.ai にコネクタを追加する

1. claude.ai の「設定」→「コネクタ」→「カスタムコネクタを追加」。
2. 名前は自由（例：OneNote）。URL に `https://<hostname>/mcp` を入れて追加します。**末尾の `/mcp` を忘れずに。**
3. 「接続」を押すと、この Worker の承認画面が開きます。接続してくるクライアント（claude.ai）を確かめて「許可」。
4. Microsoft のサインイン画面になるので、`allowed_users` に入れたアカウントでサインインし、権限（OneNote の読み書き、プロフィール、オフラインアクセス）に同意します。
5. claude.ai に戻り、コネクタが「接続済み」になれば完了です。

パスワードを入力するのは Microsoft の画面だけです。Worker も claude.ai もパスワードを受け取りません。

---

## 9. 動作確認

claude.ai の新しいチャットでコネクタを有効にして、次のように頼みます。

1. 「OneNote のノートブックを一覧して」→ `list_notebooks` が呼ばれ、ノートブックが出れば読み取りは成功です。
2. 「〇〇ノートブックのセクションを id 付きで見せて」→ `list_sections` の結果から、書き込みたいセクションの id を控えます。
3. 書き込みも使う場合は、その id を `terraform.tfvars` の `writable_section_ids` に入れて、`terraform apply` → `./scripts/sync-onenote.sh` を実行します。
4. claude.ai でコネクタを一度オフ・オンするか新しいチャットにすると、`preview_page_update` と `apply_page_update` が出てきます。
5. 「〇〇ページの末尾に『テスト』と追記して」と頼み、プレビュー（変更前・変更後）が出ること、確認フォームで「書き込む」を選んだあとに OneNote に反映されることを確かめます。

ローカルで試したい場合は、`onenote/.dev.vars.example` を `onenote/.dev.vars` にコピーして値を入れ、`cd onenote && npm run dev` と `npx @modelcontextprotocol/inspector`（URL に `http://localhost:8788/mcp`）で確かめられます。

---

## 10. よくあるエラー

| 症状 | 原因と対処 |
| --- | --- |
| 「このアカウント（…）はこのサーバーの利用を許可されていません」（403） | サインインしたアカウントが `allowed_users` に無い。画面に出たアドレスを `allowed_users` に足し、`terraform apply` → `./scripts/sync-onenote.sh --secrets-only` |
| Microsoft の画面で `AADSTS50011`（リダイレクト URI が一致しない） | `hostname` が実際の Worker の URL と違う。`terraform.tfvars` の `hostname` を直して `terraform apply` → `./scripts/sync-onenote.sh` |
| Microsoft の画面で、アカウントの種類が合わないというエラー | 組織アカウントでサインインしたのに `sign_in_audience` が個人用のみ（またはその逆）。`sign_in_audience` を直して apply → 同期 |
| 「Failed to sign in with the upstream provider」（502） | クライアントシークレットが違う・期限切れなど。`./scripts/sync-onenote.sh --secrets-only` で入れ直す。`npx wrangler tail -c wrangler.local.jsonc`（onenote/ で）でログを見ると原因が出ます |
| claude.ai で接続できない・すぐ切れる | URL の末尾が `/mcp` になっているか。`wrangler.local.jsonc` の `MCP_RESOURCE` が `https://<hostname>/mcp` になっているか（同期スクリプトをやり直せば直ります） |
| `wrangler deploy` で KV の id が無いと言われる | `npx wrangler deploy` を直接打って、ひな形の `wrangler.jsonc` を使っている。`npm run deploy`（`wrangler.local.jsonc` を使う）を使う |
| 書き込みツールが出てこない | `writable_section_ids` が空、または同期スクリプトを実行していない。設定後は claude.ai 側でコネクタを入れ直すか新しいチャットにする |
| 「このページのセクションは書き込み対象ではありません」 | 書き込みたいページのセクション id が `writable_section_ids` に無い |
| 「表・画像・スクリプトなどを含むHTMLは書き込めません」 | 仕様です（[architecture.md](architecture.md#書き込みの安全策)）。表で管理している部分は、箇条書きか段落にしておく |
| 「このクライアントは書き込み前の確認フォームを出せないため…」 | 使っているクライアントが MCP の確認フォーム（elicitation）に対応していない。claude.ai のウェブ・デスクトップ・モバイルのチャットは対応。どうしても使うなら `onenote/wrangler.local.jsonc` の `WRITE_CONFIRMATION` を `token` にして `npm run deploy`（確認トークンだけで書ける＝モデルの判断で書けるようになる） |
| 「確認トークン…」で書き込みが断られる | プレビューから15分過ぎた、内容を変えた、またはその間にページが別で更新された。もう一度プレビューからやり直す |
| `wrangler deploy` で `Authentication error [code: 10000]` | wrangler が Terraform 用の `CLOUDFLARE_API_TOKEN`（KV の権限だけ）を使っている。同期スクリプトは自動で外すが、手で wrangler を打つときは `env -u CLOUDFLARE_API_TOKEN npx wrangler ...` か、トークンの読み込みが効かない onenote/ で実行する |
| `terraform apply` で Cloudflare の権限エラー | API トークンに Workers KV Storage / Edit が無い、または `CLOUDFLARE_API_TOKEN` を設定していない |
| `terraform apply` で Azure の権限エラー | `az login` のテナントが `azure_tenant_id` と違う。`az login --allow-no-subscriptions --tenant <テナントID>` でやり直す |

---

## 11. 取り消し（失効）

くわしくは [architecture.md の「取り消し（失効）の方法」](architecture.md#取り消し失効の方法) を見てください。要点だけ書きます。

- claude.ai での使用をやめる：claude.ai の「設定」→「コネクタ」でこのコネクタを外す。
- Microsoft の許可を取り消す：個人用アカウントなら [アカウントのアプリとサービス](https://account.live.com/consent/Manage) から、このアプリの許可を外す。
- 発行済みのトークンをすぐ止める：KV の `grant:`・`token:` で始まるキーを消す。
- `allowed_users` からアドレスを外しても、効くのは次のログインからです。すでに接続しているものは上のどれかで止めてください。

---

## 12. 片付け（全部消す）

```sh
# 1. claude.ai でコネクタを外す

# 2. Worker を消す（Worker は Terraform ではなく wrangler で作っているため）
cd onenote
npx wrangler delete -c wrangler.local.jsonc

# 3. KV・アプリ登録・シークレットを消す
cd ../infra
terraform destroy   # yes と入力

# 4. 手元の値を消す（必要なら）
rm terraform.tfstate* terraform.tfvars ../onenote/wrangler.local.jsonc
```

- `terraform destroy` でアプリ登録が消えると、Microsoft 側の同意も使えなくなります。気になる場合は [アカウントのアプリとサービス](https://account.live.com/consent/Manage) に残っていないか確かめて外してください。
- 自分のドメインを使っていた場合、ドメインの割り当ては Worker と一緒に消えます。
- 4章で作った Cloudflare の API トークンも、要らなければダッシュボードで削除してください。
