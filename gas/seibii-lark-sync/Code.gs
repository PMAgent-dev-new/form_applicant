/**
 * Seibii 送客シート → Lark Base（メカニック）求職者DB 自動連携
 *
 * 流れ:
 *   kintone → doPost（別GAS）→ 送客用顧客データ シート → 本スクリプト → Lark Base 求職者DB
 *
 * 本スクリプトは「Lark連携ステータス」が空の行だけを処理し、
 * 連携できたら L/M/N 列（ステータス・日時・レコードID）を書き戻す。
 *
 * 企業名 / 求人名 / 職種 はシートに無いため、CVページURL から求人ページを取得し
 * JSON-LD（schema.org JobPosting）を読んで判定する。
 *
 * スタンドアロンのスクリプトとして作成し、時間主導トリガーで実行する。
 * （既存の kintone Sync プロジェクトには手を入れない）
 */

/***** 設定 *****/
const CONFIG = {
  SPREADSHEET_ID: '1AJ_4hOsQSu6UQGHYMSHhhOyidfBvQ96WaXHq505IOCM',
  SHEET_NAME: '送客用顧客データ',

  LARK_TABLE_ID: 'tblXcvtQJqoD2PIV', // 求職者DB👷‍♂️
  SOURCE_MASTER_RECORD_ID: 'recvu7ByxqM05F', // 応募経由マスタ「seibii」

  OWNER: 'AIライドン', // 応募対応者（自動登録の識別用）
  DEFAULT_STATUS: 'リード',

  MAX_ROWS_PER_RUN: 50, // 1回の実行で処理する最大行数（1行あたり約1秒。GASの6分制限に対して余裕を見た値）
  TRIGGER_MINUTES: 10,
};

/** 列番号（1始まり） */
const COL = {
  CREATED: 1, // A 作成日時
  LAST_NAME: 2, // B 姓
  FIRST_NAME: 3, // C 名
  PREF: 4, // D 都道府県
  CITY: 5, // E 市区町村
  PHONE: 6, // F 電話番号
  EMAIL: 7, // G メールアドレス
  BIRTH_YEAR: 8, // H 生まれ年
  QUALS: 9, // I お持ちの資格
  CV_URL: 10, // J CVページ
  MAIL_STATUS: 11, // K メール送信ステータス
  LARK_STATUS: 12, // L Lark連携ステータス
  LARK_AT: 13, // M Lark連携日時
  LARK_RECORD_ID: 14, // N Larkレコード ID
};
const LAST_COL = COL.LARK_RECORD_ID;

/** Lark側「Lark連携ステータス」に書き込む値 */
const SYNC_STATUS = {
  DONE: '連携済み',
  EXISTING: '連携済み(既存)', // 電話番号一致の既存レコードに紐付けただけ
  SKIP: '対象外',
  SKIP_TEST: '対象外(テスト)', // テスト投稿・電話番号が不正な行
};

/**
 * seibii の職種（JSON-LD occupationalCategory）→ Lark「登録職種」
 *
 * 実データで確認できた値: 整備士 / 検査員 / 鈑金・塗装 / 営業 / 受付 / 組立 / その他
 * （1求人に複数付くことがある。例: 整備士+検査員、受付+営業）
 * 下の配列は優先順。複数付いているときは上にあるものを採用する。
 */
const OCCUPATION_BY_CATEGORY = [
  { category: 'サービスフロント', value: 'フロント（整備/板金）' },
  { category: '整備士', value: '自動車整備士' },
  { category: '検査員', value: '自動車整備士' },
  { category: '自動車検査員', value: '自動車整備士' },
  { category: '鈑金・塗装', value: '板金/塗装技能士' },
  { category: '営業', value: '営業職' },
  { category: '営業・販売', value: '営業職' },
  { category: '回送', value: '乗務員' },
  // 「受付」「組立」は販売・接客・製造まで含む広いカテゴリで、
  // これ単体では職種を決められないため その他 に落とす（求人名の判定が優先される）。
  { category: '受付', value: 'その他' },
  { category: '受付・事務', value: '事務職' },
  { category: '組立', value: 'その他' },
  { category: '取付・組立', value: 'その他' },
  { category: '開発・製作・設計', value: 'その他' },
  { category: 'その他', value: 'その他' },
];

