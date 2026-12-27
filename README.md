# NOVEL 05

iPhone の Safari を主な対象とする、端末内だけで動くノベルゲームプレイヤーです。32 ビット x86 の Windows 作品を、[Boxedwine](https://github.com/danoon2/Boxedwine)（WebAssembly）上の Wine で起動します。吉里吉里の作品は、Wine を使わずにデータを直接動かす「吉里吉里モード（実験）」も試せます。

ゲーム、ファイル名、引数、ログ、セーブは外部へ送信しません。

> **試作版です。** iPhone 実機での動作は、まだ確認していません。手順は [docs/manual-test-ios.md](docs/manual-test-ios.md) にあります。

## 使い方

1. ZIP またはフォルダを選びます。大きな作品は、無圧縮 ZIP64 かフォルダをおすすめします。
2. 起動する EXE を選び、「起動する」を押します。初回は実行環境（約 100 MB）を取得し、端末内に保存します。
3. ゲームなしで確かめるときは、「動作テスト・診断・一時データ」の「ゲームなしで動作テスト」を押します。Wine 付属のメモ帳が開きます。

### 吉里吉里モード（実験）

XP3 のある作品を選ぶと、「実行エンジン」に選択肢が出ます。既定は「互換モード」（Wine）です。

- 起動が速く、初回の取得も約 10 MB で済みます。Wine の実行環境は使いません。
- 独自のプラグイン（DLL）や保護、動画を使う作品は動きません。選んだときの診断で分かるものは、理由を表示します。保護の解除はしません。
- 音が鳴らないときは、「テスト音を鳴らす」で端末の側を、実行中の「音を再開」で中断を確かめられます。

対応する機能、候補の比較、計測値は [docs/krkr.md](docs/krkr.md) にあります。

### スマートフォンでの操作

| ボタン | 動作 |
|---|---|
| （なし） | 画面を直接タップすると、その場所を左クリックします |
| タッチパッド | なぞるとカーソルが動きます。短いタップで左クリック、長押ししてからなぞるとドラッグです |
| 左クリック・右クリック | カーソルの現在位置（直接タップでは最後にタップした位置）に届きます |
| 文字入力 | 端末のキーボードで入力し、「送信」を押すと作品へ届きます。日本語は確定した文字だけを送ります |
| キー | 矢印、決定、Ctrl などの操作ボタンを開閉します |

日本語の入力は、文字入力の通知（`WM_CHAR`）を受け取る作品で使えます。IME の変換中の通知だけを見る作品、DirectInput だけで文字を読む作品には届きません。日本語非対応（ANSI）の作品には、文字コード 932 にない文字を送れません。

### 失敗したとき

「ログを開く」は、ホーム、エラーの表示、実行中、終了後のどこからでも使えます。はじめは必ず「公開用」が選ばれ、作品名、パス、引数、例外の本文は含みません。コピー、`.txt` での保存、対応するブラウザでは共有ができます。自動では送信しません。ログはページを閉じるか、iOS がページを再読み込みすると消えます。

### セーブ

作品が書いたセーブと設定は、この端末のブラウザの中に数秒ごとに自動で残り、次の起動で戻ります。元のファイルは変更しません。外部へも送りません。

- 対象は、作品のフォルダと、Windows のユーザーフォルダ（ドキュメント、AppData など）です。レジストリに書いた設定は残りません。
- サイトのデータを消したとき、長い間開かないときは、ブラウザが消すことがあります。大切なセーブは「セーブの管理」→「セーブを書き出す」で取り出してください。
- プライベートブラウズなどで保存できないときは、起動の前に表示します。

作品が画面の隅に小さく出るときは、「詳しい設定」→「画面の大きさ」を大きくしてください。

| 選び方 | 読み込み方 | 端末の空き容量 |
|---|---|---|
| フォルダ | 必要な範囲だけ | 不要 |
| 無圧縮の ZIP / ZIP64 | 必要な範囲だけ | 不要 |
| 圧縮（Deflate）ZIP | 端末内の一時領域へ展開 | 展開後の大きさ |

必要な環境は iOS / Safari 18.4 以降です。Boxedwine 26R2 が使う WebAssembly の機能と、iPhone でのフォルダ選択が、どちらもこの版から使えます。

iPhone と Safari では、実行方式の既定が「互換（JIT なし）」になります。「高速（JIT）」では、iOS の Safari で青い背景のまま進まないことを確認しています。

### 対象外

64 ビットの EXE、16 ビットの EXE、.NET の作品、暗号化 ZIP、Deflate 以外の圧縮形式、DRM や外部認証が必要な作品。吉里吉里モードには、これとは別の制約があります。

## 開発

必要なものは Node.js 22.2 以降、`curl`、`tar`、32 ビット Windows 用の mingw-w64 です（Ubuntu: `sudo apt-get install -y --no-install-recommends gcc-mingw-w64-i686-win32`、macOS: `brew install mingw-w64`）。文字入力の補助プログラム（`native/novel-input.c`）のビルドに使います。

吉里吉里エンジンのビルドは Linux x86_64 で行い、`cmake`、`ninja`、`git`、`bzip2`、`python3` も使います（Ubuntu: `sudo apt-get install -y cmake ninja-build`）。

```sh
npm run build:krkr   # 吉里吉里エンジンを作成（初回だけ 5〜10 分。取得元とコンパイラは固定）
npm run build        # dist/ を作成（依存物を取得し、SHA-256 を検証）
npm run serve        # http://127.0.0.1:8080/notforme/ で配信
npm test             # 単体テスト（ブラウザ不要）
```

`npm run build` は npm パッケージのインストールなしで動きます。取得した依存物は `.cache/deps/` に置き、使うたびに検証します。

### ブラウザでの受け入れテスト

Ubuntu 24.04 での準備と実行です。

```sh
npm ci

# Chromium
npx playwright install --with-deps chromium
npm run test:chromium

# WebKit（WebKitGTK）
sudo apt-get install -y --no-install-recommends python3-gi gir1.2-webkit-6.0 gir1.2-gtk-4.0 xvfb xauth dbus fonts-noto-cjk
npm run test:webkit

# 10 GiB の試験を、疎ファイルではなく実データで行う（空きディスク約 11 GiB）
NOVEL_DENSE=1 BROWSER=chromium node --test tests/browser/large.test.mjs
```

macOS では、本物の Safari と iOS シミュレータでも確認できます。

```sh
sudo safaridriver --enable
npm run test:safari
SAFARI_PLATFORM=ios-simulator npm run test:safari
```

テスト用の巨大なファイルと検証用 EXE は、毎回その場で生成します。リポジトリには含めません。

| 環境変数 | 用途 |
|---|---|
| `NOVEL_CHROMIUM` | 使用する Chromium の実行ファイル |
| `WEBKIT_PYTHON` | PyGObject が入っている Python（既定は `/usr/bin/python3`） |
| `MINGW_CC` | 使用する C コンパイラ（既定は `i686-w64-mingw32-gcc`） |
| `NOVEL_TEST_TMP` | 巨大なテストデータの置き場所 |

### 公開

`main` へマージすると、`.github/workflows/pages.yml` が GitHub Pages へ公開します。最初に一度だけ、リポジトリの **Settings → Pages → Source** を **GitHub Actions** にしてください。PR ではビルドとテストだけを行い、公開しません。

## 構成

| 場所 | 役割 |
|---|---|
| `app/index.html`, `app/css`, `app/js/main.js` | 画面 |
| `app/js/files` | フォルダの読み取り、パスの検査、EXE の判定、形式と役割の推定 |
| `app/js/archive` | ZIP / ZIP64 の目次、Deflate の展開（Worker） |
| `app/js/storage` | 一時領域、タブ間の排他、Wine 実行環境の保存 |
| `app/js/drive` | 同期の範囲読み込み、キャッシュ、書き込み差分、自己診断 |
| `app/js/launch` | 起動、状態の判定、設定の記憶、ログの記録 |
| `app/js/krkr` | 吉里吉里モードの診断、起動、音声、計測 |
| `app/js/input` | タッチパッド、操作ボタン、文字入力 |
| `app/js/ui` | ログの画面、コピー・保存・共有、表示範囲への追従 |
| `native` | 文字入力を Wine へ渡す補助プログラム |
| `krkr` | 吉里吉里エンジンの取得元、パッチ、追加のソース、動作テストの自作データ |
| `scripts` | ビルド、Boxedwine への変更点、日本語環境の追加データ |
| `tests` | 単体テストと、ブラウザでの受け入れテスト |

設計の理由は [docs/architecture.md](docs/architecture.md)、NOVEL 03 の動作の記録は [docs/novel03-baseline.md](docs/novel03-baseline.md)、検証結果は [docs/test-report.md](docs/test-report.md) にあります。

## ライセンス

配信物に含む第三者のソフトウェアは、ビルドすると `dist/licenses/THIRD_PARTY.txt` に一覧されます。

- Boxedwine 26R2（GPL-2.0-or-later）と、同梱の Wine 11.0 など
- 吉里吉里エンジン（`runtime/krkr/`）。krkrsdl2（MIT）などに、GPL を選んだ KAGParser を組み込んでいるため、全体は GPL-2.0
- zip.js 2.8.11（BSD-3-Clause）
- BIZ UDGothic 1.051（SIL OFL 1.1）
