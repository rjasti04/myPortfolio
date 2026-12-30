/**
 * Tetris: a 10x20 well, the seven-bag randomiser, and SRS rotation with wall kicks.
 *
 * Rotating about a matrix's centre fails against a wall or a stack, and the
 * piece just refuses to turn. SRS tries five offsets in order and takes the
 * first that fits, which is what makes wall slides and T-spins possible.
 * `rotateMatrix`, `collides`, `kickedRotation` and `clearLines` are pure and tested.
 */
import { FONT, fitCanvas, roundRect, type Box } from "./canvas.ts";
import { bindSwipe } from "./input.ts";
import type { Game, Host } from "./types.ts";

export const meta = {
  id: "tetris",
  name: "Tetris",
  tagline: "Seven-bag randomiser, wall kicks, and gravity that keeps its promises.",
  controls: "Arrows or swipe to move · Up or tap to rotate · Space or swipe down to drop",
  rules:
    "Lines score, and clearing several at once scores far more than clearing them one by one. The run ends when a new piece has nowhere to spawn.",
} as const;

export const COLUMNS = 10;
export const ROWS = 20;

export type PieceType = "I" | "O" | "T" | "J" | "L" | "S" | "Z";
export type Matrix = number[][];
export type Board = (PieceType | null)[][];

/**
 * Spawn orientations. The boxes are part of SRS, not decoration: I is 4x4, O
 * 2x2 and the rest 3x3, and the kick tables mean nothing for another box.
 */
export const SHAPES: Record<PieceType, Matrix> = {
  I: [
    [0, 0, 0, 0],
    [1, 1, 1, 1],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
  ],
  O: [
    [1, 1],
    [1, 1],
  ],
  T: [
    [0, 1, 0],
    [1, 1, 1],
    [0, 0, 0],
  ],
  J: [
    [1, 0, 0],
    [1, 1, 1],
    [0, 0, 0],
  ],
  L: [
    [0, 0, 1],
    [1, 1, 1],
    [0, 0, 0],
  ],
  S: [
    [0, 1, 1],
    [1, 1, 0],
    [0, 0, 0],
  ],
  Z: [
    [1, 1, 0],
    [0, 1, 1],
    [0, 0, 0],
  ],
};

const COLOURS: Record<PieceType, string> = {
  I: "#2fd6c4",
  O: "#ffc933",
  T: "#b06cf0",
  J: "#56cbf5",
  L: "#ff8a3d",
  S: "#a5d94a",
  Z: "#ff5f9c",
};

type Kicks = Record<string, [number, number][]>;

/**
 * SRS kick offsets in the standard's own coordinates, where +y is up. The board
 * counts rows downwards, so `kickedRotation` subtracts y: the published numbers
 * stay as published, which makes them easy to check.
 */
const KICKS_JLSTZ: Kicks = {
  "0>1": [
    [0, 0],
    [-1, 0],
    [-1, 1],
    [0, -2],
    [-1, -2],
  ],
  "1>0": [
    [0, 0],
    [1, 0],
    [1, -1],
    [0, 2],
    [1, 2],
  ],
  "1>2": [
    [0, 0],
    [1, 0],
    [1, -1],
    [0, 2],
    [1, 2],
  ],
  "2>1": [
    [0, 0],
    [-1, 0],
    [-1, 1],
    [0, -2],
    [-1, -2],
  ],
  "2>3": [
    [0, 0],
    [1, 0],
    [1, 1],
    [0, -2],
    [1, -2],
  ],
  "3>2": [
    [0, 0],
    [-1, 0],
    [-1, -1],
    [0, 2],
    [-1, 2],
  ],
  "3>0": [
    [0, 0],
    [-1, 0],
    [-1, -1],
    [0, 2],
    [-1, 2],
  ],
  "0>3": [
    [0, 0],
    [1, 0],
    [1, 1],
    [0, -2],
    [1, -2],
  ],
};

const KICKS_I: Kicks = {
  "0>1": [
    [0, 0],
    [-2, 0],
    [1, 0],
    [-2, -1],
    [1, 2],
  ],
  "1>0": [
    [0, 0],
    [2, 0],
    [-1, 0],
    [2, 1],
    [-1, -2],
  ],
  "1>2": [
    [0, 0],
    [-1, 0],
    [2, 0],
    [-1, 2],
    [2, -1],
  ],
  "2>1": [
    [0, 0],
    [1, 0],
    [-2, 0],
    [1, -2],
    [-2, 1],
  ],
  "2>3": [
    [0, 0],
    [2, 0],
    [-1, 0],
    [2, 1],
    [-1, -2],
  ],
  "3>2": [
    [0, 0],
    [-2, 0],
    [1, 0],
    [-2, -1],
    [1, 2],
  ],
  "3>0": [
    [0, 0],
    [1, 0],
    [-2, 0],
    [1, -2],
    [-2, 1],
  ],
  "0>3": [
    [0, 0],
    [-1, 0],
    [2, 0],
    [-1, 2],
    [2, -1],
  ],
};

