/* 공용: API 호출, 연락처 형식, 방문자 폼 */
(function () {
  const config = window.APP_CONFIG || {};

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
    if (!data.ok) throw new Error(data.error || '요청을 처리하지 못했습니다.');
    return data;
  }

  function formatPhoneInput(value) {
    const d = String(value).replace(/\D/g, '').slice(0, 11);
    if (d.length < 4) return d;
    if (d.length < 8) return d.slice(0, 3) + '-' + d.slice(3);
    if (d.length === 10) return d.slice(0, 3) + '-' + d.slice(3, 6) + '-' + d.slice(6);
    return d.slice(0, 3) + '-' + d.slice(3, 7) + '-' + d.slice(7);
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
    err: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"><path d="M7 7l10 10M17 7L7 17"/></svg>',
  };

  function applyCommonText() {
    document.querySelectorAll('[data-event-name]').forEach(function (el) {
      el.textContent = config.EVENT_NAME || '행사';
    });
    document.querySelectorAll('[data-privacy]').forEach(function (el) {
      el.textContent = config.PRIVACY_TEXT || '[필수] 개인정보 수집·이용에 동의합니다.';
    });
    if (config.EVENT_NAME) document.title = document.title + ' · ' + config.EVENT_NAME;
  }

  /**
   * 방문자 폼 (체크인 / 현장등록 공용)
   * opts.action: 'checkin' | 'walkin'
   * opts.results: { [resultCode]: { tone, title, body } }
   */
  function mountVisitorForm(opts) {
    applyCommonText();
    const form = document.getElementById('form');
    const formView = document.getElementById('form-view');
    const resultView = document.getElementById('result-view');
    const errorBox = form.querySelector('.form-error');
    const submit = form.querySelector('button[type="submit"]');
    const submitLabel = submit.textContent;
    const phone = form.elements.phone;

    if (!isConfigured()) {
      const banner = document.createElement('div');
      banner.className = 'setup-banner';
      banner.textContent = '설정 필요: config.js 의 API_URL 에 Apps Script 웹 앱 주소를 입력해 주세요.';
      formView.prepend(banner);
    }

    phone.addEventListener('input', function () {
      phone.value = formatPhoneInput(phone.value);
    });

    function showError(msg) {
      errorBox.textContent = msg;
      errorBox.hidden = !msg;
    }

    form.addEventListener('submit', async function (e) {
      e.preventDefault();
      showError('');
      const name = form.elements.name.value.trim();
      const digits = phone.value.replace(/\D/g, '');
      if (!name) return showError('이름을 입력해 주세요.');
      if (!/^01[016789]\d{7,8}$/.test(digits)) return showError('휴대폰 번호를 정확히 입력해 주세요. (예: 010-1234-5678)');
      if (!form.elements.consent.checked) return showError('개인정보 수집·이용에 동의해 주세요.');

      submit.disabled = true;
      submit.textContent = '확인 중…';
      try {
        const payload = { action: opts.action, name: name, phone: digits };
        if (form.elements.org) payload.org = form.elements.org.value.trim();
        const data = await api(payload);
        showResult(opts.results[data.result] || { tone: 'ok', title: '완료되었습니다', body: '' }, data);
      } catch (err) {
        showError(err.message);
      } finally {
        submit.disabled = false;
        submit.textContent = submitLabel;
      }
    });

    function showResult(spec, data) {
      const vars = { name: escapeHtml(data.name), time: escapeHtml(shortTime(data.time)) };
      resultView.className = 'card result ' + spec.tone;
      resultView.innerHTML =
        '<div class="icon">' + ICONS[spec.tone] + '</div>' +
        '<h2>' + fill(spec.title, vars) + '</h2>' +
        '<p>' + fill(spec.body, vars) + '</p>' +
        '<button type="button" class="btn block" id="again">처음으로</button>';
      formView.hidden = true;
      resultView.hidden = false;
      document.getElementById('again').addEventListener('click', function () {
        form.reset();
        resultView.hidden = true;
        formView.hidden = false;
        form.elements.name.focus();
      });
    }
  }

  window.Checkin = {
    config: config,
    api: api,
    isConfigured: isConfigured,
    formatPhoneInput: formatPhoneInput,
    shortTime: shortTime,
    escapeHtml: escapeHtml,
    applyCommonText: applyCommonText,
    mountVisitorForm: mountVisitorForm,
  };
})();
