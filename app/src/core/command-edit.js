import { normalizeInput, parseCommand, SYMBOL_GROUPS } from "./notation.js";

const SYMBOLS = new Set(SYMBOL_GROUPS.flatMap((group) => group.symbols));

const clamp = (value, length) => Math.max(0, Math.min(length, Number.isInteger(value) ? value : length));

export function insertSymbolAtSelection(command, symbol, selectionStart = command.length, selectionEnd = selectionStart) {
  if (!SYMBOLS.has(symbol)) {
    return { value: command, selectionStart, selectionEnd };
  }

  let start = clamp(selectionStart, command.length);
  let end = clamp(selectionEnd, command.length);
  if (start > end) [start, end] = [end, start];

  const { moves } = parseCommand(command);
  if (start === end) {
    const move = moves.find((item) => item.index < start && start < item.index + item.text.length);
    if (move) start = end = move.index + move.text.length;
  } else {
    for (const move of moves) {
      const moveEnd = move.index + move.text.length;
      if (start < moveEnd && end > move.index) {
        start = Math.min(start, move.index);
        end = Math.max(end, moveEnd);
      }
    }
  }

  const before = command.slice(0, start);
  const after = command.slice(end);
  const leftSeparator = before !== "" && !/\s$/.test(before) ? " " : "";
  const rightSeparator = after !== "" && !/^\s/.test(after) ? " " : "";
  const value = `${before}${leftSeparator}${symbol}${rightSeparator}${after}`;
  const caret = before.length + leftSeparator.length + symbol.length;

  return { value, selectionStart: caret, selectionEnd: caret };
}

export function insertNewlineAtSelection(command, selectionStart = command.length, selectionEnd = selectionStart) {
  let start = clamp(selectionStart, command.length);
  let end = clamp(selectionEnd, command.length);
  if (start > end) [start, end] = [end, start];
  const originalStart = start;
  const originalEnd = end;
  if (command === "") return { value: command, selectionStart: start, selectionEnd: end };

  const { moves } = parseCommand(command);
  if (start === end) {
    const move = moves.find((item) => item.index < start && start < item.index + item.text.length);
    if (move) start = end = move.index + move.text.length;
  } else {
    for (const move of moves) {
      const moveEnd = move.index + move.text.length;
      if (start < moveEnd && end > move.index) {
        start = Math.min(start, move.index);
        end = Math.max(end, moveEnd);
      }
    }
  }

  const before = command.slice(0, start);
  const after = command.slice(end);
  if (/[\r\n]$/.test(before) || /^[\r\n]/.test(after)) {
    return { value: command, selectionStart: originalStart, selectionEnd: originalEnd };
  }

  const value = `${before}\n${after}`;
  const caret = before.length + 1;
  return { value, selectionStart: caret, selectionEnd: caret };
}

const isHorizontalWhitespace = (text) => /^[ \t]*$/.test(text);

function parseSelection(command, selectionStart, selectionEnd) {
  let start = clamp(selectionStart, command.length);
  let end = clamp(selectionEnd, command.length);
  if (start > end) [start, end] = [end, start];
  return { start, end, ...parseCommand(command) };
}

function errorOverlaps(errors, start, end) {
  return errors.some((error) => error.index < end && error.index + error.char.length > start);
}

function moveAtCaret(command, moves, errors, caret) {
  const inside = moves.find((move) => move.index < caret && caret < move.index + move.text.length);
  if (inside) return inside;

  const immediatelyBefore = [...moves].reverse().find((move) => move.index + move.text.length === caret);
  if (immediatelyBefore) return immediatelyBefore;

  const previous = [...moves].reverse().find((move) => move.index + move.text.length < caret);
  if (!previous) return null;

  const gapStart = previous.index + previous.text.length;
  const gap = normalizeInput(command.slice(gapStart, caret));
  if (!isHorizontalWhitespace(gap) || errorOverlaps(errors, gapStart, caret)) return null;
  return previous;
}

