output "onenote" {
  description = "scripts/sync-onenote.sh が wrangler に渡す値（シークレット以外）"
  value = {
    kv_namespace_id = module.onenote_storage.kv_namespace_id
    mcp_resource    = "https://${var.onenote.hostname}/mcp"
    ms_tenant       = var.onenote.sign_in_audience == "PersonalMicrosoftAccount" ? "consumers" : "common"
    ms_client_id    = module.onenote_ms_app.client_id
    secret_end_date = module.onenote_ms_app.client_secret_end_date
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
