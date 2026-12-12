# OneNote コネクタ（Cloudflare Workers）

claude.ai から自分の OneNote を読むためのリモート MCP サーバーです。
Cloudflare 公式ひな形（[cloudflare/ai の remote-mcp-github-oauth](https://github.com/cloudflare/ai/tree/main/demos/remote-mcp-github-oauth)）をもとに、ログイン先を Microsoft に差し替えています。

## 今できること（第1段階：読み取りのみ）

| ツール | 内容 |
| --- | --- |
| `list_notebooks` | ノートブック一覧 |
| `list_sections` | セクション一覧（ノートブック指定も可） |
| `list_pages` | セクション内のページ一覧（新しい順） |
| `get_page` | ページ本文（読みやすいテキスト、または data-id 付きの元HTML） |

書き込みは後の段階で足します（対象セクション固定・削除なし）。
Microsoft への同意は最初から `Notes.ReadWrite` で取るので、書き込みを足しても同意のやり直しは要りません。

## しくみ

```
claude.ai ──(このWorkerが発行するOAuthトークン)──▶ Worker /mcp ──(Microsoftのトークン)──▶ Microsoft Graph
              ▲                                         │
              └──── /authorize → Microsoftログイン → /callback
```

- Worker は claude.ai に対しては OAuth サーバー、Microsoft に対しては OAuth クライアントです。
- Microsoft のトークン（約1時間で切れる）は、claude.ai に渡すトークンの中に暗号化して保存しています。claude.ai に渡すトークンの寿命を Microsoft 側に合わせてあり、claude.ai が更新しに来たときに Microsoft 側も更新します。
- `src/auth/` は上流に依存しない作りです。Discord など別のサービス用のコネクタを作るときは、`src/microsoft.ts` に当たる設定を書き換えれば使い回せます。Discord コネクタを作る段階でリポジトリ直下の共有パッケージへ切り出す予定です（[ルートの README](../README.md#認証まわりの共有)）。

```
src/
  index.ts              入口（OAuthProvider と MCP の組み立て）
  microsoft.ts          Microsoft 用の設定（URL、scope、許可ユーザー判定）
  auth/                 上流に依存しない認証まわり
    handler.ts          /authorize と /callback
    token-exchange.ts   トークン更新時に上流も更新する
    upstream.ts         上流プロバイダーの型、コード交換、リフレッシュ
    workers-oauth-utils.ts  公式ひな形のまま（CSRF・state・承認画面）
  onenote/
    graph.ts            Graph の OneNote API 呼び出し
    html-to-text.ts     ページHTML → テキスト
    tools.ts            MCP ツール定義
```

## セットアップ手順

### 1. Cloudflare：KV を作ってデプロイ先 URL を決める

```sh
cd onenote
npm install
npx wrangler login
npx wrangler kv namespace create OAUTH_KV   # 出てきた id を wrangler.jsonc の <Add-KV-ID> に入れる
npx wrangler deploy                          # 初回。URL（https://onenote-mcp.<サブドメイン>.workers.dev）が分かる
```

### 2. Azure（Microsoft Entra）：アプリを登録する

1. [Azure ポータルの「アプリの登録」](https://portal.azure.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade) で「新規登録」。
   - 個人用 Microsoft アカウントでもアプリ登録にはディレクトリ（テナント）が要ります。ポータルで登録ボタンが出ない場合は、Azure 無料アカウントの登録などで既定ディレクトリを作ってください。
2. 名前は任意。「サポートされているアカウントの種類」は、OneNote が個人用アカウントにあるなら **「個人用 Microsoft アカウントのみ」**。
3. リダイレクト URI は種類「Web」で `https://onenote-mcp.<サブドメイン>.workers.dev/callback`。
   ローカルで試すなら `http://localhost:8788/callback` も追加。
4. 「証明書とシークレット」→ 新しいクライアントシークレットを作り、**値** を控える。
5. 「API のアクセス許可」→ Microsoft Graph → 委任されたアクセス許可で `Notes.ReadWrite`、`offline_access`、`User.Read`、`openid`、`profile` を追加。
6. 「概要」の **アプリケーション（クライアント）ID** を控える。

組織アカウントの OneNote を使う場合は、手順2で組織向けを選び、`wrangler.jsonc` の `MS_TENANT` を `common` かテナントIDにします。

### 3. 設定とシークレット

`wrangler.jsonc` の `vars` を編集します。

- `MCP_RESOURCE`：`https://onenote-mcp.<サブドメイン>.workers.dev/mcp`
- `ALLOWED_USERS`：ログインを許す Microsoft アカウントのメールアドレス（カンマ区切り）。空だと誰も使えません。

```sh
npx wrangler secret put MS_CLIENT_ID
npx wrangler secret put MS_CLIENT_SECRET
openssl rand -hex 32 | npx wrangler secret put COOKIE_ENCRYPTION_KEY
npx wrangler deploy
```

### 4. claude.ai に追加

claude.ai の「設定 → コネクタ → カスタムコネクタを追加」で URL に `https://onenote-mcp.<サブドメイン>.workers.dev/mcp` を入れます。
承認画面 → Microsoft ログインと同意 → 完了で、ツールが使えるようになります。

## ローカル開発

```sh
cp .dev.vars.example .dev.vars   # 値を入れる
npm run dev                      # http://localhost:8788
npx @modelcontextprotocol/inspector   # URL に http://localhost:8788/mcp
```

`wrangler.jsonc` を変えたら `npm run cf-typegen` で型を作り直してください。
