import { el, link, button } from "../dom.js";
import { INITIAL_MODES } from "../../data/store.js";
import { setGuard, clearGuard } from "../nav-guard.js";
import { getFormSession, markResume, isFormDirty } from "./algorithm-form.js";
import { createCommandKeyboard, describeCommand } from "../command-keyboard.js";
import { setCleanup } from "../screen-cleanup.js";
import { parseCommand } from "../../core/notation.js";
import { createInitialSetup, loadKpuzzle } from "../../core/initial-state.js";
import { createCubeView } from "../../core/cube-view.js";
import { orientationFaces } from "../../core/orientation.js";
import * as store from "../../data/store.js";
import {
  COLOR_INFO,
  FACES,
  NET_LAYOUT,
  colorName,
  countColors,
  hasNineOfEach,
  isCenter,
  isSolvedColors,
  isValidColorLayout,
  rotateColorsToCenters,
  solvedColors,
  stickerName,
} from "../../core/cube-colors.js";

// 初期状態設定画面（STEP 8）。
// ここで編集するのは、手順の下書き（algorithm-form.js の session.draft）から複製した「作業用コピー」。
// 「設定を反映」を押したときだけ下書きへ書き戻し、キャンセルでは破棄する。仮データ本体は手順フォームの保存まで変更しない。
// 入力中の作業コピーとプレビューは画面内だけに保持し、反映時に親の下書きへ書き戻す。

const MODE_HELP = {
  auto: "登録した手順を実行すると完成状態になる初期状態を、自動で作ります。この方式では入力は不要です。",
  command: "完成状態にここで指定したコマンドを実行した状態を、初期状態にします。空欄の場合は完成状態です。",
  manual: "展開図で色を選んで、マスをタップして色を設定します。センター（各面の中央）は変更できません。",
};

const withDefaults = (initial, centers) => ({
  mode: INITIAL_MODES.some((m) => m.key === initial?.mode) ? initial.mode : "auto",
  command: typeof initial?.command === "string" ? initial.command : "",
  colors: isValidColorLayout(initial?.colors)
    ? rotateColorsToCenters(initial.colors, centers) ?? solvedColors(centers)
    : solvedColors(centers),
});

