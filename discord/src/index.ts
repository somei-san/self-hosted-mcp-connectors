import { env } from "cloudflare:workers";
import { createConnectorWorker } from "@mcp-connectors/auth/worker";
import { McpServer } from "@modelcontextprotocol/server";
import resvgWasm from "@resvg/resvg-wasm/index_bg.wasm";
import { discord } from "./discord";
import { createSvgRenderer } from "./svg";
import { handleUpload } from "./uploads";
import { registerDiscordTools } from "./tools";

const renderSvg = createSvgRenderer(() => resvgWasm);

const worker = createConnectorWorker<Env>({
	provider: discord,
	// MCPクライアントの接続先URL。発行するトークンはこれに結び付く
	resource: env.MCP_RESOURCE,
	createServer: (props) => {
		const server = new McpServer({ name: "discord-mcp", version: "0.4.0" });
		registerDiscordTools(server, props, env, { renderSvg });
		return server;
	},
	authHandler: {
		notAllowedHint: "使う場合は Worker のシークレット ALLOWED_USERS にこの Discord のユーザー ID かユーザー名を足してください。",
	},
});

export default {
	fetch(request: Request, bindings: Env, ctx: ExecutionContext) {
		// 使い切りのアップロード URL（create_upload_url が発行する）。id が鍵になるので、ログインは要らない
		const m = /^\/upload\/([^/]+)$/.exec(new URL(request.url).pathname);
		if (m) return handleUpload(request, bindings.OAUTH_KV, m[1]);
		return worker.fetch(request, bindings, ctx);
	},
} satisfies ExportedHandler<Env>;
