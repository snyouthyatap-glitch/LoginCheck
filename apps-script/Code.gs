/**
 * 행사 체크인 시스템 - Google Apps Script 백엔드 (여러 행사 지원)
 *
 * 1) 구글 시트 > 확장 프로그램 > Apps Script 에 이 파일 내용을 붙여넣고 저장
 * 2) 함수 목록에서 setup 을 한 번 실행 (권한 허용) → 관리자 PIN 이 표시됨
 *    PIN 을 원하는 숫자로 바꾸려면: 시트 메뉴 > 체크인 관리 > 관리자 PIN 바꾸기
 * 3) 배포 > 새 배포 > 웹 앱 (실행: 나 / 액세스 권한: 모든 사용자) → URL 을 config.js 에 입력
 * 4) 행사마다: 관리 페이지(admin.html) 또는 시트 메뉴 > 체크인 관리 > 새 행사 만들기
 *
 * 코드를 수정했다면: 배포 > 배포 관리 > 연필 > 버전 "새 버전" 으로 다시 배포 (URL 유지됨)
 */

const REGISTRY_SHEET = '행사목록';
const SUMMARY_SHEET = '요약';
const REGISTRY_HEADERS = ['행사ID', '행사이름', '시트ID(수정 금지)', '생성일시', '정원', '예비석'];
const CAPACITY_COL = 5; // 행사목록 시트의 정원 열 (비우거나 0 = 제한 없음)
const HOLD_COL = 6;     // 예비석: 명단에 없지만 올 사람을 위해 비워 두는 자리
const HOLD_SOURCE = '예비석';
const CAPACITY_MAX = 10000;

const VISIT = { RESERVED: '예약', WALKIN: '현장방문' };
const STATUS = { NONE: '미방문', IN: '방문', NOSHOW: '노쇼', CANCEL: '취소' }; // 취소 = 예약 취소 (정원·노쇼에서 제외)
const CHECK_NEEDED = '확인필요';

// 행사 시트의 열. 새 행사 시트는 이 순서로 만들어집니다.
// 기존 엑셀 명단을 붙여넣을 때는 헤더 이름(별칭 포함)으로 열을 찾으므로 순서가 달라도 됩니다.
const FIELDS = [
  { key: 'name', header: '이름', aliases: ['이름', '성명', '성함', 'name'] },
  { key: 'phone', header: '연락처', aliases: ['연락처', '전화번호', '휴대폰', '휴대폰번호', '핸드폰', '휴대전화', '전화', 'phone', 'mobile'] },
  { key: 'birth', header: '생년월일', aliases: ['생년월일', '생일', '출생일', 'birth', 'birthday'] },
  { key: 'gender', header: '성별', aliases: ['성별', 'gender', 'sex'] },
  { key: 'age', header: '나이', aliases: ['나이', '연령', '만나이', 'age'] },
  { key: 'visit', header: '방문형태', aliases: ['방문형태', '구분', '예약구분', '방문구분'] },
  { key: 'status', header: '상태', aliases: ['상태', '출석'] },
  { key: 'time', header: '체크인시간', aliases: ['체크인시간', '입장시간'] },
  { key: 'source', header: '경로', aliases: ['경로'] },
  { key: 'channel', header: '유입경로', aliases: ['유입경로', '알게된경로', '방문계기'] },
  { key: 'memo', header: '메모', aliases: ['메모', '비고'] },
];

// 현장방문 "어떻게 알고 오셨나요?" 선택지 (walkin.html 과 같은 순서)
const CHANNELS = ['센터 내 포스터', 'SNS', '지인 추천', '현장 진행되는 것을 보고', '기타'];
const AGE_BANDS = ['10세 미만', '10대', '20대', '30대', '40대', '50대', '60대', '70세 이상'];

// ================================================================ 웹 앱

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
    switch (body.action) {
      // 읽기 전용 요청은 잠금 없이 처리
      case 'event':
        return json_(publicEvent_(body.e));
      case 'events':
        requireAdmin_(body.key);
        return json_({ ok: true, events: listEventsWithCounts_() });
      case 'list':
        requireAdmin_(body.key);
        return json_(buildReport_(getEvent_(body.e)));
      default:
        return json_(withLock_(function () { return route_(body); }));
    }
  } catch (err) {
    return json_({ ok: false, error: err && err.message ? err.message : String(err) });
  }
}

function route_(body) {
  switch (body.action) {
    case 'checkin':
      return checkIn_(getEvent_(body.e), body);
    case 'walkin':
      return walkIn_(getEvent_(body.e), body);
    case 'create_event':
      requireAdmin_(body.key);
      return { ok: true, event: createEvent_(body.name, body.capacity) };
    case 'set_capacity':
      requireAdmin_(body.key);
      return setCapacity_(getEvent_(body.e), body.capacity, body.hold);
    case 'admin_add':
      requireAdmin_(body.key);
      return adminAdd_(getEvent_(body.e), body);
    case 'set_status':
      requireAdmin_(body.key);
      return setStatus_(getEvent_(body.e), body);
    case 'finalize':
      requireAdmin_(body.key);
      return finalize_(getEvent_(body.e));
    default:
      throw new Error('알 수 없는 요청입니다.');
  }
}

// ================================================================ 행사 (여러 행사 관리)

function registrySheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = ss.getSheetByName(REGISTRY_SHEET);
  if (!sheet) {
    sheet = ss.insertSheet(REGISTRY_SHEET, 0);
    sheet.getRange(1, 1, 1, REGISTRY_HEADERS.length).setValues([REGISTRY_HEADERS])
      .setFontWeight('bold').setBackground('#eef1f4');
    sheet.setFrozenRows(1);
    sheet.getRange(1, 1, sheet.getMaxRows(), 1).setNumberFormat('@');
  } else {
    // 정원·예비석 기능 이전에 만든 행사목록 시트에 열 헤더 추가
    [CAPACITY_COL, HOLD_COL].forEach(function (col) {
      if (!cellText_(sheet.getRange(1, col).getValue())) {
        sheet.getRange(1, col).setValue(REGISTRY_HEADERS[col - 1]).setFontWeight('bold').setBackground('#eef1f4');
      }
    });
  }
  return sheet;
}

function listEvents_() {
  const sheet = registrySheet_();
  const last = sheet.getLastRow();
  if (last < 2) return [];
  return sheet.getRange(2, 1, last - 1, REGISTRY_HEADERS.length).getValues()
    .map(function (v, i) {
      return {
        id: cellText_(v[0]), name: cellText_(v[1]), sheetId: Number(v[2]), createdAt: cellText_(v[3]),
        capacity: parseCapacity_(v[CAPACITY_COL - 1]), hold: parseCapacity_(v[HOLD_COL - 1]), registryRow: i + 2,
      };
    })
    .filter(function (ev) { return ev.id && ev.name; });
}

function sheetById_(sheetId) {
  return SpreadsheetApp.getActiveSpreadsheet().getSheets().filter(function (s) {
    return s.getSheetId() === sheetId;
  })[0] || null;
}

function getEvent_(id) {
  const key = String(id || '').trim();
  if (!key) throw new Error('행사 정보가 없습니다. 행사별 QR 코드로 다시 접속해 주세요.');
  const ev = listEvents_().filter(function (x) { return x.id === key; })[0];
  if (!ev) throw new Error('등록되지 않은 행사입니다. QR 코드를 다시 확인해 주세요.');
  const sheet = sheetById_(ev.sheetId);
  if (!sheet) throw new Error('"' + ev.name + '" 행사의 시트를 찾을 수 없습니다. 시트가 삭제되었는지 확인해 주세요.');
  ev.sheet = sheet;
  return ev;
}

function publicEvent_(id) {
  const ev = getEvent_(id);
  const cap = capacityInfo_(ev, openTable_(ev.sheet).rows);
  return { ok: true, event: { id: ev.id, name: ev.name, full: cap.full } };
}

// ================================================================ 정원

/** 정원 칸 값 → 숫자 (비어 있거나 숫자가 아니면 0 = 제한 없음) */
function parseCapacity_(v) {
  const n = Math.floor(Number(String(v == null ? '' : v).replace(/[^0-9.]/g, '')));
  return isFinite(n) && n > 0 ? n : 0;
}

function validCapacity_(v) {
  if (v === undefined || v === null || String(v).trim() === '') return 0;
  const s = String(v).trim();
  if (!/^\d+$/.test(s) || Number(s) > CAPACITY_MAX) {
    throw new Error('정원은 0~' + CAPACITY_MAX + ' 사이의 숫자로 입력해 주세요. (0 = 제한 없음)');
  }
  return Number(s);
}

/**
 * 정원 사용 인원 = 예약자(노쇼 제외, 자리 확보) + 입장한 현장방문자
 * 예약자가 노쇼로 확정되면 그 자리는 현장방문으로 받을 수 있게 풀림
 */
function capacityInfo_(ev, rows) {
  const capacity = ev.capacity || 0;
  const hold = capacity ? Math.min(ev.hold || 0, capacity) : 0;
  const used = rows.filter(function (r) {
    if (r.visit === VISIT.RESERVED) return r.status !== STATUS.NOSHOW && r.status !== STATUS.CANCEL;
    return r.status === STATUS.IN;
  }).length;
  // 예비석: 관리자가 "현장 추가" 로 넣은 사람만 예비석을 씀
  const holdUsed = rows.filter(function (r) {
    return r.source === HOLD_SOURCE && r.status === STATUS.IN;
  }).length;
  const holdLeft = Math.max(0, hold - holdUsed);
  const remaining = capacity ? Math.max(0, capacity - used) : null;
  // 일반 현장방문이 쓸 수 있는 자리 = 남은 자리 − 아직 안 온 예비석
  const openSeats = capacity ? Math.max(0, capacity - used - holdLeft) : null;
  return {
    capacity: capacity,
    used: used,
    remaining: remaining,
    hold: hold,
    holdUsed: holdUsed,
    holdLeft: holdLeft,
    openSeats: openSeats,
    full: capacity > 0 && openSeats <= 0,         // 일반 현장 등록 마감
    totalFull: capacity > 0 && remaining <= 0,    // 예비석까지 모두 참
  };
}

function setCapacity_(ev, raw, rawHold) {
  const capacity = validCapacity_(raw);
  const hold = validCapacity_(rawHold);
  if (capacity && hold > capacity) throw new Error('예비석은 정원보다 많을 수 없습니다.');
  const registry = registrySheet_();
  registry.getRange(ev.registryRow, CAPACITY_COL).setValue(capacity || '');
  registry.getRange(ev.registryRow, HOLD_COL).setValue(hold || '');
  ev.capacity = capacity;
  ev.hold = hold;
  try {
    writeSummarySheet_();
  } catch (err) {
    // 요약 시트 갱신 실패는 정원 저장에 영향을 주지 않음
  }
  return { ok: true, capacity: capacityInfo_(ev, openTable_(ev.sheet).rows) };
}

