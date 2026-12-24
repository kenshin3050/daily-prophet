import { pathToFileURL } from "node:url";
import { callGemini } from "./gemini.js";
import { loadAskedTerms } from "./term-store.js";

// 2027年4月の入社に向けたビジネス用語の学習（2026-12-24に基本情報クイズから置き換え）。
// 1日4つ＝「どの社会人にも共通」2つ＋コンサル系1つ＋IT・SI系1つ、とユーザーが指定。
// 配属先はシンクタンク＋コンサル＋ITソリューションの事業構成なので、後ろ2つを分けている。
//
// LLMに「ランダムに選んで」と任せると定番の用語ばかりになるため、
// 分野プールから毎回抽選して指定する（クイズで有効だった方式）
const AREAS = {
  共通: [
    "会議・打ち合わせ",
    "社内コミュニケーション・調整",
    "組織・人事",
    "会計・数字の読み方",
    "営業・顧客対応",
    "業務プロセス・改善",
    "契約・法務",
    "マーケティング",
    "働き方・労務",
  ],
  コンサル: [
    "論点設計・仮説思考",
    "分析フレームワーク",
    "提案・受注",
    "プロジェクト運営",
    "調査・リサーチ",
    "成果物・報告の作法",
  ],
  IT: [
    "システム開発の工程",
    "システム構成・アーキテクチャ",
    "運用・保守",
    "データ活用・AI導入",
    "クラウド・インフラ",
    "IT調達・ベンダー管理",
  ],
};

// 1日の構成。順序がそのままカードの並び順になる
const PLAN = [
  { category: "共通", count: 2 },
  { category: "コンサル", count: 1 },
  { category: "IT", count: 1 },
];

function pickRandom(pool, count) {
  const rest = [...pool];
  const picked = [];
  for (let i = 0; i < count && rest.length > 0; i++) {
    picked.push(...rest.splice(Math.floor(Math.random() * rest.length), 1));
  }
  return picked;
}

function buildPrompt(assignments, asked) {
  const list = assignments
    .map((a, i) => `${i + 1}. category「${a.category}」／ 分野「${a.area}」`)
    .join("\n");

  const avoid =
    asked.length > 0
      ? `\n# 最近出した用語（重複させない）\n${asked.join("、")}\n`
      : "";

  return `あなたは新社会人向けのビジネス用語の解説者です。
読者は2027年4月に入社予定の学生で、配属先はシンクタンク・コンサルティング・ITソリューションを手がける会社です。
社会人の会話で当たり前に使われるのに、学生のうちは意味が分からない用語を教えてください。

# 今回の指定（この順番どおりに1つずつ）
${list}
${avoid}
# 選ぶ用語の条件
- **「意味を知らないと会話についていけない」用語**を優先する。漢語（稟議、与件など）、カタカナ語、略語のいずれでもよい。
- 説明不要なほど当たり前の用語（報告、会議、電話など）は選ばない。
- **実際に日本のビジネス現場で定着している用語だけを出すこと。思いついた言い換えや造語、あいまいな略語は禁止。**
  カタカナ語は一般に使われている表記にすること（例: ×「デスデスク」→ ○「デスクリサーチ」）。
- categoryが「共通」はどの業界の社会人でも使う用語、「コンサル」は提案・調査・報告の現場で使う用語、
  「IT」はシステム開発や運用、ベンダーとのやり取りで使う用語にする。

# 書き方
- **term**: 用語そのもの。略語なら正式名称はmeaningの側で触れる。
- **reading**: 読み方が難しい漢語のときだけ、ひらがなで読みを入れる。読みが自明なカタカナ語や英略語は空文字にする。
- **meaning**: 60字以内で意味を説明する。「要するに何か」が1読で分かる平易な日本語にする。
- **example**: 実際の職場での言い回しを、かぎかっこ付きの短いセリフで40字以内。文脈が分かる形にする。

# 出力形式
以下のスキーマのJSON配列だけを出力してください（説明文やMarkdownのコードフェンスは不要）。
ちょうど${assignments.length}件、指定の順番で出力すること。
[
  { "category": "共通", "term": "稟議", "reading": "りんぎ", "meaning": "...", "example": "「その発注、稟議通してから進めて」" }
]`;
}

