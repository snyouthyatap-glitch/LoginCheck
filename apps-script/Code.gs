/**
 * 행사 체크인 시스템 - Google Apps Script 백엔드
 *
 * 1) 구글 시트 > 확장 프로그램 > Apps Script 에 이 파일 내용을 붙여넣고 저장
 * 2) 함수 목록에서 setup 을 한 번 실행 (권한 허용) → 관리자 키가 표시됨
 * 3) 배포 > 새 배포 > 웹 앱 (실행: 나 / 액세스 권한: 모든 사용자) → URL 을 config.js 에 입력
 *
 * 코드를 수정했다면: 배포 > 배포 관리 > 연필 > 버전 "새 버전" 으로 다시 배포 (URL 유지됨)
 */

const SHEET_NAME = '명단';
const SUMMARY_SHEET_NAME = '요약';

const TYPE = { PRE: '사전등록', OFF: '명단외', WALKIN: '현장등록' };
const STATUS = { NONE: '미방문', IN: '방문', NOSHOW: '노쇼' };

// 시트 열 정의. 헤더 이름(별칭 포함)으로 열을 찾으므로 열 순서는 자유입니다.
const FIELDS = [
  { key: 'name', header: '이름', aliases: ['이름', '성명', '성함', 'name'] },
  { key: 'phone', header: '연락처', aliases: ['연락처', '전화번호', '휴대폰', '휴대폰번호', '핸드폰', '휴대전화', '전화', 'phone', 'mobile'] },
  { key: 'org', header: '소속', aliases: ['소속', '회사', '기관', '소속기관'] },
  { key: 'type', header: '구분', aliases: ['구분'] },
  { key: 'status', header: '상태', aliases: ['상태'] },
  { key: 'time', header: '체크인시간', aliases: ['체크인시간', '체크인 시간'] },
  { key: 'source', header: '경로', aliases: ['경로'] },
  { key: 'memo', header: '메모', aliases: ['메모', '비고'] },
  { key: 'channel', header: '유입경로', aliases: ['유입경로', '알게된경로', '방문계기'] },
];

// 현장등록 "어떻게 알고 오셨나요?" 선택지 (walkin.html 과 같은 순서)
const CHANNELS = ['센터 내 포스터', 'SNS', '지인 추천', '현장 진행되는 것을 보고', '기타'];

// ---------------------------------------------------------------- 웹 앱

function doGet() {
  return json_({ ok: true, message: '체크인 API가 동작 중입니다.' });
}

function doPost(e) {
  let body;
  try {
    body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
  } catch (err) {
    return json_({ ok: false, error: '잘못된 요청입니다.' });
  }
  try {
    if (body.action === 'list') {
      requireAdmin_(body.key);
      return json_(buildReport_());
    }
    return json_(withLock_(function () { return route_(body); }));
  } catch (err) {
    return json_({ ok: false, error: err && err.message ? err.message : String(err) });
  }
}

function route_(body) {
  switch (body.action) {
    case 'checkin':
      return checkIn_(body);
    case 'walkin':
      return walkIn_(body);
    case 'set_status':
      requireAdmin_(body.key);
      return setStatus_(body);
    case 'finalize':
      requireAdmin_(body.key);
      return finalize_();
    default:
      throw new Error('알 수 없는 요청입니다.');
  }
}

// ---------------------------------------------------------------- 방문자 동작

/** QR 1: 사전등록자 체크인. 명단에 있으면 방문 처리, 없으면 '명단외'로 추가. */
function checkIn_(body) {
  const input = validateInput_(body);
  const table = openTable_();
  const match = findByPhone_(table.rows, input.phone);
  if (match) return markVisited_(table, match, input, 'QR체크인');

  const hasSameName = table.rows.some(function (r) {
    return r.type === TYPE.PRE && normName_(r.name) === normName_(input.name);
  });
  const time = now_();
  appendRow_(table, {
    name: input.name,
    phone: formatPhone_(input.phone),
    org: '',
    type: TYPE.OFF,
    status: STATUS.IN,
    time: time,
    source: 'QR체크인',
    memo: hasSameName ? '확인필요: 같은 이름의 사전등록자 있음(연락처 다름)' : '확인필요: 명단에 없음',
  });
  return { ok: true, result: 'not_on_list', name: input.name, type: TYPE.OFF, time: time, no: countVisited_(table) + 1 };
}

