/**
 * МОЙ ПОРЯДОК — Интеграция с ВКонтакте (Этап 10)
 *
 * Модуль-обёртка над VK Bridge SDK. Ключевой принцип этапа:
 * graceful degradation. Вне ВКонтакте (обычный браузер / PWA) модуль
 * определяет окружение как 'browser', не делает сетевых вызовов и
 * приложение продолжает работать как раньше — гость, светлая тема.
 *
 * Реальное имя SDK: @vkontakte/vk-bridge 3.x (window.vkBridge).
 * Примечание к ТЗ: методов VKWebAppGetSettings / VKWebAppShowSnackbar /
 * VKWebAppShowErrorBox в официальном SDK НЕ существует. Тема приходит
 * через событие VKWebAppUpdateConfig (поле data.scheme) и launch-параметр
 * vk_color_scheme; вместо snackbar используется собственный toast-слой
 * (API window.VK.notify совместим с будущим переходом на нативные UI).
 *
 * Экспортирует: window.VK
 */

(function () {
  'use strict';

  /* ================================================================
     1. ОКРУЖЕНИЕ
     ================================================================ */

  /** @type {Object|null} глобальный объект VK Bridge (из index.html) */
  var bridge = null;

  /**
   * Тип окружения:
   *   'vk-web'    — iframe приложения ВКонтакте (desktop/web)
   *   'vk-native' — мобильный клиент VK (WebView)
   *   'browser'   — обычный браузер, VK недоступен
   * @type {'vk-web'|'vk-native'|'browser'}
   */
  var env = 'browser';

  /** Кэш данных пользователя из VKWebAppGetUserInfo */
  var vkUser = null;

  /** Актуальная тема: 'light' | 'dark' */
  var currentTheme = 'light';

  /** Язык интерфейса из VK (ru/en/uk...), по-русски по умолчанию */
  var currentLang = 'ru';

  /**
   * Определяет окружение запуска. Безопасно, если window.vkBridge
   * не загрузился (CDN недоступен офлайн) — остаёмся в 'browser'.
   */
  function detectEnv() {
    bridge = window.vkBridge || null;
    try {
      var p = new URLSearchParams(window.location.search);
      if (p.has('vk_app_id') || p.has('vk_user_id')) {
        if (bridge && typeof bridge.isWebView === 'function' && bridge.isWebView()) {
          return 'vk-native';
        }
        return 'vk-web';
      }
    } catch (e) {}
    if (!bridge || typeof bridge.send !== 'function') {
      return 'browser';
    }
    try {
      if (bridge.isWebView && bridge.isWebView()) { return 'vk-native'; }
      if (bridge.isIframe && bridge.isIframe()) { return 'vk-web'; }
      if (bridge.isEmbedded && bridge.isEmbedded()) { return 'vk-web'; }
    } catch (e) {
      // Методы определения окружения не отвечают — считаем себя браузером
    }
    return 'browser';
  }

  /** @returns {boolean} true, если запущены внутри ВКонтакте */
  function isVK() {
    return env === 'vk-web' || env === 'vk-native';
  }

  /* ================================================================
     2. LAUNCH PARAMS (URL-параметры vk_*)
     ================================================================ */

  /** Ручной выбор пользователя: 'light' | 'dark' | 'auto' | null */
  var userThemePreference = null;
  /** Ключ VK Storage для темы оформления (баг 7731841: переживает чистку кеша) */
  var THEME_VK_KEY = 'myorder_theme_mode';
  /** Была ли локальная настройка темы (localStorage) до запуска */
  var hadLocalThemePref = false;
  try {
    var storedTheme = localStorage.getItem('myorder_user_theme');
    if (storedTheme === 'light' || storedTheme === 'dark' || storedTheme === 'auto') {
      hadLocalThemePref = true;
      userThemePreference = storedTheme === 'auto' ? null : storedTheme;
    }
  } catch (e) {}

  /** Последняя известная тема клиента VK ('light'|'dark'|null) */
  var vkClientTheme = null;

  /**
   * Тема ВКонтакте из значения схемы/внешнего вида.
   * space_gray — это СВЕТЛАЯ серая схема VK; тёмные схемы содержат dark
   * (vkcom_dark / space_dark) или приходят в поле appearance:'dark'
   * (баг 7731969: «Как в VK» не учитывала appearance).
   * @param {*} raw @returns {?string}
   */
  function vkSchemeTheme(raw) {
    var s = String(raw || '').toLowerCase();
    if (!s) { return null; }
    return /dark/i.test(s) ? 'dark' : 'light';
  }

  /**
   * Читает тему из строки запуска или сохранённого выбора пользователя.
   * 1. Сохранённый выбор пользователя (localStorage)
   * 2. Тестовый GET-параметр ?theme=dark|light
   * 3. Системный параметр ВКонтакте vk_color_scheme
   * @returns {string|null} 'dark' | 'light' | null
   */
  function themeFromLaunchParams() {
    try {
      if (userThemePreference === 'dark' || userThemePreference === 'light') {
        return userThemePreference;
      }
      var p = new URLSearchParams(window.location.search);
      var manual = p.get('theme');
      if (manual) { return String(manual).toLowerCase() === 'dark' ? 'dark' : 'light'; }
      return vkSchemeTheme(p.get('vk_color_scheme'));
    } catch (e) {
      return null;
    }
  }

  /**
   * Применяет режим темы ('light' | 'dark' | 'auto'), опционально сохраняя
   * его локально и отправляя в VK Storage.
   * @param {string} mode
   * @param {boolean} persist
   * @returns {string} итоговая тема ('light' | 'dark')
   */
  function applyThemeMode(mode, persist) {
    if (mode === 'auto') {
      userThemePreference = null;
      if (persist) {
        try { localStorage.setItem('myorder_user_theme', 'auto'); } catch (e) {}
        try { storageSet(THEME_VK_KEY, 'auto'); } catch (e) {}
      }
      var defaultTheme = vkClientTheme;
      if (!defaultTheme) {
        try {
          defaultTheme = vkSchemeTheme(new URLSearchParams(window.location.search).get('vk_color_scheme'));
        } catch (e) {}
      }
      applyTheme(defaultTheme || 'light', false);
      return currentTheme;
    }
    if (mode === 'dark' || mode === 'light') {
      userThemePreference = mode;
      if (persist) {
        try { localStorage.setItem('myorder_user_theme', mode); } catch (e) {}
        try { storageSet(THEME_VK_KEY, mode); } catch (e) {}
      }
      applyTheme(mode, false);
      return currentTheme;
    }
    return currentTheme;
  }

  /**
   * Язык интерфейса пользователя ВКонтакте. Клиент передаёт его параметром
   * vk_language (ru/en/uk/...) — читаем синхронно, чтобы не ждать событий.
   * @returns {string|null}
   */
  function langFromLaunchParams() {
    try {
      var p = new URLSearchParams(window.location.search);
      var lang = p.get('vk_language');
      return lang ? String(lang).toLowerCase() : null;
    } catch (e) {
      return null;
    }
  }

  /**
   * Читает цифровой ID пользователя из URL-параметров запуска vk_user_id.
   * Доступен СИНХРОННО с первого кадра без ожидания VKWebAppGetUserInfo.
   * @returns {string|null}
   */
  function userIdFromLaunchParams() {
    try {
      var p = new URLSearchParams(window.location.search);
      var uid = p.get('vk_user_id');
      if (uid && /^\d+$/.test(uid)) {
        return String(uid);
      }
      return null;
    } catch (e) {
      return null;
    }
  }

  // Если запущены в VK с vk_user_id, создаём базовый объект пользователя сразу
  var launchId = userIdFromLaunchParams();
  if (launchId) {
    vkUser = { id: Number(launchId) || launchId, first_name: '', last_name: '', _fromLaunchParams: true };
  }

  /* ================================================================
     3. ТЕМА LIGHT/DARK
     ================================================================ */

  /** Значения <meta name="theme-color"> под каждую тему */
  var THEME_COLOR = { light: '#2563EB', dark: '#0F172A' };

  /**
   * Применяет тему ко всему документу.
   * data-theme на <html> — единая точка переключения для CSS.
   * @param {'light'|'dark'} theme
   * @param {boolean} [isUserManual]
   */
  function applyTheme(theme, isUserManual) {
    currentTheme = theme === 'dark' ? 'dark' : 'light';
    if (isUserManual) {
      userThemePreference = currentTheme;
      // Сохраняем выбор только внутри VK (localStorage + VK Storage).
      // В обычном браузере ручная тема — на текущую сессию (тест 7.9.1).
      if (isVK()) {
        try { localStorage.setItem('myorder_user_theme', currentTheme); } catch (e) {}
        try { storageSet(THEME_VK_KEY, currentTheme); } catch (e) {}
      }
    }
    var root = document.documentElement;
    root.setAttribute('data-theme', currentTheme);
    root.style.colorScheme = currentTheme;

    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) { meta.setAttribute('content', THEME_COLOR[currentTheme]); }

    // Сообщаем приложению (app.js перекрашивает canvas-зависимые виджеты)
    window.dispatchEvent(new CustomEvent('vk:theme', { detail: { theme: currentTheme } }));
  }

  /**
   * Обработчик событий VK Bridge. Нас интересует VKWebAppUpdateConfig —
   * клиент ВК присылает его при старте и каждый раз при смене темы.
   * @param {{detail?: {type: string, data?: Object}}} event
   */
  function onBridgeEvent(event) {
    var detail = event && event.detail;
    if (!detail || typeof detail !== 'object') { return; }

    if (detail.type === 'VKWebAppUpdateConfig') {
      if (userThemePreference === 'dark' || userThemePreference === 'light') {
        // Пользователь явно выбрал фиксированную тему, не перебиваем её из VK
        return;
      }
      var data = detail.data || {};
      var vkTheme = vkSchemeTheme(data.appearance) || vkSchemeTheme(data.scheme);
      if (vkTheme) {
        vkClientTheme = vkTheme;
        applyTheme(vkTheme);
      }
      if (data.appearance_id) { /* зарезервировано: токены клиента VK */ }
    }

    if (detail.type === 'VKWebAppLanguageChangeUpdate' ||
        detail.type === 'VKWebAppLangChange') {
      var lang = (detail.data && detail.data.language) || null;
      if (lang) {
        currentLang = lang;
        window.dispatchEvent(new CustomEvent('vk:lang', { detail: { lang: lang } }));
      }
    }
  }

  /* ================================================================
     4. ПОЛЬЗОВАТЕЛЬ (graceful degradation — гость без имени)
     ================================================================ */

  /**
   * Запрашивает профиль пользователя. Ошибка (пользователь закрыл окно
   * авторизации, метод недоступен) НЕ считается фатальной: остаёмся гостем.
   * @returns {Promise<?Object>}
   */
  function loadUser() {
    if (!isVK() || !bridge) { return Promise.resolve(vkUser); }
    return Promise.resolve()
      .then(function () { return bridge.send('VKWebAppGetUserInfo'); })
      .then(function (user) {
        if (user) {
          vkUser = Object.assign({}, vkUser || {}, user);
          delete vkUser._fromLaunchParams;
          window.dispatchEvent(new CustomEvent('vk:user', { detail: vkUser }));
        }
        return vkUser;
      })
      .catch(function (err) {
        // Гостевой режим: тихо, без console.error (консоль должна быть чистой)
        console.info('[VK] Профиль недоступен, работаем гостем:', err && err.error_type || err);
        return vkUser;
      });
  }

  /* ================================================================
     5. TOAST-СЛОЙ (native-like уведомления)
     ================================================================ */

  /**
   * Показывает всплывающее уведомление над нижней навигацией.
   * Стиль — как системный snackbar на iOS/Android.
   * @param {string} message — текст
   * @param {'info'|'success'|'error'} [type='info']
   * @param {number} [duration=2800] — мс
   */
  function notify(message, type, duration) {
    type = type || 'info';
    duration = typeof duration === 'number' ? duration : 2800;

    var host = document.getElementById('vk-toasts');
    if (!host) {
      host = document.createElement('div');
      host.id = 'vk-toasts';
      host.className = 'vk-toasts';
      host.setAttribute('aria-live', 'polite');
      document.body.appendChild(host);
    }

    var toast = document.createElement('div');
    toast.className = 'vk-toast vk-toast--' + type;
    var text = document.createElement('span');
    text.className = 'vk-toast__text';
    text.textContent = message;               //textContent = безопасная вставка
    toast.appendChild(text);
    host.appendChild(toast);

    // Вход
    requestAnimationFrame(function () { toast.classList.add('vk-toast--in'); });

    var closed = false;
    function dismiss() {
      if (closed) { return; }
      closed = true;
      toast.classList.remove('vk-toast--in');
      toast.classList.add('vk-toast--out');
      setTimeout(function () {
        if (toast.parentNode) { toast.parentNode.removeChild(toast); }
      }, 260);
    }

    toast.addEventListener('click', dismiss);
    setTimeout(dismiss, duration);
    return dismiss;
  }

  /**
   * Копирует текст в буфер обмена: VK-мост, если доступен, иначе Clipboard API.
   * @param {string} text
   * @returns {Promise<boolean>}
   */
  function copyText(text) {
    if (isVK() && bridge) {
      return Promise.resolve()
        .then(function () { return bridge.send('VKWebAppCopyText', { text: text }); })
        .then(function () { return true; })
        .catch(function () { return fallbackCopy(text); });
    }
    return fallbackCopy(text);
  }

  /** @param {string} text @returns {Promise<boolean>} */
  function fallbackCopy(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text)
        .then(function () { return true; })
        .catch(function () { return legacyCopy(text); });
    }
    return Promise.resolve(legacyCopy(text));
  }

  /** @param {string} text @returns {boolean} */
  function legacyCopy(text) {
    try {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.left = '-9999px';
      document.body.appendChild(ta);
      ta.select();
      var ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    } catch (e) {
      return false;
    }
  }

  /* ================================================================
     6.1 ХРАНИЛИЩЕ ПОЛЬЗОВАТЕЛЯ (VK Storage)
     ================================================================ */

  /**
   * Читает значение из пользовательского хранилища ВКонтакте.
   * Оно серверное и привязано к VK ID, поэтому состояние, записанное на
   * одном устройстве, доступно на всех остальных устройствах пользователя.
   * Вне VK или при ошибке возвращает null (graceful degradation).
   * @param {string} key
   * @returns {Promise<?string>}
   */
  function storageGet(key) {
    if (!isVK() || !bridge || typeof bridge.send !== 'function') {
      return Promise.resolve(null);
    }
    return Promise.resolve()
      .then(function () { return bridge.send('VKWebAppStorageGet', { keys: [String(key)] }); })
      .then(function (res) {
        var items = (res && (res.keys || res.items)) || [];
        for (var i = 0; i < items.length; i++) {
          if (items[i] && items[i].key === String(key)) {
            return typeof items[i].value === 'string' ? items[i].value : null;
          }
        }
        return null;
      })
      .catch(function () { return null; });
  }

  /**
   * Пишет значение в пользовательское хранилище ВКонтакте.
   * @param {string} key
   * @param {string} value
   * @returns {Promise<boolean>} true, если запись подтверждена клиентом VK
   */
  function storageSet(key, value) {
    if (!isVK() || !bridge || typeof bridge.send !== 'function') {
      return Promise.resolve(false);
    }
    return Promise.resolve()
      .then(function () {
        return bridge.send('VKWebAppStorageSet', { key: String(key), value: String(value) });
      })
      .then(function () { return true; })
      .catch(function () { return false; });
  }

  /* ================================================================
     6.2 ССЫЛКА НА ПРИЛОЖЕНИЕ
     ================================================================ */

  /** @const {string} резервный ID приложения ВКонтакте («Мой Порядок») */
  var FALLBACK_APP_ID = '54889953';

  /**
   * ID приложения: из launch-параметра vk_app_id, иначе резервный.
   * @returns {string}
   */
  function appId() {
    try {
      var p = new URLSearchParams(window.location.search);
      var id = p.get('vk_app_id') || '';
      if (/^\d+$/.test(id)) { return id; }
    } catch (e) {}
    return FALLBACK_APP_ID;
  }

  /**
   * Каноническая ссылка на приложение ВКонтакте. Шеринг внутри VK обязан
   * вести на vk.com/app<id>, а не на внешний домен: иначе пользователь
   * получает ссылку на сайт-хостинг вместо мини-приложения (замечание
   * модерации).
   * @returns {string}
   */
  function appLink() {
    return 'https://vk.com/app' + appId();
  }

  /* ================================================================
     6.3 ШАРИНГ
     ================================================================ */

  /**
   * Делится приложением: VKWebAppShare внутри VK, navigator.share в
   * обычном браузере, копирование ссылки — как последний fallback.
   * @returns {Promise<void>}
   */
  function shareApp() {
    var link = isVK() ? appLink() : (window.location.origin + window.location.pathname);
    var title = 'МОЙ ПОРЯДОК — порядок в платежах, документах и делах';

    if (isVK() && bridge) {
      return Promise.resolve()
        .then(function () { return bridge.send('VKWebAppShare', { link: link }); })
        .then(function (res) {
          if (res && res.type === 'wall') { notify('Опубликовано на стене', 'success'); }
        })
        .catch(function (err) {
          // Пользователь закрыл окно шаринга — не считаем это ошибкой
          var type = (err && err.error_type) || '';
          if (type !== 'user_dismiss' && type !== 'user_cancel') {
            notify('Не удалось поделиться из ВКонтакте', 'error');
          }
        });
    }

    if (navigator.share) {
      return navigator.share({ title: title, url: link })
        .catch(function () { /* отмена пользователя — тихо */ });
    }

    return copyText(link).then(function (ok) {
      notify(ok ? 'Ссылка скопирована' : 'Скопируйте ссылку из адресной строки', ok ? 'success' : 'info');
    });
  }

  /* ================================================================
     6.4 СКАЧИВАНИЕ ФАЙЛОВ
     ================================================================ */

  /**
   * Скачивание файла через нативный VK Bridge (баг 7731942: на Android
   * обычный <a download> с blob: молча ничего не сохранял).
   * В браузере возвращает false — вызывающий код использует <a download>.
   * @param {string} url
   * @param {string} filename
   * @returns {Promise<boolean>}
   */
  function downloadFile(url, filename) {
    return downloadFileResult(url, filename).then(function (res) { return res.ok; });
  }

  /**
   * 7733578/7733738: подробный результат скачивания, чтобы отмена
   * пользователем не запускала повторное окно и не показывала «Скачано».
   * @param {string} url @param {string} filename
   * @returns {Promise<{ok: boolean, cancelled: boolean, unavailable: boolean}>}
   */
  function downloadFileResult(url, filename) {
    if (!isVK() || !bridge || typeof bridge.send !== 'function') {
      return Promise.resolve({ ok: false, cancelled: false, unavailable: true });
    }
    return Promise.resolve()
      .then(function () {
        return bridge.send('VKWebAppDownloadFile', {
          url: String(url),
          filename: String(filename)
        });
      })
      .then(function (res) {
        return {
          ok: Boolean(res && (res.result === undefined || res.result)),
          cancelled: false,
          unavailable: false
        };
      })
      .catch(function (err) {
        var type = String((err && (err.error_type || err.name || err.message)) || '');
        var cancelled = /cancel|dismiss/i.test(type);
        return { ok: false, cancelled: cancelled, unavailable: false };
      });
  }

  /* ================================================================
     7. ИНИЦИАЛИЗАЦИЯ
     ================================================================ */

  /**
   * Точка входа. Вызывается одинжды при загрузке страницы.
   * Никаких блокирующих операций: приложение стартует мгновенно,
   * данные VK подтягиваются асинхронно.
   */
  function init() {
    env = detectEnv();

    // 0. Язык из launch-параметров доступен сразу, без ожидания событий
    var launchLang = langFromLaunchParams();
    if (launchLang) { currentLang = launchLang; }

    // Тема клиента VK из launch-параметра — пригодится режиму «Как в VK»
    try {
      vkClientTheme = vkSchemeTheme(new URLSearchParams(window.location.search).get('vk_color_scheme'));
    } catch (e) {}

    // 1. Тема. Источник по приоритету: ручной тест (?theme=) → launch-параметр
    //    VK → light. Системную тему ОС НЕ читаем: вне ВКонтакте приложение по
    //    критериям этапа обязано выглядеть как раньше (светлая тема).
    applyTheme(themeFromLaunchParams() || 'light');

    if (!isVK()) {
      // Browser-режим: bridge не трогаем, работает только ручной тест темы
      return;
    }

    // 2. Подписка на события клиента (тема, язык) — до VKWebAppInit
    if (bridge.subscribe) { bridge.subscribe(onBridgeEvent); }

    // 3. VKWebAppInit — обязательный ПЕРВЫЙ вызов моста для мобильных клиентов
    Promise.resolve()
      .then(function () { return bridge.send('VKWebAppInit'); })
      .catch(function () { /* desktop web может не отвечать — не критично */ })
      .then(function () {
        // 3.1. Тема из VK Storage: после очистки кеша настройка должна
        // восстановиться (баг 7731841). Если в облаке пусто — выгружаем локальную.
        return storageGet(THEME_VK_KEY).then(function (cloudMode) {
          if (cloudMode === 'auto' || cloudMode === 'light' || cloudMode === 'dark') {
            hadLocalThemePref = true;
            applyThemeMode(cloudMode, false);
            try { localStorage.setItem('myorder_user_theme', cloudMode); } catch (e) {}
          } else if (hadLocalThemePref) {
            storageSet(THEME_VK_KEY, userThemePreference || 'auto');
          }
        });
      })
      .catch(function () {});

    // 4. Тема из launch-параметра могла отсутствовать — запрашиваем конфиг
    //    (клиент сам пришлёт VKWebAppUpdateConfig; явный запрос не нужен)

    // 5. Профиль пользователя (graceful: отказ = гостевой режим)
    loadUser();
  }

  // Стартуем сразу: модуль подключается в <head> после SDK, DOM не нужен
  init();

  /* ================================================================
     8. ЭКСПОРТ
     ================================================================ */

  /**
   * Публичный API интеграции с VK.
   * @namespace VK
   */
  window.VK = {
    /** 'vk-web' | 'vk-native' | 'browser' */
    env: function () { return env; },
    /** @returns {boolean} */
    isVK: isVK,
    /** @returns {'light'|'dark'} */
    theme: function () { return currentTheme; },
    /** @returns {string} 'ru' | 'en' | ... */
    lang: function () { return currentLang; },
    /** @returns {?Object} профиль из VK или null (гость) */
    user: function () { return vkUser; },
    /**
     * Проверенный VK ID пользователя. Значение из URL (vk_user_id) НЕ
     * используется: подпись launch-параметров клиент проверить не может,
     * поэтому URL-ID нельзя доверять для прав владельца/VIP (отчёт
     * VK Testers 7732014). До ответа VKWebAppGetUserInfo — null.
     * @returns {string|null}
     */
    userId: function () {
      if (vkUser && vkUser.id && !vkUser._fromLaunchParams) {
        return String(vkUser.id);
      }
      return null;
    },
    /** @returns {string} имя для приветствия ('' если гость) */
    firstName: function () { return vkUser && vkUser.first_name ? String(vkUser.first_name) : ''; },
    /** @returns {Promise<?Object>} перечитать профиль */
    loadUser: loadUser,
    /** Ручное переключение темы */
    setTheme: function (t) { applyTheme(t === 'dark' ? 'dark' : 'light', true); },
    /** Текущий режим темы ('light' | 'dark' | 'auto') */
    themeMode: function () { return userThemePreference || 'auto'; },
    /** Установка режима темы ('light' | 'dark' | 'auto') */
    setThemeMode: function (mode) {
      return applyThemeMode(mode, true);
    },
    /** Быстрая смена темы в текущей сессии (без записи в хранилище) */
    toggleTheme: function () {
      var next = currentTheme === 'dark' ? 'light' : 'dark';
      userThemePreference = next;
      applyTheme(next, false);
      return next;
    },
    /** @returns {Promise<void>} */
    share: shareApp,
    /** @returns {Promise<?string>} значение из VK Storage или null */
    storageGet: storageGet,
    /** @returns {Promise<boolean>} запись в VK Storage */
    storageSet: storageSet,
    /** @returns {string} ссылка на мини-приложение vk.com/app<id> */
    appLink: appLink,
    /** @returns {Function} отмена показа */
    notify: notify,
    /** @returns {Promise<boolean>} */
    copyText: copyText,
    /** @returns {Promise<boolean>} скачивание файла через VK Bridge */
    downloadFile: downloadFile,
    /** @returns {Promise<{ok: boolean, cancelled: boolean, unavailable: boolean}>} */
    downloadFileResult: downloadFileResult,
    /**
     * Тактильный отклик через VK Bridge или Web Vibration API.
     * @param {'impact'|'notification'|'selection'} [type='impact']
     * @param {string} [style='light'] 'light' | 'medium' | 'heavy' | 'success' | 'warning' | 'error'
     */
    taptic: function (type, style) {
      try {
        if (bridge && typeof bridge.send === 'function' && isVK()) {
          if (type === 'notification') {
            bridge.send('VKWebAppTapticNotificationOccurred', { result: style || 'success' }).catch(function () {});
            return;
          }
          if (type === 'selection') {
            bridge.send('VKWebAppTapticSelectionChanged').catch(function () {});
            return;
          }
          bridge.send('VKWebAppTapticImpactOccurred', { style: style || 'light' }).catch(function () {});
          return;
        }
        if (typeof navigator !== 'undefined' && navigator.vibrate) {
          if (type === 'notification' && style === 'success') {
            navigator.vibrate([15, 60, 25]);
          } else {
            navigator.vibrate(12);
          }
        }
      } catch (e) {}
    },
    /** Ссылка на сырой bridge (для Pro-модуля и будущих этапов) */
    bridge: function () { return bridge; }
  };
})();
