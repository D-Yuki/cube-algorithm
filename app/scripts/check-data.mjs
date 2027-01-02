// データ管理層（schema.js / storage.js）の自動検証。Node単体で実行する（ブラウザ不要・実際のlocalStorageには触れない）。
// 使い方: npm.cmd run check:data
import { createStorage, ERROR_CODES } from "../src/data/storage.js";
import { SCHEMA_VERSION, createEmptyData, validateAppData, toEnvelope } from "../src/data/schema.js";
import { STORAGE_KEYS } from "../src/data/storage-keys.js";
import { countColors, FACES, hasNineOfEach, INITIAL_FACE_COLORS, isValidColorLayout, rotateColorsToCenters, rotateStickerValues, solvedColors } from "../src/core/cube-colors.js";
import { ALL_ORIENTATIONS, DEFAULT_ORIENTATION, orientationFaces } from "../src/core/orientation.js";
import { deleteAtSelection, insertNewlineAtSelection, insertSymbolAtSelection, toggleModifierAtSelection } from "../src/core/command-edit.js";
import { canonicalizeCommandAliases, MODIFIERS, normalizeInput, parseCommand, SYMBOL_GROUPS } from "../src/core/notation.js";
import { seedData } from "./test-data.mjs";
import { createDataStore, newInitialState } from "../src/data/data-store.js";
import { invertSequence } from "../src/core/initial-state.js";
import {
  applyThumbnailColorMode,
  createDefaultThumbnailSettings,
  createThumbnailOverride,
  generateThumbnailColors,
  paintThumbnailSticker,
  renderThumbnailSvg,
  resolveThumbnail,
  resolveThumbnailSettings,
  rotateThumbnailOrientation,
  thumbnailCellMap,
  thumbnailColorsForView,
  THUMBNAIL_GRAY,
} from "../src/core/thumbnail.js";
import { randomToken, generateId } from "../src/data/id.js";
import { createBackupEnvelope, formatTextExport, mergeBackupData, parseBackupText } from "../src/data/backup.js";
import { performance } from "node:perf_hooks";

let total = 0;
let fails = 0;
const check = (name, ok, extra = "") => {
  total++;
  if (!ok) fails++;
  console.log(`${ok ? "PASS" : "NG  "} ${name}${!ok && extra ? ` :: ${extra}` : ""}`);
};
const canon = (v) => (Array.isArray(v) ? v.map(canon) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k])])) : v);
const eq = (a, b) => JSON.stringify(canon(a)) === JSON.stringify(canon(b));

{
  const sourceCenters = orientationFaces({ top: 2, front: 0 });
  const targetCenters = orientationFaces({ top: 0, front: 2 });
  const stickers = Array.from({ length: 54 }, (_, index) => index);
  const rotated = rotateStickerValues(stickers, sourceCenters, targetCenters);
  const restored = rotateStickerValues(rotated, targetCenters, sourceCenters);
  check("サムネイル回転基盤: 任意の54ステッカー値を方向変更し、逆回転で同じ位置へ戻す", rotated?.length === 54
    && new Set(rotated).size === 54 && eq(restored, stickers));
}

{
  const directions = ["up", "down", "left", "right"];
  const queue = [DEFAULT_ORIENTATION];
  const seen = new Map([[DEFAULT_ORIENTATION.top + "," + DEFAULT_ORIENTATION.front, DEFAULT_ORIENTATION]]);
  while (queue.length) {
    const current = queue.shift();
    for (const direction of directions) {
      const next = rotateThumbnailOrientation(current, direction);
      const key = `${next.top},${next.front}`;
      if (!seen.has(key)) {
        seen.set(key, next);
        queue.push(next);
      }
    }
  }
  const fourUps = Array.from({ length: 4 }).reduce((orientation) => rotateThumbnailOrientation(orientation, "up"), DEFAULT_ORIENTATION);
  const horizontalRoundTrip = rotateThumbnailOrientation(rotateThumbnailOrientation(DEFAULT_ORIENTATION, "left"), "right");
  const allViewsValid = ALL_ORIENTATIONS.every((orientation) => {
    const top = thumbnailCellMap("top", orientation);
    const cube = thumbnailCellMap("cube", orientation);
    return top.length === 21 && new Set(top.map((item) => item.stickerIndex)).size === 21
      && cube.length === 27 && new Set(cube.map((item) => item.stickerIndex)).size === 27
      && cube.every(({ face }) => ["U", "F", "R"].includes(face));
  });
  check("サムネイル方向: 上下左右の四半回転で24方向を網羅し往復操作で復帰", seen.size === 24
    && ALL_ORIENTATIONS.every((orientation) => seen.has(`${orientation.top},${orientation.front}`))
    && eq(fourUps, DEFAULT_ORIENTATION) && eq(horizontalRoundTrip, DEFAULT_ORIENTATION));
  check("サムネイル表示セル: 24方向すべてで上面21・立体27を一意に対応し背面帯を描画しない", allViewsValid);
}

