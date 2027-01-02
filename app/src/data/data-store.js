// 本番のデータ管理層（STEP 5-2〜5-6）。グループと手順を単一の正本で管理し、整合性（所属関係）を保つ。
// - persisted: 永続保存済みのデータ（localStorageに書かれている内容と一致）
// - working:   画面が参照するデータ。確定操作が成功したpersistedと同期する
// グループ・手順・statusの確定操作は候補へ対象変更だけを適用し、保存成功時だけ確定する。
// 初期方向と表示モードも個別に保存し、画面の下書きはこのストアに含めない。
// 保存先の操作は storage.js だけが行う（UI・このモジュールはlocalStorageに直接触れない）。

import { canonicalizeCommandAliases, parseCommand } from "../core/notation.js";
import { FACES, isValidColorLayout, hasNineOfEach, rotateColorsToCenters, solvedColors } from "../core/cube-colors.js";
import { DEFAULT_ORIENTATION, isValidOrientation, orientationFaces } from "../core/orientation.js";
import { createDefaultThumbnailSettings, cloneThumbnailSettings, cloneThumbnailOverride, isValidThumbnailSettings, isValidThumbnailOverride } from "../core/thumbnail.js";
import { createEmptyData, validateAppData, cloneAppData, LIST_MODES } from "./schema.js";
import { generateId, randomToken } from "./id.js";

export const STATUSES = [
  { key: "none", label: "未習" },
  { key: "learning", label: "練習中" },
  { key: "mastered", label: "習得済" },
];

export const INITIAL_MODES = [
  { key: "auto", label: "自動生成" },
  { key: "command", label: "コマンド指定" },
  { key: "manual", label: "手動色指定" },
];

export const newInitialState = () => ({ mode: "auto", command: "", colors: null });
export const defaultSettings = () => ({ orientation: { ...DEFAULT_ORIENTATION } });

const LOCKED_MESSAGE = "保存データの読み込みに失敗しているため、データを変更できません。";

