/* 공용: API 호출, 입력 형식, 방문자 폼, 입장 확인 화면 */
(function () {
  const config = window.APP_CONFIG || {};
  const eventId = new URLSearchParams(location.search).get('e') || '';

  function isConfigured() {
    return /^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(config.API_URL || '');
  }

  async function api(payload) {
    let res;
    try {
      // text/plain 으로 보내야 브라우저 사전요청(CORS preflight) 없이 Apps Script 에 전달됩니다.
      res = await fetch(config.API_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(payload),
      });
    } catch (err) {
      throw new Error('서버에 연결하지 못했습니다. 인터넷 연결을 확인하고 다시 시도해 주세요.');
    }
    let data;
    try {
      data = await res.json();
    } catch (err) {
      throw new Error('서버 응답을 읽지 못했습니다. 웹 앱 배포 설정(액세스 권한: 모든 사용자)을 확인해 주세요.');
    }
    if (!data.ok) {
      const error = new Error(data.error || '요청을 처리하지 못했습니다.');
      error.full = !!data.full;
      throw error;
    }
    return data;
  }

  function formatPhoneInput(value) {
    const d = String(value).replace(/\D/g, '').slice(0, 11);
    if (d.length < 4) return d;
    if (d.length < 8) return d.slice(0, 3) + '-' + d.slice(3);
    if (d.length === 10) return d.slice(0, 3) + '-' + d.slice(3, 6) + '-' + d.slice(6);
    return d.slice(0, 3) + '-' + d.slice(3, 7) + '-' + d.slice(7);
  }

  function formatBirthInput(value) {
    const d = String(value).replace(/\D/g, '').slice(0, 8);
    if (d.length <= 4) return d;
    if (d.length <= 6) return d.slice(0, 4) + '.' + d.slice(4);
    return d.slice(0, 4) + '.' + d.slice(4, 6) + '.' + d.slice(6);
  }

  function isValidBirth(digits) {
    if (!/^\d{8}$/.test(digits)) return false;
    const y = +digits.slice(0, 4), m = +digits.slice(4, 6), d = +digits.slice(6, 8);
    const date = new Date(y, m - 1, d);
    return date.getFullYear() === y && date.getMonth() === m - 1 && date.getDate() === d &&
      y >= 1900 && date <= new Date();
  }

  function shortTime(value) {
    const m = /(\d{1,2}):(\d{2})/.exec(value || '');
    return m ? m[1].padStart(2, '0') + ':' + m[2] : '';
  }

  function fill(template, vars) {
    return template.replace(/\{(\w+)\}/g, function (_, k) { return vars[k] == null ? '' : vars[k]; });
  }

  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  const ICONS = {
    ok: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
    warn: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"><path d="M12 6.5v7"/><path d="M12 17.5v.01"/></svg>',
  };

  function setEventName(name) {
    document.querySelectorAll('[data-event-name]').forEach(function (el) { el.textContent = name; });
    document.title = document.title.split(' · ')[0] + ' · ' + name;
  }

  function applyCommonText() {
    document.querySelectorAll('[data-privacy]').forEach(function (el) {
      el.textContent = config.PRIVACY_TEXT || '[필수] 개인정보 수집·이용에 동의합니다.';
    });
  }

  /**
   * 방문자 폼 (체크인 / 현장방문 공용)
   * opts.action: 'checkin' | 'walkin'
   * opts.results: { [resultCode]: { tone, label, title, note } }
   */
  function mountVisitorForm(opts) {
    applyCommonText();
    const form = document.getElementById('form');
    const formView = document.getElementById('form-view');
    const errorBox = form.querySelector('.form-error');
    const submit = form.querySelector('button[type="submit"]');
    const submitLabel = submit.textContent;
    const phone = form.elements.phone;    // 현장방문: 전체 번호
    const phone4 = form.elements.phone4;  // 예약자 체크인: 뒷 4자리
    const birth = form.elements.birth;
    const passStore = 'checkin_last_pass_' + eventId;

    // 행사 링크 유지 (체크인 ↔ 현장방문 이동 시)
    document.querySelectorAll('a[data-keep-event]').forEach(function (a) {
      if (eventId) a.href = a.getAttribute('href') + '?e=' + encodeURIComponent(eventId);
    });

    function banner(msg) {
      const el = document.createElement('div');
      el.className = 'setup-banner';
      el.textContent = msg;
      formView.prepend(el);
    }

    if (!isConfigured()) banner('설정 필요: config.js 의 API_URL 에 Apps Script 웹 앱 주소를 입력해 주세요.');

    if (!eventId) {
      banner('행사 정보가 없는 주소입니다. 행사장에 있는 QR 코드를 다시 찍어 주세요.');
      submit.disabled = true;
    } else {
      api({ action: 'event', e: eventId })
        .then(function (data) {
          setEventName(data.event.name);
          if (opts.closeWhenFull && data.event.full) showClosed();
        })
        .catch(function (err) {
          banner(err.message);
          submit.disabled = true;
        });
    }

    if (phone) phone.addEventListener('input', function () { phone.value = formatPhoneInput(phone.value); });
    if (phone4) phone4.addEventListener('input', function () { phone4.value = phone4.value.replace(/\D/g, '').slice(0, 4); });
    if (birth) birth.addEventListener('input', function () { birth.value = formatBirthInput(birth.value); });

    // 현장방문: "어떻게 알고 오셨나요?" — 기타 선택 시 직접 입력칸 표시
    const channel = form.elements.channel;
    const otherWrap = document.getElementById('channel-other');
    function syncOther() {
      if (otherWrap) otherWrap.hidden = !channel || channel.value !== '기타';
    }
    if (channel) {
      channel.addEventListener('change', function () {
        syncOther();
        if (!otherWrap.hidden) form.elements.channel_other.focus();
      });
      form.addEventListener('reset', function () { setTimeout(syncOther, 0); });
    }

    // 정원 마감: 폼을 닫고 안내만 표시 (예약자 체크인 링크는 유지)
    function showClosed() {
      if (document.getElementById('closed')) return;
      const box = document.createElement('div');
      box.id = 'closed';
      box.className = 'closed';
      box.innerHTML =
        '<div class="closed-icon">' + ICONS.warn + '</div>' +
        '<h2>현장 등록이 마감되었습니다</h2>' +
        '<p>정원이 모두 찼습니다.<br>자세한 내용은 운영진에게 문의해 주세요.</p>';
      form.hidden = true;
      form.before(box);
    }

    function showError(msg) {
      errorBox.textContent = msg;
      errorBox.hidden = !msg;
    }

    form.addEventListener('submit', async function (e) {
      e.preventDefault();
      showError('');
      const name = form.elements.name.value.trim();
      const payload = { action: opts.action, e: eventId, name: name };
      if (!name) return showError('이름을 입력해 주세요.');
      if (phone4) {
        payload.phone4 = phone4.value.replace(/\D/g, '');
        if (!/^\d{4}$/.test(payload.phone4)) return showError('연락처 뒷 4자리를 입력해 주세요.');
      }
      if (phone) {
        payload.phone = phone.value.replace(/\D/g, '');
        if (!/^01[016789]\d{7,8}$/.test(payload.phone)) return showError('휴대폰 번호를 정확히 입력해 주세요. (예: 010-1234-5678)');
      }
      if (birth) {
        payload.birth = birth.value.replace(/\D/g, '');
        if (!isValidBirth(payload.birth)) return showError('생년월일 8자리를 정확히 입력해 주세요. (예: 19900101)');
      }
      if (form.elements.gender) {
        payload.gender = form.elements.gender.value;
        if (!payload.gender) return showError('성별을 선택해 주세요.');
      }
      let channelValue = '';
      if (channel) {
        if (!channel.value) return showError('어떻게 알고 오셨는지 선택해 주세요.');
        channelValue = channel.value;
        if (channelValue === '기타') {
          const other = form.elements.channel_other.value.trim();
          if (!other) return showError('기타 내용을 입력해 주세요.');
          channelValue = '기타: ' + other;
        }
      }
      if (form.elements.consent && !form.elements.consent.checked) return showError('개인정보 수집·이용에 동의해 주세요.');

      submit.disabled = true;
      submit.textContent = '확인 중…';
      try {
        if (channel) payload.channel = channelValue;
        const data = await api(payload);
        showResult(opts.results[data.result] || { tone: 'ok', label: '완료', title: '운영진에게 이 화면을 보여주세요' }, data);
      } catch (err) {
        if (err.full && opts.closeWhenFull) showClosed();
        else showError(err.message);
      } finally {
        submit.disabled = false;
        submit.textContent = submitLabel;
      }
    });

    function showResult(spec, data) {
      const pass = {
        tone: spec.tone, label: spec.label, title: spec.title, note: spec.note || '',
        name: data.name, type: data.type || '', time: data.time || '', no: data.no || '',
        phone: phone ? maskPhone(phone.value) : '***-****-' + phone4.value, date: today(),
      };
      try { localStorage.setItem(passStore, JSON.stringify(pass)); } catch (e) { /* 저장 실패는 무시 */ }
      form.reset();
      showPass(pass);
    }

    // 같은 휴대폰으로 다시 열었을 때 오늘의 확인증 다시 보기
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(passStore) || 'null'); } catch (e) { saved = null; }
    if (eventId && saved && saved.date === today()) {
      const again = document.createElement('button');
      again.type = 'button';
      again.className = 'btn block reopen';
      again.textContent = saved.name + '님 입장 확인 화면 다시 보기';
      again.addEventListener('click', function () { showPass(saved); });
      formView.after(again);
    }
  }

  function today() {
    const d = new Date();
    return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate();
  }

  function maskPhone(value) {
    const d = String(value || '').replace(/\D/g, '');
    return d.length >= 10 ? d.slice(0, 3) + '-****-' + d.slice(-4) : '';
  }

  function clockText() {
    const d = new Date();
    return [d.getHours(), d.getMinutes(), d.getSeconds()].map(function (n) { return String(n).padStart(2, '0'); }).join(':');
  }

  /** 운영진에게 보여주는 전체 화면 입장 확인증 */
  function showPass(p) {
    const old = document.getElementById('pass');
    if (old) old.remove();
    const eventName = (document.querySelector('[data-event-name]') || {}).textContent || '';
    const el = document.createElement('div');
    el.id = 'pass';
    el.className = 'pass ' + p.tone;
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    const meta = [];
    if (p.type) meta.push('<span>' + escapeHtml(p.type) + '</span>');
    if (p.no) meta.push('<span>입장 No. ' + escapeHtml(p.no) + '</span>');
    if (p.phone) meta.push('<span>' + escapeHtml(p.phone) + '</span>');
    el.innerHTML =
      '<div class="pass-top">' + escapeHtml(eventName) + '</div>' +
      '<div class="pass-body">' +
        '<div class="pass-icon">' + ICONS[p.tone === 'warn' ? 'warn' : 'ok'] + '</div>' +
        '<div class="pass-label">' + escapeHtml(p.label) + '</div>' +
        '<div class="pass-name">' + escapeHtml(p.name) + '</div>' +
        '<div class="pass-meta">' + meta.join('') + '</div>' +
        (p.note ? '<div class="pass-note">' + fill(p.note, { time: escapeHtml(shortTime(p.time)) }) + '</div>' : '') +
        '<div class="pass-times">' +
          '<div><small>체크인</small><b>' + escapeHtml(shortTime(p.time) || '-') + '</b></div>' +
          '<div><small>현재 시각</small><b class="pass-clock"><i class="live"></i><span>' + clockText() + '</span></b></div>' +
        '</div>' +
      '</div>' +
      '<div class="pass-foot">' +
        '<p>' + escapeHtml(p.title) + '</p>' +
        '<button type="button" class="pass-close">닫기</button>' +
      '</div>';
    document.body.appendChild(el);
    document.body.classList.add('pass-open');
    const clock = el.querySelector('.pass-clock span');
    const timer = setInterval(function () { clock.textContent = clockText(); }, 1000);
    el.querySelector('.pass-close').addEventListener('click', function () {
      clearInterval(timer);
      el.remove();
      document.body.classList.remove('pass-open');
    });
  }

  window.Checkin = {
    config: config,
    api: api,
    isConfigured: isConfigured,
    shortTime: shortTime,
    escapeHtml: escapeHtml,
    applyCommonText: applyCommonText,
    mountVisitorForm: mountVisitorForm,
  };
})();
