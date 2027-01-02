import { canonicalizeCommandAliases, parseCommand } from "../core/notation.js";
import { loadKpuzzle } from "../core/initial-state.js";
import { COLOR_INFO, FACES, rotateColorsToCenters } from "../core/cube-colors.js";
import { orientationFaces } from "../core/orientation.js";
import { generateId, randomToken } from "./id.js";
import { cloneAppData, DATA_FORMAT, LEGACY_SCHEMA_VERSION, migrateAppData, SCHEMA_VERSION, toEnvelope, validateAppData } from "./schema.js";

const object = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const STATUS_LABELS = ["未習", "練習中", "習得済"];
const MODE_LABELS = { auto: "自動生成", command: "コマンド指定", manual: "手動色指定" };

function canonicalizeDataCommands(data) {
  const canonical = cloneAppData(data);
  for (const algorithm of canonical.algorithms) {
    algorithm.command = canonicalizeCommandAliases(algorithm.command);
    algorithm.initial.command = canonicalizeCommandAliases(algorithm.initial.command);
  }
  return canonical;
}

export async function createBackupEnvelope(data, appVersion) {
  const validation = await validateBackupData(data);
  if (!validation.ok) throw new Error(`バックアップ対象のデータが不正です: ${validation.errors.join(" / ")}`);
  return toEnvelope(canonicalizeDataCommands(data), appVersion);
}

export async function validateBackupData(data) {
  const structure = validateAppData(data);
  if (!structure.ok) return { ok: false, errors: structure.errors };

  const errors = [];
  for (const [index, algorithm] of data.algorithms.entries()) {
    const command = parseCommand(algorithm.command);
    if (!command.ok || command.moveCount === 0) errors.push(`手順[${index + 1}]「${algorithm.name}」のコマンドが不正です`);
    if (algorithm.initial.mode === "command" && !parseCommand(algorithm.initial.command).ok) {
      errors.push(`手順[${index + 1}]「${algorithm.name}」の初期状態コマンドが不正です`);
    }
  }
  if (errors.length) return { ok: false, errors };

  const manualAlgorithms = data.algorithms.filter((algorithm) => algorithm.initial.mode === "manual" && algorithm.initial.colors !== null);
  if (manualAlgorithms.length) {
    const { analyzeColors } = await import("../core/cube-state.js");
    const kpuzzle = await loadKpuzzle();
    for (const algorithm of manualAlgorithms) {
      const analysis = await analyzeColors(algorithm.initial.colors, kpuzzle);
      if (!analysis.ok) errors.push(`手順「${algorithm.name}」の手動色配置が物理的に不正です: ${analysis.errors.map((error) => error.message).join(" / ")}`);
    }
  }
  return { ok: errors.length === 0, errors };
}

export async function parseBackupText(text) {
  let envelope;
  try {
    envelope = JSON.parse(text);
  } catch {
    return { ok: false, error: "JSONとして読み取れません。ファイルの内容を確認してください。" };
  }
  if (!object(envelope) || envelope.format !== DATA_FORMAT || !Number.isInteger(envelope.schemaVersion)) {
    return { ok: false, error: "バックアップの形式が不正です。" };
  }
  if (![LEGACY_SCHEMA_VERSION, SCHEMA_VERSION].includes(envelope.schemaVersion)) {
    return { ok: false, error: `未対応のバックアップ形式です（schemaVersion=${envelope.schemaVersion}）。` };
  }
  if (typeof envelope.appVersion !== "string") return { ok: false, error: "バックアップのappVersionが不正です。" };
  const data = migrateAppData(envelope.data, envelope.schemaVersion);
  const validation = await validateBackupData(data);
  if (!validation.ok) return { ok: false, error: `バックアップデータが不正です: ${validation.errors.join(" / ")}` };
  return { ok: true, data: canonicalizeDataCommands(data), appVersion: envelope.appVersion };
}

