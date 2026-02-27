(function () {
  const SESSION_START = 60; // минут
  const WARNING_AT = 55;

  const timerEl = document.getElementById('timer');
  const iframeEl = document.getElementById('browser');

  let startTime = null;
  let sessionInfo = null;
  let tickTimer = null;

  function formatMinutes(m) {
    return m + ' мин.';
  }

  function tick() {
    if (!startTime) return;
    const elapsed = (Date.now() - startTime) / 60000;
    const remain = Math.max(0, SESSION_START - elapsed);

    if (remain <= 0) {
      timerEl.textContent = 'Сессия завершена. Обновите страницу для новой сессии.';
      timerEl.className = 'expired';
      if (tickTimer) clearTimeout(tickTimer);
      return;
    }

    if (remain <= 5) {
      timerEl.textContent = 'Перезапуск через ' + Math.ceil(remain) + ' мин.';
      timerEl.className = 'warning';
    } else {
      timerEl.textContent = 'Сеанс активен. Осталось около ' + Math.ceil(remain) + ' мин.';
      timerEl.className = '';
    }

    const nextMs = remain <= 5 ? 10000 : 60000;
    tickTimer = setTimeout(tick, nextMs);
  }

  async function init() {
    try {
      const base = window.location.origin;
      const res = await fetch(base + '/api/session', { credentials: 'include' });
      if (!res.ok) throw new Error('Ошибка сессии');
      sessionInfo = await res.json();
      startTime = Date.now();
      timerEl.textContent = 'Сеанс начат. Осталось около ' + SESSION_START + ' мин.';
      timerEl.className = '';

      const noVncUrl = sessionInfo.noVncUrl || (base.replace(/:\d+$/, '') + ':' + (sessionInfo.port || 6080));
      iframeEl.src = noVncUrl;

      tick();
    } catch (e) {
      timerEl.textContent = 'Не удалось получить сессию: ' + e.message;
      timerEl.className = 'expired';
    }
  }

  init();
})();
