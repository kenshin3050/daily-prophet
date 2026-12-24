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
- **term**: 用語そのもの。
- **reading**: 読み方が難しい漢語のときだけ、ひらがなで読みを入れる。読みが自明なカタカナ語や英略語は空文字にする。
- **fullName**: 略語なら正式名称（英語の綴りとその定訳）、カタカナ語なら元の英語を書く。
  例: RFP →「Request for Proposal（提案依頼書）」。日本語の用語で正式名称がないものは空文字にする。
- **meaning**: 60字以内で意味を説明する。「要するに何か」が1読で分かる平易な日本語にする。
  **誰が誰に対して行うことなのかを取り違えないこと**（例: RFPは発注者が受注候補のベンダーに出す文書であり、逆ではない）。
- **example**: 実際の職場での言い回しを、かぎかっこ付きの短いセリフで40字以内。文脈が分かる形にする。
- **confusion**: 混同しやすい別の用語があるときだけ、その違いを40字以内で書く
  （例: 稟議なら「決裁は最終的に承認する行為そのもので、稟議はその承認を得るための手続き」）。
  自信を持って書ける違いがないときは空文字にする。無理にひねり出さないこと。

# 出力形式
以下のスキーマのJSON配列だけを出力してください（説明文やMarkdownのコードフェンスは不要）。
ちょうど${assignments.length}件、指定の順番で出力すること。
[
  { "category": "共通", "term": "稟議", "reading": "りんぎ", "fullName": "", "meaning": "...", "example": "「その発注、稟議通してから進めて」", "confusion": "..." }
]`;
}

// 読みは漢字を含む語のときだけ残す。指示しても「ベンチマーク（べんちまーく）」のように
// 自明な読みを付けてくるうえ、「で，すくりさーち」と崩れることもあったため、コード側で落とす
function normalize(item) {
  const hasKanji = /[\u4e00-\u9fff]/.test(item.term);
  return {
    ...item,
    reading: hasKanji ? item.reading || "" : "",
    fullName: item.fullName || "",
    confusion: item.confusion || "",
  };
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
export async function verifyTerms(terms) {
  const prompt = `あなたはビジネス用語辞典の校閲者です。次の用語カードを1件ずつ厳密に校正してください。

${JSON.stringify(terms, null, 2)}

各要素について、以下をこの順に確認し、誤りがあれば直してください。推測で補わず、確実なことだけを書くこと。
1. **term**: 日本のビジネス現場で実際に定着している表記か。造語や誤記なら正しい表記に直す（例: 「デスデスク」→「デスクリサーチ」）。
   実在しない用語なら、同じcategoryで同じ趣旨の定着した別の用語に差し替える（他の項目も書き直す）。
2. **fullName**: 略語の正式名称・英語の綴り・定訳が正しいか。確信が持てないなら空文字にする。
3. **meaning**: **「誰が誰に対して」「何のために」が逆になっていないか**を最優先で確認する。
   例: RFPは発注者が受注候補のベンダーに出す文書であって、ベンダーが出すものではない。
   主体・相手・方向が怪しければ必ず直すこと。
4. **meaning**: そのほかに事実の誤り、範囲の取り違え、言い過ぎがないか。
5. **example**: 実際の職場で言う言い回しとして自然か。不自然なら直す。
6. **confusion**: 書かれている区別が正しいか。誤っている、または自信を持って書けないなら**空文字にする**（無理に残さない）。
   残す場合は**「どう違うのか」を必ず書くこと**。「〜との混同に注意が必要です」のように、違いを説明せず
   注意を促すだけの文に書き換えてはいけない（例: ○「RFIは先に情報収集するための依頼で、RFPはその後に具体的な提案を求めるもの」）。

入力と同じスキーマ・同じ件数・同じ順番のJSON配列だけを出力してください（説明文やコードフェンスは不要）。`;

  try {
    // 生成と同じモデルだと自分の誤りを見落としやすいので、別系統のモデルを先に試す
    const checked = await callGemini(prompt, [
      "gemini-3-flash-preview",
      "gemini-2.5-flash",
      "gemini-2.5-flash-lite",
    ]);
    if (!Array.isArray(checked) || checked.length !== terms.length) return terms;
    const valid = checked.filter(isValid);
    if (valid.length !== terms.length) return terms;
    for (let i = 0; i < terms.length; i++) {
      if (valid[i].term !== terms[i].term) {
        console.log(`校正（用語差し替え）: 「${terms[i].term}」→「${valid[i].term}」`);
      } else if (valid[i].meaning !== terms[i].meaning) {
        console.log(`校正（説明修正）: ${valid[i].term}`);
        console.log(`  旧: ${terms[i].meaning}`);
        console.log(`  新: ${valid[i].meaning}`);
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
      const lines = [`［${t.category}］${head}`];
      if (t.fullName) lines.push(t.fullName);
      lines.push(t.meaning, t.example);
      if (t.confusion) lines.push(`混同注意: ${t.confusion}`);
      return lines.join("\n");
    })
    .join("\n\n");
  return `ビジネス用語 今日の${terms.length}語\n\n${body}`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(formatTermsText(await buildTerms()));
}
