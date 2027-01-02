import { COLOR_INFO, FACES, INITIAL_FACE_COLORS, rotateColorsToCenters, rotateStickerValues, solvedColors } from "./cube-colors.js";
import { DEFAULT_ORIENTATION, isValidOrientation, orientationFaces } from "./orientation.js";
import { parseCommand } from "./notation.js";
import { invertSequence, loadKpuzzle } from "./initial-state.js";

export const THUMBNAIL_KINDS = Object.freeze(["none", "top", "cube"]);
export const THUMBNAIL_COLOR_MODES = Object.freeze(["all", "gray", "selected"]);
export const THUMBNAIL_GRAY = 6;
export const THUMBNAIL_PALETTE = Object.freeze([
  ...COLOR_INFO.map((color) => Object.freeze({ ...color })),
  Object.freeze({ id: THUMBNAIL_GRAY, name: "グレー", hex: "#808080" }),
]);

const FACE_INDEX = Object.freeze(Object.fromEntries(FACES.map((face, index) => [face, index])));
const FACE_NORMALS = [[0, 1, 0], [-1, 0, 0], [0, 0, 1], [1, 0, 0], [0, 0, -1], [0, -1, 0]];
const NORMAL_FACE = new Map(FACE_NORMALS.map((normal, index) => [normal.join(","), index]));

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const isPaletteColor = (value) => Number.isInteger(value) && value >= 0 && value <= THUMBNAIL_GRAY;

export const createDefaultThumbnailSettings = () => ({
  kind: "none",
  colorMode: { mode: "all", colors: [] },
});

export function isValidThumbnailColorMode(colorMode) {
  if (!isObject(colorMode) || !THUMBNAIL_COLOR_MODES.includes(colorMode.mode) || !Array.isArray(colorMode.colors)) return false;
  if (colorMode.mode !== "selected") return colorMode.colors.length === 0;
  return colorMode.colors.length > 0
    && new Set(colorMode.colors).size === colorMode.colors.length
    && colorMode.colors.every((color) => Number.isInteger(color) && color >= 0 && color < THUMBNAIL_GRAY);
}

export const cloneThumbnailColorMode = (colorMode) => ({ mode: colorMode.mode, colors: [...colorMode.colors] });

export function isValidThumbnailSettings(settings) {
  return isObject(settings)
    && THUMBNAIL_KINDS.includes(settings.kind)
    && isValidThumbnailColorMode(settings.colorMode);
}

export function isValidThumbnailOverride(thumbnail) {
  if (thumbnail === null) return true;
  return isObject(thumbnail)
    && THUMBNAIL_KINDS.includes(thumbnail.kind)
    && isValidThumbnailColorMode(thumbnail.colorMode)
    && (thumbnail.orientation === null || isValidOrientation(thumbnail.orientation))
    && (thumbnail.colors === null || (Array.isArray(thumbnail.colors)
      && thumbnail.colors.length === 54 && thumbnail.colors.every(isPaletteColor)));
}

export function cloneThumbnailSettings(settings) {
  return { kind: settings.kind, colorMode: cloneThumbnailColorMode(settings.colorMode) };
}

export function cloneThumbnailOverride(thumbnail) {
  if (thumbnail === null) return null;
  return {
    kind: thumbnail.kind,
    colorMode: cloneThumbnailColorMode(thumbnail.colorMode),
    orientation: thumbnail.orientation === null ? null : { ...thumbnail.orientation },
    colors: thumbnail.colors === null ? null : [...thumbnail.colors],
  };
}

export function createThumbnailOverride(settings, orientation = null) {
  if (!isValidThumbnailSettings(settings) || (orientation !== null && !isValidOrientation(orientation))) return null;
  return {
    ...cloneThumbnailSettings(settings),
    orientation: orientation === null ? null : { ...orientation },
    colors: null,
  };
}

export function resolveThumbnailSettings(group, algorithm, appOrientation = DEFAULT_ORIENTATION) {
  const inherited = algorithm?.thumbnail === null || algorithm?.thumbnail === undefined;
  const settings = inherited ? group?.thumbnail : algorithm.thumbnail;
  if (!isValidThumbnailSettings(settings) || !isValidOrientation(appOrientation)) return null;
  const orientation = inherited || settings.orientation === null ? appOrientation : settings.orientation;
  return {
    kind: settings.kind,
    colorMode: cloneThumbnailColorMode(settings.colorMode),
    orientation: { ...orientation },
    colors: inherited ? null : settings.colors === null ? null : [...settings.colors],
    inherited,
  };
}

const rotateNormal = (normal, axis, turns) => {
  let vector = [...normal];
  for (let turn = 0; turn < turns; turn++) {
    const [x, y, z] = vector;
    const [axisX, axisY, axisZ] = axis;
    const dot = axisX * x + axisY * y + axisZ * z;
    vector = [
      axisY * z - axisZ * y + axisX * dot,
      axisZ * x - axisX * z + axisY * dot,
      axisX * y - axisY * x + axisZ * dot,
    ];
  }
  return vector;
};

