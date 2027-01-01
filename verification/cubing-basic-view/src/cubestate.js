// STEP 3-7: 54マスの色配置 ⇄ KPattern の変換、物理的な妥当性検証、セットアップ手順の生成。
// 色ID は 0..5 = 白・橙・緑・赤・青・黄 で、cubing.js の 3x3x3（標準配色: U白 L橙 F緑 R赤 B青 D黄）の
// 各面の「ホーム色」に対応する。ピース番号とセンター番号は、そのまま色IDとして扱える（面の並びは U L F R B D）。
// 初期方向 U=緑・F=白 は完成状態 default.applyAlg("x y2") の見た目であり、色→ピースの対応には影響しない。
import { Alg } from "cubing/alg";
import { KPattern } from "cubing/kpuzzle";
import { experimentalSolve3x3x3IgnoringCenters } from "cubing/search";
import { applyMove } from "./reference.js";

export const FACES = ["U", "L", "F", "R", "B", "D"];
const NORMALS = { U: [0, 1, 0], L: [-1, 0, 0], F: [0, 0, 1], R: [1, 0, 0], B: [0, 0, -1], D: [0, -1, 0] };
const OPPOSITE = [5, 3, 4, 1, 2, 0]; // U↔D, L↔R, F↔B（面・色の両方）

export const COLOR_INFO = [
  { id: 0, name: "白", hex: "#ffffff" },
  { id: 1, name: "橙", hex: "#ffcb00" },
  { id: 2, name: "緑", hex: "#00ff00" },
  { id: 3, name: "赤", hex: "#ff0000" },
  { id: 4, name: "青", hex: "#66aaff" },
  { id: 5, name: "黄", hex: "#ffff00" },
];
export const colorName = (id) => (id === null || id === undefined || id < 0 ? "未設定" : COLOR_INFO[id].name);
export const hexToColorId = (hex) => COLOR_INFO.findIndex((info) => info.hex === hex);

// 面の中の並び（cell = 行*3+列）の 3D 位置。展開図の見た目の向きと一致させる。
function cubieOf(face, r, c) {
  switch (face) {
    case "U":
      return [c - 1, 1, r - 1];
    case "L":
      return [-1, 1 - r, c - 1];
    case "F":
      return [c - 1, 1 - r, 1];
    case "R":
      return [1, 1 - r, 1 - c];
    case "B":
      return [1 - c, 1 - r, -1];
    default:
      return [c - 1, -1, 1 - r];
  }
}

// 展開図: 12列×9行のグリッド上の各面の左上位置 [行, 列]。
export const NET_LAYOUT = { U: [0, 3], L: [3, 0], F: [3, 3], R: [3, 6], B: [3, 9], D: [6, 3] };

const key = (p) => p.map((v) => Math.round(v * 6)).join(",");
export const STICKER_POINTS = [];
const INDEX_OF_POINT = new Map();
const INDEX_OF_FACE_CUBIE = new Map();
for (const [f, face] of FACES.entries()) {
  for (let cell = 0; cell < 9; cell++) {
    const cubie = cubieOf(face, Math.floor(cell / 3), cell % 3);
    const n = NORMALS[face];
    const point = cubie.map((v, i) => v / 3 + n[i] / 6);
    const index = f * 9 + cell;
    STICKER_POINTS.push(point);
    INDEX_OF_POINT.set(key(point), index);
    INDEX_OF_FACE_CUBIE.set(`${face}:${cubie.join(",")}`, index);
  }
}
export const stickerIndexAtPoint = (point) => INDEX_OF_POINT.get(key(point));
export const stickerName = (index) => `${FACES[Math.floor(index / 9)]}${(index % 9) + 1}`;

const EDGE_NAMES = ["UF", "UR", "UB", "UL", "DF", "DR", "DB", "DL", "FR", "FL", "BR", "BL"];
const CORNER_NAMES = ["UFR", "URB", "UBL", "ULF", "DRF", "DFL", "DLB", "DBR"];
const faceIndex = (letter) => FACES.indexOf(letter);
const homeFaces = (name) => [...name].map(faceIndex);
const sum3 = (list) => list.reduce((acc, f) => [acc[0] + NORMALS[FACES[f]][0], acc[1] + NORMALS[FACES[f]][1], acc[2] + NORMALS[FACES[f]][2]], [0, 0, 0]);
const det = (a, b, c) => a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
const normalOf = (f) => NORMALS[FACES[f]];

