import { Alg } from "cubing/alg";
import { MODIFIERS, SYMBOL_GROUPS, parseCommand } from "./notation.js";
import { applyMoves, bandOf, depthOf, expectedBands, specOf } from "./reference.js";

const TOLERANCE = 0.02;
const SETTLE_MS = 40;

export const ALL_SYMBOLS = SYMBOL_GROUPS.flatMap((group) => group.symbols);

const settle = () => new Promise((resolve) => setTimeout(resolve, SETTLE_MS));

const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

function samePositions(a, b) {
  return a.length === b.length && a.every((point, i) => distance(point, b[i]) <= TOLERANCE);
}

function oppositeModifier(modifier) {
  if (modifier === "") {
    return "'";
  }
  return modifier === "'" ? "" : modifier;
}

function sameSet(a, b) {
  return a.length === b.length && a.every((item) => b.includes(item));
}

export const PARSE_CASES = [
  { name: "空白区切り", input: "R U R' U'", ok: true, count: 4, playback: "R U R' U'" },
  { name: "空白なし", input: "RUR'U'", ok: true, count: 4, playback: "R U R' U'" },
  { name: "連続空白とタブ", input: "R  U\tR'   U'", ok: true, count: 4, playback: "R U R' U'" },
  { name: "LF改行", input: "R U\nR' U'\nF2", ok: true, count: 5, playback: "R U R' U' F2" },
  { name: "CRLF改行", input: "R U\r\nR' U'\r\nF2", ok: true, count: 5, playback: "R U R' U' F2" },
  { name: "先頭・末尾の空白と空行", input: "\n\n  R U  \n\n", ok: true, count: 2, playback: "R U" },
  { name: "空白なし・修飾子連続", input: "R2U2F'", ok: true, count: 3, playback: "R2 U2 F'" },
  { name: "大文字小文字の並び(Rr)は2手", input: "Rr", ok: true, count: 2, playback: "R r" },
  { name: "全18記号を空白なしで", input: "RLFUDBrlfudbMESxyz", ok: true, count: 18, playback: "R L F U D B r l f u d b M E S x y z" },
  { name: "空入力", input: "", ok: true, count: 0, playback: "" },
  { name: "空白と改行のみ", input: "  \n\t\r\n ", ok: true, count: 0, playback: "" },
  { name: "未対応の大文字 Q", input: "R U Q F", ok: false, errors: [{ char: "Q", line: 1, column: 5 }] },
  { name: "大文字 X は不正(xのみ有効)", input: "X", ok: false, errors: [{ char: "X", line: 1, column: 1 }] },
  { name: "小文字 m は不正(Mのみ有効)", input: "m", ok: false, errors: [{ char: "m", line: 1, column: 1 }] },
  { name: "幅付き記法 Rw は不正", input: "Rw", ok: false, errors: [{ char: "w", line: 1, column: 2 }] },
  { name: "R3 は不正", input: "R3", ok: false, errors: [{ char: "3", line: 1, column: 2 }] },
  { name: "R2' は不正", input: "R2'", ok: false, errors: [{ char: "'", line: 1, column: 3 }] },
  { name: "R'2 は不正", input: "R'2", ok: false, errors: [{ char: "2", line: 1, column: 3 }] },
  { name: "R'' は不正", input: "R''", ok: false, errors: [{ char: "'", line: 1, column: 3 }] },
  { name: "先頭の修飾子 'R は不正", input: "'R", ok: false, errors: [{ char: "'", line: 1, column: 1 }] },
  { name: "回転数が前置 2R は不正", input: "2R", ok: false, errors: [{ char: "2", line: 1, column: 1 }] },
  { name: "括弧は不正", input: "(R U)", ok: false, errors: [{ char: "(", line: 1, column: 1 }, { char: ")", line: 1, column: 5 }] },
  { name: "コメント // は不正", input: "R // c", ok: false, errors: [{ char: "/", line: 1, column: 3 }, { char: "/", line: 1, column: 4 }, { char: "c", line: 1, column: 6 }] },
  { name: "全角文字 Ｒ は不正", input: "Ｒ", ok: false, errors: [{ char: "Ｒ", line: 1, column: 1 }] },
  // 変更理由: Q74/Q75 確定。旧テスト(未確定仕様として不正扱い)を、半角空白・通常のアポストロフィ相当で受理する期待値へ変更。
  { name: "全角空白は半角空白として扱う(Q74)", input: "R\u3000U", ok: true, count: 2, playback: "R U" },
  { name: "曲線アポストロフィ ’ は ' として扱う(Q75)", input: "R\u2019 U\u2019", ok: true, count: 2, playback: "R' U'" },
  { name: "全角空白・曲線アポストロフィ混在(Q74/Q75)", input: "R\u2019\u3000U\u3000\u3000F2", ok: true, count: 3, playback: "R' U F2" },
  { name: "全角空白のみの入力は空(Q74)", input: "\u3000\u3000", ok: true, count: 0, playback: "" },
  { name: "正規化後も不正位置がずれない(全角空白の後)", input: "R\u3000Q", ok: false, errors: [{ char: "Q", line: 1, column: 3 }] },
  { name: "正規化後も不正位置がずれない(曲線アポストロフィの後)", input: "R\u2019 Q", ok: false, errors: [{ char: "Q", line: 1, column: 4 }] },
  { name: "曲線アポストロフィも修飾子規則に従う(R2\u2019は不正)", input: "R2\u2019", ok: false, errors: [{ char: "\u2019", line: 1, column: 3 }] },
  { name: "先頭の曲線アポストロフィは不正", input: "\u2019R", ok: false, errors: [{ char: "\u2019", line: 1, column: 1 }] },
  { name: "2行目の不正記号の位置", input: "R U\nR Q", ok: false, errors: [{ char: "Q", line: 2, column: 3 }] },
];

