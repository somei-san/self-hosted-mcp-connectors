#!/usr/bin/env bash
# terraform apply のあとに実行する。Terraform の出力を google-tasks Worker に反映する：
#   1. google-tasks/wrangler.jsonc（コミットするひな形）をもとに、自分の環境の値を入れた
#      google-tasks/wrangler.local.jsonc（コミットしない）を作る：KV の id・MCP_RESOURCE・
#      ALLOWED_TASKLIST_IDS・カスタムドメイン
#   2. シークレットを一時ファイルに集めて、Worker のデプロイと一緒に登録する（wrangler deploy --secrets-file）
#      GOOGLE_CLIENT_ID / COOKIE_ENCRYPTION_KEY / ALLOWED_USERS は Terraform の出力から。
#      GOOGLE_CLIENT_SECRET は Terraform で扱わないので、ここで入力を求める。登録済みなら空のまま Enter で前の値のまま
#      （環境変数 GOOGLE_CLIENT_SECRET があればそれを使う）
#
# 使い方：infra/ で  ./scripts/sync-google-tasks.sh
#   --secrets-only  デプロイせずシークレットだけ入れ直す（wrangler secret bulk）（ALLOWED_USERS を変えたときなど）
set -euo pipefail

# CLOUDFLARE_API_TOKEN は Terraform 用（KV の権限だけ）。wrangler がそれを拾うと Worker をデプロイできないので、
# wrangler は `npx wrangler login` のログインで動かす。wrangler にもトークンを使いたいときは WRANGLER_API_TOKEN に入れる
if [[ -n "${WRANGLER_API_TOKEN:-}" ]]; then export CLOUDFLARE_API_TOKEN="$WRANGLER_API_TOKEN"; else unset CLOUDFLARE_API_TOKEN; fi

INFRA_DIR="$(cd "$(dirname "$0")/.." && pwd)"
WORKER_DIR="$INFRA_DIR/../google-tasks"
LOCAL_CONFIG="wrangler.local.jsonc"
cd "$INFRA_DIR"
# shellcheck source=lib-secrets.sh
source "$INFRA_DIR/scripts/lib-secrets.sh"

outputs_json="$(terraform output -json google_tasks)"
if [[ "$outputs_json" == "null" ]]; then
	echo "terraform.tfvars に google_tasks がありません（infra/terraform.tfvars.example を参照）" >&2
	exit 1
fi
get() { node -e 'const v=JSON.parse(process.argv[1])[process.argv[2]]; process.stdout.write(v == null ? "" : String(v))' "$outputs_json" "$1"; }

if [[ "${1:-}" != "--secrets-only" ]]; then
	echo "==> $LOCAL_CONFIG を作る"
	KV_ID="$(get kv_namespace_id)" MCP_RESOURCE="$(get mcp_resource)" \
		ALLOWED_TASKLIST_IDS="$(get allowed_tasklists)" CUSTOM_DOMAIN="$(get custom_domain)" \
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
set(/("ALLOWED_TASKLIST_IDS":\s*")[^"]*"/, process.env.ALLOWED_TASKLIST_IDS, "ALLOWED_TASKLIST_IDS");
if (process.env.CUSTOM_DOMAIN) {
	const routes = JSON.stringify([{ pattern: process.env.CUSTOM_DOMAIN, custom_domain: true }]);
	src = src.replace(/("main":\s*"[^"]*",)/, `$1\n  "routes": ${routes},`);
}
const header = "// infra/scripts/sync-google-tasks.sh が wrangler.jsonc から作ったファイル。コミットしない（.gitignore 済み）\n";
fs.writeFileSync(out, header + src);
JS
fi

secrets_init
get google_client_id | secrets_add GOOGLE_CLIENT_ID
terraform output -raw google_tasks_cookie_encryption_key | secrets_add COOKIE_ENCRYPTION_KEY
get allowed_users | secrets_add ALLOWED_USERS
secrets_add_or_ask GOOGLE_CLIENT_SECRET "Google Cloud で作った OAuth クライアントのシークレット"
secrets_deploy "$WORKER_DIR" "$LOCAL_CONFIG" "${1:-}"

echo "Google Cloud の OAuth クライアントに、承認済みのリダイレクト URI として次を登録してください："
echo "  $(get redirect_uri)"
echo "完了：$LOCAL_CONFIG はコミットしないでください（自分の環境の値が入っています）"
