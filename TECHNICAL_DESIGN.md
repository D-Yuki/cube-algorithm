# 技術設計書（STEP 3-9 技術構成の確定）

状態: **ユーザー承認済み**（STEP 3-9完了。第8章の追加確定事項を含む）。仕様の正は SPECIFICATION.md。本書は技術検証（STEP 3-1〜3-8）の結果と、STEP 4以降の実装方針を定める。本書と仕様書が矛盾する場合は仕様書を優先し、ユーザーに確認する。

用語: 「検証済み」= 検証ページ（`verification/cubing-basic-view`）の自動検証またはAndroid実機確認で確認済み。「未検証・未実装」は検証済みと区別して第7章に集約する。

## 1. 検証結果の整理

### 1.1 STEP 3-1〜3-8

| STEP | 内容 | 結果 |
| --- | --- | --- |
| 3-1 | cubing.js `TwistyPlayer` による基本3D表示 | 確認済み（ユーザー承認済み） |
| 3-2 | 初期方向 `experimentalSetupAlg: "x y2"`（U緑・D青・F白・B黄・R橙・L赤） | 確認済み |
| 3-3 | 18記号×修飾子4種=72種の層・方向、小文字=2層、空白なし・改行・不正記号の解析 | 自動検証合格。仕様文法は自前パーサーで判定。R'2 aliasはR2'へ統一 |
| 3-4 | 再生・一時停止・リセット・1手進む/戻る・速度5段階・繰り返し・逆手順・強調と手数の同期・連打 | 自動検証合格 |
| 3-5 | 初期状態の自動生成（開始方法A/B） | 自動検証合格 |
| 3-6 | 初期状態のコマンド指定（開始方法C） | 自動検証合格 |
| 3-7 | 54マス色指定（開始方法D）・妥当性検証・ソルバー | 自動検証合格・ユーザー承認済み |
| 3-8 | Q67〜Q75の反映、スマホ向け表示、Android実機確認 | 自動検証合格。**ユーザーによるAndroid実機確認 27/27項目合格** |

### 1.2 自動検証の件数（最新の実行結果。URL http://127.0.0.1:5173/ 経由、`node scripts/run-verification.mjs all`）

| スイート | 件数 | 備考 |
| --- | --- | --- |
| step33（STEP 3-3） | 132 | 54＋18＋18＋4＋33＋5 の6項目の合計 |
| step34（STEP 3-4） | 157/157 | |
| step35（STEP 3-5） | 208/208 | |
| step36（STEP 3-6） | 197/197 | |
| step37（STEP 3-7） | 638/638 | |
| step38（STEP 3-8） | 76/76 | |
| 合計 | 1,408 | step33を含む。step33を除くと1,276 |

- **過去報告との差異**: STEP 3-8準備の報告で「合計1,330項目」と書いたのは**誤り**。正しくはstep33を除いて1,276、含めて1,408。各スイートの合格数自体は報告どおり。
- step38は初回実行時75/76だった（テスト内のソルバー時間記録が先行検証の記録を含んでいたため）。テストを修正後76/76。
- step33は件数の表示形式が他と異なる（項目別の内訳表示）。
- ブラウザーのコンソール/ページエラー: なし。`vite build`: 成功（500kB超のチャンク警告あり。第6章）。
- 旧仕様のテスト変更（理由付き）: 全角空白・曲線アポストロフィは旧テストでは「不正（未確定仕様）」だったが、Q74/Q75確定により有効へ変更（verify.js、initcmd-verify.js にコメントで理由を記載）。

### 1.3 実測値

- ソルバー処理時間（PC・ヘッドレスEdge）: 初回 約170〜224ms、2回目以降は数ms〜数十ms（計測用ランダム状態を含む自動検証での表示例）。
- Androidの処理時間・アニメーション性能の**数値は計測していない**。ユーザーの実機確認は合否（27/27）のみで、数値は記録なし。推測値は記載しない。

## 2. 採用する技術構成

### 2.1 検証済み

| 技術 | 採用方針 | 根拠 |
| --- | --- | --- |
| HTML/CSS/JavaScript（ES modules） | 採用。フレームワークなし、機能別にモジュール分割 | 検証ページ全体がこの構成。copilot-instructions.md の方針 |
| Vite 8.4.6 | 開発サーバーとビルドに採用 | `vite build` 成功。LAN公開は `--host` で動作 |
| cubing.js 0.66.1 | **完全固定**（`^`なし）。更新は別STEPで全自動検証を通してから | experimental系APIに依存（5.1） |
| TwistyPlayer | 3D表示・アニメーション・視点操作 | 実機で動作確認 |
| KPattern（`cubing/kpuzzle`） | 内部状態・期待値照合・初期状態の表現 | 自動検証の基準 |
| 独自コマンドパーサー | 仕様文法の判定は必ず自前（`notation.js`） | cubing.jsは仕様外記法も受理する。0.66.1の`Move.amount`は正負180度を+2/-2で表すため、R2とR2'を再生Algで保持する |
| タイムスタンプ基準の再生制御 | 位置の唯一の情報源は cubing.js の timestamp。手の境界時刻から手数を導出 | 3-4で157項目検証 |
| 初期状態の自動生成（開始方法A/B） | 選択中の方向alg + 実際に再生する手順の逆 | 3-5、STEP 8 |
| 初期状態のコマンド指定（C） | 選択中の方向alg + 初期状態コマンド | 3-6、STEP 8 |
| 54マス色指定（D） | 色→KPattern変換、妥当性検証、ソルバーで生成手順を作り `experimentalSetupAlg` に設定 | 3-7、実機確認済み |
| 内蔵ソルバー | `cubing/search` の `experimentalSolve3x3x3IgnoringCenters`（追加ライブラリなし） | 3-7 |
| 回帰自動検証 | CDP＋ヘッドレスEdge（`scripts/run-verification.mjs`） | step33〜38 |

### 2.2 未実装・未検証（STEP 4以降）

| 技術 | 状況 |
| --- | --- |
| localStorage 保存 | 基盤はSTEP 5-1で実装（第11章）。画面との接続・バックアップはSTEP 5-2以降/9 |
| JSONバックアップ・復元 | 実装済み。JSON/schema/コマンド/物理状態を検証し、追加/上書き・名前競合・保存失敗時の原子性をcheck:data 356/356、STEP 9限定UI 13/13、全体check:ui 901/901、Android実機15/15、本番build成功で確認。今回STEP 12でcheck:dataとSTEP 9限定UIを再確認済み。manual色配置を含むAndroid実機backup/restore再確認はSTEP 12 checklistに残す |
| 閲覧用テキスト出力 | 実装済み。原文・改行・初期状態を含むUTF-8テキストをデータ回帰・STEP 9限定UIで確認 |
| GitHub Pages 公開 | 公開済み。公開URLでmanifest/icon/cacheとオフライン動作を既存PWA runner 4/4で確認。Android実機の基本install/offline確認は10/10。更新後の実機データ保持はSTEP 12で確認する |
| PWA（manifest・service worker・アイコン） | 実装済み。公開URLで全34 precache URL、オフライン再読込・遅延3D chunk起動を確認。Android実機10/10の基本確認済み。更新後のdata保持、Pages上のsolver実行、iOS実機は未確認 |
| 再生制御・速度・反復・逆手順・手数強調・視点操作 | 実装済み（STEP 7-B）。完成状態からの再生に限定。全体検証・Android確認は7-C |
| 初期状態方式の適用（完成状態以外） | 実装済み・ユーザー正式承認済み（STEP 8）。全体check:ui 900/900、Android実機15/15 |
| 設定による初期方向変更 | 実装済み（STEP 8）。手動色配置は54マス全体を回転し、物理状態を維持 |

