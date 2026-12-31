// STEP 3-7: 開始方法D「初期状態の手動色指定」の展開図エディタ（検証用UI）。
import { COLOR_INFO, FACES, NET_LAYOUT, colorName, patternToColors, stickerName } from "./cubestate.js";

export function initManualEditor({ controller, root }) {
  const palette = root.querySelector("#pb-manual-palette");
  const net = root.querySelector("#pb-manual-net");
  const counts = root.querySelector("#pb-manual-counts");
  const status = root.querySelector("#pb-manual-status");
  const resetButton = root.querySelector("#pb-manual-reset");
  const zoomTabs = root.querySelector("#pb-manual-face-tabs");
  const zoomGrid = root.querySelector("#pb-manual-zoom");
  const randomButton = root.querySelector("#pb-manual-random");
  const timing = root.querySelector("#pb-manual-timing");
  let selected = 0;
  let zoomFace = 0;
  let onChange = () => {};

  const paletteButtons = COLOR_INFO.map((info) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "secondary palette-button";
    button.dataset.color = String(info.id);
    button.textContent = info.name;
    button.style.setProperty("--swatch", info.hex);
    button.setAttribute("aria-pressed", String(info.id === selected));
    button.addEventListener("click", () => {
      selected = info.id;
      paletteButtons.forEach((item) => item.setAttribute("aria-pressed", String(Number(item.dataset.color) === selected)));
    });
    palette.append(button);
    return button;
  });

  const cells = [];
  for (const [f, face] of FACES.entries()) {
    const [row, col] = NET_LAYOUT[face];
    for (let cell = 0; cell < 9; cell++) {
      const index = f * 9 + cell;
      const button = document.createElement("button");
      button.type = "button";
      button.className = "manual-cell";
      button.dataset.index = String(index);
      button.style.gridRow = String(row + Math.floor(cell / 3) + 1);
      button.style.gridColumn = String(col + (cell % 3) + 1);
      if (cell === 4) {
        // Q67: センターマスは編集不可（設定された初期方向の色で固定）。
        button.classList.add("center");
        button.textContent = face;
        button.disabled = true;
        button.setAttribute("aria-disabled", "true");
      }
      button.addEventListener("click", () => setCell(index, selected));
      net.append(button);
      cells[index] = button;
    }
  }

  // スマホ用: 選んだ面を1面だけ大きな 3×3 で編集する（展開図の1マスは約27pxと小さいため）。
  const tabButtons = FACES.map((face, f) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "secondary speed-button";
    button.dataset.face = String(f);
    button.textContent = face;
    button.addEventListener("click", () => {
      zoomFace = f;
      render();
    });
    zoomTabs.append(button);
    return button;
  });
  const zoomCells = [];
  for (let cell = 0; cell < 9; cell++) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "manual-cell zoom-cell";
    button.dataset.cell = String(cell);
    button.addEventListener("click", () => setCell(zoomFace * 9 + cell, selected));
    zoomGrid.append(button);
    zoomCells.push(button);
  }

  async function setCell(index, color) {
    await controller.setManualCell(index, color);
    onChange();
  }

  randomButton.addEventListener("click", async () => {
    // 計測用: 完成状態にランダムな25手（基本6面のみ・センター不変）を適用した状態を設定する。
    const faces = ["R", "L", "F", "U", "D", "B"];
    const mods = ["", "'", "2"];
    const alg = Array.from({ length: 25 }, () => faces[Math.floor(Math.random() * 6)] + mods[Math.floor(Math.random() * 3)]).join(" ");
    await controller.setManualColors(patternToColors(controller.solvedPattern.applyAlg(alg)));
    onChange();
  });

  resetButton.addEventListener("click", async () => {
    await controller.resetManualColors();
    onChange();
  });

  function render() {
    controller.manualColors.forEach((color, index) => {
      const info = COLOR_INFO[color];
      cells[index].style.background = info ? info.hex : "transparent";
      cells[index].setAttribute("aria-label", `${stickerName(index)} ${colorName(color)}`);
    });
    tabButtons.forEach((button, f) => button.setAttribute("aria-pressed", String(f === zoomFace)));
    zoomCells.forEach((button, cell) => {
      const index = zoomFace * 9 + cell;
      const info = COLOR_INFO[controller.manualColors[index]];
      button.style.background = info ? info.hex : "transparent";
      button.setAttribute("aria-label", `${stickerName(index)} ${colorName(controller.manualColors[index])}`);
      button.disabled = cell === 4;
      button.textContent = cell === 4 ? `${FACES[zoomFace]}（固定）` : "";
    });
    const log = controller.solverLog;
    timing.textContent = log.length === 0
      ? "ソルバー処理時間: 未実行"
      : `ソルバー処理時間: 初回 ${log[0].ms.toFixed(0)}ms${log.length > 1 ? ` / 2回目 ${log[1].ms.toFixed(0)}ms` : " / 2回目は未計測"} / 直近 ${log[log.length - 1].ms.toFixed(0)}ms / 実行回数 ${log.length}`;
    const used = new Array(6).fill(0);
    controller.manualColors.forEach((color) => {
      if (color >= 0 && color < 6) {
        used[color]++;
      }
    });
    counts.textContent = `使用枚数: ${COLOR_INFO.map((info) => `${info.name}${used[info.id]}`).join(" / ")}（各9枚が必要）`;
    counts.classList.toggle("error", used.some((n) => n !== 9));
    const analysis = controller.manualAnalysis;
    if (analysis?.ok) {
      status.textContent = controller.startMethod === "D" ? "物理的に成立する状態です（3Dに反映中）" : "物理的に成立する状態です（開始方法Dで3D再生できます）";
      status.classList.remove("error");
    } else {
      status.textContent = `不正な状態です: ${(analysis?.errors ?? []).map((e) => e.message).join(" / ")}${controller.startMethod === "D" ? "。再生できません。" : "。開始方法Dでは再生できません。"}`;
      status.classList.add("error");
    }
    if (analysis?.ok && controller.manualError) {
      status.textContent = controller.manualError;
      status.classList.add("error");
    }
  }

  return {
    render,
    setOnChange(handler) {
      onChange = handler;
    },
    cell: (index) => cells[index],
    paletteButton: (id) => paletteButtons[id],
    statusText: () => status.textContent,
    statusIsError: () => status.classList.contains("error"),
    countsText: () => counts.textContent,
    countsIsError: () => counts.classList.contains("error"),
    resetButton,
    selectedColor: () => selected,
  };
}
