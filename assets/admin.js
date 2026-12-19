(function () {
  const C = window.Checkin;
  const KEY_STORE = 'checkin_admin_key';
  const EVENT_STORE = 'checkin_admin_event';
  const REFRESH_MS = 20000;

  const FILTERS = [
    { id: 'all', label: '전체', test: function () { return true; } },
    { id: 'in', label: '방문', test: function (r) { return r.status === '방문'; } },
    { id: 'noshow', label: '노쇼·미방문', test: function (r) { return r.visit === '예약' && r.status !== '방문' && r.status !== '취소'; } },
    { id: 'reserved', label: '예약', test: function (r) { return r.visit === '예약'; } },
    { id: 'walkin', label: '현장방문', test: function (r) { return r.visit === '현장방문'; } },
    { id: 'check', label: '확인필요', test: function (r) { return r.needsCheck; } },
    { id: 'cancel', label: '예약 취소', test: function (r) { return r.status === '취소'; } },
  ];

  const state = {
    key: localStorage.getItem(KEY_STORE) || '',
    events: [],
    eventId: new URLSearchParams(location.search).get('e') || localStorage.getItem(EVENT_STORE) || '',
    event: null,
    rows: [],
    filter: 'all',
    query: '',
    timer: null,
  };
  const $ = function (id) { return document.getElementById(id); };
  const esc = C.escapeHtml;

  document.querySelectorAll('[data-site-name]').forEach(function (el) {
    el.textContent = C.config.SITE_NAME || '행사 체크인';
  });

  // ---------- 로그인 ----------
  const loginForm = $('login-form');
  loginForm.addEventListener('submit', async function (e) {
    e.preventDefault();
    const err = loginForm.querySelector('.form-error');
    err.hidden = true;
    state.key = loginForm.elements.key.value.replace(/\D/g, '');
    if (!/^\d{4,8}$/.test(state.key)) {
      err.textContent = 'PIN 은 숫자 4~8자리입니다.';
      err.hidden = false;
      return;
    }
    try {
      await loadEvents();
      localStorage.setItem(KEY_STORE, state.key);
      showApp();
    } catch (ex) {
      err.textContent = ex.message;
      err.hidden = false;
    }
  });

  $('logout').addEventListener('click', function () {
    localStorage.removeItem(KEY_STORE);
    location.href = location.pathname;
  });

  function showApp() {
    $('login').hidden = true;
    $('app').hidden = false;
    clearInterval(state.timer);
    state.timer = setInterval(function () {
      if (!document.hidden && state.eventId) loadReport().catch(showError);
    }, REFRESH_MS);
  }

  // ---------- 행사 목록 / 선택 ----------
  async function loadEvents() {
    const data = await C.api({ action: 'events', key: state.key });
    state.events = data.events;
    renderEventSelect();
    const exists = state.events.some(function (ev) { return ev.id === state.eventId; });
    if (!exists) state.eventId = state.events.length ? state.events[0].id : '';
    await selectEvent(state.eventId).catch(showError);
  }

  function renderEventSelect() {
    $('event-select').innerHTML = state.events.map(function (ev) {
      return '<option value="' + esc(ev.id) + '">' + esc(ev.name) + '</option>';
    }).join('');
    $('event-select').hidden = !state.events.length;
  }

  async function selectEvent(id) {
    state.eventId = id;
    $('no-events').hidden = !!id;
    $('event-view').hidden = !id;
    $('finalize').disabled = !id;
    $('export').disabled = !id;
    $('refresh').disabled = !id;
    $('capacity-btn').disabled = !id;
    $('add-btn').disabled = !id;
    if (!id) {
      $('updated').textContent = '';
      return;
    }
    $('event-select').value = id;
    localStorage.setItem(EVENT_STORE, id);
    history.replaceState(null, '', location.pathname + '?e=' + encodeURIComponent(id));
    state.filter = 'all';
    await loadReport();
    renderQr();
  }

  $('event-select').addEventListener('change', function (e) {
    notice('', '');
    selectEvent(e.target.value).catch(showError);
  });

  // ---------- 새 행사 ----------
  const dialog = $('new-dialog');
  const newForm = $('new-form');
  function openNew() {
    newForm.reset();
    newForm.querySelector('.form-error').hidden = true;
    dialog.showModal();
    newForm.elements.name.focus();
  }
  $('new-event').addEventListener('click', openNew);
  document.querySelectorAll('[data-open-new]').forEach(function (b) { b.addEventListener('click', openNew); });
  $('new-cancel').addEventListener('click', function () { dialog.close(); });

  newForm.addEventListener('submit', async function (e) {
    e.preventDefault();
    const err = newForm.querySelector('.form-error');
    const btn = newForm.querySelector('button[type=submit]');
    const name = newForm.elements.name.value.trim();
    const capacity = newForm.elements.capacity.value.replace(/\D/g, '');
    if (!name) {
      err.textContent = '행사 이름을 입력해 주세요.';
      err.hidden = false;
      return;
    }
    btn.disabled = true;
    try {
      const res = await C.api({ action: 'create_event', key: state.key, name: name, capacity: capacity });
      dialog.close();
      const data = await C.api({ action: 'events', key: state.key });
      state.events = data.events;
      renderEventSelect();
      await selectEvent(res.event.id);
      notice('ok', '"' + res.event.name + '" 행사를 만들었습니다. 예약 명단은 구글 시트의 "' + res.event.sheetName +
        '" 탭 2행부터 붙여넣으세요. QR 코드 탭에서 이 행사 QR을 인쇄할 수 있습니다.', true);
    } catch (ex) {
      err.textContent = ex.message;
      err.hidden = false;
    } finally {
      btn.disabled = false;
    }
  });

  // ---------- 정원 ----------
  const capDialog = $('capacity-dialog');
  const capForm = $('capacity-form');
  $('capacity-btn').addEventListener('click', function () {
    capForm.querySelector('.form-error').hidden = true;
    capForm.elements.capacity.value = state.capacity && state.capacity.capacity ? state.capacity.capacity : '';
    capForm.elements.hold.value = state.capacity && state.capacity.hold ? state.capacity.hold : '';
    capDialog.showModal();
    capForm.elements.capacity.focus();
  });
  $('capacity-cancel').addEventListener('click', function () { capDialog.close(); });
  capForm.addEventListener('submit', async function (e) {
    e.preventDefault();
    const err = capForm.querySelector('.form-error');
    const btn = capForm.querySelector('button[type=submit]');
    const raw = capForm.elements.capacity.value.trim();
    const hold = capForm.elements.hold.value.trim();
    if ((raw && !/^\d+$/.test(raw)) || (hold && !/^\d+$/.test(hold))) {
      err.textContent = '숫자만 입력해 주세요.';
      err.hidden = false;
      return;
    }
    btn.disabled = true;
    try {
      const res = await C.api({ action: 'set_capacity', key: state.key, e: state.eventId, capacity: raw || '0', hold: hold || '0' });
      capDialog.close();
      await loadReport();
      const c = res.capacity;
      notice('ok', c.capacity
        ? '정원 ' + c.capacity + '명' + (c.hold ? ' (예비석 ' + c.hold + '명)' : '') + '으로 설정했습니다. 현재 ' + c.used + '명 · ' +
          (c.full ? '일반 현장 등록 마감' : '일반 현장방문 ' + c.openSeats + '자리 남음')
        : '정원 제한을 없앴습니다.');
    } catch (ex) {
      err.textContent = ex.message;
      err.hidden = false;
    } finally {
      btn.disabled = false;
    }
  });

  // ---------- 현장 추가 (운영진 직접 등록) ----------
  const addDialog = $('add-dialog');
  const addForm = $('add-form');
  addForm.elements.phone.addEventListener('input', function () {
    const d = addForm.elements.phone.value.replace(/\D/g, '').slice(0, 11);
    addForm.elements.phone.value = d.length < 4 ? d : d.length < 8 ? d.slice(0, 3) + '-' + d.slice(3) : d.slice(0, 3) + '-' + d.slice(3, 7) + '-' + d.slice(7);
  });
  $('add-btn').addEventListener('click', function () {
    addForm.reset();
    addForm.querySelector('.form-error').hidden = true;
    const c = state.capacity || {};
    addForm.elements.hold.checked = !!c.hold;
    addForm.elements.hold.closest('label').hidden = !c.hold;
    $('add-hint').textContent = c.hold
      ? '예비석 ' + c.hold + '석 중 ' + c.holdLeft + '석 남음. 정원이 차 있어도 등록됩니다.'
      : '운영진이 직접 입장 처리합니다. 정원이 차 있어도 등록됩니다.';
    addDialog.showModal();
    addForm.elements.name.focus();
  });
  $('add-cancel').addEventListener('click', function () { addDialog.close(); });
  addForm.addEventListener('submit', async function (e) {
    e.preventDefault();
    const err = addForm.querySelector('.form-error');
    const btn = addForm.querySelector('button[type=submit]');
    const f = addForm.elements;
    if (!f.name.value.trim()) {
      err.textContent = '이름을 입력해 주세요.';
      err.hidden = false;
      return;
    }
    btn.disabled = true;
    try {
      const res = await C.api({
        action: 'admin_add', key: state.key, e: state.eventId,
        name: f.name.value.trim(), phone: f.phone.value, birth: f.birth.value, gender: f.gender.value,
        memo: f.memo.value, hold: !!state.capacity && !!state.capacity.hold && f.hold.checked,
      });
      addDialog.close();
      await loadReport();
      const msg = res.result === 'registered' ? '입장 처리했습니다.'
        : res.result === 'already' ? '이미 입장한 분입니다 (명단에 같은 연락처가 있음).'
        : '명단에 있는 분이라 그 줄을 입장 처리했습니다.';
      notice('ok', res.name + '님 ' + msg);
    } catch (ex) {
      err.textContent = ex.message;
      err.hidden = false;
    } finally {
      btn.disabled = false;
    }
  });

  // ---------- 현황 ----------
  async function loadReport() {
    const data = await C.api({ action: 'list', key: state.key, e: state.eventId });
    state.event = data.event;
    state.rows = data.rows;
    state.capacity = data.capacity;
    renderStats(data.summary, data.capacity);
    renderBreakdowns(data.summary);
    renderFilters();
    renderRows();
    document.querySelectorAll('[data-current-event]').forEach(function (el) { el.textContent = data.event.name; });
    $('sheet-hint').textContent = '구글 시트 탭: ' + data.event.sheetName + ' · 행사ID: ' + data.event.id;
    $('updated').textContent = '마지막 갱신 ' + data.updatedAt + ' · ' + REFRESH_MS / 1000 + '초마다 자동 갱신';
    return data;
  }

  function showError(err) {
    notice('err', err.message);
  }

  function notice(tone, msg, sticky) {
    const el = $('notice');
    el.className = 'notice ' + tone;
    el.textContent = msg;
    el.hidden = !msg;
    if (tone === 'ok' && !sticky) setTimeout(function () { el.hidden = true; }, 4000);
  }

  $('refresh').addEventListener('click', function () {
    loadReport().then(function () { notice('', ''); }).catch(showError);
  });

  $('finalize').addEventListener('click', async function () {
    const pending = state.rows.filter(function (r) { return r.visit === '예약' && r.status === '미방문'; }).length;
    const name = state.event ? state.event.name : '';
    if (!confirm('"' + name + '" 예약자 중 미방문 ' + pending + '명을 "노쇼"로 확정합니다.\n행사가 끝난 뒤에 실행해 주세요. 진행할까요?')) return;
    try {
      const res = await C.api({ action: 'finalize', key: state.key, e: state.eventId });
      await loadReport();
      notice('ok', res.noShowMarked + '명을 노쇼로 확정했습니다. 구글 시트의 "요약" 시트에도 반영되었습니다.');
    } catch (err) {
      showError(err);
    }
  });

  function renderStats(s, cap) {
    const capCard = !cap || !cap.capacity
      ? { label: '정원', value: '<small>제한 없음</small>', sub: '정원 설정 버튼으로 지정', tone: '' }
      : {
        label: '정원', value: cap.used + '<small> / ' + cap.capacity + '</small>',
        sub: (cap.full ? '일반 현장 등록 마감' : '현장방문 ' + cap.openSeats + '자리 남음') +
          (cap.hold ? '<br>예비석 ' + cap.holdUsed + ' / ' + cap.hold + ' 사용' : ''),
        tone: cap.totalFull || cap.full ? 'err' : (cap.openSeats <= 5 ? 'warn' : 'ok'),
      };
    const cards = [
      capCard,
      { label: '예약', value: s.reservedTotal, sub: s.cancelled ? '예약 취소 ' + s.cancelled + '명 제외' : '', tone: '' },
      { label: '예약 실참', value: s.reservedVisited, sub: '참석률 ' + s.rate + '%', tone: 'ok' },
      { label: '노쇼·미방문', value: s.noShow, tone: 'err' },
      { label: '현장방문', value: s.walkIn, tone: 'info' },
      { label: '확인필요', value: s.needCheck, sub: '예약 명단에 없던 체크인', tone: 'warn' },
      { label: '총 실참 인원', value: s.attended, tone: '' },
    ];
    $('stats').innerHTML = cards.map(function (c) {
      return '<div class="stat ' + c.tone + '"><div class="label">' + c.label + '</div>' +
        '<div class="value">' + c.value + '</div>' + (c.sub ? '<div class="sub">' + c.sub + '</div>' : '') + '</div>';
    }).join('');
  }

  function renderBreakdowns(s) {
    const group = function (title, items) {
      const shown = items.filter(function (i) { return i.count > 0 || i.always; });
      if (!shown.length) return '';
      return '<div class="breakdown"><span class="breakdown-title">' + title + '</span>' +
        shown.map(function (i) { return '<span class="pill">' + esc(i.name) + ' <b>' + i.count + '</b></span>'; }).join('') +
        '</div>';
    };
    const genders = [
      { name: '남', count: s.gender['남'], always: true },
      { name: '여', count: s.gender['여'], always: true },
      { name: '미입력', count: s.gender['미입력'] },
    ];
    $('breakdowns').innerHTML =
      group('성별 (실참)', genders) +
      group('연령대 (실참)', s.ages) +
      group('현장방문 유입경로', s.channels.map(function (c) { return { name: c.name, count: c.count, always: true }; }));
  }

  function renderFilters() {
    $('filters').innerHTML = FILTERS.map(function (f) {
      const n = state.rows.filter(f.test).length;
      return '<button type="button" class="chip" data-filter="' + f.id + '" aria-pressed="' + (state.filter === f.id) + '">' +
        f.label + '<span class="n">' + n + '</span></button>';
    }).join('');
  }

  $('filters').addEventListener('click', function (e) {
    const btn = e.target.closest('[data-filter]');
    if (!btn) return;
    state.filter = btn.dataset.filter;
    renderFilters();
    renderRows();
  });

  $('search').addEventListener('input', function (e) {
    state.query = e.target.value.trim().toLowerCase();
    renderRows();
  });

  function visibleRows() {
    const f = FILTERS.filter(function (x) { return x.id === state.filter; })[0];
    const q = state.query;
    const qDigits = q.replace(/\D/g, '');
    return state.rows.filter(f.test).filter(function (r) {
      if (!q) return true;
      return (r.name || '').toLowerCase().indexOf(q) >= 0 ||
        (qDigits && (r.phone || '').replace(/\D/g, '').indexOf(qDigits) >= 0);
    });
  }

  function renderRows() {
    const rows = visibleRows();
    if (!rows.length) {
      const msg = state.rows.length ? '표시할 사람이 없습니다.' :
        '아직 명단이 비어 있습니다. 예약 명단이 있으면 구글 시트의 이 행사 탭에 붙여넣으세요.';
      $('rows').innerHTML = '<tr><td colspan="11" class="empty">' + msg + '</td></tr>';
      return;
    }
    $('rows').innerHTML = rows.map(function (r) {
      const btn = function (act, label, cls) {
        return '<button class="btn small' + (cls ? ' ' + cls : '') + '" data-act="' + act + '" data-row="' + r.row + '">' + label + '</button>';
      };
      let action;
      if (r.status === '방문') action = btn('미방문', '입장 취소');
      else if (r.status === '취소') action = btn('미방문', '취소 철회') + btn('방문', '방문 처리', 'primary');
      else action = btn('방문', '방문 처리', 'primary') + (r.visit === '예약' ? btn('취소', '예약 취소', 'ghost') : '');
      action = '<div class="row-actions">' + action + '</div>';
      return '<tr' + (r.needsCheck ? ' class="needs-check"' : '') + '>' +
        '<td><strong>' + esc(r.name) + '</strong></td>' +
        '<td class="num">' + esc(r.phone) + '</td>' +
        '<td class="num">' + esc(r.birth) + '</td>' +
        '<td class="num">' + esc(r.age) + '</td>' +
        '<td>' + esc(r.gender) + '</td>' +
        '<td><span class="badge ' + esc(r.visit) + '">' + esc(r.visit) + '</span></td>' +
        '<td><span class="badge ' + esc(r.status) + '">' + esc(r.status) + '</span></td>' +
        '<td class="num">' + esc(C.shortTime(r.time)) + '</td>' +
        '<td>' + esc(r.channel) + '</td>' +
        '<td class="memo">' + esc(r.memo) + '</td>' +
        '<td>' + action + '</td>' +
        '</tr>';
    }).join('');
  }

  $('rows').addEventListener('click', async function (e) {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const row = state.rows.filter(function (r) { return String(r.row) === btn.dataset.row; })[0];
    if (!row) return;
    const status = btn.dataset.act;
    if (status === '미방문' && row.status === '방문' && !confirm(row.name + '님의 입장을 취소할까요?')) return;
    if (status === '취소' && !confirm(row.name + '님의 예약을 취소 처리할까요?\n노쇼에서 빠지고, 정원에서 자리가 하나 풀립니다.')) return;
    btn.disabled = true;
    try {
      await C.api({ action: 'set_status', key: state.key, e: state.eventId, row: row.row, phone: row.phone, status: status });
      await loadReport();
    } catch (err) {
      showError(err);
      btn.disabled = false;
    }
  });

  // ---------- CSV ----------
  $('export').addEventListener('click', function () {
    const head = ['이름', '연락처', '생년월일', '나이', '성별', '방문형태', '상태', '체크인시간', '경로', '유입경로', '메모'];
    const lines = [head].concat(state.rows.map(function (r) {
      return [r.name, r.phone, r.birth, r.age, r.gender, r.visit, r.status, r.time, r.source, r.channel, r.memo];
    })).map(function (cols) {
      return cols.map(function (v) { return '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"'; }).join(',');
    });
    // BOM: 엑셀에서 한글이 깨지지 않도록
    const blob = new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = (state.event ? state.event.name : '출결') + '_' + new Date().toISOString().slice(0, 10) + '.csv';
    a.click();
    URL.revokeObjectURL(a.href);
  });

  // ---------- 탭 & QR ----------
  document.querySelector('.tabs').addEventListener('click', function (e) {
    const btn = e.target.closest('[data-tab]');
    if (!btn) return;
    document.querySelectorAll('.tabs [data-tab]').forEach(function (b) {
      b.setAttribute('aria-selected', String(b === btn));
    });
    $('view-dashboard').hidden = btn.dataset.tab !== 'dashboard';
    $('view-qr').hidden = btn.dataset.tab !== 'qr';
  });

  function pageUrl(file) {
    const url = new URL(file, location.href);
    url.search = '?e=' + encodeURIComponent(state.eventId);
    url.hash = '';
    return url.href;
  }

  function qrSvg(url) {
    const qr = qrcode(0, 'M');
    qr.addData(url);
    qr.make();
    return qr.createSvgTag({ cellSize: 8, margin: 4, scalable: true });
  }

  function renderQr() {
    [['checkin', 'index.html'], ['walkin', 'walkin.html']].forEach(function (pair) {
      const url = pageUrl(pair[1]);
      $('qr-' + pair[0]).innerHTML = qrSvg(url);
      $('url-' + pair[0]).textContent = url;
    });
  }

  document.querySelectorAll('[data-download]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      const svg = document.querySelector('#qr-' + btn.dataset.download + ' svg');
      const size = 1200;
      const img = new Image();
      img.onload = function () {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = size;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, size, size);
        ctx.drawImage(img, 0, 0, size, size);
        const a = document.createElement('a');
        a.href = canvas.toDataURL('image/png');
        a.download = 'QR_' + (state.event ? state.event.name + '_' : '') +
          (btn.dataset.download === 'checkin' ? '예약자체크인' : '현장방문') + '.png';
        a.click();
      };
      img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(svg));
    });
  });

  // ---------- 시작 ----------
  if (state.key) {
    loadEvents().then(showApp).catch(function () {
      localStorage.removeItem(KEY_STORE);
    });
  }
})();