/** QR 2: 현장 등록. 이미 명단에 있으면 그 행을 체크인, 아니면 '현장등록'으로 추가. */
function walkIn_(body) {
  const input = validateInput_(body);
  const table = openTable_();
  const match = findByPhone_(table.rows, input.phone);
  if (match) return markVisited_(table, match, input, '현장등록QR');

  const time = now_();
  appendRow_(table, {
    name: input.name,
    phone: formatPhone_(input.phone),
    org: input.org,
    type: TYPE.WALKIN,
    status: STATUS.IN,
    time: time,
    source: '현장등록QR',
    memo: '',
    channel: input.channel,
  });
  return { ok: true, result: 'registered', name: input.name, type: TYPE.WALKIN, time: time, no: countVisited_(table) + 1 };
}

function markVisited_(table, row, input, source) {
  if (row.status === STATUS.IN) {
    return { ok: true, result: 'already', name: input.name, type: row.type, time: row.time };
  }
  const notes = row.memo ? [row.memo] : [];
  if (normName_(row.name) !== normName_(input.name)) notes.push('입력 이름 다름: ' + input.name);
  if (row.status === STATUS.NOSHOW) notes.push('노쇼 확정 후 입장');

  const changes = {
    type: row.type || TYPE.PRE,
    status: STATUS.IN,
    time: now_(),
    source: source,
    memo: notes.join(' / '),
  };
  if (input.org && !row.org) changes.org = input.org;
  if (input.channel && !row.channel) changes.channel = input.channel;
  updateRow_(table, row.rowNum, changes);
  return { ok: true, result: 'checked_in', name: input.name, type: changes.type, time: changes.time, no: countVisited_(table) };
}

/** 지금까지 입장한 인원 수 (입장 번호로 사용) */
function countVisited_(table) {
  return table.rows.filter(function (r) { return r.status === STATUS.IN; }).length;
}

// ---------------------------------------------------------------- 관리자 동작

function setStatus_(body) {
  const allowed = [STATUS.IN, STATUS.NONE, STATUS.NOSHOW];
  if (allowed.indexOf(body.status) < 0) throw new Error('잘못된 상태 값입니다.');
  const table = openTable_();
  const row = table.rows.filter(function (r) { return r.rowNum === Number(body.row); })[0];
  if (!row || normPhone_(row.phone) !== normPhone_(body.phone)) {
    throw new Error('시트가 바뀌었습니다. 새로고침 후 다시 시도해 주세요.');
  }
  updateRow_(table, row.rowNum, {
    status: body.status,
    time: body.status === STATUS.IN ? now_() : '',
    source: body.status === STATUS.IN ? '관리자' : row.source,
  });
  return { ok: true };
}

/** 행사 종료 후: 사전등록자 중 미방문 → 노쇼 */
function finalize_() {
  const table = openTable_();
  let count = 0;
  table.rows.forEach(function (r) {
    if (r.type === TYPE.PRE && r.status === STATUS.NONE) {
      updateRow_(table, r.rowNum, { status: STATUS.NOSHOW });
      count++;
    }
  });
  try {
    writeSummarySheet_();
  } catch (err) {
    // 요약 시트 갱신 실패는 노쇼 표시 결과에 영향을 주지 않음
  }
  return { ok: true, noShowMarked: count };
}

