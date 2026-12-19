# OneNote コネクタ（Cloudflare Workers）

claude.ai から自分の OneNote を読むためのリモート MCP サーバーです。
Cloudflare 公式ひな形（[cloudflare/ai の remote-mcp-github-oauth](https://github.com/cloudflare/ai/tree/main/demos/remote-mcp-github-oauth)）をもとに、ログイン先を Microsoft に差し替えています。

## 今できること

| ツール | 内容 |
| --- | --- |
| `list_notebooks` | ノートブック一覧 |
| `list_sections` | セクション一覧（ノートブック指定も可） |
| `list_pages` | セクション内のページ一覧（新しい順） |
| `get_page` | ページ本文（読みやすいテキスト、または id 付きの元HTML） |
| `preview_page_update` | 書き込みのプレビュー（まだ書かない）。変更前後と確認トークンを返す |
| `apply_page_update` | プレビューした内容を、確認トークン付きで反映する。反映の前に claude.ai の確認フォームで本人に「書き込む／やめる」を選んでもらう |
| `get_write_access` | 書き込みを許可している場所（ノートブック・除外セクション・セクション）を見る |
| `set_write_access` | ノートブックかセクションの書き込み許可を付ける・外す。claude.ai の確認フォームで本人が「変える」を選んだときだけ変わる |

### 書き込みを許す場所（書き込み許可リスト）

claude.ai で「○○ノートブックを書き込み可にして」「△△セクションは外して」と頼めば、`set_write_access` が確認フォームを出し、同意すると切り替わります。再デプロイは要りません。

- **ノートブックごと** 許可でき、その中で書かせたくないセクションは **除外** にできます。ノートブックを許可せず **セクション単位** で許可することもできます。
- 許可リストは Worker の KV（`OAUTH_KV`）に、Microsoft アカウントごとに保存します。
- 許可を **広げる** のは確認フォームで本人が同意したときだけです（`WRITE_CONFIRMATION` が `token` でも同じ）。**狭める** だけなら、確認フォームを出せないクライアントからでも受け付けます。
- KV にまだ何も無いときは、`WRITABLE_SECTION_IDS`（`wrangler.local.jsonc`）のセクションを初期値として使います。一度でも `set_write_access` で切り替えると、以後は KV の内容だけを見ます。

### 書き込みの決まり

- 書けるのは書き込み許可リスト（上記）で許可した場所にあるページだけです。
- できるのは次の5つだけです。削除はできず、中身が空になる置き換えや、タイトルを空にする変更も断ります。
  - **追記**（`append`）：ページ末尾か、div・ul・ol の末尾に足す
  - **先頭に追加**（`prepend`）：div・ul・ol の先頭に足す
  - **挿入**（`insert`）：段落・見出し・箇条書きの項目などの前（`before`）か後（`after`、既定）に足す。箇条書きの項目の隣には `<li>` を、それ以外の隣には `<li>` 以外を渡します。div の前後には入れられません
  - **置き換え**（`replace`）：段落や箇条書きの項目を id で指定して置き換える
  - **タイトルの設定**（`set_title`）：ページのタイトルを1行の文字で付け替える
- **移動（並べ替え）はできません。** Microsoft Graph に移動の操作が無く、移動は「挿入＋元の要素の削除」になるためです。
- 書く前に必ず `preview_page_update` で変更前後を見せます。そのとき出る確認トークン（15分有効）が無いと書きません。トークンには変更内容とページの版（最終更新日時と本文の要約値）が入っているので、プレビュー後に内容を変えたり、ページが他で更新されたりした場合も断ります。
- 反映の直前に、サーバーから claude.ai に確認フォーム（MCP の elicitation）を出してもらい、本人が「書き込む」を選んだときだけ書きます。モデルは答えを作れないので、モデルの判断だけでは書けません。確認フォームを出せないクライアントからは書き込みません（`WRITE_CONFIRMATION` を `token` にすると、以前どおり確認トークンだけで書けます）。
- タイトルが空のページは、Graph の一覧や OneNote アプリで本文の先頭の行がタイトルのように表示されます（本当のタイトルは空のまま）。`get_page` やプレビューではページの HTML の `<title>` を本当のタイトルとして扱い、タイトルが空のページを書き換えるときは、`set_title` でタイトルを付けるよう注意を出します。
- **表は扱いません。** Microsoft Graph は表の行やセルを単位にした更新ができず（表ごと置き換えるしかない）、個人用アカウントでは表への書き込みで表が崩れる報告もあります。表の中の要素の置き換えや、表・画像を含むHTMLの書き込みは断ります。ページの内容を表で書いている場合は、書き込みたい部分だけ箇条書きか段落にしておくのがおすすめです。
- 実際の Microsoft のアカウントではまだ試していません（`src/onenote/write.ts` の判定はテストで確認済み）。

## しくみ

```
claude.ai ──(このWorkerが発行するOAuthトークン)──▶ Worker /mcp ──(Microsoftのトークン)──▶ Microsoft Graph
              ▲                                         │
              └──── /authorize → Microsoftログイン → /callback
```

- Worker は claude.ai に対しては OAuth サーバー、Microsoft に対しては OAuth クライアントです。
- Microsoft のトークン（約1時間で切れる）は KV に暗号化して保存し、その鍵は claude.ai に渡したトークンでしか取り出せないようにしています（[docs/architecture.md](../docs/architecture.md)）。claude.ai に渡すトークンの寿命を Microsoft 側に合わせてあり、claude.ai が更新しに来たときに Microsoft 側も更新します。
- 認証まわりは、全コネクタ共通の [packages/auth/](../packages/auth/README.md)（`@mcp-connectors/auth`）にあります。このフォルダで書いているのは Microsoft 用の設定（`src/microsoft.ts`）と OneNote のツールだけです。

```
src/
  index.ts              入口（@mcp-connectors/auth/worker で組み立てる）
  microsoft.ts          Microsoft 用の設定（URL、scope、許可ユーザー判定）
  onenote/
    graph.ts            Graph の OneNote API 呼び出し
    html-to-text.ts     ページHTML → テキスト
    page-elements.ts    ページHTMLから id で要素を探す
    write.ts            書き込みの検証・プレビュー・確認トークン
    access.ts           書き込み許可リスト（KV）
    tools.ts            MCP ツール定義
test/                   vitest（npm test）
```

## セットアップ手順

KV、Azure のアプリ登録、シークレットは [infra/](../infra/README.md)（Terraform）で作ります。

### 1. Terraform でクラウド側を作る

[infra/README.md](../infra/README.md#手順) のとおり `terraform apply` → `./scripts/sync-onenote.sh` を実行します。
これで次がそろいます。

- Cloudflare の KV（`OAUTH_KV`）。id は `wrangler.local.jsonc`（コミットしない）に書き込まれます
- Azure のアプリ登録（個人用アカウントのみ、リダイレクト URI、`Notes.ReadWrite`・`offline_access`・`User.Read`・`openid`・`profile`）
- `MS_CLIENT_ID`・`MS_CLIENT_SECRET`・`COOKIE_ENCRYPTION_KEY`・`ALLOWED_USERS` の wrangler シークレット
- `wrangler.local.jsonc` の `MCP_RESOURCE` と `MS_TENANT`（自分のドメインなら `routes` も）

組織アカウントの OneNote を使う場合は、`infra/terraform.tfvars` の `onenote.sign_in_audience` を `AzureADandPersonalMicrosoftAccount` にします（`MS_TENANT` は `common` になります）。

### 2. ログインを許すアカウントと書き込み先

`infra/terraform.tfvars` の `onenote.allowed_users` に入れたメールアドレスが、Worker のシークレット `ALLOWED_USERS` に入ります。空だと誰も使えません。
メールアドレスを公開リポジトリに出さないよう、`wrangler.jsonc` には書きません。
書き込み先は、接続後に claude.ai から `set_write_access` で切り替えるのが手軽です（上の「書き込みを許す場所」）。最初から決めておきたいときは、`terraform.tfvars` の `onenote.writable_section_ids` にセクションの id（`list_sections` で分かる）を入れると、`sync-onenote.sh` が `wrangler.local.jsonc` の `WRITABLE_SECTION_IDS` に入れ、初期値になります。

あとから変えるときは、`terraform.tfvars` を直して `terraform apply` → `./scripts/sync-onenote.sh --secrets-only` を実行します。

### 3. 手作業で作る場合

Terraform を使わずに作る場合の手順です。

1. `cp wrangler.jsonc wrangler.local.jsonc`（コミットしないファイル）。KV：`npx wrangler kv namespace create OAUTH_KV` の id を `wrangler.local.jsonc` の `<Add-KV-ID>` に入れる。公開 URL は `https://onenote-mcp.<サブドメイン>.workers.dev` になる。
2. [Azure ポータルの「アプリの登録」](https://portal.azure.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade) で新規登録。
   アカウントの種類は「個人用 Microsoft アカウントのみ」、リダイレクト URI は種類「Web」で `https://onenote-mcp.<サブドメイン>.workers.dev/callback`（ローカル用に `http://localhost:8788/callback` も）。
3. 「証明書とシークレット」で新しいクライアントシークレットを作り、**値** を控える。「API のアクセス許可」で Microsoft Graph の委任されたアクセス許可 `Notes.ReadWrite`、`offline_access`、`User.Read`、`openid`、`profile` を追加。
4. `wrangler.local.jsonc` の `MCP_RESOURCE` を `https://onenote-mcp.<サブドメイン>.workers.dev/mcp` にし、シークレットと一緒にデプロイする。

新しい Worker は、必須のシークレットが無いとデプロイできず、存在する前に `wrangler secret put` もできません。初回は、シークレットを書いたファイル `.env.deploy`（`.gitignore` 済み）をデプロイと一緒に渡し、終わったら消します。

```sh
touch .env.deploy && chmod 600 .env.deploy
echo "COOKIE_ENCRYPTION_KEY=$(openssl rand -hex 32)" >> .env.deploy
# エディタで .env.deploy に MS_CLIENT_ID・MS_CLIENT_SECRET・ALLOWED_USERS を1行ずつ足す（下の例）
npm run deploy -- --secrets-file .env.deploy
rm .env.deploy
```

```dotenv
MS_CLIENT_ID=<アプリケーション (クライアント) ID>
MS_CLIENT_SECRET=<クライアントシークレットの値>
ALLOWED_USERS=<ログインを許す Microsoft アカウントのメールアドレス（カンマ区切り）>
```

値に `$` があるときは `\$` と書きます（変数として展開されるため）。2回目以降に1つだけ変えるときは `npx wrangler secret put <名前> -c wrangler.local.jsonc` が使えます。

### 4. claude.ai に追加

claude.ai の「設定 → コネクタ → カスタムコネクタを追加」で URL に `https://onenote-mcp.<サブドメイン>.workers.dev/mcp` を入れます。
承認画面 → Microsoft ログインと同意 → 完了で、ツールが使えるようになります。

## ローカル開発

依存はリポジトリ直下で `npm install` すると入ります（npm workspaces）。

```sh
cp .dev.vars.example .dev.vars   # 値を入れる（MS_CLIENT_ID などは cd ../infra && terraform output で確認できる）
npm run dev                      # http://localhost:8788
npx @modelcontextprotocol/inspector   # URL に http://localhost:8788/mcp
```

`wrangler.jsonc` を変えたら `npm run cf-typegen` で型を作り直してください。
