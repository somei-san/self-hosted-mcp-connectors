# Discord コネクタ（Cloudflare Workers）

claude.ai から、**許可した Discord のサーバー・チャンネル** のメッセージを読んだり、投稿したりするためのリモート MCP サーバーです。
認証まわりは全コネクタ共通の [packages/auth/](../packages/auth/README.md) を使っています。

> **想定している使い方（仮）**：用途はまだ決まっていないため、いちばん控えめな形にしています。
> 自分のサーバーの決まったチャンネル（例：予定を共有するチャンネル）を Claude に読ませて要約させる、Claude に書いてもらった文を投稿する、くらいを想定しています。
> DM、リアクション、メッセージの編集・削除、サーバーの管理は扱いません。用途が決まったら [issue #9](https://github.com/somei-san/self-hosted-mcp-connectors/issues/9) で見直します。

## できること

| ツール | 内容 |
| --- | --- |
| `list_channels` | 使ってよいチャンネルの一覧（サーバー名・チャンネル名・トピック） |
| `read_messages` | チャンネルのメッセージを古い順に（最大100件、`before`・`after` でさかのぼれる） |
| `find_mentions` | メンションしたいユーザー・ロールを名前で探し、`<@ユーザーID>`・`<@&ロールID>` の書き方を返す |
| `create_upload_url` | 大きなファイル（サンドボックスで作った PNG など）を送るための、使い切りのアップロード URL を作る |
| `post_message` | チャンネルに投稿（2000文字まで、返信も可）。メンションは通知し、ファイル（画像など）を10個まで添付できる |

### 決まり

- 使えるのは `ALLOWED_GUILD_IDS`（サーバー単位）か `ALLOWED_CHANNEL_IDS`（チャンネル単位、そのスレッドも含む）に入れた所だけです。**どちらも空なら何もできません。**
- 投稿は新しいメッセージを足すだけで、既存のメッセージの編集・削除はしないため、**確認なしで投稿します**（定期実行のタスクなど、人が答えられない場面からも投稿できます）。許可したサーバー・チャンネルの外には投稿しません。投稿の前に毎回確認したい場合は、Worker の変数 `POST_CONFIRMATION` を `require` にすると、claude.ai に確認フォーム（チャンネル名と投稿する文）を出してもらい、「投稿する」を選んだときだけ投稿します。
- 投稿は **Bot の名前** で行われます（自分の名前では投稿できません。Discord はユーザーの代わりに投稿する権限を外部アプリに出していないため）。
- 投稿のメンションは **通知します**（`@everyone`・`@here`・ロール・ユーザー、返信先の人）。ユーザーとロールは `<@ユーザーID>`・`<@&ロールID>` の形で書く必要があり、`find_mentions` で探せます。`@everyone`・`@here`・ロールへの通知には、Bot に「@everyone、@here、すべてのロールにメンション」の権限が要ります。
- ファイルの添付：claude.ai からコネクタへ渡せるのは文字だけなので、ファイルの中身は **URL**（Worker が取ってくる）・**base64**・**テキスト**・**SVG**・**アップロード** のどれかで渡します。Worker が受け取るのは合計25MBまでで、実際に送れる大きさは Discord 側の上限で決まります。
  - チャットのサンドボックス（コード実行）にあるファイルは、`create_upload_url` で URL を作り、サンドボックスから `curl -X PUT --data-binary @ファイル <URL>` で送ってから、`post_message` で `uploadId` を指定します。URL は推測できない乱数で、発行したユーザーだけが使え、1回だけ・15分で期限切れ・25MB まで。ファイルは KV に一時的に置き、投稿したらすぐ（使わなければ15分で）消えます。公開はしません。サンドボックスから Worker のホストへ通信できる必要があります（claude.ai の設定でネットワークを許可しているとき）。
  - base64 は Claude が文字を書き出すので数KBまでです。
  - グラフや図は、Claude が SVG で描いて `svg` に渡すと、Worker の中で PNG の画像にして添付します（[resvg](https://github.com/yisibl/resvg-js) の wasm）。SVG の中身は外のサービスへ送りません。日本語の文字は Noto Sans JP で描き、そのフォントのファイルだけを Google Fonts から取ってきます。既定の大きさは SVG の2倍（幅1200pxまで）、`width` で変えられます（4096pxまで）。SVG の中の外部の画像（`<image href="https://...">`）は描きません。
- メッセージの編集・削除のツールはありません。
- ログインできるのは `ALLOWED_USERS`（シークレット）に入れた Discord のユーザーだけです。ユーザー ID（数字、変わらない）で入れるのがおすすめです。

## しくみ

```mermaid
flowchart LR
    C["claude.ai"] -- "Worker が発行したトークン" --> W["Worker（discord-mcp）<br/>/mcp"]
    W -- "Bot のトークン<br/>（許可したチャンネルだけ）" --> D["Discord API"]
    C -. "/authorize → Discord ログイン（identify）→ /callback" .-> W
    W --- KV[("KV（OAUTH_KV）")]
```

ほかのコネクタと違い、Discord には **2つの鍵** があります。

| 鍵 | 何に使うか | 置き場 |
| --- | --- | --- |
| Discord ログインのトークン（scope は `identify` だけ） | 「使っているのが自分か」を確かめるだけ。メッセージには触れない | KV に暗号化して保存（OneNote と同じ） |
| Bot のトークン（`DISCORD_BOT_TOKEN`） | メッセージの読み取りと投稿 | Worker のシークレット |

Discord のユーザー向け OAuth には、メッセージを読み書きする scope が無いため、この形になります。
Bot のトークンは強い鍵なので、Bot には必要な権限（チャンネルを見る・メッセージを送信・スレッドで送信・メッセージ履歴を読む・ファイルを添付・@everyone、@here、すべてのロールにメンション）だけを付け、使うサーバーにだけ招きます。さらに Worker 側でも、許可していないチャンネルには触れません。

```
src/
  index.ts         入口（@mcp-connectors/auth/worker で組み立てる）
  discord.ts       Discord ログインの設定（URL・scope・ユーザー情報・許可の判定）
  discord-api.ts   Discord API の薄いラッパー（Bot のトークンで呼ぶ）
  rules.ts         チャンネルの許可・投稿内容のチェック・メッセージの整形
  attachments.ts   添付ファイルを URL・base64・テキスト・SVG から作る
  svg.ts           SVG を PNG にする（resvg の wasm、フォントは Noto Sans JP）
  uploads.ts       使い切りのアップロード URL（/upload/<id>）
  tools.ts         MCP ツール定義
test/              vitest（npm test）
```

## セットアップ

### 1. Discord Developer Portal でアプリと Bot を作る（手作業）

Discord のアプリは公式の Terraform プロバイダーが無いため、手で作ります。

1. [Discord Developer Portal](https://discord.com/developers/applications) で「New Application」。名前は自由（Bot の名前になります）。
2. 「General Information」の **Application ID** を控える（これが Client ID）。
3. 「OAuth2」で
   - **Client Secret** を「Reset Secret」で作って控える
   - 「Redirects」に `https://discord-mcp.<サブドメイン>.workers.dev/callback`（自分のドメインならそのホスト名）と、ローカル用に `http://localhost:8790/callback` を足す
4. 「Bot」で
   - 「Reset Token」で **Bot のトークン** を作って控える
   - 「Public Bot」を **オフ** にする（他の人が自分の Bot をサーバーに招けないように）
   - 「Privileged Gateway Intents」の **Message Content Intent** を **オン** にする（オフだと、Bot へのメンション以外のメッセージ本文が空で返ってきます。サーバー100個未満の Bot は審査なしでオンにできます）
   - 同じ所の **Server Members Intent** を **オン** にする（`find_mentions` でメンバーを名前で探すため。オフでもロールは探せます）
5. Discord のアプリで「設定 → 詳細設定 → 開発者モード」をオンにすると、サーバーやチャンネル、ユーザーを右クリックして id をコピーできます。自分のユーザー ID、使うサーバーかチャンネルの id を控える。

### 2. Terraform と sync スクリプト

`infra/terraform.tfvars` に `discord` を足します（例は `infra/terraform.tfvars.example`）。

```hcl
discord = {
  hostname            = "discord-mcp.<サブドメイン>.workers.dev"
  allowed_users       = ["123456789012345678"]   # 自分の Discord のユーザー ID
  discord_client_id   = "123456789012345678"     # Application ID
  allowed_channel_ids = ["123456789012345678"]   # 使うチャンネル（サーバーごとなら allowed_guild_ids）
}
```

```sh
cd infra
terraform apply                  # KV と Cookie 鍵を作る
./scripts/sync-discord.sh        # wrangler.local.jsonc を作る → デプロイ → シークレット登録
                                 # （Client Secret と Bot のトークンはここで入力。state には入れない）
```

最後に、スクリプトが出す **Bot の招待 URL** を開き、使うサーバーに Bot を招きます。
すでに招いている Bot に新しい権限（ファイルを添付・@everyone などへのメンション）を足すときも、同じ URL を開いて「認証」し直します。
プライベートなチャンネルを使う場合は、そのチャンネルの権限で Bot（またはそのロール）に「チャンネルを見る」を付けます。

### 3. claude.ai に追加

claude.ai の「設定 → コネクタ → カスタムコネクタを追加」で URL に `https://discord-mcp.<サブドメイン>.workers.dev/mcp` を入れます。
承認画面 → Discord ログイン（「ユーザー名とアバターへのアクセス」だけを求めます）→ 完了で、ツールが使えるようになります。

### 手作業で作る場合（Terraform を使わない）

```sh
cd discord
cp wrangler.jsonc wrangler.local.jsonc             # コミットしないファイル
npx wrangler kv namespace create OAUTH_KV          # 出た id を wrangler.local.jsonc の <Add-KV-ID> に
# wrangler.local.jsonc の MCP_RESOURCE と ALLOWED_CHANNEL_IDS（または ALLOWED_GUILD_IDS）を書く
```

新しい Worker は、必須のシークレットが無いとデプロイできず、存在する前に `wrangler secret put` もできません。初回は、シークレットを書いたファイル `.env.deploy`（`.gitignore` 済み）をデプロイと一緒に渡し、終わったら消します。

```sh
touch .env.deploy && chmod 600 .env.deploy
echo "COOKIE_ENCRYPTION_KEY=$(openssl rand -hex 32)" >> .env.deploy
# エディタで .env.deploy に DISCORD_CLIENT_ID・DISCORD_CLIENT_SECRET・DISCORD_BOT_TOKEN・ALLOWED_USERS を1行ずつ足す（下の例）
npm run deploy -- --secrets-file .env.deploy
rm .env.deploy
```

```dotenv
DISCORD_CLIENT_ID=<Application ID>
DISCORD_CLIENT_SECRET=<Client Secret>
DISCORD_BOT_TOKEN=<Bot のトークン>
ALLOWED_USERS=<自分のユーザー ID（カンマ区切り）>
```

値に `$` があるときは `\$` と書きます（変数として展開されるため）。2回目以降に1つだけ変えるときは `npx wrangler secret put <名前> -c wrangler.local.jsonc` が使えます。

Bot の招待 URL は `https://discord.com/oauth2/authorize?client_id=<Application ID>&scope=bot&permissions=274878139392` です。

## 取り消し

- claude.ai 側：コネクタを削除する。
- Bot：Developer Portal の「Bot → Reset Token」でトークンを作り直すと、Worker の持っている古いトークンは使えなくなります（使い続けるなら `./scripts/sync-discord.sh --secrets-only` で入れ直す。環境変数 `DISCORD_BOT_TOKEN` に入れて実行）。サーバーから Bot を追い出しても止まります。
- Discord ログイン：Discord の「設定 → 認証済みアプリ」から外す。

## ローカル開発

依存はリポジトリ直下で `npm install` すると入ります（npm workspaces）。

```sh
cp .dev.vars.example .dev.vars   # 値を入れる
npm run dev                      # http://localhost:8790
npx @modelcontextprotocol/inspector   # URL に http://localhost:8790/mcp
```

`wrangler.jsonc` を変えたら `npm run cf-typegen` で型を作り直してください。