{
  const colors = Array.from({ length: 54 }, (_, index) => index % 6);
  const selected = applyThumbnailColorMode(colors, { mode: "selected", colors: [0, 3] });
  const gray = applyThumbnailColorMode(colors, { mode: "gray", colors: [] });
  const painted = paintThumbnailSticker(colors, 4, THUMBNAIL_GRAY);
  const visible = thumbnailColorsForView(colors.map((color) => color === 0 ? THUMBNAIL_GRAY : color), DEFAULT_ORIENTATION);
  const topSvg = renderThumbnailSvg({ kind: "top", colors, orientation: DEFAULT_ORIENTATION });
  const cubeSvg = renderThumbnailSvg({ kind: "cube", colors, orientation: DEFAULT_ORIENTATION });
  const topMap = thumbnailCellMap("top", DEFAULT_ORIENTATION);
  const topCorners = [[0, 0], [4, 0], [0, 4], [4, 4]];
  const transparentCorners = topCorners.every(([x, y]) => !topMap.some((item) => item.x === x && item.y === y));
  check("サムネイル色操作: 全色/全グレー/指定色・センターを含む任意セルの塗替え", selected?.every((color, index) => color === 0 || color === 3 || color === THUMBNAIL_GRAY)
    && gray?.every((color) => color === THUMBNAIL_GRAY) && painted?.[4] === THUMBNAIL_GRAY && colors[4] === 4
    && visible?.length === 54 && visible.includes(THUMBNAIL_GRAY));
  check("サムネイルSVG: 上面21/立体27ステッカーのみを描画し四隅を透明化、白ステッカーの黒枠を維持", (topSvg.match(/<rect /g) ?? []).length === 21
    && (cubeSvg.match(/<polygon /g) ?? []).length === 27 && (cubeSvg.match(/<rect /g) ?? []).length === 0
    && transparentCorners && !topSvg.includes("<rect x=\"0\" y=\"0\"") && (topSvg.match(/stroke=\"#000000\"/g) ?? []).length === 21
    && (cubeSvg.match(/stroke=\"#000000\"/g) ?? []).length === 27 && cubeSvg.includes('viewBox="46.4 26.4 121.2 97.2"'));
}

{
  const kpuzzle = await (await import("../src/core/initial-state.js")).loadKpuzzle();
  const { patternToColors, rotationsOf } = await import("../src/core/cube-state.js");
  const appCenters = orientationFaces(DEFAULT_ORIENTATION);
  const orientationAlg = rotationsOf(kpuzzle).get(appCenters.join(","));
  const expectedFor = (setup) => rotateColorsToCenters(
    patternToColors(kpuzzle.defaultPattern().applyAlg([orientationAlg, setup].filter(Boolean).join(" "))),
    INITIAL_FACE_COLORS,
  );
  const algorithm = { command: "R U", initial: { mode: "auto", command: "", colors: null } };
  const before = structuredClone(algorithm);
  const auto = await generateThumbnailColors(algorithm, DEFAULT_ORIENTATION);
  algorithm.initial = { mode: "command", command: "F2'", colors: null };
  const command = await generateThumbnailColors(algorithm, DEFAULT_ORIENTATION);
  const manualColors = expectedFor("R");
  algorithm.initial = { mode: "manual", command: "", colors: manualColors };
  const manual = await generateThumbnailColors(algorithm, DEFAULT_ORIENTATION);
  check("サムネイル色生成: auto/command/manualの54色を取得し入力データは変更しない", auto.ok && command.ok && manual.ok
    && eq(auto.colors, expectedFor("U' R'")) && eq(command.colors, expectedFor("F2'"))
    && eq(manual.colors, expectedFor("R")) && before.command === "R U");

  const group = { thumbnail: { ...createDefaultThumbnailSettings(), kind: "top" } };
  const baseAlgorithm = { ...structuredClone(algorithm), thumbnail: null };
  const inherited = resolveThumbnailSettings(group, baseAlgorithm, DEFAULT_ORIENTATION);
  const override = createThumbnailOverride({ kind: "cube", colorMode: { mode: "gray", colors: [] } });
  const individual = resolveThumbnailSettings(group, { ...baseAlgorithm, thumbnail: override }, { top: 0, front: 2 });
  const firstRender = await resolveThumbnail({ group, algorithm: { ...baseAlgorithm, command: "R U", initial: before.initial }, appOrientation: DEFAULT_ORIENTATION });
  const newerInitial = { ...baseAlgorithm, command: "F U", initial: before.initial };
  const refreshed = await resolveThumbnail({ group, algorithm: newerInitial, appOrientation: DEFAULT_ORIENTATION });
  const customColors = [...firstRender.colors];
  customColors[0] = THUMBNAIL_GRAY;
  const custom = { ...createThumbnailOverride({ kind: "top", colorMode: { mode: "all", colors: [] } }), colors: customColors };
  const retained = await resolveThumbnail({ group, algorithm: { ...newerInitial, thumbnail: custom }, appOrientation: DEFAULT_ORIENTATION });
  check("サムネイル設定解決: group継承・個別override・個別の向き/色mode", inherited?.inherited === true && inherited.kind === "top"
    && individual?.inherited === false && individual.kind === "cube" && eq(individual.orientation, { top: 0, front: 2 })
    && individual.colorMode.mode === "gray");
  check("サムネイル更新: 未調整は最新初期状態から再生成し、手動54色snapshotは維持", firstRender.ok && refreshed.ok && retained.ok
    && !eq(firstRender.colors, refreshed.colors) && eq(retained.colors, customColors));
}

// ---- STEP 6-2/6-3/6-4: 原文を保つ専用キーボード編集と解析用コマンド ----
{
  const symbols = "RL FUD BrlfudbMESxyz".replaceAll(" ", "").split("");
  const append = (command, symbol, start = command.length, end = start) => insertSymbolAtSelection(command, symbol, start, end);
  const newline = (command, start = command.length, end = start) => insertNewlineAtSelection(command, start, end);
  check("6-4 記号挿入: 18記号の空欄・先頭・途中・末尾と必要な半角区切り", symbols.length === 18
    && symbols.every((symbol) => append("", symbol, 0).value === symbol)
    && append("R U", "F", 0).value === "F R U"
    && append("RU", "F", 1).value === "R F U"
    && append("R U", "F").value === "R U F");
  const sequence = (modifier = "") => {
    const first = append("", "R").value;
    const modified = modifier ? toggleModifierAtSelection(first, modifier).value : first;
    return append(modified, "U").value;
  };
  const plainSequence = ["R", "U", "F"].reduce((command, symbol) => append(command, symbol).value, "");
  check("6-4 記号挿入: 通常・'・2の連続操作で必要な区切りだけを生成", plainSequence === "R U F"
    && sequence("'") === "R' U"
    && sequence("2") === "R2 U");
  const primeThenTwo = toggleModifierAtSelection(toggleModifierAtSelection("R", "'").value, "2");
  const twoThenPrime = toggleModifierAtSelection(toggleModifierAtSelection("R", "2").value, "'");
  check("6-3 修飾キー順序: '→2と2→'のどちらも2'を作り、各キーで片方だけ解除", primeThenTwo.value === "R2'"
    && twoThenPrime.value === "R2'"
    && toggleModifierAtSelection("R2'", "'").value === "R2"
    && toggleModifierAtSelection("R2'", "2").value === "R'");
  check("6-4 記号挿入: 選択token全体を置換し、既存の空白・全角空白・tab・改行を維持", append("R U2 F", "M", 2, 4).value === "R M F"
    && append("R  U\u3000F\tB\nL", "M", 4).value === "R  U M\u3000F\tB\nL"
    && append("R\nU", "F", 2).value === "R\nF U"
    && append("R X U", "F", 2).value === "R F X U");
  check("6-2/6-3 回帰: token内部の挿入位置・削除・修飾規則を維持", append("R U R' U'", "F", 5).value === "R U R' F U'"
    && deleteAtSelection("R U R'", 2, 3).value === "R R'"
    && toggleModifierAtSelection("R U' F", "'", 4).value === "R U F");

  const emptyBreak = newline("", 0);
  const startBreak = newline("R U", 0);
  const middleBreak = newline("R U", 1);
  const endBreak = newline("R U", 3);
  check("6-4 改行: 空欄は無操作、非空欄の先頭・途中・末尾でLFを1つ挿入しcaretを更新", eq(emptyBreak, { value: "", selectionStart: 0, selectionEnd: 0 })
    && eq(startBreak, { value: "\nR U", selectionStart: 1, selectionEnd: 1 })
    && eq(middleBreak, { value: "R\n U", selectionStart: 2, selectionEnd: 2 })
    && eq(endBreak, { value: "R U\n", selectionStart: 4, selectionEnd: 4 }));
  const tokenBreaks = [newline("R' U2", 1), newline("R2 U", 1, 2), newline("R U F", 0, 4)];
  check("6-4 改行: R'・R2内部は分断せず手の直後、部分token選択は手全体を置換", tokenBreaks[0].value === "R'\n U2"
    && tokenBreaks[1].value === "\n U"
    && tokenBreaks[2].value === "\nF", JSON.stringify(tokenBreaks));
  check("6-4 改行: 既存改行に隣接する新規改行だけ抑止し、元の連続改行を維持", eq(newline("R\nU", 1), { value: "R\nU", selectionStart: 1, selectionEnd: 1 })
    && eq(newline("R\nU", 2), { value: "R\nU", selectionStart: 2, selectionEnd: 2 })
    && newline("R\n\nU", 0).value === "\nR\n\nU");

  const rawCommand = "R\u3000U R\u2019\tF\nB";
  const parsedCommand = parseCommand(rawCommand);
  check("6-4 通常入力原文・解析/再生分離: 空白種別・曲線記号・改行を原文保持し、改行を除いて5手解析", parsedCommand.original === rawCommand
    && parsedCommand.normalized === normalizeInput(rawCommand)
    && parsedCommand.moveCount === 5
    && parsedCommand.playbackAlg === "R U R' F B"
    && rawCommand === "R\u3000U R\u2019\tF\nB");
  const alias = parseCommand("  R'2\tU’2 R2'\nF");
  const canonical = canonicalizeCommandAliases(alias.original);
  check("6-4 R'2 alias: source tokenと位置を維持して解析し、再生と確定時だけR2'へ統一", alias.ok
    && alias.moves[0].text === "R'2" && alias.moves[0].modifier === "2'" && alias.moves[0].playback === "R2'"
    && alias.playbackAlg === "R2' U2' R2' F"
    && canonical === "  R2'\tU2' R2'\nF");
  check("7 signed half-turn inverse: 正180度と負180度を相互に逆変換", eq(invertSequence(["R2", "U2'", "F'"]), ["F", "U2", "R2'"]));
}

// ---- STEP 6-5: 文法受理・拒否・元入力位置 ----
{
  for (const { symbols } of SYMBOL_GROUPS) {
    for (const symbol of symbols) {
      for (const modifier of MODIFIERS) {
        const command = `${symbol}${modifier}`;
        const parsed = parseCommand(command);
        check(`6-5 正常記法: ${command || symbol}`, parsed.ok && parsed.moveCount === 1
          && parsed.moves[0].symbol === symbol && parsed.moves[0].modifier === modifier);
      }
    }
  }

  const acceptedCommands = [
    ["空白なしの複数手", "RUR'U'"],
    ["複数の半角空白", "R   U"],
    ["全角空白", "R\u3000U"],
    ["タブ", "R\tU"],
    ["LF", "R\nU"],
    ["CRLF", "R\r\nU"],
    ["複数行・曲線アポストロフィ", "\n R’\r\nU2 \n"],
    ["先頭末尾の空白・改行", " \t\r\nR U\n \t"],
  ];
  for (const [name, command] of acceptedCommands) {
    const parsed = parseCommand(command);
    check(`6-5 正常入力: ${name}`, parsed.ok && parsed.moveCount > 0);
  }
  check("6-5 空白・改行だけの入力は文法エラーなし・手数0", parseCommand(" \t\r\n　\n").ok && parseCommand(" \t\r\n　\n").moveCount === 0);

  const rejectedCommands = [
    ["未対応Q", "Q", "Q", 1, 1],
    ["未対応大文字X", "X", "X", 1, 1],
    ["未対応m", "m", "m", 1, 1],
    ["wide表記Rw", "Rw", "w", 1, 2],
    ["不正修飾R3", "R3", "3", 1, 2],
    ["二重修飾R2''", "R2''", "'", 1, 4],
    ["二重修飾R'22", "R'22", "2", 1, 4],
    ["二重アポストロフィ", "R''", "'", 1, 3],
    ["二重2修飾", "R22", "2", 1, 3],
    ["単独アポストロフィ", "'", "'", 1, 1],
    ["単独数字", "3", "3", 1, 1],
    ["単独2", "2", "2", 1, 1],
    ["修飾前置", "'R", "'", 1, 1],
    ["全角英字", "Ｒ", "Ｒ", 1, 1],
    ["括弧構文", "(R U)", "(", 1, 1],
    ["正常手順途中の不正字", "R U Q F", "Q", 1, 5],
    ["コメント構文", "R // memo", "/", 1, 3],
  ];
  for (const [name, command, char, line, column] of rejectedCommands) {
    const parsed = parseCommand(command);
    const first = parsed.errors[0];
    check(`6-5 不正入力: ${name}`, !parsed.ok && first?.char === char && first.line === line && first.column === column);
  }

  const normalizedPosition = parseCommand("R\u3000U R\u2019 Q");
  const crlfPosition = parseCommand("R\r\nU Q");
  const multiplePositions = parseCommand("R\nQ X");
  check("6-5 エラー位置: 全角空白・曲線アポストロフィ後も原文位置を維持", normalizedPosition.errors[0]?.index === 7
    && normalizedPosition.errors[0]?.line === 1 && normalizedPosition.errors[0]?.column === 8);
  check("6-5 エラー位置: CRLF後の行番号・文字位置", crlfPosition.errors[0]?.index === 5
    && crlfPosition.errors[0]?.line === 2 && crlfPosition.errors[0]?.column === 3);
  check("6-5 複数エラー: 全件の位置を解析結果に保持", multiplePositions.errors.length === 2
    && multiplePositions.errors[0].line === 2 && multiplePositions.errors[0].column === 1
    && multiplePositions.errors[1].line === 2 && multiplePositions.errors[1].column === 3);
}

// localStorage互換のメモリ実装。fail でアクセス・書き込みの失敗を再現する。
function fakeBackend(opts = {}) {
  const map = new Map();
  const be = {
    map,
    opts,
    writes: 0,
    getItem(k) {
      if (opts.getThrows) throw new DOMException("denied", "SecurityError");
      return map.has(k) ? map.get(k) : null;
    },
    setItem(k, v) {
      if (opts.quota) throw new DOMException("quota", "QuotaExceededError");
      if (opts.setThrows) throw new Error("write failed");
      if (opts.silentDrop) return; // 書き込みが反映されない異常
      be.writes++;
      map.set(k, String(v));
    },
    removeItem(k) {
      map.delete(k);
    },
  };
  return be;
}
const make = (be, extra = {}) => createStorage({ backend: () => be, appVersion: "9.9.9", ...extra });
const KEY = STORAGE_KEYS.data;

// ---- 自動検証用テストデータ(旧仮データ)から作る保存用データ。順序・ID・グループ関連を保つか確認する ----
const fromTemp = () => seedData({ listMode: "compact" });

const manual = solvedColors();
[manual[0], manual[1]] = [manual[1], manual[0]]; // 各色9枚のまま非センターを入れ替え
const sample = fromTemp();
sample.algorithms[0].command = "R U R' U'\nR’　U2 'あ日本語\"\\/";
sample.algorithms[0].comment = "コメント\n2行目 it's 'quoted' \"dq\" \\ \t tab 😀";
sample.algorithms[1].initial = { mode: "command", command: "F R U\nR'", colors: null };
sample.algorithms[2].initial = { mode: "manual", command: "", colors: manual };
sample.settings = { orientation: { top: 4, front: 0 }, listMode: "detail" };

// 1. 初回起動
{
  const be = fakeBackend();
  const r = make(be).load();
  check("初回起動: 保存データなし → 空の初期データ(グループ0件・手順0件)", r.ok && r.empty && r.data.groups.length === 0 && r.data.algorithms.length === 0);
  check("初回起動: 初期設定は既定の初期方向・簡易表示", eq(r.data.settings, { orientation: { top: 2, front: 0 }, listMode: "compact" }) || eq(r.data.settings, createEmptyData().settings), JSON.stringify(r.data.settings));
  check("初回起動: 読み込みだけでは書き込まない", be.map.size === 0);
  check("初回起動: 空データは構造検証に合格", validateAppData(r.data).ok);
}

// 2. 保存と読み込み
{
  const be = fakeBackend();
  const st = make(be);
  const w = st.save(sample);
  const r = make(be).load();
  check("保存に成功する", w.ok === true, JSON.stringify(w));
  check("保存キーは一元管理された1つだけ", [...be.map.keys()].join() === KEY && KEY === "cubeAlgorithm.data");
  check("保存前後でデータが完全に一致する(ID・順序・グループ関連を含む)", r.ok && !r.empty && eq(r.data, sample));
  check("手順数・グループ数・順序が保たれる", r.data.algorithms.length === sample.algorithms.length && eq(r.data.algorithms.map((a) => a.id), sample.algorithms.map((a) => a.id)) && eq(r.data.groups.map((g) => g.id), sample.groups.map((g) => g.id)));
  check("日本語・改行・アポストロフィ・曲線アポストロフィ・全角空白・引用符・絵文字を含むコマンド/コメントが原文のまま復元", r.data.algorithms[0].command === sample.algorithms[0].command && r.data.algorithms[0].comment === sample.algorithms[0].comment);
  check("初期状態設定(コマンド指定)が復元される", eq(r.data.algorithms[1].initial, sample.algorithms[1].initial));
  check("54マスの色配置が復元される(要素・順序)", eq(r.data.algorithms[2].initial.colors, manual) && r.data.algorithms[2].initial.colors.length === 54);
  check("アプリ設定(初期方向・表示モード)が復元される", eq(r.data.settings, { orientation: { top: 4, front: 0 }, listMode: "detail" }));
  const env = JSON.parse(be.map.get(KEY));
  check("スキーマバージョンとアプリバージョンは別項目で保存される", env.schemaVersion === SCHEMA_VERSION && env.appVersion === "9.9.9" && SCHEMA_VERSION === 2 && "schemaVersion" in env && !("version" in env));
  check("保存内容にグループ名以外の画面状態(下書き・モード等)が含まれない", eq(Object.keys(env).sort(), ["appVersion", "data", "format", "schemaVersion"]) && eq(Object.keys(env.data).sort(), ["algorithms", "groups", "settings"]));
  check("読み込みに成功すると appVersion/schemaVersion が参照できる", r.schemaVersion === SCHEMA_VERSION && r.appVersion === "9.9.9");
}

{
  const be = fakeBackend();
  const legacyData = structuredClone(sample);
  legacyData.groups.forEach((group) => delete group.thumbnail);
  legacyData.algorithms.forEach((algorithm) => delete algorithm.thumbnail);
  const legacyText = JSON.stringify({ ...toEnvelope(sample, "8.0.0"), schemaVersion: 1, data: legacyData });
  be.map.set(KEY, legacyText);
  const storage = make(be);
  const loaded = storage.load();
  const unchanged = be.map.get(KEY) === legacyText && be.writes === 0;
  const migratedDefaults = loaded.data.groups.every((group) => eq(group.thumbnail, createDefaultThumbnailSettings()))
    && loaded.data.algorithms.every((algorithm) => algorithm.thumbnail === null);
  const saved = storage.save(loaded.data);
  const upgraded = JSON.parse(be.map.get(KEY));
  check("schema v1 migration: load時にthumbnail既定値を補い、原文を無書込で保持", loaded.ok && loaded.schemaVersion === 1 && unchanged && migratedDefaults);
  check("schema v1 migration: 次の明示saveでv2 envelopeへ更新", saved.ok && upgraded.schemaVersion === SCHEMA_VERSION && validateAppData(upgraded.data).ok);
}

{
  const be = fakeBackend();
  let nextId = 0;
  const store = createDataStore({ storage: make(be), random: () => `thumb-${++nextId}` });
  const firstGroup = store.addGroup("サムネイルA");
  const secondGroup = store.addGroup("サムネイルB");
  const firstAlgorithm = store.addAlgorithm({ name: "継承手順", groupId: firstGroup.id, command: "R U", comment: "", status: 0, initial: newInitialState() });
  const secondAlgorithm = store.addAlgorithm({ name: "個別手順", groupId: firstGroup.id, command: "F U", comment: "", status: 0, initial: newInitialState() });
  const groupSettings = { kind: "top", colorMode: { mode: "selected", colors: [0, 2] } };
  const destinationSettings = { kind: "cube", colorMode: { mode: "gray", colors: [] } };
  const override = createThumbnailOverride({ kind: "top", colorMode: { mode: "all", colors: [] } }, { top: 0, front: 2 });
  override.colors = Array.from({ length: 54 }, (_, index) => index % 7);
  const groupSaved = store.setGroupThumbnailSettings(firstGroup.id, groupSettings);
  const destinationSaved = store.setGroupThumbnailSettings(secondGroup.id, destinationSettings);
  const individualSaved = store.setAlgorithmThumbnailOverride(secondAlgorithm.id, override);
  const legacyDraft = { ...store.getAlgorithm(secondAlgorithm.id) };
  delete legacyDraft.thumbnail;
  legacyDraft.comment = "旧フォームdraft";
  const omittedThumbnailEdit = store.updateAlgorithm(secondAlgorithm.id, legacyDraft);
  const omittedThumbnailPreserved = eq(store.getAlgorithm(secondAlgorithm.id).thumbnail, override);
  const explicitClear = store.updateAlgorithm(secondAlgorithm.id, { ...store.getAlgorithm(secondAlgorithm.id), thumbnail: null });
  const explicitClearApplied = store.getAlgorithm(secondAlgorithm.id).thumbnail === null;
  const explicitSet = store.updateAlgorithm(secondAlgorithm.id, { ...store.getAlgorithm(secondAlgorithm.id), thumbnail: override });
  const explicitSetApplied = eq(store.getAlgorithm(secondAlgorithm.id).thumbnail, override);
  const retainedEdit = store.updateAlgorithm(secondAlgorithm.id, { ...store.getAlgorithm(secondAlgorithm.id), comment: "個別設定保持" });
  const movedOverride = store.updateAlgorithm(secondAlgorithm.id, { ...store.getAlgorithm(secondAlgorithm.id), groupId: secondGroup.id });
  const movedInherited = store.updateAlgorithm(firstAlgorithm.id, { ...store.getAlgorithm(firstAlgorithm.id), groupId: secondGroup.id });
  const preservedOverride = store.getAlgorithm(secondAlgorithm.id).thumbnail;
  const reloadedBeforeReset = createDataStore({ storage: make(be) });
  const resetOverride = store.setAlgorithmThumbnailOverride(secondAlgorithm.id, null);
  const data = store.getData();
  const reloadedAfterReset = createDataStore({ storage: make(be) });
  const firstMoved = data.algorithms.find((algorithm) => algorithm.id === firstAlgorithm.id);
  check("サムネイルstore: group標準と個別54色/向きを保存し、編集・group移動でも個別値を保持", groupSaved.ok && destinationSaved.ok && individualSaved.ok
    && omittedThumbnailEdit.ok && omittedThumbnailPreserved && explicitClear.ok && explicitClearApplied && explicitSet.ok && explicitSetApplied
    && retainedEdit.ok && movedOverride.ok && movedInherited.ok && eq(preservedOverride, override) && firstMoved.thumbnail === null
    && reloadedBeforeReset.getAlgorithm(secondAlgorithm.id).thumbnail.colors[0] === 0);
  check("サムネイルstore: 個別解除後は移動先group標準を継承し、再起動後も復元", resetOverride.ok
    && reloadedAfterReset.getAlgorithm(secondAlgorithm.id).thumbnail === null && reloadedAfterReset.getAlgorithm(firstAlgorithm.id).thumbnail === null
    && data.groups.find((group) => group.id === secondGroup.id).thumbnail.kind === "cube"
    && reloadedAfterReset.getData().groups.find((group) => group.id === firstGroup.id).thumbnail.colorMode.mode === "selected");

  const rawBeforeFailure = be.map.get(KEY);
  const beforeFailure = store.getData();
  be.opts.quota = true;
  const failed = store.setGroupThumbnailSettings(firstGroup.id, destinationSettings);
  check("サムネイルstore: 保存失敗ではgroup設定・working/persisted・保存原文を維持", !failed.ok && failed.kind === "save"
    && eq(store.getData(), beforeFailure) && be.map.get(KEY) === rawBeforeFailure);
}

// 3. 空データ
{
  const be = fakeBackend();
  const st = make(be);
  const w = st.save(createEmptyData());
  const r = make(be).load();
  check("空のデータの保存と復元(保存済みの空は「初回」ではない)", w.ok && r.ok && !r.empty && eq(r.data, createEmptyData()));
}

{
  const be = fakeBackend();
  make(be).save(seedData({ listMode: "detail" }));
  const store = createDataStore({ storage: make(be) });
  const selected = store.setListMode("thumbnail");
  const reloaded = createDataStore({ storage: make(be) });
  check("図示一覧モードは既存表示設定と同じ経路で永続化・再読込される", selected.ok && selected.changed
    && reloaded.getListMode() === "thumbnail" && JSON.parse(be.map.get(KEY)).data.settings.listMode === "thumbnail");
}

// 4. 副作用なし
{
  const be = fakeBackend();
  const st = make(be);
  const data = structuredClone(sample);
  st.save(data);
  data.algorithms[0].name = "変更した";
  data.algorithms[2].initial.colors[5] = 0;
  data.groups.pop();
  const r1 = st.load();
  check("保存後に呼び出し側のデータを変更しても保存内容は変わらない", r1.data.algorithms[0].name === sample.algorithms[0].name && eq(r1.data.algorithms[2].initial.colors, manual) && r1.data.groups.length === sample.groups.length);
  r1.data.algorithms[0].name = "読込結果を変更";
  r1.data.settings.orientation.top = 1;
  const r2 = st.load();
  check("読み込み結果を変更しても保存内容・次回の読み込みに影響しない", r2.data.algorithms[0].name === sample.algorithms[0].name && r2.data.settings.orientation.top === 4);
}

// 5. 不正なJSON・構造・バージョン。既存データを書き換えない
{
  const cases = [
    ["不正なJSON", "{not json", ERROR_CODES.INVALID_JSON],
    ["空文字列", "", ERROR_CODES.INVALID_JSON],
    ["配列(外枠が不正)", "[]", ERROR_CODES.INVALID_STRUCTURE],
    ["null", "null", ERROR_CODES.INVALID_STRUCTURE],
    ["formatなし", JSON.stringify({ schemaVersion: 1, data: createEmptyData() }), ERROR_CODES.INVALID_STRUCTURE],
    ["schemaVersionなし", JSON.stringify({ format: "cube-algorithm-data", data: createEmptyData() }), ERROR_CODES.INVALID_STRUCTURE],
    ["未対応の新しいバージョン(3)", JSON.stringify({ ...toEnvelope(sample, "x"), schemaVersion: 3 }), ERROR_CODES.UNSUPPORTED_VERSION],
    ["未対応の古いバージョン(0)", JSON.stringify({ ...toEnvelope(sample, "x"), schemaVersion: 0 }), ERROR_CODES.UNSUPPORTED_VERSION],
    ["バージョンが文字列", JSON.stringify({ ...toEnvelope(sample, "x"), schemaVersion: "1" }), ERROR_CODES.UNSUPPORTED_VERSION],
    ["dataがない", JSON.stringify({ format: "cube-algorithm-data", schemaVersion: 1 }), ERROR_CODES.INVALID_STRUCTURE],
  ];
  const mut = (fn) => {
    const e = toEnvelope(sample, "x");
    fn(e.data);
    return JSON.stringify(e);
  };
  cases.push(
    ["手順のグループ参照が存在しない", mut((d) => (d.algorithms[0].groupId = "none")), ERROR_CODES.INVALID_STRUCTURE],
    ["手順IDの重複", mut((d) => (d.algorithms[1].id = d.algorithms[0].id)), ERROR_CODES.INVALID_STRUCTURE],
    ["グループIDの重複", mut((d) => (d.groups[1].id = d.groups[0].id)), ERROR_CODES.INVALID_STRUCTURE],
    ["手順名の重複", mut((d) => (d.algorithms[1].name = d.algorithms[0].name)), ERROR_CODES.INVALID_STRUCTURE],
    ["習得状況が範囲外", mut((d) => (d.algorithms[0].status = 3)), ERROR_CODES.INVALID_STRUCTURE],
    ["コマンドが文字列でない", mut((d) => (d.algorithms[0].command = 5)), ERROR_CODES.INVALID_STRUCTURE],
    ["初期状態の設定方式が不正", mut((d) => (d.algorithms[0].initial.mode = "x")), ERROR_CODES.INVALID_STRUCTURE],
    ["色配置が53マス", mut((d) => (d.algorithms[2].initial.colors = d.algorithms[2].initial.colors.slice(1))), ERROR_CODES.INVALID_STRUCTURE],
    ["色配置の各色が9枚でない", mut((d) => (d.algorithms[2].initial.colors[0] = 5)), ERROR_CODES.INVALID_STRUCTURE],
    ["色配置のセンターが鏡像", mut((d) => (d.algorithms[2].initial.colors[4] = d.algorithms[2].initial.colors[13])), ERROR_CODES.INVALID_STRUCTURE],
    ["初期方向が不正(正面=上面)", mut((d) => (d.settings.orientation = { top: 0, front: 0 })), ERROR_CODES.INVALID_STRUCTURE],
    ["表示モードが不正", mut((d) => (d.settings.listMode = "x")), ERROR_CODES.INVALID_STRUCTURE],
    ["groupサムネイル種類が不正", mut((d) => (d.groups[0].thumbnail.kind = "invalid")), ERROR_CODES.INVALID_STRUCTURE],
    ["group選択色の重複", mut((d) => (d.groups[0].thumbnail.colorMode = { mode: "selected", colors: [1, 1] })), ERROR_CODES.INVALID_STRUCTURE],
    ["個別サムネイル向きが不正", mut((d) => (d.algorithms[0].thumbnail = { kind: "top", colorMode: { mode: "all", colors: [] }, orientation: { top: 2, front: 2 }, colors: null })), ERROR_CODES.INVALID_STRUCTURE],
    ["個別サムネイルsnapshotが54値でない", mut((d) => (d.algorithms[0].thumbnail = { kind: "top", colorMode: { mode: "all", colors: [] }, orientation: null, colors: Array(53).fill(0) })), ERROR_CODES.INVALID_STRUCTURE],
    ["groupsが配列でない", mut((d) => (d.groups = {})), ERROR_CODES.INVALID_STRUCTURE],
  );
  for (const [name, raw, code] of cases) {
    const be = fakeBackend();
    be.map.set(KEY, raw);
    const st = make(be);
    const r = st.load();
    check(`検出: ${name} → ${code}`, !r.ok && r.error.code === code && r.error.message.length > 0, JSON.stringify(r.error));
    check(`  既存の保存データは変更されない(${name})`, be.map.get(KEY) === raw && be.map.size === 1);
    const w = st.save(createEmptyData());
    check(`  読み込み異常のまま通常の保存で上書きしない(${name})`, !w.ok && w.error.code === ERROR_CODES.BLOCKED_BY_LOAD_ERROR && be.map.get(KEY) === raw);
  }
  // 明示的な force のみ上書き可能
  const be = fakeBackend();
  be.map.set(KEY, "{broken");
  const st = make(be);
  st.load();
  const f = st.save(createEmptyData(), { force: true });
  check("force 指定(明示操作)でのみ破損データを置き換えられ、以後は通常保存が可能", f.ok && make(be).load().ok && st.save(createEmptyData()).ok);
}

// 6. 不正データの保存拒否
{
  const be = fakeBackend();
  const st = make(be);
  st.save(sample);
  const before = be.map.get(KEY);
  const bad = structuredClone(sample);
  bad.algorithms[0].groupId = "ghost";
  const w = st.save(bad);
  check("不正なデータの保存は拒否され、既存の保存データは変更されない", !w.ok && w.error.code === ERROR_CODES.INVALID_DATA && be.map.get(KEY) === before);
  check("null/文字列/空配列の保存も拒否", [null, "x", [], 5, undefined].every((v) => st.save(v).error?.code === ERROR_CODES.INVALID_DATA) && be.map.get(KEY) === before);
}

// 7. localStorage の失敗
{
  const be = fakeBackend({ getThrows: true });
  const st = make(be);
  const r = st.load();
  const w = st.save(sample);
  check("localStorageにアクセスできない: 読み込みは ACCESS_FAILED を返し例外を投げない", !r.ok && r.error.code === ERROR_CODES.ACCESS_FAILED);
  check("localStorageにアクセスできない: 保存も失敗として返す(成功扱いしない)", !w.ok);
  check("localStorage自体が存在しない(undefined)でも例外にならない", (() => { const s = createStorage({ backend: () => undefined }); return s.load().error.code === ERROR_CODES.ACCESS_FAILED && !s.save(sample).ok; })());
  check("backend取得で例外が出ても例外にならない", (() => { const s = createStorage({ backend: () => { throw new Error("SecurityError"); } }); return s.load().error.code === ERROR_CODES.ACCESS_FAILED; })());
}
{
  const be = fakeBackend();
  const st = make(be);
  st.save(sample);
  const before = be.map.get(KEY);
  be.opts.quota = true;
  const bigger = structuredClone(sample);
  bigger.algorithms[0].comment += "追加";
  const w = st.save(bigger);
  check("保存容量超過: QUOTA_EXCEEDED を返し、保存成功として扱わない", !w.ok && w.error.code === ERROR_CODES.QUOTA_EXCEEDED && w.error.message.includes("容量"));
  check("保存容量超過: 既存の保存データは変更されず、読み込める", be.map.get(KEY) === before && eq(make(be).load().data, sample));
  be.opts.quota = false;
  be.opts.setThrows = true;
  const w2 = st.save(bigger);
  check("書き込み例外: WRITE_FAILED を返し既存データは変更されない", !w2.ok && w2.error.code === ERROR_CODES.WRITE_FAILED && be.map.get(KEY) === before);
  be.opts.setThrows = false;
  be.opts.silentDrop = true;
  const w3 = st.save(bigger);
  check("書き込みが反映されない場合(読み戻し不一致)も失敗として扱い、既存データを維持", !w3.ok && w3.error.code === ERROR_CODES.WRITE_FAILED && be.map.get(KEY) === before);
  be.opts.silentDrop = false;
  check("障害解消後は保存できる(失敗後に状態が壊れない)", st.save(bigger).ok && make(be).load().data.algorithms[0].comment.endsWith("追加"));
}
{
  // 初回(保存なし)で書き込み失敗 → キーが残らない
  const be = fakeBackend({ quota: true });
  const w = make(be).save(sample);
  check("初回保存で容量超過: 失敗を返し、キーを作らない", !w.ok && be.map.size === 0);
}

// 8. 仮データ・キーの分離
{
  const be = fakeBackend();
  const custom = createStorage({ backend: () => be, key: "test.cubeAlgorithm.data" });
  custom.save(sample);
  check("検証用のキーは本番キーと分離でき、本番キーに混入しない", be.map.has("test.cubeAlgorithm.data") && !be.map.has(KEY));
  check("テストデータ(旧仮データ)の内容は保存データの構造検証に合格する(12手順・4グループ)", validateAppData(fromTemp()).ok && sample.algorithms.length === 12 && sample.groups.length === 4);
}

// ===== STEP 5-2: 本番ストア(data-store.js)のグループ管理 =====
{
  const mk = (be, random) => createDataStore({ storage: make(be), random });
  const seeded = (listMode = "detail") => {
    const be = fakeBackend();
    make(be).save(seedData({ listMode }));
    be.writes = 0;
    return be;
  };
  const persistedOf = (be) => make(be).load().data;
  const names = (st) => st.listGroups().map((g) => g.name);

  // 初期方向と一覧表示モードだけを独立して永続化する。
  {
    const be = seeded("detail");
    const st = mk(be);
    const before = persistedOf(be);
    const orientation = st.updateSettings({ orientation: { top: 4, front: 0 } });
    const afterOrientation = persistedOf(be);
    const orientationWrites = be.writes;
    const sameOrientation = st.updateSettings({ orientation: { top: 4, front: 0 } });
    const sameOrientationWrites = be.writes;
    const mode = st.setListMode("compact");
    const modeWrites = be.writes;
    const sameMode = st.setListMode("compact");
    const invalidOrientation = st.updateSettings({ orientation: { top: 4, front: 4 } });
    const invalidMode = st.setListMode("unknown");
    const saved = persistedOf(be);
    const restarted = mk(be);
    check("5-6 初期方向を1回で保存し、既存の手順・グループ・一覧表示モードを維持", orientation.ok && orientation.changed && eq(afterOrientation.settings, { orientation: { top: 4, front: 0 }, listMode: "detail" }) && eq(afterOrientation.groups, before.groups) && eq(afterOrientation.algorithms, before.algorithms) && orientationWrites === 1);
    check("5-6 同じ初期方向の保存は書き込まない", sameOrientation.ok && sameOrientation.changed === false && sameOrientationWrites === orientationWrites);
    check("5-6 表示モードを即時保存し、新しいストアでも復元", mode.ok && mode.changed && sameMode.ok && sameMode.changed === false && be.writes === modeWrites && eq(restarted.getSettings(), { orientation: { top: 4, front: 0 } }) && restarted.getListMode() === "compact");
    check("5-6 設定保存は初期方向と表示モードだけを変更し、他のデータと設定形式を維持", eq(saved.groups, before.groups) && eq(saved.algorithms, before.algorithms) && eq(saved.settings, { orientation: { top: 4, front: 0 }, listMode: "compact" }) && eq(Object.keys(saved.settings).sort(), ["listMode", "orientation"]));
    check("5-6 不正な初期方向・表示モードは拒否し保存しない", !invalidOrientation.ok && invalidOrientation.kind === "validation" && !invalidMode.ok && invalidMode.kind === "validation" && be.writes === modeWrites && eq(persistedOf(be), saved));
  }
  {
    const be = seeded();
    const st = mk(be);
    const rawBefore = be.map.get(KEY);
    be.opts.quota = true;
    const failedOrientation = st.updateSettings({ orientation: { top: 1, front: 2 } });
    const failedMode = st.setListMode("compact");
    check("5-6 保存失敗では初期方向・表示モード・永続データを維持し日本語エラーを返す", !failedOrientation.ok && failedOrientation.kind === "save" && failedOrientation.error.includes("保存できませんでした") && !failedMode.ok && failedMode.kind === "save" && st.getSettings().orientation.top === 2 && st.getSettings().orientation.front === 0 && st.getListMode() === "detail" && be.map.get(KEY) === rawBefore);
    be.opts.quota = false;
    const retryOrientation = st.updateSettings({ orientation: { top: 1, front: 2 } });
    const retryMode = st.setListMode("compact");
    check("5-6 障害解消後の再試行で両設定を保存し、新しいストアで復元", retryOrientation.ok && retryMode.ok && eq(mk(be).getSettings(), { orientation: { top: 1, front: 2 } }) && mk(be).getListMode() === "compact");
  }
  {
    const be = fakeBackend();
    const data = seedData();
    const first = solvedColors();
    [first[0], first[1]] = [first[1], first[0]];
    const otherCenters = orientationFaces({ top: 0, front: 1 });
    const second = rotateColorsToCenters(first, otherCenters);
    data.algorithms[0].initial = { mode: "manual", command: "M2", colors: first };
    data.algorithms[1].initial = { mode: "manual", command: "x y", colors: second };
    make(be).save(data);
    const st = mk(be);
    const before = st.snapshotPersisted();
    const target = orientationFaces({ top: 4, front: 0 });
    const expected = before.algorithms.map((algorithm) => algorithm.initial.colors === null ? null : rotateColorsToCenters(algorithm.initial.colors, target));
    const changed = st.updateSettings({ orientation: { top: 4, front: 0 } });
    const saved = st.snapshotPersisted();
    const restored = mk(be);
    check("8 Q76: 複数の登録色配置を各自のセンター方向から新方向へ回転し、各色9枚を維持", changed.ok && saved.algorithms.slice(0, 2).every((algorithm, index) => eq(algorithm.initial.colors, expected[index]) && isValidColorLayout(algorithm.initial.colors) && countColors(algorithm.initial.colors).every((count) => count === 9)));
    check("8 Q76: 回転以外の手順データ・原コマンド・初期コマンド・順序を維持して保存復元", saved.algorithms.every((algorithm, index) => algorithm.initial.command === before.algorithms[index].initial.command && algorithm.command === before.algorithms[index].command && algorithm.name === before.algorithms[index].name) && eq(restored.snapshotPersisted(), saved));

    const failureBackend = fakeBackend();
    make(failureBackend).save(data);
    const failureStore = mk(failureBackend);
    const raw = failureBackend.map.get(KEY);
    const original = failureStore.snapshotPersisted();
    failureBackend.opts.quota = true;
    const failed = failureStore.updateSettings({ orientation: { top: 4, front: 0 } });
    check("8 Q76: 保存失敗では設定・全色配置・永続データを一切変更しない", !failed.ok && failed.kind === "save" && eq(failureStore.snapshotPersisted(), original) && failureBackend.map.get(KEY) === raw);
  }

  // 初回起動
  {
    const be = fakeBackend();
    const st = mk(be);
    check("5-2 初回起動: グループ0件・手順0件・読み込みエラーなし・設定は既定値・書き込みなし", st.listGroups().length === 0 && st.countAlgorithms() === 0 && st.getLoadError() === null && st.getListMode() === "compact" && eq(st.getSettings(), { orientation: { top: 2, front: 0 } }) && be.writes === 0);
  }

  // 習得状況の即時保存
  {
    const be = seeded();
    const st = mk(be);
    const before = st.getAlgorithm("tmp-a1");
    const writesBefore = be.writes;
    const first = st.cycleStatus("tmp-a1");
    const second = st.cycleStatus("tmp-a1");
    const third = st.cycleStatus("tmp-a1");
    const persisted = persistedOf(be).algorithms.find((a) => a.id === "tmp-a1");
    check("5-4 statusは未習→練習中→習得済→未習を1回ずつ即時保存", first.ok && second.ok && third.ok && st.getAlgorithm("tmp-a1").status === 2 && persisted.status === 2 && be.writes === writesBefore + 3);
    check("5-4 statusだけを更新し、他フィールド・他手順・自由順を維持", eq({ ...persisted, status: before.status }, before) && eq(persistedOf(be).algorithms.map((a) => a.id), seedData().algorithms.map((a) => a.id)) && persistedOf(be).algorithms.find((a) => a.id === "tmp-a2").status === seedData().algorithms.find((a) => a.id === "tmp-a2").status);
    const restarted = mk(be);
    check("5-4 新しいストアで保存済みstatusを復元", restarted.getAlgorithm("tmp-a1").status === 2 && restarted.getAlgorithm("tmp-a2").status === seedData().algorithms.find((a) => a.id === "tmp-a2").status);
    const writes = be.writes;
    const missing = st.cycleStatus("missing");
    check("5-4 存在しない手順IDは拒否し保存しない", !missing.ok && missing.kind === "validation" && be.writes === writes);
  }

  // 追加
  {
    const be = fakeBackend();
    const st = mk(be);
    const r1 = st.addGroup("　日本語のグループ　");
    const r2 = st.addGroup("OLL");
    const r3 = st.addGroup("PLL");
    check("5-2 グループ追加(前後の全角空白を除去)・複数追加・追加順", r1.ok && r2.ok && r3.ok && eq(names(st), ["日本語のグループ", "OLL", "PLL"]));
    const ids = st.listGroups().map((g) => g.id);
    check("5-2 IDは一意で、返り値のidと一致する", new Set(ids).size === 3 && ids[0] === r1.id && ids[2] === r3.id && ids.every((i) => /^g-.+/.test(i)));
    const st2 = mk(be);
    check("5-2 追加後の再起動(新しいストア)でも同じグループ・順序・ID・日本語名を復元", eq(st2.listGroups(), st.listGroups()));
    const w = be.writes;
    const bads = [st.addGroup(""), st.addGroup("   "), st.addGroup("\u3000"), st.addGroup("OLL"), st.addGroup("　OLL　")];
    check("5-2 空の名前・重複名(前後空白込み)を拒否し、保存もしない", bads.every((b) => !b.ok && b.kind === "validation" && b.error) && be.writes === w && st.listGroups().length === 3);
  }

  // 名前変更
  {
    const be = seeded();
    const st = mk(be);
    const before = st.listGroups();
    const algosBefore = st.listAlgorithms().map((a) => [a.id, a.groupId]);
    const r = st.renameGroup("tmp-g2", "PLL改");
    const after = st.listGroups();
    check("5-2 名前変更: 名前だけ変わり、ID・自由並び順・手順数を維持", r.ok && eq(after.map((g) => g.id), before.map((g) => g.id)) && eq(names(st), ["OLL", "PLL改", "F2L", "その他"]) && eq(after.map((g) => g.count), before.map((g) => g.count)));
    check("5-2 名前変更: 所属する手順との関連を維持(手順を変更しない)", eq(st.listAlgorithms().map((a) => [a.id, a.groupId]), algosBefore) && st.listAlgorithms({ groupId: "tmp-g2" }).every((a) => a.groupName === "PLL改") && st.getGroup("tmp-g2").count === 3);
    const p = persistedOf(be);
    check("5-2 名前変更を永続保存(再起動後も維持)。手順・設定は保存内容が変わらない", eq(mk(be).listGroups().map((g) => g.name), ["OLL", "PLL改", "F2L", "その他"]) && eq(p.algorithms, seedData().algorithms) && eq(p.settings, seedData().settings));
    const w = be.writes;
    const rs = [st.renameGroup("tmp-g2", ""), st.renameGroup("tmp-g2", "OLL"), st.renameGroup("tmp-g2", "　F2L"), st.renameGroup("none", "x")];
    check("5-2 名前変更で空・重複・存在しないIDを拒否し、保存しない", rs.every((x) => !x.ok) && be.writes === w && st.getGroup("tmp-g2").name === "PLL改");
    check("5-2 自分自身と同じ名前への変更は可", st.renameGroup("tmp-g2", "PLL改").ok);
  }

  // 削除
  {
    const be = seeded();
    const st = mk(be);
    const others = st.listAlgorithms().filter((a) => a.groupId !== "tmp-g3").map((a) => a.id);
    const r = st.deleteGroup("tmp-g3");
    check("5-2 グループ削除: 所属する手順(3件)も同時に削除し、他グループ・他の手順に影響しない", r.ok && eq(names(st), ["OLL", "PLL", "その他"]) && eq(st.listAlgorithms().map((a) => a.id), others) && st.countAlgorithms() === 9);
    check("5-2 グループと所属手順の削除は1回の保存で確定(途中状態なし)", be.writes === 1 && persistedOf(be).algorithms.length === 9 && persistedOf(be).groups.length === 3);
    check("5-2 削除後の再起動でも削除結果を維持・保存データが構造検証に合格", eq(names(mk(be)), ["OLL", "PLL", "その他"]) && validateAppData(persistedOf(be)).ok);
    check("5-2 存在しないIDの削除は失敗を返し保存しない", !st.deleteGroup("none").ok && be.writes === 1);
    for (const id of ["tmp-g1", "tmp-g2", "tmp-g4"]) st.deleteGroup(id);
    const e = mk(be);
    check("5-2 空のグループ一覧の保存と復元(空は初回起動扱いではなく保存済み)", e.listGroups().length === 0 && e.countAlgorithms() === 0 && make(be).load().empty === false);
  }

  // 並び替え
  {
    const be = seeded();
    const st = mk(be);
    const w0 = be.writes;
    const r0 = st.moveGroup("tmp-g1", -1);
    const r1 = st.moveGroup("tmp-g4", 1);
    check("5-2 先頭の上へ・末尾の下へは何もしない(保存もしない)", r0.ok && !r0.changed && r1.ok && !r1.changed && be.writes === w0 && eq(names(st), ["OLL", "PLL", "F2L", "その他"]));
    st.moveGroup("tmp-g1", 1);
    st.moveGroup("tmp-g4", -1);
    check("5-2 上下に移動(あるべき順序)・他のデータ(ID・手順)不変", eq(names(st), ["PLL", "OLL", "その他", "F2L"]) && st.countAlgorithms() === 12);
    check("5-2 並び替えを永続保存(再起動後も維持)", eq(names(mk(be)), ["PLL", "OLL", "その他", "F2L"]) && be.writes === 2);
  }

  // 任意位置のグループ並び替えはID集合を検証し、1回だけ保存する。
  {
    const be = seeded();
    const st = mk(be);
    const originalAlgorithms = st.listAlgorithms();
    const originalIds = st.listGroups().map((group) => group.id);
    const writes = be.writes;
    const same = st.reorderGroups(originalIds);
    const invalid = [st.reorderGroups(["tmp-g1", "tmp-g1", "tmp-g3", "tmp-g4"]), st.reorderGroups(["tmp-g1", "tmp-g3", "tmp-g4"]), st.reorderGroups(["tmp-g1", "tmp-g3", "tmp-g4", "missing"])];
    check("5-5 グループ並び替え: 同じ順序・不正なID集合は保存しない", same.ok && same.changed === false && invalid.every((result) => !result.ok && result.kind === "validation") && be.writes === writes);
    const order = ["tmp-g4", "tmp-g2", "tmp-g1", "tmp-g3"];
    const moved = st.reorderGroups(order);
    check("5-5 グループ並び替え: 任意順を1回で保存しID・手順順・所属関連を維持", moved.ok && moved.changed && eq(st.listGroups().map((group) => group.id), order) && eq(st.listAlgorithms(), originalAlgorithms) && be.writes === writes + 1);
    check("5-5 グループ並び替え: 新しいストアでも順序を復元", eq(mk(be).listGroups().map((group) => group.id), order));
    const failureBe = fakeBackend();
    make(failureBe).save(seedData());
    failureBe.writes = 0;
    failureBe.opts.quota = true;
    const failureStore = mk(failureBe);
    const before = failureBe.map.get(KEY);
    const failed = failureStore.reorderGroups(order);
    check("5-5 グループ並び替え: 保存失敗では順序と保存データを維持し再試行できる", !failed.ok && failed.kind === "save" && eq(failureStore.listGroups().map((group) => group.id), originalIds) && failureBe.map.get(KEY) === before && ((failureBe.opts.quota = false), failureStore.reorderGroups(order).ok) && eq(mk(failureBe).listGroups().map((group) => group.id), order));
  }

  // statusは操作ごとに保存し、設定だけはグループ保存へ混入させない
  {
    const be = seeded();
    const st = mk(be);
    const a = st.getAlgorithm("tmp-a1");
    const added = st.addAlgorithm({ ...a, name: "グループ保存前に登録した手順", groupId: "tmp-g1", status: 0 });
    const statusChange = st.cycleStatus("tmp-a2");
    st.updateSettings({ orientation: { top: 4, front: 0 } });
    st.setListMode("compact");
    st.addGroup("新しいグループ");
    st.moveGroup("tmp-g2", -1);
    const p = persistedOf(be);
    check("5-2/5-3 グループ保存は確定済み手順・設定・表示モードを維持", added.ok && statusChange.ok && p.algorithms.length === 13 && p.algorithms.some((x) => x.id === added.id) && p.algorithms.find((x) => x.id === "tmp-a2").status === 2 && eq(p.settings, { orientation: { top: 4, front: 0 }, listMode: "compact" }) && p.groups.length === 5);
    check("5-4/5-6 習得状況と設定はそれぞれ即時保存され、workingと一致", st.countAlgorithms() === 13 && st.getListMode() === "compact" && st.getSettings().orientation.top === 4 && st.getAlgorithm("tmp-a2").status === 2);
    st.deleteGroup("tmp-g1");
    const p2 = persistedOf(be);
    check("5-2 グループ削除はメモリ上の手順も含めて所属手順を消し、保存済みは他手順を保持", st.countAlgorithms() === 8 && p2.algorithms.length === 8 && !st.listAlgorithms().some((x) => x.groupId === "tmp-g1"));
    check("5-2 読み込み結果(ストアからの取得)を変更してもストア・保存内容に影響しない", (() => { const g = st.listGroups(); g[0].name = "改ざん"; const al = st.getAlgorithm("tmp-a3"); al.name = "x"; return st.listGroups()[0].name !== "改ざん" && st.getAlgorithm("tmp-a3").name === "PLL Ua"; })());
  }

  // 保存失敗
  {
    const ops = [
      ["追加", (st) => st.addGroup("失敗グループ")],
      ["名前変更", (st) => st.renameGroup("tmp-g2", "変更しようとした名前")],
      ["削除", (st) => st.deleteGroup("tmp-g3")],
      ["並び替え", (st) => st.moveGroup("tmp-g1", 1)],
    ];
    for (const [label, op] of ops) {
      for (const [mode, code] of [["quota", ERROR_CODES.QUOTA_EXCEEDED], ["setThrows", ERROR_CODES.WRITE_FAILED], ["silentDrop", ERROR_CODES.WRITE_FAILED]]) {
        const be = seeded();
        const st = mk(be);
        const rawBefore = be.map.get(KEY);
        const groupsBefore = st.listGroups();
        const algosBefore = st.listAlgorithms();
        be.opts[mode] = true;
        const r = op(st);
        check(`5-2 保存失敗(${mode}): ${label}は失敗を返し、日本語メッセージを持ち、成功扱いしない`, !r.ok && r.kind === "save" && /[\u3040-\u30ff]/.test(r.error) && r.error.includes("保存できませんでした") && r.error.includes("もう一度"), JSON.stringify(r));
        check(`5-2 保存失敗(${mode}): ${label}で確定済みデータ・手順・保存済みデータを変更しない`, eq(st.listGroups(), groupsBefore) && eq(st.listAlgorithms(), algosBefore) && be.map.get(KEY) === rawBefore);
        be.opts[mode] = false;
        const retry = op(st);
        check(`5-2 保存失敗(${mode}): ${label}は障害解消後に再試行でき、永続保存される`, retry.ok && be.map.get(KEY) !== rawBefore && eq(mk(be).listGroups(), st.listGroups()));
      }
    }
    const be = seeded();
    const st = mk(be);
    be.opts.getThrows = true;
    const r = st.addGroup("x");
    check("5-2 localStorageにアクセスできない状態でも追加は失敗を返し(例外なし)、メモリを変更しない", !r.ok && r.kind === "save" && st.listGroups().length === 4);
  }

  // 起動時の読み込みエラー
  {
    const good = JSON.stringify(toEnvelope(seedData(), "x"));
    const cases = [
      ["不正なJSON", "{broken", ERROR_CODES.INVALID_JSON],
      ["不正なデータ構造", good.replace('"groupId":"tmp-g1"', '"groupId":"zzz"'), ERROR_CODES.INVALID_STRUCTURE],
      ["未対応スキーマバージョン", good.replace(`"schemaVersion":${SCHEMA_VERSION}`, '"schemaVersion":99'), ERROR_CODES.UNSUPPORTED_VERSION],
    ];
    for (const [name, raw, code] of cases) {
      const be = fakeBackend();
      be.map.set(KEY, raw);
      const st = mk(be);
      const e = st.getLoadError();
      check(`5-2 読み込みエラー(${name}): ${code}を保持し、空データとして扱わない`, e?.code === code && e.message.length > 0 && st.listGroups().length === 0);
      const ops = [st.addGroup("x"), st.renameGroup("tmp-g1", "x"), st.deleteGroup("tmp-g1"), st.moveGroup("tmp-g1", 1)];
      check(`5-2 読み込みエラー(${name}): グループの変更操作を拒否し、保存データを変更・削除・初期化しない`, ops.filter((o) => o.kind === "locked").length >= 2 && ops.every((o) => !o.ok || o.changed === false) && be.map.get(KEY) === raw && be.writes === 0);
      be.map.set(KEY, good); // 原因を解消
      st.retryLoad();
      check(`5-2 読み込みエラー(${name}): 再試行で正常なデータを読み込め、変更操作も再び可能`, st.getLoadError() === null && st.listGroups().length === 4 && st.addGroup("再試行後").ok);
    }
    const be = fakeBackend({ getThrows: true });
    const st = mk(be);
    check("5-2 読み込みアクセス失敗: ACCESS_FAILEDを保持し、再試行で回復できる", st.getLoadError()?.code === ERROR_CODES.ACCESS_FAILED && ((be.opts.getThrows = false), st.retryLoad(), st.getLoadError() === null));
  }

  // ID生成
  {
    const be = fakeBackend();
    const seq = ["dup", "dup", "dup", "uniq"];
    const st = mk(be, () => seq.shift() ?? "z");
    const a = st.addGroup("A");
    const b = st.addGroup("B");
    check("5-2 既存IDと衝突するときは作り直す(重複しない)", a.ok && b.ok && a.id === "g-dup" && b.id === "g-uniq" && a.id !== b.id);
    check("5-2 generateId: 試行しても一意なIDを作れない場合は例外", (() => { try { generateId("g", new Set(["g-x"]), () => "x"); return false; } catch { return true; } })());
    const withUuid = randomToken({ randomUUID: () => "11111111-2222-3333-4444-555555555555" });
    const withGrv = randomToken({ getRandomValues: (u) => u.fill(171) });
    const throwUuid = randomToken({ randomUUID: () => { throw new Error("insecure"); }, getRandomValues: (u) => u.fill(1) });
    const none = Array.from({ length: 2000 }, () => randomToken(null));
    check("5-2 ID生成: randomUUIDあり / getRandomValuesのみ / randomUUIDが例外 / cryptoなし(HTTP・LAN)でも動作し、cryptoなしでも重複しない", withUuid === "11111111-2222-3333-4444-555555555555" && withGrv === "ab".repeat(16) && throwUuid === "01".repeat(16) && new Set(none).size === 2000 && none.every((t) => /^[0-9a-z]+$/.test(t)));
    check("5-2 実際の環境のIDはURLで安全な文字だけ", /^[0-9a-z-]+$/.test(randomToken()));
  }

  // ===== STEP 5-3: 手順CRUD・自由並び順の永続保存 =====
  {
    const be = seeded();
    const st = mk(be);
    const original = "R　U\nR’ U’";
    const draft = { name: "  新規手順  ", groupId: "tmp-g2", command: original, comment: "日本語\nコメント", status: 0, initial: { mode: "command", command: "F　R’\nU", colors: null } };
    const added = st.addAlgorithm(draft);
    const saved = persistedOf(be);
    check("5-3 新規登録: 一意ID・名前trim・指定group・原文・コメント・初期状態を保存", added.ok && /^a-[A-Za-z0-9-]+$/.test(added.id) && saved.algorithms.at(-1).id === added.id && saved.algorithms.at(-1).name === "新規手順" && saved.algorithms.at(-1).groupId === "tmp-g2" && saved.algorithms.at(-1).command === original && saved.algorithms.at(-1).comment === "日本語\nコメント" && eq(saved.algorithms.at(-1).initial, draft.initial));
    check("5-3 新規登録: 初期習得状況は未習、末尾に追加し所属件数・全件数を更新", saved.algorithms.at(-1).status === 0 && st.listAlgorithms().at(-1).id === added.id && st.getGroup("tmp-g2").count === 4 && st.countAlgorithms() === 13);
    check("5-3 新規登録: 新しいストアでも内容・原文・順序を復元", eq(mk(be).getAlgorithm(added.id), st.getAlgorithm(added.id)) && mk(be).listAlgorithms().at(-1).id === added.id);
    const writes = be.writes;
    const validationDraft = { ...draft, name: "文法検証", command: "R U", initial: { mode: "command", command: "", colors: null } };
    const validCommand = st.validateAlgorithm(validationDraft);
    const blankCommand = st.validateAlgorithm({ ...validationDraft, command: " \r\n　\t" });
    const invalidCommand = st.validateAlgorithm({ ...validationDraft, command: "R3" });
    const emptyInitialCommand = st.validateAlgorithm({ ...validationDraft, initial: { mode: "command", command: " \r\n　\t", colors: null } });
    const invalidSelectedInitial = st.validateAlgorithm({ ...validationDraft, initial: { mode: "command", command: "R X", colors: null } });
    const ignoredUnselectedInitial = st.validateAlgorithm({ ...validationDraft, initial: { mode: "auto", command: "R X", colors: null } });
    check("6-5 保存検証: 正常手順コマンドを受理し、空欄・不正文法を拒否", validCommand.ok && !blankCommand.ok && !!blankCommand.errors.command && !invalidCommand.ok && !!invalidCommand.errors.command);
    check("6-5 保存検証: 初期状態コマンドの空欄は許可し、選択中の不正文法は拒否", emptyInitialCommand.ok && !invalidSelectedInitial.ok && !!invalidSelectedInitial.errors.initial);
    check("6-5 保存検証: 非選択モードに残る不正コマンドは他モードを妨げない", ignoredUnselectedInitial.ok);
    const bad = [
      st.addAlgorithm({ ...draft, name: "　" }),
      st.addAlgorithm({ ...draft, name: "OLL 手順A", groupId: "tmp-g1" }),
      st.addAlgorithm({ ...draft, name: "別", command: "" }),
      st.addAlgorithm({ ...draft, name: "別", command: "R X" }),
      st.addAlgorithm({ ...draft, name: "別", groupId: "missing" }),
    ];
    check("5-3 新規登録: 空名・全グループ重複・空/不正command・不正groupを拒否して書き込まない", bad.every((r) => !r.ok && r.kind === "validation") && be.writes === writes && st.countAlgorithms() === 13);
    const collisionBe = seeded();
    const collisionData = seedData();
    collisionData.algorithms[0].id = "a-used";
    make(collisionBe).save(collisionData);
    const sequence = ["used", "fresh"];
    const collisionStore = mk(collisionBe, () => sequence.shift() ?? "fallback");
    const collisionAdd = collisionStore.addAlgorithm({ ...draft, name: "ID衝突後" });
    check("5-3 新規登録: 既存手順IDと衝突した場合は再生成する", collisionAdd.ok && collisionAdd.id === "a-fresh");
    const emptyBe = fakeBackend();
    const emptyStore = mk(emptyBe);
    const noGroup = emptyStore.addAlgorithm({ ...draft, groupId: "missing" });
    check("5-3 グループ0件では孤立手順を登録できず保存もしない", !noGroup.ok && noGroup.kind === "validation" && emptyBe.writes === 0 && emptyStore.countAlgorithms() === 0);
  }

  {
    const be = seeded();
    const st = mk(be);
    const draft = { name: "alias確定", groupId: "tmp-g1", command: " R'2\tU’2\nF", comment: "", status: 0, initial: { mode: "command", command: "R'2", colors: null } };
    const added = st.addAlgorithm(draft);
    const saved = persistedOf(be).algorithms.at(-1);
    check("5-3 alias確定: 手順・初期コマンドはR'2だけをR2'へ統一し、呼び出し側draftを変えない", added.ok
      && saved.command === " R2'\tU2'\nF" && saved.initial.command === "R2'"
      && draft.command === " R'2\tU’2\nF" && draft.initial.command === "R'2");
    const imported = structuredClone(persistedOf(be));
    imported.algorithms[0].command = "R'2";
    imported.algorithms[0].initial.command = "U'2";
    const restoreBackend = fakeBackend();
    const restored = mk(restoreBackend).restoreData(imported);
    const restoredData = persistedOf(restoreBackend);
    check("5-9 直接復元: R'2 aliasをcanonical化してから保存する", restored.ok
      && restoredData.algorithms[0].command === "R2'" && restoredData.algorithms[0].initial.command === "U2'");
  }

  // 編集: ID・配列位置を維持し、関連件数だけ更新
  {
    const be = seeded();
    const st = mk(be);
    const before = st.listAlgorithms().map((a) => a.id);
    const current = st.getAlgorithm("tmp-a4");
    const moved = st.updateAlgorithm("tmp-a4", { ...current, name: "F2L 改", groupId: "tmp-g1", command: "R　U’\nF2", comment: "更新" });
    const saved = persistedOf(be);
    check("5-3 編集: 名前・command原文・comment・groupを保存しID・自由順を維持", moved.ok && st.getAlgorithm("tmp-a4").name === "F2L 改" && st.getAlgorithm("tmp-a4").groupId === "tmp-g1" && st.getAlgorithm("tmp-a4").command === "R　U’\nF2" && st.getAlgorithm("tmp-a4").comment === "更新" && eq(st.listAlgorithms().map((a) => a.id), before) && eq(saved.algorithms.map((a) => a.id), before));
    check("5-3 編集: 変更前後のグループ件数を更新し、再起動後も復元", st.getGroup("tmp-g1").count === 5 && st.getGroup("tmp-g3").count === 2 && mk(be).getAlgorithm("tmp-a4").groupId === "tmp-g1");
    const self = st.updateAlgorithm("tmp-a4", { ...st.getAlgorithm("tmp-a4"), name: "F2L 改" });
    const duplicate = st.updateAlgorithm("tmp-a4", { ...st.getAlgorithm("tmp-a4"), name: "OLL 手順A" });
    check("5-3 編集: 自分自身と同名は可、別手順との全グループ重複は拒否", self.ok && !duplicate.ok && duplicate.kind === "validation" && st.getAlgorithm("tmp-a4").name === "F2L 改");
    const writes = be.writes;
    const invalidInitial = st.updateAlgorithm("tmp-a4", { ...st.getAlgorithm("tmp-a4"), initial: { mode: "manual", command: "", colors: Array(53).fill(0) } });
    check("5-3 編集: 既存の初期状態検証を維持し不正配置は保存しない", !invalidInitial.ok && be.writes === writes);
  }

  // 手順フォーム保存は対象手順だけを更新し、他手順のstatus・未保存設定を含めない
  {
    const be = seeded();
    const st = mk(be);
    const statusChange = st.cycleStatus("tmp-a2");
    st.updateSettings({ orientation: { top: 4, front: 0 } });
    const draft = { ...st.getAlgorithm("tmp-a1"), comment: "対象だけ保存" };
    const r = st.updateAlgorithm("tmp-a1", draft);
    const saved = persistedOf(be);
    check("5-3 手順保存: 別手順の確定statusと独立保存済み設定を維持", statusChange.ok && r.ok && saved.algorithms.find((a) => a.id === "tmp-a1").comment === "対象だけ保存" && saved.algorithms.find((a) => a.id === "tmp-a2").status === 2 && st.getAlgorithm("tmp-a2").status === 2 && eq(saved.settings, { orientation: { top: 4, front: 0 }, listMode: "detail" }) && st.getSettings().orientation.top === 4);
    const r2 = st.updateAlgorithm("tmp-a1", { ...st.getAlgorithm("tmp-a1"), status: 1 });
    check("5-3 手順フォームで明示した対象statusは保存できる(新規初期値は未習)", r2.ok && persistedOf(be).algorithms[0].status === 1);
  }

  // 削除とグループ削除の共存
  {
    const be = seeded();
    const st = mk(be);
    st.cycleStatus("tmp-a2");
    const before = st.listAlgorithms().filter((a) => a.id !== "tmp-a2").map((a) => a.id);
    const deleted = st.deleteAlgorithm("tmp-a2");
    const saved = persistedOf(be);
    check("5-3 削除: 対象だけを削除し他手順・グループ・既存statusを維持", deleted.ok && !st.getAlgorithm("tmp-a2") && eq(st.listAlgorithms().map((a) => a.id), before) && st.getGroup("tmp-g1").count === 3 && saved.algorithms.find((a) => a.id === "tmp-a3").status === seedData().algorithms.find((a) => a.id === "tmp-a3").status && !saved.algorithms.some((a) => a.id === "tmp-a2"));
    check("5-3 削除: 新しいストアでも削除を復元", !mk(be).getAlgorithm("tmp-a2") && mk(be).countAlgorithms() === 11);
    const raw = be.map.get(KEY);
    const missing = st.deleteAlgorithm("missing");
    check("5-3 存在しない手順削除は失敗し保存しない", !missing.ok && be.map.get(KEY) === raw);
    st.cycleStatus("tmp-a3");
    const groupDeleted = st.deleteGroup("tmp-g1");
    check("5-3 回帰: グループ削除は所属する残存手順も同時削除し、他グループを残す", groupDeleted.ok && st.countAlgorithms() === 8 && st.listAlgorithms().every((a) => a.groupId !== "tmp-g1") && mk(be).countAlgorithms() === 8);
  }

  // グループ別・全手順の自由順と表示ソート
  {
    const be = seeded();
    const st = mk(be);
    const allBefore = st.listAlgorithms().map((a) => a.id);
    const g1Before = st.listAlgorithms({ groupId: "tmp-g1" }).map((a) => a.id);
    const boundary = st.moveAlgorithm(g1Before[0], -1, "tmp-g1");
    const down = st.moveAlgorithm(g1Before[0], 1, "tmp-g1");
    check("5-3 グループ別移動: 先頭境界と1つ下の移動を処理し、他グループの相対順を維持", boundary.ok && boundary.changed === false && down.ok && eq(st.listAlgorithms({ groupId: "tmp-g1" }).map((a) => a.id), [g1Before[1], g1Before[0], ...g1Before.slice(2)]) && eq(st.listAlgorithms().filter((a) => a.groupId !== "tmp-g1").map((a) => a.id), allBefore.filter((id) => !g1Before.includes(id))));
    check("5-3 グループ別移動: 配列順を保存し再起動後も維持", eq(mk(be).listAlgorithms({ groupId: "tmp-g1" }).map((a) => a.id), st.listAlgorithms({ groupId: "tmp-g1" }).map((a) => a.id)));
    const all = st.listAlgorithms().map((a) => a.id);
    const moved = st.moveAlgorithm(all[0], 1);
    const allAfter = st.listAlgorithms().map((a) => a.id);
    check("5-3 全手順移動: 隣接要素を交換し順序を永続化", moved.ok && moved.changed && allAfter[0] === all[1] && allAfter[1] === all[0] && eq(mk(be).listAlgorithms().map((a) => a.id), allAfter));
    const stable = st.snapshotPersisted().algorithms.map((a) => a.id);
    st.listAlgorithms({ sort: "name" });
    st.listAlgorithms({ sort: "status" });
    check("5-3 名前順・習得状況順の表示ソートは自由順を変更しない", eq(st.snapshotPersisted().algorithms.map((a) => a.id), stable));
  }

  // 任意位置の手順並び替えは既存レコードを保ち、グループ別では他グループのスロットを変えない。
  {
    const be = seeded();
    const st = mk(be);
    const allBefore = st.listAlgorithms();
    const groupIds = st.listAlgorithms({ groupId: "tmp-g1" }).map((algorithm) => algorithm.id);
    const writes = be.writes;
    const same = st.reorderAlgorithms(groupIds, "tmp-g1");
    const invalid = [st.reorderAlgorithms(["tmp-a1", "tmp-a1", "tmp-a5", "tmp-a10"], "tmp-g1"), st.reorderAlgorithms(["tmp-a1", "tmp-a2"], "tmp-g1"), st.reorderAlgorithms(["tmp-a1", "tmp-a2", "tmp-a3", "tmp-a10"], "tmp-g1"), st.reorderAlgorithms(groupIds, "missing")];
    check("5-5 手順並び替え: 同じ順序・重複・欠落・他グループID・不正グループは保存しない", same.ok && same.changed === false && invalid.every((result) => !result.ok && result.kind === "validation") && be.writes === writes);
    const groupOrder = ["tmp-a10", "tmp-a1", "tmp-a2", "tmp-a5"];
    const movedGroup = st.reorderAlgorithms(groupOrder, "tmp-g1");
    const groupAfter = st.listAlgorithms();
    const otherBefore = allBefore.filter((algorithm) => algorithm.groupId !== "tmp-g1").map((algorithm) => algorithm.id);
    const otherAfter = groupAfter.filter((algorithm) => algorithm.groupId !== "tmp-g1").map((algorithm) => algorithm.id);
    check("5-5 グループ別手順: 任意順を保存し所属・他グループの順序・全フィールドを維持", movedGroup.ok && movedGroup.changed && eq(st.listAlgorithms({ groupId: "tmp-g1" }).map((algorithm) => algorithm.id), groupOrder) && eq(otherAfter, otherBefore) && groupAfter.every((algorithm) => eq(({ ...algorithm, groupName: undefined }), ({ ...allBefore.find((item) => item.id === algorithm.id), groupName: undefined }))) && be.writes === writes + 1);
    check("5-5 グループ別手順: 再起動後も簡易・詳細共通の自由順を復元", eq(mk(be).listAlgorithms({ groupId: "tmp-g1" }).map((algorithm) => algorithm.id), groupOrder));
    const allOrder = st.listAlgorithms().map((algorithm) => algorithm.id).reverse();
    const movedAll = st.reorderAlgorithms(allOrder);
    check("5-5 全手順: 任意順を保存し所属・レコードを維持", movedAll.ok && movedAll.changed && eq(st.listAlgorithms().map((algorithm) => algorithm.id), allOrder) && eq(st.listAlgorithms({ groupId: "tmp-g1" }).map((algorithm) => algorithm.id), allOrder.filter((id) => groupOrder.includes(id))) && be.writes === writes + 2);
    check("5-5 全手順: 新しいストアでも順序と内容を復元", eq(mk(be).listAlgorithms().map((algorithm) => algorithm.id), allOrder) && eq(mk(be).getAlgorithm("tmp-a1"), st.getAlgorithm("tmp-a1")));
    const failureBe = fakeBackend();
    make(failureBe).save(seedData());
    failureBe.writes = 0;
    failureBe.opts.quota = true;
    const failureStore = mk(failureBe);
    const before = failureBe.map.get(KEY);
    const beforeIds = failureStore.listAlgorithms({ groupId: "tmp-g1" }).map((algorithm) => algorithm.id);
    const failed = failureStore.reorderAlgorithms([...beforeIds].reverse(), "tmp-g1");
    check("5-5 手順並び替え: 保存失敗で順序・保存データを維持し、再試行後だけ確定", !failed.ok && failed.kind === "save" && eq(failureStore.listAlgorithms({ groupId: "tmp-g1" }).map((algorithm) => algorithm.id), beforeIds) && failureBe.map.get(KEY) === before && ((failureBe.opts.quota = false), failureStore.reorderAlgorithms([...beforeIds].reverse(), "tmp-g1").ok) && eq(mk(failureBe).listAlgorithms({ groupId: "tmp-g1" }).map((algorithm) => algorithm.id), [...beforeIds].reverse()));
  }

  // 手順操作の保存失敗・読み込みロック
  {
    const ops = [
      ["習得状況", (st) => st.cycleStatus("tmp-a1")],
      ["追加", (st) => st.addAlgorithm({ name: "追加失敗", groupId: "tmp-g1", command: "R", comment: "", status: 0, initial: st.getAlgorithm("tmp-a1").initial })],
      ["編集", (st) => st.updateAlgorithm("tmp-a1", { ...st.getAlgorithm("tmp-a1"), comment: "失敗" })],
      ["削除", (st) => st.deleteAlgorithm("tmp-a1")],
      ["並び替え", (st) => st.moveAlgorithm("tmp-a1", 1, "tmp-g1")],
    ];
    for (const [label, op] of ops) {
      const be = seeded();
      const st = mk(be);
      const raw = be.map.get(KEY);
      const before = st.listAlgorithms();
      be.opts.quota = true;
      const failed = op(st);
      check(`5-3 保存失敗(${label}): 成功扱いせず日本語エラーを返す`, !failed.ok && failed.kind === "save" && failed.error.includes("保存できませんでした") && failed.errors.general === failed.error);
      check(`5-3 保存失敗(${label}): 確定データ・件数・永続データを維持`, eq(st.listAlgorithms(), before) && be.map.get(KEY) === raw);
      be.opts.quota = false;
      const retry = op(st);
      check(`5-3 保存失敗(${label}): 障害解消後の再試行を保存`, retry.ok && be.map.get(KEY) !== raw);
    }
    const be = fakeBackend();
    const raw = "{broken";
    be.map.set(KEY, raw);
    const st = mk(be);
    const locked = [
      st.addAlgorithm({ name: "x", groupId: "tmp-g1", command: "R", comment: "", status: 0, initial: newInitialState() }),
      st.updateAlgorithm("tmp-a1", { ...seedData().algorithms[0], comment: "x" }),
      st.deleteAlgorithm("tmp-a1"),
      st.moveAlgorithm("tmp-a1", 1),
      st.cycleStatus("tmp-a1"),
    ];
    check("5-3 読み込みエラー中は全手順変更をロックし保存データを保護", locked.every((r) => !r.ok && r.kind === "locked") && be.map.get(KEY) === raw && be.writes === 0);
  }
}

// ===== STEP 5-7: 複合操作・保存障害・大量データ =====
{
  const mk = (be) => createDataStore({ storage: make(be) });
  const persistedOf = (be) => make(be).load().data;
  const valid = (data) => {
    if (!data) return false;
    const schema = validateAppData(data);
    return schema.ok && new Set(data.groups.map((group) => group.id)).size === data.groups.length &&
      new Set(data.algorithms.map((algorithm) => algorithm.id)).size === data.algorithms.length &&
      new Set(data.groups.map((group) => group.name)).size === data.groups.length &&
      new Set(data.algorithms.map((algorithm) => algorithm.name)).size === data.algorithms.length &&
      data.algorithms.every((algorithm) => data.groups.some((group) => group.id === algorithm.groupId));
  };

  // A: 複数グループ・手順、コメント、status、初期状態を保存して復元。
  {
    const be = fakeBackend();
    const st = mk(be);
    const firstGroup = st.addGroup("基本");
    const secondGroup = st.addGroup("応用");
    const first = st.addAlgorithm({ name: "基本手順", groupId: firstGroup.id, command: "R U'\nF2", comment: "複数行\nコメント", status: 0, initial: { mode: "command", command: "R U R'", colors: null } });
    const second = st.addAlgorithm({ name: "応用手順", groupId: secondGroup.id, command: "F R U R'", comment: "絵文字 😀", status: 2, initial: { mode: "manual", command: "", colors: manual } });
    const cycled = st.cycleStatus(first.id);
    const restored = mk(be);
    check("5-7 A 複数グループ・手順・コメント・status・初期状態を保存し再起動後に完全復元", firstGroup.ok && secondGroup.ok && first.ok && second.ok && cycled.ok && valid(persistedOf(be)) && eq(restored.listGroups(), st.listGroups()) && eq(restored.listAlgorithms(), st.listAlgorithms()));
  }

  // B: 編集、所属変更、各自由順、status更新を連続して永続化。
  {
    const be = fakeBackend();
    make(be).save(seedData());
    const st = mk(be);
    const edited = { ...st.getAlgorithm("tmp-a2"), name: "編集済み手順", command: "R U'\nF2", comment: "変更後コメント\n2行目", groupId: "tmp-g2" };
    const ok = st.renameGroup("tmp-g1", "OLL改訂") && st.updateAlgorithm("tmp-a2", edited).ok &&
      st.reorderGroups(st.listGroups().map((group) => group.id).reverse()).ok &&
      st.reorderAlgorithms(st.listAlgorithms({ groupId: "tmp-g2" }).map((algorithm) => algorithm.id).reverse(), "tmp-g2").ok &&
      st.reorderAlgorithms(st.listAlgorithms().map((algorithm) => algorithm.id).reverse()).ok && st.cycleStatus("tmp-a2").ok;
    const restored = persistedOf(be);
    const current = { groups: st.listGroups().map(({ count, ...group }) => group), algorithms: st.listAlgorithms().map(({ groupName, ...algorithm }) => algorithm), settings: { ...st.getSettings(), listMode: st.getListMode() } };
    check("5-7 B グループ・手順編集、所属変更、グループ別/全体並び替え、status変更を復元", ok && valid(restored) && restored.groups[0].name === "その他" && restored.algorithms.find((algorithm) => algorithm.id === "tmp-a2").groupId === "tmp-g2" && restored.algorithms.find((algorithm) => algorithm.id === "tmp-a2").command === edited.command && eq(restored, current));
  }

  // C: 設定保存と登録データの変更が互いを上書きしない。
  {
    const be = fakeBackend();
    make(be).save(seedData());
    const st = mk(be);
    const orientation = st.updateSettings({ orientation: { top: 4, front: 0 } });
    const detail = st.setListMode("compact");
    const group = st.addGroup("独立確認");
    const added = st.addAlgorithm({ name: "独立確認手順", groupId: group.id, command: "R U R'", comment: "独立", status: 0, initial: newInitialState() });
    const status = st.cycleStatus(added.id);
    const reordered = st.reorderAlgorithms(st.listAlgorithms().map((algorithm) => algorithm.id).reverse());
    const compact = st.setListMode("detail");
    const restored = mk(be);
    const saved = persistedOf(be);
    check("5-7 C 初期方向・表示モードと追加/status/並び替えが独立して再起動後に復元", orientation.ok && detail.ok && group.ok && added.ok && status.ok && reordered.ok && compact.ok && eq(restored.getSettings(), { orientation: { top: 4, front: 0 } }) && restored.getListMode() === "detail" && valid(saved) && eq(restored.listGroups(), st.listGroups()) && eq(restored.listAlgorithms(), st.listAlgorithms()));
  }

  // D: 個別手順と所属グループを削除して、残存データの関係を検証。
  {
    const be = fakeBackend();
    make(be).save(seedData());
    const st = mk(be);
    const removeOne = st.deleteAlgorithm("tmp-a2");
    const removeGroup = st.deleteGroup("tmp-g3");
    const restored = persistedOf(be);
    check("5-7 D 手順/グループ削除後に孤立参照がなく、他データは再起動後も維持", removeOne.ok && removeGroup.ok && !restored.algorithms.some((algorithm) => ["tmp-a2", "tmp-a4", "tmp-a7", "tmp-a11"].includes(algorithm.id)) && restored.groups.some((group) => group.id === "tmp-g1") && valid(restored) && eq(restored, persistedOf(be)));
  }

  // E: 画面下書き相当の値はストア外に置き、他の確定保存へ混入しない。
  {
    const be = fakeBackend();
    make(be).save(seedData());
    const st = mk(be);
    const before = persistedOf(be);
    const draft = { ...st.getAlgorithm("tmp-a1"), name: "未保存の手順名", comment: "未保存コメント" };
    const settingsDraft = { orientation: { top: 1, front: 2 } };
    const group = st.addGroup("別操作");
    const status = st.cycleStatus("tmp-a3");
    const after = persistedOf(be);
    check("5-7 E キャンセル相当の手順/設定下書きは他の保存操作へ混入しない", group.ok && status.ok && !after.algorithms.some((algorithm) => algorithm.name === draft.name || algorithm.comment === draft.comment) && eq(after.settings, before.settings) && after.algorithms.find((algorithm) => algorithm.id === "tmp-a1").name === before.algorithms.find((algorithm) => algorithm.id === "tmp-a1").name && after.groups.some((item) => item.id === group.id));
  }

  // 11種類の確定操作すべてで保存失敗後の不変性と再試行を確認。
  {
    const operations = [
      ["グループ追加", (st) => st.addGroup("再試行グループ"), (data) => data.groups.filter((group) => group.name === "再試行グループ").length === 1],
      ["グループ名変更", (st) => st.renameGroup("tmp-g1", "OLL再試行"), (data) => data.groups.find((group) => group.id === "tmp-g1")?.name === "OLL再試行"],
      ["グループ削除", (st) => st.deleteGroup("tmp-g4"), (data) => !data.groups.some((group) => group.id === "tmp-g4")],
      ["グループ並び替え", (st) => st.reorderGroups(st.listGroups().map((group) => group.id).reverse()), (data) => data.groups[0].id === "tmp-g4"],
      ["手順追加", (st) => st.addAlgorithm({ name: "再試行手順", groupId: "tmp-g1", command: "R U R'", comment: "", status: 0, initial: newInitialState() }), (data) => data.algorithms.filter((algorithm) => algorithm.name === "再試行手順").length === 1],
      ["手順編集", (st) => st.updateAlgorithm("tmp-a1", { ...st.getAlgorithm("tmp-a1"), comment: "再試行編集" }), (data) => data.algorithms.find((algorithm) => algorithm.id === "tmp-a1")?.comment === "再試行編集"],
      ["手順削除", (st) => st.deleteAlgorithm("tmp-a1"), (data) => !data.algorithms.some((algorithm) => algorithm.id === "tmp-a1")],
      ["手順並び替え", (st) => st.reorderAlgorithms(st.listAlgorithms().map((algorithm) => algorithm.id).reverse()), (data) => data.algorithms[0].id === "tmp-a12"],
      ["習得状況変更", (st) => st.cycleStatus("tmp-a1"), (data) => data.algorithms.find((algorithm) => algorithm.id === "tmp-a1")?.status === 0],
      ["初期方向変更", (st) => st.updateSettings({ orientation: { top: 1, front: 2 } }), (data) => eq(data.settings.orientation, { top: 1, front: 2 })],
      ["表示モード変更", (st) => st.setListMode("compact"), (data) => data.settings.listMode === "compact"],
    ];
    for (const [label, operation, verifyRetry] of operations) {
      const be = fakeBackend();
      make(be).save(seedData());
      be.writes = 0;
      const st = mk(be);
      const rawBefore = be.map.get(KEY);
      const before = { groups: st.listGroups(), algorithms: st.listAlgorithms(), settings: st.getSettings(), listMode: st.getListMode() };
      be.opts.quota = true;
      const failed = operation(st);
      const unchanged = be.map.get(KEY) === rawBefore && eq(st.listGroups(), before.groups) && eq(st.listAlgorithms(), before.algorithms) && eq(st.getSettings(), before.settings) && st.getListMode() === before.listMode;
      const failureReported = !failed.ok && failed.kind === "save" && failed.error.includes("保存できませんでした");
      be.opts.quota = false;
      const retried = operation(st);
      const restored = persistedOf(be);
      check(`5-7 保存失敗(${label}): 下書き外確定値/保存原文を維持し、日本語エラー後に重複なく再試行`, failureReported && unchanged && retried.ok && verifyRetry(restored) && valid(restored) && eq(restored, { groups: st.listGroups().map(({ count, ...group }) => group), algorithms: st.listAlgorithms().map(({ groupName, ...algorithm }) => algorithm), settings: { ...st.getSettings(), ...{ listMode: st.getListMode() } } }));
    }
  }
}

// 100/500/1,000件の合成データで保存・検証・一覧操作を7回ずつ計測する。実ユーザーデータには触れない。
{
  const rounds = 7;
  const mk = (be) => createDataStore({ storage: make(be) });
  const persistedOf = (be) => make(be).load().data;
  const valid = (data) => validateAppData(data).ok && new Set(data.groups.map((group) => group.id)).size === data.groups.length && new Set(data.algorithms.map((algorithm) => algorithm.id)).size === data.algorithms.length && data.algorithms.every((algorithm) => data.groups.some((group) => group.id === algorithm.groupId));
  const summarize = (values) => {
    const sorted = [...values].sort((a, b) => a - b);
    return { median: Number(sorted[Math.floor(sorted.length / 2)].toFixed(3)), max: Number(sorted.at(-1).toFixed(3)) };
  };
  for (const count of [100, 500, 1000]) {
    const groups = Array.from({ length: 10 }, (_, index) => ({ id: `scale-g${index}`, name: `計測グループ${index}`, thumbnail: createDefaultThumbnailSettings() }));
    const data = {
      groups,
      algorithms: Array.from({ length: count }, (_, index) => ({
        id: `scale-a${index}`,
        groupId: groups[index % groups.length].id,
        name: `計測手順${String(index).padStart(4, "0")}`,
        command: index % 4 === 0 ? `R U R'\n${"F2 U ".repeat(12)}` : `R U R' ${"F2 U ".repeat(index % 5 + 1)}`,
        comment: `測定コメント ${index}\n複数行コメント`,
        status: index % 3,
        initial: index % 2 ? newInitialState() : { mode: "command", command: "R U R'", colors: null },
        thumbnail: null,
      })),
      settings: { orientation: { top: 2, front: 0 }, listMode: "detail" },
    };
    const samples = { save: [], load: [], validate: [], allList: [], groupList: [], nameSort: [], statusSort: [], modeToggle: [], statusChange: [], edit: [], reorder: [] };
    let bytes = 0;
    for (let round = 0; round < rounds; round++) {
      const be = fakeBackend();
      const storage = make(be);
      let start = performance.now();
      const saved = storage.save(data);
      samples.save.push(performance.now() - start);
      bytes = Buffer.byteLength(be.map.get(KEY));
      start = performance.now();
      const loaded = storage.load();
      samples.load.push(performance.now() - start);
      start = performance.now();
      const schemaValid = validateAppData(loaded.data).ok;
      samples.validate.push(performance.now() - start);
      const st = mk(be);
      start = performance.now();
      const all = st.listAlgorithms();
      samples.allList.push(performance.now() - start);
      start = performance.now();
      const byGroup = st.listAlgorithms({ groupId: groups[0].id });
      samples.groupList.push(performance.now() - start);
      start = performance.now();
      const byName = st.listAlgorithms({ sort: "name" });
      samples.nameSort.push(performance.now() - start);
      start = performance.now();
      const byStatus = st.listAlgorithms({ sort: "status" });
      samples.statusSort.push(performance.now() - start);
      start = performance.now();
      const mode = st.setListMode("compact");
      samples.modeToggle.push(performance.now() - start);
      start = performance.now();
      const status = st.cycleStatus("scale-a0");
      samples.statusChange.push(performance.now() - start);
      start = performance.now();
      const first = st.getAlgorithm("scale-a0");
      const edit = st.updateAlgorithm(first.id, { ...first, comment: `${first.comment}\n編集` });
      samples.edit.push(performance.now() - start);
      start = performance.now();
      const reordered = st.reorderAlgorithms(st.listAlgorithms().map((algorithm) => algorithm.id).reverse());
      samples.reorder.push(performance.now() - start);
      if (!saved.ok || !loaded.ok || !schemaValid || all.length !== count || byGroup.length !== count / 10 || byName.length !== count || byStatus.length !== count || !mode.ok || !status.ok || !edit.ok || !reordered.ok || !valid(persistedOf(be))) throw new Error(`STEP 5-7 scale data mismatch at ${count} records`);
    }
    const report = Object.fromEntries(Object.entries(samples).map(([name, values]) => [name, summarize(values)]));
    console.log(`PERF ${count}件 bytes=${bytes} samples=${rounds} median/max ms ${JSON.stringify(report)}`);
    check(`5-7 大量データ${count}件:保存・読み込み・整合性・全体/グループ一覧・名前/status順・設定/status/編集/並び替え`, true);
  }
}

// ---- STEP 9: バックアップ入出力・追加復元・原子的な一括復元 ----
{
  const source = seedData();
  source.algorithms[0].command = "R U\nF2";
  source.algorithms[0].comment = "日本語コメント\n改行を保持";
  source.algorithms[0].initial = { mode: "command", command: "R'\nU2", colors: null };
  const envelope = await createBackupEnvelope(source, "9.9.9");
  const parsed = await parseBackupText(JSON.stringify(envelope));
  check("9 JSONバックアップ: envelope・全データ・原文・設定を往復", parsed.ok && parsed.appVersion === "9.9.9" && eq(parsed.data, source));
  const legacyEnvelope = structuredClone(envelope);
  legacyEnvelope.schemaVersion = 1;
  legacyEnvelope.data.groups.forEach((group) => delete group.thumbnail);
  legacyEnvelope.data.algorithms.forEach((algorithm) => delete algorithm.thumbnail);
  const legacyParsed = await parseBackupText(JSON.stringify(legacyEnvelope));
  const migratedBackup = legacyParsed.ok && await createBackupEnvelope(legacyParsed.data, "9.9.9");
  check("9 JSONバックアップ: v1を既定thumbnail付きで受理し、再exportはv2", legacyParsed.ok
    && legacyParsed.data.groups.every((group) => eq(group.thumbnail, createDefaultThumbnailSettings()))
    && legacyParsed.data.algorithms.every((algorithm) => algorithm.thumbnail === null)
    && migratedBackup.schemaVersion === SCHEMA_VERSION);
  check("9 テキスト出力: グループ・手順・手数・status・コメント・改行原文を含む", (() => {
    const text = formatTextExport(source);
    return text.includes("# OLL") && text.includes("## 1. OLL 手順A") && text.includes("コマンド（3手）:\nR U\nF2")
      && text.includes("習得状況: 習得済") && text.includes("コメント:\n日本語コメント\n改行を保持")
      && text.includes("初期状態: コマンド指定") && text.includes("初期状態コマンド:\nR'\nU2");
  })());

  const aliasSource = seedData();
  aliasSource.algorithms[0].command = " R'2\tU’2\nF";
  aliasSource.algorithms[0].initial = { mode: "command", command: "R'2\nU", colors: null };
  const aliasEnvelope = await createBackupEnvelope(aliasSource, "9.9.9");
  const aliasRestored = await parseBackupText(JSON.stringify({ ...aliasEnvelope, data: aliasSource }));
  const aliasText = formatTextExport(aliasSource);
  check("9 alias入出力: JSON生成・復元・text exportはR'2だけをR2'へ統一し、他の原文を保持", aliasEnvelope.data.algorithms[0].command === " R2'\tU2'\nF"
    && aliasEnvelope.data.algorithms[0].initial.command === "R2'\nU"
    && aliasRestored.ok && aliasRestored.data.algorithms[0].command === " R2'\tU2'\nF"
    && aliasText.includes("コマンド（3手）:\n R2'\tU2'\nF")
    && aliasText.includes("初期状態コマンド:\nR2'\nU"));

  const invalidVersion = structuredClone(envelope);
  invalidVersion.schemaVersion++;
  const invalidStructure = structuredClone(envelope);
  invalidStructure.data.settings.orientation = { top: 0, front: 0 };
  const invalidCommand = structuredClone(envelope);
  invalidCommand.data.algorithms[0].command = "R X";
  const impossibleManual = structuredClone(envelope);
  impossibleManual.data.algorithms[0].initial = { mode: "manual", command: "", colors: solvedColors() };
  [impossibleManual.data.algorithms[0].initial.colors[0], impossibleManual.data.algorithms[0].initial.colors[9]] = [impossibleManual.data.algorithms[0].initial.colors[9], impossibleManual.data.algorithms[0].initial.colors[0]];
  const invalidResults = await Promise.all([
    parseBackupText("{"),
    parseBackupText(JSON.stringify(invalidVersion)),
    parseBackupText(JSON.stringify(invalidStructure)),
    parseBackupText(JSON.stringify(invalidCommand)),
    parseBackupText(JSON.stringify(impossibleManual)),
  ]);
  check("9 JSON復元: JSON破損・未対応version・構造/コマンド/物理状態の不正を拒否", invalidResults.every((result) => !result.ok));

  const current = seedData({ listMode: "detail" });
  current.settings.orientation = { top: 4, front: 0 };
  const incoming = seedData({ listMode: "compact" });
  incoming.settings.orientation = { top: 0, front: 1 };
  incoming.groups.push({ id: current.algorithms[0].id, name: "追加グループ", thumbnail: createDefaultThumbnailSettings() });
  incoming.algorithms[0].command = "F U";
  incoming.algorithms[0].status = 1;
  incoming.algorithms[0].initial = { mode: "manual", command: "", colors: solvedColors(orientationFaces(incoming.settings.orientation)) };
  incoming.algorithms.push({
    ...structuredClone(incoming.algorithms[1]),
    id: current.groups[0].id,
    groupId: current.algorithms[0].id,
    name: "追加手順",
    command: "M U",
  });
  const skip = mergeBackupData(incoming, current, { conflict: "skip", random: () => "step9-id" });
  const overwrite = mergeBackupData(incoming, current, { conflict: "overwrite", random: () => "step9-id" });
  const savedDuplicate = overwrite.data.algorithms.find((algorithm) => algorithm.name === incoming.algorithms[0].name);
  const convertedCenters = FACES.map((_, face) => savedDuplicate.initial.colors[face * 9 + 4]);
  check("9 追加復元: 同名グループ統合・同名手順skip/overwrite・衝突ID再採番", skip.groupsAdded === 1 && skip.algorithmsSkipped === current.algorithms.length
    && skip.algorithmsAdded === 1 && overwrite.algorithmsOverwritten === current.algorithms.length && overwrite.algorithmsAdded === 1
    && overwrite.data.groups.find((group) => group.name === "追加グループ").id !== current.algorithms[0].id
    && overwrite.data.algorithms.find((algorithm) => algorithm.name === "追加手順").id !== current.groups[0].id
    && savedDuplicate.id === current.algorithms[0].id && savedDuplicate.command === "F U",
  JSON.stringify({ skip: { groupsAdded: skip.groupsAdded, algorithmsAdded: skip.algorithmsAdded, algorithmsSkipped: skip.algorithmsSkipped }, overwrite: { algorithmsAdded: overwrite.algorithmsAdded, algorithmsOverwritten: overwrite.algorithmsOverwritten }, importedCount: current.algorithms.length, addedGroup: overwrite.data.groups.find((group) => group.name === "追加グループ"), addedAlgorithm: overwrite.data.algorithms.find((algorithm) => algorithm.name === "追加手順") }));
  check("9 追加復元: 現在設定を維持し、手動色54マスを現行方向へ全体回転", eq(overwrite.data.settings, current.settings)
    && eq(convertedCenters, orientationFaces(current.settings.orientation)) && savedDuplicate.initial.colors.length === 54
    && hasNineOfEach(savedDuplicate.initial.colors) && validateAppData(overwrite.data).ok);

  const backend = fakeBackend();
  const dataStore = createDataStore({ storage: make(backend) });
  const initialRestore = dataStore.restoreData(current);
  const beforeFailedRestore = backend.map.get(KEY);
  const invalidCandidate = structuredClone(incoming);
  invalidCandidate.groups[0].name = "";
  const invalidRestore = dataStore.restoreData(invalidCandidate);
  backend.opts.quota = true;
  const failedRestore = dataStore.restoreData(incoming);
  backend.opts.quota = false;
  const rawAfterFailure = backend.map.get(KEY);
  const afterFailedRestore = dataStore.getData();
  const successfulRestore = dataStore.restoreData(incoming);
  check("9 一括復元: 初回成功後、不正候補・容量超過ではworking/persistedを保持", initialRestore.ok && !invalidRestore.ok
    && !failedRestore.ok && rawAfterFailure === beforeFailedRestore && eq(afterFailedRestore, current),
  JSON.stringify({ initialRestore, invalidRestore, failedRestore, rawUnchanged: rawAfterFailure === beforeFailedRestore, memoryUnchanged: eq(afterFailedRestore, current) }));
  check("9 一括復元: 保存成功後だけデータ全体を一度で反映", successfulRestore.ok && eq(dataStore.getData(), incoming)
    && make(backend).load().ok && eq(make(backend).load().data, incoming));

  const corruptBackend = fakeBackend();
  const corruptRaw = "{";
  corruptBackend.map.set(KEY, corruptRaw);
  const corruptStore = createDataStore({ storage: make(corruptBackend) });
  const blockedRestore = corruptStore.restoreData(current);
  const forcedRestore = corruptStore.restoreData(current, { force: true });
  const restoredAfterForce = make(corruptBackend).load();
  check("9 上書き復元: 不正な既存保存は通常復元を拒否し、明示forceでのみ置換", !blockedRestore.ok
    && blockedRestore.kind === "locked" && forcedRestore.ok && corruptBackend.map.get(KEY) !== corruptRaw
    && restoredAfterForce.ok && eq(restoredAfterForce.data, current));
}

console.log(fails === 0 ? `RESULT: PASS (${total}項目)` : `RESULT: FAIL (${fails}/${total}項目)`);
process.exit(fails ? 1 : 0);
