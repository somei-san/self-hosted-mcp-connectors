# shellcheck shell=bash
# 同期スクリプト共通：Worker のシークレットを一時ファイル（JSON、自分だけ読める）に集め、
# デプロイと一緒に渡す。新しい Worker は存在する前に `wrangler secret put` できず、
# wrangler.jsonc の secrets.required が足りないとデプロイ自体が断られるため。
# 一時ファイルはスクリプトの終了時に必ず消す。

secrets_init() {
	SECRETS_FILE="$(mktemp "${TMPDIR:-/tmp}/wrangler-secrets.XXXXXX")"
	chmod 600 "$SECRETS_FILE"
	trap 'rm -f "$SECRETS_FILE"' EXIT
	printf '{}' >"$SECRETS_FILE"
}

# 標準入力の値を $1 の名前で加える（値は画面やシェル履歴に出さない）
secrets_add() {
	node -e '
const fs = require("fs");
const [file, name] = process.argv.slice(1);
const value = fs.readFileSync(0, "utf8");
const secrets = JSON.parse(fs.readFileSync(file, "utf8"));
secrets[name] = value;
fs.writeFileSync(file, JSON.stringify(secrets));
' "$SECRETS_FILE" "$1"
}

# 環境変数 $1 があればその値を、無ければ入力を求める（$2 は説明）。
# 空のまま Enter なら加えない＝登録済みの値をそのまま使う（--secrets-file も secret bulk も追加・上書きだけで、消さない）
secrets_add_or_ask() {
	if [[ -n "${!1:-}" ]]; then
		printf '%s' "${!1}" | secrets_add "$1"
		return 0
	fi
	local value
	read -rsp "$1（$2）を入力してください。登録済みなら空のまま Enter：" value
	echo
	if [[ -n "$value" ]]; then printf '%s' "$value" | secrets_add "$1"; fi
	return 0
}

# $1 = Worker のフォルダ、$2 = wrangler の設定ファイル、$3 = "--secrets-only" ならデプロイせずシークレットだけ
secrets_deploy() {
	if [[ "${3:-}" == "--secrets-only" ]]; then
		echo "==> シークレットを登録"
		(cd "$1" && npx wrangler secret bulk "$SECRETS_FILE" -c "$2")
	else
		echo "==> デプロイ（シークレットも一緒に登録）"
		(cd "$1" && npx wrangler deploy -c "$2" --secrets-file "$SECRETS_FILE")
	fi
}
