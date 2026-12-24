import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
	resolve: {
		alias: {
			// Node で動くテストでは cloudflare:workers を共有パッケージの代役に差し替える
			"cloudflare:workers": fileURLToPath(
				new URL("../packages/auth/test/stubs/cloudflare-workers.ts", import.meta.url).href,
			),
		},
	},
	test: {
		server: { deps: { inline: ["@cloudflare/workers-oauth-provider"] } },
	},
});
