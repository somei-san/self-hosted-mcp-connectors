# しくみと認証の扱い

このコネクタを使う人が「自分の Microsoft アカウントや OneNote がどう扱われるか」を確かめられるように、構成と認証の流れをまとめます。
ほかのコネクタ（Google Tasks など）も同じ形で、上流が Microsoft Graph から各サービスに変わるだけです（各コネクタの README に簡単な図があります）。Discord だけは、ログインは本人確認のためだけに使い、メッセージの読み書きは Bot のトークンで行います（[discord/README.md](../discord/README.md#しくみ)）。
書いてある内容は `packages/auth/src/`（全コネクタ共通の認証）と `onenote/src/` の実装と、使っているライブラリ [workers-oauth-provider](https://github.com/cloudflare/workers-oauth-provider)（v1.4 系）の動きに合わせています。

## 全体の構成

```mermaid
flowchart LR
    subgraph Claude["claude.ai（Web・スマホ）"]
        C["MCP クライアント<br/>持つのはこの Worker が発行したトークンだけ"]
    end

    subgraph CF["Cloudflare（自分のアカウント）"]
        W["Worker（onenote-mcp）<br/>workers-oauth-provider<br/>+ MCP サーバー"]
        KV[("KV: OAUTH_KV<br/>グラント・トークンのハッシュ<br/>暗号化した Microsoft トークン")]
        S[["Workers Secrets<br/>MS_CLIENT_SECRET など"]]
    end

    subgraph MS["Microsoft"]
        L["Microsoft ログイン<br/>login.microsoftonline.com"]
        G["Microsoft Graph<br/>graph.microsoft.com"]
        O[("OneNote")]
    end

    C -- "/mcp（Bearer: 発行トークン）" --> W
    W <--> KV
    S -. 実行時に読む .-> W
    W -- "認可コード・リフレッシュの交換" --> L
    W -- "Bearer: Microsoft のアクセストークン" --> G
    G --> O
```

この Worker は2つの役割を持ちます。

- claude.ai に対しては **OAuth サーバー**：自分でトークンを発行し、`/mcp` へのアクセスをそのトークンで確かめます。
- Microsoft に対しては **OAuth クライアント**：Azure に登録したアプリとして、委任された権限（`Notes.ReadWrite` など）で Graph を呼びます。

claude.ai が Microsoft のトークンを直接持つことはありません。

## 初回ログインの流れ

```mermaid
sequenceDiagram
    autonumber
    actor U as 本人（ブラウザ）
    participant C as claude.ai
    participant W as Worker
    participant KV as KV
    participant MS as Microsoft ログイン
    participant G as Graph

    C->>W: /register（動的クライアント登録）
    C->>U: /authorize を開く（PKCE 付き）
    U->>W: GET /authorize
    W-->>U: 承認画面（どのクライアントに許可するかを表示）
    U->>W: 「許可」（CSRF トークンを照合）
    W->>KV: state を保存（10分で消える、1回限り）
    W-->>U: Microsoft へリダイレクト（state のハッシュを Cookie に結び付け）
    U->>MS: Microsoft にサインイン・同意<br/>（パスワードは Microsoft の画面にだけ入力）
    MS-->>U: /callback?code=…&state=…
    U->>W: GET /callback
    W->>KV: state を照合して削除（Cookie とも照合）
    W->>MS: 認可コードをトークンに交換（クライアントシークレット使用）
    W->>G: GET /me でアカウントを確認
    alt ALLOWED_USERS に無いアカウント
        W-->>U: 403（ここで終わり。何も保存しない）
    else 許可されたアカウント
        W->>KV: グラントを保存（Microsoft トークンは暗号化）
        W-->>C: 認可コード → トークン発行（アクセス + リフレッシュ）
    end
```

- 一度許可したクライアントは、署名付き Cookie（`__Host-APPROVED_CLIENTS`、30日）で覚え、次からは承認画面を飛ばします。Microsoft のログインは毎回通ります。
- ログインを許すかどうかは `ALLOWED_USERS`（Worker のシークレット）にあるメールアドレスか Microsoft のユーザーIDで決めます。空なら誰もログインできません。
- Worker は Microsoft のパスワードを見ることも保存することもありません。

## ツールを使うとき・トークンの更新

```mermaid
sequenceDiagram
    autonumber
    participant C as claude.ai
    participant W as Worker
    participant KV as KV
    participant MS as Microsoft
    participant G as Graph

    C->>W: /mcp（Bearer: 発行したアクセストークン）
    W->>KV: トークンの SHA-256 で検索
    W->>W: トークンから鍵を取り出し、Microsoft トークンを復号
    W->>G: OneNote API を呼ぶ
    G-->>C: 結果

    Note over C,W: 発行トークンは Microsoft のアクセストークンより5分早く切れるようにしてある
    C->>W: /token（リフレッシュトークン）
    W->>MS: Microsoft のリフレッシュトークンで更新
    alt Microsoft が拒否（同意の取り消しなど）
        W->>KV: グラントを取り消す
        W-->>C: invalid_grant（再ログインが必要）
    else 成功
        W->>KV: 新しい Microsoft トークンを暗号化して保存
        W-->>C: 新しいアクセス・リフレッシュトークン
    end
```

## 認証情報の置き場

| もの | どこにあるか | 守り方 |
| --- | --- | --- |
| Microsoft のパスワード | Microsoft だけ | Worker も claude.ai も触れない |
| Azure アプリのクライアントシークレット（`MS_CLIENT_SECRET`） | Workers Secrets（と、Terraform を使う場合は手元の state） | コードやリポジトリには入らない。Terraform で365日ごとに作り直す |
| Cookie 用の鍵（`COOKIE_ENCRYPTION_KEY`） | Workers Secrets（同上） | 承認済みクライアント Cookie と、書き込みの確認トークンの署名に使う |
| 許可するアカウント（`ALLOWED_USERS`） | Workers Secrets | 個人のメールアドレスなので、リポジトリには入れない |
| Microsoft のアクセス・リフレッシュトークン | KV（グラントやトークンのデータの中） | AES-GCM で暗号化。その鍵は、claude.ai に渡したトークンを使ってラップされている。KV の中身だけでは復号できない |
| claude.ai に発行したトークン | claude.ai 側だけ | KV には SHA-256 のハッシュしか置かない |
| 発行トークンの有効期限 | — | アクセス：Microsoft のアクセストークンの残り − 5分（おおむね1時間弱）。リフレッシュ：30日（ライブラリの既定。使うたびに入れ替わる） |
| ログイン途中の state | KV（10分）と Cookie（ハッシュ） | 1回限り。KV と Cookie の両方が合わないと先へ進まない |

補足：

- KV の中身が漏れても、claude.ai が持っているトークンが無ければ Microsoft のトークンは取り出せません。逆に、claude.ai のトークンが漏れた場合は、そのトークンが有効な間は OneNote を読み書きできてしまうので、下の「取り消し」を行ってください。
- Graph への権限は `openid`・`profile`・`offline_access`・`User.Read`・`Notes.ReadWrite` だけです。メールや OneDrive のファイルには触れません。

## 取り消し（失効）の方法

状況に合わせて選びます。上から順に強くなります。

1. **claude.ai でコネクタを外す**：claude.ai 側のトークンが捨てられます。Worker 側のグラントは、リフレッシュトークンの期限（30日）まで KV に残ります。
2. **Microsoft 側で同意を取り消す**：個人用アカウントなら [アカウントのアプリとサービス](https://account.live.com/consent/Manage) から、このアプリの許可を外します。次の更新で Microsoft がリフレッシュを拒否し、Worker はそのグラントを取り消します。今使われているアクセストークンは、最長で1時間ほど有効なまま残ります。
3. **Worker 側のグラントを消す**：KV の `grant:` と `token:` で始まるキーを消すと、発行済みトークンはすぐ使えなくなります。

   ```sh
   cd onenote
   npx wrangler kv key list --binding OAUTH_KV --remote -c wrangler.local.jsonc --prefix "grant:"
   npx wrangler kv key delete --binding OAUTH_KV --remote -c wrangler.local.jsonc "grant:<ユーザーID>:<グラントID>"
   # token:<ユーザーID>:<グラントID>:… も同様に消す
   ```

4. **全部止める**：Azure のアプリ登録でクライアントシークレットを消す（または Terraform で作り直す）と、Worker は Microsoft のトークンを新しく取れなくなります。Worker 自体を消せば、入口もなくなります。

注意：`ALLOWED_USERS` からアドレスを外しても、効くのは **次のログインから** です。すでに発行したトークンは、上の 2〜4 のどれかで止めてください。

## 書き込みの安全策

書き込み（`preview_page_update` → `apply_page_update`）には、次の決まりがあります。くわしくは [onenote/README.md](../onenote/README.md#書き込みの決まり)。

- **書ける場所を限定**：書き込み許可リスト（ノートブック単位＋除外セクション、またはセクション単位）にあるページだけ。許可リストは KV に置き、claude.ai から `set_write_access` で切り替える。許可を広げるには確認フォームで本人の同意が要る。初期値は `WRITABLE_SECTION_IDS`。
- **プレビューと確認トークン**：書く前に必ず変更前後を見せ、そのとき出す確認トークン（HMAC 署名、15分有効）が無いと書きません。トークンは変更内容とページの最終更新日時に結び付いているので、プレビュー後に中身を変えたり、ページが他で更新されたりすると断ります。
- **人の確認**：確認トークンはモデルが持つので、それだけでは「人が同意した」ことにはなりません。反映の直前にサーバーが claude.ai に確認フォーム（MCP の elicitation）を出してもらい、本人が「書き込む」を選んだときだけ書きます。確認フォームを出せないクライアントからは書きません（Worker の変数 `WRITE_CONFIRMATION` を `token` にすると確認トークンだけで書けます）。
- **削除しない**：できるのは追記・挿入と、要素1つの置き換え、タイトルの設定だけ。Graph に移動の操作は無く、移動は削除を伴うので扱いません。中身が空になる置き換えも削除とみなして断ります。
- **表・画像は扱わない**：表や画像、スクリプトなどを含むHTMLは書き込みません（Graph は表のセル単位の更新ができず、個人用アカウントで表が崩れる報告があるため）。
- 1回に送れる変更は20件までです。

## 公開しているもの・していないもの

- 公開：コード、Terraform、ひな形の `wrangler.jsonc`、この文書。
- 公開しない：シークレット、許可するメールアドレス、KV の id、自分のドメイン、書き込み先のセクション id、Terraform の state とその置き場（R2 のアカウントID）。どれもコミットしないファイルか Workers Secrets に入ります（[infra/README.md](../infra/README.md#自分の環境の値をコミットしない)）。

問題を見つけた場合は [SECURITY.md](../SECURITY.md) の方法で知らせてください。