## 3. 再利用する検証コード

検証ページ: `verification/cubing-basic-view/src/`。**検証コードは削除しない**。本番へはコピーではなく、共有モジュールとして切り出し検証ページからも参照する（4.2）。

| ファイル | 行数 | 役割 | 本番での扱い | 修正が必要な箇所 | 依存 |
| --- | --- | --- | --- | --- | --- |
| notation.js | 86 | 仕様文法のパーサー（`parseCommand`）、Q74/Q75の正規化（`normalizeInput`）、`SYMBOL_GROUPS`/`MODIFIERS` | **そのまま再利用** | なし。エラーメッセージ文言は画面設計時に調整可。位置は1文字→1文字の置換のため元入力と一致する性質を維持 | なし |
| playback.js | 552 | `PlaybackController`（読込・再生・一時停止・リセット・1手進退・速度・繰り返し・逆手順・開始方法A〜D・競合対策）、`buildSequence`/`invertSteps`/`locate` | **中核として再利用** | ①DOM非依存を維持 ②開始状態の設定を「初期方向の setupAlg」注入に統一（現在は `x y2` を呼出側から渡す形で、設定画面の初期方向変更に対応可能） ③`solverLog` は診断用のため本番では無効化可 ④`setManualColors`（内部検証用でセンター自由）と `setManualCell`（UI用でセンター固定）の使い分けを維持 | notation.js, cubestate.js |
| cubestate.js | 329 | 54マス⇄KPattern変換、妥当性検証（枚数・センター・エッジ・コーナー・反転・ねじれ・パリティ）、センター24通りの正規化、`solveSetupAlg` | **そのまま再利用**（初期状態設定画面とJSON復元時の検証にも使う） | ①`TOKEN`/`tokensOf` が notation.js と重複するため一本化 ②`reference.js` の `applyMove` に依存（ステッカー位置シミュレーション）。本番では reference.js を検証専用にせず、必要部分のみ `core/` へ移すか、そのまま依存を維持 ③`solveSetupAlg` の動的import化（第6章） | cubing/alg, kpuzzle, search, reference.js |
| manual-ui.js | 157 | 展開図エディタ（パレット、54マス、中央disabled、面ごとの拡大編集、枚数表示、エラー理由） | **UI部分を再利用** | ①固定の要素IDに依存するため、画面コンポーネント化時にDOM生成を内包 ②計測用「ランダム状態」ボタン・ソルバー時間表示は検証専用のため本番では削除/非表示 ③タップ領域（拡大編集72px）は維持 | cubestate.js |
| playback-ui.js | 245 | 再生画面の配線（ボタン、強調表示、状態表示、開始方法切替） | **ロジックを参考に再実装** | 検証ページのレイアウト・文言・`DEBUG`表示は本番画面（STEP 7）に合わせて作り直す。強調表示は「元入力を `textContent` で保持し、手の部分のみspan」方式を維持 | playback.js, manual-ui.js, cubing/twisty |
| reference.js | 107 | 標準記法に基づく独立した期待値（層・方向、ステッカー座標回転） | cubestate.js が依存する範囲のみ本番に含める。他は検証専用 | 本番バンドルに不要な部分（`LAYER_DESCRIPTIONS`等）はtree-shakingで除外されることを確認 | なし |
| verify.js / playback-verify.js / startstate-verify.js / initcmd-verify.js / manual-verify.js / step38-verify.js | 281/619/547/510/784/508 | 各STEPの自動検証。`startstate-verify.js` は `delay`/`waitFor`/`tokensOf`/`playedTokens`/`inverseTokens` を他の検証へ提供 | **本番アプリへは含めない。削除しない。維持する** | 本番のモジュール分割後も、検証ページが共有モジュールを参照して通るようにする | 各種 |
| main.js | 411 | 検証ページの起動・STEP 3-3のUI・エラー表示・各検証の初期化 | 検証ページ専用。本番には流用しない | 本番は別のエントリーポイントを作る | 全モジュール |
| style.css | 489 | 検証ページのスタイル | 参考のみ。本番は白黒基調・高情報密度の別CSS | ボタン高さ44px以上、拡大編集マス72pxの方針は引き継ぐ | なし |
| scripts/run-verification.mjs | 174 | ヘッドレスEdge（CDP）で回帰検証を実行 | **維持**。STEP 4以降も回帰に使う | 新しいスイートを追加する場合は `stepNN` を追加 | Node標準のみ |

## 4. 推奨ファイル構成・モジュール構成

### 4.1 方針

- 検証プロジェクトは現状のまま残し、本番アプリは**別フォルダ**（例: `app/`）に作る。共有モジュールは両者から参照する。
- 本番アプリ作成の前に、共有モジュールの置き場所（`app/src/core/` に移して検証側が相対importで参照、または `shared/`）をユーザーに確認する。**未確定**（独断で移動しない）。
- 依存方向は `ui → state/storage/player → core` の一方向。`core` はDOM・localStorageに依存しない。

### 4.2 推奨構成（案）

```text
cube-algorithm/
  SPECIFICATION.md / DEVELOPMENT.md / TECHNICAL_DESIGN.md
  .github/copilot-instructions.md
  verification/cubing-basic-view/    # 検証ページ（維持・回帰に使用）
  app/                                # 本番アプリ（STEP 4で作成）
    index.html
    vite.config.js                    # base はGitHub Pagesのリポジトリ名に合わせる
    public/ (manifest・アイコン。STEP 11)
    src/
      core/                           # DOM非依存・検証済みコード
        notation.js                   # ← verification から移動/共有
        cubestate.js
        reference.js                  # cubestateが依存する範囲
        playback.js                   # PlaybackController
      data/                           # 保存データ（STEP 5/9）
        schema.js                     # データ形式・バージョン番号・検証
        storage-keys.js               # 保存キーの一元管理
        storage.js                    # localStorageの読み書き（保存前検証、破壊しない）
        backup.js                     # JSON出力/復元、閲覧用テキスト出力
      ui/
        router.js                     # 7画面の遷移
        screens/ (home, group-list, all-list, edit, player, initial-state, settings)
        components/ (keyboard, manual-net, command-view)
      main.js
    sw.js                             # STEP 11
```

### 4.3 モジュールの責務

- `core/notation.js`: 文字列→手の列。保存・表示には元文字列を使い、解析結果は別データ。
- `core/playback.js`: 3Dプレイヤーを操作する唯一の場所。UIは `subscribe` で状態を受け取る。
- `core/cubestate.js`: 色配置の検証とセットアップ手順生成。UIと復元データ検証の両方で使う。
- `data/*`: 3Dやcubing.jsに依存しない（コマンド文字列・初期状態の「入力値」だけを保存。生成した内部手順は保存しない）。
- 保存する初期状態: 方式（A/B/C/D）、Cの初期状態コマンド文字列、Dの54マス色配置。内部生成コマンド（Q69で非表示）は保存データに含めず、読込時に再生成する。

