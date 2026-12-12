# Microsoft Graph を委任権限で呼ぶ Web アプリの登録と、クライアントシークレットの発行。
# 管理者の同意は要らない（ユーザーが初回ログイン時に同意する）。
terraform {
  required_providers {
    azuread = { source = "hashicorp/azuread" }
    time    = { source = "hashicorp/time" }
  }
}

variable "display_name" {
  type = string
}

variable "sign_in_audience" {
  description = "PersonalMicrosoftAccount / AzureADandPersonalMicrosoftAccount / AzureADMultipleOrgs / AzureADMyOrg"
  type        = string
  default     = "PersonalMicrosoftAccount"
}

variable "redirect_uris" {
  type = list(string)
}

variable "graph_delegated_scopes" {
  description = "Microsoft Graph の委任されたアクセス許可（例：Notes.ReadWrite）"
  type        = list(string)
}

variable "secret_rotation_days" {
  description = "この日数が過ぎたあとの apply でシークレットを作り直す"
  type        = number
  default     = 365
}

data "azuread_application_published_app_ids" "well_known" {}

data "azuread_service_principal" "msgraph" {
  client_id = data.azuread_application_published_app_ids.well_known.result["MicrosoftGraph"]
}

resource "azuread_application" "this" {
  display_name     = var.display_name
  sign_in_audience = var.sign_in_audience

  # 個人用アカウントを含む場合は v2 トークンが必須
  api {
    requested_access_token_version = 2
  }

  web {
    redirect_uris = var.redirect_uris
  }

  required_resource_access {
    resource_app_id = data.azuread_application_published_app_ids.well_known.result["MicrosoftGraph"]

    dynamic "resource_access" {
      for_each = var.graph_delegated_scopes
      content {
        id   = data.azuread_service_principal.msgraph.oauth2_permission_scope_ids[resource_access.value]
        type = "Scope"
      }
    }
  }
}

resource "time_rotating" "secret" {
  rotation_days = var.secret_rotation_days
}

resource "azuread_application_password" "this" {
  application_id = azuread_application.this.id
  display_name   = "terraform"
  # 期限はローテーション時期の30日後。期限切れ前に apply すれば新しいシークレットに替わる
  end_date = timeadd(time_rotating.secret.rotation_rfc3339, "720h")

  rotate_when_changed = {
    rotation = time_rotating.secret.id
  }
}

output "client_id" {
  value = azuread_application.this.client_id
}

output "client_secret" {
  value     = azuread_application_password.this.value
  sensitive = true
}

# テスト（infra/tests）で組み立てを確かめるための出力
output "redirect_uris_for_test" {
  value = var.redirect_uris
}

output "graph_scope_ids_for_test" {
  value = [for name in var.graph_delegated_scopes : data.azuread_service_principal.msgraph.oauth2_permission_scope_ids[name]]
}

output "client_secret_end_date" {
  value = azuread_application_password.this.end_date
}