// 読みは漢字を含む語のときだけ残す。指示しても「ベンチマーク（べんちまーく）」のように
// 自明な読みを付けてくるうえ、「で，すくりさーち」と崩れることもあったため、コード側で落とす
function normalize(item) {
  const hasKanji = /[\u4e00-\u9fff]/.test(item.term);
  return { ...item, reading: hasKanji ? item.reading || "" : "" };
}

function isValid(item) {
  return (
    item &&
    typeof item.term === "string" &&
    item.term.length > 0 &&
    typeof item.meaning === "string" &&
    item.meaning.length > 0 &&
    typeof item.example === "string" &&
    ["共通", "コンサル", "IT"].includes(item.category)
  );
}

// LLMは実在しない用語を作ることがある（実測で「デスデスク」＝デスクリサーチの誤りを出した）。
// 学習用なので造語を教えてしまうと実害があるため、生成後にもう一度かけて実在確認する。
// 確認自体に失敗したら、元の結果をそのまま使う（配信を止めるほどではない）
async function verifyTerms(terms) {
  const prompt = `次のビジネス用語リストを校正してください。

${JSON.stringify(terms, null, 2)}

各要素について、termが日本のビジネス現場で実際に定着して使われている用語かを厳しく判定し、次のとおり直してください。
- 表記の誤りがあれば正しい表記に直す（例: 「デスデスク」→「デスクリサーチ」）
- 実在しない造語なら、同じcategoryで同じ趣旨の、定着した別の用語に差し替える（meaningとexampleも書き直す）
- meaningが事実として誤っていれば直す
- 問題がなければそのまま返す

入力と同じスキーマ・同じ件数・同じ順番のJSON配列だけを出力してください（説明文やコードフェンスは不要）。`;

  try {
    const checked = await callGemini(prompt);
    if (!Array.isArray(checked) || checked.length !== terms.length) return terms;
    const valid = checked.filter(isValid);
    if (valid.length !== terms.length) return terms;
    for (let i = 0; i < terms.length; i++) {
      if (valid[i].term !== terms[i].term) {
        console.log(`校正: 「${terms[i].term}」→「${valid[i].term}」`);
      }
    }
    return valid.map(normalize);
  } catch (err) {
    console.error(`用語の校正に失敗したため生成結果をそのまま使います: ${err.message}`);
    return terms;
  }
}

// 戻り値: [{ category, term, reading, meaning, example }]
export async function buildTerms() {
  const assignments = PLAN.flatMap(({ category, count }) =>
    pickRandom(AREAS[category], count).map((area) => ({ category, area }))
  );
  console.log(`本日の分野: ${assignments.map((a) => `${a.category}/${a.area}`).join(" , ")}`);

  const terms = await callGemini(buildPrompt(assignments, loadAskedTerms()));
  const valid = (Array.isArray(terms) ? terms : [])
    .filter(isValid)
    .slice(0, assignments.length)
    .map(normalize);
  if (valid.length === 0) {
    throw new Error(`用語の生成結果が不正です: ${JSON.stringify(terms).slice(0, 300)}`);
  }
  return verifyTerms(valid);
}

export function formatTermsText(terms) {
  const body = terms
    .map((t) => {
      const head = t.reading ? `${t.term}（${t.reading}）` : t.term;
      return `［${t.category}］${head}\n${t.meaning}\n${t.example}`;
    })
    .join("\n\n");
  return `ビジネス用語 今日の${terms.length}語\n\n${body}`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(formatTermsText(await buildTerms()));
}
