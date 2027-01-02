// 永続保存データの形式・スキーマバージョン・構造検証（STEP 5-1）。DOM・localStorageには依存しない。
// スキーマバージョンはアプリのバージョン（package.json）とは別に管理し、保存形式を変えたときだけ上げる。

import { isValidColorLayout, hasNineOfEach } from "../core/cube-colors.js";
import { DEFAULT_ORIENTATION, isValidOrientation } from "../core/orientation.js";
import { createDefaultThumbnailSettings, cloneThumbnailSettings, cloneThumbnailOverride, isValidThumbnailSettings, isValidThumbnailOverride } from "../core/thumbnail.js";

export const SCHEMA_VERSION = 2;
export const LEGACY_SCHEMA_VERSION = 1;
export const DATA_FORMAT = "cube-algorithm-data";

export const STATUS_COUNT = 3; // 0=未習 1=練習中 2=習得済
export const INITIAL_MODE_KEYS = ["auto", "command", "manual"];
export const LIST_MODES = ["compact", "detail", "thumbnail"];

// 保存対象はこの形だけ。グループ・手順の配列の並びが「自由並び順」（別の順序番号は持たない）。
// 画面の一時状態（編集中の下書き・開いている画面・並び替えモード・再生状態など）は含めない。
export const createEmptyData = () => ({
  groups: [],
  algorithms: [],
  settings: defaultSettings(),
});

export const defaultSettings = () => ({
  orientation: { top: DEFAULT_ORIENTATION.top, front: DEFAULT_ORIENTATION.front },
  listMode: "compact",
});

export function migrateAppData(data, sourceVersion) {
  if (sourceVersion === SCHEMA_VERSION) return data;
  if (sourceVersion !== LEGACY_SCHEMA_VERSION || !isObject(data) || !Array.isArray(data.groups) || !Array.isArray(data.algorithms)) return null;
  return {
    ...data,
    groups: data.groups.map((group) => ({ ...group, thumbnail: createDefaultThumbnailSettings() })),
    algorithms: data.algorithms.map((algorithm) => ({ ...algorithm, thumbnail: null })),
  };
}

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isNonEmptyString = (v) => typeof v === "string" && v.trim() !== "";

function checkInitial(initial, where, errors) {
  if (!isObject(initial)) return errors.push(`${where}: 初期状態設定がありません`);
  if (!INITIAL_MODE_KEYS.includes(initial.mode)) return errors.push(`${where}: 初期状態の設定方式が不正です`);
  if (typeof initial.command !== "string") errors.push(`${where}: 初期状態コマンドが文字列ではありません`);
  if (initial.colors !== null && !(isValidColorLayout(initial.colors) && hasNineOfEach(initial.colors))) {
    errors.push(`${where}: 手動色配置が不正です`);
  }
}

// 構造の検証（コマンドの文法までは検証しない。原文を保持するため）。
export function validateAppData(data) {
  const errors = [];
  if (!isObject(data)) return { ok: false, errors: ["データがオブジェクトではありません"] };
  if (!Array.isArray(data.groups)) errors.push("groups が配列ではありません");
  if (!Array.isArray(data.algorithms)) errors.push("algorithms が配列ではありません");
  if (!isObject(data.settings)) errors.push("settings がありません");
  if (errors.length) return { ok: false, errors };

  const groupIds = new Set();
  const groupNames = new Set();
  data.groups.forEach((g, i) => {
    const where = `グループ[${i}]`;
    if (!isObject(g)) return errors.push(`${where}: オブジェクトではありません`);
    if (!isNonEmptyString(g.id)) errors.push(`${where}: IDが不正です`);
    else if (groupIds.has(g.id)) errors.push(`${where}: IDが重複しています`);
    else groupIds.add(g.id);
    if (!isNonEmptyString(g.name)) errors.push(`${where}: 名前が不正です`);
    else if (groupNames.has(g.name)) errors.push(`${where}: 名前が重複しています`);
    else groupNames.add(g.name);
    if (!isValidThumbnailSettings(g.thumbnail)) errors.push(`${where}: サムネイル設定が不正です`);
  });

  const algoIds = new Set();
  const algoNames = new Set();
  data.algorithms.forEach((a, i) => {
    const where = `手順[${i}]`;
    if (!isObject(a)) return errors.push(`${where}: オブジェクトではありません`);
    if (!isNonEmptyString(a.id)) errors.push(`${where}: IDが不正です`);
    else if (algoIds.has(a.id)) errors.push(`${where}: IDが重複しています`);
    else algoIds.add(a.id);
    if (!groupIds.has(a.groupId)) errors.push(`${where}: 所属グループが存在しません`);
    if (!isNonEmptyString(a.name)) errors.push(`${where}: 名前が不正です`);
    else if (algoNames.has(a.name)) errors.push(`${where}: 名前が重複しています`);
    else algoNames.add(a.name);
    if (typeof a.command !== "string") errors.push(`${where}: コマンドが文字列ではありません`);
    if (typeof a.comment !== "string") errors.push(`${where}: コメントが文字列ではありません`);
    if (!Number.isInteger(a.status) || a.status < 0 || a.status >= STATUS_COUNT) errors.push(`${where}: 習得状況が不正です`);
    checkInitial(a.initial, where, errors);
    if (!isValidThumbnailOverride(a.thumbnail)) errors.push(`${where}: 個別サムネイル設定が不正です`);
  });

  const s = data.settings;
  if (!isValidOrientation(s.orientation)) errors.push("設定: 初期方向が不正です");
  if (!LIST_MODES.includes(s.listMode)) errors.push("設定: 手順一覧の表示モードが不正です");

  return { ok: errors.length === 0, errors };
}

// 検証済みデータから既知の項目だけを複製する（呼び出し側のオブジェクトと参照を共有しない）。
export function cloneAppData(data) {
  return {
    groups: data.groups.map((g) => ({ id: g.id, name: g.name, thumbnail: cloneThumbnailSettings(g.thumbnail) })),
    algorithms: data.algorithms.map((a) => ({
      id: a.id,
      groupId: a.groupId,
      name: a.name,
      command: a.command,
      comment: a.comment,
      status: a.status,
      initial: { mode: a.initial.mode, command: a.initial.command, colors: a.initial.colors === null ? null : [...a.initial.colors] },
      thumbnail: cloneThumbnailOverride(a.thumbnail),
    })),
    settings: {
      orientation: { top: data.settings.orientation.top, front: data.settings.orientation.front },
      listMode: data.settings.listMode,
    },
  };
}

// 保存用の外側の包み。appVersion は参考情報で、読み込みの可否は schemaVersion だけで判定する。
export const toEnvelope = (data, appVersion) => ({
  format: DATA_FORMAT,
  schemaVersion: SCHEMA_VERSION,
  appVersion: String(appVersion ?? ""),
  data: cloneAppData(data),
});
