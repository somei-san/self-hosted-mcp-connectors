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
    # カスタムドメインならそのホスト名（sync-onenote.sh が wrangler.local.jsonc の routes に入れる）
    hostname = string
    # ログインを許す Microsoft アカウントのメールアドレス。Worker の secret ALLOWED_USERS に入る
    allowed_users = list(string)
    # 書き込みを許す OneNote セクションの id（list_sections で分かる）。空なら読み取り専用
    writable_section_ids = optional(list(string), [])
    # "PersonalMicrosoftAccount"（個人用のみ）か "AzureADandPersonalMicrosoftAccount"（組織も可）など。
    # MS_TENANT はここから決まる（個人用のみ = consumers、組織も = common）
    sign_in_audience = optional(string, "PersonalMicrosoftAccount")
    # ローカル開発（wrangler dev）用のリダイレクト URI も登録するか
    allow_localhost = optional(bool, true)
  })
}

variable "google_tasks" {
  description = "Google ToDo（Google Tasks）コネクタの設定。使わないなら書かない（null）"
  type = object({
    # Worker の公開ホスト名。workers.dev なら "google-tasks-mcp.<サブドメイン>.workers.dev"
    hostname = string
    # ログインを許す Google アカウントのメールアドレス。Worker の secret ALLOWED_USERS に入る
    allowed_users = list(string)
    # 手で作った OAuth クライアントの ID（…apps.googleusercontent.com）。シークレットはここに書かない
    google_client_id = string
    # 読み書きを許す ToDo リストの id（list_tasklists で分かる）。空ならすべて
    allowed_tasklist_ids = optional(list(string), [])
  })
  default = null
}

variable "discord" {
  description = "Discord コネクタの設定。使わないなら書かない（null）"
  type = object({
    # Worker の公開ホスト名。workers.dev なら "discord-mcp.<サブドメイン>.workers.dev"
    hostname = string
    # ログインを許す Discord のユーザー ID（またはユーザー名）。Worker の secret ALLOWED_USERS に入る
    allowed_users = list(string)
    # Developer Portal のアプリの Client ID（Application ID）。シークレットとトークンはここに書かない
    discord_client_id = string
    # 読み書きを許すサーバー（guild）の id。そのサーバーの、Bot が見えるテキストチャンネルすべて
    allowed_guild_ids = optional(list(string), [])
    # 読み書きを許すチャンネルの id。サーバーと合わせて空なら、何もできない
    allowed_channel_ids = optional(list(string), [])
  })
  default = null
}