/**
 * 求人名のキーワードによる上書き（職種カテゴリより優先）。
 * seibii の職種は二輪も農機も一律「整備士」になり、
 * 「受付+営業」のように事務職か営業職か決まらない組み合わせもあるため、求人名で補正する。
 * 上から順に判定し、最初に一致したものを採用する。
 */
const OCCUPATION_OVERRIDES = [
  { re: /(自動二輪|二輪|バイク|オートバイ)/, value: '二輪整備士' },
  { re: /(農機|農業機械|建機|建設機械|重機|フォークリフト)/, value: '農機/建機/重機整備士' },
  { re: /(板金|鈑金|塗装)/, value: '板金/塗装技能士' },
  { re: /事務/, value: '事務職' },
  { re: /(サービスフロント|サービスアドバイザー|フロントスタッフ)/, value: 'フロント（整備/板金）' },
  { re: /営業(?!所)/, value: '営業職' }, // 「〇〇営業所」は勤務地なので除く
  { re: /製造/, value: 'その他' },
  { re: /(整備|検査|取付|取替|組替|組立|修理|メンテナンス)/, value: '自動車整備士' },
];

/** seibii の「お持ちの資格」→ Lark「資格」 */
const QUALIFICATION_MAP = {
  '１級自動車整備士': '自動車整備士1級',
  '1級自動車整備士': '自動車整備士1級',
  一級自動車整備士: '自動車整備士1級',
  '２級自動車整備士': '自動車整備士2級',
  '2級自動車整備士': '自動車整備士2級',
  二級自動車整備士: '自動車整備士2級',
  '３級自動車整備士': '自動車整備士3級',
  '3級自動車整備士': '自動車整備士3級',
  三級自動車整備士: '自動車整備士3級',
  '自動車検査員（毎年更新）': '自動車検査員',
  '自動車検査員（未更新）': '自動車検査員',
  自動車検査員: '自動車検査員',
  保有資格なし: '無資格',
  資格なし: '無資格',
  なし: '無資格',
};

/** Lark「居住地/都道府県」の選択肢（47都道府県） */
const PREFECTURES = [
  '北海道', '青森県', '岩手県', '宮城県', '秋田県', '山形県', '福島県',
  '茨城県', '栃木県', '群馬県', '埼玉県', '千葉県', '東京都', '神奈川県',
  '新潟県', '富山県', '石川県', '福井県', '山梨県', '長野県', '岐阜県',
  '静岡県', '愛知県', '三重県', '滋賀県', '京都府', '大阪府', '兵庫県',
  '奈良県', '和歌山県', '鳥取県', '島根県', '岡山県', '広島県', '山口県',
  '徳島県', '香川県', '愛媛県', '高知県', '福岡県', '佐賀県', '長崎県',
  '熊本県', '大分県', '宮崎県', '鹿児島県', '沖縄県',
];

/** 対応履歴メモの初期テンプレート（既存レコードと同じもの） */
const MEMO_TEMPLATE = [
  '※最新履歴が【上】になるようにコピーして使用する※',
  '11/○ 15:00 TEL/MAIL/面談 大久保/三浦/横山',
  '不通/面談設定/',
  '',
  '＜＜面談時メモ＞＞',
  '■現状',
  '',
  '■転職理由',
  '',
  '■希望条件',
  '',
  '■免許/資格',
  '',
  '■並行',
  '',
  '■通勤可能範囲',
  '',
  '■引越し可否/転勤可否',
  '',
  '■MEMO',
  '',
].join('\n');