## 5. 技術的な注意事項と対策

### 5.1 experimental系APIへの依存

- 使用中: `experimentalSetupAlg`、`experimentalModel`（`indexer`/`timeRange`/`detailedTimelineInfo`/`playingInfo`/`currentPattern`/`currentMoveInfo`/`timestampRequest`）、`controller.animationController.play`、`experimentalCurrentThreeJSPuzzleObject`（検証のみ）、`experimentalSolve3x3x3IgnoringCenters`。
- リスク: 将来のcubing.jsで予告なく変更される。
- 対策: バージョン固定（5.2）、cubing.jsへの呼び出しを `core/playback.js` と `core/cubestate.js` に集約、更新時は全自動検証を回帰として必須化。

### 5.2 cubing.jsのバージョン固定

`package.json` は `"cubing": "0.66.1"`（範囲指定なし）、`package-lock.json` をコミット。更新は独立した作業として行い、step33〜38の全件合格と実機確認を条件にする。

### 5.3 再生制御の競合対策

- 操作は `#enqueue` で直列化（連打・競合対策）。`#generation` で古い非同期処理を破棄。ボタン連続タップはAndroid実機で確認済み。
- 開始方法/逆手順/コマンド変更は再生を止めて初期状態へ戻す（Q70）。この動作を維持する。

### 5.4 一時停止後の約40ms待機

`pause()` 直後に遅れた animation frame が timestamp を上書きすることがあるため、`#pauseAndFlush` で約40ms待ってから `timestampRequest` を設定する。理由はこの挙動の観測による経験則。**消さない**。cubing.js更新時は再検証する。

### 5.5 ソルバーの初回読み込み

- 計測: PCで初回約170〜224ms。Android実機の数値は未計測（実機の合否は合格）。
- 対策: ソルバーは開始方法Dまたは初期状態設定画面を開いたときに初めて必要。動的importとし、必要になる前（初期状態設定画面表示時）に先読みするか検討する（STEP 8で判断）。計測の仕組み（`solverLog`）は診断用に残せる。

### 5.6 ソルバーのキャッシュ

同一の色配置は `#manualKey` で結果を再利用する。保存データには生成手順を持たせず、色配置から都度生成（再生成は数ms〜数十ms程度、PC計測）。キャッシュはセッション内のみ。

### 5.7 非同期処理中に入力状態が変化した場合

`load()` は直列化され、入力変更のたびに再読み込みされる。各 `load()` は実行時点の最新の色配置でソルバー結果を作り、同じ色配置は `#manualKey` で再利用する（自動検証の「切替」「不正時の影響範囲」で確認済み）。**注意**: ソルバー実行中（約数百ms）に連続入力すると待ち行列が積まれる。本番では入力のデバウンスを検討（機能追加ではなく実装上の工夫。STEP 8で判断し、仕様は変えない）。

### 5.8 大きなJavaScriptチャンク

`vite build` で500kB超のチャンクが2つ（twisty 3D 約503kB、twips_wasm 約671kB。gzip後はそれぞれ約130kB・212kB）。cubing.jsの構成由来で、検証ページでは動的importにより分割済み。対策: 画面ごとの遅延読み込み（再生画面・初期状態設定画面を開くときにcubing.jsを読み込む）、PWAでのプリキャッシュ。警告閾値の調整のみでは解決とみなさない。

### 5.9 スマートフォンのタップ領域

ボタン最小高44px。展開図の1マスは約27pxと小さいため、**面ごとの拡大編集（72px以上）を本番にも採用**（実機で「色指定マスの押しやすさ」合格）。小さめのUI方針（仕様）と両立するため、操作対象は44px以上を原則とする。

### 5.10 localStorageの制約（未検証）

容量は約5MB程度が目安（ブラウザ依存）、同期API、ブラウザデータ削除で消える、シークレットモードで不安定。対策: 保存前にスキーマ検証、書込失敗時は既存データを残してエラー表示、データ形式にバージョン番号、JSONバックアップを推奨（仕様）。**件数の上限は設けない**（仕様）ため、容量不足の検知と通知を実装する。実容量・失敗時動作の検証はSTEP 5で行う。

### 5.11 PWAのキャッシュ更新

- build pluginが全出力ファイル（遅延3D chunk、search worker entry、WASM wrapperを含む）とmanifest/iconを、内容hash由来のcache名でprecachingする。install中に全件取得できない場合は新しいService Workerのinstallを失敗させ、部分cacheを有効化しない。
- activate後に旧`cube-algorithm-*` cacheを削除する。`skipWaiting()`と`clients.claim()`は呼ばないため、開いている画面を強制的に更新せず、旧workerを使うclientが閉じた後に新workerが有効になる。
- fetch対象は同一origin・登録scope内のGETのみ。navigationはcache済みURLまたはbase indexへfallbackし、他の同一scope資産はcache-first、miss時はnetwork取得後にruntime cacheへ保存する。外部originはcacheしない。
- 初回アクセスと初回installはネットワークが必要。install完了後はprecache対象のアプリshell/資産を利用できる。アプリの登録データはService Worker cacheへ保存せず、既存どおりlocalStorage `cubeAlgorithm.data` に保持する。
- STEP 11ローカル検証: manifest/icon、全34 precache URL、Worker/WASM資産、オフラインでのhash画面再読込・保存データ本体の不変性・未読込3D chunkの起動を確認。公開後の更新と保存データ保持はSTEP 12で実機確認する。

### 5.12 GitHub Pagesでの動作

- `VITE_BASE_PATH`でbaseを設定し、HTML資産URL、manifestのstart/scope、Service Worker scopeとprecache URLを合わせる。Actionsは`GITHUB_REPOSITORY`からrepository subpathを決定し、`<owner>.github.io` repoだけroot baseにする。
- 内蔵ソルバーがWeb Worker（`search-worker-entry`）を使う。ビルド成果物とprecacheにはWorker/WASM資産が含まれる。production subpathで、hash付きworker entryからDOM依存app entryがimportされ`document is not defined`になる問題を再現した。`cube-state.js`でViteの`?worker&url`からself-contained worker URLを取得し、cubing.jsのsearch-worker entryだけをそのbundleへrouteするよう修正。PWA precacheのみでなく、実worker実行でonline/offlineのpreview/playerがreadyになることをローカルproduction subpathで確認した。修正は未公開。
- STEP 11でGitHub Pagesへ公開済み。公開URLでproduction資産、全34件のprecache、オフライン再読込、未読込3D chunkからの画面起動を確認した。Android実機ではユーザー報告で公開URL起動・インストール・オフライン起動/3D再生等10/10 PASS。PWA更新後の実機データ保持、Pages上のsolver実行、iOS確認はSTEP 12で行う。
- 公開リポジトリに個人の登録データを含めない（copilot-instructions.md）。

### 5.13 既存の自動検証の維持