function slotStickers(name) {
  const faces = homeFaces(name);
  const cubie = sum3(faces);
  return faces.map((f) => INDEX_OF_FACE_CUBIE.get(`${FACES[f]}:${cubie.join(",")}`));
}
export const EDGE_SLOTS = EDGE_NAMES.map((name) => ({ name, stickers: slotStickers(name), home: homeFaces(name) }));
export const CORNER_SLOTS = CORNER_NAMES.map((name) => ({ name, stickers: slotStickers(name), home: homeFaces(name) }));
const setKey = (list) => [...list].sort((a, b) => a - b).join(",");
const EDGE_BY_SET = new Map(EDGE_SLOTS.map((slot, i) => [setKey(slot.home), i]));
const CORNER_BY_SET = new Map(CORNER_SLOTS.map((slot, i) => [setKey(slot.home), i]));
// 各コーナーの名前順（ホーム面）の向き（右手系/左手系）
const handedness = (faces) => Math.sign(det(normalOf(faces[0]), normalOf(faces[1]), normalOf(faces[2])));
const SLOT_HAND = CORNER_SLOTS.map((slot) => handedness(slot.home));

// コーナーのねじれ向きの規約（検証で確定: 位置 k のステッカーはピースの (k + TWIST_SIGN*o) 番目の色を表示）
export const TWIST_SIGN = 1;

