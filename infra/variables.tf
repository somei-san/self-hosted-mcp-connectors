variable "cloudflare_account_id" {
  description = "Cloudflare のアカウントID（ダッシュボードの Workers & Pages の右側に出ている）"
  type        = string
}

variable "azure_tenant_id" {
  description = "Azure アプリ登録を置くディレクトリ（テナント）のID。個人アカウントなら Azure 無料登録で作られる既定ディレクトリ"
  type        = string
}

variable "onenote" {
  description = "OneNote コネクタの設定"
  type = object({
    # Worker の公開ホスト名。workers.dev なら "onenote-mcp.<サブドメイン>.workers.dev"、
    # カスタムドメインならそのホスト名（wrangler.jsonc の routes にも同じものを書く）
    hostname = string
    # "PersonalMicrosoftAccount"（個人用のみ）か "AzureADandPersonalMicrosoftAccount"（組織も可）など。
    # wrangler.jsonc の MS_TENANT と揃える（個人用のみ = consumers、組織も = common）
    sign_in_audience = optional(string, "PersonalMicrosoftAccount")
    # ローカル開発（wrangler dev）用のリダイレクト URI も登録するか
    allow_localhost = optional(bool, true)
  })
}
