# コネクタごとに「Worker の置き場（KV と Cookie 鍵）」と「上流サービスの OAuth アプリ」を組み合わせる。
# 上流のアプリを Terraform で作れないサービス（Google の OAuth クライアント、Discord のアプリ）は
# 手で作り、id だけを tfvars に入れる。OneNote 以外のコネクタは、tfvars に書いたときだけ作る。

# ---- OneNote ----

module "onenote_storage" {
  source = "./modules/worker-storage"

  account_id  = var.cloudflare_account_id
  worker_name = "onenote-mcp"
}

module "onenote_ms_app" {
  source = "./modules/microsoft-oauth-app"

  display_name     = "OneNote MCP"
  sign_in_audience = var.onenote.sign_in_audience
  redirect_uris = concat(
    ["https://${var.onenote.hostname}/callback"],
    var.onenote.allow_localhost ? ["http://localhost:8788/callback"] : [],
  )
  # onenote/src/microsoft.ts の scope と揃える
  graph_delegated_scopes = ["openid", "profile", "offline_access", "User.Read", "Notes.ReadWrite"]
}

# ---- Google ToDo（Google Tasks） ----
# Google の OAuth クライアント（ウェブ アプリケーション）は API で作れないので手で作る
# （手順は google-tasks/README.md）。クライアントシークレットは state に入れず、
# sync-google-tasks.sh が wrangler secret put で直接聞く。

module "google_tasks_storage" {
  source = "./modules/worker-storage"
  count  = var.google_tasks == null ? 0 : 1

  account_id  = var.cloudflare_account_id
  worker_name = "google-tasks-mcp"
}

# ---- Discord ----
# Discord のアプリ（ログイン用の OAuth と Bot）は Developer Portal で手で作る（公式の Terraform プロバイダーが無い）。
# 手順は discord/README.md。Client Secret と Bot のトークンは state に入れず、
# sync-discord.sh が wrangler secret put で直接聞く。

module "discord_storage" {
  source = "./modules/worker-storage"
  count  = var.discord == null ? 0 : 1

  account_id  = var.cloudflare_account_id
  worker_name = "discord-mcp"
}