export function mergeBackupData(imported, current, { conflict = "skip", random = randomToken } = {}) {
  if (!validateAppData(imported).ok || !validateAppData(current).ok) throw new Error("追加復元のデータ構造が不正です。");
  if (conflict !== "skip" && conflict !== "overwrite") throw new Error("同名手順の処理方法が不正です。");

  const merged = cloneAppData(current);
  const usedIds = new Set([...merged.groups, ...merged.algorithms].map((item) => item.id));
  const groupIds = new Map();
  let groupsAdded = 0;
  let algorithmsAdded = 0;
  let algorithmsSkipped = 0;
  let algorithmsOverwritten = 0;

  for (const group of imported.groups) {
    const existing = merged.groups.find((item) => item.name === group.name);
    if (existing) {
      groupIds.set(group.id, existing.id);
      continue;
    }
    const id = usedIds.has(group.id) ? generateId("g", usedIds, random) : group.id;
    usedIds.add(id);
    groupIds.set(group.id, id);
    merged.groups.push({ id, name: group.name, thumbnail: structuredClone(group.thumbnail) });
    groupsAdded++;
  }

  const targetCenters = orientationFaces(merged.settings.orientation);
  for (const source of canonicalizeDataCommands(imported).algorithms) {
    const groupId = groupIds.get(source.groupId);
    if (!groupId) throw new Error(`手順「${source.name}」の所属グループを解決できません。`);
    const initial = structuredClone(source.initial);
    if (initial.colors !== null) {
      const colors = rotateColorsToCenters(initial.colors, targetCenters);
      if (colors === null) throw new Error(`手順「${source.name}」の手動色配置を現在の初期方向へ変換できません。`);
      initial.colors = colors;
    }
    const existingIndex = merged.algorithms.findIndex((algorithm) => algorithm.name === source.name);
    if (existingIndex >= 0) {
      if (conflict === "skip") {
        algorithmsSkipped++;
        continue;
      }
      merged.algorithms[existingIndex] = { ...structuredClone(source), id: merged.algorithms[existingIndex].id, groupId, initial };
      algorithmsOverwritten++;
      continue;
    }

    const id = usedIds.has(source.id) ? generateId("a", usedIds, random) : source.id;
    usedIds.add(id);
    merged.algorithms.push({ ...structuredClone(source), id, groupId, initial });
    algorithmsAdded++;
  }

  const validation = validateAppData(merged);
  if (!validation.ok) throw new Error(`追加復元後のデータが不正です: ${validation.errors.join(" / ")}`);
  return { data: merged, groupsAdded, algorithmsAdded, algorithmsSkipped, algorithmsOverwritten };
}

export function formatTextExport(data) {
  const validation = validateAppData(data);
  if (!validation.ok) throw new Error(`出力データが不正です: ${validation.errors.join(" / ")}`);
  const canonical = canonicalizeDataCommands(data);
  const blocks = canonical.groups.map((group) => {
    const algorithms = canonical.algorithms.filter((algorithm) => algorithm.groupId === group.id);
    const entries = algorithms.map((algorithm, index) => {
      const initial = algorithm.initial;
      const initialLines = [
        `初期状態: ${MODE_LABELS[initial.mode]}`,
        `初期状態コマンド:\n${initial.command}`,
      ];
      if (initial.colors !== null) {
        initialLines.push(`手動色配置:\n${FACES.map((face, faceIndex) => `${face}: ${initial.colors.slice(faceIndex * 9, faceIndex * 9 + 9).map((color) => COLOR_INFO[color].name).join(" ")}`).join("\n")}`);
      }
      return [
        `## ${index + 1}. ${algorithm.name}`,
        `コマンド（${parseCommand(algorithm.command).moveCount}手）:\n${algorithm.command}`,
        `習得状況: ${STATUS_LABELS[algorithm.status]}`,
        `コメント:\n${algorithm.comment}`,
        ...initialLines,
      ].join("\n");
    });
    return [`# ${group.name}`, ...entries].join("\n\n");
  });
  const orientation = canonical.settings.orientation;
  return [
    "Cube アルゴリズム 手順一覧",
    `初期方向: 上面=${COLOR_INFO[orientation.top].name} / 正面=${COLOR_INFO[orientation.front].name}`,
    `一覧表示: ${canonical.settings.listMode === "compact" ? "簡易" : "詳細"}`,
    ...blocks,
  ].join("\n\n");
}