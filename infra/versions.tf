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
  # Cloudflare R2 に置くときは backend_override.tf.example を backend_override.tf にコピーして使う
  # （アカウントIDが入るのでコミットしない。README の「state の置き場」参照）。
}
