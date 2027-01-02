import { el, link, button } from "../dom.js";
import * as store from "../../data/store.js";
import {
  createThumbnailOverride,
  isValidThumbnailOverride,
  paintThumbnailSticker,
  rotateThumbnailOrientation,
  THUMBNAIL_COLOR_MODES,
  THUMBNAIL_KINDS,
  THUMBNAIL_PALETTE,
} from "../../core/thumbnail.js";
import { DEFAULT_ORIENTATION } from "../../core/orientation.js";
import { clearSession, getFormSession, isFormDirty, markResume } from "./algorithm-form.js";
import { clearGuard, setGuard } from "../nav-guard.js";
import { setCleanup } from "../screen-cleanup.js";
import { createThumbnailSvg, resolveThumbnailCached } from "../thumbnail-view.js";

const KIND_LABELS = { none: "種類なし", top: "上面", cube: "立体" };
const COLOR_MODE_LABELS = { all: "全色", gray: "全グレー", selected: "選択色のみ" };
const ROTATIONS = [
  ["up", "↑"], ["left", "←"], ["right", "→"], ["down", "↓"],
];

function colorModeCopy(mode) {
  return { mode: mode.mode, colors: [...mode.colors] };
}

function equalOrientation(left, right) {
  return left.top === right.top && left.front === right.front;
}

