# 実環境に触らずに組み立てを確かめるテスト（モックのプロバイダーで apply まで模擬する）
#   cd infra && terraform init -backend=false && terraform test

mock_provider "cloudflare" {}
mock_provider "random" {}
mock_provider "time" {
  mock_resource "time_rotating" {
    defaults = {
      rotation_rfc3339 = "2027-12-12T00:00:00Z"
    }
  }
}

mock_provider "azuread" {
  mock_resource "azuread_application" {
    defaults = {
      id = "/applications/11111111-1111-1111-1111-111111111111"
    }
  }
  mock_data "azuread_application_published_app_ids" {
    defaults = {
      result = { MicrosoftGraph = "00000003-0000-0000-c000-000000000000" }
    }
  }
  mock_data "azuread_service_principal" {
    defaults = {
      oauth2_permission_scope_ids = {
        "openid"          = "37f7f235-527c-4136-accd-4a02d197296e"
        "profile"         = "14dad69e-099b-42c9-810b-d002981feec1"
        "offline_access"  = "7427e0e9-2fba-42fe-b0c0-848c9e6a8182" # gitleaks:allow（Graph の公開された権限ID）
        "User.Read"       = "e1fe6dd8-ba31-4d61-89e7-88639da4683d"
        "Notes.ReadWrite" = "615e26af-c38a-4150-ae3e-c3b0d4cb1d6a"
      }
    }
  }
}

variables {
  cloudflare_account_id = "0123456789abcdef0123456789abcdef"
  azure_tenant_id       = "00000000-0000-0000-0000-000000000000"
  onenote = {
    hostname      = "onenote-mcp.example.workers.dev"
    allowed_users = ["Alice@example.com", "bob@example.com"]
  }
}

run "onenote_defaults" {
  command = apply

  assert {
    condition     = output.onenote.allowed_users == "Alice@example.com,bob@example.com"
    error_message = "ALLOWED_USERS がカンマ区切りにならない"
  }

  assert {
    condition     = output.onenote.writable_sections == ""
    error_message = "既定は読み取り専用（書き込み先なし）"
  }

  assert {
    condition     = output.onenote.custom_domain == null
    error_message = "workers.dev なのにカスタムドメイン扱いになっている"
  }

  assert {
    condition     = module.onenote_storage.kv_namespace_id != null
    error_message = "KV が作られない"
  }

  assert {
    condition = toset(module.onenote_ms_app.redirect_uris_for_test) == toset([
      "https://onenote-mcp.example.workers.dev/callback",
      "http://localhost:8788/callback",
    ])
    error_message = "リダイレクト URI が想定と違う"
  }

  assert {
    condition     = output.onenote.mcp_resource == "https://onenote-mcp.example.workers.dev/mcp"
    error_message = "MCP_RESOURCE が想定と違う"
  }

  assert {
    condition     = output.onenote.ms_tenant == "consumers"
    error_message = "個人用のみなら MS_TENANT は consumers"
  }

  assert {
    condition     = length(module.onenote_ms_app.graph_scope_ids_for_test) == 5
    error_message = "Graph の権限が5つ付かない"
  }
}

run "organization_accounts_without_localhost" {
  command = apply

  variables {
    onenote = {
      hostname         = "mcp.example.com"
      allowed_users    = ["alice@example.com"]
      sign_in_audience = "AzureADandPersonalMicrosoftAccount"
      allow_localhost  = false
    }
  }

  assert {
    condition     = output.onenote.ms_tenant == "common"
    error_message = "組織も許すなら MS_TENANT は common"
  }

  assert {
    condition     = toset(module.onenote_ms_app.redirect_uris_for_test) == toset(["https://mcp.example.com/callback"])
    error_message = "localhost を外せていない"
  }

  assert {
    condition     = output.onenote.custom_domain == "mcp.example.com"
    error_message = "自分のドメインがカスタムドメインとして渡らない"
  }
}

run "google_tasks_is_optional" {
  command = apply

  assert {
    condition     = output.google_tasks == null && length(module.google_tasks_storage) == 0
    error_message = "google_tasks を書かなければ何も作らない"
  }
}

run "google_tasks" {
  command = apply

  variables {
    google_tasks = {
      hostname             = "google-tasks-mcp.example.workers.dev"
      allowed_users        = ["me@gmail.com"]
      google_client_id     = "123-abc.apps.googleusercontent.com"
      allowed_tasklist_ids = ["L1", "L2"]
    }
  }

  assert {
    condition     = output.google_tasks.mcp_resource == "https://google-tasks-mcp.example.workers.dev/mcp"
    error_message = "MCP_RESOURCE が想定と違う"
  }

  assert {
    condition     = output.google_tasks.redirect_uri == "https://google-tasks-mcp.example.workers.dev/callback"
    error_message = "Google に登録するリダイレクト URI が想定と違う"
  }

  assert {
    condition     = output.google_tasks.allowed_tasklists == "L1,L2"
    error_message = "ALLOWED_TASKLIST_IDS がカンマ区切りにならない"
  }

  assert {
    condition     = output.google_tasks.custom_domain == null
    error_message = "workers.dev なのにカスタムドメイン扱いになっている"
  }

  assert {
    condition     = length(module.google_tasks_storage) == 1
    error_message = "KV が作られない"
  }
}

run "discord_is_optional" {
  command = apply

  assert {
    condition     = output.discord == null && length(module.discord_storage) == 0
    error_message = "discord を書かなければ何も作らない"
  }
}

run "discord" {
  command = apply

  variables {
    discord = {
      hostname            = "mcp-discord.example.com"
      allowed_users       = ["111", "222"]
      discord_client_id   = "999"
      allowed_channel_ids = ["C1"]
    }
  }

  assert {
    condition     = output.discord.allowed_users == "111,222" && output.discord.allowed_channels == "C1" && output.discord.allowed_guilds == ""
    error_message = "許可リストがカンマ区切りにならない"
  }

  assert {
    condition     = output.discord.custom_domain == "mcp-discord.example.com"
    error_message = "自分のドメインがカスタムドメインとして渡らない"
  }

  assert {
    condition     = output.discord.bot_invite_url == "https://discord.com/oauth2/authorize?client_id=999&scope=bot&permissions=274878139392"
    error_message = "Bot の招待 URL が想定と違う"
  }

  assert {
    condition     = length(module.discord_storage) == 1
    error_message = "KV が作られない"
  }
}
