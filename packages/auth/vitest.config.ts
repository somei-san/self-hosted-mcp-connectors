import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
	resolve: {
		alias: {
			"cloudflare:workers": fileURLToPath(new URL("./test/stubs/cloudflare-workers.ts", import.meta.url)),
		},
	},
	test: {
		// 依存ライブラリの中の "cloudflare:workers" にも上の代役を効かせる
		server: { deps: { inline: ["@cloudflare/workers-oauth-provider"] } },
	},
});
