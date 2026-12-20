output "onenote" {
  description = "scripts/sync-onenote.sh が wrangler に渡す値（シークレット以外）"
  value = {
    kv_namespace_id   = module.onenote_storage.kv_namespace_id
    mcp_resource      = "https://${var.onenote.hostname}/mcp"
    ms_tenant         = var.onenote.sign_in_audience == "PersonalMicrosoftAccount" ? "consumers" : "common"
    ms_client_id      = module.onenote_ms_app.client_id
    custom_domain     = endswith(var.onenote.hostname, ".workers.dev") ? null : var.onenote.hostname
    allowed_users     = join(",", var.onenote.allowed_users)
    writable_sections = join(",", var.onenote.writable_section_ids)
    secret_end_date   = module.onenote_ms_app.client_secret_end_date
  }
}

output "onenote_ms_client_secret" {
  value     = module.onenote_ms_app.client_secret
  sensitive = true
}

output "onenote_cookie_encryption_key" {
  value     = module.onenote_storage.cookie_encryption_key
  sensitive = true
}

output "google_tasks" {
  description = "scripts/sync-google-tasks.sh が wrangler に渡す値（シークレット以外）。使わないなら null"
  value = var.google_tasks == null ? null : {
    kv_namespace_id   = module.google_tasks_storage[0].kv_namespace_id
    mcp_resource      = "https://${var.google_tasks.hostname}/mcp"
    redirect_uri      = "https://${var.google_tasks.hostname}/callback"
    google_client_id  = var.google_tasks.google_client_id
    custom_domain     = endswith(var.google_tasks.hostname, ".workers.dev") ? null : var.google_tasks.hostname
    allowed_users     = join(",", var.google_tasks.allowed_users)
    allowed_tasklists = join(",", var.google_tasks.allowed_tasklist_ids)
  }
}

output "google_tasks_cookie_encryption_key" {
  value     = var.google_tasks == null ? null : module.google_tasks_storage[0].cookie_encryption_key
  sensitive = true
}

output "discord" {
  description = "scripts/sync-discord.sh が wrangler に渡す値（シークレット以外）。使わないなら null"
  value = var.discord == null ? null : {
    kv_namespace_id   = module.discord_storage[0].kv_namespace_id
    mcp_resource      = "https://${var.discord.hostname}/mcp"
    redirect_uri      = "https://${var.discord.hostname}/callback"
    discord_client_id = var.discord.discord_client_id
    custom_domain     = endswith(var.discord.hostname, ".workers.dev") ? null : var.discord.hostname
    allowed_users     = join(",", var.discord.allowed_users)
    allowed_guilds    = join(",", var.discord.allowed_guild_ids)
    allowed_channels  = join(",", var.discord.allowed_channel_ids)
    # Bot をサーバーに招く URL（チャンネルを見る・メッセージを送信・スレッドで送信・メッセージ履歴を読む）
    bot_invite_url = "https://discord.com/oauth2/authorize?client_id=${var.discord.discord_client_id}&scope=bot&permissions=274878139392"
  }
}

output "discord_cookie_encryption_key" {
  value     = var.discord == null ? null : module.discord_storage[0].cookie_encryption_key
  sensitive = true
}
