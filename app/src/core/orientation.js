// キューブの初期方向（STEP 4-8）。上面（U）と正面（F）の色の組で、物理的に正しい24通りの方向を表す。
// 色IDは cube-colors.js と共通（0白 1橙 2緑 3赤 4青 5黄）。面の並びも FACES（U L F R B D）に合わせる。
//
// ■ 決め方
//   cubing.js の標準配色（U白 L橙 F緑 R赤 B青 D黄）の完成状態を、全体回転で動かした向きが「初期方向」になる。
//   各色を、標準配色での面の向きを表す3次元ベクトルに対応させる（右=+x、上=+y、手前=+z）。
//     白=+y 橙=-x 緑=+z 赤=+x 青=-z 黄=-y
//   右面の色 = 上面ベクトル × 正面ベクトル（外積）。右手系の外積を使うため、鏡像（左右反転）の配置は作られない。
//   左=右の反対色、下=上の反対色、背面=正面の反対色。
// ■ 確定済みの既定値
//   U=緑・F=白（experimentalSetupAlg "x y2"）→ R=橙・L=赤・D=青・B=黄。
// 登録済みの手動色配置はSTEP 8で新しい方向へ全体回転し、設定方向を3D再生へ適用する。
// ここでは方向の算出だけを行う。

import { INITIAL_FACE_COLORS } from "./cube-colors.js";

const COLOR_VECTORS = [
  [0, 1, 0], // 0 白
  [-1, 0, 0], // 1 橙
  [0, 0, 1], // 2 緑
  [1, 0, 0], // 3 赤
  [0, 0, -1], // 4 青
  [0, -1, 0], // 5 黄
];

const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const colorOfVector = (v) => COLOR_VECTORS.findIndex((c) => c[0] === v[0] && c[1] === v[1] && c[2] === v[2]);

// 反対側の色（白-黄、緑-青、赤-橙）
export const oppositeColor = (id) => colorOfVector(COLOR_VECTORS[id].map((n) => -n));

export const DEFAULT_ORIENTATION = Object.freeze({ top: INITIAL_FACE_COLORS[0], front: INITIAL_FACE_COLORS[2] });

// 上面の色に対して、正面に指定できる色（同色と反対色を除く4色。色IDの昇順）
export const allowedFrontColors = (top) => [0, 1, 2, 3, 4, 5].filter((c) => c !== top && c !== oppositeColor(top));

export const isValidOrientation = (o) =>
  !!o && Number.isInteger(o.top) && o.top >= 0 && o.top < 6 && Number.isInteger(o.front) && allowedFrontColors(o.top).includes(o.front);

// 上面を変えたときの正面色。現在の正面が使えるなら維持し、使えなければ選べる色のうち色IDが最小のものにする。
export function frontAfterTopChange(newTop, currentFront) {
  const allowed = allowedFrontColors(newTop);
  return allowed.includes(currentFront) ? currentFront : allowed[0];
}

// 方向に対する6面の色ID（FACES の順 U L F R B D）
export function orientationFaces({ top, front }) {
  const right = colorOfVector(cross(COLOR_VECTORS[top], COLOR_VECTORS[front]));
  return [top, oppositeColor(right), front, right, oppositeColor(front), oppositeColor(top)];
}

// 物理的に正しい24通りの方向（上面の色の昇順、その中で正面の色の昇順）
export const ALL_ORIENTATIONS = Object.freeze(
  [0, 1, 2, 3, 4, 5].flatMap((top) => allowedFrontColors(top).map((front) => Object.freeze({ top, front }))),
);
