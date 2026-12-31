# cubing.js 技術検証ページ

本番アプリとは分離したSTEP 3-1〜3-8の技術検証ページです。`cubing.js` の `TwistyPlayer` で3×3×3キューブを表示し、初期方向、回転記号、再生制御、初期状態を検証します。STEP 3-8はAndroid実機確認の準備までで、実機確認完了までは未完了です。

## 起動

このフォルダで `npm install` を実行後、`npm.cmd run dev` を実行し、表示されたローカルURLをブラウザで開きます。既定のURLは `http://127.0.0.1:5173/` です。PowerShellの実行ポリシーで `npm.ps1` が止まる場合は `npm.cmd` を使います。

同一LANのAndroid端末で確認する場合は `npm.cmd run dev:lan` を使います。これはViteをTCP 5173でLAN向けに待ち受けます。表示されたPCのLAN IPv4アドレスをURLに使い、ルーターのポート転送は設定しないでください。確認後はサーバーを停止してください。

## STEP 3-3 検証内容

- 初期方向は `experimentalSetupAlg: "x y2"`（U=緑、F=白、D=青、B=黄、R=橙、L=赤）
- 個別検証: R L F U D B / r l f u d b / M E S / x y z × なし・'・2 の54ボタン。押すと同一の初期状態から実行し、層と方向を自動判定して緑（合格）/赤（不合格）で表示
- 全自動検証: 54種の層・方向、通常4回・通常+逆・180度2回の復帰、小文字=2層回転、連続実行、空白・改行・不正記号の解析、検証ロジックの対照確認
- コマンド入力: 入力文字列は変更せず保持し、解析結果から作った再生用データだけを再生

## ファイル構成

- `src/notation.js`: 仕様の文法に基づく解析。再生用データへの変換点は `toPlaybackText`
- `src/reference.js`: 標準記法に基づく独立した期待値（層・方向）。cubing.js の実装には依存しない
- `src/verify.js`: 3Dシーン上の全メッシュ位置と `KPattern` による検証
- `src/main.js`: UI

## 判定方法

- 3Dシーンの全メッシュ（134個）のワールド座標を、実行前後で比較する
- 期待値は `reference.js` が座標回転で計算する（面回転は外から見て時計回り、M=L方向、E=D方向、S=F方向、x=R方向、y=U方向、z=F方向）
- 回転した層は、動いたメッシュの軸方向位置から観測する
- 復帰検証は `KPattern.isIdentical` と3D座標の両方で行う

## 検証対象API

- `TwistyPlayer`: 設定 `puzzle`, `alg`, `background`, `experimentalSetupAlg`、メソッド `play()`, `pause()`, `jumpToStart()`, `jumpToEnd()`、`experimentalCurrentThreeJSPuzzleObject()`
- `cubing/puzzles`: `cube3x3x3.kpuzzle()`
- `cubing/kpuzzle`: `KPuzzle.defaultPattern()`, `KPattern.applyAlg()`, `applyMove()`, `isIdentical()`
- `cubing/alg`: `Alg`（文字列の解析と `toString()`）

公式資料:

- https://js.cubing.net/cubing/
- https://js.cubing.net/cubing/twisty/
- https://js.cubing.net/cubing/api/classes/twisty.TwistyPlayer.html
- https://www.npmjs.com/package/cubing
## STEP 3-4 再生制御

- 画面下部の「再生制御の技術検証」で操作（再生/一時停止/リセット/1手進む/1手戻る、速度0.25〜2倍、繰り返し、逆手順、現在の手の強調と手数表示）。
- 位置の唯一の情報源は cubing.js の timestamp。手ごとの境界時刻（`indexer.indexToMoveStartTimestamp`）から何手目かを導出する。
- 使用API: `TwistyPlayer.play/pause/jumpToStart`, `player.tempoScale`, `player.controller.animationController.play({direction, untilBoundary})`, `experimentalModel` の `indexer` / `timeRange` / `detailedTimelineInfo` / `playingInfo` / `currentPattern` / `currentMoveInfo` / `timestampRequest` / `tempoScale`、`Alg.invert()`（照合用）
- 実装: `src/playback.js`（制御）、`src/playback-ui.js`（画面）、`src/playback-verify.js`（自動検証）
- 自動検証の再実行（開発サーバー起動後、このフォルダで）: `node scripts/run-verification.mjs all`（`step34` / `step33` 単独も可。Edge が必要。結果JSONは一時フォルダに出力）
- 画面の「STEP 3-4 を自動検証」ボタンでも実行できる（約2分）。