/** Points for lines cleared at once, times the level. */
export const LINE_SCORES = [0, 100, 300, 500, 800];

export const emptyBoard = (): Board => Array.from({ length: ROWS }, () => Array.from({ length: COLUMNS }, () => null));

/** A quarter turn clockwise (1) or anticlockwise (-1). */
export function rotateMatrix(matrix: Matrix, dir: 1 | -1 = 1): Matrix {
  const size = matrix.length;
  return Array.from({ length: size }, (_, row) =>
    Array.from({ length: size }, (_, col) =>
      dir === 1 ? matrix[size - 1 - col]![row]! : matrix[col]![size - 1 - row]!,
    ),
  );
}

/** True when the shape at (x, y) leaves the well or overlaps a locked cell. Above the top is allowed. */
export function collides(board: Board, shape: Matrix, x: number, y: number): boolean {
  for (let row = 0; row < shape.length; row += 1) {
    for (let col = 0; col < shape[row]!.length; col += 1) {
      if (!shape[row]![col]) continue;
      const boardX = x + col;
      const boardY = y + row;
      if (boardX < 0 || boardX >= COLUMNS || boardY >= ROWS) return true;
      if (boardY >= 0 && board[boardY]![boardX]) return true;
    }
  }
  return false;
}

export interface Piece {
  type: PieceType;
  shape: Matrix;
  rotation: number;
  x: number;
  y: number;
}

/** Rotates with wall kicks, or returns null when all five offsets collide. */
export function kickedRotation(board: Board, piece: Piece, dir: 1 | -1) {
  const from = piece.rotation;
  const to = (from + (dir === 1 ? 1 : 3)) % 4;
  const shape = rotateMatrix(piece.shape, dir);
  if (piece.type === "O") return { shape, rotation: to, x: piece.x, y: piece.y };
  const table = piece.type === "I" ? KICKS_I : KICKS_JLSTZ;
  for (const [offsetX, offsetY] of table[`${from}>${to}`]!) {
    const x = piece.x + offsetX;
    const y = piece.y - offsetY;
    if (!collides(board, shape, x, y)) return { shape, rotation: to, x, y };
  }
  return null;
}

/** Takes away full rows: the board that is left, and how many went. */
export function clearLines(board: Board): { board: Board; cleared: number } {
  const kept = board.filter((row) => row.some((cell) => !cell));
  const cleared = board.length - kept.length;
  const fresh = Array.from({ length: cleared }, () => Array.from({ length: COLUMNS }, (): PieceType | null => null));
  return { board: [...fresh, ...kept], cleared };
}

/**
 * The seven-bag: every order of the seven pieces is dealt before any comes
 * again. Picking each at random gives droughts long enough to feel like cheating.
 */
export function createBag(random: () => number = Math.random): () => PieceType {
  let bag: PieceType[] = [];
  return () => {
    if (!bag.length) {
      bag = Object.keys(SHAPES) as PieceType[];
      for (let i = bag.length - 1; i > 0; i -= 1) {
        const j = Math.floor(random() * (i + 1));
        [bag[i], bag[j]] = [bag[j]!, bag[i]!];
      }
    }
    return bag.pop()!;
  };
}

/** Seconds per row at a level. It flattens out rather than reaching zero. */
export const gravityFor = (level: number) => Math.max(0.05, 0.8 - (level - 1) * 0.07);

export interface State {
  board: Board;
  piece: Piece | null;
  queued: PieceType;
  isFinished: boolean;
  flashRows: number[];
  flashTimer: number;
}

function drawCell(context: CanvasRenderingContext2D, x: number, y: number, size: number, type: PieceType, alpha = 1) {
  context.globalAlpha = alpha;
  roundRect(context, x + 1, y + 1, size - 2, size - 2, size * 0.22, COLOURS[type]);
  // A lighter top edge is all the depth there is room for.
  roundRect(
    context,
    x + size * 0.16,
    y + size * 0.14,
    size * 0.68,
    Math.max(1, size * 0.16),
    size * 0.08,
    "rgba(255, 255, 255, 0.34)",
  );
  context.globalAlpha = 1;
}