export function renderInitialState(main, { id, backHash }) {
  const session = getFormSession(id);
  if (!session) {
    // 直接URL・再読み込みなどで、手順の下書きが無い場合
    const msg = el("p", "note", "編集中の手順が見つかりません（再読み込みなどで下書きが失われた可能性があります）。登録・編集画面から開き直してください。");
    msg.dataset.role = "no-session";
    const back = link("戻る", backHash, "btn");
    back.dataset.role = "to-form";
    main.append(msg, back);
    return;
  }

  const orientation = store.getSettings().orientation;
  const centers = orientationFaces(orientation);
  const work = withDefaults(session.draft.initial, centers);
  markResume(); // 戻る・進む・直接のURL変更で戻ったときも、手順フォームの下書きを保持する
  const snapshot = JSON.stringify(work);
  const workDirty = () => JSON.stringify(work) !== snapshot;

  // ---- 離脱確認 ----
  const leave = el("div", "confirm");
  leave.dataset.role = "leave-confirm";
  leave.setAttribute("role", "alertdialog");
  leave.hidden = true;
  const leaveText = el("p", "confirm-text");
  leaveText.dataset.role = "leave-text";
  const leaveActions = el("div", "form-actions");
  const discard = button("破棄して移動", "discard");
  const keep = button("編集を続ける", "keep-editing");
  leaveActions.append(discard, keep);
  leave.append(leaveText, leaveActions);
  let pendingDest = backHash;
  const goTo = (dest) => {
    clearGuard();
    if (dest === backHash) markResume(); // 手順フォームへ戻るときは下書きを保持する
    window.location.hash = dest;
  };
  discard.addEventListener("click", () => goTo(pendingDest));
  keep.addEventListener("click", () => {
    leave.hidden = true;
  });
  const requestLeave = (dest) => {
    // 手順フォームへ戻る場合に失われるのは、この画面の未反映の変更だけ。他画面へ移動する場合は手順の下書きも失われる。
    const toForm = dest === backHash;
    if (toForm && !workDirty()) {
      goTo(dest);
      return;
    }
    if (!toForm && !workDirty() && !isFormDirty()) {
      goTo(dest);
      return;
    }
    pendingDest = dest;
    leaveText.textContent = toForm
      ? "初期状態の未反映の変更を破棄して、登録・編集画面へ戻ります。登録・編集中の手順の入力内容は保持されます。"
      : "登録・編集中の手順の入力内容と、初期状態の未反映の変更が破棄されます。移動しますか？";
    discard.textContent = toForm ? "破棄して戻る" : "破棄して移動";
    leave.hidden = false;
    leave.scrollIntoView({ block: "nearest" });
  };
  setGuard({
    isDirty: () => workDirty() || isFormDirty(),
    allow: (hash) => hash === backHash && !workDirty(),
    onBlocked: requestLeave,
  });

  // ---- 対象の手順名 ----
  const target = el("p", "initial-target");
  target.dataset.role = "target-name";
  const name = session.draft.name.trim();
  target.textContent = name === "" ? "対象の手順: （手順名が未入力です。登録・編集画面で入力してください）" : `対象の手順: ${name}`;

  // ---- 設定方式（ラジオ） ----
  const modeSet = el("fieldset", "mode-set");
  modeSet.dataset.role = "mode-set";
  modeSet.append(el("legend", "field-label", "初期状態の設定方式"));
  const radios = new Map();
  for (const m of INITIAL_MODES) {
    const label = el("label", "mode-option");
    const radio = el("input");
    radio.type = "radio";
    radio.name = "initial-mode";
    radio.value = m.key;
    radio.dataset.role = "mode";
    radio.checked = work.mode === m.key;
    radio.addEventListener("change", () => {
      if (!radio.checked) return;
      work.mode = m.key;
      refresh();
    });
    label.append(radio, el("span", "", m.label));
    modeSet.append(label);
    radios.set(m.key, radio);
  }

  // ---- 自動生成 ----
  const autoPanel = el("section", "mode-panel");
  autoPanel.dataset.role = "panel-auto";
  const autoText = el("p", "note", MODE_HELP.auto);
  const autoNote = el("p", "note", "登録した手順を実行すると完成状態になる配置をプレビューします。");
  autoPanel.append(autoText, autoNote);

  // ---- コマンド指定 ----
  const cmdPanel = el("section", "mode-panel");
  cmdPanel.dataset.role = "panel-command";
  const cmdLabel = el("label", "field-label", "初期状態を作るコマンド");
  const cmdArea = el("textarea", "text-input command-input");
  cmdArea.dataset.role = "initial-command";
  cmdArea.rows = 3;
  cmdArea.value = work.command;
  cmdArea.spellcheck = false;
  cmdArea.autocapitalize = "off";
  cmdArea.setAttribute("autocorrect", "off");
  cmdArea.setAttribute("autocomplete", "off");
  cmdLabel.append(cmdArea);
  const cmdCheck = el("p", "cmd-check");
  cmdCheck.dataset.role = "check";
  const keyboard = createCommandKeyboard({
    textarea: cmdArea,
    getText: () => work.command,
    onTextChange: (value) => {
      work.command = value;
      refresh();
    },
  });
  const syncCommand = () => {
    work.command = cmdArea.value;
    refresh();
  };
  cmdArea.addEventListener("input", syncCommand);
  cmdArea.addEventListener("compositionend", syncCommand);
  cmdPanel.append(el("p", "note", MODE_HELP.command), cmdLabel, cmdCheck, keyboard.element);

  // ---- 手動色指定 ----
  const manualPanel = el("section", "mode-panel");
  manualPanel.dataset.role = "panel-manual";
  let selected = 0;
  let zoomFace = 0;

  const palette = el("div", "palette");
  palette.dataset.role = "palette";
  const paletteButtons = COLOR_INFO.map((info) => {
    const b = el("button", "btn palette-btn", info.name);
    b.type = "button";
    b.dataset.role = "palette-color";
    b.dataset.color = String(info.id);
    b.style.setProperty("--swatch", info.hex);
    b.addEventListener("click", () => {
      selected = info.id;
      renderManual();
    });
    palette.append(b);
    return b;
  });
  const selectedText = el("p", "note");
  selectedText.dataset.role = "selected-color";

  const setCell = (index, color) => {
    if (isCenter(index)) return;
    work.colors[index] = color;
    refresh();
  };

  const net = el("div", "net");
  net.dataset.role = "net";
  const netCells = [];
  for (const [f, face] of FACES.entries()) {
    const [row, col] = NET_LAYOUT[face];
    for (let cell = 0; cell < 9; cell++) {
      const index = f * 9 + cell;
      const b = el("button", "net-cell");
      b.type = "button";
      b.dataset.role = "net-cell";
      b.dataset.index = String(index);
      b.style.gridRow = String(row + Math.floor(cell / 3) + 1);
      b.style.gridColumn = String(col + (cell % 3) + 1);
      if (isCenter(index)) {
        b.disabled = true;
        b.textContent = face;
        b.classList.add("net-center");
      } else {
        b.addEventListener("click", () => setCell(index, selected));
      }
      net.append(b);
      netCells[index] = b;
    }
  }

  const counts = el("ul", "color-counts");
  counts.dataset.role = "counts";
  const countItems = COLOR_INFO.map((info) => {
    const li = el("li", "color-count");
    li.dataset.color = String(info.id);
    counts.append(li);
    return li;
  });
  const countStatus = el("p", "cmd-check");
  countStatus.dataset.role = "count-status";

  const resetBtn = button("完成状態に戻す", "reset");
  resetBtn.addEventListener("click", () => {
    work.colors = solvedColors(centers);
    refresh();
  });

  const zoomTitle = el("p", "note", "面ごとの拡大編集（マスが小さいときはこちらで入力できます）");
  const zoomTabs = el("div", "zoom-tabs");
  zoomTabs.dataset.role = "zoom-tabs";
  const tabButtons = FACES.map((face, f) => {
    const b = el("button", "btn zoom-tab", face);
    b.type = "button";
    b.dataset.role = "zoom-tab";
    b.dataset.face = String(f);
    b.addEventListener("click", () => {
      zoomFace = f;
      renderManual();
    });
    zoomTabs.append(b);
    return b;
  });
  const zoom = el("div", "zoom-grid");
  zoom.dataset.role = "zoom";
  const zoomCells = [];
  for (let cell = 0; cell < 9; cell++) {
    const b = el("button", "zoom-cell");
    b.type = "button";
    b.dataset.role = "zoom-cell";
    b.dataset.cell = String(cell);
    b.addEventListener("click", () => setCell(zoomFace * 9 + cell, selected));
    zoom.append(b);
    zoomCells.push(b);
  }

  manualPanel.append(
    el("p", "note", MODE_HELP.manual),
    palette,
    selectedText,
    net,
    counts,
    countStatus,
    resetBtn,
    zoomTitle,
    zoomTabs,
    zoom,
  );

  function renderManual() {
    paletteButtons.forEach((b, i) => b.setAttribute("aria-pressed", String(i === selected)));
    selectedText.textContent = `選択中の色: ${colorName(selected)}`;
    work.colors.forEach((c, index) => {
      const hex = COLOR_INFO[c].hex;
      netCells[index].style.background = hex;
      netCells[index].setAttribute("aria-label", `${stickerName(index)} ${colorName(c)}${isCenter(index) ? "（固定）" : ""}`);
    });
    tabButtons.forEach((b, f) => b.setAttribute("aria-pressed", String(f === zoomFace)));
    zoomCells.forEach((b, cell) => {
      const index = zoomFace * 9 + cell;
      b.style.background = COLOR_INFO[work.colors[index]].hex;
      b.setAttribute("aria-label", `${stickerName(index)} ${colorName(work.colors[index])}${isCenter(index) ? "（固定）" : ""}`);
      b.disabled = isCenter(index);
      b.textContent = isCenter(index) ? `${FACES[zoomFace]}（固定）` : "";
    });
    const n = countColors(work.colors);
    countItems.forEach((li, i) => {
      li.textContent = `${COLOR_INFO[i].name} ${n[i]}/9 ${n[i] === 9 ? "○" : "×"}`;
      li.dataset.state = n[i] === 9 ? "ok" : "ng";
    });
    const countsOk = hasNineOfEach(work.colors);
    countStatus.textContent = !countsOk
      ? "各色をちょうど9マスずつにしてください。このままでは反映できません。"
      : physicalState.state === "pending"
        ? "色配置の物理的な妥当性を検証しています。"
        : physicalState.state === "error"
          ? `物理的に不正な色配置です: ${physicalState.message}`
          : "物理的に成立する色配置です。";
    countStatus.dataset.state = !countsOk || physicalState.state === "error" ? "error" : physicalState.state === "pending" ? "pending" : "ok";
  }

  // ---- 3Dプレビュー ----
  const preview = el("section", "initial-preview");
  preview.dataset.role = "preview";
  const previewStatus = el("p", "note", "初期状態を検証して3Dプレビューを読み込み中…");
  previewStatus.dataset.role = "preview-status";
  previewStatus.setAttribute("role", "status");
  const previewStage = el("div", "initial-preview-stage");
  previewStage.hidden = true;
  preview.append(
    el("h2", "section-title", "3Dプレビュー"),
    previewStatus,
    previewStage,
  );
  const previewView = createCubeView();
  let previewGeneration = 0;
  let previewLoadPromise = null;
  let previewDisposed = false;
  let physicalState = { state: "pending", message: "" };
  setCleanup(() => {
    previewDisposed = true;
    previewGeneration++;
    previewView.dispose();
  });

  // ---- 反映・キャンセル ----
  const actions = el("div", "form-actions form-main-actions");
  const apply = button("設定を反映", "apply", "btn btn-primary");
  const cancel = button("キャンセル", "cancel");
  actions.append(apply, cancel);
  const applyNote = el("p", "field-error");
  applyNote.dataset.role = "apply-error";
  applyNote.hidden = true;
  applyNote.setAttribute("role", "alert");
  cancel.addEventListener("click", () => requestLeave(backHash));
  apply.addEventListener("click", () => {
    if (applyError() !== "") return;
    if (workDirty()) {
      // 色配置が完成状態なら null（既定）として保存する。作業用コピーとは別の配列を渡す。
      session.draft.initial = {
        mode: work.mode,
        command: work.command,
        colors: isSolvedColors(work.colors, centers) ? null : [...work.colors],
      };
    }
    goTo(backHash);
  });

  // 現在の設定方式の内容が反映可能でなければ理由を返す。使われない方式に入力済みの内容は検証しない（保持のみ）。
  function applyError() {
    if (work.mode === "command" && !describeCommand(work.command).ok) return "コマンドに不正な記号があるため反映できません。";
    if (work.mode === "manual") {
      if (!isValidColorLayout(work.colors) || !hasNineOfEach(work.colors)) return "各色が9マスずつで、センターが有効な方向になるようにしてください。";
      if (physicalState.state === "pending") return "手動色配置の物理的な妥当性を検証しています。";
      if (physicalState.state === "error") return `手動色配置が物理的に不正です: ${physicalState.message}`;
    }
    return "";
  }

  function refreshApply() {
    const err = applyError();
    apply.disabled = err !== "";
    applyNote.textContent = err;
    applyNote.hidden = err === "";
  }

  async function updatePreview() {
    const request = ++previewGeneration;
    if (!previewView.player) previewStage.hidden = true;
    previewStatus.dataset.state = "loading";
    previewStatus.textContent = "初期状態を検証して3Dプレビューを読み込み中…";
    if (work.mode === "manual") {
      physicalState = { state: "pending", message: "" };
      renderManual();
      refreshApply();
    }
    try {
      const procedure = parseCommand(session.draft.command);
      if (work.mode === "auto" && !procedure.ok) {
        throw new Error("自動生成には有効な登録手順が必要です。");
      }
      const kpuzzle = await loadKpuzzle();
      const result = await createInitialSetup({
        startMethod: work.mode === "auto" ? "solved-end" : "registered",
        initial: work,
        orientation,
        sequence: procedure.ok ? procedure.moves.map((move) => move.playback) : [],
        kpuzzle,
      });
      if (previewDisposed || request !== previewGeneration) return;
      if (work.mode === "manual") {
        physicalState = result.analysis?.ok
          ? { state: "ok", message: "" }
          : { state: "error", message: result.analysis?.errors.map((error) => error.message).join(" / ") ?? result.error };
        renderManual();
        refreshApply();
      }
      if (!result.ok) throw new Error(result.error);
      previewStage.hidden = false;
      if (!previewView.player) {
        previewLoadPromise ??= previewView.load(previewStage, { alg: "", setupAlg: result.setupAlg });
        await previewLoadPromise;
      }
      if (previewDisposed || request !== previewGeneration || !previewView.player) return;
      previewView.setSetupAlg(result.setupAlg);
      await previewView.player.experimentalCurrentThreeJSPuzzleObject();
      if (previewDisposed || request !== previewGeneration) return;
      previewStage.hidden = false;
      previewStatus.dataset.state = "ready";
      previewStatus.textContent = "入力した初期状態を表示しています。";
    } catch (error) {
      if (previewDisposed || request !== previewGeneration) return;
      previewStage.hidden = true;
      previewStatus.dataset.state = "error";
      previewStatus.textContent = `プレビューを表示できません: ${error.message}`;
      refreshApply();
    }
  }

  function refresh() {
    autoPanel.hidden = work.mode !== "auto";
    cmdPanel.hidden = work.mode !== "command";
    manualPanel.hidden = work.mode !== "manual";
    const d = describeCommand(work.command, "未入力です（完成状態として扱います）");
    cmdCheck.textContent = d.text;
    cmdCheck.dataset.state = d.state;
    keyboard.refresh(work.command);
    renderManual();
    refreshApply();
    updatePreview();
  }

  main.append(leave, target, modeSet, autoPanel, cmdPanel, manualPanel, preview, actions, applyNote);
  refresh();
}