## STEP 3-5 初期状態の自動生成

- 再生カードの「開始方法」で切替。A: 初期方向（x y2: U=緑, F=白）の完成状態から再生。B: 「実際に再生する手順の逆」を完成状態に適用した状態から再生（再生終了時に完成状態）。
- 生成方法: `experimentalSetupAlg = "x y2 " + 再生手順の逆`（初期方向が先、逆手順が後）。セットアップは開始位置に静的に適用されるため生成時のアニメーションは無く、停止状態で始まる。逆手順モードでは「実際に再生する（逆順の）手順」の逆＝元の手順から生成する。
- 方法・通常/逆手順の切替は再生を止めて新しい初期状態へ戻す。リセット・繰り返しは選択中の方法の初期状態へ戻る。元のコマンド文字列は変更しない。
- 使用API: `TwistyPlayer.experimentalSetupAlg`（既存の experimentalModel 各プロパティ）、`KPattern.applyAlg/isIdentical`、`player.experimentalCurrentThreeJSPuzzleObject()`（3D照合）
- 実装: `src/playback.js`（`invertSteps`・開始方法）、`src/playback-ui.js`、`src/startstate-verify.js`（自動検証）
- 自動検証: `node scripts/run-verification.mjs step35`（all にも含む）。画面の「STEP 3-5 を自動検証」でも実行可（約1.5分）。3D照合のため再生カードを画面内にスクロールして実行する。

## STEP 3-6 初期状態のコマンド指定（開始方法C）

- 再生カードの「C 初期状態コマンドから再生」と「初期状態コマンド」入力欄。入力のたびに STEP 3-3 の `parseCommand` で検査し、エラーは行・文字位置付きで表示する。
- 生成方法: `experimentalSetupAlg = "x y2 " + 初期状態コマンド`（初期方向 → 初期状態コマンド → 登録コマンドの順）。静的に適用されるためアニメーションなし。逆手順にしても初期状態は変えず、同じ初期状態から逆順の手順を再生する。
- 初期状態コマンドと登録コマンドは別々に保持し、手数・強調には初期状態コマンドを含めない。開始方法を切り替えても入力値は保持する。
- 空の初期状態コマンドは初期方向の完成状態と同等。不正な場合は開始方法Cのみ再生を禁止（A・Bは影響なし）。
- 実装: `src/playback.js`、`src/playback-ui.js`、`src/initcmd-verify.js`（自動検証）
- 自動検証: `node scripts/run-verification.mjs step36`（all にも含む。約1.5分）。画面の「STEP 3-6 を自動検証」でも実行可。

## STEP 3-7 初期状態の手動色指定（開始方法D）

- 再生カードの「D 手動色指定から再生」と、6面54マスの展開図エディタ（色パレット6色・マスのタップ・使用枚数・完成状態へ戻すボタン・妥当性とエラー理由の表示）。既定は初期方向の完成状態（U=緑・F=白）。
- 結論: cubing.js に任意の KPattern を TwistyPlayer の開始状態へ直接設定する API は無い（設定できるのは experimentalSetupAlg のみ）。そこで同梱の experimentalSolve3x3x3IgnoringCenters（cubing/search）で、状態を解く手順の逆手順＋全体回転を作り、experimentalSetupAlg に設定する。新規ライブラリなし。
- 変換: 色ID＝ホーム面（白橙緑赤青黄）。スティッカー番号＝面(U L F R B D)×9＋マス。エッジ/コーナーの向きは位置ごとの色並びから求める。コーナーの鏡像は法線の行列式で判定。
- 妥当性: 各色9枚・センター（全体回転/中間層回転で作れる24通りのみ）・エッジ/コーナーの色の組合せ・重複/欠落・エッジ反転・コーナーねじれ・置換パリティ。センターが回転した状態は基準方向へ正規化してから判定・ソルバーへ渡す。
- 54マスで表せないもの: センターの向き（模様の向き）。本検証では扱わない。
- 実装: src/cubestate.js（変換・検証・生成手順）、src/manual-ui.js、src/playback.js、src/playback-ui.js、src/manual-verify.js（自動検証）
- 自動検証: `node scripts/run-verification.mjs step37`（all にも含む。画面の「STEP 3-7 を自動検証」でも実行可）。

