#!/usr/bin/env bash
# terraform apply のあとに実行する。Terraform の出力を onenote Worker に反映する：
#   1. onenote/wrangler.jsonc（コミットするひな形）をもとに、自分の環境の値を入れた
#      onenote/wrangler.local.jsonc（コミットしない）を作る：KV の id・MCP_RESOURCE・MS_TENANT・
#      WRITABLE_SECTION_IDS・カスタムドメイン
#   2. Worker をデプロイする（初回はシークレット登録先の Worker が必要なため）
#   3. MS_CLIENT_ID / MS_CLIENT_SECRET / COOKIE_ENCRYPTION_KEY / ALLOWED_USERS を wrangler secret に登録する
#
# 使い方：infra/ で  ./scripts/sync-onenote.sh
#   --secrets-only  1・2を飛ばしてシークレットだけ入れ直す（ローテーション後や ALLOWED_USERS を変えたとき）
set -euo pipefail

# CLOUDFLARE_API_TOKEN は Terraform 用（KV の権限だけ）。wrangler がそれを拾うと Worker をデプロイできないので、
# wrangler は `npx wrangler login` のログインで動かす。wrangler にもトークンを使いたいときは WRANGLER_API_TOKEN に入れる
if [[ -n "${WRANGLER_API_TOKEN:-}" ]]; then export CLOUDFLARE_API_TOKEN="$WRANGLER_API_TOKEN"; else unset CLOUDFLARE_API_TOKEN; fi

INFRA_DIR="$(cd "$(dirname "$0")/.." && pwd)"
WORKER_DIR="$INFRA_DIR/../onenote"
LOCAL_CONFIG="wrangler.local.jsonc"
cd "$INFRA_DIR"

outputs_json="$(terraform output -json onenote)"
get() { node -e 'const v=JSON.parse(process.argv[1])[process.argv[2]]; process.stdout.write(v == null ? "" : String(v))' "$outputs_json" "$1"; }

if [[ "${1:-}" != "--secrets-only" ]]; then
	echo "==> $LOCAL_CONFIG を作る"
	KV_ID="$(get kv_namespace_id)" MCP_RESOURCE="$(get mcp_resource)" MS_TENANT="$(get ms_tenant)" \
		WRITABLE_SECTION_IDS="$(get writable_sections)" CUSTOM_DOMAIN="$(get custom_domain)" \
		node - "$WORKER_DIR/wrangler.jsonc" "$WORKER_DIR/$LOCAL_CONFIG" <<'JS'
const fs = require("fs");
const [, , template, out] = process.argv;
let src = fs.readFileSync(template, "utf8");
const set = (re, value, label) => {
	if (!re.test(src)) throw new Error(`${label} が wrangler.jsonc に見つからない`);
	src = src.replace(re, (_m, head) => `${head}${value}"`);
};
// コメントを残したいので JSON として読み書きせず、該当行だけ置き換える
set(/("binding":\s*"OAUTH_KV",\s*"id":\s*")[^"]*"/, process.env.KV_ID, "OAUTH_KV の id");
set(/("MCP_RESOURCE":\s*")[^"]*"/, process.env.MCP_RESOURCE, "MCP_RESOURCE");
set(/("MS_TENANT":\s*")[^"]*"/, process.env.MS_TENANT, "MS_TENANT");
set(/("WRITABLE_SECTION_IDS":\s*")[^"]*"/, process.env.WRITABLE_SECTION_IDS, "WRITABLE_SECTION_IDS");
if (process.env.CUSTOM_DOMAIN) {
	// 自分のドメインで公開する。ドメインの割り当ては wrangler deploy が行う
	const routes = JSON.stringify([{ pattern: process.env.CUSTOM_DOMAIN, custom_domain: true }]);
	src = src.replace(/("main":\s*"[^"]*",)/, `$1\n  "routes": ${routes},`);
}
const header = "// infra/scripts/sync-onenote.sh が wrangler.jsonc から作ったファイル。コミットしない（.gitignore 済み）\n";
fs.writeFileSync(out, header + src);
JS

	echo "==> デプロイ"
	(cd "$WORKER_DIR" && npx wrangler deploy -c "$LOCAL_CONFIG")
fi

echo "==> シークレットを登録"
put_secret() {
	# 値はパイプで渡し、画面やシェル履歴に出さない
	(cd "$WORKER_DIR" && npx wrangler secret put "$1" -c "$LOCAL_CONFIG")
}
get ms_client_id | put_secret MS_CLIENT_ID
terraform output -raw onenote_ms_client_secret | put_secret MS_CLIENT_SECRET
terraform output -raw onenote_cookie_encryption_key | put_secret COOKIE_ENCRYPTION_KEY
get allowed_users | put_secret ALLOWED_USERS

echo "完了：$LOCAL_CONFIG はコミットしないでください（自分の環境の値が入っています）"