- `verification/cubing-basic-view` を削除・簡略化しない。共有モジュールを移動する場合も、検証ページのimportを更新して step33〜38 が全件合格することを同じ作業内で確認する。
- 実行: 開発サーバーを起動し `node scripts/run-verification.mjs all [URL]`。URLを省略すると http://127.0.0.1:5173/。
- 件数は第1章の最新値を基準にし、変更時は本書と README を更新する。

## 6. STEP 4以降で維持すること

1. 仕様書の確定事項（Q1〜Q76）を変更しない。特にQ67〜Q76（センター固定、内部コマンド非表示、切替で停止、逆手順でも初期状態維持、空の初期状態、入力保持、全角空白・曲線アポストロフィ、初期方向変更時の既存手動色配置の回転）。
2. cubing.js 0.66.1固定、独自パーサーによる文法判定、timestamp基準の再生制御、直列化、40ms待機。
3. 元のコマンド文字列（改行含む）と解析結果の分離。
4. 不要なライブラリを追加しない。検索・お気に入り・クラウド同期は作らない。
5. 個人の登録データをソース・Git・ログ・外部送信に含めない。
6. 各STEPで回帰検証（`run-verification.mjs all`）を実行し、結果を報告する。
7. 実機確認が必要な項目はユーザーの確認後に完了とする。

## 7. 未実装・未検証の事項と重大な問題の有無

- STEP 11はGitHub Pages公開とAndroid実機確認10/10を完了。公開URLのPWA suite 4/4でmanifest/icon、34 precache URL、オフライン再読込、データ不変性、遅延3D chunk起動を確認。STEP 12で確認する事項: 更新後の実機data保持、手動色配置を含むJSON backup/restoreを異なる初期方向で実機確認、オフライン手動編集と物理検証、Pages上のsolver Worker実行、iOS確認。初回installにはnetworkが必要。
- 要確認だった事項（共有モジュールの置き場所・ソルバー先読み・デバウンス）は第8章で確定した。
- production subpathのmanual solver Worker問題（5.12）はworktreeで修正・ローカル検証済み。`/cube-algorithm/` production buildと`check-targeted-ui.mjs --pwa-only` 7/7でonline/offlineのmanual player・preview、Worker/WASMを含む44 precache URL、build cache IDと旧cache cleanupを確認。保存済みmode=manualから初期状態画面をfresh loadするSTEP 8 UI 16/16、3D実描画とsolver KPattern一致を確認。変更はcommit/push/deployしていないため、公開PagesとAndroid実機は未確認。signed half-turnは`check:data` 380/380、限定UIの入力・72記法・逆再生・途中方向検証をPASS。cubing experimental API依存（5.1）は継続管理する。

## 8. 追加確定事項（STEP 3-9 承認時）

- Q76（初期方向変更時の手動色指定）: 設定画面で初期方向を変更したとき、登録済みの手動色指定は新しい初期方向に合わせて54マス全体を回転する。パーツ配置を維持し、センター色だけの書き換えは行わず、物理的に不正な状態を作らない。STEP 8で実装し、check:dataの回帰で方向変換・色数・コマンド不変・再起動復元・保存失敗時の不変性を確認。
- 共有する中核モジュールは app/src/core を基本とする。検証プロジェクト（verification/cubing-basic-view）は独立した状態で維持し、変更・削除しない。検証コードの本格的な移植は後続STEPで行う。
- ソルバーは初期状態画面で必要なときに動的importし、物理妥当性は即時検証する。
- preview更新は世代番号で直列化せずstale結果を破棄し、古い非同期結果が最新入力を上書きしない。

## 9. 追加確定事項（STEP 4-9）

- 手順一覧の表示モード（簡易/詳細）は data-store.js の設定（getListMode/setListMode。STEP 5-2でtemp-store.jsから移行）として保持し、STEP 5-6から初期方向設定とともに同じ保存データへ永続化する。グループ別・全手順の両一覧で共有し、再読み込み後も復元する。
- 簡易表示専用のCSS（`.algo-list.compact`配下）で行の高さ・ボタンを小型化する。

## 10. 追加確定事項（STEP 4-10）

- ボタンの高さは共通CSSの変数 `--btn-h`（26px）で一元管理し、`.btn` の `min-height` に適用する。`--tap`（44px）は入力欄・詳細表示の手順名リンク・拡大編集マス等、ボタン以外の操作対象に残す。
- タップ領域は `.btn::after`（絶対配置の透明領域）で上下に `--hit-ext`（既定3px）広げる。専用キーボード・パレット・再生操作などボタン間隔4pxの密集箇所は `--hit-ext: 2px` として隣接ボタンと重ならないようにする。簡易表示の行内ボタンは従来どおり上下5px（行高36pxまで）。
- 再生操作ボタン（`.play-btn`）は26pxに収めるため、アイコンとラベルを横並びにする。
- 5.9の「ボタン最小高44px」は本章で置き換える（拡大編集マスは72px以上を維持）。
- 確定寸法（Android実機確認済み）: 通常ボタンの表示高さ26px・文字12px（`.btn`）、専用コマンド入力キーボードの文字14px（`.kbd`）、簡易表示の行高36px。タップ領域の設計（`--hit-ext`等）は変更しない。

## 11. 追加確定事項（STEP 5-1 データ管理の基盤）

- 構成: `data/schema.js`（スキーマバージョン・データ形式・構造検証・複製）、`data/storage-keys.js`（保存キーの一元管理）、`data/storage.js`（localStorageの読み書き。localStorageに直接触れるのはここだけ）。UIから直接localStorageを操作しない。
- 保存キー: `cubeAlgorithm.data`（1キーに全データをJSONで保存＝書き込みが原子的）。スキーマバージョン: `SCHEMA_VERSION = 1`（保存形式を変えたときだけ上げる。アプリのバージョン=package.jsonとは別。`appVersion`は参考情報として併記するだけで、読み込み可否の判定には使わない）。
- 保存形式: `{format:"cube-algorithm-data", schemaVersion, appVersion, data:{groups[], algorithms[], settings}}`。`groups[i]={id,name}`、`algorithms[i]={id,groupId,name,command,comment,status(0..2),initial:{mode,command,colors|null}}`、`settings={orientation:{top,front}, listMode}`。配列の並びが自由並び順（STEP 5-2でtemp-store.jsは削除。現在はデータ配列の並びを同様に使う）。既存のID・並び順・groupIdによる関連・statusの数値表現をそのまま引き継ぎ、構造変更はしない。
- 保存しないもの: 編集の下書き、開いている画面、並び替えモード、再生状態、3D視点など一時的な画面状態。
- 読み込み: 保存なし→空の初期データ（グループ・手順0件・既定設定）を返すが書き込まない。JSON不正・外枠不正・構造不正・未対応のスキーマバージョンはエラー（コード付き）を返し、保存データには触れない。
- 保存: 構造検証→JSON化（呼び出し側の参照から切り離す）→書き込み→読み戻して一致確認。容量超過（QUOTA_EXCEEDED）・書き込み例外・読み戻し不一致は失敗を返す（不一致時は直前の内容へ復元を試みる）。読み込み異常が未解決の間は通常の保存を拒否し（BLOCKED_BY_LOAD_ERROR）、明示の`force`指定でのみ置き換える（現段階で画面からは使わない）。
- 仮データの扱い: 5-2で画面を本番ストア（storage.js経由）へ切り替え、仮データは本番コードから外して自動検証用テストデータ（第12章）へ移した。検証用データは本番キーへアプリが書くことはない。
- 手順の検証（コマンド文法など）は既存の`validateAlgorithm`相当を5-3で移行する。schema.jsは構造検証のみで、コマンドの原文は変更しない。
- 自動検証: `npm.cmd run check:data`（Node単体・メモリ上の代替localStorage）と`check:ui`内の実ブラウザ確認（検証用キーのみ使用・後始末）。