// ---- 独立した3D期待値モデル（reference.js）に基づくステッカー色のシミュレーション ----
export const solvedColors = () => Array.from({ length: 54 }, (_, i) => Math.floor(i / 9));
const permCache = new Map();
function movePermutation(move) {
  const id = `${move.symbol}${move.modifier}`;
  if (!permCache.has(id)) {
    permCache.set(
      id,
      STICKER_POINTS.map((point) => stickerIndexAtPoint(applyMove([point], move)[0])),
    );
  }
  return permCache.get(id);
}
export function simulateColors(base, tokens) {
  let current = base;
  for (const token of tokens) {
    const perm = movePermutation({ symbol: token[0], modifier: token.slice(1) });
    const next = new Array(54);
    for (let i = 0; i < 54; i++) {
      next[perm[i]] = current[i];
    }
    current = next;
  }
  return current;
}
export const TOKEN = /[RLFUDBrlfudbMESxyz](?:2'|'2|'|2)?/g;
export const tokensOf = (text) => [...text.matchAll(TOKEN)].map((match) => match[0]);

// ---- KPattern → 54マスの色 ----
export function patternToColors(pattern) {
  const colors = new Array(54);
  const data = pattern.patternData;
  for (let f = 0; f < 6; f++) {
    colors[f * 9 + 4] = data.CENTERS.pieces[f];
  }
  EDGE_SLOTS.forEach((slot, s) => {
    const home = EDGE_SLOTS[data.EDGES.pieces[s]].home;
    const o = data.EDGES.orientation[s];
    slot.stickers.forEach((sticker, k) => {
      colors[sticker] = home[(k + o) % 2];
    });
  });
  CORNER_SLOTS.forEach((slot, s) => {
    const home = CORNER_SLOTS[data.CORNERS.pieces[s]].home;
    const o = data.CORNERS.orientation[s];
    slot.stickers.forEach((sticker, k) => {
      colors[sticker] = home[(k + TWIST_SIGN * o + 3) % 3];
    });
  });
  return colors;
}

const permutationParity = (list) => {
  const seen = new Array(list.length).fill(false);
  let parity = 0;
  for (let i = 0; i < list.length; i++) {
    if (!seen[i]) {
      let length = 0;
      for (let j = i; !seen[j]; j = list[j]) {
        seen[j] = true;
        length++;
      }
      parity += length - 1;
    }
  }
  return parity % 2;
};

// 全体回転（センター配置）24通りの代表手順。x と y から幅優先探索で生成する。
const rotationCache = new WeakMap();
export function rotationsOf(kpuzzle) {
  if (!rotationCache.has(kpuzzle)) {
    const start = kpuzzle.defaultPattern();
    const seen = new Map([[start.patternData.CENTERS.pieces.join(","), ""]]);
    let frontier = [{ pattern: start, word: [] }];
    while (frontier.length) {
      const next = [];
      for (const { pattern, word } of frontier) {
        for (const move of ["x", "x'", "y", "y'"]) {
          const moved = pattern.applyMove(move);
          const id = moved.patternData.CENTERS.pieces.join(",");
          if (!seen.has(id)) {
            seen.set(id, [...word, move].join(" "));
            next.push({ pattern: moved, word: [...word, move] });
          }
        }
      }
      frontier = next;
    }
    rotationCache.set(kpuzzle, seen);
  }
  return rotationCache.get(kpuzzle);
}

const colorList = (ids) => ids.map(colorName).join("・");

// ---- 54マスの色 → 妥当性検証（＋KPattern 生成） ----
// 戻り値: { ok, errors:[{code,message}], counts, pattern, rotation, normalized }
export function analyzeColors(colors, kpuzzle) {
  const errors = [];
  const add = (code, message) => errors.push({ code, message });
  const counts = new Array(6).fill(0);
  const unset = [];
  colors.forEach((color, index) => {
    if (Number.isInteger(color) && color >= 0 && color < 6) {
      counts[color]++;
    } else {
      unset.push(index);
    }
  });
  if (unset.length) {
    add("unset", `色が未設定のマスが${unset.length}個あります（例: ${unset.slice(0, 4).map(stickerName).join("・")}）`);
  }
  const badCounts = counts.map((n, id) => ({ id, n })).filter(({ n }) => n !== 9);
  if (badCounts.length && !unset.length) {
    add("count", `各色は9枚ずつ必要です: ${badCounts.map(({ id, n }) => `${colorName(id)}${n}枚`).join("・")}`);
  }
  if (unset.length) {
    return { ok: false, errors, counts, pattern: null };
  }

  let structural = badCounts.length > 0;

  // センター: 重複・対面・鏡像（物理的に成立する配置は全体回転による24通りのみ）
  const centers = FACES.map((_, f) => colors[f * 9 + 4]);
  const rotations = rotationsOf(kpuzzle);
  let centersOk = false;
  if (new Set(centers).size !== 6) {
    add("center-dup", `センターの色が重複しています（上・左・前・右・後・下 = ${colorList(centers)}）`);
  } else if (!rotations.has(centers.join(","))) {
    const badPairs = [0, 1, 2].filter((f) => centers[OPPOSITE[f]] !== OPPOSITE[centers[f]]);
    if (badPairs.length) {
      add("center-opposite", `センターの対面の色が不正です（${badPairs.map((f) => `${FACES[f]}=${colorName(centers[f])}の反対側が${colorName(centers[OPPOSITE[f]])}`).join("・")}。白↔黄・緑↔青・赤↔橙が対面）`);
    } else {
      add("center-mirror", "センターの配置が鏡像で、物理的に成立しません（全体回転・中間層回転で作れる24通りのみ可）");
    }
  } else {
    centersOk = true;
  }
  structural ||= !centersOk;

  // エッジ
  const edgeUse = new Array(12).fill(0);
  let edgesOk = true;
  const edgePieces = EDGE_SLOTS.map((slot) => {
    const [a, b] = slot.stickers.map((i) => colors[i]);
    if (a === b || OPPOSITE[a] === b) {
      add("edge-invalid", `エッジ位置${slot.name}の色（${colorList([a, b])}）は、物理的に存在しない組み合わせです（${a === b ? "同じ色" : "対面の色"}）`);
      edgesOk = false;
      return -1;
    }
    const piece = EDGE_BY_SET.get(setKey([a, b]));
    edgeUse[piece]++;
    return piece;
  });
  const edgeBad = edgeUse.map((n, p) => ({ p, n })).filter(({ n }) => n !== 1);
  if (edgesOk && edgeBad.length) {
    edgesOk = false;
    const dup = edgeBad.filter(({ n }) => n > 1).map(({ p, n }) => `${EDGE_NAMES[p]}(${colorList(EDGE_SLOTS[p].home)})が${n}個`);
    const missing = edgeBad.filter(({ n }) => n === 0).map(({ p }) => `${EDGE_NAMES[p]}(${colorList(EDGE_SLOTS[p].home)})`);
    add("edge-dup", `エッジの重複/欠落: 重複=${dup.join("・") || "なし"} / 欠落=${missing.join("・") || "なし"}`);
  }
  structural ||= !edgesOk;

  // コーナー
  const cornerUse = new Array(8).fill(0);
  let cornersOk = true;
  const cornerPieces = CORNER_SLOTS.map((slot, s) => {
    const triple = slot.stickers.map((i) => colors[i]);
    if (new Set(triple).size < 3 || triple.some((c, i) => OPPOSITE[c] === triple[(i + 1) % 3] || OPPOSITE[c] === triple[(i + 2) % 3])) {
      add("corner-invalid", `コーナー位置${slot.name}の色（${colorList(triple)}）は、物理的に存在しない組み合わせです（同じ色または対面の色を含む）`);
      cornersOk = false;
      return -1;
    }
    if (handedness(triple) !== SLOT_HAND[s]) {
      add("corner-mirror", `コーナー位置${slot.name}の色の並び（${colorList(triple)}）は鏡像で、物理的に存在しません（ねじれでは作れない）`);
      cornersOk = false;
      return -1;
    }
    const piece = CORNER_BY_SET.get(setKey(triple));
    cornerUse[piece]++;
    return piece;
  });
  const cornerBad = cornerUse.map((n, p) => ({ p, n })).filter(({ n }) => n !== 1);
  if (cornersOk && cornerBad.length) {
    cornersOk = false;
    const dup = cornerBad.filter(({ n }) => n > 1).map(({ p, n }) => `${CORNER_NAMES[p]}(${colorList(CORNER_SLOTS[p].home)})が${n}個`);
    const missing = cornerBad.filter(({ n }) => n === 0).map(({ p }) => `${CORNER_NAMES[p]}(${colorList(CORNER_SLOTS[p].home)})`);
    add("corner-dup", `コーナーの重複/欠落: 重複=${dup.join("・") || "なし"} / 欠落=${missing.join("・") || "なし"}`);
  }
  structural ||= !cornersOk;

  if (structural || !centersOk) {
    return { ok: false, errors, counts, pattern: null };
  }

  // KPattern を生成する。
  const edgeOri = EDGE_SLOTS.map((slot, s) => EDGE_SLOTS[edgePieces[s]].home.indexOf(colors[slot.stickers[0]]));
  const cornerOri = CORNER_SLOTS.map((slot, s) => {
    const j = CORNER_SLOTS[cornerPieces[s]].home.indexOf(colors[slot.stickers[0]]);
    return (TWIST_SIGN * j + 3) % 3;
  });
  const pattern = new KPattern(kpuzzle, {
    EDGES: { pieces: edgePieces, orientation: edgeOri },
    CORNERS: { pieces: cornerPieces, orientation: cornerOri },
    CENTERS: { pieces: centers, orientation: new Array(6).fill(0), orientationMod: new Array(6).fill(1) },
  });

  // センター配置を基準方向へ正規化（全体回転を取り除く）してから、反転・ねじれ・パリティを判定する。
  const word = rotations.get(centers.join(","));
  const normalized = word ? pattern.applyAlg(new Alg(word).invert()) : pattern;
  const nData = normalized.patternData;
  if (nData.CENTERS.pieces.some((p, i) => p !== i)) {
    throw new Error("センター配置の正規化に失敗しました");
  }
  const flip = nData.EDGES.orientation.reduce((a, b) => a + b, 0) % 2;
  const twist = nData.CORNERS.orientation.reduce((a, b) => a + b, 0) % 3;
  const parity = permutationParity(nData.EDGES.pieces) !== permutationParity(nData.CORNERS.pieces);
  if (flip) {
    add("edge-flip", "エッジの反転の合計が奇数です（エッジを1個だけ反転した状態は作れません）");
  }
  if (twist) {
    add("corner-twist", `コーナーのねじれの合計が3の倍数ではありません（余り${twist}。コーナーを1個だけねじった状態は作れません）`);
  }
  if (parity) {
    add("parity", "エッジとコーナーの置換パリティが一致しません（2個のパーツだけを交換した状態は作れません）");
  }
  return { ok: errors.length === 0, errors, counts, pattern, normalized, rotation: word };
}

// 妥当な状態から、完成状態（default）に適用すると同じ状態になる手順（experimentalSetupAlg 用）を作る。
// cubing.js には任意の KPattern を TwistyPlayer の開始状態に直接設定する API が無いため、
// 「センター配置を戻した状態をソルバーで解き、その逆手順 + 全体回転」で再現する。
export async function solveSetupAlg(analysis) {
  if (!analysis.ok) {
    throw new Error("妥当でない状態にはセットアップ手順を作れません");
  }
  const solution = await experimentalSolve3x3x3IgnoringCenters(analysis.normalized);
  const text = [solution.invert().toString(), analysis.rotation].filter(Boolean).join(" ").trim();
  return text;
}