/***** エントリポイント *****/

/** 時間主導トリガーから呼ぶ本体 */
function syncSeibiiToLark() {
  runSync_(false);
}

/** 書き込まずにログだけ出す確認用 */
function dryRunSeibiiToLark() {
  runSync_(true);
}

/** 時間主導トリガーを作り直す（手動で1回実行する） */
function installTrigger() {
  ScriptApp.getProjectTriggers()
    .filter(function (t) { return t.getHandlerFunction() === 'syncSeibiiToLark'; })
    .forEach(function (t) { ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('syncSeibiiToLark').timeBased().everyMinutes(CONFIG.TRIGGER_MINUTES).create();
  Logger.log('トリガーを作成しました（%s分おき）', CONFIG.TRIGGER_MINUTES);
}

/***** 本処理 *****/

function runSync_(dryRun) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(30 * 1000)) {
    Logger.log('他の実行が動作中のため終了します');
    return;
  }
  try {
    const sheet = SpreadsheetApp.openById(CONFIG.SPREADSHEET_ID).getSheetByName(CONFIG.SHEET_NAME);
    if (!sheet) throw new Error('シートが見つかりません: ' + CONFIG.SHEET_NAME);

    const lastRow = sheet.getLastRow();
    if (lastRow < 2) {
      Logger.log('データ行がありません');
      return;
    }

    // 表示値で読む（電話番号の先頭0や日時の表記を保つため）
    const values = sheet.getRange(2, 1, lastRow - 1, LAST_COL).getDisplayValues();

    let processed = 0;
    let created = 0;
    let linked = 0;
    let skipped = 0;
    let failed = 0;

    for (let i = 0; i < values.length; i++) {
      if (processed >= CONFIG.MAX_ROWS_PER_RUN) {
        Logger.log('上限 %s 件に達したため中断します（次回の実行で続行）', CONFIG.MAX_ROWS_PER_RUN);
        break;
      }

      const row = values[i];
      const rowNo = i + 2;
      if (!shouldProcessRow_(row)) continue;

      processed++;
      try {
        const result = syncRow_(row, dryRun);
        if (dryRun) {
          Logger.log('[dry-run] %s行目: %s', rowNo, JSON.stringify(result, null, 2));
          continue;
        }
        writeBack_(sheet, rowNo, result.status, result.recordId);
        if (result.status === SYNC_STATUS.DONE) created++;
        else if (result.status === SYNC_STATUS.EXISTING) linked++;
        else skipped++;
        Logger.log('%s行目: %s (%s)', rowNo, result.status, result.recordId);
      } catch (e) {
        failed++;
        const message = 'エラー: ' + (e && e.message ? e.message : e);
        Logger.log('%s行目: %s', rowNo, message);
        if (!dryRun) writeBack_(sheet, rowNo, message.slice(0, 200), '');
      }
    }

    Logger.log(
      '完了 — 対象%s件 / 新規%s件 / 既存紐付け%s件 / 対象外%s件 / 失敗%s件%s',
      processed, created, linked, skipped, failed, dryRun ? '（dry-run）' : ''
    );
  } finally {
    lock.releaseLock();
  }
}

/** この行を処理すべきか */
function shouldProcessRow_(row) {
  const status = String(row[COL.LARK_STATUS - 1] || '').trim();
  // 連携済み・対象外は触らない。空欄と「エラー:」はリトライ対象。
  if (status.indexOf('連携済み') === 0 || status.indexOf('対象外') === 0) return false;
  if (status && status.indexOf('エラー') !== 0) return false;

  const name = (String(row[COL.LAST_NAME - 1] || '') + String(row[COL.FIRST_NAME - 1] || '')).trim();
  if (!name) return false;
  if (!String(row[COL.CV_URL - 1] || '').trim()) return false;
  return true;
}

