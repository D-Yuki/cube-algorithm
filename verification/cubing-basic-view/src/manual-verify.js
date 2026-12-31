// STEP 3-7: 開始方法D「初期状態の手動色指定」の自動検証。
// 期待値は reference.js の独立した3D期待値モデル（ステッカー位置のシミュレーション）と、
// 手順から作った KPattern、およびこのファイル内の素朴な実装から作る。
import { Alg } from "cubing/alg";
import { KPattern } from "cubing/kpuzzle";
import {
  COLOR_INFO,
  CORNER_SLOTS,
  EDGE_SLOTS,
  STICKER_POINTS,
  analyzeColors,
  hexToColorId,
  patternToColors,
  rotationsOf,
  simulateColors,
  solvedColors,
  tokensOf,
} from "./cubestate.js";
import { delay, inverseTokens, playedTokens, waitFor } from "./startstate-verify.js";

const SYMS = "RLFUDBrlfudbMESxyz".split("");
const MODS = ["", "'", "2"];
const MAIN = "R U' F2 x M'";
const SHORT = "R U F'";

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomTokens(rand, length) {
  return Array.from({ length }, () => SYMS[Math.floor(rand() * SYMS.length)] + MODS[Math.floor(rand() * 3)]);
}

const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
const codesOf = (analysis) => analysis.errors.map((e) => e.code).sort();

// 3D シーンから 54 マスの色を読む（各ステッカーのメッシュ位置を最も近い期待位置へ対応付ける）。
function read3dColors(puzzleObject) {
  puzzleObject.updateMatrixWorld(true);
  const colors = new Array(54).fill(-1);
  const problems = [];
  let meshes = 0;
  puzzleObject.traverse((node) => {
    if (!node.isMesh || !node.material) {
      return;
    }
    const materials = Array.isArray(node.material) ? node.material : [node.material];
    const material = materials.find((item) => item?.color);
    const e = node.matrixWorld?.elements;
    if (!material || !e) {
      return;
    }
    const id = hexToColorId(`#${material.color.getHexString()}`);
    const p = [e[12], e[13], e[14]];
    const max = Math.max(...p.map(Math.abs));
    if (id < 0 || max < 0.45 || max > 0.6) {
      return;
    }
    meshes++;
    let best = -1;
    let bestDistance = Infinity;
    STICKER_POINTS.forEach((q, i) => {
      const d = Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
      if (d < bestDistance) {
        best = i;
        bestDistance = d;
      }
    });
    if (bestDistance > 0.1) {
      problems.push(`位置が対応しない(${p.map((v) => v.toFixed(2)).join(",")})`);
    } else if (colors[best] !== -1) {
      problems.push(`同じマスに複数のステッカー(${best})`);
    } else {
      colors[best] = id;
    }
  });
  return { colors, meshes, problems };
}