export function rotateThumbnailOrientation(orientation, direction) {
  if (!isValidOrientation(orientation) || !["up", "down", "left", "right"].includes(direction)) return null;
  const centers = orientationFaces(orientation);
  const axis = direction === "up" || direction === "down" ? [1, 0, 0] : [0, 1, 0];
  const turns = direction === "up" || direction === "right" ? 1 : 3;
  const nextCenters = new Array(6);
  for (let face = 0; face < 6; face++) {
    const destination = NORMAL_FACE.get(rotateNormal(FACE_NORMALS[face], axis, turns).join(","));
    nextCenters[destination] = centers[face];
  }
  return { top: nextCenters[FACE_INDEX.U], front: nextCenters[FACE_INDEX.F] };
}

export function thumbnailColorsForView(colors, orientation) {
  if (!Array.isArray(colors) || colors.length !== 54 || !colors.every(isPaletteColor) || !isValidOrientation(orientation)) return null;
  return rotateStickerValues(colors, INITIAL_FACE_COLORS, orientationFaces(orientation));
}

export function paintThumbnailSticker(colors, stickerIndex, color) {
  if (!Array.isArray(colors) || colors.length !== 54 || !colors.every(isPaletteColor)
    || !Number.isInteger(stickerIndex) || stickerIndex < 0 || stickerIndex >= 54 || !isPaletteColor(color)) return null;
  const painted = [...colors];
  painted[stickerIndex] = color;
  return painted;
}

export function applyThumbnailColorMode(colors, colorMode) {
  if (!Array.isArray(colors) || colors.length !== 54 || !colors.every(isPaletteColor) || !isValidThumbnailColorMode(colorMode)) return null;
  if (colorMode.mode === "all") return [...colors];
  if (colorMode.mode === "gray") return Array(54).fill(THUMBNAIL_GRAY);
  const selected = new Set(colorMode.colors);
  return colors.map((color) => selected.has(color) ? color : THUMBNAIL_GRAY);
}

function cell(face, row, column, index, shape) {
  return { face, row, column, stickerIndex: index, shape };
}

const gridCell = (face, row, column, viewRow, viewColumn, stickerIndexes) => ({
  ...cell(face, row, column, stickerIndexes[FACE_INDEX[face] * 9 + row * 3 + column], "rect"),
  x: viewColumn,
  y: viewRow,
  width: 1,
  height: 1,
});

function stickerVertices(face, row, column) {
  const left = -1 + 2 * column / 3;
  const right = -1 + 2 * (column + 1) / 3;
  const top = 1 - 2 * row / 3;
  const bottom = 1 - 2 * (row + 1) / 3;
  const back = -1 + 2 * row / 3;
  const front = -1 + 2 * (row + 1) / 3;
  if (face === "U") return [[left, 1, back], [right, 1, back], [right, 1, front], [left, 1, front]];
  if (face === "F") return [[left, top, 1], [right, top, 1], [right, bottom, 1], [left, bottom, 1]];
  if (face === "R") {
    const zHigh = 1 - 2 * column / 3;
    const zLow = 1 - 2 * (column + 1) / 3;
    return [[1, top, zHigh], [1, top, zLow], [1, bottom, zLow], [1, bottom, zHigh]];
  }
  return [];
}

const project = ([x, y, z]) => [95 + 24 * x - 24 * z, 75 - 24 * y + 12 * x + 12 * z];

export function thumbnailCellMap(kind, orientation = DEFAULT_ORIENTATION) {
  if (!THUMBNAIL_KINDS.includes(kind) || !isValidOrientation(orientation) || kind === "none") return [];
  const stickerIndexes = rotateStickerValues(
    Array.from({ length: 54 }, (_, index) => index),
    INITIAL_FACE_COLORS,
    orientationFaces(orientation),
  );
  if (kind === "top") {
    const cells = [];
    for (let row = 0; row < 3; row++) {
      for (let column = 0; column < 3; column++) cells.push(gridCell("U", row, column, row + 1, column + 1, stickerIndexes));
    }
    for (let step = 0; step < 3; step++) {
      cells.push(gridCell("B", 0, 2 - step, 0, step + 1, stickerIndexes));
      cells.push(gridCell("F", 0, step, 4, step + 1, stickerIndexes));
      cells.push(gridCell("L", 0, step, step + 1, 0, stickerIndexes));
      cells.push(gridCell("R", 0, 2 - step, step + 1, 4, stickerIndexes));
    }
    return cells;
  }

  const cells = [];
  for (const face of ["U", "F", "R"]) {
    for (let row = 0; row < 3; row++) {
      for (let column = 0; column < 3; column++) {
        const index = stickerIndexes[FACE_INDEX[face] * 9 + row * 3 + column];
        cells.push({
          ...cell(face, row, column, index, "polygon"),
          points: stickerVertices(face, row, column).map(project),
        });
      }
    }
  }
  for (let column = 0; column < 3; column++) {
    cells.push({ ...gridCell("B", 0, column, 0, 0, stickerIndexes), x: 43 + column * 16, y: 138, width: 16, height: 16, rear: true });
    cells.push({ ...gridCell("L", 0, column, 0, 0, stickerIndexes), x: 111 + column * 16, y: 138, width: 16, height: 16, rear: true });
  }
  return cells;
}

