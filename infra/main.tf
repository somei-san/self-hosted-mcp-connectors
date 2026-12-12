# コネクタごとに「Worker の置き場（KV と Cookie 鍵）」と「上流サービスの OAuth アプリ」を組み合わせる。
# Discord を足すときは module "discord_storage" を1つ増やし、Discord 側のアプリは別途用意する
# （Discord の Developer Portal には公式の Terraform プロバイダーが無いため）。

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