function listEventsWithCounts_() {
  return listEvents_().reverse().map(function (ev) {
    const sheet = sheetById_(ev.sheetId);
    const out = { id: ev.id, name: ev.name, createdAt: ev.createdAt, capacity: ev.capacity, sheetName: sheet ? sheet.getName() : '(시트 없음)' };
    if (sheet) {
      try {
        const s = summarize_(openTable_(sheet).rows);
        out.reservedTotal = s.reservedTotal;
        out.attended = s.attended;
      } catch (err) {
        out.error = err.message;
      }
    }
    return out;
  });
}

function createEvent_(rawName, rawCapacity) {
  const name = String(rawName || '').trim().replace(/\s+/g, ' ');
  if (!name || name.length > 50) throw new Error('행사 이름을 1~50자로 입력해 주세요.');
  const capacity = validCapacity_(rawCapacity);
  if (listEvents_().some(function (ev) { return ev.name === name; })) {
    throw new Error('같은 이름의 행사가 이미 있습니다. 이름에 날짜 등을 붙여 구분해 주세요.');
  }
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.insertSheet(uniqueSheetName_(name), ss.getSheets().length);
  sheet.getRange(1, 1, 1, FIELDS.length).setValues([FIELDS.map(function (f) { return f.header; })]);
  formatEventSheet_(sheet, openTable_(sheet).cols);

  const id = newEventId_();
  const registry = registrySheet_();
  registry.getRange(registry.getLastRow() + 1, 1, 1, REGISTRY_HEADERS.length)
    .setValues([[id, name, sheet.getSheetId(), now_(), capacity || '', '']]);
  writeSummarySheet_();
  return { id: id, name: name, sheetName: sheet.getName(), capacity: capacity };
}

function uniqueSheetName_(name) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const base = name.replace(/[\[\]\*\?\/\\:]/g, ' ').trim().slice(0, 90) || '행사';
  let candidate = base;
  for (let i = 2; ss.getSheetByName(candidate); i++) candidate = base + ' (' + i + ')';
  return candidate;
}

function newEventId_() {
  const chars = 'abcdefghjkmnpqrstuvwxyz23456789';
  const used = listEvents_().map(function (ev) { return ev.id; });
  let id;
  do {
    id = chars.charAt(Math.floor(Math.random() * 23)); // 첫 글자는 영문 (숫자로 인식되지 않게)
    for (let i = 0; i < 5; i++) id += chars.charAt(Math.floor(Math.random() * chars.length));
  } while (used.indexOf(id) >= 0);
  return id;
}

// ================================================================ 방문자 동작

/** QR 1: 예약자 체크인 (이름 + 연락처 뒷 4자리). 명단에 있으면 방문 처리, 없으면 확인필요로 추가. */
function checkIn_(ev, body) {
  const name = String(body.name || '').trim().replace(/\s+/g, ' ');
  const last4 = String(body.phone4 || '').replace(/\D/g, '');
  if (!name || name.length > 30) throw new Error('이름을 정확히 입력해 주세요.');
  if (!/^\d{4}$/.test(last4)) throw new Error('연락처 뒷 4자리를 입력해 주세요.');
  const input = { name: name };

  const table = openTable_(ev.sheet);
  const sameName = table.rows.filter(function (r) { return normName_(r.name) === normName_(name); });
  const hits = sameName.filter(function (r) { return normPhone_(r.phone).slice(-4) === last4; });
  // 같은 이름·뒷자리가 여러 줄이면 아직 방문하지 않은 예약 줄을 우선
  const match = hits.filter(function (r) { return r.visit === VISIT.RESERVED && r.status !== STATUS.IN; })[0] ||
    hits.filter(function (r) { return r.status !== STATUS.IN; })[0] || hits[0];
  if (match) return markVisited_(table, match, input, 'QR체크인');

  const hasSameName = sameName.some(function (r) { return r.visit === VISIT.RESERVED; });
  const time = now_();
  appendRow_(table, {
    name: name,
    phone: '뒷자리 ' + last4,
    visit: VISIT.WALKIN,
    status: STATUS.IN,
    time: time,
    source: 'QR체크인',
    memo: CHECK_NEEDED + ': ' + (hasSameName ? '같은 이름의 예약자 있음(뒷자리 다름)' : '예약 명단에 없음'),
  });
  return { ok: true, result: 'not_on_list', name: name, type: CHECK_NEEDED, time: time, no: countVisited_(table) + 1 };
}

/** QR 2: 현장방문 등록. 이미 명단에 있으면 그 행을 체크인, 아니면 현장방문으로 추가. */
function walkIn_(ev, body) {
  const input = validateInput_(body);
  if (!input.channel) throw new Error('어떻게 알고 오셨는지 선택해 주세요.');
  const table = openTable_(ev.sheet);
  const match = findByPhone_(table.rows, input.phone);
  if (match) return markVisited_(table, match, input, '현장방문QR');

  // 명단에 없는 새 현장방문자만 정원 확인 (예약자 체크인은 항상 가능)
  if (capacityInfo_(ev, table.rows).full) {
    return { ok: false, full: true, error: '정원이 모두 찼습니다. 현장 등록이 마감되었습니다.' };
  }

  const time = now_();
  appendRow_(table, {
    name: input.name,
    phone: formatPhone_(input.phone),
    birth: input.birth,
    gender: input.gender,
    age: input.age,
    visit: VISIT.WALKIN,
    status: STATUS.IN,
    time: time,
    source: '현장방문QR',
    channel: input.channel,
    memo: '',
  });
  return { ok: true, result: 'registered', name: input.name, type: VISIT.WALKIN, time: time, no: countVisited_(table) + 1 };
}

