#!/usr/bin/env bash
# terraform apply のあとに実行する。Terraform の出力を onenote Worker に反映する：
#   1. wrangler.jsonc の KV の id・MCP_RESOURCE・MS_TENANT を書き換える（コミットしてよい値）
#   2. Worker をデプロイする（初回はシークレット登録先の Worker が必要なため）
#   3. MS_CLIENT_ID / MS_CLIENT_SECRET / COOKIE_ENCRYPTION_KEY を wrangler secret に登録する
#
# 使い方：infra/ で  ./scripts/sync-onenote.sh
#   --secrets-only  1・2を飛ばしてシークレットだけ入れ直す（シークレットのローテーション後など）
set -euo pipefail

INFRA_DIR="$(cd "$(dirname "$0")/.." && pwd)"
WORKER_DIR="$INFRA_DIR/../onenote"
cd "$INFRA_DIR"

outputs_json="$(terraform output -json onenote)"
get() { node -e 'const o=JSON.parse(process.argv[1]); process.stdout.write(String(o[process.argv[2]]))' "$outputs_json" "$1"; }

if [[ "${1:-}" != "--secrets-only" ]]; then
	echo "==> wrangler.jsonc を更新"
	KV_ID="$(get kv_namespace_id)" MCP_RESOURCE="$(get mcp_resource)" MS_TENANT="$(get ms_tenant)" \
		node - "$WORKER_DIR/wrangler.jsonc" <<'JS'
const fs = require("fs");
const file = process.argv[2];
let src = fs.readFileSync(file, "utf8");
const set = (re, value, label) => {
	if (!re.test(src)) throw new Error(`${label} が wrangler.jsonc に見つからない`);
	src = src.replace(re, (_m, head) => `${head}${value}"`);
};
// コメントを残したいので JSON として読み書きせず、該当行だけ置き換える
set(/("binding":\s*"OAUTH_KV",\s*"id":\s*")[^"]*"/, process.env.KV_ID, "OAUTH_KV の id");
set(/("MCP_RESOURCE":\s*")[^"]*"/, process.env.MCP_RESOURCE, "MCP_RESOURCE");
set(/("MS_TENANT":\s*")[^"]*"/, process.env.MS_TENANT, "MS_TENANT");
fs.writeFileSync(file, src);
JS
	git -C "$WORKER_DIR" --no-pager diff --stat -- wrangler.jsonc || true

	echo "==> デプロイ"
	(cd "$WORKER_DIR" && npx wrangler deploy)
fi

echo "==> シークレットを登録"
put_secret() {
	# 値はパイプで渡し、画面やシェル履歴に出さない
	(cd "$WORKER_DIR" && npx wrangler secret put "$1")
}
get ms_client_id | put_secret MS_CLIENT_ID
terraform output -raw onenote_ms_client_secret | put_secret MS_CLIENT_SECRET
terraform output -raw onenote_cookie_encryption_key | put_secret COOKIE_ENCRYPTION_KEY

echo "完了：wrangler.jsonc の変更はコミットしてください（シークレットは含まれません）"