## 12. 追加確定事項（STEP 5-2 グループのデータ管理）

- 構成: `data/data-store.js`（`createDataStore({storage, random})`）、`data/store.js`（本番シングルトン。画面は`import * as store`で利用）、`data/id.js`（ID生成）。`temp-store.js`は削除した。
- 単一の情報源: `persisted`（永続保存済みデータ）と`working`（画面が読む確定済みデータ）を持つ。グループ・手順・習得状況・設定の各確定操作は候補を検証→`storage.save`→成功時のみ両方を確定する（失敗時は確定データを変えない）。画面の未保存下書きはストア外で管理する。
- 結果: グループ操作は`{ok:true}`または`{ok:false, kind:'validation'|'save'|'locked'|'invalid', error}`を返す。並び替えの端は`{ok:true, changed:false}`で保存しない。
- 読み込みエラー: `getLoadError()`/`retryLoad()`。エラー中は全グループ操作が`locked`を返し、`layout.js`が専用画面を表示する。`force`は使わない。
- ID: `g-<token>`/`a-<token>`。tokenは`crypto.randomUUID`→`getRandomValues`→日時+カウンタ+`Math.random`の順にフォールバック（HTTPのLAN接続でも動作）。衝突時は再生成し、1000回で例外。
- テストデータの分離: 仮データ（tmp-g1〜g4・tmp-a1〜a12）は`scripts/test-data.mjs`へ移動（srcの外でバンドルされない）。`check:ui`は新規ドキュメント読み込み前にCDPでlocalStorageへ注入する。
- 自動検証: `check:data`にデータストア検証（保存失敗・読み込みエラー・ID・複合操作・大量データ）を追加。`check:ui`に初回0件・追加/変更/削除/並び替えの永続保存・保存失敗の再試行・読み込みエラー・未保存変更の非混入・ブラウザ再起動後の復元を追加。検証ブラウザーは専用一時プロファイルと動的CDPポート（`--remote-debugging-port=0`）を使う。検証同士は同時に実行しない。

## 13. 追加確定事項（STEP 5-3 手順のデータ管理）

- 既存の`data-store.js`に手順操作の共通コミット経路を追加する。新たなデータ管理層・保存キー・スキーマバージョンは作らない。
- 手順の追加・更新・削除・自由順移動では、`persisted`と`working`の各コピーに対象操作だけを適用し、候補を構造検証して`storage.save`する。保存成功後だけ両方を確定する。グループ操作・手順操作のどちらも、別の未保存手順・設定・習得状況変更を`persisted`へ混ぜない。
- 新規手順は`a-<token>`の一意IDで末尾に追加し、初期statusは0（未習）。更新はIDと元配列位置を維持し、所属変更時は各一覧の所属数をストアの関連から再計算する。削除は対象IDだけを除き、グループ・他手順に影響させない。
- statusの一覧・再生画面からの即時変更は対象statusだけを候補へ反映し、保存成功時に確定する。手順フォームの保存ではその手順のフォーム値だけを候補へ反映し、他手順の未保存下書きは保存しない。設定・表示モードはSTEP 5-6で永続化する。
- 自由並び替えは既存配列上の移動先だけを操作して保存する。グループ別移動では対象グループ内の相対順のみ交換し、他グループの要素位置を保つ。名前順・status順は表示用コピーへのsortとし、保存しない。
- コマンドは`notation.js`で検証し、保存値は入力原文（改行・全角空白・曲線アポストロフィを含む）のままにする。初期状態設定は既存の検証範囲のまま、フォームの「設定反映」ではsession下書きだけを更新し、親フォーム保存時に手順と同時に保存する。
- 保存失敗はグループ操作と同じ日本語エラーを返す。フォームは離脱せず入力を維持し、削除確認も開いたままにする。並び替えは順序・件数を変えず、一覧にエラーを表示して再試行可能とする。

## 14. 追加確定事項（STEP 5-4 習得状況の保存）

- 既存の`data-store.js`と`commitAlgorithmChange`を再利用する。`cycleStatus(id)`は対象IDと現在値を検証し、0→1→2→0の次値を作る。`persisted`と`working`の候補で対象手順の`status`だけを更新し、構造検証・`storage.save`が成功した場合に限り両方を確定する。保存キー・スキーマversion・データ形は変更しない。
- 一覧と3D再生画面のstatusタップは同期的な保存結果を受けてから見た目を更新する。失敗時は古い値・色を保ち、日本語エラーを表示して同じ操作を再試行可能にする。同期コミット中に状態を先行更新しないため、連続タップはクリック順に直列処理され、追加キューは設けない。
- グループ別/全手順、簡易/詳細の一覧は同じストアを参照する。status順では保存成功後の再描画で表示位置を更新するが、自由順の配列は変更しない。同状態内の順序は自由順を保つ。
- フォームのstatusは既存どおり`session.draft`で管理し、タップだけではstoreを変更しない。親フォーム保存時にその手順のstatusだけを手順CRUDの保存経路で永続化する。キャンセル、離脱破棄、初期状態設定との往復は既存の下書き・nav guardに従う。
- 3D再生画面はstatusタップ時に本番ストアを更新し、ボタン文字・色だけを成功時に更新する。画面全体やcube viewを再生成・disposeしない。保存失敗は同画面に日本語メッセージを示す。

## 15. 追加確定事項（STEP 5-7 視点リセット・STEP 6-1 専用コマンドキーボード）

- 視点リセット: cubing.js 0.66.1のドラッグ慣性は指を離してから500ms続き、外部から停止するAPIがない。`cube-view.js`はドラッグ終了から600ms以内にリセットされた場合だけ、その期限まで毎フレーム視点を`auto`へ戻す。次のドラッグ開始と`dispose`で中止する。それ以外のリセットは従来どおり1回だけ設定する。
- 専用コマンドキーボード: `ui/command-keyboard.js`の`createCommandKeyboard({ textarea, getText, onTextChange })`を3画面で共用し、入力値は各画面の下書き（`draft.command`／`work.command`）が持つ。入力欄の選択範囲を記憶し、専用キー押下時に入力欄のフォーカスを奪わない。
- STEP 6-2の回転記号挿入は`core/command-edit.js`の`insertSymbolAtSelection`に集約する。解析済みtokenのindex/textでカーソル内部の挿入点と選択範囲を手境界へ拡張し、必要な隣接区切りのみ挿入する。範囲外の原文はスライスで維持し、notationの正規化・受理範囲・保存データ形式は変更しない。入力欄がblur中は最後に記憶した範囲を使い、IME変換中のキー操作は無視する。
- STEP 6-3の削除・修飾は`core/command-edit.js`の純粋関数に集約し、`ui/command-keyboard.js`が現在のselectionまたは最後に記憶したselectionを渡す。削除はcaret直前・内部の1手、または水平空白内の直前の有効手を対象とし、invalid tokenと改行を越えない。範囲削除では交差したtokenを手全体へ拡張し、選択した不正文字も含めて削除する。修飾は単一手だけを対象にし、複数手・不正文字を含む選択は無操作とする。通常/曲線アポストロフィを同一の逆回転として判定し、同じ修飾の解除と異なる修飾への置換を行う。
- 削除時の空白処理は削除境界の単独半角スペースから最大1文字だけに限定する。複数空白・全角空白・タブ・選択外改行は保ち、改行を越えて別行のコマンドを連結しない。編集結果が同一ならtextarea値・selection・下書き通知を変更しない。既存のIME compositionガード、フォーカス維持、下書き保存境界を共用し、データ形式・parser・CSS・3D処理は変更しない。改行キーの途中挿入規則はSTEP 6-4の対象とする。