export function renderThumbnailSvg({ kind, colors, orientation = DEFAULT_ORIENTATION, colorMode = { mode: "all", colors: [] }, interactive = false }) {
  if (kind === "none") return "";
  if (!THUMBNAIL_KINDS.includes(kind) || !Array.isArray(colors) || colors.length !== 54 || !colors.every(isPaletteColor)) return "";
  const displayColors = applyThumbnailColorMode(colors, colorMode);
  const cells = thumbnailCellMap(kind, orientation);
  if (!displayColors || cells.length !== (kind === "top" ? 21 : 33)) return "";
  const shapes = cells.map((item) => {
    const fill = THUMBNAIL_PALETTE[displayColors[item.stickerIndex]].hex;
    const interaction = `data-sticker-index="${item.stickerIndex}"${interactive ? ` role="button" tabindex="0" aria-label="${item.face}面 ${item.row + 1}行 ${item.column + 1}列"` : ""}`;
    if (item.shape === "polygon") {
      const points = item.points.map(([x, y]) => `${x},${y}`).join(" ");
      return `<polygon ${interaction} points="${points}" fill="${fill}" stroke="#000000" stroke-width="1.2"/>`;
    }
    const strokeWidth = kind === "top" ? 0.035 : 1.2;
    return `<rect ${interaction} x="${item.x}" y="${item.y}" width="${item.width}" height="${item.height}" fill="${fill}" stroke="#000000" stroke-width="${strokeWidth}"/>`;
  }).join("");
  const viewBox = kind === "top" ? "0 0 5 5" : "0 0 190 160";
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}" role="img" aria-label="キューブのサムネイル"><title>キューブのサムネイル</title>${shapes}</svg>`;
}

export async function generateThumbnailColors(algorithm, orientation = DEFAULT_ORIENTATION) {
  if (!algorithm || !isValidOrientation(orientation) || !algorithm.initial) return { ok: false, error: "サムネイルの生成条件が不正です。" };
  const centers = orientationFaces(orientation);
  let colors;
  if (algorithm.initial.mode === "manual") {
    colors = algorithm.initial.colors === null ? solvedColors(centers) : rotateColorsToCenters(algorithm.initial.colors, centers);
    if (colors === null) return { ok: false, error: "手動初期状態の色配置を読み取れません。" };
  } else {
    const command = parseCommand(algorithm.command);
    if (!command.ok || command.moveCount === 0) return { ok: false, error: "登録コマンドが不正です。" };
    let setupAlg = "";
    if (algorithm.initial.mode === "auto") {
      setupAlg = invertSequence(command.moves.map((move) => move.playback)).join(" ");
    } else if (algorithm.initial.mode === "command") {
      const initialCommand = parseCommand(algorithm.initial.command);
      if (!initialCommand.ok) return { ok: false, error: "初期状態コマンドが不正です。" };
      setupAlg = initialCommand.playbackAlg;
    } else {
      return { ok: false, error: "初期状態の設定方式が不正です。" };
    }
    const kpuzzle = await loadKpuzzle();
    const { patternToColors, rotationsOf } = await import("./cube-state.js");
    const orientationAlg = rotationsOf(kpuzzle).get(centers.join(","));
    if (orientationAlg === undefined) return { ok: false, error: "初期方向を生成できません。" };
    const fullAlg = [orientationAlg, setupAlg].filter(Boolean).join(" ");
    colors = patternToColors(kpuzzle.defaultPattern().applyAlg(fullAlg));
  }
  const canonicalColors = rotateColorsToCenters(colors, INITIAL_FACE_COLORS);
  return canonicalColors === null
    ? { ok: false, error: "サムネイル色配置を標準方向へ変換できません。" }
    : { ok: true, colors: canonicalColors };
}

export async function resolveThumbnail({ group, algorithm, appOrientation = DEFAULT_ORIENTATION }) {
  const settings = resolveThumbnailSettings(group, algorithm, appOrientation);
  if (!settings) return { ok: false, error: "サムネイル設定が不正です。" };
  if (settings.kind === "none") return { ok: true, settings, colors: null, svg: "" };
  const generated = settings.colors === null ? await generateThumbnailColors(algorithm, appOrientation) : { ok: true, colors: settings.colors };
  if (!generated.ok) return generated;
  const svg = renderThumbnailSvg({ ...settings, colors: generated.colors });
  return svg === ""
    ? { ok: false, error: "サムネイルSVGを生成できません。" }
    : { ok: true, settings, colors: generated.colors, svg };
}