function drawNext(context: CanvasRenderingContext2D, type: PieceType, x: number, y: number, size: number) {
  roundRect(context, x, y, size, size, size * 0.12, "#17110f");
  context.strokeStyle = "#57473f";
  context.lineWidth = 2;
  context.beginPath();
  context.roundRect(x + 1, y + 1, size - 2, size - 2, size * 0.12);
  context.stroke();
  const cells: [number, number][] = [];
  SHAPES[type].forEach((row, r) => row.forEach((filled, c) => filled && cells.push([c, r])));
  const columns = cells.map(([c]) => c);
  const rows = cells.map(([, r]) => r);
  const minX = Math.min(...columns);
  const minY = Math.min(...rows);
  const across = Math.max(...columns) - minX + 1;
  const down = Math.max(...rows) - minY + 1;
  const cell = Math.min((size * 0.8) / across, (size * 0.8) / down, size / 4.5);
  for (const [c, r] of cells) {
    drawCell(
      context,
      x + (size - across * cell) / 2 + (c - minX) * cell,
      y + (size - down * cell) / 2 + (r - minY) * cell,
      cell,
      type,
    );
  }
}

export function draw(context: CanvasRenderingContext2D, box: Box, state: State): void {
  const { width, height } = box;
  // Room beside the well for the next piece, when the screen is wide enough to give it.
  const cell = Math.min(height / ROWS, (width * 0.8) / (COLUMNS + 3.4));
  const wellWidth = cell * COLUMNS;
  const originX = (width - wellWidth) / 2;
  const originY = (height - cell * ROWS) / 2;

  context.fillStyle = "#2a201d";
  context.fillRect(0, 0, width, height);
  // Darker than what is round it: the well reads as a hole in the cabinet.
  roundRect(context, originX, originY, wellWidth, cell * ROWS, cell * 0.4, "#17110f");

  context.strokeStyle = "rgba(255, 255, 255, 0.07)";
  context.lineWidth = 1;
  for (let c = 1; c < COLUMNS; c += 1) {
    context.beginPath();
    context.moveTo(originX + c * cell, originY);
    context.lineTo(originX + c * cell, originY + cell * ROWS);
    context.stroke();
  }
  for (let r = 1; r < ROWS; r += 1) {
    context.beginPath();
    context.moveTo(originX, originY + r * cell);
    context.lineTo(originX + wellWidth, originY + r * cell);
    context.stroke();
  }

  state.board.forEach((row, y) =>
    row.forEach((type, x) => {
      if (type) drawCell(context, originX + x * cell, originY + y * cell, cell, type);
    }),
  );

  if (state.flashTimer > 0) {
    context.fillStyle = `rgba(255, 249, 235, ${(state.flashTimer / 0.18) * 0.72})`;
    for (const y of state.flashRows) context.fillRect(originX, originY + y * cell, wellWidth, cell);
  }

  const { piece } = state;
  if (piece && !state.isFinished) {
    // The ghost: where a hard drop lands. Without it, stacking at speed is guesswork.
    let ghostY = piece.y;
    while (!collides(state.board, piece.shape, piece.x, ghostY + 1)) ghostY += 1;
    for (const [atY, alpha] of [
      [ghostY, 0.18],
      [piece.y, 1],
    ] as const) {
      piece.shape.forEach((row, r) =>
        row.forEach((filled, c) => {
          const y = atY + r;
          if (filled && y >= 0)
            drawCell(context, originX + (piece.x + c) * cell, originY + y * cell, cell, piece.type, alpha);
        }),
      );
    }
  }

  const side = Math.min(cell * 3, (width - originX - wellWidth) * 0.8);
  if (side >= 24) {
    const x = originX + wellWidth + (width - originX - wellWidth - side) / 2;
    const top = originY + cell * 1.2;
    context.fillStyle = "rgba(255, 246, 236, 0.75)";
    context.font = `600 ${Math.max(10, Math.round(side / 4))}px ${FONT}`;
    context.textAlign = "center";
    context.textBaseline = "bottom";
    context.fillText("Next", x + side / 2, top - 4);
    drawNext(context, state.queued, x, top, side);
  }
}

/** The cartridge's still: a stack some way up, a T on its way down. */
function scene(): State {
  const board = emptyBoard();
  const rows: string[] = ["I.....OO..", "III.SS.OO.", "ZZ.SSLLL.I", ".ZZOOL.TTI", "LLLOOTTT.I", "LIIII.TII."];
  rows.forEach((row, r) =>
    [...row].forEach((type, c) => {
      board[ROWS - rows.length + r]![c] = type === "." ? null : (type as PieceType);
    }),
  );
  return {
    board,
    piece: { type: "T", shape: SHAPES.T, rotation: 0, x: 3, y: 5 },
    queued: "S",
    isFinished: false,
    flashRows: [],
    flashTimer: 0,
  };
}

