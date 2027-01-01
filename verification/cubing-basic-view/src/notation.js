// 仕様で定めた回転記号と修飾子。cubing.js の文法はより広いため（R3, Rw, 括弧, コメント等も受理）、
// 受理可否は必ずこの文法で先に判定する。
export const SYMBOL_GROUPS = [
  { id: "face", label: "基本回転", symbols: ["R", "L", "F", "U", "D", "B"] },
  { id: "wide", label: "2層同時回転", symbols: ["r", "l", "f", "u", "d", "b"] },
  { id: "slice", label: "中間層回転", symbols: ["M", "E", "S"] },
  { id: "rotation", label: "全体回転", symbols: ["x", "y", "z"] },
];

export const MODIFIERS = ["", "'", "2", "2'"];

const SYMBOLS = new Set(SYMBOL_GROUPS.flatMap((group) => group.symbols));
const WHITESPACE = new Set([" ", "\t", "\r", "\n"]);

// 解析用の正規化（1文字→1文字。文字数・位置を変えない）。
export const normalizeInput = (original) => original.replaceAll("\u3000", " ").replaceAll("\u2019", "'");

// 再生用データへの変換点。現状 cubing.js が全18記号をそのまま受理するため変換は恒等。
// 変換が必要になった場合もここだけを変更し、元の入力文字列には触れない。
export function toPlaybackText(symbol, modifier) {
  return `${symbol}${modifier}`;
}

function describeInvalid(char) {
  if (char === "'" || (char >= "0" && char <= "9")) {
    return "修飾子の位置または種類が不正です（'・2・2' のいずれかを回転記号の直後に指定できます）";
  }
  return "未対応の記号です";
}

export function parseCommand(original) {
  // Q74/Q75: 全角空白(U+3000)は半角空白、曲線アポストロフィ(U+2019)は ' として扱う。
  // どちらも1文字→1文字の置換なので、位置(index/line/column)は元の入力文字列とずれない。
  // 元の入力文字列は変更せず、解析にだけ正規化した文字列を使う。
  const text = normalizeInput(original);
  const moves = [];
  const errors = [];
  let line = 1;
  let lineStart = 0;
  let index = 0;

  const position = (at) => ({ index: at, line, column: at - lineStart + 1 });

  while (index < original.length) {
    const char = String.fromCodePoint(text.codePointAt(index));

    if (char === "\n") {
      line += 1;
      lineStart = index + 1;
      index += 1;
      continue;
    }

    if (WHITESPACE.has(char)) {
      index += 1;
      continue;
    }

    if (SYMBOLS.has(char)) {
      const next = text[index + 1];
      const afterNext = text[index + 2];
      const alias = next === "'" && afterNext === "2";
      const modifierLength = (next === "2" && afterNext === "'") || alias ? 2
        : next === "'" || next === "2" ? 1
          : 0;
      const modifier = modifierLength === 2 ? "2'" : modifierLength === 1 ? next : "";
      const end = index + 1 + modifierLength;
      moves.push({
        symbol: char,
        modifier,
        text: original.slice(index, end),
        alias,
        playback: toPlaybackText(char, modifier),
        ...position(index),
      });
      index = end;
      continue;
    }

    errors.push({ char: original.slice(index, index + char.length), message: describeInvalid(char), ...position(index) });
    index += char.length;
  }

  return {
    original,
    normalized: text,
    ok: errors.length === 0,
    moves,
    errors,
    moveCount: moves.length,
    playbackAlg: moves.map((move) => move.playback).join(" "),
  };
}

export function canonicalizeCommandAliases(original) {
  const aliases = parseCommand(original).moves.filter((move) => move.alias);
  if (aliases.length === 0) return original;
  const parts = [];
  let cursor = 0;
  for (const move of aliases) {
    parts.push(original.slice(cursor, move.index), `${move.symbol}${move.modifier}`);
    cursor = move.index + move.text.length;
  }
  parts.push(original.slice(cursor));
  return parts.join("");
}
