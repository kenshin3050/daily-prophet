// 配信内容をLINE Flex Message（カードのカルーセル）に組み立てる。
// アーカイブやCLI確認にはテキスト版を使い、LINE上の見た目だけここで作る。
//
// 2026-11-11: 「この見た目だと読まない。より押したくなる見た目にしたい」との要望で改訂。
// 1枚に載せるのは【大きな画像／色バッジ／太字の見出し／一言】だけに絞り、
// 塗りボタンとカード全体タップで「開く」導線を強くした。
// 以前あった2行の補足と「これが効いてくる場面」は、記事を開く側に任せて廃止している。

const BADGE_COLORS = {
  tech: "#2563eb", // 青
  society: "#0f766e", // 緑
  journal: "#b45309", // 茶
};

// ビジネス用語は別ボット（別トーク）なので、新聞とは別系統の色にしている
const TERM_COLORS = {
  共通: "#475569", // 灰青
  コンサル: "#7c3aed", // 紫
  IT: "#0891b2", // 水色
};

// 内容に合わせて幅が決まるバッジ（flex:0 + fillerで左寄せのまま content 幅になる）
function badgeRow(text, color) {
  return {
    type: "box",
    layout: "horizontal",
    contents: [
      {
        type: "box",
        layout: "vertical",
        flex: 0,
        backgroundColor: color,
        cornerRadius: "md",
        paddingAll: "4px",
        paddingStart: "10px",
        paddingEnd: "10px",
        contents: [
          { type: "text", text, size: "xxs", color: "#ffffff", weight: "bold", wrap: false },
        ],
      },
      { type: "filler" },
    ],
  };
}

function linkButton(label, uri) {
  return {
    type: "box",
    layout: "vertical",
    contents: [
      {
        type: "button",
        style: "primary",
        height: "sm",
        color: "#1f2937",
        action: { type: "uri", label, uri },
      },
    ],
  };
}

// 大きな画像を載せたカード。画像が取れなかった記事は画像なしで同じ構成になる
function cardBubble({ badge, color, headline, gist, footnote, url, imageUrl, buttonLabel }) {
  const contents = [badgeRow(badge, color)];
  contents.push({ type: "text", text: headline, weight: "bold", size: "lg", wrap: true });
  if (gist) contents.push({ type: "text", text: gist, size: "sm", color: "#666666", wrap: true });
  if (footnote) contents.push({ type: "text", text: footnote, size: "xxs", color: "#aaaaaa" });

  const bubble = {
    type: "bubble",
    size: "mega",
    body: { type: "box", layout: "vertical", spacing: "md", contents },
    footer: linkButton(buttonLabel, url),
    // カードのどこを押しても記事が開くようにする
    action: { type: "uri", uri: url },
  };

  if (imageUrl) {
    bubble.hero = {
      type: "image",
      url: imageUrl,
      size: "full",
      aspectRatio: "20:13",
      aspectMode: "cover",
      action: { type: "uri", uri: url },
    };
  }

  return bubble;
}

function articleBubble(item, kind) {
  return cardBubble({
    badge: item.badge,
    color: BADGE_COLORS[kind],
    headline: item.headline,
    gist: item.gist,
    footnote: item.source,
    url: item.url,
    imageUrl: item.imageUrl,
    buttonLabel: "記事を読む →",
  });
}

function journalBubble(item, label) {
  return cardBubble({
    badge: label,
    color: BADGE_COLORS.journal,
    headline: item.title,
    footnote: item.date,
    url: item.url,
    imageUrl: item.imageUrl,
    buttonLabel: "読む →",
  });
}

// 朝の配信は1通にまとめる（2026-11-11の要望）。
// 技術 → 社会課題 → ジャーナル の順に並ぶ1本のカルーセルにして、通知を1回で済ませる。
// sections: [{ kind, label, selected }]、journal: { label, item } | null
export function buildMorningMessages({ sections, journal, failures }) {
  const bubbles = [];
  for (const section of sections) {
    for (const item of section.selected) bubbles.push(articleBubble(item, section.kind));
  }
  if (journal?.item) bubbles.push(journalBubble(journal.item, journal.label));

  const headline = sections.map((s) => s.label).join(" ／ ");
  const messages = [{ type: "text", text: `📰 朝刊\n${headline}` }];

  if (bubbles.length === 0) {
    messages.push({ type: "text", text: "新着記事がありませんでした。" });
  } else {
    // LINEのカルーセル上限は12枚。技術2＋社会課題2＋ジャーナル1＝5枚なので余裕がある
    messages.push({
      type: "flex",
      altText: `朝刊 ${bubbles.length}本`,
      contents: { type: "carousel", contents: bubbles.slice(0, 12) },
    });
  }

  if (failures.length > 0) {
    messages.push({ type: "text", text: `⚠️ 取得失敗: ${failures.join(", ")}` });
  }

  return messages;
}

// ビジネス用語カード: バッジ / 用語（読み） / 意味 / 例文 を1枚に収める。
// 知らない言葉を覚えるのが目的なので、めくらせず意味と使い方をその場で読ませる（2026-12-24の選択）
function termBubble(term) {
  const heading = term.reading ? `${term.term}（${term.reading}）` : term.term;
  const contents = [
    badgeRow(term.category, TERM_COLORS[term.category] ?? "#475569"),
    { type: "text", text: heading, weight: "bold", size: "lg", wrap: true },
  ];

  // 略語の正式名称。語源が分かると意味を取り違えにくいので見出しの直下に置く
  if (term.fullName) {
    contents.push({ type: "text", text: term.fullName, size: "xxs", color: "#999999", wrap: true });
  }

  contents.push(
    { type: "text", text: term.meaning, size: "sm", color: "#444444", wrap: true },
    {
      type: "box",
      layout: "vertical",
      backgroundColor: "#f3f4f6",
      cornerRadius: "md",
      paddingAll: "10px",
      contents: [{ type: "text", text: term.example, size: "xs", color: "#555555", wrap: true }],
    }
  );

  // 混同しやすい語との違い（書ける用語のときだけ付く）
  if (term.confusion) {
    contents.push({
      type: "box",
      layout: "baseline",
      spacing: "sm",
      contents: [
        { type: "text", text: "⚠", size: "xs", flex: 0, color: "#b45309" },
        { type: "text", text: term.confusion, size: "xs", color: "#b45309", wrap: true },
      ],
    });
  }

  return {
    type: "bubble",
    size: "kilo",
    body: { type: "box", layout: "vertical", spacing: "md", contents },
  };
}

// 用語は専用ボット（別トーク）から単独で送るため、見出しも自前で持つ
export function buildTermMessages(terms) {
  return [
    { type: "text", text: `📖 ビジネス用語 今日の${terms.length}語` },
    {
      type: "flex",
      altText: `ビジネス用語 ${terms.map((t) => t.term).join("・")}`,
      contents: { type: "carousel", contents: terms.map(termBubble) },
    },
  ];
}