## 16. 追加確定事項（STEP 6-4 自動空白・改行、STEP 6-5 リアルタイム文法チェック）

- STEP 6-4確定仕様: 回転記号挿入は`insertSymbolAtSelection`を再利用し、必要なtoken境界だけ半角空白を補う。追加操作範囲外の空白・改行・不正文字・曲線アポストロフィは変更せず、通常入力と保存原文も整形しない。改行キーは選択/caretを使い、token内部は手の直後、部分token選択は手全体をLF 1個へ置換する。空欄と既存改行隣接では無操作、それ以外はLFを1個挿入して直後へcaretを置く。既存の連続改行と解析/保存原文の分離を維持する。check:data 256/256、check:ui 787/787、Android実機40/40、総合1083/1083でユーザー正式承認済み。
- 文法の正本は既存`core/notation.js`の`parseCommand`のみとする。cubing.jsのより広い文法を入力検証に使わず、parserや保存形式は変更しない。`parseCommand`の全エラー（index/line/column）を使い、画面の既存表示は未入力/正常/異常の状態、エラー総数、先頭エラーの原因と1始まり行・文字目を示す。位置はQ74/Q75の1文字対1文字正規化とCRLFを含め原文に対応する。
- 入力更新は3画面で同じparserを使う。通常の`input`、専用キーボードの下書き通知、IMEの`compositionend`で表示と下書きを同期する。選択/caret変更だけでは値・下書き状態を変更しない。変換中の専用キー無視・入力欄フォーカス維持は既存処理を維持する。
- 手順コマンドは空欄・空白/改行だけ・不正文法を保存不可とし、正常入力のみ他の必須条件を満たせば保存する。初期状態コマンドは空欄を完成状態として許可し、commandモード選択時だけ文法検証して反映可否を決める。非選択モードの下書きエラーは他モードを妨げない。`data-store.js`の保存検証も同じ`parseCommand`を再利用し、入力原文を変更せず、不正時は下書きを保持する。
- 実装対象は`ui/command-keyboard.js`、`ui/screens/algorithm-form.js`、`ui/screens/initial-state.js`、`data/data-store.js`の既存処理を維持して不足箇所だけを補う。手数表示・コピー仕様、3D、データ構造、ボタン寸法は変更せず、STEP 6-6へ先行しない。

## 17. 追加確定事項（STEP 6-6 手数表示・コピー）

- 手数の正本は`core/notation.js`の`parseCommand(command).moveCount`。54表記すべてが1手であり、複数表記・空白なし・空白/tab/LF/CRLF・全角空白・曲線アポストロフィの扱いも同じparser結果を使う。個別の再解析・数え直しを追加しない。
- 表示は既存挙動を維持する。フォームと初期状態コマンド欄は`describeCommand`を用い、未入力0手、正常N手、異常は有効token数とエラーを併記する。一覧詳細と3D画面は正常N手、不正「コマンド不正」。初期状態コマンドの件数は`work.command`だけ、手順本体は`draft.command`だけから得る。簡易一覧に手数を表示せず、再生位置・逆再生表示はSTEP 7へ残す。
- コピーは既存`algorithm-form.js`の`copyText`を再利用し、新規登録・編集の入力textareaだけを対象にする。現在の`cmdArea.value`を渡し、保存済みデータや正規化/再生用文字列からコピーしない。空欄拒否、不正文法もraw copy、成功/失敗通知、Clipboard API→`execCommand`フォールバックを維持する。フォールバック後は選択範囲・方向を戻し、操作前にtextareaへフォーカスがあった場合は`preventScroll`で戻す。
- UI検証は既存の`check-ui.mjs`から`check-targeted-ui.mjs --keyboard-only --step65-only --step66-only`を1回呼び出す。STEP 6-5の31判定とSTEP 6-6の8判定を別々に全体集計へ取り込み、片方の失敗数をもう片方へ混入させない。従来787判定を保持し、6-5 31判定、6-6 8判定を加えた予定数は826。

## 18. 追加確定事項（STEP 6-7 コマンド入力の総合検証）

- STEP 6-1〜6-6の本番実装と確定仕様を維持する。総合検証で仕様不適合が見つからない限り、本番コード、CSS、保存形式、3D制御は変更しない。
- 恒久UI検証は既存`check-targeted-ui.mjs`へ`--step67-only`を追加し、`check-ui.mjs`からSTEP 6-5 31件、6-6 8件、6-7 33件を独立したsuite結果として実行・集計する。各suiteは件数、NG数、サマリー、子プロセス終了コードの一致を確認する。既存の基準787件を維持した全体予定件数は859。
- 6-7限定UIは100/500/1000手の複数行入力・手数・保存・再読込、混在空白/複数行の原文、通常/専用キー/置換/修飾/削除/エラー修正、IME/貼り付け/cleanフォームでのコピー、初期状態設定の独立・取消・反映、不正保存拒否・保存失敗後再試行、一覧詳細/フォーム/3D画面の表示整合性、320/360/390/412pxと横向きの入力表示を検証する。
- STEP 6-5/6-6専用統合と同じくCDPのDOM clickを用いるため、これは実タッチ確認の代替ではない。既存のタッチ配送を使うUI検証とAndroid実機確認を削除・緩和せず、6-7のAndroid実機確認と正式承認は別途必要。
- 長文処理時間はブラウザー内で入力イベントから表示更新までを測定し、環境依存の参考値として報告する。未確定の性能基準・文字数上限は導入しない。
- 実行記録: STEP 6-7限定UI 33/33、STEP 6-5 31/31・6-6 8/8・6-7 33/33の統合限定実行、check:data 342/342が合格。別途CDPタッチ配送を使う既存の3画面限定キーボード回帰もページ/console errorなし。本番build成功（270 modules）。複数行100/500/1000手の入力イベントから手数表示更新までの今回の観測例は約0.6/1.5/1.5msであり、環境依存値。全体check:ui、Android実機、ユーザー承認は未実施。

## 19. 追加確定事項（STEP 7-1 3D再生エンジン）

