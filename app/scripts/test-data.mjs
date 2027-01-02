// 自動検証用のテストデータ（本番アプリには含めない。app/src の外に置く）。
// 旧 temp-store.js の仮データ（OLL/PLL/F2L等）を、保存データの形式へ移したもの。
import { toEnvelope, DATA_FORMAT } from "../src/data/schema.js";
import { STORAGE_KEYS } from "../src/data/storage-keys.js";
import { DEFAULT_ORIENTATION } from "../src/core/orientation.js";
import { createDefaultThumbnailSettings } from "../src/core/thumbnail.js";

export const SEED_STORAGE_KEY = STORAGE_KEYS.data;
export { DATA_FORMAT };

const LONG_COMMAND = "RUR'U'".repeat(15); // 空白なし・60手

// status は 0=未習 1=練習中 2=習得済。配列の並びが自由順。
const ALGORITHMS = [
  { id: "tmp-a1", groupId: "tmp-g1", name: "OLL 手順A", command: "R U R' U R U2 R'", status: 2, comment: "コメント例\n2行目" },
  { id: "tmp-a2", groupId: "tmp-g1", name: "OLL 手順B", command: "F R U R' U' F'", status: 1 },
  { id: "tmp-a3", groupId: "tmp-g2", name: "PLL Ua", command: "R U' R U R U R U' R' U' R2", status: 0 },
  { id: "tmp-a4", groupId: "tmp-g3", name: "F2L 1", command: "U R U' R'", status: 0 },
  { id: "tmp-a5", groupId: "tmp-g1", name: "OLL 手順C 空白なし", command: "RUR'URU2R'", status: 1 },
  { id: "tmp-a6", groupId: "tmp-g2", name: "PLL Ub（改行あり）", command: "R2 U R U R' U'\nR' U' R' U R'", status: 1 },
  { id: "tmp-a7", groupId: "tmp-g3", name: "F2L 2（全体回転あり）", command: "y' U' L' U L", status: 2 },
  { id: "tmp-a8", groupId: "tmp-g4", name: "全体回転の確認", command: "x y z x' y' z' x2 y2 z2", status: 0 },
  { id: "tmp-a9", groupId: "tmp-g2", name: "PLL H", command: "M2 U M2 U2 M2 U M2", status: 2 },
  { id: "tmp-a10", groupId: "tmp-g1", name: "OLL 手順D", command: "R U2 R2 U' R2 U' R2 U2 R", status: 0 },
  { id: "tmp-a11", groupId: "tmp-g3", name: `F2L 非常に長い手順名の例${"あ".repeat(30)}${"A".repeat(40)}`, command: LONG_COMMAND, status: 0 },
  { id: "tmp-a12", groupId: "tmp-g4", name: "全角空白・曲線アポストロフィ", command: "R\u3000U\u3000R\u2019\u3000U\u2019", status: 1 },
];

export function seedData({ listMode = "detail" } = {}) {
  return {
    groups: [
      { id: "tmp-g1", name: "OLL", thumbnail: createDefaultThumbnailSettings() },
      { id: "tmp-g2", name: "PLL", thumbnail: createDefaultThumbnailSettings() },
      { id: "tmp-g3", name: "F2L", thumbnail: createDefaultThumbnailSettings() },
      { id: "tmp-g4", name: "その他", thumbnail: createDefaultThumbnailSettings() },
    ],
    algorithms: ALGORITHMS.map((a) => ({ comment: "", initial: { mode: "auto", command: "", colors: null }, thumbnail: null, ...a })),
    settings: { orientation: { top: DEFAULT_ORIENTATION.top, front: DEFAULT_ORIENTATION.front }, listMode },
  };
}

export const seedEnvelopeText = (opts) => JSON.stringify(toEnvelope(seedData(opts), "test"));

export async function manualSeedEnvelopeText(opts) {
  const [{ cube3x3x3 }, { patternToColors }] = await Promise.all([
    import("cubing/puzzles"),
    import("../../verification/cubing-basic-view/src/cubestate.js"),
  ]);
  const data = seedData(opts);
  data.algorithms[0].initial = {
    mode: "manual",
    command: "",
    colors: patternToColors((await cube3x3x3.kpuzzle()).defaultPattern().applyAlg("R")),
  };
  return JSON.stringify(toEnvelope(data, "test"));
}

export async function manualInvalidSeedEnvelopeText(opts) {
  const [{ cube3x3x3 }, { analyzeColors, patternToColors }] = await Promise.all([
    import("cubing/puzzles"),
    import("../../verification/cubing-basic-view/src/cubestate.js"),
  ]);
  const kpuzzle = await cube3x3x3.kpuzzle();
  const colors = patternToColors(kpuzzle.defaultPattern().applyAlg("R"));
  let invalidColors = null;
  for (let first = 0; first < colors.length && !invalidColors; first++) {
    if (first % 9 === 4) continue;
    for (let second = first + 1; second < colors.length; second++) {
      if (second % 9 === 4 || colors[first] === colors[second]) continue;
      const candidate = [...colors];
      [candidate[first], candidate[second]] = [candidate[second], candidate[first]];
      if (!analyzeColors(candidate, kpuzzle).ok) {
        invalidColors = candidate;
        break;
      }
    }
  }
  if (!invalidColors) throw new Error("9色ずつを維持する物理不正配置を生成できませんでした。");
  const data = seedData(opts);
  data.algorithms[0].initial = { mode: "manual", command: "", colors: invalidColors };
  return JSON.stringify(toEnvelope(data, "test"));
}
