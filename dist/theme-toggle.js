/* MediQueue shared Light/Dark mode switcher (persisted in localStorage) */
(() => {
  'use strict';
  const STORAGE_KEY = 'mq_theme';
  const valid = v => v === 'dark' || v === 'light';
  const readTheme = () => {
    try {
      const param = new URLSearchParams(location.search).get('theme');
      if (valid(param)) return param;
      const saved = localStorage.getItem(STORAGE_KEY);
      return valid(saved) ? saved : 'light';
    } catch { return 'light'; }
  };
  const applyTheme = theme => {
    const mode = theme === 'dark' ? 'dark' : 'light';
    document.documentElement.dataset.theme = mode;
    delete document.documentElement.dataset.accent;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', mode === 'dark' ? '#090e17' : '#16408a');
    document.querySelectorAll('.theme-toggle-btn').forEach(btn => {
      const isDark = mode === 'dark';
      btn.setAttribute('aria-pressed', String(isDark));
      btn.title = isDark ? 'สลับเป็นโหมดสว่าง' : 'สลับเป็นโหมดมืด';
      btn.textContent = isDark ? '☀️ โหมดสว่าง' : '🌙 โหมดมืด';
    });
  };
  const toggleTheme = () => {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    try { localStorage.setItem(STORAGE_KEY, next); } catch {}
    applyTheme(next);
  };

  // Apply immediately before paint to prevent flash.
  applyTheme(readTheme());

  const mountButton = () => {
    const createBtn = () => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'theme-toggle-btn';
      btn.addEventListener('click', toggleTheme);
      return btn;
    };
    const targets = [
      document.querySelector('.patient-page .header-inner'),
      document.querySelector('.display-page .display-controls'),
      document.querySelector('.system-settings-page .settings-header nav'),
      document.querySelector('.staff-page header nav'),
      document.querySelector('.admin-page .header-actions'),
      document.querySelector('.admin-page .login-view')
    ].filter(Boolean);

    for (const target of targets) {
      if (target.querySelector('.theme-toggle-btn')) continue;
      const btn = createBtn();
      if (target.classList.contains('login-view')) {
        btn.classList.add('login-theme-toggle');
        target.prepend(btn);
      } else if (target.classList.contains('header-inner')) {
        const help = target.querySelector('.help-link');
        if (help) target.insertBefore(btn, help);
        else target.append(btn);
      } else if (target.tagName === 'NAV') {
        const logout = target.querySelector('#logout');
        if (logout) target.insertBefore(btn, logout);
        else target.append(btn);
      } else {
        target.append(btn);
      }
    }
    applyTheme(document.documentElement.dataset.theme || readTheme());
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mountButton);
  else mountButton();

  window.addEventListener('storage', event => {
    if (event.key === STORAGE_KEY && valid(event.newValue)) applyTheme(event.newValue);
  });
})();
