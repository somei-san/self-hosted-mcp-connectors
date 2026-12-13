terraform {
  required_version = ">= 1.6"

  required_providers {
    cloudflare = {
      source  = "cloudflare/cloudflare"
      version = "~> 5.0"
    }
    azuread = {
      source  = "hashicorp/azuread"
      version = "~> 3.0"
    }
    random = {
      source  = "hashicorp/random"
      version = "~> 3.6"
    }
    time = {
      source  = "hashicorp/time"
      version = "~> 0.12"
    }
  }

  # state は既定でこのフォルダのローカルファイル（terraform.tfstate）。
  # 別のPCからも触るなら Cloudflare R2 に置ける（README の「state の置き場」参照）。
  # backend "s3" {
  #   bucket                      = "self-hosted-mcp-connectors-tfstate"
  #   key                         = "infra/terraform.tfstate"
  #   region                      = "auto"
  #   endpoints                   = { s3 = "https://<アカウントID>.r2.cloudflarestorage.com" }
  #   skip_credentials_validation = true
  #   skip_region_validation      = true
  #   skip_requesting_account_id  = true
  #   skip_metadata_api_check     = true
  #   skip_s3_checksum            = true
  #   use_path_style              = true
  # }
}