- `app/src/core/playback.js` は本番画面用の限定エンジン。`parseCommand`を唯一の入力検証・正規化元とし、保存コマンド原文を保持したまま`playbackAlg`をTwistyPlayerへ渡す。parser手数、TwistyPlayer indexerの手数、各animated leafのtoken文字列を一致確認する。
- `createCubeView`を再利用し、cubing.js 0.66.1のTwistyPlayerを遅延生成する。開始方向は検証済みの`x y2`。初期化後は再生せず開始位置で停止し、現在パターンをKPattern基準値と照合する。7-Bの操作制御はこのengineとplayerを再利用し、初期状態方式は完成状態に限定する。
- 同一playerへの再読込はキューとgenerationで直列化し、古い結果・画面離脱後の生成を破棄する。不正文法/空コマンドはplayerへ適用せず、disposeでplayerと一時コマンドを解放する。画面cleanupは既存`setCleanup`経路を使う。
- 恒久検証: `check-targeted-ui.mjs --keyboard-only --step71-only` に10項目を追加。54表記の実状態、原文保持と正規化、実Three.js mesh/canvas、初期化中disposeを検査する。`check-ui.mjs`にはこのsuiteを統合し、4-5のplayer検査を保存コマンドの解析形・indexer・開始状態照合へ更新。従来859項目に10項目を加えた次回全体UI予定数は869。
- 7-A確認結果: ユーザー報告で`check:data` 342/342、`check:ui` 869/869、全体自動検証1211/1211。869件中唯一だった4-5 NGは検査が「失敗」の文字列を要求していたことが原因で、本番はエラー表示・再読み込み案内・player破棄を実行済みだった。意味条件へ修正後、ユーザー再実行で合格。
- 7-B実装: `createPlaybackEngine`にSTEP 3のtimestamp制御・境界導出・約40ms pause flush・操作直列化・generation破棄を適用。1手操作はQ65の途中回転から現在手境界へ移動し、Q66のアニメーションを使う。通常/逆手順sequenceは保存原文から別生成し、元token indexで強調。速度5段階、ループ時の初期位置復帰、視点ドラッグとリセットを接続。再生位置はTwistyPlayer timestampから導出し、永続データ形式は変更しない。
- 7-C確認: ユーザー報告で全体`check:ui` 898/898、Android実機の3D再生15/15・キーボード改善5/5合格。STEP 7完了。

## 20. 追加確定事項（STEP 8 初期状態）

- 保存schema v1と`initial: { mode, command, colors }`を維持。完成状態から開始、手順後に完成する自動生成、登録初期状態（command/manual）を再生engineへ接続。内部setupAlgは手順表示・手数・強調から除外する。
- 初期状態方式・逆再生の切替は停止して開始位置へ戻す。B方式は逆再生時に実再生sequenceからsetupを再計算し、command/manualは初期データを維持する。
- manual状態はSTEP 3の`analyzeColors`/`solveSetupAlg`を再利用し、各色9枚だけでなくセンター・エッジ・コーナー・反転・ねじれ・パリティを検証する。初期状態画面は`createCubeView`でpreviewし、generationにより古い非同期結果を破棄する。
- Q76は設定方向変更時に既存manual色配置の全54ステッカーを幾何回転し、settingsと全対象algorithmを1回の保存で確定する。失敗時はworking/persistedの両方を維持する。commandと登録コマンド原文は変更しない。
- Vite `resolve.dedupe: ["cubing"]`で、verification配下から再利用するcubestateと本番app間のAlg/KPattern module instanceを統一する。cubing.jsの固定バージョンは0.66.1のまま。
- 検証結果: `check-targeted-ui.mjs --step8-only` 10/10、`check:data` 348/348、本番build成功。全体check:uiとAndroid実機確認は未実施で、ユーザー確認待ち。

## 21. 追加確定事項（STEP 11 PWA・GitHub Pages）

- `vite.config.js`の`VITE_BASE_PATH`をPages用baseの唯一の入力とし、GitHub Actionsがrepository名から`/<repo>/`またはuser/organization site用`/`を算出する。workflowは`npm ci`、`check:data`、production buildを実行し、`app/dist`だけをartifactへ含める。GitHub Pagesへ公開済み。
- `index.html`のicon/manifest URL、manifestの相対`start_url`/`scope`、`src/pwa.js`のregistration scopeはVite baseに追随する。SVG sourceから192/512pxの通常・maskable PNGを生成する。
- `pwaPrecachePlugin`はVite bundleの全ファイルとmanifest/iconをService Workerへ出力し、SHA-256 build IDでcacheを分離する。installで全件precaching、activateで旧prefix cacheを削除、scope内GETをcache-firstとし、navigationはbase indexへfallbackする。Service Workerは`localStorage`を読まず、データ形式や保存keyを変更しない。
- 更新workerは`skipWaiting`/`clients.claim`を使わない。現行画面を強制reloadせず、clientが閉じた後に新workerが有効化される。初回install/初回アクセスはオンライン必須。scope外・外部originはこのworkerのoffline対象外。
- 検証記録: `check:data` 356/356、`VITE_BASE_PATH=/cube-algorithm/` build成功（cubing由来の大容量chunk warningあり）、公開URLの既存`check-targeted-ui.mjs --pwa-only` 4/4。サブパスscope/manifest/icon、34 precache URL全件、search worker/WASM wrapperのcache、オフラインhash付き画面再読込・登録data本体不変、未読込twisty 3D chunkからの画面起動、console/page errorなしを確認。Android実機はユーザー報告10/10（install/基本offlineを含む）。更新時の実機data保持、Pages上のsolver Worker実行、iOS確認は未確認でSTEP 12に残す。

## 22. 追加受け入れ条件（manual solver Worker production/PWA、一部ローカル検証済み）

- 物理的に妥当な非完成manual状態を、初期状態画面の3D previewと再生画面の両方でsolverから生成する。完成状態をsolver不要にする最適化は維持してよいが、合法な非完成状態を完成扱いする回避策は禁止。
- Vite production artifactではcubing solver Worker entryとそのmodule dependency graphをPages base配下へ含め、WorkerからDOM依存のapp entryをimportしない。全ての相対importを実ファイルへ解決し、build後検査とsubpath実行で確認する。
- PWAではWorker entryおよび遅延import先を含むbundle全件をprecacheする。install/online後のofflineで同じ合法manual色配置をpreview・playerの双方から再生成できること。setup Algを登録dataへ保存せず、schema/localStorage形式を変えない。
- `check-targeted-ui.mjs --pwa-only`でproduction subpathのmanual solver online/offlineを検証する。ローカルproduction `/cube-algorithm/` で7/7 PASS。44 precache URL全件、build hashに基づくcache identity、activate時の旧cache削除、保存済みmanual preview/playerをonline/offlineで確認。STEP 8 fresh-load UIでは3D表示サイズ・実画像・solver KPattern一致と、色数/物理制約の拒否を確認済み。dev serverの動作だけをproduction合格の代用にしない。公開Pages・実機は未検証。

## 23. 追加受け入れ条件（signed half-turn notation、ローカル検証済み）

