// localStorage への保存・読み込み（STEP 5-1）。localStorage を直接触るのはこのモジュールだけにする。
// 方針: 異常を検出しても既存の保存データを削除・初期データで上書きしない。保存の失敗を成功として扱わない。

import { SCHEMA_VERSION, LEGACY_SCHEMA_VERSION, DATA_FORMAT, createEmptyData, migrateAppData, validateAppData, cloneAppData, toEnvelope } from "./schema.js";
import { STORAGE_KEYS } from "./storage-keys.js";

export const ERROR_CODES = Object.freeze({
  ACCESS_FAILED: "ACCESS_FAILED", // localStorage にアクセスできない
  INVALID_JSON: "INVALID_JSON",
  INVALID_STRUCTURE: "INVALID_STRUCTURE",
  UNSUPPORTED_VERSION: "UNSUPPORTED_VERSION",
  INVALID_DATA: "INVALID_DATA", // 保存しようとしたデータが不正（書き込みは行わない）
  QUOTA_EXCEEDED: "QUOTA_EXCEEDED",
  WRITE_FAILED: "WRITE_FAILED",
  BLOCKED_BY_LOAD_ERROR: "BLOCKED_BY_LOAD_ERROR", // 読み込み異常の未解決中は上書き保存しない
});

const MESSAGES = {
  ACCESS_FAILED: "ブラウザの保存領域にアクセスできません。",
  INVALID_JSON: "保存データが壊れています（JSONとして読み取れません）。",
  INVALID_STRUCTURE: "保存データの構造が不正です。",
  UNSUPPORTED_VERSION: "未対応の保存データ形式です（新しいバージョンのアプリで保存された可能性があります）。",
  INVALID_DATA: "保存しようとしたデータが不正です。保存していません。",
  QUOTA_EXCEEDED: "保存容量が不足しています。保存していません。",
  WRITE_FAILED: "保存に失敗しました。",
  BLOCKED_BY_LOAD_ERROR: "保存データの読み込みに失敗しているため、既存データを守るため保存していません。",
};

const fail = (code, details = []) => ({ ok: false, error: { code, message: MESSAGES[code], details } });

const isQuotaError = (e) =>
  !!e && (e.name === "QuotaExceededError" || e.name === "NS_ERROR_DOM_QUOTA_REACHED" || e.code === 22 || e.code === 1014);

// backend: localStorage 互換オブジェクトを返す関数（アクセス時の例外を捕捉するため関数にする）。
export function createStorage({ backend = () => globalThis.localStorage, key = STORAGE_KEYS.data, appVersion = "" } = {}) {
  let blocked = false; // 読み込み異常のまま上書きしないためのフラグ

  const store = () => {
    const s = backend();
    if (!s || typeof s.getItem !== "function" || typeof s.setItem !== "function") throw new Error("storage unavailable");
    return s;
  };

  function load() {
    let raw;
    try {
      raw = store().getItem(key);
    } catch {
      blocked = true;
      return fail(ERROR_CODES.ACCESS_FAILED);
    }
    if (raw === null) {
      blocked = false;
      return { ok: true, empty: true, data: createEmptyData() }; // 初回起動。書き込みはしない。
    }
    const bad = (code, details) => {
      blocked = true;
      return fail(code, details);
    };
    let env;
    try {
      env = JSON.parse(raw);
    } catch {
      return bad(ERROR_CODES.INVALID_JSON);
    }
    if (!env || typeof env !== "object" || Array.isArray(env) || env.format !== DATA_FORMAT || !("schemaVersion" in env)) {
      return bad(ERROR_CODES.INVALID_STRUCTURE, ["保存データの外枠が不正です"]);
    }
    if (!Number.isInteger(env.schemaVersion) || ![LEGACY_SCHEMA_VERSION, SCHEMA_VERSION].includes(env.schemaVersion)) {
      return bad(ERROR_CODES.UNSUPPORTED_VERSION, [`schemaVersion=${String(env.schemaVersion)}（対応: ${SCHEMA_VERSION}）`]);
    }
    const migratedData = migrateAppData(env.data, env.schemaVersion);
    const v = validateAppData(migratedData);
    if (!v.ok) return bad(ERROR_CODES.INVALID_STRUCTURE, v.errors);
    blocked = false;
    return { ok: true, empty: false, data: cloneAppData(migratedData), schemaVersion: env.schemaVersion, appVersion: String(env.appVersion ?? "") };
  }

  // force: 読み込み異常を承知の上で上書きする場合のみ true（ユーザーの明示操作用。現段階では未使用）。
  function save(data, { force = false } = {}) {
    if (blocked && !force) return fail(ERROR_CODES.BLOCKED_BY_LOAD_ERROR);
    const v = validateAppData(data);
    if (!v.ok) return fail(ERROR_CODES.INVALID_DATA, v.errors);
    const text = JSON.stringify(toEnvelope(data, appVersion)); // この時点で呼び出し側の参照から切り離す
    let s;
    let previous;
    try {
      s = store();
      previous = s.getItem(key);
    } catch {
      return fail(ERROR_CODES.ACCESS_FAILED);
    }
    try {
      s.setItem(key, text);
    } catch (e) {
      return fail(isQuotaError(e) ? ERROR_CODES.QUOTA_EXCEEDED : ERROR_CODES.WRITE_FAILED);
    }
    let written;
    try {
      written = s.getItem(key);
    } catch {
      written = null;
    }
    if (written !== text) {
      try {
        if (previous === null) s.removeItem(key);
        else s.setItem(key, previous);
      } catch {
        // 復旧失敗は失敗として報告する（成功扱いにしない）
      }
      return fail(ERROR_CODES.WRITE_FAILED, ["書き込み内容を確認できませんでした"]);
    }
    blocked = false;
    return { ok: true };
  }

  return { load, save, key };
}