/**
 * テスト投稿や電話番号が不正な行か。
 * シートには動作確認用の行（氏名が「テスト」、電話番号が 21 や 00000000025 など）が混ざっており、
 * そのままLarkへ入れると本番データが汚れるので除外する。
 */
function looksLikeTestRow_(row) {
  const name = (String(row[COL.LAST_NAME - 1] || '') + String(row[COL.FIRST_NAME - 1] || '')).replace(/\s/g, '');
  if (/テスト|てすと|ﾃｽﾄ/.test(name) || /^test/i.test(name)) return true;

  const phone = normalizePhone_(row[COL.PHONE - 1]);
  if (phone.length < 10) return true; // 桁数が足りない
  if (phone.indexOf('00000') === 0) return true; // 0が並ぶダミー番号
  return false;
}

/** 1行をLarkへ連携する */
function syncRow_(row, dryRun) {
  if (looksLikeTestRow_(row)) {
    return { status: SYNC_STATUS.SKIP_TEST, recordId: '', fields: null };
  }

  const phone = normalizePhone_(row[COL.PHONE - 1]);

  // 重複チェック（手入力済みのレコードを二重に作らない）
  const existingId = phone ? findRecordIdByPhone_(phone) : null;
  if (existingId) {
    return { status: SYNC_STATUS.EXISTING, recordId: existingId, fields: null };
  }

  const cvUrl = String(row[COL.CV_URL - 1] || '').trim();
  const job = fetchJobInfo_(cvUrl);
  const fields = buildFields_(row, job, cvUrl);

  if (dryRun) return { status: '(dry-run)', recordId: '', fields: fields };

  const recordId = createLarkRecord_(fields);
  return { status: SYNC_STATUS.DONE, recordId: recordId, fields: fields };
}

/** Larkへ送るフィールドを組み立てる */
function buildFields_(row, job, cvUrl) {
  const fields = {};

  const lastName = String(row[COL.LAST_NAME - 1] || '').trim();
  const firstName = String(row[COL.FIRST_NAME - 1] || '').trim();
  fields['求職者名'] = (lastName + ' ' + firstName).trim();

  const phone = normalizePhone_(row[COL.PHONE - 1]);
  if (phone) fields['電話番号'] = phone;

  const email = String(row[COL.EMAIL - 1] || '').trim();
  if (email) fields['メールアドレス'] = email;

  const birthYear = String(row[COL.BIRTH_YEAR - 1] || '').trim();
  if (/^\d{4}$/.test(birthYear)) fields['生年月日'] = birthYear + '/1/1';
  // 年齢は生年月日から算出される数式フィールドのため設定しない

  const pref = String(row[COL.PREF - 1] || '').trim();
  if (PREFECTURES.indexOf(pref) >= 0) fields['居住地/都道府県'] = pref;

  const city = String(row[COL.CITY - 1] || '').trim();
  if (city) fields['居住地/市区町村以下'] = city;

  const quals = mapQualifications_(row[COL.QUALS - 1]);
  if (quals.length) fields['資格'] = quals;

  const applied = parseDateTime_(row[COL.CREATED - 1]);
  if (applied) fields['応募日'] = applied.getTime();

  if (job.company) fields['媒体応募先企業名'] = job.company;
  if (job.jobName) fields['求人情報'] = job.jobName;
  if (cvUrl) fields['求人URL'] = cvUrl;

  // 職種の判定はカッコ書きを落とす前の求人名で行う
  // （例「自動車解体作業員（自動車整備あり）」は括弧内にしか手がかりが無い）
  fields['登録職種'] = decideOccupation_(job.categories, job.jobNameFull || job.jobName);
  fields['ステータス'] = CONFIG.DEFAULT_STATUS;
  fields['応募対応者'] = CONFIG.OWNER;
  fields['応募経由(マスタ連動)'] = [CONFIG.SOURCE_MASTER_RECORD_ID];
  fields['対応履歴メモ'] = MEMO_TEMPLATE;

  return fields;
}