- 18記号それぞれに無修飾・逆回転(`'`)・正180度(`2`)・負180度(`2'`)を定義する。入力alias `R'2`は確定境界で`R2'`へ統一し、それ以外の原文保持・空白・改行・全角空白・曲線アポストロフィ仕様は変えない。
- `notation.js`のcanonical modifierとcubing.js playback Algで`2`/`2'`の符号を保持する。逆手順では`2`と`2'`を入れ替える。半回転は各1手であり、既存schema/localStorage形を変更しない。
- 専用キーの2と'は押下順に関係なく`2'`を作る。通常入力の`R'2`は受理し、確定時は保存・表示・コピー・JSON復元・テキスト出力とも`R2'`に統一する。他の原文は正規化しない。
- cubing.js 0.66.1の`AlgIndexer.currentMoveInfo(timestamp)`で正負半回転の途中`fraction`と`move.amount`の符号を比較する。限定UIでplayer indexer、逆手順、1手境界、pause/resume、loopへの反映を検証する。

## 24. 追加確定事項（アップデート第2弾 サムネイル STEP1/STEP2）

- 依存方針: STEP1は画面なしのデータ・core処理と自動検証を実装する。cubing.jsは既存固定の0.66.1を使い、KPatternから色配列を得るが、サムネイル生成時にsolverやTwistyPlayerを実行・生成しない。画面と一覧統合はSTEP2、UI統合テスト・公開はSTEP3。
- schema v2の標準設定: `group.thumbnail = { kind: "none"|"top"|"cube", colorMode: { mode: "all"|"gray"|"selected", colors: number[] } }`。selectedのcolorsは重複しない色ID 0..5。向きはグループ設定に含めない。
- schema v2の手順個別設定: `algorithm.thumbnail`は`null`（グループ標準を継承）、または`{ kind, colorMode, orientation, colors }`。`orientation`は`null`なら現在のアプリ初期方向に追従し、非nullなら24方向のうち明示された方向を使う。`colors`はnullなら現在の手順初期状態から生成し、非nullなら表示用の54色（0..6、gray=6）を標準方向U緑/F白のbody/sticker座標で保持する。手動色変更時は生成済み54色をmaterializeしてから対応ステッカーだけを書き換える。このスナップショットは初期状態変更後も維持し、「初期状態から自動生成」時だけ確認を経てnullへ戻す。
- 初期状態からの色生成: `core/thumbnail.js`が`notation.js`、`loadKpuzzle`、`rotationsOf`、`patternToColors`、既存色方向変換を使う。autoはアプリ方向algと登録コマンドの逆列、commandはアプリ方向algと初期状態command、manualは保存54色を入力として扱う。生成結果を`INITIAL_FACE_COLORS`へ幾何回転して正規化する。manualを含めsolverの妥当性判定は行わず、表示用なので色数・物理妥当性を要求しない。
- 色方向変換: 既存`rotateColorsToCenters`の位置置換を、値が任意の54要素配列にも使えるpure helperへ分離する。通常の初期状態色配列は従来どおり厳格な色/センター検証を先に行う。thumbnail paletteではgrayや重複色を許したまま、source/target center orientationだけからステッカー位置を変換する。
- 表示セル変換: 上面図は5×5 cross上のU面9セルとB/L/R/Fのrow 0各3セル（21マス）。四隅はSVG要素を置かず透過する。立体図はU/F/Rの27ステッカーだけをisometric SVG cellとして出す。各表示cellはcanonical body座標の`stickerIndex`へ結び付け、色編集はそのindexを更新する。保存モデルは従来どおり54色であり、表示外ステッカー値を編集・向き変更・再生成操作が変更することはない。回転後もcell mapを再計算し同じステッカーに追従させる。
- 色表示とSVG: allは基礎色を表示、grayは全cellをgray、selectedは選択外だけgrayへ写像する。`renderThumbnailSvg`は21/27 cell mapと固定パレットからSVG文字列を生成し、kind=noneでは図形を生成しない。実ステッカーには黒strokeを付け、上面図の白ステッカー枠も維持する。立体図のviewBoxは投影boundsに合わせ、`preserveAspectRatio`と同一比率のUI表示枠で余白を抑え、面間の座標を変えず拡大する。外部入力をmarkupへ挿入しない。
- 方向操作: 上下左右は現在の表示座標に対する固定right/up軸の90度回転として扱い、24方向を生成する。各orientationから表示cell mapを再計算し、塗色値はcanonical sticker indexに保持する。
- 永続化・互換性: v1 envelopeを読み込むときは、読み取りのみで全groupへ`{kind:"none",colorMode:{mode:"all",colors:[]}}`、全algorithmへ`thumbnail:null`を追加したv2相当working dataへ移行する。読み込みだけではlocalStorageを書き換えない。次の明示保存ではschema v2として保存する。JSON backup parserはv1/v2を受理して検証後の現行データを返し、exportはv2を出す。未対応version・破損・保存失敗の既存保護を維持する。
- 個別設定と移動: algorithm.thumbnail=nullは常に所属groupを解決先とする。algorithm.thumbnailオブジェクトはgroup変更で書き換えない。updateAlgorithmはthumbnail未指定のdraftでは既存個別値を維持し、明示nullは解除、明示objectは更新する。STEP2フォームdraftはthumbnailを保持し、子設定画面の「確定」で親draftへ反映、親フォームの保存操作だけで永続化する。新規手順はthumbnail=nullで開始する。
- STEP2 UI: `/thumbnail/:id?ret=...` routeは有効な同一手順フォームだけへ戻し、親フォームsessionを維持する。図示一覧は共通のSVG文字列をDOM化し、group/algorithm/方向をkeyとするPromise cacheで重複生成を抑止する。非同期結果は接続済みの対象要素だけへ反映し、各行の失敗を個別placeholderへ閉じ込める。3D Playerは生成しない。個別編集のSVGセルにはcanonical sticker indexを付け、表示中の上面21/立体27セルだけを編集対象とする。その他の手動色値は54色配列内に保持する。図示一覧は4列を維持し、図→名前→習得状況の間隔を各2px、状況ボタンを24px、次行との間隔を16pxとする。名前はintrinsic heightで折り返し、固定高・line clampを設けない。cube SVGのviewBox比と表示枠の比を一致させる。
- 検証: `check:data`へ方向24通り・inverse回転・21/27 cellの一意性と対応、背面6セル非表示と54色データ保持、透過四隅、白ステッカーの黒枠、色フィルター/paint、3方式の色生成、group継承/個別設定/解除・初期変更時の更新/保持、v1 migration、backup/restore、保存失敗時保護、既存initial/command/status非変更、フォームdraftのthumbnail未指定/明示null/objectを追加する。STEP2では既存`check-targeted-ui.mjs --thumbnail-only`を更新して実施し、UI間隔・4列・表示比率を確認する。全UI回帰は依頼により今回省略し、表示改善以外の製品変更が必要と判明した場合は公開前に報告する。

## 25. 追加確定記録（アップデート第1弾 Android実機確認）

- ユーザー報告: 公開後Android実機の確認は10/10 PASS。既存データ保持、3Dプレビュー、3D再生、専用キーボード、通常キーボード、180度回転方向、逆手順/1手操作、backup/restore、オフラインpreview、オフライン再生を確認し、アップデート第1弾を完了扱いとする。iOS確認結果は含まれない。