function buildReport_() {
  const rows = openTable_().rows;
  return {
    ok: true,
    summary: summarize_(rows),
    rows: rows.map(function (r) {
      return {
        row: r.rowNum, name: r.name, phone: formatPhone_(normPhone_(r.phone)) || String(r.phone),
        org: r.org, type: r.type, status: r.status, time: r.time, source: r.source, memo: r.memo, channel: r.channel,
      };
    }),
    updatedAt: now_(),
  };
}

function summarize_(rows) {
  const pre = rows.filter(function (r) { return r.type === TYPE.PRE; });
  const preVisited = pre.filter(function (r) { return r.status === STATUS.IN; }).length;
  return {
    preTotal: pre.length,
    preVisited: preVisited,
    noShow: pre.length - preVisited,
    offList: rows.filter(function (r) { return r.type === TYPE.OFF; }).length,
    walkIn: rows.filter(function (r) { return r.type === TYPE.WALKIN; }).length,
    attended: rows.filter(function (r) { return r.status === STATUS.IN; }).length,
    rate: pre.length ? Math.round((preVisited / pre.length) * 1000) / 10 : 0,
    channels: countChannels_(rows),
  };
}

/** 현장등록자의 유입경로별 인원 ("기타: …" 는 기타로 묶음) */
function countChannels_(rows) {
  const counts = {};
  CHANNELS.forEach(function (c) { counts[c] = 0; });
  rows.forEach(function (r) {
    if (r.type !== TYPE.WALKIN || !r.channel) return;
    const key = r.channel.indexOf('기타') === 0 ? '기타' : r.channel;
    counts[key] = (counts[key] || 0) + 1;
  });
  return CHANNELS.concat(Object.keys(counts).filter(function (k) { return CHANNELS.indexOf(k) < 0; }))
    .map(function (k) { return { name: k, count: counts[k] }; });
}

// ---------------------------------------------------------------- 시트 메뉴

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('체크인 관리')
    .addItem('초기 설정 (처음 한 번)', 'setup')
    .addItem('요약 시트 갱신', 'refreshSummary')
    .addItem('노쇼 확정 (행사 종료 후)', 'finalizeNoShows')
    .addSeparator()
    .addItem('관리자 키 보기', 'showAdminKey')
    .addItem('관리자 키 새로 만들기', 'resetAdminKey')
    .addToUi();
}

function setup() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = ss.getSheetByName(SHEET_NAME);
  if (!sheet) {
    sheet = ss.getSheets()[0];
    if (sheet.getLastRow() > 0) sheet.setName(SHEET_NAME);
    else sheet = ss.insertSheet(SHEET_NAME);
  }

  // 헤더가 없고 첫 행부터 데이터(A: 이름, B: 연락처)인 경우 헤더 행 삽입
  if (sheet.getLastRow() > 0) {
    const first = sheet.getRange(1, 1, 1, Math.max(2, sheet.getLastColumn())).getValues()[0];
    if (!findColumn_(first, 'phone') && normPhone_(first[1]).length >= 9) {
      sheet.insertRowBefore(1);
      sheet.getRange(1, 1, 1, 2).setValues([['이름', '연락처']]);
    }
  }
  if (sheet.getLastRow() === 0) sheet.getRange(1, 1, 1, 2).setValues([['이름', '연락처']]);

  const table = openTable_(sheet);
  const cols = table.cols;

  // 기존 행 정리: 연락처 형식 통일, 빈 구분/상태 채우기
  table.rows.forEach(function (r) {
    const changes = {};
    const formatted = formatPhone_(normPhone_(r.phone));
    if (formatted && formatted !== String(r.rawPhone)) changes.phone = formatted;
    if (!r.rawType) changes.type = TYPE.PRE;
    if (!r.rawStatus) changes.status = STATUS.NONE;
    if (Object.keys(changes).length) updateRow_(table, r.rowNum, changes);
  });

  sheet.getRange(1, cols.phone + 1, sheet.getMaxRows(), 1).setNumberFormat('@');
  sheet.setFrozenRows(1);
  sheet.getRange(1, 1, 1, sheet.getLastColumn()).setFontWeight('bold').setBackground('#eef1f4');
  applyHighlightRules_(sheet, cols);

  const key = getOrCreateAdminKey_();
  writeSummarySheet_();
  SpreadsheetApp.getUi().alert(
    '초기 설정 완료\n\n' +
    '명단 ' + table.rows.length + '명을 확인했습니다.\n\n' +
    '관리자 키: ' + key + '\n(관리 페이지 로그인에 사용합니다. 메뉴 > 관리자 키 보기 에서 다시 확인할 수 있습니다.)\n\n' +
    '다음 단계: 배포 > 새 배포 > 웹 앱 (액세스 권한: 모든 사용자)'
  );
}

