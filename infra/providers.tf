# Cloudflare：環境変数 CLOUDFLARE_API_TOKEN のトークンを使う
#   必要な権限：Account > Workers KV Storage > Edit
provider "cloudflare" {}

# Azure（Microsoft Entra）：`az login` 済みの Azure CLI の資格情報を使う
provider "azuread" {
  tenant_id = var.azure_tenant_id
}
