import { readFileSync, writeFileSync } from "node:fs";

// 直近に出した用語を覚えておき、プロンプトで「これは避けて」と渡して重複を防ぐ。
// 1日4語なので120件で約1か月分
const MAX_ENTRIES = 120;
const PATH = new URL("../data/term-seen.json", import.meta.url);

export function loadAskedTerms() {
  try {
    return JSON.parse(readFileSync(PATH, "utf-8"));
  } catch {
    return [];
  }
}

export function addAskedTerms(terms) {
  const merged = [...loadAskedTerms(), ...terms];
  writeFileSync(PATH, JSON.stringify(merged.slice(-MAX_ENTRIES), null, 2) + "\n");
}