function refreshSummary() {
  writeSummarySheet_();
}

function finalizeNoShows() {
  const ui = SpreadsheetApp.getUi();
  const answer = ui.alert('노쇼 확정', '사전등록자 중 아직 방문하지 않은 사람을 모두 "노쇼"로 표시합니다. 진행할까요?', ui.ButtonSet.YES_NO);
  if (answer !== ui.Button.YES) return;
  const result = withLock_(finalize_);
  ui.alert(result.noShowMarked + '명을 노쇼로 표시했습니다. "요약" 시트를 확인하세요.');
}

function showAdminKey() {
  SpreadsheetApp.getUi().alert('관리자 키: ' + getOrCreateAdminKey_());
}

function resetAdminKey() {
  PropertiesService.getScriptProperties().deleteProperty('ADMIN_KEY');
  SpreadsheetApp.getUi().alert('새 관리자 키: ' + getOrCreateAdminKey_() + '\n기존 키로 로그인한 관리 페이지는 다시 로그인해야 합니다.');
}

function writeSummarySheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName(SUMMARY_SHEET_NAME) || ss.insertSheet(SUMMARY_SHEET_NAME);
  const s = summarize_(openTable_().rows);
  sheet.clear();
  sheet.getRange(1, 1, 9, 2).setValues([
    ['항목', '인원'],
    ['사전등록', s.preTotal],
    ['사전등록 중 실참', s.preVisited],
    ['노쇼 / 미방문', s.noShow],
    ['사전등록 참석률(%)', s.rate],
    ['명단외 방문 (확인필요)', s.offList],
    ['현장등록', s.walkIn],
    ['총 실참 인원', s.attended],
    ['갱신 시각', now_()],
  ]);
  sheet.getRange(1, 1, 1, 2).setFontWeight('bold').setBackground('#eef1f4');
  const channelRows = [['현장등록 유입경로', '인원']].concat(s.channels.map(function (c) { return [c.name, c.count]; }));
  sheet.getRange(11, 1, channelRows.length, 2).setValues(channelRows);
  sheet.getRange(11, 1, 1, 2).setFontWeight('bold').setBackground('#eef1f4');
  sheet.setColumnWidth(1, 200);
}

function applyHighlightRules_(sheet, cols) {
  const lastCol = sheet.getLastColumn();
  const range = sheet.getRange(2, 1, sheet.getMaxRows() - 1, lastCol);
  const typeCol = columnLetter_(cols.type + 1);
  const statusCol = columnLetter_(cols.status + 1);
  const marker = function (rule) {
    const cond = rule.getBooleanCondition();
    const values = cond ? cond.getCriteriaValues().join('') : '';
    return values.indexOf('"' + TYPE.OFF + '"') >= 0 || values.indexOf('"' + STATUS.NOSHOW + '"') >= 0 ||
      values.indexOf('"' + STATUS.IN + '"') >= 0 || values.indexOf('"' + TYPE.WALKIN + '"') >= 0;
  };
  const kept = sheet.getConditionalFormatRules().filter(function (r) { return !marker(r); });
  const rule = function (formula, color) {
    return SpreadsheetApp.newConditionalFormatRule().whenFormulaSatisfied(formula).setBackground(color).setRanges([range]).build();
  };
  sheet.setConditionalFormatRules(kept.concat([
    rule('=$' + typeCol + '2="' + TYPE.OFF + '"', '#fff1c2'),
    rule('=$' + statusCol + '2="' + STATUS.NOSHOW + '"', '#f9d6d5'),
    rule('=$' + typeCol + '2="' + TYPE.WALKIN + '"', '#dbe8f7'),
    rule('=$' + statusCol + '2="' + STATUS.IN + '"', '#dcefe2'),
  ]));
}