export function initManualVerification({ player, controller, view, kpuzzle, setupAlg }) {
  const button = document.querySelector("#mc-run-all-button");
  const summary = document.querySelector("#mc-summary");
  const results = document.querySelector("#mc-results");
  const defaultPattern = kpuzzle.defaultPattern();
  const solved = defaultPattern.applyAlg(setupAlg);
  const rotations = rotationsOf(kpuzzle);
  const perf = { solveMs: [], analyzeMsPerState: null, firstSolveMs: null };

  let checks = [];
  let group = "";
  const check = (name, pass, detail = "") => {
    checks.push({ group, name, pass: Boolean(pass), detail: String(detail) });
    return Boolean(pass);
  };

  const patternOf = (base, tokens) => base.applyAlg(new Alg(tokens.join(" ")));
  const click = (name) => view.button(name).click();
  const cloneData = (pattern) => JSON.parse(JSON.stringify(pattern.patternData));
  const fromData = (data) => new KPattern(kpuzzle, data);
  const colorsOfTokens = (tokens) => simulateColors(solvedColors(), tokens); // 独立モデルによる期待色
  const describe = (colors) => colors.map((c) => "WOGRBY"[c] ?? "?").join("");

  // 手順から作る合法状態の基準群（全体回転・中間層を含む）
  const rand = mulberry32(20261229);
  const randomStates = Array.from({ length: 200 }, (_, i) => {
    const tokens = randomTokens(rand, 1 + Math.floor(rand() * 60));
    return { name: `ランダム${i + 1}`, tokens };
  });

  // ---- 1. 変換: KPattern ⇄ 54マス（独立モデルとの一致・往復） ----
  function checkLegal(name, tokens, base = defaultPattern) {
    const pattern = patternOf(base, tokens);
    const expected = base === defaultPattern ? colorsOfTokens(tokens) : simulateColors(patternToColors(base), tokens);
    const converted = patternToColors(pattern);
    const analysis = analyzeColors(expected, kpuzzle);
    const problems = [];
    if (!same(converted, expected)) {
      problems.push("KPattern→54マスが独立モデルと不一致");
    }
    if (!analysis.ok) {
      problems.push(`合法状態が不正と判定: ${analysis.errors.map((e) => e.message).join(" / ")}`);
    } else {
      if (!analysis.pattern.isIdentical(pattern)) {
        problems.push("54マス→KPatternが元の状態と不一致");
      }
      if (!same(patternToColors(analysis.pattern), expected)) {
        problems.push("往復（54マス→KPattern→54マス）が不一致");
      }
    }
    return check(name, problems.length === 0, problems.join(" / ") || describe(expected));
  }

  async function groupConversion() {
    // 完成状態
    const solvedDefault = patternToColors(defaultPattern);
    check("完成状態（標準配色）は各面が単色（U白 L橙 F緑 R赤 B青 D黄）", [0, 1, 2, 3, 4, 5].every((f) => solvedDefault.slice(f * 9, f * 9 + 9).every((c) => c === f)));
    checkLegal("完成状態（標準配色）の往復", []);
    const orientedColors = patternToColors(solved);
    const faceColorsOf = (f) => new Set(orientedColors.slice(f * 9, f * 9 + 9));
    check(
      "初期方向 x y2 の完成状態は U=緑・F=白・R=橙・L=赤・B=黄・D=青",
      [[0, 2], [1, 3], [2, 0], [3, 1], [4, 5], [5, 4]].every(([f, c]) => faceColorsOf(f).size === 1 && faceColorsOf(f).has(c)),
    );
    check("初期方向の完成状態の54マスは独立モデル（x y2 のシミュレーション）と一致", same(orientedColors, colorsOfTokens(["x", "y2"])));
    checkLegal("初期方向（x y2）の完成状態の往復", ["x", "y2"]);

    // 全18種類の回転記号 × 3
    for (const symbol of SYMS) {
      for (const modifier of MODS) {
        checkLegal(`回転記号 ${symbol}${modifier} を適用した状態`, [symbol + modifier]);
      }
    }
    // 全体回転による24通りのセンター方向（x/y から生成した全24通り）＋独立な手順
    let index = 0;
    for (const [, word] of rotations) {
      index++;
      const tokens = tokensOf(word);
      checkLegal(`全体回転 ${index}/24: ${word || "(なし)"}`, tokens);
    }
    check("センター方向は互いに異なる24通り", rotations.size === 24 && new Set([...rotations.keys()]).size === 24);
    const centerSets = new Set();
    for (const [, word] of rotations) {
      const colors = colorsOfTokens(tokensOf(word));
      centerSets.add([0, 1, 2, 3, 4, 5].map((f) => colors[f * 9 + 4]).join(","));
    }
    check("独立モデルでも24通りのセンター配置が得られる", centerSets.size === 24);
    // 複数の回転の組み合わせ
    const combos = ["R U R' U'", "F R U' R' U' R U R' F' R U R' U' R' F R F'", "M E S M' E' S'", "r u l' d b2 f", "x y z x' y' z'", "R2 L2 U2 D2 F2 B2", "R U x M' y2 E S' z", "r U R' U' M' x y z2 D2 l' B S E'"];
    for (const text of combos) {
      checkLegal(`複数回転の組み合わせ: ${text}`, tokensOf(text));
    }
    // 多数のランダムな合法状態
    for (const state of randomStates) {
      checkLegal(`${state.name}（${state.tokens.length}手）`, state.tokens);
    }
    // 処理時間（検証ロジックのみ。1状態あたり）
    const colorsList = randomStates.map((s) => colorsOfTokens(s.tokens));
    const startedAt = performance.now();
    for (const colors of colorsList) {
      analyzeColors(colors, kpuzzle);
    }
    perf.analyzeMsPerState = (performance.now() - startedAt) / colorsList.length;
    check("妥当性検証の処理時間（200状態の平均）", perf.analyzeMsPerState < 20, `${perf.analyzeMsPerState.toFixed(3)} ms/状態`);
  }

  // ---- 2. 不正状態: 対応するエラー理由が検出される ----
  const bases = [
    { name: "初期方向の完成状態", pattern: solved },
    { name: "標準配色の完成状態", pattern: defaultPattern },
    { name: "ランダム1", pattern: patternOf(defaultPattern, randomStates[0].tokens) },
    { name: "ランダム2", pattern: patternOf(defaultPattern, randomStates[1].tokens) },
    { name: "中間層・全体回転あり", pattern: patternOf(defaultPattern, tokensOf("M R U' x E y2 S' F")) },
    { name: "ランダム3", pattern: patternOf(defaultPattern, randomStates[2].tokens) },
  ];

  const expectCodes = (name, colors, expected, { exact = false } = {}) => {
    const analysis = analyzeColors(colors, kpuzzle);
    const codes = codesOf(analysis);
    const pass = !analysis.ok && (exact ? same(codes, [...expected].sort()) : expected.every((code) => codes.includes(code)));
    return check(name, pass, `${exact ? "期待(完全一致)" : "期待(含む)"}=${expected.join(",")} / 検出=${codes.join(",")} / ${analysis.errors.map((e) => e.message).join(" | ")}`);
  };
  const messageIncludes = (colors, word) => analyzeColors(colors, kpuzzle).errors.some((e) => e.message.includes(word));

  async function groupInvalid() {
    const edge = (name) => EDGE_SLOTS.find((slot) => slot.name === name);
    const corner = (name) => CORNER_SLOTS.find((slot) => slot.name === name);
    const swap = (colors, i, j) => {
      const copy = [...colors];
      [copy[i], copy[j]] = [copy[j], copy[i]];
      return copy;
    };

    for (const base of bases) {
      const label = base.name;
      const colors = patternToColors(base.pattern);
      check(`[${label}] 基準状態は合法`, analyzeColors(colors, kpuzzle).ok);

      // 色の枚数
      for (const target of [8, 20, 36]) {
        const wrong = [...colors];
        wrong[target] = (wrong[target] + 1) % 6;
        expectCodes(`[${label}] 色の枚数が不正（${target}番目を別の色へ）`, wrong, ["count"]);
        check(`[${label}] 枚数不正の理由に色名と枚数が含まれる（${target}）`, messageIncludes(wrong, "枚"));
      }
      // 未設定のマス
      const unset = [...colors];
      unset[10] = null;
      expectCodes(`[${label}] 未設定のマスがある`, unset, ["unset"]);

      // センター配置: 対面の入替（鏡像）、非対面の入替（対面不整合）、重複
      expectCodes(`[${label}] センター配置が不正: 上下の入替（鏡像）`, swap(colors, 4, 49), ["center-mirror"], { exact: true });
      expectCodes(`[${label}] センター配置が不正: 上と前の入替（対面不整合）`, swap(colors, 4, 22), ["center-opposite"], { exact: true });
      const dupCenter = [...colors];
      dupCenter[4] = dupCenter[22];
      expectCodes(`[${label}] センターの色が重複`, dupCenter, ["center-dup"]);

      // パーツの組み合わせが不正（対面色のエッジ・コーナー、同色のエッジ）
      const ufF = edge("UF").stickers[1];
      const dbD = edge("DB").stickers[0];
      const swapped = swap(colors, ufF, dbD);
      const ufAnalysis = analyzeColors(swapped, kpuzzle);
      check(`[${label}] 2枚の色を入れ替えた状態は（どの理由であれ）不正と判定`, !ufAnalysis.ok, codesOf(ufAnalysis).join(","));
      // 基準状態に依らず確実に対面色になる例: エッジの2枚を同色にする（枚数は崩れる）
      const sameEdge = [...colors];
      sameEdge[edge("UR").stickers[1]] = sameEdge[edge("UR").stickers[0]];
      expectCodes(`[${label}] エッジの2枚が同じ色`, sameEdge, ["edge-invalid"]);
      const oppositeEdge = [...colors];
      const e0 = oppositeEdge[edge("UL").stickers[0]];
      oppositeEdge[edge("UL").stickers[1]] = [5, 3, 4, 1, 2, 0][e0];
      expectCodes(`[${label}] エッジに対面の色を含む`, oppositeEdge, ["edge-invalid"]);
      const oppositeCorner = [...colors];
      const c0 = oppositeCorner[corner("UFR").stickers[0]];
      oppositeCorner[corner("UFR").stickers[1]] = [5, 3, 4, 1, 2, 0][c0];
      expectCodes(`[${label}] コーナーに対面の色を含む`, oppositeCorner, ["corner-invalid"]);
      const mirrorCorner = swap(colors, corner("ULF").stickers[1], corner("ULF").stickers[2]);
      expectCodes(`[${label}] コーナーの色の並びが鏡像`, mirrorCorner, ["corner-mirror"], { exact: true });
    }

    // パーツの重複（KPatternを直接書き換えて作る）
    for (const base of bases) {
      const label = base.name;
      const dupEdge = cloneData(base.pattern);
      dupEdge.EDGES.pieces[1] = dupEdge.EDGES.pieces[0];
      dupEdge.EDGES.orientation[1] = dupEdge.EDGES.orientation[0];
      const edgeColors = patternToColors(fromData(dupEdge));
      expectCodes(`[${label}] エッジが重複（同じエッジが2か所・1個が欠落）`, edgeColors, ["edge-dup"]);
      check(`[${label}] 重複エッジの理由に重複と欠落の両方が含まれる`, messageIncludes(edgeColors, "重複=") && messageIncludes(edgeColors, "欠落="));
      const dupCorner = cloneData(base.pattern);
      dupCorner.CORNERS.pieces[2] = dupCorner.CORNERS.pieces[5];
      dupCorner.CORNERS.orientation[2] = dupCorner.CORNERS.orientation[5];
      expectCodes(`[${label}] コーナーが重複（同じコーナーが2か所・1個が欠落）`, patternToColors(fromData(dupCorner)), ["corner-dup"]);
    }

    // エッジ1個のみ反転 / コーナー1個のみねじり / 2個のパーツのみ交換（基準状態の全体回転にかかわらず検出）
    for (const base of bases) {
      const label = base.name;
      for (const slot of [0, 5, 11]) {
        const data = cloneData(base.pattern);
        data.EDGES.orientation[slot] ^= 1;
        expectCodes(`[${label}] エッジ${EDGE_SLOTS[slot].name}のみ反転`, patternToColors(fromData(data)), ["edge-flip"], { exact: true });
      }
      for (const slot of [0, 3, 7]) {
        for (const delta of [1, 2]) {
          const data = cloneData(base.pattern);
          data.CORNERS.orientation[slot] = (data.CORNERS.orientation[slot] + delta) % 3;
          expectCodes(`[${label}] コーナー${CORNER_SLOTS[slot].name}のみ${delta === 1 ? "時計回り" : "反時計回り"}にねじり`, patternToColors(fromData(data)), ["corner-twist"], { exact: true });
        }
      }
      for (const [a, b] of [[0, 1], [3, 8], [6, 11]]) {
        const data = cloneData(base.pattern);
        [data.EDGES.pieces[a], data.EDGES.pieces[b]] = [data.EDGES.pieces[b], data.EDGES.pieces[a]];
        [data.EDGES.orientation[a], data.EDGES.orientation[b]] = [data.EDGES.orientation[b], data.EDGES.orientation[a]];
        expectCodes(`[${label}] エッジ${EDGE_SLOTS[a].name}と${EDGE_SLOTS[b].name}のみ交換`, patternToColors(fromData(data)), ["parity"], { exact: true });
      }
      for (const [a, b] of [[0, 1], [2, 6], [4, 7]]) {
        const data = cloneData(base.pattern);
        [data.CORNERS.pieces[a], data.CORNERS.pieces[b]] = [data.CORNERS.pieces[b], data.CORNERS.pieces[a]];
        [data.CORNERS.orientation[a], data.CORNERS.orientation[b]] = [data.CORNERS.orientation[b], data.CORNERS.orientation[a]];
        expectCodes(`[${label}] コーナー${CORNER_SLOTS[a].name}と${CORNER_SLOTS[b].name}のみ交換`, patternToColors(fromData(data)), ["parity"], { exact: true });
      }
      // 合法な組み合わせは不正と判定されない（誤検出の対照）
      const twoFlips = cloneData(base.pattern);
      twoFlips.EDGES.orientation[0] ^= 1;
      twoFlips.EDGES.orientation[4] ^= 1;
      check(`[${label}] 対照: エッジ2個の反転は合法`, analyzeColors(patternToColors(fromData(twoFlips)), kpuzzle).ok);
      const twoTwists = cloneData(base.pattern);
      twoTwists.CORNERS.orientation[1] = (twoTwists.CORNERS.orientation[1] + 1) % 3;
      twoTwists.CORNERS.orientation[5] = (twoTwists.CORNERS.orientation[5] + 2) % 3;
      check(`[${label}] 対照: コーナー2個の逆向きねじりは合法`, analyzeColors(patternToColors(fromData(twoTwists)), kpuzzle).ok);
      const swapBoth = cloneData(base.pattern);
      [swapBoth.EDGES.pieces[0], swapBoth.EDGES.pieces[1]] = [swapBoth.EDGES.pieces[1], swapBoth.EDGES.pieces[0]];
      [swapBoth.EDGES.orientation[0], swapBoth.EDGES.orientation[1]] = [swapBoth.EDGES.orientation[1], swapBoth.EDGES.orientation[0]];
      [swapBoth.CORNERS.pieces[0], swapBoth.CORNERS.pieces[1]] = [swapBoth.CORNERS.pieces[1], swapBoth.CORNERS.pieces[0]];
      [swapBoth.CORNERS.orientation[0], swapBoth.CORNERS.orientation[1]] = [swapBoth.CORNERS.orientation[1], swapBoth.CORNERS.orientation[0]];
      check(`[${label}] 対照: エッジ2個とコーナー2個の同時交換は合法（パリティ整合）`, analyzeColors(patternToColors(fromData(swapBoth)), kpuzzle).ok);
    }

    // エラー理由の文言（表示用）に原因が書かれていること
    const flipped = cloneData(solved);
    flipped.EDGES.orientation[0] ^= 1;
    check("エラー理由: 反転は「反転」を含む", messageIncludes(patternToColors(fromData(flipped)), "反転"));
    const twisted = cloneData(solved);
    twisted.CORNERS.orientation[0] = 1;
    check("エラー理由: ねじれは「ねじ」を含む", messageIncludes(patternToColors(fromData(twisted)), "ねじ"));
    const swappedEdges = cloneData(solved);
    [swappedEdges.EDGES.pieces[0], swappedEdges.EDGES.pieces[1]] = [swappedEdges.EDGES.pieces[1], swappedEdges.EDGES.pieces[0]];
    check("エラー理由: パリティは「パリティ」を含む", messageIncludes(patternToColors(fromData(swappedEdges)), "パリティ"));
  }

  // ---- 3. 生成した状態の3D反映（指定した色配置と3D表示の一致） ----
  const legalStates = () => {
    const list = [
      { name: "初期方向の完成状態", colors: patternToColors(solved) },
      { name: "標準配色の完成状態", colors: patternToColors(defaultPattern) },
    ];
    let index = 0;
    for (const [, word] of rotations) {
      index++;
      list.push({ name: `全体回転${index}/24(${word || "なし"})の完成状態`, colors: colorsOfTokens(tokensOf(word)) });
    }
    for (const text of ["R U R' U'", "F R U' R' U' R U R' F' R U R' U' R' F R F'", "r U R' x M' D2 S y' l B'", "M E S M' E' S'"]) {
      list.push({ name: `組み合わせ ${text}`, colors: colorsOfTokens(tokensOf(text)) });
    }
    for (let i = 0; i < 12; i++) {
      list.push({ name: `ランダム${i + 1}`, colors: colorsOfTokens(randomStates[i + 10].tokens) });
    }
    return list;
  };

  const useD = async (colors, main = MAIN, reverse = false) => {
    await controller.setManualColors(colors);
    return view.setCommand(main, { startMethod: "D", reverse });
  };

  async function group3d() {
    player.scrollIntoView({ block: "center" });
    let puzzleObject = null;
    try {
      puzzleObject = await Promise.race([player.experimentalCurrentThreeJSPuzzleObject(), delay(10000).then(() => null)]);
    } catch {
      puzzleObject = null;
    }
    if (!check("3D オブジェクトを取得できる", puzzleObject)) {
      return;
    }
    const read = async () => {
      await delay(80);
      return read3dColors(puzzleObject);
    };
    // 3D 読み取りの自己確認: 初期方向の完成状態（開始方法A）で 54 個のステッカーを読めること
    await view.setCommand(MAIN, { startMethod: "A" });
    const base = await read();
    check("3Dのステッカー54個を位置ごとに読み取れる", base.meshes === 54 && base.problems.length === 0 && base.colors.every((c) => c >= 0), `meshes=${base.meshes} ${base.problems.slice(0, 2).join(",")}`);
    check("3D読み取り（開始方法A）は初期方向の完成状態の54マスと一致", same(base.colors, patternToColors(solved)));
    // 読み取りが「見た目だけ」の一致で終わらないことの対照: 非対称な状態は完成状態と一致しない
    await view.setCommand(MAIN, { startMethod: "B" });
    const asym = await read();
    check("対照: 開始方法B（逆手順）の3Dは完成状態と一致しない（読み取りが状態を区別できる）", !same(asym.colors, base.colors));

    const mainTokens = tokensOf(MAIN);
    for (const state of legalStates()) {
      const analysis = analyzeColors(state.colors, kpuzzle);
      const startedAt = performance.now();
      const result = await useD(state.colors);
      const elapsed = performance.now() - startedAt;
      if (controller.manualSolveMs) {
        perf.solveMs.push(controller.manualSolveMs);
        perf.firstSolveMs ??= controller.manualSolveMs;
      }
      const s = await controller.freshState();
      const problems = [];
      if (!analysis.ok || !result.ok || !controller.loaded) {
        problems.push("読み込めない");
      }
      if (!controller.startPattern.isIdentical(analysis.pattern) || !s.pattern.isIdentical(analysis.pattern)) {
        problems.push("開始状態のKPatternが指定の状態と不一致");
      }
      if (!s.atStart || s.timestamp !== 0 || s.playing || s.midMove || s.started !== 0) {
        problems.push(`生成時にアニメーション/再生(ts=${s.timestamp})`);
      }
      if (s.total !== mainTokens.length) {
        problems.push(`手数に初期状態の生成手順が含まれている(total=${s.total})`);
      }
      const start = await read();
      if (start.meshes !== 54 || start.problems.length || !same(start.colors, state.colors)) {
        problems.push(`3D開始状態が指定の色配置と不一致(${describe(start.colors)} / 期待 ${describe(state.colors)})`);
      }
      await controller.pause();
      controller.model.timestampRequest.set("end");
      await controller.model.detailedTimelineInfo.get();
      const end = await read();
      const wantEnd = simulateColors(state.colors, mainTokens);
      if (!same(end.colors, wantEnd)) {
        problems.push("3D終了状態が「指定の状態 + 登録コマンド」と不一致");
      }
      const endPattern = await controller.model.currentPattern.get();
      if (analysis.ok && !endPattern.isIdentical(patternOf(analysis.pattern, mainTokens))) {
        problems.push("終了状態のKPatternが不一致");
      }
      await controller.reset();
      check(`3D ${state.name}`, problems.length === 0, problems.join(" / ") || `生成手順=${controller.setupText}（${controller.setupText.split(" ").filter(Boolean).length}手, 解法${controller.manualSolveMs.toFixed(0)}ms, 全体${elapsed.toFixed(0)}ms）`);
    }
    // 同じ色配置でのキャッシュ: 再読み込みでソルバーを使い直さない
    await controller.setManualColors(patternToColors(solved));
    await view.setCommand(MAIN, { startMethod: "D" });
  }

  // ---- 4. 再生機能（通常/逆手順・1手送り・リセット・繰り返し） ----
  async function groupPlayback() {
    controller.setLoop(false);
    controller.setSpeed(2);
    const states = [
      { name: "ランダム状態", colors: colorsOfTokens(randomStates[50].tokens) },
      { name: "全体回転を含む状態", colors: colorsOfTokens(tokensOf("R U x M' y2 F'")) },
      { name: "初期方向の完成状態", colors: patternToColors(solved) },
    ];
    for (const state of states) {
      const analysis = analyzeColors(state.colors, kpuzzle);
      const start = analysis.pattern;
      for (const reverse of [false, true]) {
        const label = `${state.name} / ${reverse ? "逆手順" : "通常"}`;
        await useD(state.colors, SHORT, reverse);
        const played = playedTokens(SHORT, reverse);

        click("play");
        await waitFor(() => controller.playing);
        await controller.whenIdle();
        await delay(100);
        let s = await controller.freshState();
        check(`${label}: 再生の終了状態 = 指定の状態 + 登録コマンド`, s.pattern.isIdentical(patternOf(start, played)) && s.atEnd && !s.playing);
        click("reset");
        await controller.whenIdle();
        s = await controller.freshState();
        check(`${label}: リセットで指定した状態へ`, s.pattern.isIdentical(start) && s.atStart && !s.playing);

        let ok = true;
        let detail = "";
        for (let i = 1; i <= played.length; i++) {
          click("stepForward");
          await controller.whenIdle();
          s = await controller.freshState();
          const [mark] = view.highlighted();
          const sourceIndex = reverse ? played.length - i : i - 1;
          if (!s.pattern.isIdentical(patternOf(start, played.slice(0, i))) || s.done !== i || view.counterCurrent() !== i || view.counterTotal() !== played.length) {
            ok = false;
            detail += ` 進む${i}手目で不一致`;
          }
          if (!mark || mark.sourceIndex !== sourceIndex) {
            ok = false;
            detail += ` 強調不一致(${JSON.stringify(mark)})`;
          }
        }
        check(`${label}: 1手進む（生成手順は手数・強調に含まれない）`, ok, detail);
        ok = true;
        detail = "";
        for (let i = played.length - 1; i >= 0; i--) {
          click("stepBack");
          await controller.whenIdle();
          s = await controller.freshState();
          if (!s.pattern.isIdentical(patternOf(start, played.slice(0, i))) || s.done !== i || view.counterCurrent() !== i) {
            ok = false;
            detail += ` 戻る→${i}手目で不一致`;
          }
        }
        s = await controller.freshState();
        check(`${label}: 1手戻るで指定した状態まで戻る`, ok && s.atStart && s.pattern.isIdentical(start), detail);

        controller.setLoop(true);
        click("play");
        await waitFor(() => controller.loopStarts.length >= 3, 30000);
        const starts = controller.loopStarts.slice(0, 3);
        click("pause");
        controller.setLoop(false);
        await controller.whenIdle();
        check(`${label}: 繰り返し3周とも指定した状態から再開`, starts.length === 3 && starts.every((item) => item.identical), JSON.stringify(starts));
        await controller.reset();
      }
    }
    // 再生中に通常⇄逆手順を切り替えても指定した状態を維持する
    const colors = states[0].colors;
    const start = analyzeColors(colors, kpuzzle).pattern;
    controller.setSpeed(1);
    await useD(colors, SHORT, false);
    click("play");
    await waitFor(() => controller.playing && controller.state().started >= 1, 8000);
    const reverseBox = view.button("reverse");
    reverseBox.checked = true;
    reverseBox.dispatchEvent(new Event("change"));
    await controller.whenIdle();
    await delay(300);
    let s = await controller.freshState();
    check("再生中に通常→逆手順へ切替: 停止し、指定した状態を維持", !s.playing && s.atStart && s.pattern.isIdentical(start) && controller.startMethod === "D");
    reverseBox.checked = false;
    reverseBox.dispatchEvent(new Event("change"));
    await controller.whenIdle();
    s = await controller.freshState();
    check("逆手順→通常へ戻しても同じ状態", s.pattern.isIdentical(start) && s.atStart);
  }

  // ---- 5. 開始方法 A/B/C/D の切替と色配置の保持・不正時の影響範囲 ----
  async function groupSwitching() {
    controller.setLoop(false);
    controller.setSpeed(1);
    const colors = colorsOfTokens(randomStates[70].tokens);
    const analysis = analyzeColors(colors, kpuzzle);
    const init = "R U' F2";
    const main = "R U R' U' F2 x";
    await controller.setManualColors(colors);
    await view.setCommand(main, { startMethod: "D", initialCommand: init });
    const expectedStart = {
      A: solved,
      B: patternOf(solved, inverseTokens(playedTokens(main, false))),
      C: patternOf(solved, tokensOf(init)),
      D: analysis.pattern,
    };
    const buttonOf = { A: "startA", B: "startB", C: "startC", D: "startD" };
    const order = ["A", "D", "B", "D", "C", "D", "A", "C", "B", "D"];
    for (const [i, method] of order.entries()) {
      if (i > 0) {
        click("play");
        await waitFor(() => controller.playing && controller.state().started >= 2, 8000);
      }
      view.button(buttonOf[method]).click();
      await controller.whenIdle();
      await delay(300);
      const s = await controller.freshState();
      check(
        `切替 → ${method}: 停止して ${method} の開始状態へ・入力済みの色配置と初期状態コマンドを保持`,
        !s.playing &&
          s.atStart &&
          s.timestamp === 0 &&
          s.pattern.isIdentical(expectedStart[method]) &&
          controller.startMethod === method &&
          same(controller.manualColors, colors) &&
          view.manual.cell(0).style.background !== "" &&
          view.initialInput.value === init &&
          view.button(buttonOf[method]).getAttribute("aria-pressed") === "true" &&
          !view.manual.statusIsError(),
        `ts=${s.timestamp} playing=${s.playing}`,
      );
    }

    // 不正な色配置: Dのみ再生禁止。A/B/Cは影響を受けない。
    const flipped = cloneData(analysis.pattern);
    flipped.EDGES.orientation[3] ^= 1;
    const invalids = [
      { name: "エッジ1個のみ反転", colors: patternToColors(fromData(flipped)), word: "反転" },
      { name: "色の枚数", colors: (() => { const c = [...colors]; c[0] = (c[0] + 1) % 6; return c; })(), word: "9枚" },
      { name: "センター鏡像", colors: (() => { const c = [...colors]; [c[4], c[49]] = [c[49], c[4]]; return c; })(), word: "鏡像" },
    ];
    for (const invalid of invalids) {
      await controller.setManualColors(invalid.colors);
      await view.setCommand(main, { startMethod: "D", initialCommand: init });
      const s = await controller.freshState();
      click("play");
      click("stepForward");
      await delay(400);
      const after = await controller.freshState();
      check(
        `D + 不正[${invalid.name}]: 再生禁止・理由を表示`,
        !controller.loaded && view.button("play").disabled && view.button("stepForward").disabled && !after.playing && after.timestamp === 0 && view.manual.statusIsError() && view.manual.statusText().includes(invalid.word) && s.pattern.isIdentical(solved),
        view.manual.statusText(),
      );
      for (const method of ["A", "B", "C"]) {
        view.button(buttonOf[method]).click();
        await controller.whenIdle();
        const sm = await controller.freshState();
        check(`${method} + 不正な色配置[${invalid.name}]: ${method}は影響を受けず再生可能（エラーはDの項目に表示のまま）`, controller.loaded && !view.button("play").disabled && sm.pattern.isIdentical(expectedStart[method]) && view.manual.statusIsError());
      }
      view.button("startD").click();
      await controller.whenIdle();
      check(`Dへ戻すと再び再生禁止[${invalid.name}]`, !controller.loaded && view.button("play").disabled);
      await controller.setManualColors(colors);
      await controller.whenIdle();
      const fixed = await controller.freshState();
      check(`[${invalid.name}] 正しい色配置へ直すと再び再生可能になり、3D開始状態が反映`, controller.loaded && !view.button("play").disabled && fixed.pattern.isIdentical(analysis.pattern) && !view.manual.statusIsError());
    }
    // 色配置は正常だが登録コマンドが不正/空
    for (const [name, text] of [["空", ""], ["不正(R3)", "R3"]]) {
      await view.setCommand(text, { startMethod: "D", initialCommand: init });
      check(`D + 色配置は正常・登録コマンド${name}: 再生禁止`, !controller.loaded && view.button("play").disabled && !view.manual.statusIsError());
    }
    await view.setCommand(main, { startMethod: "A", initialCommand: "" });
  }

  // ---- 6. 展開図エディタのUI（パレット・マス・枚数・リセット・エラー表示） ----
  async function groupUi() {
    controller.setLoop(false);
    await controller.resetManualColors();
    await view.setCommand(MAIN, { startMethod: "D", initialCommand: "" });
    const settle = async () => {
      await delay(150);
      await controller.whenIdle();
      await delay(100);
    };
    check("展開図は54マスあり、色は初期方向の完成状態（U緑・F白）で表示", [...document.querySelectorAll("#pb-manual-net .manual-cell")].length === 54 && same(controller.manualColors, patternToColors(solved)));
    const expectedHex = COLOR_INFO.map((c) => c.hex);
    const rgb = (hex) => `rgb(${parseInt(hex.slice(1, 3), 16)}, ${parseInt(hex.slice(3, 5), 16)}, ${parseInt(hex.slice(5, 7), 16)})`;
    check(
      "展開図の各マスの背景色が内部状態と一致",
      controller.manualColors.every((c, i) => view.manual.cell(i).style.background.startsWith(rgb(expectedHex[c]))),
    );
    check("使用枚数の表示が各色9枚・エラーなし", view.manual.countsText().includes("白9") && view.manual.countsText().includes("黄9") && !view.manual.countsIsError() && !view.manual.statusIsError());

    // 1マスだけ別の色にする → 枚数エラー
    view.manual.paletteButton(3).click();
    check("パレットで色を選択できる（赤）", view.manual.selectedColor() === 3 && view.manual.paletteButton(3).getAttribute("aria-pressed") === "true");
    const before = controller.manualColors[0];
    view.manual.cell(0).click();
    await settle();
    check("マスをタップすると色が設定され内部状態も変わる", controller.manualColors[0] === 3 && before !== 3);
    check("使用枚数が更新され不足/超過がエラー表示される", view.manual.countsIsError() && view.manual.countsText().includes("赤10"), view.manual.countsText());
    check("エラー理由（各色9枚）が表示されDでは再生禁止", view.manual.statusIsError() && view.manual.statusText().includes("9枚") && !controller.loaded && view.button("play").disabled, view.manual.statusText());

    // 完成状態へ戻す
    view.manual.resetButton.click();
    await settle();
    check("完成状態へ戻すボタンで初期方向の完成状態に戻り、有効・再生可能になる", same(controller.manualColors, patternToColors(solved)) && !view.manual.statusIsError() && controller.loaded && !view.button("play").disabled);

    // UI 操作だけで「エッジ1個のみ反転」を作る（2マスを入れ替え）
    const [a, b] = EDGE_SLOTS.find((slot) => slot.name === "UF").stickers;
    const [ca, cb] = [controller.manualColors[a], controller.manualColors[b]];
    view.manual.paletteButton(cb).click();
    view.manual.cell(a).click();
    await settle();
    view.manual.paletteButton(ca).click();
    view.manual.cell(b).click();
    await settle();
    check(
      "UI操作でエッジUFの2枚を入れ替える → 枚数は9枚ずつのまま、反転エラーが表示され再生禁止",
      !view.manual.countsIsError() && view.manual.statusIsError() && view.manual.statusText().includes("反転") && !controller.loaded,
      view.manual.statusText(),
    );
    // 入れ替えを戻す
    view.manual.paletteButton(ca).click();
    view.manual.cell(a).click();
    await settle();
    view.manual.paletteButton(cb).click();
    view.manual.cell(b).click();
    await settle();
    check("入れ替えを戻すと有効な状態に戻り、再生可能", !view.manual.statusIsError() && controller.loaded && same(controller.manualColors, patternToColors(solved)));

    // UI 操作で作った合法な状態（エッジ2個を反転）が3Dにも反映される
    const flipTwo = cloneData(solved);
    flipTwo.EDGES.orientation[0] ^= 1;
    flipTwo.EDGES.orientation[1] ^= 1;
    const target = patternToColors(fromData(flipTwo));
    for (let i = 0; i < 54; i++) {
      if (controller.manualColors[i] !== target[i]) {
        view.manual.paletteButton(target[i]).click();
        view.manual.cell(i).click();
        await settle();
      }
    }
    const s = await controller.freshState();
    check(
      "UI操作だけでエッジ2個を反転した合法状態を作ると有効になり、3Dの開始状態（KPattern）も一致",
      same(controller.manualColors, target) && !view.manual.statusIsError() && controller.loaded && s.pattern.isIdentical(fromData(flipTwo)),
      view.manual.statusText(),
    );
    view.manual.resetButton.click();
    await settle();
    await view.setCommand("R U R' U'\nF R2 U x y' M2", { startMethod: "A", initialCommand: "" });
  }

  async function runAll() {
    checks = [];
    perf.solveMs = [];
    perf.firstSolveMs = null;
    results.innerHTML = "";
    summary.classList.remove("error");
    button.disabled = true;
    const savedLoop = controller.loop;
    const savedSpeed = controller.speed;
    const steps = [
      ["変換: KPattern ⇄ 54マス（独立モデルとの一致・往復）", groupConversion],
      ["不正状態のエラー理由・合法状態の誤検出なし", groupInvalid],
      ["指定した色配置の3D反映", group3d],
      ["再生（通常/逆手順・1手送り/戻し・リセット・繰り返し）", groupPlayback],
      ["開始方法A/B/C/Dの切替・不正時の影響範囲", groupSwitching],
      ["展開図エディタのUI", groupUi],
    ];
    let failure = null;
    const startedAt = performance.now();
    try {
      for (const [index, [name, step]] of steps.entries()) {
        summary.textContent = `検証中… ${index + 1}/${steps.length}（これまで ${checks.length} 項目）`;
        group = name;
        await step();
      }
    } catch (error) {
      failure = error;
      console.error(error);
    }

    const passed = checks.filter((item) => item.pass).length;
    const groups = [...new Set(checks.map((item) => item.group))].map((name) => {
      const items = checks.filter((item) => item.group === name);
      return { name, total: items.length, passed: items.filter((item) => item.pass).length, items };
    });
    const allPassed = !failure && passed === checks.length && groups.length === steps.length;
    summary.textContent = failure
      ? `検証中にエラー: ${failure.message}（ここまで ${passed}/${checks.length} 合格）`
      : `${allPassed ? "全項目合格" : "不合格あり"}: ${passed}/${checks.length} 項目（${Math.round((performance.now() - startedAt) / 1000)}秒）`;
    summary.classList.toggle("error", !allPassed);

    for (const item of groups) {
      const details = document.createElement("details");
      details.open = item.passed !== item.total;
      const title = document.createElement("summary");
      title.textContent = `${item.name}: ${item.passed}/${item.total} 合格`;
      details.append(title);
      const wrap = document.createElement("div");
      wrap.className = "table-wrap";
      const table = document.createElement("table");
      for (const entry of item.items) {
        const row = document.createElement("tr");
        if (!entry.pass) {
          row.className = "fail-row";
        }
        for (const text of [entry.pass ? "OK" : "NG", entry.name, entry.detail]) {
          const cell = document.createElement("td");
          cell.textContent = text;
          row.append(cell);
        }
        table.append(row);
      }
      wrap.append(table);
      details.append(wrap);
      results.append(details);
    }

    const solveMs = perf.solveMs;
    window.__step37Results = {
      allPassed,
      total: checks.length,
      passed,
      error: failure ? String(failure.message) : null,
      groups: groups.map(({ name, total, passed: groupPassed }) => ({ name, total, passed: groupPassed })),
      failures: checks.filter((item) => !item.pass),
      perf: {
        solves: solveMs.length,
        firstSolveMs: perf.firstSolveMs,
        solveAvgMs: solveMs.length ? solveMs.reduce((x, y) => x + y, 0) / solveMs.length : null,
        solveMaxMs: solveMs.length ? Math.max(...solveMs) : null,
        analyzeMsPerState: perf.analyzeMsPerState,
      },
      checks,
    };
    controller.setLoop(savedLoop);
    controller.setSpeed(savedSpeed);
    button.disabled = false;
  }

  button.addEventListener("click", runAll);
  button.disabled = false;
}
