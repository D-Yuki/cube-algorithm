// 54マスの色配置（手動色指定）のデータ定義。STEP 4-6。
// 検証プロジェクト（verification/cubing-basic-view/src/cubestate.js）と同じ並び・色IDに合わせる。
//
// ■ 配列の並び
//   colors[面番号 * 9 + マス番号]、長さ54。面の並びは FACES = U L F R B D（展開図の位置ではなく内部配列の順）。
//   マス番号 = 行 * 3 + 列（0..8）。各面を、展開図（U を上、L F R B を横一列、D を下）で見た向きのまま
//   左上から右へ・上から下へ数える。センターは各面の4番（colors[面番号 * 9 + 4]）。
// ■ 色ID
//   0=白 1=橙 2=緑 3=赤 4=青 5=黄（cubing.js 標準配色 U白 L橙 F緑 R赤 B青 D黄 の各面の「ホーム色」）。
// ■ 初期方向（確定仕様）
//   U=緑 F=白 R=橙 L=赤 D=青 B=黄。完成状態の colors は面ごとに単色になる。
// 物理的な状態の検証は cube-state.js が行う。

export const FACES = ["U", "L", "F", "R", "B", "D"];

const FACE_NORMALS = [[0, 1, 0], [-1, 0, 0], [0, 0, 1], [1, 0, 0], [0, 0, -1], [0, -1, 0]];
const COLOR_VECTORS = [[0, 1, 0], [-1, 0, 0], [0, 0, 1], [1, 0, 0], [0, 0, -1], [0, -1, 0]];
const OPPOSITE_COLORS = [5, 3, 4, 1, 2, 0];

const cubieOf = (face, row, column) => {
  switch (face) {
    case 0: return [column - 1, 1, row - 1];
    case 1: return [-1, 1 - row, column - 1];
    case 2: return [column - 1, 1 - row, 1];
    case 3: return [1, 1 - row, 1 - column];
    case 4: return [1 - column, 1 - row, -1];
    default: return [column - 1, -1, 1 - row];
  }
};

const pointKey = (point) => point.join(",");
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const addScaled = (a, b, scale) => a.map((value, index) => value + b[index] * scale);
const rotateVector = (vector, axes) => axes.reduce((result, axis, index) => addScaled(result, axis, vector[index]), [0, 0, 0]);

export const COLOR_INFO = [
  { id: 0, name: "白", hex: "#ffffff" },
  { id: 1, name: "橙", hex: "#ffcb00" },
  { id: 2, name: "緑", hex: "#00ff00" },
  { id: 3, name: "赤", hex: "#ff0000" },
  { id: 4, name: "青", hex: "#66aaff" },
  { id: 5, name: "黄", hex: "#ffff00" },
];

// 初期方向での各面の色ID（FACES の順）。U=緑 L=赤 F=白 R=橙 B=黄 D=青
export const INITIAL_FACE_COLORS = [2, 3, 0, 1, 5, 4];

// 展開図（12列×9行のグリッド）上の各面の左上位置 [行, 列]
export const NET_LAYOUT = { U: [0, 3], L: [3, 0], F: [3, 3], R: [3, 6], B: [3, 9], D: [6, 3] };

export const isCenter = (index) => index % 9 === 4;
export const colorName = (id) => COLOR_INFO[id]?.name ?? "未設定";
export const stickerName = (index) => `${FACES[Math.floor(index / 9)]}${(index % 9) + 1}`;

// 完成状態（面ごとに単色）の色配置を新しい配列で返す。
export const solvedColors = (centers = INITIAL_FACE_COLORS) => Array.from({ length: 54 }, (_, i) => centers[Math.floor(i / 9)]);

export const isSolvedColors = (colors, centers = INITIAL_FACE_COLORS) => colors.every((c, i) => c === centers[Math.floor(i / 9)]);

export function countColors(colors) {
  const counts = new Array(6).fill(0);
  for (const c of colors) if (Number.isInteger(c) && c >= 0 && c < 6) counts[c]++;
  return counts;
}

export function isValidCenterColors(centers) {
  if (!Array.isArray(centers) || centers.length !== 6 || new Set(centers).size !== 6 || centers.some((color) => !Number.isInteger(color) || color < 0 || color > 5)) return false;
  if (centers[5] !== OPPOSITE_COLORS[centers[0]] || centers[3] !== OPPOSITE_COLORS[centers[1]] || centers[4] !== OPPOSITE_COLORS[centers[2]]) return false;
  const determinant = dot(COLOR_VECTORS[centers[3]], cross(COLOR_VECTORS[centers[0]], COLOR_VECTORS[centers[2]]));
  return determinant === 1;
}

// 形式の検証: 長さ54・各要素が0..5・センター6個が物理的に有効な方向。
export function isValidColorLayout(colors) {
  return (
    Array.isArray(colors) &&
    colors.length === 54 &&
    colors.every((c) => Number.isInteger(c) && c >= 0 && c < 6) &&
    isValidCenterColors(FACES.map((_, f) => colors[f * 9 + 4]))
  );
}

// 色配置自身のセンター方向を読み取り、指定されたセンター方向へキューブ全体を回転する。
// センター以外のステッカー内容は検証せず、そのまま幾何学的に移動する。
export function rotateStickerValues(values, sourceCenters, targetCenters) {
  if (!Array.isArray(values) || values.length !== 54 || !isValidCenterColors(sourceCenters) || !isValidCenterColors(targetCenters)) return null;
  const targetFaceOf = new Map(targetCenters.map((color, face) => [color, face]));
  const axes = [3, 0, 2].map((face) => FACE_NORMALS[targetFaceOf.get(sourceCenters[face])]);
  const destinationByPoint = new Map();
  for (let face = 0; face < 6; face++) {
    for (let cell = 0; cell < 9; cell++) {
      const cubie = cubieOf(face, Math.floor(cell / 3), cell % 3);
      destinationByPoint.set(`${pointKey(cubie)}|${pointKey(FACE_NORMALS[face])}`, face * 9 + cell);
    }
  }
  const rotated = new Array(54);
  for (let face = 0; face < 6; face++) {
    for (let cell = 0; cell < 9; cell++) {
      const sourceIndex = face * 9 + cell;
      const cubie = rotateVector(cubieOf(face, Math.floor(cell / 3), cell % 3), axes);
      const normal = rotateVector(FACE_NORMALS[face], axes);
      const destination = destinationByPoint.get(`${pointKey(cubie)}|${pointKey(normal)}`);
      if (destination === undefined) return null;
      rotated[destination] = values[sourceIndex];
    }
  }
  return rotated;
}

export function rotateColorsToCenters(colors, targetCenters) {
  if (!isValidColorLayout(colors) || !isValidCenterColors(targetCenters)) return null;
  const sourceCenters = FACES.map((_, face) => colors[face * 9 + 4]);
  return rotateStickerValues(colors, sourceCenters, targetCenters);
}

// 各色がちょうど9マスか（物理的な妥当性ではなく、枚数だけの確認）。
export const hasNineOfEach = (colors) => countColors(colors).every((n) => n === 9);
