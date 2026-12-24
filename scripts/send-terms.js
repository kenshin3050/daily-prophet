import { mkdirSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { buildTerms, formatTermsText } from "./build-terms.js";
import { buildTermMessages } from "./format-flex.js";
import { broadcastMessages } from "./line.js";
import { decideWindow, sleepUntil } from "./schedule-window.js";
import { addAskedTerms } from "./term-store.js";
import { wasSentToday, markSentToday, todayJst } from "./last-sent-store.js";

// ビジネス用語は、朝刊と通知が混ざって分からなくなるのを避けるため専用のLINEボット（別トーク）から送る。
// 2026-12-24に基本情報クイズ（合格したため終了）を置き換えた。
// Secretsの名前は当時のまま。変更にはユーザー側での再登録が必要なので、あえて揃えていない
const TOKEN_ENV = "LINE_CHANNEL_ACCESS_TOKEN_QUIZ";

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // 専用ボットのトークンが未登録のうちは、毎朝失敗し続けないよう静かに終了する
  if (!process.env[TOKEN_ENV]) {
    console.log(`${TOKEN_ENV} が未設定のため用語配信をスキップします`);
    process.exit(0);
  }

  // TARGET_TIME_JSTが空＝手動実行。手動のときは送信済みガードを飛ばして即送信する
  const hhmm = process.env.TARGET_TIME_JST;
  if (hhmm && wasSentToday("terms")) {
    console.log("用語は本日分を送信済みのためスキップします");
    process.exit(0);
  }

  const { action, target, reason } = decideWindow(hhmm);
  console.log(reason);
  if (action === "skip") process.exit(0);

  if (target !== null) await sleepUntil(target - 2 * 60 * 1000, `目標時刻 ${hhmm} JST の2分前`);

  const terms = await buildTerms();
  const messages = buildTermMessages(terms);

  if (target !== null) await sleepUntil(target, `目標時刻 ${hhmm} JST`);
  await broadcastMessages(messages, TOKEN_ENV);
  addAskedTerms(terms.map((t) => t.term));
  markSentToday("terms");

  const text = formatTermsText(terms);
  mkdirSync(new URL("../archive/", import.meta.url), { recursive: true });
  writeFileSync(new URL(`../archive/${todayJst()}-terms.md`, import.meta.url), text + "\n");

  console.log("配信完了:");
  console.log(text);
}
