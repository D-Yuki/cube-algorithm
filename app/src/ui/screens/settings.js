// 設定画面（STEP 4-9）。キューブの初期方向、データバックアップ、アプリ情報を扱う。
// 編集するのは設定データの複製（下書き）。保存したときだけ設定データ（store）を更新し、キャンセルでは破棄する。
// 初期方向は3D再生と初期状態へ適用し、登録済み手動色配置は全体回転で合わせる。
// 登録済みコマンドは変更しない。最下部にアプリ情報（アプリ名・バージョン）を表示する。
import { el, button } from "../dom.js";
import { APP_NAME, APP_VERSION } from "../../core/app-info.js";
import { getData, getLoadError, getSettings, restoreData, updateSettings, defaultSettings } from "../../data/store.js";
import { setGuard, clearGuard } from "../nav-guard.js";
import { COLOR_INFO, FACES, colorName } from "../../core/cube-colors.js";
import { allowedFrontColors, frontAfterTopChange, orientationFaces } from "../../core/orientation.js";
import { createBackupEnvelope, formatTextExport, mergeBackupData, parseBackupText, validateBackupData } from "../../data/backup.js";

const FACE_LABELS = { U: "上", L: "左", F: "正面", R: "右", B: "背面", D: "下" };
const SVG_NS = "http://www.w3.org/2000/svg";
const STATUS_LABELS = ["未習", "練習中", "習得済"];

function svg(tag, attrs) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  return node;
}

function downloadFile(filename, content, type) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.hidden = true;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

// 上面・正面・右面が見える簡易キューブ（SVG）
function createPreview() {
  const root = svg("svg", { viewBox: "0 0 200 190", role: "img", "aria-label": "初期方向のプレビュー" });
  root.classList.add("orientation-svg");
  const faces = {
    U: "100,10 180,50 100,90 20,50",
    F: "20,50 100,90 100,180 20,140",
    R: "100,90 180,50 180,140 100,180",
  };
  const centers = { U: [100, 50], F: [60, 115], R: [140, 115] };
  const polys = {};
  const labels = {};
  for (const f of ["U", "F", "R"]) {
    const poly = svg("polygon", { points: faces[f], stroke: "#000", "stroke-width": "3", "stroke-linejoin": "round" });
    poly.dataset.face = f;
    const text = svg("text", { x: centers[f][0], y: centers[f][1], "text-anchor": "middle", "dominant-baseline": "middle", "font-size": "20", "font-weight": "700", fill: "#000" });
    root.append(poly);
    polys[f] = poly;
    labels[f] = text;
  }
  root.append(labels.U, labels.F, labels.R);
  return {
    root,
    update(colors) {
      for (const f of ["U", "F", "R"]) {
        const id = colors[FACES.indexOf(f)];
        polys[f].setAttribute("fill", COLOR_INFO[id].hex);
        labels[f].textContent = `${f} ${colorName(id)}`;
      }
    },
  };
}

