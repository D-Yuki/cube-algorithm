// 標準的なキューブ記法の独立した期待値モデル（cubing.js の実装には依存しない）。
// 座標系: x=右(R), y=上(U), z=手前(F)。キューブは原点中心で一辺は約1、1層の幅は約1/3。
// 面回転の時計回りは「その面を外から見て時計回り」＝外向き軸まわりの -90 度（右ねじ）。
const THRESHOLD = 0.17;

const SPECS = {
  R: { axis: [1, 0, 0], layers: "outer" },
  L: { axis: [-1, 0, 0], layers: "outer" },
  U: { axis: [0, 1, 0], layers: "outer" },
  D: { axis: [0, -1, 0], layers: "outer" },
  F: { axis: [0, 0, 1], layers: "outer" },
  B: { axis: [0, 0, -1], layers: "outer" },
  r: { axis: [1, 0, 0], layers: "wide" },
  l: { axis: [-1, 0, 0], layers: "wide" },
  u: { axis: [0, 1, 0], layers: "wide" },
  d: { axis: [0, -1, 0], layers: "wide" },
  f: { axis: [0, 0, 1], layers: "wide" },
  b: { axis: [0, 0, -1], layers: "wide" },
  // M は L、E は D、S は F と同じ向き。
  M: { axis: [-1, 0, 0], layers: "middle" },
  E: { axis: [0, -1, 0], layers: "middle" },
  S: { axis: [0, 0, 1], layers: "middle" },
  // x は R、y は U、z は F と同じ向きの全体回転。
  x: { axis: [1, 0, 0], layers: "all" },
  y: { axis: [0, 1, 0], layers: "all" },
  z: { axis: [0, 0, 1], layers: "all" },
};

export const LAYER_DESCRIPTIONS = {
  outer: "外側1層",
  wide: "外側+中間の2層",
  middle: "中間1層",
  all: "全3層",
};

const EXPECTED_BANDS = {
  outer: ["outer"],
  wide: ["outer", "middle"],
  middle: ["middle"],
  all: ["outer", "middle", "inner"],
};

export function specOf(symbol) {
  return SPECS[symbol];
}

export function expectedBands(symbol) {
  return EXPECTED_BANDS[SPECS[symbol].layers];
}

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

export function depthOf(symbol, point) {
  return dot(SPECS[symbol].axis, point);
}

export function bandOf(depth) {
  if (depth > THRESHOLD) {
    return "outer";
  }
  if (depth < -THRESHOLD) {
    return "inner";
  }
  return "middle";
}

function inLayer(layers, depth) {
  switch (layers) {
    case "outer":
      return depth > THRESHOLD;
    case "wide":
      return depth > -THRESHOLD;
    case "middle":
      return Math.abs(depth) <= THRESHOLD;
    default:
      return true;
  }
}

function rotate(point, axis, modifier) {
  const along = dot(axis, point);
  const side = cross(axis, point);

  return point.map((value, i) => {
    if (modifier === "") {
      return -side[i] + axis[i] * along;
    }
    if (modifier === "'") {
      return side[i] + axis[i] * along;
    }
    return -value + 2 * axis[i] * along;
  });
}

export function applyMove(positions, { symbol, modifier }) {
  const { axis, layers } = SPECS[symbol];
  return positions.map((point) => (inLayer(layers, dot(axis, point)) ? rotate(point, axis, modifier) : point));
}

export function applyMoves(positions, moves) {
  return moves.reduce((current, move) => applyMove(current, move), positions);
}