function create(host: Host) {
  const { canvas, audio, reduceMotion } = host;
  const context = canvas.getContext("2d");
  const nextType = createBag(host.random);
  const state: State = {
    board: emptyBoard(),
    piece: null,
    queued: nextType(),
    isFinished: false,
    flashRows: [],
    flashTimer: 0,
  };
  let score = 0;
  let lines = 0;
  let level = 1;
  let fallTimer = 0;

  const showStats = () =>
    host.setStats([
      { label: "Level", value: level },
      { label: "Lines", value: lines },
    ]);

  function spawnPiece() {
    const type = state.queued;
    state.queued = nextType();
    const shape = SHAPES[type];
    // One row above the top, so a flat piece is seen coming in.
    state.piece = { type, shape, rotation: 0, x: Math.floor((COLUMNS - shape.length) / 2), y: -1 };
    if (collides(state.board, shape, state.piece.x, state.piece.y)) {
      state.isFinished = true;
      audio.gameOver();
      host.gameOver(score);
    }
  }

  function lockPiece(piece: Piece) {
    piece.shape.forEach((row, r) =>
      row.forEach((filled, c) => {
        const y = piece.y + r;
        if (filled && y >= 0) state.board[y]![piece.x + c] = piece.type;
      }),
    );
    const full = state.board.flatMap((row, y) => (row.every(Boolean) ? [y] : []));
    const result = clearLines(state.board);
    state.board = result.board;
    if (result.cleared) {
      lines += result.cleared;
      score += LINE_SCORES[result.cleared]! * level;
      level = Math.floor(lines / 10) + 1;
      showStats();
      state.flashRows = reduceMotion ? [] : full;
      state.flashTimer = 0.18;
      if (result.cleared === 4) audio.fanfare();
      else audio.blip(result.cleared * 3);
      host.setScore(score);
    } else {
      audio.blip(-6);
    }
    spawnPiece();
  }

  const live = () => (state.isFinished ? null : state.piece);

  function shift(dx: number) {
    const piece = live();
    if (piece && !collides(state.board, piece.shape, piece.x + dx, piece.y)) piece.x += dx;
  }

  function rotate(dir: 1 | -1) {
    const piece = live();
    if (!piece) return;
    const kicked = kickedRotation(state.board, piece, dir);
    if (!kicked) return;
    Object.assign(piece, kicked);
    audio.blip(2);
  }

  /** One row down. False when the piece has landed. */
  function stepDown(piece: Piece): boolean {
    if (collides(state.board, piece.shape, piece.x, piece.y + 1)) {
      lockPiece(piece);
      return false;
    }
    piece.y += 1;
    return true;
  }

  function softDrop() {
    const piece = live();
    if (!piece) return;
    if (stepDown(piece)) {
      score += 1;
      host.setScore(score);
    }
    fallTimer = 0;
  }

  function hardDrop() {
    const piece = live();
    if (!piece) return;
    let distance = 0;
    while (!collides(state.board, piece.shape, piece.x, piece.y + 1)) {
      piece.y += 1;
      distance += 1;
    }
    score += distance * 2;
    host.setScore(score);
    lockPiece(piece);
    fallTimer = 0;
  }

  const actions: Record<string, () => void> = {
    left: () => shift(-1),
    right: () => shift(1),
    down: softDrop,
    rotate: () => rotate(1),
    back: () => rotate(-1),
    drop: hardDrop,
  };

  const release = bindSwipe(canvas, host.isBlocked, {
    onTap: () => rotate(1),
    onSwipe: (direction) => {
      if (direction === "left") shift(-1);
      else if (direction === "right") shift(1);
      else if (direction === "down") hardDrop();
      else rotate(1);
    },
  });

  spawnPiece();
  showStats();

  return {
    update(dt: number) {
      if (state.isFinished) return;
      if (state.flashTimer > 0) state.flashTimer = Math.max(0, state.flashTimer - dt);
      fallTimer += dt;
      if (fallTimer >= gravityFor(level) && state.piece) {
        fallTimer = 0;
        stepDown(state.piece);
      }
    },
    render() {
      if (context) draw(context, fitCanvas(canvas, context), state);
    },
    press(control: string) {
      actions[control]?.();
    },
    release() {},
    snapshot: (): State => ({ ...structuredClone(state), flashTimer: 0 }),
    destroy: release,
  };
}

export const tetris: Game = {
  meta,
  controls: [
    { id: "rotate", label: "Rotate", place: "up", mode: "repeat" },
    { id: "left", label: "Move left", place: "left", mode: "repeat" },
    { id: "right", label: "Move right", place: "right", mode: "repeat" },
    { id: "down", label: "Soft drop", place: "down", mode: "repeat" },
    { id: "drop", label: "Drop", place: "action", mode: "press" },
  ],
  keys: {
    ArrowLeft: "left",
    ArrowRight: "right",
    ArrowDown: "down",
    ArrowUp: "rotate",
    a: "left",
    d: "right",
    s: "down",
    w: "rotate",
    z: "back",
    x: "rotate",
    " ": "drop",
  },
  once: [" "],
  waits: false,
  hint: null,
  create,
  picture: (context, width, height, snapshot) =>
    draw(context, { width, height }, (snapshot as State | null) ?? scene()),
};