export const SEQUENCE_CASES = [
  { name: "R U R' U'", text: "R U R' U'" },
  { name: "改行付き(F R U R' U' F')", text: "F R U R'\nU' F'" },
  { name: "全種混在", text: "r U R' U' M' x y z2 D2 l' B S E'" },
  { name: "空白なし全種混在", text: "rUR'U'M'xyz2D2l'BSE'" },
];

export async function createVerifier({ player, puzzleObject, kpuzzle, setupAlg }) {
  const initialPattern = kpuzzle.defaultPattern().applyAlg(setupAlg);

  const snapshot = () => {
    puzzleObject.updateMatrixWorld(true);
    const positions = [];
    puzzleObject.traverse((node) => {
      if (node.isMesh && node.matrixWorld) {
        const e = node.matrixWorld.elements;
        positions.push([e[12], e[13], e[14]]);
      }
    });
    return positions;
  };

  async function renderAlg(algText) {
    player.pause();
    player.alg = algText;
    player.jumpToStart();
    await settle();
    const start = snapshot();
    player.jumpToEnd();
    await settle();
    const end = snapshot();
    return { start, end };
  }

  const initial = (await renderAlg("")).start;

  const patternAfter = (algText) => initialPattern.applyAlg(algText);
  const returnsToInitial = (algText) => patternAfter(algText).isIdentical(initialPattern);

  function cubingAccepts(text) {
    try {
      initialPattern.applyAlg(new Alg(text));
      return true;
    } catch {
      return false;
    }
  }

  async function checkMove(symbol, modifier) {
    const text = `${symbol}${modifier}`;
    const { start, end } = await renderAlg(text);
    const startsFromInitial = samePositions(start, initial);
    const expected = applyMoves(start, [{ symbol, modifier }]);
    const matchesExpected = samePositions(end, expected);
    const matchesOpposite =
      modifier === "2" ? null : samePositions(end, applyMoves(start, [{ symbol, modifier: oppositeModifier(modifier) }]));

    const movedBands = [];
    let movedCount = 0;
    start.forEach((point, i) => {
      if (distance(point, end[i]) > TOLERANCE) {
        movedCount += 1;
        const band = bandOf(depthOf(symbol, point));
        if (!movedBands.includes(band)) {
          movedBands.push(band);
        }
      }
    });
    const bandsOk = sameSet(movedBands, expectedBands(symbol));
    const pattern = patternAfter(text);
    const accepted = cubingAccepts(text) && new Alg(text).toString() === text;
    const patternChanged = !pattern.isIdentical(initialPattern);

    return {
      text,
      accepted,
      startsFromInitial,
      movedCount,
      movedBands,
      expectedBands: expectedBands(symbol),
      bandsOk,
      matchesExpected,
      matchesOpposite,
      layers: specOf(symbol).layers,
      pass:
        accepted &&
        startsFromInitial &&
        patternChanged &&
        bandsOk &&
        matchesExpected &&
        matchesOpposite !== true,
    };
  }

  async function checkReturn(symbol) {
    const sequences = [
      { kind: "通常回転4回", alg: `${symbol} ${symbol} ${symbol} ${symbol}` },
      { kind: "通常+逆回転", alg: `${symbol} ${symbol}'` },
      { kind: "180度2回", alg: `${symbol}2 ${symbol}2` },
    ];
    const results = [];
    for (const sequence of sequences) {
      const { end } = await renderAlg(sequence.alg);
      const patternReturns = returnsToInitial(sequence.alg);
      const sceneReturns = samePositions(end, initial);
      results.push({ ...sequence, patternReturns, sceneReturns, pass: patternReturns && sceneReturns });
    }
    return { symbol, results, pass: results.every((item) => item.pass) };
  }

  function checkLowercaseEquivalence() {
    const pairs = { r: ["R", "M"], l: ["L", "M"], u: ["U", "E"], d: ["D", "E"], f: ["F", "S"], b: ["B", "S"] };
    // 標準記法: r=R M', l=L M, u=U E', d=D E, f=F S, b=B S'。Mの向きはL、EはD、SはFに一致。
    const slicePower = { r: -1, l: 1, u: -1, d: 1, f: 1, b: -1 };
    const results = [];

    for (const [lower, [outer, slice]] of Object.entries(pairs)) {
      for (const modifier of MODIFIERS) {
        const sliceModifier = slicePower[lower] === 1 ? modifier : oppositeModifier(modifier);
        const expressed = `${outer}${modifier} ${slice}${sliceModifier}`;
        const text = `${lower}${modifier}`;
        const identical = patternAfter(text).isIdentical(patternAfter(expressed));
        results.push({ text, expressed, pass: identical });
      }
    }
    return results;
  }

  async function checkSequence({ name, text }) {
    const parsed = parseCommand(text);
    if (!parsed.ok) {
      return { name, text, pass: false, detail: "解析に失敗しました" };
    }
    const { start, end } = await renderAlg(parsed.playbackAlg);
    const expected = applyMoves(start, parsed.moves);
    const sceneMatches = samePositions(end, expected);

    let stepwise = initialPattern;
    for (const move of parsed.moves) {
      stepwise = stepwise.applyMove(move.playback);
    }
    const patternMatches = stepwise.isIdentical(patternAfter(parsed.playbackAlg));
    const changed = !samePositions(start, end);

    return {
      name,
      text,
      moveCount: parsed.moveCount,
      playbackAlg: parsed.playbackAlg,
      sceneMatches,
      patternMatches,
      pass: sceneMatches && patternMatches && changed,
    };
  }

  function checkParse(testCase) {
    const result = parseCommand(testCase.input);
    const originalKept = result.original === testCase.input;
    let pass = originalKept && result.ok === testCase.ok;
    let detail = "";

    if (testCase.ok) {
      pass = pass && result.moveCount === testCase.count && result.playbackAlg === testCase.playback;
      detail = `${result.moveCount}手 → ${result.playbackAlg || "(空)"}`;
      if (pass && result.moveCount > 0) {
        pass = cubingAccepts(result.playbackAlg);
        detail += pass ? "" : " (cubing.jsが拒否)";
      }
    } else {
      const found = result.errors.map((error) => ({ char: error.char, line: error.line, column: error.column }));
      pass = pass && JSON.stringify(found) === JSON.stringify(testCase.errors);
      detail = result.errors.map((error) => `「${error.char}」${error.line}行${error.column}列`).join("、");
    }

    return {
      name: testCase.name,
      input: testCase.input,
      expectedOk: testCase.ok,
      cubingAlone: cubingAccepts(testCase.input) ? "受理" : "拒否",
      detail,
      pass,
    };
  }

  async function checkControls() {
    // 検証ロジック自体が誤りを検出できることの確認（期待どおり「失敗」になれば合格）。
    const { start, end } = await renderAlg("U");
    const sameAsU = samePositions(end, applyMoves(start, [{ symbol: "U", modifier: "" }]));
    const differentFromUPrime = !samePositions(end, applyMoves(start, [{ symbol: "U", modifier: "'" }]));
    const differentFromD = !samePositions(end, applyMoves(start, [{ symbol: "D", modifier: "" }]));
    const rr = await renderAlg("R R R");
    const threeIsNotReturn = !samePositions(rr.end, initial) && !returnsToInitial("R R R");
    const rWide = await renderAlg("r");
    const wideDiffersFromR = !samePositions(rWide.end, applyMoves(rWide.start, [{ symbol: "R", modifier: "" }]));

    return [
      { name: "UはU期待値と一致する", pass: sameAsU },
      { name: "UはU'期待値と一致しない(方向の識別)", pass: differentFromUPrime },
      { name: "UはD期待値と一致しない(面の識別)", pass: differentFromD },
      { name: "R R Rは元の状態に戻らない", pass: threeIsNotReturn },
      { name: "rはR1層の期待値と一致しない(層数の識別)", pass: wideDiffersFromR },
    ];
  }

  return {
    initial,
    checkMove,
    checkReturn,
    checkLowercaseEquivalence,
    checkSequence,
    checkParse,
    checkControls,
    renderAlg,
    cubingAccepts,
  };
}