// ---------------------------------------------------------------- 시트 읽기/쓰기

function openTable_(sheetArg) {
  const sheet = sheetArg || SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_NAME);
  if (!sheet) throw new Error('"' + SHEET_NAME + '" 시트가 없습니다. 시트 메뉴 > 체크인 관리 > 초기 설정을 실행해 주세요.');
  const cols = ensureColumns_(sheet);
  const lastRow = sheet.getLastRow();
  const width = sheet.getLastColumn();
  const values = lastRow >= 2 ? sheet.getRange(2, 1, lastRow - 1, width).getValues() : [];
  const rows = [];
  values.forEach(function (v, i) {
    const name = cellText_(v[cols.name]);
    const phone = cellText_(v[cols.phone]);
    if (!name && !phone) return;
    const rawType = cellText_(v[cols.type]);
    const rawStatus = cellText_(v[cols.status]);
    rows.push({
      rowNum: i + 2,
      name: name,
      phone: phone,
      rawPhone: v[cols.phone],
      org: cellText_(v[cols.org]),
      rawType: rawType,
      rawStatus: rawStatus,
      type: rawType || TYPE.PRE,
      status: rawStatus || STATUS.NONE,
      time: cellText_(v[cols.time]),
      source: cellText_(v[cols.source]),
      memo: cellText_(v[cols.memo]),
      channel: cellText_(v[cols.channel]),
    });
  });
  return { sheet: sheet, cols: cols, width: width, rows: rows };
}

/** 헤더에서 각 열 위치를 찾고, 없는 열은 오른쪽 끝에 추가 */
function ensureColumns_(sheet) {
  const width = Math.max(1, sheet.getLastColumn());
  const header = sheet.getRange(1, 1, 1, width).getValues()[0];
  const cols = {};
  FIELDS.forEach(function (f) {
    const idx = findColumn_(header, f.key);
    if (idx) cols[f.key] = idx - 1;
  });
  if (cols.name === undefined || cols.phone === undefined) {
    throw new Error('명단 시트 1행에 "이름"과 "연락처" 열이 필요합니다. 시트 메뉴 > 체크인 관리 > 초기 설정을 실행해 주세요.');
  }
  let next = header.filter(function (h) { return cellText_(h) !== ''; }).length ? sheet.getLastColumn() : 0;
  FIELDS.forEach(function (f) {
    if (cols[f.key] !== undefined) return;
    sheet.getRange(1, next + 1).setValue(f.header);
    cols[f.key] = next;
    next++;
  });
  return cols;
}

function findColumn_(headerRow, key) {
  const field = FIELDS.filter(function (f) { return f.key === key; })[0];
  const aliases = field.aliases.map(normHeader_);
  for (let i = 0; i < headerRow.length; i++) {
    if (aliases.indexOf(normHeader_(headerRow[i])) >= 0) return i + 1;
  }
  return 0;
}

function updateRow_(table, rowNum, changes) {
  Object.keys(changes).forEach(function (key) {
    table.sheet.getRange(rowNum, table.cols[key] + 1).setValue(changes[key]);
  });
  // 같은 요청 안에서 이어서 읽을 수 있도록 메모리 사본도 갱신
  const row = table.rows.filter(function (r) { return r.rowNum === rowNum; })[0];
  if (row) Object.keys(changes).forEach(function (k) { row[k] = changes[k]; });
}