export function createDataStore({ storage, random = randomToken }) {
  let persisted = createEmptyData();
  let working = createEmptyData();
  let loadError = null;

  // ---- 読み込み ----
  function load() {
    const r = storage.load();
    if (r.ok) {
      persisted = cloneAppData(r.data);
      working = cloneAppData(r.data);
      loadError = null;
    } else {
      persisted = createEmptyData();
      working = createEmptyData();
      loadError = r.error;
    }
    return r.ok;
  }

  const getLoadError = () => (loadError ? { ...loadError, details: [...loadError.details] } : null);
  const retryLoad = () => load();

  // ---- グループ変更の共通処理: 候補を作る → 検証 → 保存 → 成功したときだけ確定 ----
  function commitGroupChange(mutate) {
    if (loadError) return { ok: false, kind: "locked", error: LOCKED_MESSAGE };
    const candidatePersisted = cloneAppData(persisted);
    const candidateWorking = structuredClone(working);
    mutate(candidatePersisted);
    mutate(candidateWorking);
    const v = validateAppData(candidatePersisted);
    if (!v.ok) return { ok: false, kind: "invalid", error: "データの整合性を確認できなかったため、変更していません。" };
    const r = storage.save(candidatePersisted);
    if (!r.ok) return { ok: false, kind: "save", error: `保存できませんでした。${r.error.message}変更は反映されていません。もう一度お試しください。` };
    persisted = candidatePersisted;
    working = candidateWorking;
    return { ok: true };
  }

  const usedIds = () => new Set([...working.groups, ...working.algorithms, ...persisted.groups, ...persisted.algorithms].map((x) => x.id));

  // ---- グループ ----
  function listGroups() {
    return working.groups.map((g) => ({ ...structuredClone(g), count: working.algorithms.filter((a) => a.groupId === g.id).length }));
  }

  const getGroup = (id) => listGroups().find((g) => g.id === id) ?? null;

  function validateName(raw, excludeId) {
    const name = String(raw).trim();
    if (name === "") return { ok: false, kind: "validation", error: "グループ名を入力してください。" };
    if (working.groups.some((g) => g.id !== excludeId && g.name === name)) {
      return { ok: false, kind: "validation", error: "同じ名前のグループが既にあります。" };
    }
    return { ok: true, name };
  }

  const lockedResult = () => (loadError ? { ok: false, kind: "locked", error: LOCKED_MESSAGE } : null);

  function addGroup(raw) {
    const locked = lockedResult();
    if (locked) return locked;
    const v = validateName(raw, null);
    if (!v.ok) return v;
    const id = generateId("g", usedIds(), random);
    const r = commitGroupChange((d) => d.groups.push({ id, name: v.name, thumbnail: createDefaultThumbnailSettings() }));
    return r.ok ? { ok: true, id } : r;
  }

  function renameGroup(id, raw) {
    const locked = lockedResult();
    if (locked) return locked;
    const v = validateName(raw, id);
    if (!v.ok) return v;
    if (!working.groups.some((x) => x.id === id)) return { ok: false, kind: "validation", error: "グループが見つかりません。" };
    return commitGroupChange((d) => {
      d.groups.find((x) => x.id === id).name = v.name;
    });
  }

  // 所属する手順も同時に削除する（1回の保存で確定。途中までの削除は発生しない）。
  function deleteGroup(id) {
    const locked = lockedResult();
    if (locked) return locked;
    if (!working.groups.some((x) => x.id === id)) return { ok: false, kind: "validation", error: "グループが見つかりません。" };
    return commitGroupChange((d) => {
      d.groups = d.groups.filter((g) => g.id !== id);
      d.algorithms = d.algorithms.filter((a) => a.groupId !== id);
    });
  }

  // 先頭・末尾を越える移動は何もしない（保存もしない）。
  function moveGroup(id, delta) {
    const locked = lockedResult();
    if (locked) return locked;
    const i = working.groups.findIndex((g) => g.id === id);
    const j = i + delta;
    if (i < 0 || j < 0 || j >= working.groups.length) return { ok: true, changed: false };
    const r = commitGroupChange((d) => {
      const a = d.groups.findIndex((g) => g.id === id);
      [d.groups[a], d.groups[a + delta]] = [d.groups[a + delta], d.groups[a]];
    });
    return r.ok ? { ok: true, changed: true } : r;
  }

  function reorderGroups(ids) {
    const locked = lockedResult();
    if (locked) return locked;
    const order = Array.isArray(ids) ? [...ids] : [];
    const currentIds = working.groups.map((group) => group.id);
    const persistedIds = persisted.groups.map((group) => group.id);
    const validOrder = (available) => order.length === available.length && new Set(order).size === order.length && order.every((id) => available.includes(id));
    if (!validOrder(currentIds) || !validOrder(persistedIds)) {
      return { ok: false, kind: "validation", error: "グループの並び替え対象が不正です。" };
    }
    if (order.every((id, index) => id === currentIds[index])) return { ok: true, changed: false };
    const r = commitGroupChange((data) => {
      const byId = new Map(data.groups.map((group) => [group.id, group]));
      data.groups = order.map((id) => byId.get(id));
    });
    return r.ok ? { ok: true, changed: true } : r;
  }

  function setGroupThumbnailSettings(id, settings) {
    const locked = lockedResult();
    if (locked) return locked;
    if (!working.groups.some((group) => group.id === id)) return { ok: false, kind: "validation", error: "グループが見つかりません。" };
    if (!isValidThumbnailSettings(settings)) return { ok: false, kind: "validation", error: "グループのサムネイル設定が不正です。" };
    const next = cloneThumbnailSettings(settings);
    const current = working.groups.find((group) => group.id === id).thumbnail;
    if (JSON.stringify(current) === JSON.stringify(next)) return { ok: true, changed: false };
    const result = commitGroupChange((data) => {
      const group = data.groups.find((item) => item.id === id);
      if (group) group.thumbnail = cloneThumbnailSettings(next);
    });
    return result.ok ? { ok: true, changed: true } : result;
  }

  // ---- 手順 ----
  const countAlgorithms = () => working.algorithms.length;

  const withGroupName = (a) => ({ ...a, thumbnail: cloneThumbnailOverride(a.thumbnail), groupName: working.groups.find((g) => g.id === a.groupId)?.name ?? "" });

  // sort: "free"（自由順）| "name"（名前順）| "status"（習得状況順。同一状況内は自由順）。
  // 自由順の元配列は並び替えない（コピーに対して並べ替える）。
  function listAlgorithms({ groupId = null, sort = "free" } = {}) {
    let list = working.algorithms.filter((a) => groupId === null || a.groupId === groupId).map(withGroupName);
    if (sort === "name") list = [...list].sort((a, b) => a.name.localeCompare(b.name, "ja"));
    else if (sort === "status") list = [...list].sort((a, b) => a.status - b.status);
    return list;
  }

  function cycleStatus(id) {
    const locked = lockedResult();
    if (locked) return { ...locked, errors: { general: locked.error } };
    const algorithm = working.algorithms.find((x) => x.id === id);
    if (!algorithm || !persisted.algorithms.some((x) => x.id === id)) {
      const error = "手順が見つかりません。";
      return { ok: false, kind: "validation", error, errors: { general: error } };
    }
    if (!Number.isInteger(algorithm.status) || algorithm.status < 0 || algorithm.status >= STATUSES.length) {
      const error = "習得状況が不正です。";
      return { ok: false, kind: "validation", error, errors: { general: error } };
    }
    const status = (algorithm.status + 1) % STATUSES.length;
    return commitAlgorithmChange((data) => {
      const target = data.algorithms.find((x) => x.id === id);
      if (target) target.status = status;
    });
  }

  function getAlgorithm(id) {
    const a = working.algorithms.find((x) => x.id === id);
    return a ? structuredClone(a) : null;
  }

  // 保存前の検証。draft: {name, groupId, command, comment, status, initial}。
  // コマンドの原文は変更せず、妥当性だけを notation.js の解析結果で判定する。
  function validateAlgorithm(draft, excludeId = null) {
    const errors = {};
    const name = String(draft.name ?? "").trim();
    if (name === "") errors.name = "手順名を入力してください。";
    else if (working.algorithms.some((a) => a.id !== excludeId && a.name === name)) errors.name = "同じ名前の手順が既にあります。";
    if (!working.groups.some((g) => g.id === draft.groupId)) errors.group = "所属グループを選択してください。";
    const command = String(draft.command ?? "");
    if (command.trim() === "") errors.command = "コマンドを入力してください。";
    else {
      const r = parseCommand(command);
      if (!r.ok) errors.command = "コマンドに不正な記号があります。";
      else if (r.moveCount === 0) errors.command = "コマンドを入力してください。";
    }
    if (!STATUSES[draft.status]) errors.status = "習得状況が不正です。";
    if (!INITIAL_MODES.some((m) => m.key === draft.initial?.mode)) errors.initial = "初期状態の設定方式が不正です。";
    else if (draft.initial.mode === "command" && !parseCommand(String(draft.initial.command ?? "")).ok) {
      errors.initial = "初期状態のコマンドに不正な記号があります。";
    } else if (draft.initial.mode === "manual") {
      const colors = draft.initial.colors ?? solvedColors();
      if (!isValidColorLayout(colors) || !hasNineOfEach(colors)) errors.initial = "初期状態の色配置が不正です（各色は9マスずつ必要です）。";
    }
    if (Object.hasOwn(draft, "thumbnail") && !isValidThumbnailOverride(draft.thumbnail)) errors.thumbnail = "個別サムネイル設定が不正です。";
    return { ok: Object.keys(errors).length === 0, errors, name };
  }

  const fromDraft = (draft, name) => {
    const initial = structuredClone(draft.initial);
    initial.command = canonicalizeCommandAliases(String(initial.command ?? ""));
    return {
      groupId: draft.groupId,
      name,
      command: canonicalizeCommandAliases(String(draft.command)),
      comment: String(draft.comment ?? ""),
      status: draft.status,
      initial,
    };
  };

  function commitAlgorithmChange(mutate) {
    const locked = lockedResult();
    if (locked) return { ...locked, errors: { general: locked.error } };
    const candidatePersisted = cloneAppData(persisted);
    const candidateWorking = structuredClone(working);
    mutate(candidatePersisted);
    mutate(candidateWorking);
    const v = validateAppData(candidatePersisted);
    if (!v.ok) {
      const error = "データの整合性を確認できなかったため、変更していません。";
      return { ok: false, kind: "invalid", error, errors: { general: error } };
    }
    const r = storage.save(candidatePersisted);
    if (!r.ok) {
      const error = `保存できませんでした。${r.error.message}変更は反映されていません。もう一度お試しください。`;
      return { ok: false, kind: "save", error, errors: { general: error } };
    }
    persisted = candidatePersisted;
    working = candidateWorking;
    return { ok: true };
  }

  function addAlgorithm(draft) {
    const locked = lockedResult();
    if (locked) return { ...locked, errors: { general: locked.error } };
    const v = validateAlgorithm(draft, null);
    if (!v.ok) return { ...v, kind: "validation", error: Object.values(v.errors)[0] };
    const id = generateId("a", usedIds(), random);
    const algorithm = { id, ...fromDraft(draft, v.name), thumbnail: Object.hasOwn(draft, "thumbnail") ? cloneThumbnailOverride(draft.thumbnail) : null };
    const r = commitAlgorithmChange((d) => d.algorithms.push(structuredClone(algorithm)));
    return r.ok ? { ok: true, id } : r;
  }

  function updateAlgorithm(id, draft) {
    const locked = lockedResult();
    if (locked) return { ...locked, errors: { general: locked.error } };
    const i = working.algorithms.findIndex((a) => a.id === id);
    if (i < 0) return { ok: false, errors: { general: "手順が見つかりません。" } };
    const v = validateAlgorithm(draft, id);
    if (!v.ok) return { ...v, kind: "validation", error: Object.values(v.errors)[0] };
    const algorithm = { id, ...fromDraft(draft, v.name) };
    const r = commitAlgorithmChange((d) => {
      const index = d.algorithms.findIndex((a) => a.id === id);
      if (index >= 0) d.algorithms[index] = {
        ...structuredClone(algorithm),
        thumbnail: Object.hasOwn(draft, "thumbnail") ? cloneThumbnailOverride(draft.thumbnail) : cloneThumbnailOverride(d.algorithms[index].thumbnail),
      };
    });
    return r.ok ? { ok: true, id } : r;
  }

  function setAlgorithmThumbnailOverride(id, thumbnail) {
    const locked = lockedResult();
    if (locked) return locked;
    if (!working.algorithms.some((algorithm) => algorithm.id === id)) return { ok: false, kind: "validation", error: "手順が見つかりません。" };
    if (!isValidThumbnailOverride(thumbnail)) return { ok: false, kind: "validation", error: "個別サムネイル設定が不正です。" };
    const next = cloneThumbnailOverride(thumbnail);
    const current = working.algorithms.find((algorithm) => algorithm.id === id).thumbnail;
    if (JSON.stringify(current) === JSON.stringify(next)) return { ok: true, changed: false };
    const result = commitAlgorithmChange((data) => {
      const algorithm = data.algorithms.find((item) => item.id === id);
      if (algorithm) algorithm.thumbnail = cloneThumbnailOverride(next);
    });
    return result.ok ? { ok: true, changed: true } : result;
  }

  function deleteAlgorithm(id) {
    const locked = lockedResult();
    if (locked) return { ...locked, errors: { general: locked.error } };
    if (!working.algorithms.some((a) => a.id === id)) {
      const error = "手順が見つかりません。";
      return { ok: false, kind: "validation", error, errors: { general: error } };
    }
    return commitAlgorithmChange((d) => {
      d.algorithms = d.algorithms.filter((a) => a.id !== id);
    });
  }

  function moveAlgorithm(id, delta, groupId = null) {
    const locked = lockedResult();
    if (locked) return { ...locked, errors: { general: locked.error } };
    const index = working.algorithms.findIndex((a) => a.id === id);
    if (index < 0 || ![-1, 1].includes(delta)) {
      const error = "手順の並び替え対象が不正です。";
      return { ok: false, kind: "validation", error, errors: { general: error } };
    }
    if (groupId !== null && working.algorithms[index].groupId !== groupId) {
      const error = "手順の所属グループが一致しません。";
      return { ok: false, kind: "validation", error, errors: { general: error } };
    }
    let target = index + delta;
    if (groupId !== null) {
      while (target >= 0 && target < working.algorithms.length && working.algorithms[target].groupId !== groupId) target += delta;
    }
    if (target < 0 || target >= working.algorithms.length) return { ok: true, changed: false };
    const r = commitAlgorithmChange((d) => {
      const from = d.algorithms.findIndex((a) => a.id === id);
      let to = from + delta;
      if (groupId !== null) {
        while (to >= 0 && to < d.algorithms.length && d.algorithms[to].groupId !== groupId) to += delta;
      }
      [d.algorithms[from], d.algorithms[to]] = [d.algorithms[to], d.algorithms[from]];
    });
    return r.ok ? { ok: true, changed: true } : r;
  }

  function reorderAlgorithms(ids, groupId = null) {
    const locked = lockedResult();
    if (locked) return { ...locked, errors: { general: locked.error } };
    if (groupId !== null && (!working.groups.some((group) => group.id === groupId) || !persisted.groups.some((group) => group.id === groupId))) {
      const error = "所属グループが見つかりません。";
      return { ok: false, kind: "validation", error, errors: { general: error } };
    }
    const order = Array.isArray(ids) ? [...ids] : [];
    const current = (data) => data.algorithms.filter((algorithm) => groupId === null || algorithm.groupId === groupId);
    const validOrder = (available) => {
      const availableIds = available.map((algorithm) => algorithm.id);
      return order.length === availableIds.length && new Set(order).size === order.length && order.every((id) => availableIds.includes(id));
    };
    const currentAlgorithms = current(working);
    if (!validOrder(currentAlgorithms) || !validOrder(current(persisted))) {
      const error = "手順の並び替え対象が不正です。";
      return { ok: false, kind: "validation", error, errors: { general: error } };
    }
    if (order.every((id, index) => id === currentAlgorithms[index].id)) return { ok: true, changed: false };
    const r = commitAlgorithmChange((data) => {
      const byId = new Map(data.algorithms.map((algorithm) => [algorithm.id, algorithm]));
      const reordered = order.map((id) => byId.get(id));
      if (groupId === null) {
        data.algorithms = reordered;
      } else {
        let next = 0;
        data.algorithms = data.algorithms.map((algorithm) => algorithm.groupId === groupId ? reordered[next++] : algorithm);
      }
    });
    return r.ok ? { ok: true, changed: true } : r;
  }

  // ---- アプリ設定・表示モード ----
  const getSettings = () => ({ orientation: { ...working.settings.orientation } });

  function validateSettings(draft) {
    const errors = {};
    if (!isValidOrientation(draft?.orientation)) errors.orientation = "初期方向の組み合わせが不正です（正面には上面と同じ色・反対色を指定できません）。";
    return { ok: Object.keys(errors).length === 0, errors };
  }

  function updateSettings(draft) {
    const v = validateSettings(draft);
    if (!v.ok) return { ...v, kind: "validation", error: Object.values(v.errors)[0] };
    const locked = lockedResult();
    if (locked) return locked;
    const orientation = { top: draft.orientation.top, front: draft.orientation.front };
    const targetCenters = orientationFaces(orientation);
    const colorsAligned = working.algorithms.every((algorithm) =>
      algorithm.initial.colors === null || FACES.every((_, face) => algorithm.initial.colors[face * 9 + 4] === targetCenters[face]),
    );
    if (orientation.top === working.settings.orientation.top && orientation.front === working.settings.orientation.front && colorsAligned) {
      return { ok: true, changed: false };
    }
    return commitSettingsChange((data) => {
      for (const algorithm of data.algorithms) {
        if (algorithm.initial.colors === null) continue;
        const rotated = rotateColorsToCenters(algorithm.initial.colors, targetCenters);
        if (rotated === null) throw new Error("登録済みの手動色配置を回転できません。");
        algorithm.initial.colors = rotated;
      }
      data.settings.orientation = { ...orientation };
    });
  }

  const getListMode = () => working.settings.listMode;
  function setListMode(mode) {
    const locked = lockedResult();
    if (locked) return locked;
    if (!LIST_MODES.includes(mode)) return { ok: false, kind: "validation", error: "手順一覧の表示モードが不正です。" };
    if (mode === working.settings.listMode) return { ok: true, changed: false };
    return commitSettingsChange((data) => { data.settings.listMode = mode; });
  }

  function commitSettingsChange(mutate) {
    const candidatePersisted = cloneAppData(persisted);
    const candidateWorking = structuredClone(working);
    try {
      mutate(candidatePersisted);
      mutate(candidateWorking);
    } catch (error) {
      return { ok: false, kind: "invalid", error: error.message };
    }
    const v = validateAppData(candidatePersisted);
    if (!v.ok) return { ok: false, kind: "invalid", error: "設定データの整合性を確認できなかったため、変更していません。" };
    const r = storage.save(candidatePersisted);
    if (!r.ok) return { ok: false, kind: "save", error: `保存できませんでした。${r.error.message}変更は反映されていません。もう一度お試しください。` };
    persisted = candidatePersisted;
    working = candidateWorking;
    return { ok: true, changed: true };
  }

  function restoreData(data, { force = false } = {}) {
    if (loadError && !force) return { ok: false, kind: "locked", error: LOCKED_MESSAGE };
    const validation = validateAppData(data);
    if (!validation.ok) {
      return { ok: false, kind: "invalid", error: "復元データの整合性を確認できません。", details: validation.errors };
    }
    const candidate = cloneAppData(data);
    for (const algorithm of candidate.algorithms) {
      algorithm.command = canonicalizeCommandAliases(algorithm.command);
      algorithm.initial.command = canonicalizeCommandAliases(algorithm.initial.command);
    }
    const result = storage.save(candidate, { force });
    if (!result.ok) {
      return { ok: false, kind: "save", error: `復元データを保存できませんでした。${result.error.message}` };
    }
    persisted = cloneAppData(candidate);
    working = cloneAppData(candidate);
    loadError = null;
    return { ok: true };
  }

  load();

  return {
    getLoadError, retryLoad,
    listGroups, getGroup, addGroup, renameGroup, deleteGroup, moveGroup, reorderGroups,
    setGroupThumbnailSettings,
    countAlgorithms, listAlgorithms, cycleStatus, moveAlgorithm, reorderAlgorithms, getAlgorithm,
    validateAlgorithm, addAlgorithm, updateAlgorithm, setAlgorithmThumbnailOverride, deleteAlgorithm,
    getSettings, validateSettings, updateSettings, getListMode, setListMode,
    getData: () => cloneAppData(working),
    restoreData,
    // 検証用: 永続保存済みデータの複製（画面からは使わない）
    snapshotPersisted: () => cloneAppData(persisted),
  };
}
