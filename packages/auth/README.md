# @mcp-connectors/auth

各コネクタ共通の認証まわりです。どのコネクタの Worker も、

- claude.ai などの MCP クライアントに対しては **OAuth サーバー**（[workers-oauth-provider](https://github.com/cloudflare/workers-oauth-provider)）
- 上流サービス（Microsoft・Google・Discord など）に対しては **OAuth クライアント**
- `/mcp` で **MCP サーバー**

という同じ形なので、上流ごとに違う部分（`UpstreamProvider`）とツールだけを各コネクタに書けばよいようにしています。
Cloudflare 公式ひな形（[cloudflare/ai の remote-mcp-github-oauth](https://github.com/cloudflare/ai/tree/main/demos/remote-mcp-github-oauth)）がもとです。

## 使い方

```ts
// <コネクタ>/src/index.ts
import { env } from "cloudflare:workers";
import { createConnectorWorker } from "@mcp-connectors/auth/worker";
import { McpServer } from "@modelcontextprotocol/server";

export default createConnectorWorker<Env>({
	provider: myProvider,          // UpstreamProvider<Env>
	resource: env.MCP_RESOURCE,    // claude.ai が接続する URL（…/mcp）
	createServer: (props) => {     // props.user（ログインした人）と props.upstream（上流のトークン）
		const server = new McpServer({ name: "my-mcp", version: "0.1.0" });
		registerMyTools(server, props, env);
		return server;
	},
});
```

各コネクタの `Env` には、少なくとも `OAUTH_KV`（KV）と `COOKIE_ENCRYPTION_KEY`（乱数）が要ります（`AuthEnv` 型）。
## 書き込み前の人の確認

書き込みや投稿のツールでは `confirmWithUser(ctx, 説明文, { question, approve })` を呼びます。最初の呼び出しはクライアント（claude.ai）に確認フォームを出してもらう結果を返し、人が答えるとツールがもう一度呼ばれて `approved` か `rejected` になります。確認フォームを出せないクライアントでは `unsupported` です（どうするかはコネクタが決める）。

ログインを許すかどうかは `UpstreamProvider.isAllowed` で決めます。カンマ区切りの許可リスト（`ALLOWED_USERS` シークレット）と照らす `isInAllowList` を用意してあります。

## ファイル

```
src/
  index.ts              公開する型と関数
  worker.ts             Worker の組み立て（OAuthProvider + MCP ハンドラー）。"@mcp-connectors/auth/worker"
  confirm.ts            書き込み・投稿の前の人の確認（MCP の elicitation）。"@mcp-connectors/auth/confirm"
  handler.ts            /authorize（承認画面）と /callback（上流から戻る所、許可リストの確認）
  token-exchange.ts     claude.ai のトークン寿命を上流に合わせ、更新時に上流も更新する
  upstream.ts           上流プロバイダーの型、コード交換、リフレッシュ、許可リスト
  workers-oauth-utils.ts  公式ひな形のまま（CSRF・state・承認画面）
test/                   vitest（npm test）
```

`worker.ts` は `cloudflare:workers` に依存するので、テストでは `test/stubs/` の代役に差し替えています（`vitest.config.ts`）。