/**
 * 관리자 "현장 추가": 예비석 손님 등 운영진이 직접 등록. 정원과 관계없이 등록됨 (운영진 판단).
 * 연락처·생년월일·성별은 선택. 연락처가 명단에 있으면 그 사람을 입장 처리.
 */
function adminAdd_(ev, body) {
  const name = String(body.name || '').trim().replace(/\s+/g, ' ');
  if (!name || name.length > 30) throw new Error('이름을 입력해 주세요.');
  const phone = normPhone_(body.phone);
  if (phone && !/^01[016789]\d{7,8}$/.test(phone)) throw new Error('휴대폰 번호를 정확히 입력해 주세요. 모르면 비워 두세요.');
  const birth = body.birth ? normBirth_(String(body.birth).replace(/\D/g, '')) : '';
  if (body.birth && !birth) throw new Error('생년월일 8자리를 정확히 입력해 주세요. 모르면 비워 두세요.');
  const gender = normGender_(body.gender);
  const memo = String(body.memo || '').trim().slice(0, 100);
  const useHold = body.hold !== false;

  const table = openTable_(ev.sheet);
  const match = phone ? findByPhone_(table.rows, phone) : null;
  if (match) {
    const res = markVisited_(table, match, { name: name, birth: birth, gender: gender, channel: '' }, '관리자');
    return res;
  }
  const time = now_();
  appendRow_(table, {
    name: name,
    phone: formatPhone_(phone),
    birth: birth,
    gender: gender,
    age: birth ? ageFromBirth_(birth) : '',
    visit: VISIT.WALKIN,
    status: STATUS.IN,
    time: time,
    source: useHold ? HOLD_SOURCE : '관리자',
    channel: useHold ? HOLD_SOURCE : '',
    memo: memo,
  });
  const after = openTable_(ev.sheet);
  return { ok: true, result: 'registered', name: name, time: time, capacity: capacityInfo_(ev, after.rows) };
}

function markVisited_(table, row, input, source) {
  if (row.status === STATUS.IN) {
    return { ok: true, result: 'already', name: input.name, type: row.visit, time: row.time };
  }
  const notes = row.memo ? [row.memo] : [];
  if (normName_(row.name) !== normName_(input.name)) notes.push('입력 이름 다름: ' + input.name);
  if (row.status === STATUS.NOSHOW) notes.push('노쇼 확정 후 입장');
  if (row.status === STATUS.CANCEL) notes.push('예약 취소 후 입장');

  const changes = {
    visit: row.visit,
    status: STATUS.IN,
    time: now_(),
    source: source,
    memo: notes.join(' / '),
  };
  // 예약 명단에 비어 있던 정보는 방문자가 입력한 값으로 채움
  if (!row.birth && input.birth) changes.birth = input.birth;
  if (!row.gender && input.gender) changes.gender = input.gender;
  const age = ageFromBirth_(changes.birth || row.birth);
  if (age !== '') changes.age = age;
  if (input.channel && !row.channel) changes.channel = input.channel;
  updateRow_(table, row.rowNum, changes);
  return { ok: true, result: 'checked_in', name: input.name, type: row.visit, time: changes.time, no: countVisited_(table) };
}

/** 지금까지 입장한 인원 수 (입장 번호로 사용) */
function countVisited_(table) {
  return table.rows.filter(function (r) { return r.status === STATUS.IN; }).length;
}

// ================================================================ 관리자 동작

function setStatus_(ev, body) {
  const allowed = [STATUS.IN, STATUS.NONE, STATUS.NOSHOW, STATUS.CANCEL];
  if (allowed.indexOf(body.status) < 0) throw new Error('잘못된 상태 값입니다.');
  const table = openTable_(ev.sheet);
  const row = table.rows.filter(function (r) { return r.rowNum === Number(body.row); })[0];
  if (!row || normPhone_(row.phone) !== normPhone_(body.phone)) {
    throw new Error('시트가 바뀌었습니다. 새로고침 후 다시 시도해 주세요.');
  }
  if (body.status === STATUS.CANCEL && row.visit !== VISIT.RESERVED) {
    throw new Error('예약 취소는 예약자만 할 수 있습니다. 현장방문자는 입장 취소를 사용해 주세요.');
  }
  updateRow_(table, row.rowNum, {
    status: body.status,
    time: body.status === STATUS.IN ? now_() : '',
    source: body.status === STATUS.IN ? '관리자' : row.source,
  });
  return { ok: true };
}

