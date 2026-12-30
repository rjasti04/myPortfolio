import { expect, it } from "vitest";
import { checkFile } from "../../scripts/check-boundaries.mjs";

const PAGE = "apps/shelf/src/apps/ucl/UclPage.tsx";
const ENGINE = "apps/shelf/src/engines/bracket/ucl.ts";
const GAME = "apps/shelf/src/games/loop.ts";

it.each([
  ["a page", PAGE, 'import { useState } from "react"; import { play } from "@/engines/bracket/bracket.ts";'],
  ["an engine", ENGINE, 'import { play } from "./bracket.ts"; import { parse } from "@/engines/json/parse.ts";'],
  ["a game", GAME, 'import type { Host } from "./types.ts";'],
  ["a build script", "apps/shelf/scripts/x.mjs", 'import { gzipSync } from "node:zlib"; import "typescript";'],
])("lets %s import what it may", (_, file, code) => {
  expect(checkFile(file, code)).toEqual([]);
});

it.each([
  ["a page another app", PAGE, 'import { api } from "../../../../quant/src/lib/api";'],
  ["a page the live site's modules", PAGE, 'import "@/../../../frontend/js/chat.js";'],
  ["a page a package that is not React", PAGE, 'import confetti from "canvas-confetti";'],
  ["a page something it works out while running", PAGE, "await import(name);"],
  ["an engine React", ENGINE, 'import { useState } from "react";'],
  ["an engine the shell", ENGINE, 'import { Icon } from "@/shell/Icon.tsx";'],
  ["an engine a game", ENGINE, 'import "@/games/loop.ts";'],
  ["a game React", GAME, 'import { useState } from "react";'],
  ["a game the shell", GAME, 'import { Icon } from "@/shell/Icon.tsx";'],
  ["a game a page", GAME, 'import "../apps/arcade/state.ts";'],
])("refuses to let %s", (_, file, code) => {
  expect(checkFile(file, code)).toEqual([expect.stringContaining(file)]);
});