/**
 * 登録職種を決める。
 * @param {string[]} categories seibiiの職種（複数のことがある）
 * @param {string} jobName 求人名
 */
function decideOccupation_(categories, jobName) {
  const text = String(jobName || '');
  for (let i = 0; i < OCCUPATION_OVERRIDES.length; i++) {
    if (OCCUPATION_OVERRIDES[i].re.test(text)) return OCCUPATION_OVERRIDES[i].value;
  }
  const list = (categories || []).map(function (c) { return String(c || '').trim(); });
  for (let i = 0; i < OCCUPATION_BY_CATEGORY.length; i++) {
    if (list.indexOf(OCCUPATION_BY_CATEGORY[i].category) >= 0) return OCCUPATION_BY_CATEGORY[i].value;
  }
  return 'その他';
}

/** 「お持ちの資格」をLarkの選択肢に寄せる */
function mapQualifications_(raw) {
  const text = String(raw || '').trim();
  if (!text) return [];
  const out = [];
  text.split(/[,、\/／]/).forEach(function (part) {
    const key = part.replace(/\s+/g, '').trim();
    if (!key) return;
    const mapped = QUALIFICATION_MAP[key];
    if (mapped && out.indexOf(mapped) < 0) out.push(mapped);
  });
  return out;
}

/***** 求人ページの取得 *****/

/**
 * CVページURL（.../entry）から求人ページを開き、企業名・求人名・職種を取る。
 * JSON-LD を優先し、取れないときだけHTMLを直接見る。
 */
function fetchJobInfo_(cvUrl) {
  const pageUrl = String(cvUrl).trim().replace(/\/entry\/?$/, '');
  const res = UrlFetchApp.fetch(pageUrl, {
    method: 'get',
    muteHttpExceptions: true,
    followRedirects: true,
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; PMAgentSeibiiSync/1.0)' },
  });
  if (res.getResponseCode() !== 200) {
    throw new Error('求人ページ取得失敗 (' + res.getResponseCode() + '): ' + pageUrl);
  }
  const html = res.getContentText('UTF-8');

  let company = '';
  let title = '';
  let categories = [];

  const blocks = html.match(/<script[^>]*type="application\/ld\+json"[^>]*>[\s\S]*?<\/script>/g) || [];
  for (let i = 0; i < blocks.length; i++) {
    const json = blocks[i].replace(/^<script[^>]*>/, '').replace(/<\/script>$/, '');
    let data;
    try {
      data = JSON.parse(json);
    } catch (e) {
      continue;
    }
    if (!data || data['@type'] !== 'JobPosting') continue;
    company = (data.hiringOrganization && data.hiringOrganization.name) || '';
    title = data.title || '';
    const oc = data.occupationalCategory;
    categories = (Array.isArray(oc) ? oc : [oc]).filter(Boolean);
    break;
  }

  if (!company) company = pickHtmlField_(html, '企業名');
  if (!categories.length) {
    const fromHtml = pickHtmlField_(html, '職種');
    if (fromHtml) categories = cleanText_(fromHtml).split(/[,、\/／]/);
  }
  if (!title) {
    const m = html.match(/<title>([\s\S]*?)<\/title>/);
    if (m) title = m[1].split('｜')[0].replace(/の求人\s*$/, '');
  }

  company = cleanText_(company);
  title = cleanText_(title);
  categories = categories.map(cleanText_).filter(Boolean);

  // ページタイトルは「{企業名} {求人名}」の形。先頭の企業名を落として求人名にする。
  let jobName = title;
  if (company && jobName.indexOf(company) === 0) {
    jobName = cleanText_(jobName.slice(company.length));
  }

  if (!company) throw new Error('企業名を取得できませんでした: ' + pageUrl);

  const jobNameFull = jobName || title;
  // 求人名からはカッコ書きと、勤務地・補足を落とす
  const jobNameShort = trimJobName_(jobNameFull) || jobNameFull;

  return {
    company: company,
    jobName: jobNameShort,
    jobNameFull: jobNameFull,
    categories: categories,
    pageUrl: pageUrl,
  };
}

