# data

保存データのスキーマ・localStorage・バックアップの置き場所。

- `schema.js`: スキーマバージョン・保存形式・構造検証（STEP 5-1）
- `storage-keys.js`: localStorageのキー一元管理
- `storage.js`: localStorageの読み書き（唯一のlocalStorage接点。異常時に既存データを壊さない）
- `data-store.js`: データストア本体（グループ・手順CRUD・自由順移動・習得状況・初期方向・表示モードを永続保存）
- `store.js`: 本番ストア（画面はここから利用）
- `id.js`: ID生成