function appendRow_(table, record) {
  const width = table.sheet.getLastColumn();
  const line = [];
  for (let i = 0; i < width; i++) line.push('');
  Object.keys(record).forEach(function (key) { line[table.cols[key]] = record[key]; });
  const rowNum = table.sheet.getLastRow() + 1;
  table.sheet.getRange(rowNum, table.cols.phone + 1).setNumberFormat('@');
  table.sheet.getRange(rowNum, 1, 1, width).setValues([line]);
}

function findByPhone_(rows, phone) {
  // 같은 번호가 여러 줄이면 아직 방문하지 않은 줄을 우선
  const hits = rows.filter(function (r) { return normPhone_(r.phone) === phone; });
  return hits.filter(function (r) { return r.status !== STATUS.IN; })[0] || hits[0] || null;
}

// ---------------------------------------------------------------- 유틸

function validateInput_(body) {
  const name = String(body.name || '').trim().replace(/\s+/g, ' ');
  const phone = normPhone_(body.phone);
  const org = String(body.org || '').trim().slice(0, 60);
  const channel = String(body.channel || '').trim().slice(0, 50);
  if (!name || name.length > 30) throw new Error('이름을 정확히 입력해 주세요.');
  if (!/^01[016789]\d{7,8}$/.test(phone)) throw new Error('휴대폰 번호를 정확히 입력해 주세요. (예: 010-1234-5678)');
  return { name: name, phone: phone, org: org, channel: channel };
}

function normPhone_(value) {
  let d = String(value == null ? '' : value).replace(/\D/g, '');
  if (/^82\d{9,10}$/.test(d)) d = '0' + d.slice(2);
  if (/^1\d{8,9}$/.test(d)) d = '0' + d; // 엑셀에서 앞자리 0이 빠진 경우
  return d;
}

function formatPhone_(digits) {
  if (/^\d{11}$/.test(digits)) return digits.replace(/(\d{3})(\d{4})(\d{4})/, '$1-$2-$3');
  if (/^\d{10}$/.test(digits)) return digits.replace(/(\d{3})(\d{3})(\d{4})/, '$1-$2-$3');
  return '';
}

function normName_(value) {
  return String(value || '').replace(/\s+/g, '').toLowerCase();
}

function normHeader_(value) {
  return String(value || '').replace(/\s+/g, '').toLowerCase();
}

function cellText_(value) {
  if (value === null || value === undefined) return '';
  if (Object.prototype.toString.call(value) === '[object Date]') {
    return Utilities.formatDate(value, tz_(), 'yyyy-MM-dd HH:mm:ss');
  }
  return String(value).trim();
}

function now_() {
  return Utilities.formatDate(new Date(), tz_(), 'yyyy-MM-dd HH:mm:ss');
}

function tz_() {
  return Session.getScriptTimeZone() || 'Asia/Seoul';
}

function columnLetter_(n) {
  let s = '';
  while (n > 0) {
    const m = (n - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

function getOrCreateAdminKey_() {
  const props = PropertiesService.getScriptProperties();
  let key = props.getProperty('ADMIN_KEY');
  if (!key) {
    key = Utilities.getUuid().replace(/-/g, '').slice(0, 10);
    props.setProperty('ADMIN_KEY', key);
  }
  return key;
}

function requireAdmin_(key) {
  const stored = PropertiesService.getScriptProperties().getProperty('ADMIN_KEY');
  if (!stored) throw new Error('관리자 키가 아직 없습니다. 시트 메뉴 > 체크인 관리 > 초기 설정을 실행해 주세요.');
  if (String(key || '') !== stored) throw new Error('관리자 키가 올바르지 않습니다.');
}

function withLock_(fn) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) throw new Error('접속이 몰리고 있습니다. 잠시 후 다시 시도해 주세요.');
  try {
    return fn();
  } finally {
    lock.releaseLock();
  }
}

function json_(data) {
  return ContentService.createTextOutput(JSON.stringify(data)).setMimeType(ContentService.MimeType.JSON);
}