/** 求人名をここで切る（括弧の開き・区切り記号）。「・」は職種名の中で使われるので含めない */
const JOB_NAME_CUT = /[（(【《≪＜〈〔［\[／\/｜|※＊*]/;
/** 先頭の括弧（「（正社員）」のような前置き）を外すための組 */
const LEADING_BRACKETS = [
  /^（[^（）]*）/, /^\([^()]*\)/, /^【[^【】]*】/, /^《[^《》]*》/, /^≪[^≪≫]*≫/,
  /^＜[^＜＞]*＞/, /^〈[^〈〉]*〉/, /^〔[^〔〕]*〕/, /^［[^［］]*］/, /^\[[^\[\]]*\]/,
];

/**
 * 求人名から、カッコ書きと勤務地・補足を落とす。
 * 最初に現れる括弧・区切り記号の手前までを求人名とする。
 *
 *   自動車整備（資格不問）                       → 自動車整備
 *   自動車整備士（未経験者）倉吉工場             → 自動車整備士
 *   整備士／仙台カーサポートセンター（２級整備士）→ 整備士
 *   整備士※未経験歓迎                           → 整備士
 *
 * 先頭の括弧は雇用形態などの前置きで職種名そのものではないため、外してから切る。
 *
 *   （正社員）自動車販売営業スタッフ／福岡エリア４ → 自動車販売営業スタッフ
 *
 * 企業名には使わない（支店名・事業所名はそのまま残す方針のため）。
 */
function trimJobName_(s) {
  let out = cleanText_(s);

  for (let i = 0; i < 5; i++) {
    let next = out;
    for (let k = 0; k < LEADING_BRACKETS.length; k++) {
      next = next.replace(LEADING_BRACKETS[k], '');
    }
    next = next.replace(/^[\s／\/・,、]+/, '');
    if (next === out) break;
    out = next;
  }

  const cut = out.search(JOB_NAME_CUT);
  if (cut >= 0) out = out.slice(0, cut);

  return out.replace(/[\s／\/・,、\-–—~～]+$/, '').trim();
}

/** <h3>ラベル</h3><p>値</p> / <dt>ラベル</dt><dd>値</dd> から値を取る */
function pickHtmlField_(html, label) {
  const re = new RegExp('<(h3|dt)[^>]*>\\s*' + label + '\\s*<\\/\\1>\\s*<(p|dd)[^>]*>([\\s\\S]*?)<\\/\\2>');
  const m = html.match(re);
  return m ? m[3] : '';
}

function cleanText_(s) {
  return String(s || '')
    .replace(/<[^>]*>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/***** Lark Base API *****/

function larkConfig_() {
  const props = PropertiesService.getScriptProperties();
  // lark-mcp-server の .env と同じ名前（*_MECHANIC）で登録されていても読めるようにする
  const pick = function (primary, alias) {
    return props.getProperty(primary) || props.getProperty(alias) || '';
  };
  const conf = {
    domain: (pick('LARK_DOMAIN', 'LARK_DOMAIN_MECHANIC') || 'https://open.larksuite.com').replace(/\/+$/, ''),
    appId: pick('LARK_APP_ID', 'APP_ID_MECHANIC'),
    appSecret: pick('LARK_APP_SECRET', 'APP_SECRET_MECHANIC'),
    appToken: pick('LARK_APP_TOKEN', 'APP_TOKEN_MECHANIC'),
  };
  if (!conf.appId || !conf.appSecret || !conf.appToken) {
    throw new Error(
      'スクリプトプロパティを設定してください: ' +
        'LARK_APP_ID / LARK_APP_SECRET / LARK_APP_TOKEN ' +
        '（APP_ID_MECHANIC / APP_SECRET_MECHANIC / APP_TOKEN_MECHANIC でも可）'
    );
  }
  return conf;
}

function larkToken_() {
  const cache = CacheService.getScriptCache();
  const cached = cache.get('lark_tenant_access_token');
  if (cached) return cached;

  const conf = larkConfig_();
  const res = UrlFetchApp.fetch(conf.domain + '/open-apis/auth/v3/tenant_access_token/internal', {
    method: 'post',
    contentType: 'application/json; charset=utf-8',
    payload: JSON.stringify({ app_id: conf.appId, app_secret: conf.appSecret }),
    muteHttpExceptions: true,
  });
  const body = JSON.parse(res.getContentText());
  if (body.code !== 0) throw new Error('Lark認証失敗: ' + body.msg);

  const ttl = Math.max(60, (body.expire || 7200) - 300);
  cache.put('lark_tenant_access_token', body.tenant_access_token, ttl);
  return body.tenant_access_token;
}

function larkFetch_(path, payload) {
  const conf = larkConfig_();
  const res = UrlFetchApp.fetch(conf.domain + path, {
    method: 'post',
    contentType: 'application/json; charset=utf-8',
    headers: { Authorization: 'Bearer ' + larkToken_() },
    payload: JSON.stringify(payload),
    muteHttpExceptions: true,
  });
  const text = res.getContentText();
  let body;
  try {
    body = JSON.parse(text);
  } catch (e) {
    throw new Error('Lark応答を解釈できません (' + res.getResponseCode() + '): ' + text.slice(0, 200));
  }
  if (body.code !== 0) throw new Error('Lark APIエラー [' + body.code + '] ' + body.msg);
  return body.data;
}

/** 電話番号で既存レコードを探す */
function findRecordIdByPhone_(phone) {
  const conf = larkConfig_();
  const path =
    '/open-apis/bitable/v1/apps/' + conf.appToken + '/tables/' + CONFIG.LARK_TABLE_ID + '/records/search?page_size=5';
  const data = larkFetch_(path, {
    field_names: ['電話番号'],
    filter: {
      conjunction: 'and',
      conditions: [{ field_name: '電話番号', operator: 'is', value: [phone] }],
    },
  });
  const items = (data && data.items) || [];
  return items.length ? items[0].record_id : null;
}

/** レコードを作成して record_id を返す */
function createLarkRecord_(fields) {
  const conf = larkConfig_();
  const path = '/open-apis/bitable/v1/apps/' + conf.appToken + '/tables/' + CONFIG.LARK_TABLE_ID + '/records';
  const data = larkFetch_(path, { fields: fields });
  return data.record.record_id;
}

/***** シート書き戻し *****/

function writeBack_(sheet, rowNo, status, recordId) {
  sheet.getRange(rowNo, COL.LARK_STATUS, 1, 3).setValues([[status, new Date(), recordId || '']]);
}

/***** ユーティリティ *****/

/**
 * 電話番号をハイフンなし・半角に揃える。
 * シートの電話番号が数値として入っている行は先頭の0が落ちて届くため、復元する。
 * （例: 9058877680 → 09058877680）
 */
function normalizePhone_(raw) {
  const digits = String(raw || '')
    .replace(/[０-９]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) - 0xfee0); })
    .replace(/[^0-9]/g, '')
    .trim();
  if (digits && digits.charAt(0) !== '0' && (digits.length === 9 || digits.length === 10)) {
    return '0' + digits;
  }
  return digits;
}

/** 「2026-12-05 11:54:00」などをDateにする */
function parseDateTime_(raw) {
  const text = String(raw || '').trim();
  if (!text) return null;
  const m = text.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
  if (!m) {
    const d = new Date(text);
    return isNaN(d.getTime()) ? null : d;
  }
  return new Date(
    Number(m[1]), Number(m[2]) - 1, Number(m[3]),
    Number(m[4] || 0), Number(m[5] || 0), Number(m[6] || 0)
  );
}
