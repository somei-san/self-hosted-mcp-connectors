# workers-oauth-provider を使う Worker に共通の置き場：
#   - OAUTH_KV：claude.ai とのOAuthの状態（クライアント登録・トークン）を入れる KV
#   - COOKIE_ENCRYPTION_KEY：承認画面の Cookie を署名する乱数
terraform {
  required_providers {
    cloudflare = { source = "cloudflare/cloudflare" }
    random     = { source = "hashicorp/random" }
  }
}

variable "account_id" {
  type = string
}

variable "worker_name" {
  description = "Worker の名前（wrangler.jsonc の name）。KV の名前に使う"
  type        = string
}

resource "cloudflare_workers_kv_namespace" "oauth" {
  account_id = var.account_id
  title      = "${var.worker_name}-OAUTH_KV"
}

resource "random_bytes" "cookie_key" {
  length = 32
}

output "kv_namespace_id" {
  value = cloudflare_workers_kv_namespace.oauth.id
}

output "cookie_encryption_key" {
  value     = random_bytes.cookie_key.hex
  sensitive = true
}