/** 행사 종료 후: 예약자 중 미방문 → 노쇼 */
function finalize_(ev) {
  const table = openTable_(ev.sheet);
  let count = 0;
  table.rows.forEach(function (r) {
    if (r.visit === VISIT.RESERVED && r.status === STATUS.NONE) {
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

function buildReport_(ev) {
  const rows = openTable_(ev.sheet).rows;
  return {
    ok: true,
    event: { id: ev.id, name: ev.name, sheetName: ev.sheet.getName() },
    summary: summarize_(rows),
    capacity: capacityInfo_(ev, rows),
    rows: rows.map(function (r) {
      return {
        row: r.rowNum, name: r.name, phone: formatPhone_(normPhone_(r.phone)) || r.phone,
        birth: r.birth, age: r.age, gender: r.gender, visit: r.visit, status: r.status,
        time: r.time, source: r.source, channel: r.channel, memo: r.memo,
        needsCheck: r.memo.indexOf(CHECK_NEEDED) === 0,
      };
    }),
    updatedAt: now_(),
  };
}

function summarize_(rows) {
  const cancelled = rows.filter(function (r) { return r.visit === VISIT.RESERVED && r.status === STATUS.CANCEL; }).length;
  // 예약 취소한 사람은 예약 인원·노쇼·참석률 계산에서 뺌
  const reserved = rows.filter(function (r) { return r.visit === VISIT.RESERVED && r.status !== STATUS.CANCEL; });
  const reservedVisited = reserved.filter(function (r) { return r.status === STATUS.IN; }).length;
  const attendees = rows.filter(function (r) { return r.status === STATUS.IN; });

  const gender = { '남': 0, '여': 0, '미입력': 0 };
  const ages = {};
  AGE_BANDS.concat(['미입력']).forEach(function (b) { ages[b] = 0; });
  attendees.forEach(function (r) {
    gender[r.gender || '미입력']++;
    ages[ageBand_(r.age) || '미입력']++;
  });

  return {
    reservedTotal: reserved.length,
    cancelled: cancelled,
    reservedVisited: reservedVisited,
    noShow: reserved.length - reservedVisited,
    walkIn: rows.filter(function (r) { return r.visit === VISIT.WALKIN && r.status === STATUS.IN; }).length,
    needCheck: rows.filter(function (r) { return r.memo.indexOf(CHECK_NEEDED) === 0; }).length,
    attended: attendees.length,
    rate: reserved.length ? Math.round((reservedVisited / reserved.length) * 1000) / 10 : 0,
    gender: gender,
    ages: AGE_BANDS.concat(['미입력']).map(function (b) { return { name: b, count: ages[b] }; }),
    channels: countChannels_(rows),
  };
}

/** 현장방문자의 유입경로별 인원 ("기타: …" 는 기타로 묶음) */
function countChannels_(rows) {
  const counts = {};
  CHANNELS.forEach(function (c) { counts[c] = 0; });
  rows.forEach(function (r) {
    if (r.visit !== VISIT.WALKIN || !r.channel) return;
    const key = r.channel.indexOf('기타') === 0 ? '기타' : r.channel;
    counts[key] = (counts[key] || 0) + 1;
  });
  return CHANNELS.concat(Object.keys(counts).filter(function (k) { return CHANNELS.indexOf(k) < 0; }))
    .map(function (k) { return { name: k, count: counts[k] }; });
}

// ================================================================ 시트 메뉴

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('체크인 관리')
    .addItem('새 행사 만들기', 'menuCreateEvent')
    .addItem('현재 행사 시트 명단 정리', 'menuTidyCurrentSheet')
    .addItem('현재 행사 노쇼 확정 (행사 종료 후)', 'menuFinalizeCurrentSheet')
    .addItem('요약 시트 갱신', 'refreshSummary')
    .addSeparator()
    .addItem('초기 설정', 'setup')
    .addItem('관리자 PIN 보기', 'showAdminPin')
    .addItem('관리자 PIN 바꾸기', 'changeAdminPin')
    .addToUi();
}

/** 처음 한 번: 행사목록 시트와 관리자 PIN 만들기 */
function setup() {
  registrySheet_();
  const pin = getOrCreateAdminPin_();
  writeSummarySheet_();
  SpreadsheetApp.getUi().alert(
    '초기 설정 완료\n\n' +
    '관리자 PIN: ' + pin + '\n(관리 페이지 로그인에 사용합니다. 메뉴 > 체크인 관리 > 관리자 PIN 바꾸기 에서 원하는 숫자로 바꿀 수 있습니다.)\n\n' +
    '다음 단계\n' +
    '1) 배포 > 새 배포 > 웹 앱 (액세스 권한: 모든 사용자) → URL 을 config.js 에 입력\n' +
    '2) 관리 페이지 또는 메뉴 > 체크인 관리 > 새 행사 만들기'
  );
}

function menuCreateEvent() {
  const ui = SpreadsheetApp.getUi();
  const res = ui.prompt('새 행사 만들기', '행사 이름을 입력하세요 (예: 2027 신년 설명회 1/10)', ui.ButtonSet.OK_CANCEL);
  if (res.getSelectedButton() !== ui.Button.OK) return;
  const ev = withLock_(function () { return createEvent_(res.getResponseText()); });
  SpreadsheetApp.getActiveSpreadsheet().getSheetByName(ev.sheetName).activate();
  ui.alert(
    '"' + ev.name + '" 행사를 만들었습니다.\n\n' +
    '· 시트: ' + ev.sheetName + '\n· 행사ID: ' + ev.id + '\n\n' +
    '예약 명단이 있으면 이 시트 2행부터 이름 / 연락처 (생년월일 / 성별은 있으면) 를 붙여넣고\n' +
    '메뉴 > 체크인 관리 > 현재 행사 시트 명단 정리 를 실행하세요.\n\n' +
    'QR 코드는 관리 페이지에서 이 행사를 고르면 나옵니다.'
  );
}

function menuTidyCurrentSheet() {
  const ui = SpreadsheetApp.getUi();
  const ev = eventOfActiveSheet_();
  const count = withLock_(function () { return tidySheet_(ev.sheet); });
  ui.alert('"' + ev.name + '" 명단 ' + count + '명을 정리했습니다.\n(연락처 형식 통일, 생년월일 → 나이 계산, 빈 방문형태는 "예약", 빈 상태는 "미방문")');
}

function menuFinalizeCurrentSheet() {
  const ui = SpreadsheetApp.getUi();
  const ev = eventOfActiveSheet_();
  const answer = ui.alert('노쇼 확정', '"' + ev.name + '" 예약자 중 아직 방문하지 않은 사람을 모두 "노쇼"로 표시합니다. 진행할까요?', ui.ButtonSet.YES_NO);
  if (answer !== ui.Button.YES) return;
  const result = withLock_(function () { return finalize_(ev); });
  ui.alert(result.noShowMarked + '명을 노쇼로 표시했습니다. "요약" 시트를 확인하세요.');
}

function eventOfActiveSheet_() {
  const active = SpreadsheetApp.getActiveSheet();
  const ev = listEvents_().filter(function (x) { return x.sheetId === active.getSheetId(); })[0];
  if (!ev) throw new Error('지금 열린 시트는 행사 시트가 아닙니다. 행사 시트 탭을 먼저 선택해 주세요.');
  ev.sheet = active;
  return ev;
}

/** 붙여넣은 예약 명단 정리 */
function tidySheet_(sheet) {
  const table = openTable_(sheet);
  table.rows.forEach(function (r) {
    const changes = {};
    const phone = formatPhone_(normPhone_(r.phone));
    if (phone && phone !== String(r.raw.phone)) changes.phone = phone;
    if (r.birth && r.birth !== String(r.raw.birth)) changes.birth = r.birth;
    if (r.gender && r.gender !== String(r.raw.gender)) changes.gender = r.gender;
    if (r.age !== '' && String(r.age) !== String(r.raw.age)) changes.age = r.age;
    if (r.visit !== String(r.raw.visit)) changes.visit = r.visit;
    if (r.status !== String(r.raw.status)) changes.status = r.status;
    if (Object.keys(changes).length) updateRow_(table, r.rowNum, changes);
  });
  formatEventSheet_(sheet, table.cols);
  return table.rows.length;
}

function refreshSummary() {
  writeSummarySheet_();
}

function showAdminPin() {
  SpreadsheetApp.getUi().alert('관리자 PIN: ' + getOrCreateAdminPin_());
}

function changeAdminPin() {
  const ui = SpreadsheetApp.getUi();
  const res = ui.prompt('관리자 PIN 바꾸기', '새 PIN 을 숫자 ' + PIN_MIN + '~' + PIN_MAX + '자리로 입력하세요.', ui.ButtonSet.OK_CANCEL);
  if (res.getSelectedButton() !== ui.Button.OK) return;
  const pin = res.getResponseText().trim();
  if (!isValidPin_(pin)) {
    ui.alert('PIN 은 숫자 ' + PIN_MIN + '~' + PIN_MAX + '자리여야 합니다. 다시 시도해 주세요.');
    return;
  }
  PropertiesService.getScriptProperties().setProperty('ADMIN_KEY', pin);
  CacheService.getScriptCache().remove(PIN_FAIL_KEY);
  ui.alert('관리자 PIN 을 ' + pin + ' 으로 바꿨습니다.\n이미 로그인한 관리 페이지는 새 PIN 으로 다시 로그인해야 합니다.');
}

/** 요약 시트: 행사별 한 줄씩 */
function writeSummarySheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName(SUMMARY_SHEET) || ss.insertSheet(SUMMARY_SHEET, 1);
  const head = ['행사이름', '생성일시', '정원', '정원 사용', '예비석', '예비석 사용', '예약', '예약 취소', '예약 실참', '노쇼·미방문', '참석률(%)', '현장방문', '확인필요', '총 실참', '남', '여']
    .concat(AGE_BANDS).concat(CHANNELS.map(function (c) { return '유입: ' + c; }));
  const lines = [head];
  listEvents_().forEach(function (ev) {
    const s = sheetById_(ev.sheetId);
    if (!s) return;
    const rows = openTable_(s).rows;
    const sum = summarize_(rows);
    const cap = capacityInfo_(ev, rows);
    lines.push([ev.name, ev.createdAt, cap.capacity || '제한 없음', cap.used, cap.hold, cap.holdUsed, sum.reservedTotal, sum.cancelled, sum.reservedVisited, sum.noShow, sum.rate, sum.walkIn,
      sum.needCheck, sum.attended, sum.gender['남'], sum.gender['여']]
      .concat(sum.ages.slice(0, AGE_BANDS.length).map(function (a) { return a.count; }))
      .concat(sum.channels.slice(0, CHANNELS.length).map(function (c) { return c.count; })));
  });
  sheet.clear();
  sheet.getRange(1, 1, lines.length, head.length).setValues(lines);
  sheet.getRange(1, 1, 1, head.length).setFontWeight('bold').setBackground('#eef1f4');
  sheet.getRange(lines.length + 2, 1).setValue('갱신 시각: ' + now_());
  sheet.setFrozenRows(1);
  sheet.setColumnWidth(1, 200);
}

function formatEventSheet_(sheet, cols) {
  const rows = sheet.getMaxRows();
  sheet.getRange(1, cols.phone + 1, rows, 1).setNumberFormat('@');
  sheet.getRange(1, cols.birth + 1, rows, 1).setNumberFormat('@');
  sheet.getRange(1, cols.time + 1, rows, 1).setNumberFormat('@');
  sheet.setFrozenRows(1);
  sheet.getRange(1, 1, 1, sheet.getLastColumn()).setFontWeight('bold').setBackground('#eef1f4');
  sheet.setColumnWidth(cols.memo + 1, 260);

  const range = sheet.getRange(2, 1, rows - 1, sheet.getLastColumn());
  const L = function (key) { return '$' + columnLetter_(cols[key] + 1) + '2'; };
  const ours = ['"' + CHECK_NEEDED + '"', '"' + STATUS.NOSHOW + '"', '"' + STATUS.CANCEL + '"', '"' + STATUS.IN + '"', '"' + VISIT.WALKIN + '"'];
  const kept = sheet.getConditionalFormatRules().filter(function (rule) {
    const cond = rule.getBooleanCondition();
    const text = cond ? cond.getCriteriaValues().join('') : '';
    return !ours.some(function (m) { return text.indexOf(m) >= 0; });
  });
  const rule = function (formula, color) {
    return SpreadsheetApp.newConditionalFormatRule().whenFormulaSatisfied(formula).setBackground(color).setRanges([range]).build();
  };
  sheet.setConditionalFormatRules(kept.concat([
    rule('=LEFT(' + L('memo') + ',4)="' + CHECK_NEEDED + '"', '#fff1c2'), // 노랑: 확인필요
    rule('=' + L('status') + '="' + STATUS.NOSHOW + '"', '#f9d6d5'),         // 빨강: 노쇼
    rule('=' + L('status') + '="' + STATUS.CANCEL + '"', '#e6e6e6'),         // 회색: 예약 취소
    rule('=' + L('visit') + '="' + VISIT.WALKIN + '"', '#dbe8f7'),          // 파랑: 현장방문
    rule('=' + L('status') + '="' + STATUS.IN + '"', '#dcefe2'),            // 초록: 예약 방문
  ]));
}

// ================================================================ 시트 읽기/쓰기

function openTable_(sheet) {
  const cols = ensureColumns_(sheet);
  const lastRow = sheet.getLastRow();
  const width = sheet.getLastColumn();
  const values = lastRow >= 2 ? sheet.getRange(2, 1, lastRow - 1, width).getValues() : [];
  const rows = [];
  values.forEach(function (v, i) {
    const get = function (key) { return v[cols[key]]; };
    const name = cellText_(get('name'));
    const phone = cellText_(get('phone'));
    if (!name && !phone) return;
    const birth = normBirth_(get('birth'));
    const ageCell = cellText_(get('age'));
    const age = birth ? ageFromBirth_(birth) : (/^\d{1,3}$/.test(ageCell) ? Number(ageCell) : '');
    rows.push({
      rowNum: i + 2,
      name: name,
      phone: phone,
      birth: birth || cellText_(get('birth')),
      gender: normGender_(get('gender')),
      age: age,
      visit: normVisit_(get('visit')),
      status: cellText_(get('status')) || STATUS.NONE,
      time: cellText_(get('time')),
      source: cellText_(get('source')),
      channel: cellText_(get('channel')),
      memo: cellText_(get('memo')),
      raw: { phone: get('phone'), birth: get('birth'), gender: get('gender'), age: get('age'), visit: get('visit'), status: get('status') },
    });
  });
  return { sheet: sheet, cols: cols, rows: rows };
}

/** 헤더에서 각 열 위치를 찾고, 없는 열은 오른쪽 끝에 추가 */
function ensureColumns_(sheet) {
  const width = Math.max(1, sheet.getLastColumn());
  const header = sheet.getRange(1, 1, 1, width).getValues()[0];
  const cols = {};
  FIELDS.forEach(function (f) {
    const idx = findColumn_(header, f);
    if (idx) cols[f.key] = idx - 1;
  });
  if (cols.name === undefined || cols.phone === undefined) {
    throw new Error('"' + sheet.getName() + '" 시트 1행에 "이름"과 "연락처" 열이 필요합니다.');
  }
  let next = sheet.getLastColumn();
  FIELDS.forEach(function (f) {
    if (cols[f.key] !== undefined) return;
    sheet.getRange(1, next + 1).setValue(f.header);
    cols[f.key] = next;
    next++;
  });
  return cols;
}

function findColumn_(headerRow, field) {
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
  ['phone', 'birth', 'time'].forEach(function (key) {
    table.sheet.getRange(rowNum, table.cols[key] + 1).setNumberFormat('@');
  });
  table.sheet.getRange(rowNum, 1, 1, width).setValues([line]);
}

function findByPhone_(rows, phone) {
  // 같은 번호가 여러 줄이면 아직 방문하지 않은 줄을 우선
  const hits = rows.filter(function (r) { return normPhone_(r.phone) === phone; });
  return hits.filter(function (r) { return r.status !== STATUS.IN; })[0] || hits[0] || null;
}

// ================================================================ 입력값 / 형식

function validateInput_(body) {
  const name = String(body.name || '').trim().replace(/\s+/g, ' ');
  const phone = normPhone_(body.phone);
  const birth = normBirth_(String(body.birth || '').replace(/\D/g, ''));
  const gender = normGender_(body.gender);
  const channel = String(body.channel || '').trim().slice(0, 50);
  if (!name || name.length > 30) throw new Error('이름을 정확히 입력해 주세요.');
  if (!/^01[016789]\d{7,8}$/.test(phone)) throw new Error('휴대폰 번호를 정확히 입력해 주세요. (예: 010-1234-5678)');
  if (!birth) throw new Error('생년월일 8자리를 정확히 입력해 주세요. (예: 19900101)');
  if (!gender) throw new Error('성별을 선택해 주세요.');
  return { name: name, phone: phone, birth: birth, gender: gender, age: ageFromBirth_(birth), channel: channel };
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

/** 생년월일 → 'YYYY-MM-DD' (날짜 셀, 19900101, 1990.01.01, 900101 등). 올바르지 않으면 '' */
function normBirth_(value) {
  if (value === null || value === undefined || value === '') return '';
  let y, m, d;
  if (Object.prototype.toString.call(value) === '[object Date]') {
    const s = Utilities.formatDate(value, tz_(), 'yyyyMMdd');
    y = +s.slice(0, 4); m = +s.slice(4, 6); d = +s.slice(6, 8);
  } else {
    const digits = String(value).replace(/\D/g, '');
    if (digits.length === 8) {
      y = +digits.slice(0, 4); m = +digits.slice(4, 6); d = +digits.slice(6, 8);
    } else if (digits.length === 6) {
      const yy = +digits.slice(0, 2);
      const thisYY = new Date().getFullYear() % 100;
      y = (yy > thisYY ? 1900 : 2000) + yy; m = +digits.slice(2, 4); d = +digits.slice(4, 6);
    } else {
      return '';
    }
  }
  const date = new Date(y, m - 1, d);
  if (date.getFullYear() !== y || date.getMonth() !== m - 1 || date.getDate() !== d) return '';
  if (y < 1900 || date > new Date()) return '';
  return y + '-' + String(m).padStart(2, '0') + '-' + String(d).padStart(2, '0');
}

/** 만 나이 */
function ageFromBirth_(birth) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(birth || '');
  if (!m) return '';
  const today = Utilities.formatDate(new Date(), tz_(), 'yyyy-MM-dd').split('-').map(Number);
  let age = today[0] - Number(m[1]);
  if (today[1] < Number(m[2]) || (today[1] === Number(m[2]) && today[2] < Number(m[3]))) age--;
  return age;
}

function ageBand_(age) {
  if (age === '' || age === null || age === undefined || isNaN(age)) return '';
  if (age < 10) return '10세 미만';
  if (age >= 70) return '70세 이상';
  return Math.floor(age / 10) * 10 + '대';
}

function normGender_(value) {
  const v = String(value || '').trim().toLowerCase();
  if (['남', '남자', '남성', 'm', 'male'].indexOf(v) >= 0) return '남';
  if (['여', '여자', '여성', 'f', 'female'].indexOf(v) >= 0) return '여';
  return '';
}

function normVisit_(value) {
  const v = String(value || '').replace(/\s+/g, '');
  if (/현장/.test(v)) return VISIT.WALKIN;
  return VISIT.RESERVED; // 비어 있거나 '예약', '사전등록' 등은 예약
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

// ================================================================ 보안 / 공통

// 관리자 PIN. 틀린 시도가 PIN_MAX_FAILS 번 쌓이면 PIN_LOCK_SECONDS 동안 관리자 기능 전체를 잠급니다.
const PIN_MIN = 4;
const PIN_MAX = 8;
const PIN_MAX_FAILS = 10;
const PIN_LOCK_SECONDS = 600;
const PIN_FAIL_KEY = 'admin_pin_fails';

function isValidPin_(pin) {
  return new RegExp('^\\d{' + PIN_MIN + ',' + PIN_MAX + '}$').test(String(pin));
}

function getOrCreateAdminPin_() {
  const props = PropertiesService.getScriptProperties();
  let pin = props.getProperty('ADMIN_KEY');
  if (!isValidPin_(pin)) {
    // 처음이거나 예전 영문·숫자 혼합 값이 남아 있으면 6자리 숫자 PIN 으로 새로 만듦
    pin = String(Math.floor(100000 + Math.random() * 900000));
    props.setProperty('ADMIN_KEY', pin);
  }
  return pin;
}

function requireAdmin_(key) {
  const stored = PropertiesService.getScriptProperties().getProperty('ADMIN_KEY');
  if (!stored) throw new Error('관리자 PIN 이 아직 없습니다. Apps Script 에서 setup 을 실행해 주세요.');
  const cache = CacheService.getScriptCache();
  const fails = Number(cache.get(PIN_FAIL_KEY) || 0);
  if (fails >= PIN_MAX_FAILS) {
    throw new Error('PIN 을 여러 번 틀려 ' + PIN_LOCK_SECONDS / 60 + '분 동안 잠겼습니다. 잠시 후 다시 시도해 주세요.');
  }
  if (String(key || '') !== stored) {
    cache.put(PIN_FAIL_KEY, String(fails + 1), PIN_LOCK_SECONDS);
    const left = PIN_MAX_FAILS - fails - 1;
    if (left <= 0) throw new Error('PIN 을 여러 번 틀려 ' + PIN_LOCK_SECONDS / 60 + '분 동안 잠겼습니다. 잠시 후 다시 시도해 주세요.');
    throw new Error('관리자 PIN 이 올바르지 않습니다.' + (left <= 3 ? ' (' + left + '번 더 틀리면 잠깁니다)' : ''));
  }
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
