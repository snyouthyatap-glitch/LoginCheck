(function () {
  const C = window.Checkin;
  const KEY_STORE = 'checkin_admin_key';
  const REFRESH_MS = 20000;

  const FILTERS = [
    { id: 'all', label: '전체', test: function () { return true; } },
    { id: 'in', label: '방문', test: function (r) { return r.status === '방문'; } },
    { id: 'noshow', label: '노쇼·미방문', test: function (r) { return r.type === '사전등록' && r.status !== '방문'; } },
    { id: 'off', label: '명단외 (확인필요)', test: function (r) { return r.type === '명단외'; } },
    { id: 'walkin', label: '현장등록', test: function (r) { return r.type === '현장등록'; } },
  ];

  const state = { key: localStorage.getItem(KEY_STORE) || '', rows: [], filter: 'all', query: '', timer: null };
  const $ = function (id) { return document.getElementById(id); };
  const esc = C.escapeHtml;

  C.applyCommonText();

  // ---------- 로그인 ----------
  const loginForm = $('login-form');
  loginForm.addEventListener('submit', async function (e) {
    e.preventDefault();
    const err = loginForm.querySelector('.form-error');
    err.hidden = true;
    state.key = loginForm.elements.key.value.trim();
    try {
      await load();
      localStorage.setItem(KEY_STORE, state.key);
      showApp();
    } catch (ex) {
      err.textContent = ex.message;
      err.hidden = false;
    }
  });

  $('logout').addEventListener('click', function () {
    localStorage.removeItem(KEY_STORE);
    location.reload();
  });

  function showApp() {
    $('login').hidden = true;
    $('app').hidden = false;
    renderQr();
    clearInterval(state.timer);
    state.timer = setInterval(function () {
      if (!document.hidden) load().catch(showLoadError);
    }, REFRESH_MS);
  }

  // ---------- 데이터 ----------
  async function load() {
    const data = await C.api({ action: 'list', key: state.key });
    state.rows = data.rows;
    renderStats(data.summary);
    renderFilters();
    renderRows();
    $('updated').textContent = '마지막 갱신 ' + data.updatedAt + ' · ' + REFRESH_MS / 1000 + '초마다 자동 갱신';
    return data;
  }

  function showLoadError(err) {
    notice('err', err.message);
  }

  function notice(tone, msg) {
    const el = $('notice');
    el.className = 'notice ' + tone;
    el.textContent = msg;
    el.hidden = !msg;
    if (tone === 'ok') setTimeout(function () { el.hidden = true; }, 4000);
  }

  $('refresh').addEventListener('click', function () {
    load().then(function () { notice('', ''); }).catch(showLoadError);
  });

  $('finalize').addEventListener('click', async function () {
    const pending = state.rows.filter(function (r) { return r.type === '사전등록' && r.status === '미방문'; }).length;
    if (!confirm('사전등록자 중 미방문 ' + pending + '명을 "노쇼"로 확정합니다.\n행사가 끝난 뒤에 실행해 주세요. 진행할까요?')) return;
    try {
      const res = await C.api({ action: 'finalize', key: state.key });
      await load();
      notice('ok', res.noShowMarked + '명을 노쇼로 확정했습니다. 구글 시트의 "요약" 시트에도 반영되었습니다.');
    } catch (err) {
      showLoadError(err);
    }
  });

  // ---------- 렌더링 ----------
  function renderStats(s) {
    const cards = [
      { label: '사전등록', value: s.preTotal, tone: '' },
      { label: '사전등록 실참', value: s.preVisited, sub: '참석률 ' + s.rate + '%', tone: 'ok' },
      { label: '노쇼·미방문', value: s.noShow, tone: 'err' },
      { label: '명단외 방문', value: s.offList, sub: '확인 필요', tone: 'warn' },
      { label: '현장등록', value: s.walkIn, tone: 'info' },
      { label: '총 실참 인원', value: s.attended, tone: '' },
    ];
    $('stats').innerHTML = cards.map(function (c) {
      return '<div class="stat ' + c.tone + '"><div class="label">' + c.label + '</div>' +
        '<div class="value">' + c.value + '</div>' + (c.sub ? '<div class="sub">' + c.sub + '</div>' : '') + '</div>';
    }).join('');
    const ch = s.channels || [];
    $('channels').innerHTML = ch.length
      ? '<span class="channels-title">현장등록 유입경로</span>' + ch.map(function (c) {
          return '<span class="channel">' + esc(c.name) + ' <b>' + c.count + '</b></span>';
        }).join('')
      : '';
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
        (r.org || '').toLowerCase().indexOf(q) >= 0 ||
        (qDigits && (r.phone || '').replace(/\D/g, '').indexOf(qDigits) >= 0);
    });
  }

  function renderRows() {
    const rows = visibleRows();
    if (!rows.length) {
      $('rows').innerHTML = '<tr><td colspan="9" class="empty">표시할 사람이 없습니다.</td></tr>';
      return;
    }
    $('rows').innerHTML = rows.map(function (r) {
      const action = r.status === '방문'
        ? '<button class="btn small" data-act="미방문" data-row="' + r.row + '">입장 취소</button>'
        : '<button class="btn small primary" data-act="방문" data-row="' + r.row + '">방문 처리</button>';
      return '<tr>' +
        '<td><strong>' + esc(r.name) + '</strong></td>' +
        '<td class="num">' + esc(r.phone) + '</td>' +
        '<td>' + esc(r.org) + '</td>' +
        '<td>' + esc(r.channel) + '</td>' +
        '<td><span class="badge ' + esc(r.type) + '">' + esc(r.type) + '</span></td>' +
        '<td><span class="badge ' + esc(r.status) + '">' + esc(r.status) + '</span></td>' +
        '<td class="num">' + esc(C.shortTime(r.time)) + '</td>' +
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
    if (status === '미방문' && !confirm(row.name + '님의 입장을 취소할까요?')) return;
    btn.disabled = true;
    try {
      await C.api({ action: 'set_status', key: state.key, row: row.row, phone: row.phone, status: status });
      await load();
    } catch (err) {
      showLoadError(err);
      btn.disabled = false;
    }
  });

  // ---------- CSV ----------
  $('export').addEventListener('click', function () {
    const head = ['이름', '연락처', '소속', '유입경로', '구분', '상태', '체크인시간', '경로', '메모'];
    const lines = [head].concat(state.rows.map(function (r) {
      return [r.name, r.phone, r.org, r.channel, r.type, r.status, r.time, r.source, r.memo];
    })).map(function (cols) {
      return cols.map(function (v) { return '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"'; }).join(',');
    });
    // BOM: 엑셀에서 한글이 깨지지 않도록
    const blob = new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = '출결현황_' + new Date().toISOString().slice(0, 10) + '.csv';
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
    return new URL(file, location.href).href.split('?')[0].split('#')[0];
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
        a.download = 'QR_' + (btn.dataset.download === 'checkin' ? '체크인' : '현장등록') + '.png';
        a.click();
      };
      img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(svg));
    });
  });

  // ---------- 시작 ----------
  if (state.key) {
    load().then(showApp).catch(function () {
      localStorage.removeItem(KEY_STORE);
    });
  }
})();
