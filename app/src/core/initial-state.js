import { parseCommand } from "./notation.js";
import { rotateColorsToCenters, solvedColors } from "./cube-colors.js";
import { orientationFaces } from "./orientation.js";

let kpuzzlePromise;

export const loadKpuzzle = () => {
  kpuzzlePromise ??= import("cubing/puzzles").then(({ cube3x3x3 }) => cube3x3x3.kpuzzle());
  return kpuzzlePromise;
};

const inverseMove = (move) => move.endsWith("2'") ? move.slice(0, -1)
  : move.endsWith("2") ? `${move}'`
    : move.endsWith("'") ? move.slice(0, -1)
      : `${move}'`;
export const invertSequence = (moves) => [...moves].reverse().map(inverseMove);

const prepend = (first, rest) => [first, rest].filter(Boolean).join(" ");

export async function createInitialSetup({ startMethod, initial, orientation, sequence, kpuzzle }) {
  const { analyzeColors, rotationsOf, solveSetupAlg } = await import("./cube-state.js");
  const centers = orientationFaces(orientation);
  const orientationAlg = rotationsOf(kpuzzle).get(centers.join(","));
  if (orientationAlg === undefined) return { ok: false, error: "初期方向を生成できません。" };

  if (startMethod === "solved-start") return { ok: true, setupAlg: orientationAlg };
  if (startMethod === "solved-end" || (startMethod === "registered" && initial.mode === "auto")) {
    return { ok: true, setupAlg: prepend(orientationAlg, invertSequence(sequence).join(" ")) };
  }
  if (startMethod !== "registered") return { ok: false, error: "開始方法が不正です。" };

  if (initial.mode === "command") {
    const parsed = parseCommand(initial.command);
    if (!parsed.ok) return { ok: false, error: "初期状態コマンドが不正です。" };
    return { ok: true, setupAlg: prepend(orientationAlg, parsed.playbackAlg) };
  }

  const colors = initial.colors === null ? solvedColors(centers) : rotateColorsToCenters(initial.colors, centers);
  if (colors === null) return { ok: false, error: "手動色配置のセンターを設定方向へ合わせられません。" };
  const analysis = analyzeColors(colors, kpuzzle);
  if (!analysis.ok) return { ok: false, error: analysis.errors.map((error) => error.message).join(" / "), analysis };
  try {
    return { ok: true, setupAlg: await solveSetupAlg(analysis), analysis };
  } catch (error) {
    return { ok: false, error: `3D状態の生成に失敗しました: ${error.message}`, analysis };
  }
}