## STEP 3-8 スマートフォンでの動作確認（実機確認待ち）

### Android実機チェックリスト

PCとAndroidを同じ信頼できるWi-Fiに接続し、PC上でViteをLAN向けに起動してから、Chromeで報告された `http://<PCのLAN IPv4>:5173/` を開きます。インターネットへのポート転送・公開は行いません。

| 確認 | 操作 | 期待結果 |
| --- | --- | --- |
| □ ページ表示 | URLを開く | ページが表示され、画面幅を超える不要な横スクロールがない |
| □ 3D表示 | 再生カードを見る | キューブが表示される |
| □ 初期方向・6面色 | 開いた直後の3Dを確認 | U=緑、D=青、F=白、B=黄、R=橙、L=赤 |
| □ 視点変更 | 3Dキューブを指でドラッグ | 視点だけが変わり、記号の意味・状態は変わらない |
| □ 再生・一時停止・再開 | 再生→一時停止→再生 | 動作が止まり、続きから再開する |
| □ 1手進む・戻る | それぞれタップ | 1手単位で進退し、手数・強調表示が一致する |
| □ リセット | 再生後にリセット | 選択中の方式の初期状態へ戻る |
| □ 速度5段階 | 0.25/0.5/1/1.5/2倍を選択 | 選択値が示され、速度が変わる |
| □ 繰り返し | 繰り返しを有効にして再生 | 終了後に初期状態へ戻って再生する |
| □ 逆手順 | 逆手順を切替 | 逆順で再生し、保存・入力コマンドは変わらない |
| □ 手順強調 | 再生・ステップ操作 | 現在の1手だけが強調される |
| □ 開始方法A/B/C/D | 各方法を選択 | A完成状態、B完成状態へ至る状態、C指定コマンド状態、D指定色配置から開始する |
| □ 初期コマンド入力 | Cで有効な初期コマンドを入力 | 入力した状態から始まり、初期コマンドは手数・強調に含まれない |
| □ 54マスの手動色指定 | 色を選び展開図と拡大編集で複数マスをタップ | 選択色が反映され、枚数と妥当性が更新される |
| □ センター編集禁止 | 展開図・拡大編集で中央をタップ | 中央はタップできず、初期方向の面色から変わらない |
| □ 不正配置の検出 | 1色の枚数を崩す | 不正理由が表示され、Dでは再生できない |
| □ 全角空白・曲線アポストロフィ | `R　U` と `R’ U` を入力 | 半角空白・`R' U`相当に解析され、元入力は保持される |
| □ 連打 | 再生・停止・ステップを素早く複数回タップ | 表示とキューブの状態が破綻せず、最終操作後に応答する |
| □ 縦横切替 | 端末を縦向き・横向きにする | レイアウトが画面幅に収まる |
| □ アニメーション | 複数手を再生 | 目視で著しい停止や飛びがない |
| □ ソルバー初回時間 | Dの計測用ランダム状態を設定 | 初回の処理時間がmsで表示される |
| □ ソルバー2回目時間 | 計測用ランダム状態をもう一度設定 | 2回目と直近の処理時間がmsで表示される |
| □ 長いコマンド | 長めの有効手順を入力して再生 | 手数・強調・再生が最後まで一致する |
| □ エラー表示 | 入力エラーが発生した場合に確認 | ページ上部のエラー欄に内容が示される（発生しなければ非表示） |

このチェックリストはユーザーによるAndroid実機確認用です。PCでの自動検証が合格しても、実機確認済みとは扱いません。Windowsファイアウォールで遮断される場合は、ファイアウォール全体を無効化せず、信頼できるプライベートネットワークでのみ、TCP 5173・ローカルサブネットに限定した受信許可を設定し、確認後に削除してください。パブリックネットワークでは許可範囲を広げず、ネットワークを信頼できるプライベートWi-Fiに切り替えてから確認します。