export function renderThumbnailSettings(main, { id, backHash }) {
  const sessionId = id === "new" ? "new" : id;
  const session = getFormSession(sessionId);
  if (!session || (id !== "new" && session.key !== `edit:${id}`) || (id === "new" && session.key !== "new") || !backHash.startsWith("#/new") && !backHash.startsWith("#/edit/")) {
    const back = link("手順編集へ戻る", backHash, "btn");
    back.dataset.role = "thumbnail-return-invalid";
    main.append(el("p", "note", "設定中の手順編集データがありません。手順編集画面から開き直してください。"), back);
    return;
  }

  markResume();
  const group = store.getGroup(session.draft.groupId);
  if (!group) {
    main.append(el("p", "note", "所属グループが見つからないため、サムネイルを設定できません。"));
    return;
  }

  const appOrientation = store.getSettings().orientation ?? DEFAULT_ORIENTATION;
  const state = {
    override: session.draft.thumbnail === null ? null : structuredClone(session.draft.thumbnail),
    openPanel: null,
    paintColor: 0,
    baseColors: null,
    generationError: "",
    confirmRegenerate: false,
    confirmReset: false,
    pendingDest: backHash,
  };
  const initialOverride = JSON.stringify(state.override);
  let renderVersion = 0;
  const isLocalDirty = () => JSON.stringify(state.override) !== initialOverride;
  const cleanup = () => { renderVersion++; };
  setCleanup(cleanup);

  const viewSettings = () => {
    const settings = state.override ?? group.thumbnail;
    return {
      kind: settings.kind,
      colorMode: colorModeCopy(settings.colorMode),
      orientation: state.override?.orientation ?? appOrientation,
      colors: state.override?.colors ?? null,
    };
  };

  const ensureOverride = () => {
    if (!state.override) state.override = createThumbnailOverride(group.thumbnail);
  };

  const requestLeave = (destination) => {
    state.pendingDest = destination;
    leaveConfirm.hidden = false;
    leaveConfirm.scrollIntoView({ block: "nearest" });
  };

  const leaveConfirm = el("div", "confirm");
  leaveConfirm.dataset.role = "thumbnail-leave-confirm";
  leaveConfirm.setAttribute("role", "alertdialog");
  leaveConfirm.hidden = true;
  leaveConfirm.append(el("p", "confirm-text", "未確定のサムネイル設定があります。破棄して移動しますか？"));
  const leaveActions = el("div", "form-actions");
  const discard = button("破棄して移動", "thumbnail-discard");
  const keep = button("設定を続ける", "thumbnail-keep");
  discard.addEventListener("click", () => {
    const destination = state.pendingDest;
    clearGuard();
    if (destination !== backHash) clearSession();
    window.location.hash = destination;
  });
  keep.addEventListener("click", () => { leaveConfirm.hidden = true; });
  leaveActions.append(discard, keep);
  leaveConfirm.append(leaveActions);

  function render() {
    const currentVersion = ++renderVersion;
    main.replaceChildren(leaveConfirm);
    const settings = viewSettings();

    const modeBar = el("div", "mode-bar thumbnail-setting-modes");
    modeBar.setAttribute("role", "group");
    modeBar.setAttribute("aria-label", "サムネイル設定の適用方法");
    for (const [inherited, label] of [[true, "グループ設定を継承"], [false, "個別設定"]]) {
      const choice = button(label, inherited ? "thumbnail-inherit" : "thumbnail-individual", "btn sort-btn");
      choice.setAttribute("aria-pressed", String((state.override === null) === inherited));
      choice.addEventListener("click", () => {
        if (inherited) state.override = null;
        else ensureOverride();
        render();
      });
      modeBar.append(choice);
    }

    const kindBar = el("div", "thumbnail-kind-options");
    kindBar.setAttribute("role", "group");
    kindBar.setAttribute("aria-label", "サムネイル種類");
    for (const kind of THUMBNAIL_KINDS) {
      const choice = button(KIND_LABELS[kind], `thumbnail-kind-${kind}`, "btn sort-btn");
      choice.setAttribute("aria-pressed", String(settings.kind === kind));
      choice.addEventListener("click", () => {
        ensureOverride();
        state.override.kind = kind;
        render();
      });
      kindBar.append(choice);
    }

    const preview = el("div", "thumbnail-editor-preview");
    preview.dataset.role = "thumbnail-preview";
    preview.dataset.kind = settings.kind;
    const previewStatus = el("p", "thumbnail-preview-status", settings.kind === "none" ? "サムネイルなし" : "生成中");
    previewStatus.dataset.role = "thumbnail-preview-status";
    preview.append(previewStatus);

    const error = el("p", "form-error");
    error.dataset.role = "thumbnail-editor-error";
    error.hidden = true;

    const confirmButton = button("確定", "thumbnail-confirm", "btn btn-primary");
    confirmButton.addEventListener("click", () => {
      if (state.override !== null && !isValidThumbnailOverride(state.override)) {
        error.textContent = "選択色を1色以上指定してください。";
        error.hidden = false;
        return;
      }
      session.draft.thumbnail = state.override === null ? null : structuredClone(state.override);
      markResume();
      clearGuard();
      window.location.hash = backHash;
    });

    const actions = el("div", "form-actions thumbnail-editor-actions");
    actions.append(confirmButton);

    const accordion = (key, label, content) => {
      const section = el("section", "thumbnail-accordion");
      const toggle = button(label, `thumbnail-panel-${key}`, "btn thumbnail-accordion-toggle");
      toggle.setAttribute("aria-expanded", String(state.openPanel === key));
      const body = el("div", "thumbnail-accordion-body");
      body.hidden = state.openPanel !== key;
      toggle.addEventListener("click", () => {
        state.openPanel = state.openPanel === key ? null : key;
        render();
      });
      body.append(content);
      section.append(toggle, body);
      return section;
    };

    const orientationActions = el("div", "form-actions thumbnail-orientation-actions");
    for (const [direction, label] of ROTATIONS) {
      const rotate = button(label, `thumbnail-rotate-${direction}`, "btn thumbnail-arrow");
      rotate.setAttribute("aria-label", `${label}へ回転`);
      rotate.addEventListener("click", () => {
        ensureOverride();
        const next = rotateThumbnailOrientation(state.override.orientation ?? appOrientation, direction);
        if (next) state.override.orientation = equalOrientation(next, appOrientation) ? null : next;
        render();
      });
      orientationActions.append(rotate);
    }
    const standardOrientation = button("標準に戻す", "thumbnail-orientation-reset");
    standardOrientation.addEventListener("click", () => {
      ensureOverride();
      state.override.orientation = null;
      render();
    });
    orientationActions.append(standardOrientation);

    const colorMode = el("div", "thumbnail-color-modes");
    colorMode.setAttribute("role", "group");
    colorMode.setAttribute("aria-label", "表示色");
    for (const mode of THUMBNAIL_COLOR_MODES) {
      const choice = button(COLOR_MODE_LABELS[mode], `thumbnail-color-mode-${mode}`, "btn sort-btn");
      choice.setAttribute("aria-pressed", String(settings.colorMode.mode === mode));
      choice.addEventListener("click", () => {
        ensureOverride();
        const colors = mode === "selected"
          ? state.override.colorMode.mode === "selected" && state.override.colorMode.colors.length ? state.override.colorMode.colors : [0]
          : [];
        state.override.colorMode = { mode, colors };
        render();
      });
      colorMode.append(choice);
    }
    const selectedColors = el("div", "thumbnail-palette");
    selectedColors.dataset.role = "thumbnail-selected-colors";
    for (const color of THUMBNAIL_PALETTE.slice(0, 6)) {
      const choice = button(color.name, `thumbnail-selected-${color.id}`, "btn thumbnail-color-choice");
      choice.style.setProperty("--swatch", color.hex);
      choice.setAttribute("aria-pressed", String(settings.colorMode.colors.includes(color.id)));
      choice.disabled = settings.colorMode.mode !== "selected";
      choice.addEventListener("click", () => {
        ensureOverride();
        const selected = new Set(state.override.colorMode.colors);
        if (selected.has(color.id)) selected.delete(color.id);
        else selected.add(color.id);
        state.override.colorMode = { mode: "selected", colors: [...selected].sort((a, b) => a - b) };
        render();
      });
      selectedColors.append(choice);
    }
    const colorSettings = el("div", "thumbnail-color-settings");
    colorSettings.append(colorMode, selectedColors);

    const paintPalette = el("div", "thumbnail-palette");
    paintPalette.dataset.role = "thumbnail-paint-palette";
    for (const color of THUMBNAIL_PALETTE) {
      const choice = button(color.name, `thumbnail-paint-${color.id}`, "btn thumbnail-color-choice");
      choice.style.setProperty("--swatch", color.hex);
      choice.setAttribute("aria-pressed", String(state.paintColor === color.id));
      choice.addEventListener("click", () => {
        state.paintColor = color.id;
        render();
      });
      paintPalette.append(choice);
    }
    const paintContent = el("div", "thumbnail-paint-content");
    paintContent.append(paintPalette, el("p", "note", "色を選び、プレビューのマスをタップして塗ります。"));

    const resetContent = el("div", "form-actions thumbnail-reset-actions");
    const regenerateConfirm = el("div", "confirm");
    regenerateConfirm.dataset.role = "thumbnail-regenerate-confirm";
    regenerateConfirm.setAttribute("role", "alertdialog");
    regenerateConfirm.hidden = !state.confirmRegenerate && !state.confirmReset;
    regenerateConfirm.append(el("p", "confirm-text", state.confirmReset
      ? "手動で塗った色を含むサムネイル設定を初期値に戻します。よろしいですか？"
      : "手動で塗った色を破棄し、現在の初期状態から再生成します。よろしいですか？"));
    const regenerateActions = el("div", "form-actions");
    const confirmRegenerate = button(state.confirmReset ? "初期値に戻す" : "再生成する", "thumbnail-regenerate-confirmed");
    confirmRegenerate.addEventListener("click", () => {
      if (state.confirmReset) state.override = null;
      else {
        ensureOverride();
        state.override.colors = null;
      }
      state.confirmRegenerate = false;
      state.confirmReset = false;
      state.generationError = "";
      render();
    });
    const cancelRegenerate = button("キャンセル", "thumbnail-regenerate-cancel");
    cancelRegenerate.addEventListener("click", () => {
      state.confirmRegenerate = false;
      state.confirmReset = false;
      render();
    });
    regenerateActions.append(confirmRegenerate, cancelRegenerate);
    regenerateConfirm.append(regenerateActions);
    const regenerate = button("初期状態から再生成", "thumbnail-regenerate");
    regenerate.addEventListener("click", () => {
      if (state.override?.colors !== null && state.override !== null) {
        state.confirmRegenerate = true;
        state.confirmReset = false;
        render();
        return;
      }
      ensureOverride();
      state.override.colors = null;
      state.generationError = "";
      render();
    });
    const reset = button("全設定を初期値に戻す", "thumbnail-reset-all");
    reset.addEventListener("click", () => {
      if (state.override !== null && state.override.colors !== null) {
        state.confirmRegenerate = false;
        state.confirmReset = true;
        render();
        return;
      }
      state.override = null;
      state.generationError = "";
      render();
    });
    resetContent.append(regenerate, reset, regenerateConfirm);

    const sections = el("div", "thumbnail-accordions");
    sections.append(
      accordion("orientation", "向き変更", orientationActions),
      accordion("color", "一括色設定", colorSettings),
      accordion("paint", "個別色変更", paintContent),
      accordion("reset", "自動生成・リセット", resetContent),
    );

    main.append(leaveConfirm, modeBar, kindBar, preview, error, actions, sections);

    const algorithm = { ...session.draft, thumbnail: state.override };
    resolveThumbnailCached(group, algorithm, appOrientation).then((result) => {
      if (currentVersion !== renderVersion || !preview.isConnected) return;
      state.baseColors = result.ok ? result.colors : null;
      state.generationError = result.ok ? "" : result.error;
      if (!result.ok) {
        previewStatus.textContent = result.error;
        previewStatus.classList.add("thumbnail-preview-error");
      } else if (!result.svg) {
        previewStatus.textContent = "サムネイルなし";
      } else {
        preview.replaceChildren();
        const svg = createThumbnailSvg(result.svg, { interactive: true });
        if (!svg) {
          previewStatus.textContent = "サムネイルを表示できません。";
          preview.append(previewStatus);
          return;
        }
        svg.dataset.role = "thumbnail-editor-svg";
        const paintCell = (target) => {
          const cell = target.closest("[data-sticker-index]");
          if (!cell || !state.baseColors) return;
          const stickerIndex = Number(cell.getAttribute("data-sticker-index"));
          const painted = paintThumbnailSticker(state.override?.colors ?? state.baseColors, stickerIndex, state.paintColor);
          if (!painted) return;
          ensureOverride();
          state.override.colors = painted;
          state.override.colorMode = { mode: "all", colors: [] };
          render();
        };
        svg.addEventListener("click", (event) => paintCell(event.target));
        svg.addEventListener("keydown", (event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            paintCell(event.target);
          }
        });
        preview.append(svg);
      }
    });

    confirmButton.disabled = state.override?.colorMode.mode === "selected" && state.override.colorMode.colors.length === 0;
  }

  setGuard({
    isDirty: () => isLocalDirty() || isFormDirty(),
    allow: (hash) => hash === window.location.hash || (hash === backHash && !isLocalDirty()),
    onBlocked: requestLeave,
  });
  render();
}