export function findEditableMove(command, selectionStart = command.length, selectionEnd = selectionStart) {
  const parsed = parseSelection(command, selectionStart, selectionEnd);
  if (parsed.start === parsed.end) return moveAtCaret(command, parsed.moves, parsed.errors, parsed.start);

  const selectedMoves = parsed.moves.filter((move) =>
    parsed.start < move.index + move.text.length && parsed.end > move.index,
  );
  if (selectedMoves.length !== 1 || errorOverlaps(parsed.errors, parsed.start, parsed.end)) return null;

  const [move] = selectedMoves;
  const before = normalizeInput(command.slice(parsed.start, move.index));
  const after = normalizeInput(command.slice(move.index + move.text.length, parsed.end));
  return isHorizontalWhitespace(before) && isHorizontalWhitespace(after) ? move : null;
}

function removeRedundantSeparator(command, start, end, hasMove) {
  let before = command.slice(0, start);
  let after = command.slice(end);
  if (!hasMove) return { before, after };

  const leftRun = before.match(/ *$/)?.[0].length ?? 0;
  const rightRun = after.match(/^ */)?.[0].length ?? 0;
  const leftLineBoundary = before.endsWith("\n") || before.endsWith("\r");
  const rightLineBoundary = after.startsWith("\n") || after.startsWith("\r");

  if (leftRun === 1 && rightRun === 1) before = before.slice(0, -1);
  else if (before === "" && rightRun === 1) after = after.slice(1);
  else if (after === "" && leftRun === 1) before = before.slice(0, -1);
  else if (leftLineBoundary && rightRun === 1) after = after.slice(1);
  else if (rightLineBoundary && leftRun === 1) before = before.slice(0, -1);

  return { before, after };
}

export function deleteAtSelection(command, selectionStart = command.length, selectionEnd = selectionStart) {
  const parsed = parseSelection(command, selectionStart, selectionEnd);
  let { start, end } = parsed;
  let hasMove = false;

  if (start === end) {
    const move = moveAtCaret(command, parsed.moves, parsed.errors, start);
    if (!move) return { value: command, selectionStart: start, selectionEnd: end };
    start = move.index;
    end = move.index + move.text.length;
    hasMove = true;
  } else {
    const selectedMoves = parsed.moves.filter((move) => start < move.index + move.text.length && end > move.index);
    hasMove = selectedMoves.length > 0;
    for (const move of selectedMoves) {
      start = Math.min(start, move.index);
      end = Math.max(end, move.index + move.text.length);
    }
  }

  const { before, after } = removeRedundantSeparator(command, start, end, hasMove);
  const value = before + after;
  const caret = before.length;
  return { value, selectionStart: caret, selectionEnd: caret };
}

export function toggleModifierAtSelection(command, modifier, selectionStart = command.length, selectionEnd = selectionStart) {
  if (modifier !== "'" && modifier !== "2") {
    const start = clamp(selectionStart, command.length);
    const end = clamp(selectionEnd, command.length);
    return { value: command, selectionStart: start, selectionEnd: end };
  }

  const move = findEditableMove(command, selectionStart, selectionEnd);
  if (!move) {
    const start = clamp(selectionStart, command.length);
    const end = clamp(selectionEnd, command.length);
    return { value: command, selectionStart: start, selectionEnd: end };
  }

  const nextModifier = modifier === "'"
    ? move.modifier === "'" ? "" : move.modifier === "2" ? "2'" : move.modifier === "2'" ? "2" : "'"
    : move.modifier === "2" ? "" : move.modifier === "'" ? "2'" : move.modifier === "2'" ? "'" : "2";
  const start = move.index + 1;
  const end = move.index + move.text.length;
  const value = command.slice(0, start) + nextModifier + command.slice(end);
  const caret = start + nextModifier.length;
  return { value, selectionStart: caret, selectionEnd: caret };
}