export function renderSettings(main, { backHash }) {
  const saved = getSettings();
  const draft = getSettings();
  const snapshot = JSON.stringify(saved);
  const isDirty = () => JSON.stringify(draft) !== snapshot;

  // ---- 離脱確認 ----
  const leave = el("div", "confirm");
  leave.dataset.role = "leave-confirm";
  leave.setAttribute("role", "alertdialog");
  leave.hidden = true;
  const leaveText = el("p", "confirm-text", "保存していない設定の変更を破棄して移動します。");
  leaveText.dataset.role = "leave-text";
  const leaveActions = el("div", "form-actions");
  const discard = button("破棄して移動", "discard");
  const keep = button("編集を続ける", "keep-editing");
  leaveActions.append(discard, keep);
  leave.append(leaveText, leaveActions);
  let pendingDest = backHash;
  const goTo = (dest) => {
    clearGuard();
    window.location.hash = dest;
  };
  discard.addEventListener("click", () => goTo(pendingDest));
  keep.addEventListener("click", () => {
    leave.hidden = true;
  });
  const requestLeave = (dest) => {
    if (!isDirty()) {
      goTo(dest);
      return;
    }
    pendingDest = dest;
    leave.hidden = false;
    leave.scrollIntoView({ block: "nearest" });
  };
  setGuard({ isDirty, allow: () => false, onBlocked: requestLeave });

  // ---- 初期方向 ----
  const orientSection = el("section", "settings-section");
  orientSection.dataset.role = "orientation-section";
  orientSection.append(el("h2", "section-title", "キューブの初期方向"));
  orientSection.append(el("p", "note", "上面（U）と正面（F）の色を選びます。残りの4面は、物理的に正しいキューブになるよう自動で決まります。"));

  const choiceGroup = (role, label) => {
    const wrap = el("div", "choice-group");
    wrap.dataset.role = role;
    wrap.append(el("div", "field-label", label));
    const grid = el("div", "palette");
    grid.setAttribute("role", "group");
    grid.setAttribute("aria-label", label);
    const buttons = COLOR_INFO.map((c) => {
      const b = el("button", "btn palette-btn");
      b.type = "button";
      b.dataset.role = `${role}-color`;
      b.dataset.color = String(c.id);
      b.style.setProperty("--swatch", c.hex);
      grid.append(b);
      return b;
    });
    const current = el("p", "note");
    current.dataset.role = `${role}-current`;
    wrap.append(grid, current);
    return { wrap, buttons, current };
  };
  const top = choiceGroup("top", "上面（U）の色");
  const front = choiceGroup("front", "正面（F）の色");
  const frontNote = el("p", "note", "正面には、上面と同じ色と、上面の反対側の色（白と黄・緑と青・赤と橙）は選べません。");
  orientSection.append(top.wrap, front.wrap, frontNote);

  // ---- 方向確認用プレビュー・6面の色 ----
  const previewSection = el("section", "settings-section");
  previewSection.dataset.role = "orientation-preview";
  previewSection.append(el("h2", "section-title", "方向の確認"));
  const preview = createPreview();
  const previewWrap = el("div", "orientation-preview");
  previewWrap.append(preview.root);
  const summary = el("p", "orientation-summary");
  summary.dataset.role = "orientation-summary";
  const faceList = el("ul", "face-colors");
  faceList.dataset.role = "face-colors";
  const faceItems = FACES.map((f) => {
    const li = el("li", "face-color");
    li.dataset.face = f;
    const sw = el("span", "face-swatch");
    sw.dataset.role = "face-swatch";
    const txt = el("span", "face-color-text");
    li.append(sw, txt);
    faceList.append(li);
    return { sw, txt };
  });
  previewSection.append(previewWrap, summary, faceList);

  // ---- 操作 ----
  const resetBtn = button("初期設定に戻す", "reset-settings", "btn btn-wide");
  const note = el("p", "note", "保存した初期方向は3D再生と初期状態設定に適用されます。登録済みの手動色配置は全体回転で新しい方向へ合わせ、登録済みコマンドは変更しません。");
  note.dataset.role = "apply-note";
  const actions = el("div", "form-actions form-main-actions");
  const save = button("保存", "save", "btn btn-primary");
  const cancel = button("キャンセル", "cancel");
  actions.append(save, cancel);
  const settingsError = el("p", "form-error");
  settingsError.dataset.role = "settings-error";
  settingsError.hidden = true;
  settingsError.setAttribute("role", "alert");
  const clearSettingsError = () => {
    settingsError.textContent = "";
    settingsError.hidden = true;
  };

  // ---- バックアップ ----
  const backup = el("section", "settings-section");
  backup.dataset.role = "backup-section";
  backup.append(el("h2", "section-title", "バックアップ"));
  backup.append(el("p", "note", "登録データを端末へ保存・復元します。"));
  const backupActions = el("div", "backup-actions");
  const exportButton = button("JSONバックアップ出力", "backup-export", "btn btn-wide");
  const importButton = button("JSONバックアップ復元", "backup-import", "btn btn-wide");
  const textButton = button("テキスト出力", "backup-text", "btn btn-wide");
  backupActions.append(exportButton, importButton, textButton);

  const restorePanel = el("div", "backup-restore");
  restorePanel.dataset.role = "backup-restore-panel";
  restorePanel.hidden = true;
  const fileInput = el("input", "backup-file");
  fileInput.type = "file";
  fileInput.accept = ".json,application/json";
  fileInput.dataset.role = "backup-file";
  fileInput.hidden = true;
  const fileButton = button("バックアップファイルを選択", "backup-file-select");
  const fileName = el("p", "note", "ファイルはまだ選択されていません。");
  fileName.dataset.role = "backup-file-name";
  const restoreStatus = el("p", "field-error");
  restoreStatus.dataset.role = "backup-status";
  restoreStatus.hidden = true;
  restoreStatus.setAttribute("role", "status");
  const restoreModeLabel = el("label", "field-label", "復元方法");
  const restoreMode = el("select", "text-input");
  restoreMode.dataset.role = "backup-mode";
  for (const [value, label] of [["merge", "追加（既存設定を維持）"], ["replace", "上書き（全データを置換）"]]) {
    const option = el("option", "", label);
    option.value = value;
    restoreMode.append(option);
  }
  restoreModeLabel.append(restoreMode);
  const conflictLabel = el("label", "field-label");
  conflictLabel.dataset.role = "backup-conflict-label";
  conflictLabel.append(document.createTextNode("同名手順の処理"));
  const conflictMode = el("select", "text-input");
  conflictMode.dataset.role = "backup-conflict";
  for (const [value, label] of [["skip", "スキップ"], ["overwrite", "上書き"]]) {
    const option = el("option", "", label);
    option.value = value;
    conflictMode.append(option);
  }
  conflictLabel.append(conflictMode);
  const restoreSummary = el("p", "note", "");
  restoreSummary.dataset.role = "backup-summary";
  const restoreActions = el("div", "form-actions");
  const restoreButton = button("復元を実行", "backup-restore-confirm", "btn btn-primary");
  const restoreCancel = button("キャンセル", "backup-restore-cancel");
  restoreButton.disabled = true;
  restoreActions.append(restoreButton, restoreCancel);
  restorePanel.append(fileInput, fileButton, fileName, restoreModeLabel, conflictLabel, restoreSummary, restoreActions);
  backup.append(backupActions, restoreStatus, restorePanel);

  let pendingBackup = null;
  const showBackupStatus = (message, isError = false) => {
    restoreStatus.textContent = message;
    restoreStatus.hidden = message === "";
    restoreStatus.dataset.state = isError ? "error" : "ok";
  };
  const dateStamp = () => new Date().toISOString().slice(0, 10).replaceAll("-", "");
  exportButton.addEventListener("click", async () => {
    try {
      const envelope = await createBackupEnvelope(getData(), APP_VERSION);
      downloadFile(`cube-algorithm-backup-${dateStamp()}.json`, `${JSON.stringify(envelope, null, 2)}\n`, "application/json;charset=utf-8");
      showBackupStatus("JSONバックアップを出力しました。");
    } catch (error) {
      showBackupStatus(`出力できませんでした: ${error.message}`, true);
    }
  });
  textButton.addEventListener("click", async () => {
    try {
      const data = getData();
      const validation = await validateBackupData(data);
      if (!validation.ok) throw new Error(`出力対象のデータが不正です: ${validation.errors.join(" / ")}`);
      const text = `\uFEFF${formatTextExport(data)}`;
      downloadFile(`cube-algorithm-list-${dateStamp()}.txt`, text, "text/plain;charset=utf-8");
      showBackupStatus("テキストを出力しました。");
    } catch (error) {
      showBackupStatus(`出力できませんでした: ${error.message}`, true);
    }
  });
  importButton.addEventListener("click", () => {
    pendingBackup = null;
    restoreButton.disabled = true;
    restorePanel.hidden = false;
    restoreSummary.textContent = "";
    fileName.textContent = "ファイルはまだ選択されていません。";
    showBackupStatus("");
    fileInput.value = "";
    fileInput.click();
  });
  fileButton.addEventListener("click", () => fileInput.click());
  fileInput.addEventListener("change", async () => {
    const file = fileInput.files?.[0];
    pendingBackup = null;
    restoreButton.disabled = true;
    if (!file) {
      fileName.textContent = "ファイルはまだ選択されていません。";
      restoreSummary.textContent = "";
      return;
    }
    fileName.textContent = file.name;
    restoreSummary.textContent = "バックアップを検証しています…";
    showBackupStatus("");
    try {
      const parsed = await parseBackupText(await file.text());
      if (!parsed.ok) {
        restoreSummary.textContent = "";
        showBackupStatus(parsed.error, true);
        return;
      }
      pendingBackup = parsed.data;
      restoreButton.disabled = false;
      restoreSummary.textContent = `バージョン ${parsed.appVersion} / ${parsed.data.groups.length}グループ / ${parsed.data.algorithms.length}手順`;
    } catch (error) {
      restoreSummary.textContent = "";
      showBackupStatus(`バックアップを検証できませんでした: ${error.message}`, true);
    }
  });
  restoreMode.addEventListener("change", () => {
    conflictLabel.hidden = restoreMode.value !== "merge";
  });
  restoreCancel.addEventListener("click", () => {
    pendingBackup = null;
    restorePanel.hidden = true;
    showBackupStatus("");
  });
  restoreButton.addEventListener("click", () => {
    if (!pendingBackup) return;
    const replacing = restoreMode.value === "replace";
    if (replacing && !window.confirm("現在のすべてのグループ・手順・設定を置き換えます。既存データは失われます。続けますか？")) return;
    try {
      let candidate = pendingBackup;
      let summary = `${candidate.groups.length}グループ、${candidate.algorithms.length}手順を復元しました。`;
      if (!replacing) {
        if (getLoadError()) {
          showBackupStatus("現在の保存データを読み込めないため、追加復元できません。データを保持しました。", true);
          return;
        }
        const merged = mergeBackupData(pendingBackup, getData(), { conflict: conflictMode.value });
        candidate = merged.data;
        summary = `追加 ${merged.groupsAdded}グループ・${merged.algorithmsAdded}手順、上書き ${merged.algorithmsOverwritten}手順、スキップ ${merged.algorithmsSkipped}手順。`;
      }
      const result = restoreData(candidate, { force: replacing });
      if (!result.ok) {
        showBackupStatus(result.error ?? "復元できませんでした。既存データは変更していません。", true);
        return;
      }
      pendingBackup = null;
      restoreButton.disabled = true;
      restoreSummary.textContent = summary;
      showBackupStatus("復元しました。\n" + summary);
    } catch (error) {
      showBackupStatus(`復元できませんでした。既存データは変更していません。${error.message}`, true);
    }
  });
  restoreMode.dispatchEvent(new Event("change"));

  // ---- アプリ情報（最下部） ----
  const info = el("section", "settings-section");
  info.dataset.role = "app-info-section";
  info.append(el("h2", "section-title", "アプリ情報"));
  const infoList = el("dl", "app-info");
  for (const [role, label, value] of [
    ["app-info-name", "アプリ名", APP_NAME],
    ["app-info-version", "バージョン", APP_VERSION],
  ]) {
    const dt = el("dt", "", label);
    const dd = el("dd", "", value);
    dd.dataset.role = role;
    infoList.append(dt, dd);
  }
  info.append(infoList);

  // ---- 表示更新 ----
  const refresh = () => {
    const { top: t, front: f } = draft.orientation;
    const allowed = allowedFrontColors(t);
    for (const b of top.buttons) {
      const id = Number(b.dataset.color);
      const on = id === t;
      b.setAttribute("aria-pressed", String(on));
      b.textContent = on ? `${colorName(id)}✓` : colorName(id);
    }
    for (const b of front.buttons) {
      const id = Number(b.dataset.color);
      const on = id === f;
      const ok = allowed.includes(id);
      b.disabled = !ok;
      b.setAttribute("aria-pressed", String(on));
      b.textContent = on ? `${colorName(id)}✓` : ok ? colorName(id) : `${colorName(id)}×`;
    }
    top.current.textContent = `選択中: ${colorName(t)}`;
    front.current.textContent = `選択中: ${colorName(f)}`;
    const colors = orientationFaces(draft.orientation);
    preview.update(colors);
    summary.textContent = `上面: ${colorName(colors[0])} / 正面: ${colorName(colors[2])} / 右面: ${colorName(colors[3])}`;
    FACES.forEach((face, i) => {
      faceItems[i].sw.style.background = COLOR_INFO[colors[i]].hex;
      faceItems[i].txt.textContent = `${face}（${FACE_LABELS[face]}）: ${colorName(colors[i])}`;
    });
  };

  top.buttons.forEach((b) =>
    b.addEventListener("click", () => {
      const id = Number(b.dataset.color);
      draft.orientation.front = frontAfterTopChange(id, draft.orientation.front);
      draft.orientation.top = id;
      clearSettingsError();
      refresh();
    }),
  );
  front.buttons.forEach((b) =>
    b.addEventListener("click", () => {
      if (b.disabled) return;
      draft.orientation.front = Number(b.dataset.color);
      clearSettingsError();
      refresh();
    }),
  );
  resetBtn.addEventListener("click", () => {
    draft.orientation = { ...defaultSettings().orientation };
    clearSettingsError();
    refresh();
  });
  save.addEventListener("click", () => {
    const r = updateSettings(draft);
    if (!r.ok) {
      settingsError.textContent = r.error ?? "設定を保存できませんでした。もう一度お試しください。";
      settingsError.hidden = false;
      return;
    }
    clearSettingsError();
    goTo(backHash);
  });
  cancel.addEventListener("click", () => requestLeave(backHash));

  refresh();
  main.append(orientSection, previewSection, resetBtn, note, actions, settingsError, leave, backup, info);
}
