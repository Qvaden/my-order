/**
 * МОЙ ПОРЯДОК — семейный доступ (Этап 12.7, PRO ONLY)
 *
 * Что это. Несколько человек ведут один household: коммуналка, интернет,
 * показания счётчиков, общие дела. Каждый со своего устройства и своего
 * аккаунта ВК, без общего сервера приложения.
 *
 * Почему именно файл, а не VK Storage. CloudSync пишет бэкап в VK Storage,
 * но это хранилище привязано к АККАУНТУ: второй человек не прочитает то, что
 * положил первый. Единственный бесплатный общий канал между двумя людьми без
 * своего бэкенда — файл в облачной папке (OneDrive/Dropbox/iCloud), куда оба
 * имеют доступ. Его даёт File System Access API: на первом устройстве человек
 * один раз выбирает общий файл, дальше синхронизацию делает само облако.
 *
 * Транспорт поэтому абстрагирован (read/write по sharedDataKey):
 *   • file — FSAA, основной путь на проде;
 *   • http — localhost-only подменный канал, нужен чтобы multi-user сценарий
 *     проверялся двумя браузерами в тестах без ручного выбора папки.
 *     Вне localhost он не поднимается никогда, так что в проде второго пути
 *     наружу нет.
 *
 * Консистентность — eventual. Победило то, у что updatedAt позже (latest
 * wins); удаление — tombstone, он приоритетнее изменения. Локальные id
 * IndexedDB для слияния непригодны (у обоих участников первый платёж имеет
 * id=1), поэтому сущности сопоставляются по uid — его db.js выдаёт сам.
 *
 * Приватность. В общий файл уходит ТОЛЬКО то, что помечено familyScope =
 * 'family'. По умолчанию общие: ЖКХ/интернет/мобильная связь, дела, счётчики
 * и показания. По умолчанию личные: любые документы и категории «Кредиты» и
 * «Личные» — паспорт и медсправки в семью не утекут, даже если человек
 * забыл переключатель.
 *
 * Экспортирует: window.Family
 */

(function () {
  'use strict';

  /* ================================================================
     1. КОНСТАНТЫ
     ================================================================ */

  /** @const {string} ключ settings: id активной семьи (null — вне семьи) */
  var SET_ACTIVE = 'activeFamilyId';

  /** @const {string} ключ settings: журнал удалений (tombstones) */
  var SET_TOMBSTONES = 'family_tombstones';

  /** @const {string} ключ settings: локальный id пользователя */
  var KEY_LOCAL_UID = 'myorder_local_uid';

  /** @const {string} ключ localStorage: ожидающее приглашение без снимка */
  var KEY_PENDING_INVITE = 'myorder_family_pending_invite';

  /** @const {string} ключ localStorage: отправленная заявка на вступление */
  var KEY_PENDING_JOIN = 'myorder_family_pending_join';

  /** @const {string} ключ localStorage: можно вернуть семью после выхода */
  var KEY_LEAVE_UNDO = 'myorder_family_leave_undo';

  /** @const {number} срок действия ссылки-приглашения (72 часа) */
  var INVITE_TTL_MS = 72 * 60 * 60 * 1000;

  /** Префикс localStorage: закреплённый администратор семьи (7733817) */
  var ADMIN_PIN_PREFIX = 'myorder_family_admin_';

  /** @const {number} предел длины снимка семьи в ссылке-приглашении */
  var INVITE_SNAP_LIMIT = 3000;

  /** @const {number} tombstone «помнит» удаления столько суток */
  var TOMBSTONE_TTL_DAYS = 120;

  /** @const {number} период фоновой синхронизации, мс (условие этапа — 5 мин) */
  var SYNC_INTERVAL = 5 * 60 * 1000;

  /** @const {number} не чаще одного фонового pull за окно, мс */
  var PULL_THROTTLE = 30 * 1000;

  /**
   * Идентификатор приложения в ссылке-приглашении. Реальный app id присылает
   * сам ВКонтакте (vk_app_id в параметрах запуска); константа — только фолбэк
   * для браузера, куда эти параметры не приходят.
   * @const {string}
   */
  var FALLBACK_APP_ID = '0';

  /** @const {string} маршрут приглашения внутри приложения */
  var INVITE_ROUTE = 'family-invite';

  /**
   * Хранилища, участвующие в семейном обмене. settings и families — нет:
   * тема, язык и состав семьи не мигрируют между людьми (условие этапа).
   * @const {string[]}
   */
  var SHARED_STORES = ['payments', 'tasks', 'documents', 'meters', 'meter_readings'];

  /**
   * Категории платежей, которые по умолчанию считаются общими. ТЗ этапа
   * называет их явно; всё остальное (в т.ч. «Кредиты» и «Личные») — личное.
   * @const {string[]}
   */
  var SHARED_PAYMENT_CATEGORIES = ['Коммунальные', 'Интернет', 'Мобильная связь'];

  /** @const {Object.<string, boolean>} scope по умолчанию для новых записей */
  var SCOPE_LABELS = { family: 'Общая', personal: 'Личная' };

  /* ================================================================
     2. СОСТОЯНИЕ
     ================================================================ */

  /** @type {boolean} слушатели привязаны (только PRO) */
  var bound = false;

  /** @type {number|null} id интервала синхронизации */
  var timerId = null;

  /** @type {number} время последнего pull, мс epoch (троттлинг) */
  var lastPullAt = 0;

  /** @type {boolean} идёт ли сейчас обмен */
  var busy = false;

  /** @type {Object|null} handle общего файла (память сессии) */
  var familyFileHandle = null;

  /** @type {?Promise<Object>} кэш активной семьи, чтобы не читать БД на каждый чих */
  var activeCache = null;

  /** @type {Array<Object>} заявки на вступление (только для администратора) */
  var inviteRequestsCache = [];

  /* ================================================================
     3. УТИЛИТЫ
     ================================================================ */

  /** @returns {boolean} активен ли PRO */
  function isPro() {
    return Boolean(window.ProManager && window.ProManager.isPro && window.ProManager.isPro());
  }

  /** @param {string} message @param {string} [type] */
  function toast(message, type) {
    if (window.VK && typeof window.VK.notify === 'function') {
      window.VK.notify(message, type || 'info');
    }
  }

  /**
   * Русская плюрализация: 1 участник / 2 участника / 5 участников.
   * @param {number} n @param {string} one @param {string} few @param {string} many
   * @returns {string}
   */
  function plural(n, one, few, many) {
    var mod10 = n % 10;
    var mod100 = n % 100;
    if (mod10 === 1 && mod100 !== 11) { return one; }
    if (mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20)) { return few; }
    return many;
  }

  /**
   * uuid v4. Тот же приём, что в db.js: крипто-генератор, с фолбэками для
   * движков без randomUUID.
   * @returns {string}
   */
  function uuid() {
    var c = window.crypto;
    if (c && typeof c.randomUUID === 'function') {
      try { return c.randomUUID(); } catch (err) { /* ниже */ }
    }
    if (c && typeof c.getRandomValues === 'function') {
      var b = new Uint8Array(16);
      c.getRandomValues(b);
      b[6] = (b[6] & 0x0f) | 0x40;
      b[8] = (b[8] & 0x3f) | 0x80;
      var hex = [];
      for (var i = 0; i < 16; i++) { hex.push((b[i] + 0x100).toString(16).slice(1)); }
      return hex.slice(0, 4).join('') + '-' + hex.slice(4, 6).join('') + '-' +
        hex.slice(6, 8).join('') + '-' + hex.slice(8, 10).join('') + '-' +
        hex.slice(10, 16).join('');
    }
    var out = '';
    for (var j = 0; j < 36; j++) {
      out += (j === 8 || j === 13 || j === 18 || j === 23) ? '-'
        : (j === 14 ? '4' : Math.floor(Math.random() * 16).toString(16));
    }
    return out;
  }

  /**
   * Локальный ключ localStorage с защитой от приватного режима.
   * @param {string} key @returns {string|null}
   */
  function lsGet(key) {
    try { return localStorage.getItem(key); } catch (err) { return null; }
  }

  /** @param {string} key @param {string} value @returns {boolean} */
  function lsSet(key, value) {
    try {
      localStorage.setItem(key, value);
      return true;
    } catch (err) {
      console.info('[Family] localStorage недоступен для записи:', err && err.name);
      return false;
    }
  }

  /** @param {string} key */
  function lsRemove(key) {
    try { localStorage.removeItem(key); } catch (err) { /* игнорируем */ }
  }

  /**
   * 7733817: закрепляем администратора семьи вне IndexedDB. Правка записи
   * семьи в JSON/IndexedDB не должна делать участника администратором.
   * @param {string} familyId @returns {?string}
   */
  function getPinnedAdmin(familyId) {
    return familyId ? lsGet(ADMIN_PIN_PREFIX + familyId) : null;
  }

  /** @param {string} familyId @param {string} userId */
  function setPinnedAdmin(familyId, userId) {
    if (familyId && userId) { lsSet(ADMIN_PIN_PREFIX + familyId, String(userId)); }
  }

  /**
   * Идентификатор «меня». Внутри VK — реальный user_id, вне — стабильный
   * локальный uuid, переживающий перезагрузку (иначе после каждого старта
   * записи «сменили бы владельца»).
   * @returns {string}
   */
  function myUserId() {
    // Только проверенный VK ID (из VKWebAppGetUserInfo), не из URL:
    // vk_user_id в строке запуска можно подделать (отчёт 7732014).
    var vkId = window.VK && typeof window.VK.userId === 'function' ? window.VK.userId() : null;
    if (vkId) { return 'vk_' + vkId; }

    var cached = lsGet(KEY_LOCAL_UID);
    if (cached) { return cached; }

    var fresh = 'local_' + uuid();
    lsSet(KEY_LOCAL_UID, fresh);
    return fresh;
  }

  /** @returns {string} имя пользователя для подписи участника */
  function myDisplayName() {
    var vk = window.VK && typeof window.VK.user === 'function' ? window.VK.user() : null;
    if (vk && vk.first_name) { return vk.first_name; }
    return 'Я';
  }

  /* ================================================================
     4. SETTINGS (активная семья)
     ================================================================ */

  /**
   * Читает запись settings как объект { key, value } или null.
   * @param {string} key @returns {Promise<?>}
   */
  function readSetting(key) {
    if (!window.DB) { return Promise.resolve(null); }
    return window.DB.get('settings', key)
      .then(function (rec) { return rec && 'value' in rec ? rec.value : null; })
      .catch(function () { return null; });
  }

  /**
   * Пишет настройку settings, не зная, существует ли она (add или update).
   * @param {string} key @param {*} value @returns {Promise<void>}
   */
  function writeSetting(key, value) {
    if (!window.DB) { return Promise.reject(new Error('База данных не готова')); }

    return window.DB.get('settings', key).then(function (rec) {
      if (rec) { return window.DB.update('settings', key, { value: value }); }
      return window.DB.add('settings', { key: key, value: value });
    }).then(function () {
      if (key === SET_ACTIVE) { activeCache = null; }
    });
  }

  /* ================================================================
     5. МОДЕЛЬ СЕМЬИ
     ================================================================ */

  /**
   * Приводит роли участников к единственному админу (adminUserId).
   * Защищает от подмены role в JSON/IndexedDB (7733817): участник не может
   * назначить себя администратором, просто поправив поле role.
   * @param {Array} members
   * @param {string} adminId
   * @returns {Array}
   */
  function normalizeMembers(members, adminId) {
    var out = [];
    var seen = {};
    (Array.isArray(members) ? members : []).forEach(function (m) {
      if (!m || !m.userId || seen[m.userId]) { return; }
      seen[m.userId] = true;
      out.push({
        userId: String(m.userId),
        role: String(m.userId) === String(adminId) ? 'admin' : 'member',
        name: String(m.name || 'Участник').replace(/[<>]/g, '').slice(0, 60),
        joinedAt: m.joinedAt || ''
      });
    });
    if (adminId && !seen[String(adminId)]) {
      out.unshift({ userId: String(adminId), role: 'admin', name: 'Администратор', joinedAt: '' });
    }
    return out;
  }

  /**
   * Активная семья: запись из store `families` по settings.activeFamilyId.
   * Кэшируется на сессию и сбрасывается при любой смене состава.
   * @param {boolean} [force] — прочитать заново
   * @returns {Promise<?Object>}
   */
  function activeFamily(force) {
    if (!window.DB) { return Promise.resolve(null); }
    if (activeCache && !force) { return Promise.resolve(activeCache); }

    return readSetting(SET_ACTIVE).then(function (id) {
      if (!id && id !== 0) { activeCache = null; return null; }
      return window.DB.get('families', id).then(function (fam) {
        if (!fam) {
          // запись семьи удалена, а ссылка осталась — чиним молча
          activeCache = null;
          return writeSetting(SET_ACTIVE, null).then(function () { return null; });
        }
        // 7733817: если в IndexedDB подменили администратора/роли,
        // возвращаем закреплённого администратора из localStorage.
        var pinnedAdmin = getPinnedAdmin(fam.id);
        if (!pinnedAdmin) {
          pinnedAdmin = fam.adminUserId;
          setPinnedAdmin(fam.id, pinnedAdmin);
        } else if (String(pinnedAdmin) !== String(fam.adminUserId)) {
          fam.adminUserId = pinnedAdmin;
          window.DB.update('families', fam.id, { adminUserId: pinnedAdmin }).catch(function () {});
        }
        var normalized = normalizeMembers(fam.members, fam.adminUserId);
        if (JSON.stringify(normalized) !== JSON.stringify(fam.members || [])) {
          fam.members = normalized;
          window.DB.update('families', fam.id, { members: normalized }).catch(function () {});
        }
        activeCache = fam;
        return fam;
      });
    });
  }

  /** @returns {boolean} активна ли семья (синхронно, по кэшу) */
  function isActive() {
    return Boolean(activeCache);
  }

  /** @returns {?string} название активной семьи для шапки */
  function activeName() {
    return activeCache ? activeCache.name : null;
  }

  /**
   * Роль текущего пользователя в активной семье.
   * @returns {?string} 'admin' | 'member' | null (вне семьи)
   */
  function myRole() {
    if (!activeCache) { return null; }
    var me = myUserId();
    for (var i = 0; i < activeCache.members.length; i++) {
      if (activeCache.members[i].userId === me) { return activeCache.members[i].role; }
    }
    return null;
  }

  /** @returns {boolean} администрирует ли текущий пользователь семью */
  function isAdmin() {
    return myRole() === 'admin';
  }

  /**
   * 7733817: администратор закреплён вне IndexedDB. Даже если подменить
   * запись семьи в JSON/IndexedDB, управлять составом сможет только
   * изначально закреплённый администратор.
   * @returns {boolean}
   */
  function isRealAdmin() {
    if (!activeCache || !isAdmin()) { return false; }
    var pinned = getPinnedAdmin(activeCache.id);
    return !pinned || String(pinned) === myUserId();
  }

  /**
   * Сохраняет семью в store и обновляет кэш. Состав меняется редко, поэтому
   * лишние оптимистичные блокировки не нужны.
   * @param {Object} family @returns {Promise<Object>}
   */
  function saveFamily(family) {
    family.updatedAt = new Date().toISOString();
    activeCache = family;

    return window.DB.get('families', family.id).then(function (existing) {
      if (existing) { return window.DB.update('families', family.id, family); }
      return window.DB.add('families', family);
    }).then(function () { return family; });
  }

  /* ================================================================
     6. СОЗДАНИЕ СЕМЬИ (ADMIN)
     ================================================================ */

  /**
   * Создаёт семью: uuid семьи, общий ключ, единственный участник-админ.
   *
   * PRO проверяется здесь, а не только в UI: `Family.create()` доступна из
   * консоли и из теста, и отказ должен быть в коде, а не в CSS.
   *
   * @param {string} name — название, которое ввёл человек
   * @returns {Promise<{ok: boolean, family: ?Object, message: string}>}
   */
  function create(name) {
    if (!isPro()) {
      return Promise.resolve({ ok: false, family: null, message: 'Семейный доступ доступен только в PRO.' });
    }
    if (!window.DB) {
      return Promise.resolve({ ok: false, family: null, message: 'База данных ещё не готова.' });
    }

    var clean = String(name || '').trim().slice(0, 60);
    if (!clean) {
      return Promise.resolve({ ok: false, family: null, message: 'Введите название семьи.' });
    }

    var now = new Date().toISOString();
    var family = {
      id: uuid(),
      sharedDataKey: uuid(),
      name: clean,
      adminUserId: myUserId(),
      members: [{
        userId: myUserId(),
        role: 'admin',
        name: myDisplayName(),
        joinedAt: now
      }],
      createdAt: now,
      updatedAt: now
    };

    return window.DB.add('families', family)
      .then(function () { return writeSetting(SET_ACTIVE, family.id); })
      .then(function () {
        activeCache = family;
        setPinnedAdmin(family.id, family.adminUserId);
        lsRemove(KEY_LEAVE_UNDO);
        clearPendingInvite();
        bind();
        return pushNow({ silent: true }).then(function () {
          console.info('[Family] Семья «' + clean + '» создана, участников 1.');
          return { ok: true, family: family, message: 'Семьёй «' + clean + '» управляете вы.' };
        });
      })
      .catch(function (err) {
        console.info('[Family] Создание семьи не удалось:', err && err.message || err);
        return { ok: false, family: null, message: 'Не удалось создать семью: ' + (err && err.message || err) };
      });
  }

  /**
   * Канал для приглашений: запись приглашения и заявки хранится отдельно от
   * общего файла семьи по одноразовому токену. Ссылка не содержит ни
   * sharedDataKey, ни данных администратора (7733821).
   * @returns {boolean}
   */
  function inviteChannelAvailable() {
    return httpChannelAvailable() || vkCloudAvailable();
  }

  /** @returns {string} случайный одноразовый токен приглашения */
  function newInviteToken() {
    return uuid().replace(/-/g, '') + Math.floor(Math.random() * 0xffffffff).toString(16).padStart(8, '0');
  }

  /** @returns {string} база для hash-ссылки приглашения */
  function inviteBaseUrl() {
    try {
      var p = new URLSearchParams(window.location.search);
      var appId = p.get('vk_app_id') || p.get('vk_ref') || '';
      var realId = /^[0-9]+$/.test(String(appId)) ? appId : null;
      return realId
        ? 'https://vk.com/app' + realId + '/#'
        : window.location.origin + window.location.pathname + '#';
    } catch (err) {
      return 'https://vk.com/app' + FALLBACK_APP_ID + '/#';
    }
  }

  /**
   * Создаёт одноразовое приглашение на 72 часа и возвращает ссылку.
   * @param {Object} family
   * @returns {Promise<string>}
   */
  function inviteLink(family) {
    if (!family) { return Promise.resolve(''); }
    if (!inviteChannelAvailable()) {
      return Promise.reject(new Error('Приглашения по ссылке требуют облачный общий файл.'));
    }
    var token = newInviteToken();
    var exp = Date.now() + INVITE_TTL_MS;
    var record = {
      kind: 'myorder-family-invite',
      version: 1,
      token: token,
      familyName: family.name,
      exp: exp,
      createdAt: new Date().toISOString(),
      status: 'open',
      request: null
    };
    return transportWriteKey(token, record).then(function (res) {
      if (!res || !res.ok) {
        throw new Error((res && res.message) || 'Не удалось создать приглашение');
      }
      var now = Date.now();
      var invites = (Array.isArray(family.invites) ? family.invites : []).filter(function (it) {
        return it && it.id && it.exp > now;
      });
      if (invites.length >= 20) { invites = invites.slice(-19); }
      invites.push({ id: token, exp: exp, createdAt: record.createdAt });
      var next = Object.assign({}, family, { invites: invites });
      return saveFamily(next).then(function () {
        var params = new URLSearchParams();
        params.set('invite', token);
        params.set('name', family.name);
        params.set('exp', String(exp));
        return inviteBaseUrl() + INVITE_ROUTE + '?' + params.toString();
      });
    });
  }

  /**
   * Разбирает адрес приглашения. Новый формат: `#family-invite?invite=<token>`
   * (без ключа семьи, данных администратора и снимка). Старый формат с key
   * поддерживается только для совместимости.
   * @param {string} [href]
   * @returns {?{token: string, key: string, from: string, name: string, snap: ?Object, exp: number, expired: boolean}}
   */
  function parseInviteUrl(href) {
    var raw = href || window.location.href;
    var hashIdx = raw.indexOf('#');
    if (hashIdx === -1) { return null; }

    var hash = raw.slice(hashIdx + 1);
    var qIdx = hash.indexOf('?');
    var route = (qIdx === -1 ? hash : hash.slice(0, qIdx)).replace(/^\//, '');
    if (route !== INVITE_ROUTE) { return null; }

    var params = new URLSearchParams(qIdx === -1 ? '' : hash.slice(qIdx + 1));
    var token = params.get('invite') || '';
    var legacyKey = params.get('key') || '';
    if (!token && !legacyKey) { return null; }
    if (token && !/^[0-9a-f]{16,64}$/i.test(token)) { return null; }

    var snap = null;
    var snapRaw = params.get('snap');
    if (snapRaw && legacyKey) {
      snap = decodeInviteSnapshot(snapRaw);
      if (snap && snap.family && snap.family.sharedDataKey && snap.family.sharedDataKey !== legacyKey) {
        snap = null;
      }
    }

    var exp = Number(params.get('exp') || 0);
    var expired = Boolean(exp && Date.now() > exp);

    return {
      token: token,
      key: legacyKey,
      from: legacyKey ? (params.get('from') || '') : '',
      name: params.get('name') || '',
      snap: snap,
      exp: exp || 0,
      expired: expired
    };
  }

  /* ---------- Ожидающее приглашение и возврат после выхода ---------- */

  function pendingInvite() {
    var raw = lsGet(KEY_PENDING_INVITE);
    if (!raw) { return null; }
    try {
      var p = JSON.parse(raw);
      if (p && typeof p.key === 'string' && p.key) {
        return { key: p.key, from: p.from || '', name: p.name || '' };
      }
    } catch (err) { /* битый JSON */ }
    return null;
  }

  function setPendingInvite(invite) {
    if (!invite || !invite.key) { return; }
    lsSet(KEY_PENDING_INVITE, JSON.stringify({
      key: invite.key,
      from: invite.from || '',
      name: invite.name || ''
    }));
  }

  function clearPendingInvite() {
    lsRemove(KEY_PENDING_INVITE);
  }

  /* ---------- Заявка на вступление (одобрение администратора, 7733821) ---------- */

  /**
   * @returns {?{token: string, name: string, exp: number, sentAt: string}}
   */
  function pendingJoin() {
    var raw = lsGet(KEY_PENDING_JOIN);
    if (!raw) { return null; }
    try {
      var p = JSON.parse(raw);
      if (p && typeof p.token === 'string' && p.token) {
        return { token: p.token, name: p.name || '', exp: Number(p.exp || 0), sentAt: p.sentAt || '' };
      }
    } catch (err) { /* битый JSON */ }
    return null;
  }

  function setPendingJoin(info) {
    if (!info || !info.token) { return; }
    lsSet(KEY_PENDING_JOIN, JSON.stringify({
      token: info.token,
      name: info.name || '',
      exp: Number(info.exp || 0),
      sentAt: info.sentAt || new Date().toISOString()
    }));
  }

  function clearPendingJoin() {
    lsRemove(KEY_PENDING_JOIN);
  }

  /**
   * Читает запись приглашения по одноразовому токену.
   * @param {string} token @returns {Promise<?Object>}
   */
  function readInviteRecord(token) {
    if (!token || !inviteChannelAvailable()) { return Promise.resolve(null); }
    return transportRead(token).then(function (rec) {
      if (!rec || rec.kind !== 'myorder-family-invite' || rec.token !== token) { return null; }
      return rec;
    }).catch(function () { return null; });
  }

  /**
   * @param {string} token @param {Object} rec @returns {Promise<Object>}
   */
  function writeInviteRecord(token, rec) {
    if (!token || !rec) { return Promise.resolve({ ok: false, message: 'Нет данных приглашения' }); }
    return transportWriteKey(token, rec);
  }

  /**
   * Приглашённый отправляет заявку администратору. Ссылка одноразовая:
   * повторно по ней может отправить заявку только тот же пользователь, пока
   * она ожидает решения.
   * @param {{token: string, name?: string, exp?: number}} info
   * @returns {Promise<{ok: boolean, message: string}>}
   */
  function sendJoinRequest(info) {
    if (!info || !info.token) {
      return Promise.resolve({ ok: false, message: 'Ссылка приглашения неполная.' });
    }
    var me = myUserId();
    return readInviteRecord(info.token).then(function (rec) {
      if (!rec) {
        return { ok: false, message: 'Ссылка-приглашение недействительна или уже использована.' };
      }
      if (rec.exp && Date.now() > rec.exp) {
        return { ok: false, message: 'Срок действия приглашения истёк. Попросите администратора создать новую ссылку.' };
      }
      if (rec.status === 'pending' && rec.request && rec.request.userId === me) {
        setPendingJoin({ token: info.token, name: rec.familyName || info.name || '', exp: rec.exp || info.exp || 0, sentAt: rec.request.requestedAt });
        return { ok: true, message: 'Заявка уже отправлена и ожидает одобрения администратора.' };
      }
      if (rec.status !== 'open' || rec.request) {
        return { ok: false, message: 'Эта ссылка-приглашение уже использована.' };
      }
      var updated = Object.assign({}, rec, {
        status: 'pending',
        request: {
          userId: me,
          name: myDisplayName(),
          requestedAt: new Date().toISOString()
        }
      });
      return writeInviteRecord(info.token, updated).then(function (res) {
        if (!res || !res.ok) {
          return { ok: false, message: 'Не удалось отправить заявку: ' + ((res && res.message) || 'нет связи') };
        }
        setPendingJoin({
          token: info.token,
          name: rec.familyName || info.name || '',
          exp: rec.exp || info.exp || 0,
          sentAt: updated.request.requestedAt
        });
        return { ok: true, message: 'Заявка отправлена. Вступить в семью можно после одобрения администратора.' };
      });
    }).catch(function (err) {
      return { ok: false, message: 'Не удалось отправить заявку: ' + (err && err.message || err) };
    });
  }

  /**
   * Вступает в семью по одобренному приглашению: администратор уже положил
   * в запись приглашения снимок семьи и подтвердил user_id заявителя.
   * @param {Object} rec @param {string} token
   * @returns {Promise<{ok: boolean, message: string}>}
   */
  function consumeApprovedInvite(rec, token) {
    var payload = rec && rec.payload;
    if (!looksLikeFamilySnapshot(payload)) {
      return Promise.resolve({ ok: false, message: 'Приглашение повреждено. Попросите администратора создать новую ссылку.' });
    }
    var me = myUserId();
    var fam = {
      id: payload.family.id,
      sharedDataKey: payload.family.sharedDataKey,
      name: payload.family.name,
      adminUserId: payload.family.adminUserId,
      members: normalizeMembers(payload.members, payload.family.adminUserId),
      createdAt: payload.family.createdAt || payload.updatedAt,
      updatedAt: payload.updatedAt,
      invites: []
    };
    if (!fam.members.some(function (m) { return m.userId === me; })) {
      return Promise.resolve({ ok: false, message: 'Администратор ещё не подтвердил вступление.' });
    }
    return window.DB.get('families', fam.id)
      .then(function (existing) {
        if (existing) { return window.DB.update('families', fam.id, fam); }
        return window.DB.add('families', fam);
      })
      .then(function () { return writeSetting(SET_ACTIVE, fam.id); })
      .then(function () {
        activeCache = fam;
        setPinnedAdmin(fam.id, fam.adminUserId);
        return mergeRemote(payload, {});
      })
      .then(function () {
        var consumed = {
          kind: 'myorder-family-invite',
          version: 1,
          token: token,
          familyName: rec.familyName,
          exp: rec.exp,
          status: 'consumed',
          consumedAt: new Date().toISOString(),
          request: null,
          payload: null
        };
        return writeInviteRecord(token, consumed).catch(function () { return null; });
      })
      .then(function () {
        clearPendingJoin();
        lsRemove(KEY_LEAVE_UNDO);
        if (isPro()) { bind(); }
        return { ok: true, message: 'Вы в семье «' + fam.name + '».' };
      })
      .catch(function (err) {
        return { ok: false, message: 'Не удалось вступить в семью: ' + (err && err.message || err) };
      });
  }

  /**
   * Проверяет, одобрил ли администратор отправленную заявку.
   * @returns {Promise<{ok: boolean, pending?: boolean, message: string}>}
   */
  function checkPendingJoin() {
    var p = pendingJoin();
    if (!p) { return Promise.resolve({ ok: false, message: 'Нет отправленной заявки.' }); }
    return readInviteRecord(p.token).then(function (rec) {
      if (!rec) {
        clearPendingJoin();
        return { ok: false, message: 'Приглашение больше недействительно.' };
      }
      var me = myUserId();
      if (rec.status === 'approved' && rec.approvedUserId === me && rec.payload) {
        return consumeApprovedInvite(rec, p.token);
      }
      if (rec.status === 'rejected') {
        clearPendingJoin();
        return { ok: false, message: 'Администратор отклонил заявку.' };
      }
      if (rec.status === 'consumed') {
        clearPendingJoin();
        return { ok: false, message: 'Приглашение уже использовано.' };
      }
      if (rec.exp && Date.now() > rec.exp) {
        clearPendingJoin();
        return { ok: false, message: 'Срок действия приглашения истёк.' };
      }
      return { ok: false, pending: true, message: 'Заявка ещё на рассмотрении у администратора.' };
    }).catch(function (err) {
      return { ok: false, message: 'Не удалось проверить заявку: ' + (err && err.message || err) };
    });
  }

  /**
   * Читает локальный файл семьи, выбранный получателем приглашения,
   * и вступает в семью без доступа к чужой облачной папке.
   * @returns {Promise<{ok:boolean, message:string, cancelled?:boolean}>}
   */
  function completePendingInvite() {
    var p = pendingInvite();
    if (!p) { return Promise.resolve({ ok: false, message: 'Нет активного приглашения.' }); }
    if (!isPro()) { return Promise.resolve({ ok: false, message: 'Семейный доступ доступен только в PRO.' }); }

    return pickFamilyFileViaInput().then(function (handle) {
      if (!handle) {
        return { ok: false, cancelled: true, message: 'Выбор файла отменён.' };
      }
      return handle.getFile().then(function (file) { return file.text(); })
        .then(function (text) { return JSON.parse(text); })
        .then(function (payload) {
          if (!looksLikeFamilySnapshot(payload)) {
            return { ok: false, message: 'Этот файл не похож на файл семьи «Мой Порядок».' };
          }
          if (payload.family.sharedDataKey !== p.key) {
            return { ok: false, message: 'Это файл от другой семьи. Попросите администратора прислать актуальный файл.' };
          }
          return joinByKey(p.key, { invitedBy: p.from, snap: payload });
        })
        .catch(function () {
          return { ok: false, message: 'Не удалось прочитать файл семьи. Проверьте, что это JSON-файл семьи.' };
        });
    });
  }

  function readLeaveUndo() {
    var raw = lsGet(KEY_LEAVE_UNDO);
    if (!raw) { return null; }
    try {
      var u = JSON.parse(raw);
      if (u && u.family && u.family.id && u.family.sharedDataKey) { return u; }
    } catch (err) { /* битый JSON */ }
    return null;
  }

  function canUndoLeave() {
    return Boolean(readLeaveUndo());
  }

  function leaveUndoInfo() {
    var u = readLeaveUndo();
    return u ? { name: u.family.name || '' } : null;
  }

  /* ================================================================
     7. ПОЛИТИКА ВИДИМОСТИ (что уходит в семью)
     ================================================================ */

  /**
   * Значок scope по умолчанию для нового элемента формы.
   * Документы — всегда личные (паспорт, медсправки), «Кредиты» и «Личные»
   * категории платежей — тоже. Счётчики и показания общие по умолчанию:
   * их всё равно платит household.
   *
   * @param {string} store — payments | tasks | documents | meters | meter_readings
   * @param {string} [category] — категория записи, если она есть
   * @returns {'family'|'personal'}
   */
  function defaultScope(store, category) {
    if (!activeCache) { return 'personal'; }
    if (store === 'documents') { return 'personal'; }
    if (store === 'meters' || store === 'meter_readings') { return 'family'; }
    if (store === 'tasks') { return 'family'; }
    if (store === 'payments') {
      return SHARED_PAYMENT_CATEGORIES.indexOf(category) !== -1 ? 'family' : 'personal';
    }
    return 'personal';
  }

  /**
   * Участие ли запись в семейном обмене. Решает ЯВНЫЙ флаг familyScope.
   *
   * Отсутствие флага трактуем как «личная», а не как «возьми дефолт
   * хранилища»: иначе у человека, включившего семью, все его прежние
   * документы уехали бы в общий файл без спроса.
   *
   * @param {Object} record
   * @returns {boolean}
   */
  function isShared(record) {
    return Boolean(record && (record.familyScope === 'family' || record.familyScoped === true));
  }

  /**
   * Помечает новые записи при сохранении из формы: ownerId (кто создал),
   * familyScope (общая/личная) и familyId (в какой семье расшарена).
   *
   * Вызывается из модулей-форм. Вне семьи поля не проставляются: личное
   * приложение человека не должно обрастать служебными полями «на всякий
   * случай».
   *
   * @param {Object} data — объект, который пойдёт в DB.add/DB.update
   * @param {string} store
   * @param {boolean} [isUpdate] — при правке owner менять нельзя
   * @returns {Object} тот же data
   */
  function stampScope(data, store, isUpdate) {
    if (!data || typeof data !== 'object') { return data; }
    if (!activeCache) { return data; }

    if (isUpdate) {
      // Правка: владельца и семью НЕ трогаем (редактирование чужой общей
      // записи не должно «присваивать» её открывшему форму). familyScope
      // проставляем только если форма принесла явное значение — переключатель
      // «Общая/Личная». Если поля нет, DB.update сохранит прежний флаг.
      if (data.familyScope !== 'family' && data.familyScope !== 'personal') {
        delete data.familyScope;
      }
      if (data.familyScope) {
        data.familyScoped = (data.familyScope === 'family');
      }
      return data;
    }

    data.ownerId = myUserId();
    data.familyId = activeCache.id;
    if (data.familyScope !== 'family' && data.familyScope !== 'personal') {
      data.familyScope = defaultScope(store, data.category);
    }
    data.familyScoped = (data.familyScope === 'family');
    return data;
  }

  /**
   * Меняет scope конкретной записи (переключатель «Общая/Личная» в форме).
   * @param {string} store @param {(number|string)} id
   * @param {'family'|'personal'} scope @returns {Promise<void>}
   */
  function setScope(store, id, scope) {
    return window.DB.update(store, id, {
      familyScope: scope,
      familyScoped: scope === 'family'
    }).then(function () {});
  }

  /* ================================================================
     8. ТРАНСПОРТ ОБЩЕГО ФАЙЛА
     ================================================================ */

  /**
   * @returns {boolean} кросс-доменный iframe (мини-приложение VK), где
   * File System Access API запрещён браузером (отчёт 7732041).
   */
  function inCrossOriginFrame() {
    try {
      if (window.self === window.top) { return false; }
      void window.top.location.href;
      return false;
    } catch (err) {
      return true;
    }
  }

  /**
   * 7734290: внутри VK общий файл держим в облаке ВКонтакте (VK Storage),
   * а не открываем локальный диск устройства.
   * @returns {boolean}
   */
  function vkCloudAvailable() {
    return Boolean(window.VK && typeof window.VK.isVK === 'function' && window.VK.isVK() &&
      typeof window.VK.storageGet === 'function' && typeof window.VK.storageSet === 'function');
  }

  /** Ключ метаданных общего файла в VK Storage. */
  function vkFamilyPrefix(key) {
    return 'myorder_family_vk_' + String(key || 'shared');
  }

  /**
   * Пишет JSON общего файла в VK Storage по частям (лимит значения ~4 КБ).
   * @param {string} key @param {string} json
   * @returns {Promise<{ok: boolean, message: string}>}
   */
  function vkCloudWrite(key, json) {
    var prefix = vkFamilyPrefix(key);
    var chunkSize = 1800;
    var parts = [];
    for (var i = 0; i < json.length; i += chunkSize) {
      parts.push(json.slice(i, i + chunkSize));
    }
    var meta = JSON.stringify({ n: parts.length, len: json.length, at: new Date().toISOString() });
    var chain = window.VK.storageSet(prefix + '_meta', meta);
    parts.forEach(function (part, index) {
      chain = chain.then(function () {
        return window.VK.storageSet(prefix + '_' + index, part);
      });
    });
    return chain.then(function (ok) {
      return ok
        ? Promise.all(parts.map(function (_, idx) { return window.VK.storageGet(prefix + '_' + idx); }))
            .then(function (vals) {
              var joined = vals.map(function (v) { return v == null ? '' : v; }).join('');
              return joined === json
                ? { ok: true, message: 'Общий файл обновлён в облаке ВКонтакте' }
                : { ok: false, message: 'Облако ВКонтакте не подтвердило запись' };
            })
        : Promise.resolve({ ok: false, message: 'Не удалось сохранить в облако ВКонтакте' });
    }).catch(function (err) {
      return { ok: false, message: 'Облако ВКонтакте недоступно: ' + (err && err.message || err) };
    });
  }

  /**
   * Читает JSON общего файла из VK Storage.
   * @param {string} key
   * @returns {Promise<?Object>}
   */
  function vkCloudRead(key) {
    var prefix = vkFamilyPrefix(key);
    return window.VK.storageGet(prefix + '_meta').then(function (raw) {
      if (!raw) { return null; }
      var meta = JSON.parse(raw);
      if (!meta || !meta.n) { return null; }
      var keys = [];
      for (var i = 0; i < meta.n; i++) { keys.push(prefix + '_' + i); }
      return Promise.all(keys.map(function (k) { return window.VK.storageGet(k); })).then(function (vals) {
        if (vals.some(function (v) { return v == null; })) { return null; }
        var text = vals.join('');
        try { return JSON.parse(text); } catch (err) { return null; }
      });
    }).catch(function () { return null; });
  }

  /** @returns {boolean} доступен ли File System Access API с записью */
  function fsaaSupported() {
    if (inCrossOriginFrame()) { return false; }
    return typeof window.showSaveFilePicker === 'function' &&
           typeof window.showOpenFilePicker === 'function';
  }

  /**
   * Подменный http-канал. Нужен ОДНОМУ: чтобы multi-user сценарий этапа
   * (два браузера, два пользователя) проверялся автоматически.
   *
   * Ограничен localhost — боевое приложение сюда не попадает никогда, у него
   * нет права писать в чужую файловую систему.
   * @returns {boolean}
   */
  function httpChannelAvailable() {
    return /^(localhost|127\.0\.0\.1)$/.test(window.location.hostname);
  }

  /** @param {string} key @returns {string} */
  function httpUrl(key) {
    return window.location.origin + '/family/' + encodeURIComponent(key);
  }

  /**
   * Разрешение на работу с handle (queryPermission не просит жест,
   * requestPermission — только из обработчика клика).
   * @param {Object} handle @param {string} mode @returns {Promise<boolean>}
   */
  function ensurePermission(handle, mode) {
    if (!handle || typeof handle.queryPermission !== 'function') { return Promise.resolve(false); }

    function grant() {
      return handle.requestPermission({ mode: mode }).then(function (s) { return s === 'granted'; });
    }

    return handle.queryPermission({ mode: mode }).then(function (s) {
      if (s === 'granted') { return true; }
      return grant().catch(function () { return false; });
    }, function () {
      return grant().catch(function () { return false; });
    });
  }

  /**
   * Просит человека выбрать общий семейный файл (или создать его). Тот же
   * сценарий, что у облачного бэкапа: выбор папки делается один раз.
   * @param {boolean} forceNew
   * @returns {Promise<?Object>} handle или null (отказ)
   */
  function obtainFamilyFile(forceNew) {
    // В кросс-доменном iframe VK и браузерах без File System Access API
    // showSaveFilePicker падает с SecurityError (баг 7731878). Используем
    // обычный системный выбор файла через <input type="file">.
    if (!fsaaSupported()) {
      return pickFamilyFileViaInput();
    }
    if (familyFileHandle && !forceNew) {
      return ensurePermission(familyFileHandle, 'readwrite').then(function (ok) {
        return ok ? familyFileHandle : pickFamilyFile();
      });
    }
    return pickFamilyFile();
  }

  /** Скачивает JSON общим Blob-способом (работает в iframe VK). */
  function downloadFamilyJson(json, fileName) {
    try {
      var blob = new Blob([json], { type: 'application/json;charset=utf-8' });
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = fileName || 'my_order_family.json';
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      setTimeout(function () {
        if (a.parentNode) { a.parentNode.removeChild(a); }
        URL.revokeObjectURL(url);
      }, 1500);
      return true;
    } catch (err) {
      return false;
    }
  }

  /**
   * Обёртка над выбранным через <input type="file"> файлом, совместимая с
   * API FileSystemFileHandle: getFile/createWritable/queryPermission.
   * Запись отдаёт обновлённый JSON скачиванием Blob под тем же именем.
   * @param {File} file
   * @returns {Object}
   */
  function createInputFamilyHandle(file) {
    var currentFile = file;
    var handle = {
      name: file.name || 'my_order_family.json',
      isInputFallback: true,
      queryPermission: function () { return Promise.resolve('granted'); },
      requestPermission: function () { return Promise.resolve('granted'); },
      getFile: function () { return Promise.resolve(currentFile); },
      createWritable: function () {
        var parts = [];
        return Promise.resolve({
          write: function (chunk) {
            parts.push(chunk);
            return Promise.resolve();
          },
          close: function () {
            var json = parts.map(function (p) { return typeof p === 'string' ? p : String(p); }).join('');
            var blob = new Blob([json], { type: 'application/json;charset=utf-8' });
            currentFile = blob;
            downloadFamilyJson(json, handle.name);
            return Promise.resolve();
          }
        });
      }
    };
    return handle;
  }

  /** Стандартный выбор файла через <input type="file">. @returns {Promise<?Object>} */
  function pickFamilyFileViaInput() {
    return new Promise(function (resolve) {
      var input = document.createElement('input');
      input.type = 'file';
      input.accept = '.json,application/json';
      input.style.display = 'none';
      document.body.appendChild(input);

      var settled = false;
      function cleanup() {
        try { if (input.parentNode) { input.parentNode.removeChild(input); } } catch (err) { /* ок */ }
      }
      function finish(file) {
        if (settled) { return; }
        settled = true;
        cleanup();
        if (!file) { resolve(null); return; }
        familyFileHandle = createInputFamilyHandle(file);
        resolve(familyFileHandle);
      }

      input.addEventListener('change', function () {
        finish(input.files && input.files[0] ? input.files[0] : null);
      });
      window.addEventListener('focus', function onFocus() {
        window.removeEventListener('focus', onFocus);
        setTimeout(function () {
          if (!settled && (!input.files || !input.files.length)) { finish(null); }
        }, 400);
      });
      input.click();
    });
  }

  /** @returns {Promise<?Object>} */
  function pickFamilyFile() {
    var family = activeCache;
    var name = family ? 'my_order_family_' + family.sharedDataKey + '.json' : 'my_order_family.json';

    return Promise.resolve()
      .then(function () {
        return window.showSaveFilePicker({
          suggestedName: name,
          types: [{
            description: 'Общий файл семьи «Мой Порядок»',
            accept: { 'application/json': ['.json'] }
          }]
        });
      })
      .then(function (handle) {
        familyFileHandle = handle || null;
        return familyFileHandle;
      })
      .catch(function (err) {
        if (err && err.name === 'AbortError') { return null; }
        throw err;
      });
  }

  /**
   * Канал для подписи в UI.
   * @returns {{channel: 'file'|'http'|'none', label: string}}
   */
  function transportInfo() {
    if (familyFileHandle) { return { channel: 'file', label: 'Общий файл выбран: ' + (familyFileHandle.name || '') }; }
    if (httpChannelAvailable()) { return { channel: 'http', label: 'Локальный режим разработки' }; }
    if (vkCloudAvailable()) { return { channel: 'vk', label: 'Облако ВКонтакте: синхронизация включена' }; }
    return { channel: 'file', label: 'Нужно один раз выбрать общий файл в облачной папке' };
  }

  /** @returns {boolean} выбран ли общий файл */
  function hasFamilyFile() {
    return Boolean(familyFileHandle);
  }

  /** @returns {boolean} 7733770: есть ли готовый канал синхронизации (файл или облако) */
  function hasTransport() {
    if (httpChannelAvailable()) { return true; }
    if (vkCloudAvailable()) { return true; }
    return Boolean(familyFileHandle);
  }

  /** Забывает файл (кнопка «Сменить файл»). */
  function forgetFamilyFile() {
    familyFileHandle = null;
  }

  /**
   * Пишет снимок в общий канал.
   * @param {Object} payload @returns {Promise<{ok: boolean, channel: string, message: string}>}
   */
  function transportWriteKey(key, payload) {
    var json = JSON.stringify(payload);

    if (httpChannelAvailable()) {
      return fetch(httpUrl(key), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: json
      }).then(function (res) {
        return res.ok
          ? { ok: true, channel: 'http', message: 'Общий файл обновлён' }
          : { ok: false, channel: 'http', message: 'Общий файл не записан (' + res.status + ')' };
      }).catch(function (err) {
        return { ok: false, channel: 'http', message: 'Общий файл недоступен: ' + (err && err.message || err) };
      });
    }

    if (vkCloudAvailable() && (!familyFileHandle || familyFileHandle && familyFileHandle.isVkCloud)) {
      return vkCloudWrite(key, json)
        .then(function (res) { return { ok: res.ok, channel: 'vk', message: res.message }; });
    }

    if (!familyFileHandle) {
      return Promise.resolve({ ok: false, channel: 'none', message: 'Сначала выберите общий файл семьи в облаке.' });
    }

    var familyKey = payload && payload.family && payload.family.sharedDataKey;
    if (key !== familyKey) {
      return Promise.resolve({ ok: false, channel: 'file', message: 'Для приглашений по ссылке нужен облачный общий файл.' });
    }

    return ensurePermission(familyFileHandle, 'readwrite').then(function (granted) {
      if (!granted) { return { ok: false, channel: 'file', message: 'Нет доступа к файлу семьи.' }; }
      return familyFileHandle.createWritable().then(function (writable) {
        return writable.write(json)
          .then(function () { return writable.close(); })
          .then(function () { return { ok: true, channel: 'file', message: 'Общий файл обновлён' }; });
      });
    }).catch(function (err) {
      familyFileHandle = null;
      return { ok: false, channel: 'file', message: 'Не удалось записать общий файл: ' + (err && err.message || err) };
    });
  }

  function transportWrite(payload) {
    var key = payload && payload.family ? payload.family.sharedDataKey : null;
    return transportWriteKey(key, payload);
  }

  /**
   * Читает общий файл. null — файла ещё нет (первый в семье).
   * @param {string} key @returns {Promise<?Object>}
   */
  function transportRead(key) {
    if (httpChannelAvailable()) {
      return fetch(httpUrl(key), { cache: 'no-store' }).then(function (res) {
        if (res.status === 404 || res.status === 204) { return null; }
        if (!res.ok) { throw new Error('ответ ' + res.status); }
        return res.json();
      }).catch(function (err) {
        if (err instanceof SyntaxError) { throw err; }
        return null;
      });
    }

    if (!familyFileHandle) {
      if (vkCloudAvailable()) { return vkCloudRead(key); }
      return Promise.resolve(null);
    }
    if (activeCache && key !== activeCache.sharedDataKey) {
      if (vkCloudAvailable()) { return vkCloudRead(key); }
      return Promise.resolve(null);
    }

    return ensurePermission(familyFileHandle, 'read').then(function (granted) {
      if (!granted) { throw new Error('нет доступа к файлу'); }
      return familyFileHandle.getFile();
    }).then(function (file) { return file.text(); })
      .then(function (text) { return JSON.parse(text); })
      .catch(function () { return null; });
  }

  /* ================================================================
     9. СНИМОК СЕМЬИ И ТОМБСТОУНЫ
     ================================================================ */

  /** @returns {Promise<Object>} журнал удалений */
  function readTombstones() {
    return readSetting(SET_TOMBSTONES).then(function (map) {
      return map && typeof map === 'object' ? map : {};
    });
  }

  /** @param {Object} map @returns {Promise<void>} */
  function writeTombstones(map) {
    return writeSetting(SET_TOMBSTONES, map).then(function () {});
  }

  /**
   * Запоминает удаление, чтобы оно долетело до остальных. Вызывается из
   * обёртки DB.delete — сами модули про tombstone не знают.
   * @param {string} store @param {Object} record @returns {Promise<void>}
   */
  function rememberDeletion(store, record) {
    if (!record || !record.uid) { return Promise.resolve(); }
    if (record.familyScope !== 'family' && !record.familyScoped) { return Promise.resolve(); }

    return readTombstones().then(function (map) {
      map[store + ':' + record.uid] = {
        store: store,
        uid: record.uid,
        deletedAt: new Date().toISOString(),
        deletedBy: myUserId()
      };
      return writeTombstones(pruneTombstones(map));
    });
  }

  /**
   * Чистит журнал: память браузера не резиновая, а через TOMBSTONE_TTL_DAYS
   * удаление уже есть у всех.
   * @param {Object} map @returns {Object}
   */
  function pruneTombstones(map) {
    var limit = Date.now() - TOMBSTONE_TTL_DAYS * 86400000;
    var out = {};
    Object.keys(map).forEach(function (k) {
      var entry = map[k];
      var at = entry && entry.deletedAt ? new Date(entry.deletedAt).getTime() : 0;
      if (at >= limit) { out[k] = entry; }
    });
    return out;
  }

  /**
   * Собирает снимок того, что человек разрешил расшарить.
   * Личные записи в payload не попадают даже в поле owner — их просто нет.
   * @returns {Promise<Object>}
   */
  function buildFamilySnapshot() {
    if (!window.DB) { return Promise.reject(new Error('База данных не готова')); }
    if (!activeCache) { return Promise.reject(new Error('Активной семьи нет')); }

    var reads = SHARED_STORES.map(function (store) {
      return window.DB.getAll(store).then(function (rows) { return [store, rows || []]; });
    });

    return Promise.all(reads.concat([readTombstones()])).then(function (res) {
      var out = {};
      var tombstones = {};
      var sharedTombstones = res[res.length - 1] || {};

      for (var i = 0; i < SHARED_STORES.length; i++) {
        var store = SHARED_STORES[i];
        var rows = res[i][1];
        out[store] = rows.filter(function (r) {
          // deleted не отправляем: для удалённого элемента уже есть
          // tombstone, а дублировать его телом записи — путь к «оживанию»
          return (r.familyScope === 'family' || r.familyScoped === true) && !r.deleted && r.uid;
        }).map(function (r) {
            // familyId чужой семьи в общий файл не пишем: идентификатор
            // семьи — приватный признак, достаточно uid и данных
            var copy = Object.assign({}, r);
            delete copy.familyId;
            return copy;
          });
      }

      Object.keys(sharedTombstones).forEach(function (k) {
        var entry = sharedTombstones[k];
        if (entry && SHARED_STORES.indexOf(entry.store) !== -1) { tombstones[k] = entry; }
      });

      return {
        kind: 'myorder-family',
        version: 1,
        family: {
          id: activeCache.id,
          sharedDataKey: activeCache.sharedDataKey,
          name: activeCache.name,
          adminUserId: activeCache.adminUserId
        },
        members: activeCache.members,
        updatedAt: new Date().toISOString(),
        updatedBy: myUserId(),
        data: out,
        tombstones: tombstones
      };
    });
  }

  /**
   * Валидирует прочитанный общий файл. Проверяем жёстко: файл мог быть битым
   * (облако дописывает частями) или чужим (человек выбрал не ту папку).
   * @param {Object} payload @returns {boolean}
   */
  function looksLikeFamilySnapshot(payload) {
    return Boolean(payload &&
      typeof payload === 'object' &&
      payload.kind === 'myorder-family' &&
      payload.family && payload.family.sharedDataKey &&
      payload.data && typeof payload.data === 'object' &&
      Array.isArray(payload.members));
  }

  /**
   * Слияние общего файла с локальной базой. Правила этапа:
   *   • запись есть там и тут → берём ту, у которой updatedAt позже;
   *   • записи есть только там → добавляем (это чужая общая запись);
   *   • tombstone есть → удаление приоритетнее любого изменения;
   *   • локальная запись с таким же id, но другим uid → НЕ трогает: локальный
   *     id ничего не значит для соседа, ключ сопоставления — только uid.
   *
   * @param {Object} payload — снимок из общего файла
   * @param {Object} [options]
   * @param {boolean} [options.dryRun] — только посчитать, не писать
   * @returns {Promise<{added: number, updated: number, deleted: number, skipped: number, conflicts: number}>}
   */
  /**
   * Санитизация текстовых полей чужой записи из общего файла: угловые
   * скобки убираем, длину ограничиваем (Stored XSS, отчёты 7731990/7732004).
   * @param {Object} rec @returns {Object}
   */
  function sanitizeRemoteRecord(rec) {
    if (!rec || typeof rec !== 'object' || Array.isArray(rec)) { return rec; }
    var limits = {
      authorName: 80, title: 200, name: 200, description: 2000, note: 2000,
      category: 80, unit: 40, type: 40, icon: 16
    };
    var keys = Object.keys(limits);
    var copy = null;
    for (var i = 0; i < keys.length; i++) {
      var f = keys[i];
      if (typeof rec[f] === 'string' && /[<>]/.test(rec[f])) {
        if (!copy) { copy = Object.assign({}, rec); }
        copy[f] = rec[f].replace(/[<>]/g, '').slice(0, limits[f]);
      } else if (typeof rec[f] === 'string' && rec[f].length > limits[f]) {
        if (!copy) { copy = Object.assign({}, rec); }
        copy[f] = rec[f].slice(0, limits[f]);
      }
    }
    return copy || rec;
  }

  function mergeRemote(payload, options) {
    options = options || {};

    var stats = { added: 0, updated: 0, deleted: 0, skipped: 0, conflicts: 0 };
    if (!looksLikeFamilySnapshot(payload)) {
      return Promise.reject(new Error('Файл семьи повреждён или не является общим файлом «Моего Порядка».'));
    }

    var localTombPromise = readTombstones();
    var reads = SHARED_STORES.map(function (store) {
      return window.DB.getAll(store).then(function (rows) { return [store, rows || []]; });
    });

    return Promise.all(reads.concat([localTombPromise])).then(function (res) {
      var byStore = {};
      var localTomb = res[res.length - 1] || {};
      for (var i = 0; i < SHARED_STORES.length; i++) { byStore[SHARED_STORES[i]] = res[i][1]; }

      var remoteTomb = payload.tombstones || {};
      var mergedTomb = {};
      var writes = [];

      /**
       * Один проход по хранилищу. Ключ сопоставления — uid, а НЕ id: id
       * локальны для каждого браузера и у двух участников совпадают даже при
       * разных записях, поэтому слияние по id перетирало бы чужие данные.
       */
      SHARED_STORES.forEach(function (store) {
        var localByUid = {};
        (byStore[store] || []).forEach(function (r) {
          // Записи без uid — из дампов прежних этапов: ключа сопоставления у
          // них нет, в слиянии не участвуют (наружу они всё равно не уедут:
          // снимок берёт только familyScope='family' с uid)
          if (r.uid) { localByUid[r.uid] = r; }
        });

        var remoteByUid = {};
        var remote = Array.isArray(payload.data[store]) ? payload.data[store] : [];
        remote.forEach(function (rec) {
          if (rec && rec.uid) { remoteByUid[rec.uid] = sanitizeRemoteRecord(rec); }
          else { stats.skipped++; }
        });

        var keys = Object.keys(remoteByUid);
        Object.keys(remoteTomb).forEach(function (key) {
          var entry = remoteTomb[key];
          if (!entry || entry.store !== store || !entry.uid) { return; }
          mergedTomb[key] = entry;
          if (keys.indexOf(entry.uid) === -1) { keys.push(entry.uid); }
        });

        keys.forEach(function (uid) {
          var key = store + ':' + uid;
          var mine = localByUid[uid];
          var rec = remoteByUid[uid];

          /* 1. Удаление приоритетнее изменения — правило этапа.
                Работает в обе стороны: чужой tombstone гасит нашу правку,
                наш локальный tombstone отбивает чужую «оживляющую» запись. */
          if (mergedTomb[key] || localTomb[key]) {
            if (mine && !mine.deleted) {
              stats.deleted++;
              if (!options.dryRun) { writes.push(softDelete(store, mine)); }
            } else {
              stats.skipped++;
            }
            return;
          }

          /* 2. Записи нет у нас — это общий элемент соседа, добавляем */
          if (!mine) {
            if (!rec) { return; }
            stats.added++;
            if (!options.dryRun) {
              var fresh = Object.assign({}, rec);
              // id выбрасываем: его отдаст локальный autoIncrement
              delete fresh.id;
              writes.push(window.DB.add(store, fresh));
            }
            return;
          }

          /* 3. Есть у обоих — решает updatedAt (latest wins) */
          var a = stampOf(mine);
          var b = rec ? stampOf(rec) : 0;

          if (rec && b > a) {
            stats.conflicts++;
            stats.updated++;
            if (!options.dryRun) { writes.push(window.DB.update(store, mine.id, rec)); }
          } else if (mine.deleted && rec && b <= a) {
            // Мы уже удалили, а сосед прислал старую версию: оставляем удаление
            stats.skipped++;
          } else {
            // Наша версия новее — при следующем push она уйдёт наружу
            stats.skipped++;
          }
        });
      });

      if (options.dryRun) { return stats; }

      return Promise.all(writes).then(function () {
        // Чужие tombstones сохраняем в свой журнал: иначе при следующем
        // push мы бы «вернули к жизни» удалённое соседом своей старой версией
        var incoming = Object.keys(mergedTomb).filter(function (k) { return !localTomb[k]; });
        if (!incoming.length) { return stats; }

        return readTombstones().then(function (map) {
          incoming.forEach(function (k) { map[k] = mergedTomb[k]; });
          return writeTombstones(pruneTombstones(map)).then(function () { return stats; });
        });
      });
    });
  }

  /**
   * Момент, по которому решается конфликт. createdAt — фолбэк для записей,
   * пришедших из дампов, где updatedAt мог не проставляться.
   * @param {Object} record @returns {number} мс epoch, 0 если дату не прочитать
   */
  function stampOf(record) {
    var raw = record.updatedAt || record.createdAt;
    var t = raw ? new Date(raw).getTime() : 0;
    return isNaN(t) ? 0 : t;
  }

  /**
   * Мягкое удаление: запись остаётся в базе, но помечается deleted и
   * перестает быть общей. Физическое удаление недопустимо — его нельзя
   * показать собеседнику, и «оживший» платёж был бы хуже лишней строки.
   * @param {string} store @param {Object} record @returns {Promise<void>}
   */
  function softDelete(store, record) {
    return window.DB.update(store, record.id, { familyScope: 'personal', familyScoped: false, deleted: true })
      .then(function () {});
  }

  /* ================================================================
     10. PUSH / PULL / SYNC
     ================================================================ */

  /**
   * Публикует семейную часть данных в общий файл.
   * @param {Object} [options]
   * @param {boolean} [options.silent] — без тостов (фон)
   * @returns {Promise<{ok: boolean, channel: string, message: string, stats: ?Object}>}
   */
  function pushNow(options) {
    options = options || {};

    if (!isPro()) {
      return Promise.resolve({ ok: false, channel: 'none', message: 'только PRO', stats: null });
    }
    if (!activeCache) {
      return Promise.resolve({ ok: false, channel: 'none', message: 'вы не в семье', stats: null });
    }
    if (busy) {
      return Promise.resolve({ ok: false, channel: 'none', message: 'обмен уже идёт', stats: null });
    }

    busy = true;

    return transportRead(activeCache.sharedDataKey)
      .then(function (remote) {
        if (remote && Array.isArray(remote.members) && remote.members.length > (activeCache.members || []).length) {
          activeCache.members = remote.members;
          if (window.DB) {
            window.DB.update('families', activeCache.id, { members: remote.members }).catch(function () {});
          }
        }
        return buildFamilySnapshot();
      })
      .then(transportWrite)
      .then(function (res) {
        if (res.ok) {
          lsSet('myorder_family_last_push', new Date().toISOString());
          if (!options.silent) { toast(res.message, 'success'); }
        }
        return { ok: res.ok, channel: res.channel, message: res.message, stats: null };
      })
      .catch(function (err) {
        var message = (err && err.message) || 'ошибка';
        console.info('[Family] Выгрузка не выполнена:', message);
        return { ok: false, channel: 'error', message: message, stats: null };
      })
      .then(function (r) { busy = false; return r; });
  }

  /**
   * Забирает общий файл и сливает его с локальной базой.
   * @param {Object} [options]
   * @param {boolean} [options.silent]
   * @param {boolean} [options.force] — игнорировать троттлинг
   * @returns {Promise<{ok: boolean, found: boolean, stats: ?Object, message: string}>}
   */
  function pullNow(options) {
    options = options || {};

    if (!isPro()) {
      return Promise.resolve({ ok: false, found: false, stats: null, message: 'только PRO' });
    }
    if (!activeCache) {
      return Promise.resolve({ ok: false, found: false, stats: null, message: 'вы не в семье' });
    }
    if (!options.force && Date.now() - lastPullAt < PULL_THROTTLE) {
      return Promise.resolve({ ok: true, found: false, stats: null, message: 'небольшая пауза между проверками' });
    }

    lastPullAt = Date.now();

    return transportRead(activeCache.sharedDataKey).then(function (payload) {
      if (!payload) { return { ok: true, found: false, stats: null, message: 'общего файла пока нет' }; }
      if (!looksLikeFamilySnapshot(payload)) {
        return { ok: false, found: true, stats: null, message: 'файл повреждён' };
      }
      if (payload.family.sharedDataKey !== activeCache.sharedDataKey) {
        return { ok: false, found: true, stats: null, message: 'файл от другой семьи' };
      }

      return mergeRemote(payload).then(function (stats) {
        if (Array.isArray(payload.members) && payload.members.length && activeCache) {
          var membersChanged = JSON.stringify(activeCache.members) !== JSON.stringify(payload.members);
          activeCache.members = payload.members;
          if (membersChanged && window.DB) {
            window.DB.update('families', activeCache.id, {
              members: payload.members,
              updatedAt: payload.updatedAt || new Date().toISOString()
            }).catch(function () {});
          }
        }
        lsSet('myorder_family_last_pull', new Date().toISOString());
        var changed = stats.added + stats.updated + stats.deleted;
        if (changed > 0) {
          // Списки должны перерисоваться: данные поменялись не из UI
          try { window.dispatchEvent(new CustomEvent('family:changed', { detail: stats })); }
          catch (err) { console.info('[Family] family:changed не отправлено'); }
        }
        if (!options.silent && changed > 0) {
          toast('Семья обновила данные: ' + changed + ' ' +
            plural(changed, 'изменение', 'изменения', 'изменений'), 'success');
        }
        return refreshInviteRequests().then(function () {
          return { ok: true, found: true, stats: stats, message: '' };
        });
      });
    }).catch(function (err) {
      var message = (err && err.message) || 'ошибка чтения';
      console.info('[Family] Pull не выполнен:', message);
      return { ok: false, found: false, stats: null, message: message };
    });
  }

  /**
   * Полный цикл: сначала забираем чужое, потом отдаём своё. Порядок важен —
   * наоборот мы бы перезаписали свежую правку соседа своей старой.
   * @param {Object} [options] @param {boolean} [options.silent]
   * @returns {Promise<{ok: boolean, pull: Object, push: Object}>}
   */
  function syncNow(options) {
    options = options || {};

    if (!activeCache) {
      return Promise.resolve({ ok: false, pull: null, push: null, message: 'Вы не в семье.' });
    }
    // 7733770: без выбранного общего файла/облака синхронизация не должна
    // рапортовать об успехе.
    if (!hasTransport()) {
      return Promise.resolve({
        ok: false,
        pull: null,
        push: null,
        message: 'Общий файл ещё не выбран. Выберите его в облачной папке перед синхронизацией.'
      });
    }

    return pullNow({ silent: true, force: true }).then(function (pull) {
      return pushNow({ silent: options.silent !== false ? options.silent : true }).then(function (push) {
        return { ok: push.ok, pull: pull, push: push };
      });
    });
  }

  /* ================================================================
     11. ПРИСОЕДИНЕНИЕ ПО ССЫЛКЕ (MEMBER)
     ================================================================ */

  /**
   * Вступает в семью по ключу из ссылки.
   *
   * Состав участников хранится в самом общем файле, поэтому «добавить себя в
   * members» — это не правка чужой записи в своей базе, а запись обновлённого
   * состава в общий файл. Иначе второй участник никогда бы о нас не узнал.
   *
   * @param {string} key — sharedDataKey из ссылки
   * @param {Object} [options]
   * @param {string} [options.invitedBy] — from из ссылки (для подписи)
   * @param {Object} [options.snap] — снимок семьи, зашитый в ссылку
   * @returns {Promise<{ok: boolean, family: ?Object, message: string, needsFile?: boolean}>}
   */
  function joinByKey(key, options) {
    options = options || {};

    if (!isPro()) {
      return Promise.resolve({ ok: false, family: null, message: 'Семейный доступ доступен только в PRO.' });
    }
    if (!key || typeof key !== 'string') {
      return Promise.resolve({ ok: false, family: null, message: 'Ссылка приглашения неполная.' });
    }
    if (!window.DB) {
      return Promise.resolve({ ok: false, family: null, message: 'База данных ещё не готова.' });
    }

    var me = myUserId();
    var direct = (options.snap && looksLikeFamilySnapshot(options.snap) &&
      (!options.snap.family.sharedDataKey || options.snap.family.sharedDataKey === key))
      ? options.snap : null;
    // 7733550: сначала пробуем прочитать актуальный общий файл (там полный
    // состав семьи), и только если его нет — используем снимок из ссылки.
    var payloadPromise = transportRead(key).then(function (remote) {
      return remote && looksLikeFamilySnapshot(remote) ? remote : direct;
    }).catch(function () { return direct; });

    return payloadPromise.then(function (payload) {
      if (!looksLikeFamilySnapshot(payload)) {
        // Первый по ссылке: файла ещё нет (админ не успел выгрузиться) или он
        // чужой. Создавать его вправе только админ из ссылки, поэтому ищем
        // совпадение по ключу в уже известных семьях.
        return window.DB.getAll('families').then(function (known) {
          var match = (known || []).filter(function (f) { return f.sharedDataKey === key; })[0];
          if (!match) {
            return {
              ok: false,
              family: null,
              needsFile: true,
              message: 'Чтобы вступить в семью, загрузите файл семьи, который прислал администратор.'
            };
          }
          return { ok: true, family: match, fromDisk: true };
        });
      }

      var fam = {
        id: payload.family.id,
        sharedDataKey: payload.family.sharedDataKey,
        name: payload.family.name,
        adminUserId: payload.family.adminUserId,
        members: normalizeMembers(payload.members, payload.family.adminUserId),
        createdAt: payload.family.createdAt || payload.updatedAt,
        updatedAt: payload.updatedAt
      };

      var already = fam.members.some(function (m) { return m.userId === me; });
      if (!already) {
        fam.members.push({ userId: me, role: 'member', name: myDisplayName(), joinedAt: new Date().toISOString() });
      }

      // 1. семью — к себе, 2. состав — в общий файл, 3. данные — в базу
      return window.DB.get('families', fam.id)
        .then(function (existing) {
          if (existing) { return window.DB.update('families', fam.id, fam); }
          return window.DB.add('families', fam);
        })
        .then(function () { return writeSetting(SET_ACTIVE, fam.id); })
        .then(function () {
          activeCache = fam;
          return transportWrite(Object.assign({}, payload, { members: fam.members, updatedAt: new Date().toISOString() }));
        })
        .then(function (writeRes) {
          if (!writeRes.ok) {
            console.info('[Family] Состав не обновлён в общем файле:', writeRes.message);
          }
          return mergeRemote(payload, {});
        })
        .then(function () {
          clearPendingInvite();
          lsRemove(KEY_LEAVE_UNDO);
          return { ok: true, family: fam, message: 'Вы в семье «' + fam.name + '».' };
        });
    }).catch(function (err) {
      var message = (err && err.message) || 'ошибка';
      console.info('[Family] Вхождение не удалось:', message);
      return { ok: false, family: null, message: 'Не удалось присоединиться: ' + message };
    });
  }

  /**
   * Обрабатывает ссылку приглашения: маршрут, PRO-гейт, само вхождение.
   *
   * Возвращает false, если запроса нет вообще — тогда роутер работает как
   * обычно. При отсутствии PRO человека несёт в раздел подписки: это
   * единственный случай, где «не пускать» без объяснения было бы плохим UX.
   *
   * @param {string} [href]
   * @returns {Promise<boolean>} был ли обработан запрос
   */
  function handleInviteUrl(href) {
    var invite = parseInviteUrl(href);
    if (!invite) { return Promise.resolve(false); }

    if (!isPro()) {
      cleanInviteUrl('backup');
      if (window.App && window.App.navigate) { window.App.navigate('backup'); }
      toast('Семейный доступ доступен только в PRO', 'error');
      return Promise.resolve(true);
    }

    if (invite.expired) {
      cleanInviteUrl('backup');
      toast('Срок действия приглашения истёк. Попросите администратора создать новую ссылку.', 'error');
      return Promise.resolve(true);
    }

    if (invite.token) {
      return handleTokenInvite(invite);
    }

    // 7734688: до явного согласия ничего не пишем в базу и не переключаем
    // семью. Показываем, кто и куда приглашает.
    return confirmJoinInvite(invite).then(function (accepted) {
      if (!accepted) {
        cleanInviteUrl('backup');
        toast('Вступление в семью отменено.', 'info');
        return true;
      }
      return joinByKey(invite.key, { invitedBy: invite.from, snap: invite.snap }).then(function (res) {
        if (res.ok) {
          clearPendingInvite();
          toast(res.message, 'success');
          cleanInviteUrl('backup');
          if (window.App) {
            if (window.App.renderSection) { window.App.renderSection('backup'); }
            else if (window.App.navigate) { window.App.navigate('backup'); }
          }
        } else if (res.needsFile) {
          // 7733349: ссылка без снимка — не тупиковая ошибка, а ожидание файла.
          setPendingInvite(invite);
          cleanInviteUrl('backup');
          if (window.App) {
            if (window.App.renderSection) { window.App.renderSection('backup'); }
            else if (window.App.navigate) { window.App.navigate('backup'); }
          }
          toast(res.message, 'info');
        } else {
          toast(res.message, 'error');
        }
        return true;
      });
    });
  }

  function escapeHtmlText(text) {
    return String(text == null ? '' : text)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  /**
   * Обработка нового приглашения по одноразовому токену (7733821):
   * одобрение администратора, срок действия, без данных администратора.
   * @param {Object} invite
   * @returns {Promise<boolean>}
   */
  function handleTokenInvite(invite) {
    var failUi = function (message) {
      cleanInviteUrl('backup');
      toast(message, 'error');
      return true;
    };
    return readInviteRecord(invite.token).then(function (rec) {
      if (!rec) {
        return failUi('Ссылка-приглашение недействительна или уже использована.');
      }
      if (rec.exp && Date.now() > rec.exp) {
        return failUi('Срок действия приглашения истёк. Попросите администратора создать новую ссылку.');
      }
      var me = myUserId();
      if (rec.status === 'approved' && rec.approvedUserId === me && rec.payload) {
        return consumeApprovedInvite(rec, invite.token).then(function (res) {
          cleanInviteUrl('backup');
          toast(res.message, res.ok ? 'success' : 'error');
          if (res.ok && window.App) {
            if (window.App.renderSection) { window.App.renderSection('backup'); }
            else if (window.App.navigate) { window.App.navigate('backup'); }
          }
          return true;
        });
      }
      if (rec.status === 'pending' && rec.request && rec.request.userId === me) {
        setPendingJoin({ token: invite.token, name: rec.familyName || invite.name || '', exp: rec.exp || invite.exp || 0, sentAt: rec.request.requestedAt });
        cleanInviteUrl('backup');
        toast('Заявка уже отправлена и ожидает одобрения администратора.', 'info');
        if (window.App && window.App.renderSection) { window.App.renderSection('backup'); }
        return true;
      }
      if (rec.status !== 'open' || rec.request) {
        return failUi('Эта ссылка-приглашение уже использована.');
      }
      var info = {
        token: invite.token,
        name: rec.familyName || invite.name || 'Без названия',
        exp: rec.exp || invite.exp || 0
      };
      return confirmJoinInvite(info).then(function (accepted) {
        cleanInviteUrl('backup');
        if (!accepted) {
          toast('Вступление в семью отменено.', 'info');
          return true;
        }
        return sendJoinRequest(info).then(function (res) {
          toast(res.message, res.ok ? 'success' : 'error');
          if (window.App) {
            if (window.App.renderSection) { window.App.renderSection('backup'); }
            else if (window.App.navigate) { window.App.navigate('backup'); }
          }
          return true;
        });
      });
    }).catch(function (err) {
      return failUi('Не удалось открыть приглашение: ' + (err && err.message || err));
    });
  }

  /**
   * Модальное подтверждение вступления в семью (7734688).
   * @param {Object} invite
   * @returns {Promise<boolean>}
   */
  function confirmJoinInvite(invite) {
    if (typeof document === 'undefined' || !document.body) { return Promise.resolve(false); }
    return new Promise(function (resolve) {
      var name = invite.name || 'Без названия';
      var overlay = document.createElement('div');
      overlay.className = 'modal-overlay';
      overlay.setAttribute('role', 'dialog');
      overlay.setAttribute('aria-modal', 'true');
      overlay.setAttribute('data-family-invite-confirm', '1');
      var card = document.createElement('div');
      card.className = 'modal-content';
      card.innerHTML =
        '<h2 class="modal-content__title">Приглашение в семью</h2>' +
        '<p class="modal-content__text">Вас приглашают в семью «' + escapeHtmlText(name) + '». ' +
          'После отправки заявки администратор должен её одобрить — только тогда общие записи семьи станут доступны.</p>' +
        '<div style="display:flex;gap:var(--space-2);margin-top:var(--space-4);">' +
          '<button type="button" class="btn btn--secondary flex-1" data-invite-choice="cancel">Отмена</button>' +
          '<button type="button" class="btn btn--primary flex-1" data-invite-choice="accept">Отправить заявку</button>' +
        '</div>';
      overlay.appendChild(card);
      document.body.appendChild(overlay);
      document.body.classList.add('modal-open');
      requestAnimationFrame(function () { overlay.classList.add('is-open'); });
      function finish(value) {
        overlay.remove();
        if (!document.querySelector('.modal-overlay')) {
          document.body.classList.remove('modal-open');
        }
        resolve(value);
      }
      overlay.addEventListener('click', function (e) {
        var btn = e.target.closest('[data-invite-choice]');
        if (btn) { finish(btn.getAttribute('data-invite-choice') === 'accept'); }
      });
    });
  }

  /** Убирает приглашение из адреса, чтобы «назад» не повторяло вхождение. */
  function cleanInviteUrl(targetHash) {
    try {
      window.history.replaceState({}, document.title,
        window.location.pathname + window.location.search + '#' + (targetHash || 'home'));
    } catch (err) { console.info('[Family] Адрес приглашения не очищен'); }
  }

  /* ================================================================
     11.1 ПРИГЛАШЕНИЯ И ЗАЯВКИ (АДМИНИСТРАТОР, 7733821)
     ================================================================ */

  /** @returns {Array<Object>} заявки на вступление, ожидающие решения */
  function inviteRequests() {
    return inviteRequestsCache.slice();
  }

  /**
   * Перечитывает записи активных приглашений и собирает ожидающие заявки.
   * @returns {Promise<Array<Object>>}
   */
  function refreshInviteRequests() {
    if (!activeCache || !window.DB) {
      inviteRequestsCache = [];
      return Promise.resolve([]);
    }
    if (!isRealAdmin()) {
      inviteRequestsCache = [];
      return Promise.resolve([]);
    }
    var now = Date.now();
    var invites = (Array.isArray(activeCache.invites) ? activeCache.invites : []).filter(function (it) {
      return it && it.id && (!it.exp || it.exp > now);
    }).slice(-20);
    if (!invites.length) {
      inviteRequestsCache = [];
      return Promise.resolve([]);
    }
    return Promise.all(invites.map(function (inv) {
      return readInviteRecord(inv.id).then(function (rec) { return { inv: inv, rec: rec }; });
    })).then(function (list) {
      var reqs = [];
      list.forEach(function (x) {
        var rec = x.rec;
        if (!rec || rec.status !== 'pending' || !rec.request || !rec.request.userId) { return; }
        if (rec.exp && Date.now() > rec.exp) { return; }
        reqs.push({
          token: x.inv.id,
          userId: String(rec.request.userId),
          name: String(rec.request.name || 'Участник').replace(/[<>]/g, '').slice(0, 60),
          requestedAt: rec.request.requestedAt || '',
          familyName: rec.familyName || ''
        });
      });
      var before = JSON.stringify(inviteRequestsCache);
      inviteRequestsCache = reqs;
      if (before !== JSON.stringify(reqs)) {
        try { window.dispatchEvent(new CustomEvent('family:requests')); } catch (err) { /* ок */ }
      }
      return reqs;
    }).catch(function () { return inviteRequestsCache.slice(); });
  }

  /**
   * Одобряет заявку: добавляет участника в семью и кладёт снимок семьи в
   * запись приглашения (одноразово, только для этого user_id).
   * @param {string} token @returns {Promise<{ok: boolean, message: string}>}
   */
  function approveJoinRequest(token) {
    if (!activeCache) { return Promise.resolve({ ok: false, message: 'Вы не в семье.' }); }
    if (!isRealAdmin()) { return Promise.resolve({ ok: false, message: 'Одобрять заявки может только администратор.' }); }
    return readInviteRecord(token).then(function (rec) {
      if (!rec) { return { ok: false, message: 'Приглашение не найдено.' }; }
      if (rec.exp && Date.now() > rec.exp) { return { ok: false, message: 'Срок действия приглашения истёк.' }; }
      if (rec.status !== 'pending' || !rec.request || !rec.request.userId) {
        return { ok: false, message: 'Заявка уже обработана или не найдена.' };
      }
      var req = rec.request;
      var uid = String(req.userId);
      var next = Object.assign({}, activeCache);
      next.members = (activeCache.members || []).slice();
      if (!next.members.some(function (m) { return m.userId === uid; })) {
        next.members.push({
          userId: uid,
          role: 'member',
          name: String(req.name || 'Участник').replace(/[<>]/g, '').slice(0, 60),
          joinedAt: new Date().toISOString()
        });
      }
      next.updatedAt = new Date().toISOString();
      return saveFamily(next).then(function () {
        return buildFamilySnapshot().then(function (snap) {
          var updated = Object.assign({}, rec, {
            status: 'approved',
            approvedUserId: uid,
            approvedAt: new Date().toISOString(),
            payload: snap
          });
          return writeInviteRecord(token, updated).then(function (w) {
            if (!w || !w.ok) {
              return { ok: false, message: 'Не удалось передать приглашение: ' + ((w && w.message) || 'нет связи') };
            }
            return transportWrite(snap).then(function (pushRes) {
              return refreshInviteRequests().then(function () {
                return {
                  ok: true,
                  message: 'Участник ' + (req.name || '') + ' добавлен в семью.' +
                    (pushRes && pushRes.ok ? '' : ' Общий файл обновится при синхронизации.')
                };
              });
            });
          });
        });
      });
    }).catch(function (err) {
      return { ok: false, message: 'Не удалось одобрить заявку: ' + (err && err.message || err) };
    });
  }

  /**
   * Отклоняет заявку; ссылка после этого одноразово закрыта.
   * @param {string} token @returns {Promise<{ok: boolean, message: string}>}
   */
  function rejectJoinRequest(token) {
    if (!activeCache) { return Promise.resolve({ ok: false, message: 'Вы не в семье.' }); }
    if (!isRealAdmin()) { return Promise.resolve({ ok: false, message: 'Отклонять заявки может только администратор.' }); }
    return readInviteRecord(token).then(function (rec) {
      if (!rec || rec.status !== 'pending' || !rec.request) {
        return { ok: false, message: 'Заявка уже обработана или не найдена.' };
      }
      var updated = Object.assign({}, rec, {
        status: 'rejected',
        rejectedAt: new Date().toISOString(),
        request: null,
        payload: null
      });
      return writeInviteRecord(token, updated).then(function (w) {
        if (!w || !w.ok) {
          return { ok: false, message: 'Не удалось отклонить заявку: ' + ((w && w.message) || 'нет связи') };
        }
        return refreshInviteRequests().then(function () {
          return { ok: true, message: 'Заявка отклонена.' };
        });
      });
    }).catch(function (err) {
      return { ok: false, message: 'Не удалось отклонить заявку: ' + (err && err.message || err) };
    });
  }

  /* ================================================================
     12. УПРАВЛЕНИЕ СОСТАВОМ
     ================================================================ */

  /**
   * Удаляет участника. Право — только у админа; админ не может удалить саму
   * семью этой кнопкой (условие этапа: «не позволять участникам удалять
   * семью целиком» симметрично означает, что и админ делает это осознанно).
   *
   * Данные человека из общего файла НЕ вычищаются: они уже стали общими для
   * households, и молча лишать семью истории платежей было бы хуже, чем
   * оставить их.
   *
   * @param {string} userId @returns {Promise<{ok: boolean, message: string}>}
   */
  function removeMember(userId) {
    if (!activeCache) { return Promise.resolve({ ok: false, message: 'Вы не в семье.' }); }
    if (!isRealAdmin()) { return Promise.resolve({ ok: false, message: 'Управлять составом может только администратор.' }); }
    if (userId === activeCache.adminUserId) {
      return Promise.resolve({ ok: false, message: 'Администратора нельзя удалить из семьи.' });
    }

    var fam = Object.assign({}, activeCache);
    fam.members = fam.members.filter(function (m) { return m.userId !== userId; });

    return saveFamily(fam)
      .then(function () {
        return buildFamilySnapshot().then(function (snap) {
          snap.members = fam.members;
          return transportWrite(snap);
        });
      })
      .then(function (res) {
        return {
          ok: true,
          message: res && res.ok
            ? 'Участник удалён, общий файл обновлён.'
            : 'Участник удалён локально. Общий файл обновить не удалось: ' + (res && res.message || '')
        };
      })
      .catch(function (err) {
        return { ok: false, message: 'Не удалось удалить участника: ' + (err && err.message || err) };
      });
  }

  /**
   * 7733818: передача прав администратора другому участнику. Без этого
   * администратор с несколькими участниками не мог выйти из семьи.
   * @param {string} newAdminId — userId участника
   * @returns {Promise<{ok: boolean, message: string}>}
   */
  function transferAdmin(newAdminId) {
    if (!activeCache) { return Promise.resolve({ ok: false, message: 'Вы не в семье.' }); }
    if (!isRealAdmin()) { return Promise.resolve({ ok: false, message: 'Передать управление может только администратор.' }); }
    var me = myUserId();
    var targetId = String(newAdminId || '');
    if (!targetId || targetId === me) {
      return Promise.resolve({ ok: false, message: 'Выберите другого участника.' });
    }
    var target = (activeCache.members || []).filter(function (m) { return m.userId === targetId; })[0];
    if (!target) { return Promise.resolve({ ok: false, message: 'Участник не найден.' }); }

    var next = Object.assign({}, activeCache);
    next.adminUserId = targetId;
    next.members = (activeCache.members || []).map(function (m) {
      return Object.assign({}, m, {
        role: m.userId === targetId ? 'admin' : (m.userId === me ? 'member' : m.role)
      });
    });
    next.updatedAt = new Date().toISOString();

    return saveFamily(next)
      .then(function () {
        setPinnedAdmin(next.id || activeCache.id, targetId);
        return buildFamilySnapshot().then(function (snap) {
          snap.family.adminUserId = targetId;
          snap.members = next.members;
          return transportWrite(snap);
        }).catch(function () { return { ok: false }; });
      })
      .then(function (res) {
        var name = target.name || 'участнику';
        return {
          ok: true,
          message: 'Права администратора переданы ' + name + '.' +
            (res && res.ok ? ' Общий файл обновлён.' : ' Синхронизируйте файл, чтобы изменения увидели остальные.')
        };
      })
      .catch(function (err) {
        return { ok: false, message: 'Не удалось передать права: ' + (err && err.message || err) };
      });
  }

  /**
   * Выход из семьи (member или admin). Удаление своей записи из состава
   * делается в общем файле, иначе семью нельзя было бы «покинуть» для других.
   * @returns {Promise<{ok: boolean, message: string}>}
   */
  function leave() {
    var fam = activeCache;
    if (!fam) { return Promise.resolve({ ok: false, message: 'Вы не в семье.' }); }

    var me = myUserId();
    var isLastAdmin = fam.adminUserId === me && fam.members.length === 1;

    if (fam.adminUserId === me && fam.members.length > 1) {
      return Promise.resolve({
        ok: false,
        message: 'Администратор не может выйти, пока в семье есть другие: сначала передайте управление.'
      });
    }

    var next = Object.assign({}, fam);
    next.members = fam.members.filter(function (m) { return m.userId !== me; });

    var writeBack = isLastAdmin
      ? Promise.resolve({ ok: true })
      : buildFamilySnapshot().then(function (snap) {
          snap.members = next.members;
          return transportWrite(snap);
        });

    return writeBack
      .then(function () { return saveFamily(next); })
      .then(function () { return writeSetting(SET_ACTIVE, null); })
      .then(function () {
        activeCache = null;
        inviteRequestsCache = [];
        lsRemove('myorder_family_last_push');
        lsRemove('myorder_family_last_pull');
        // Наши общие записи перестают быть общими: человек уходит со своими
        // данными, но не уносит чужие.
        return demoteSharedRecords();
      })
      .then(function (sharedIds) {
        // 7733345: запоминаем семью и id записей, чтобы выход можно было
        // отменить кнопкой «Вернуть семью».
        try {
          lsSet(KEY_LEAVE_UNDO, JSON.stringify({
            at: Date.now(),
            family: fam,
            shared: sharedIds || {}
          }));
        } catch (err) { lsRemove(KEY_LEAVE_UNDO); }
        return { ok: true, message: 'Вы покинули семью «' + fam.name + '».' };
      })
      .catch(function (err) {
        return { ok: false, message: 'Не удалось покинуть семью: ' + (err && err.message || err) };
      });
  }

  /**
   * После выхода помечает все локальные общие записи как личные. Данные
   * остаются у человека — уходит только флаг участия в обмене.
   * @returns {Promise<Object>} id записей по хранилищам (для undo)
   */
  function demoteSharedRecords() {
    var sharedIds = {};
    if (!window.DB) { return Promise.resolve(sharedIds); }

    var chain = Promise.resolve();
    SHARED_STORES.forEach(function (store) {
      chain = chain.then(function () {
        return window.DB.getAll(store).then(function (rows) {
          var targets = (rows || []).filter(function (r) {
            return r.familyScope === 'family' || r.familyScoped === true;
          });
          sharedIds[store] = targets.map(function (r) { return r.id; });
          var writes = targets.map(function (r) {
            return window.DB.update(store, r.id, { familyScope: 'personal', familyScoped: false });
          });
          return Promise.all(writes);
        });
      });
    });
    return chain.then(function () { return sharedIds; });
  }

  /** Возвращает общим записям семейный scope после отмены выхода. */
  function restoreSharedRecords(sharedIds) {
    if (!window.DB) { return Promise.resolve(); }
    var chain = Promise.resolve();
    SHARED_STORES.forEach(function (store) {
      chain = chain.then(function () {
        var ids = (sharedIds && sharedIds[store]) || [];
        if (!ids.length) { return undefined; }
        return Promise.all(ids.map(function (id) {
          return window.DB.update(store, id, { familyScope: 'family', familyScoped: true })
            .catch(function () { /* запись могли удалить */ });
        }));
      });
    });
    return chain.then(function () {});
  }

  /**
   * Отменяет последний выход из семьи: возвращает запись семьи, активную
   * семью и семейный scope записям, которые были демотированы при выходе.
   * @returns {Promise<{ok: boolean, family?: Object, message: string}>}
   */
  function undoLeave() {
    var undo = readLeaveUndo();
    if (!undo) { return Promise.resolve({ ok: false, message: 'Нет семьи для восстановления.' }); }
    if (!window.DB) { return Promise.resolve({ ok: false, message: 'База данных ещё не готова.' }); }

    var fam = undo.family;
    return window.DB.get('families', fam.id)
      .then(function (existing) {
        if (existing) { return window.DB.update('families', fam.id, fam); }
        return window.DB.add('families', fam);
      })
      .then(function () { return writeSetting(SET_ACTIVE, fam.id); })
      .then(function () {
        activeCache = fam;
        return restoreSharedRecords(undo.shared || {});
      })
      .then(function () {
        lsRemove(KEY_LEAVE_UNDO);
        if (isPro()) {
          bind();
          try { pushNow({ silent: true }).catch(function () {}); } catch (err) { /* ок */ }
        }
        return { ok: true, family: fam, message: 'Вы снова в семье «' + (fam.name || '') + '».' };
      })
      .catch(function (err) {
        return { ok: false, message: 'Не удалось вернуть семью: ' + (err && err.message || err) };
      });
  }

  /* ================================================================
     13. ФОНОВЫЙ РЕЖИМ
     ================================================================ */

  function onVisibilityChange() {
    if (!activeCache) { return; }
    if (document.visibilityState === 'hidden') {
      pushNow({ silent: true });
    } else {
      pullNow({ silent: true });
    }
  }

  function tick() {
    if (!activeCache) { return; }
    syncNow({ silent: true });
  }

  var dbChangeTimer = null;
  function onDbChange(e) {
    if (!activeCache || !isPro()) { return; }
    var store = e && e.detail && e.detail.store;
    if (store && SHARED_STORES.indexOf(store) === -1) { return; }
    if (dbChangeTimer) { clearTimeout(dbChangeTimer); }
    dbChangeTimer = setTimeout(function () {
      pushNow({ silent: true });
    }, 1500);
  }

  function bind() {
    if (bound) { return; }
    bound = true;

    window.addEventListener('db:change', onDbChange);
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pagehide', onVisibilityChange);
    timerId = setInterval(tick, SYNC_INTERVAL);
    console.info('[Family] Синхронизация привязана: интервал 5 мин + видимость вкладки + db:change.');
  }

  function unbind() {
    if (!bound) { return; }
    bound = false;
    window.removeEventListener('db:change', onDbChange);
    document.removeEventListener('visibilitychange', onVisibilityChange);
    window.removeEventListener('pagehide', onVisibilityChange);
    if (timerId) { clearInterval(timerId); timerId = null; }
    if (dbChangeTimer) { clearTimeout(dbChangeTimer); dbChangeTimer = null; }
  }

  /**
   * Точка входа. Активную семью читаем всегда (и для Free тоже): у человека
   * могла истечь подписка, а возвращение PRO не должно выглядеть потерей
   * данных. Но ни одного сетевого действия без PRO модуль не делает.
   * @returns {Promise<void>}
   */
  function init() {
    hookDeletes();
    if (!window.DB) { return Promise.resolve(); }

    return activeFamily(true).then(function (fam) {
      if (!fam) { return; }

      if (isPro()) {
        bind();
        pullNow({ silent: true, force: true });
      }
      try { window.dispatchEvent(new CustomEvent('family:ready', { detail: { name: fam.name } })); }
      catch (err) { console.info('[Family] family:ready не отправлено'); }
    });
  }

  /** После покупки PRO: включаем обмен. */
  function activate() {
    unbind();
    bind();
    if (activeCache) { syncNow({ silent: true }); }
  }

  /** После истечения подписки: только глушим фоновый режим. */
  function deactivate() {
    unbind();
  }

  /* ================================================================
     14. ДАННЫЕ ДЛЯ UI
     ================================================================ */

  /**
   * Строки списка участников в порядке: админ, потом по дате вхождения.
   * @returns {Array<{userId: string, role: string, name: string, joinedAt: string, isMe: boolean}>}
   */
  function memberRows() {
    if (!activeCache) { return []; }
    var me = myUserId();

    return activeCache.members
      .slice()
      .sort(function (a, b) {
        if (a.role === 'admin' && b.role !== 'admin') { return -1; }
        if (b.role === 'admin' && a.role !== 'admin') { return 1; }
        return (a.joinedAt || '') < (b.joinedAt || '') ? -1 : 1;
      })
      .map(function (m) {
        return {
          userId: m.userId,
          role: m.role,
          name: m.userId === me ? (m.name || myDisplayName()) : (m.name || 'Участник'),
          joinedAt: m.joinedAt || '',
          isMe: m.userId === me
        };
      });
  }

  /** @returns {?{name: string, sharedDataKey: string, id: string}} для шапки */
  function headerInfo() {
    if (!activeCache) { return null; }
    return {
      name: activeCache.name,
      sharedDataKey: activeCache.sharedDataKey,
      id: activeCache.id
    };
  }

  /** @returns {?string} ISO-время последней выгрузки/загрузки */
  function lastPushAt() { return lsGet('myorder_family_last_push'); }
  /** @returns {?string} ISO-время последней загрузки */
  function lastPullAt2() { return lsGet('myorder_family_last_pull'); }

  /* ================================================================
     15. ОБЁРТКА УДАЛЕНИЯ (tombstone)
     ================================================================ */

  /**
   * Подписываемся на удаления centrally: модули списков вызывают DB.delete и
   * не должны знать про семью. Оборачиваем публичный метод, а не правим
   * db.js: слой этапа остаётся в одном файле.
   */
  function hookDeletes() {
    if (!window.DB || window.DB.__familyTombstoned) { return; }

    var original = window.DB.delete;
    if (typeof original !== 'function') { return; }

    window.DB.delete = function (storeName, id) {
      var isDataStore = SHARED_STORES.indexOf(storeName) !== -1;

      // Запись читаем ДО удаления: после него uid уже не достать
      var pre = isDataStore && activeCache
        ? window.DB.get(storeName, id).catch(function () { return null; })
        : Promise.resolve(null);

      return pre.then(function (record) {
        return Promise.resolve(original.call(window.DB, storeName, id)).then(function (res) {
          if (record) {
            return rememberDeletion(storeName, record).then(function () { return res; });
          }
          return res;
        });
      });
    };

    window.DB.__familyTombstoned = true;
  }

  window.Family = {
    init: init,
    activate: activate,
    deactivate: deactivate,

    // Модель
    create: create,
    activeFamily: activeFamily,
    isActive: isActive,
    activeName: activeName,
    headerInfo: headerInfo,
    myUserId: myUserId,
    myRole: myRole,
    isAdmin: isAdmin,
    memberRows: memberRows,
    removeMember: removeMember,
    transferAdmin: transferAdmin,
    leave: leave,

    // Приглашения
    inviteLink: inviteLink,
    parseInviteUrl: parseInviteUrl,
    handleInviteUrl: handleInviteUrl,
    joinByKey: joinByKey,
    pendingInvite: pendingInvite,
    completePendingInvite: completePendingInvite,
    clearPendingInvite: clearPendingInvite,
    pendingJoin: pendingJoin,
    clearPendingJoin: clearPendingJoin,
    sendJoinRequest: sendJoinRequest,
    checkPendingJoin: checkPendingJoin,
    readInviteRecord: readInviteRecord,
    inviteRequests: inviteRequests,
    refreshInviteRequests: refreshInviteRequests,
    approveJoinRequest: approveJoinRequest,
    rejectJoinRequest: rejectJoinRequest,
    downloadFamilySnapshot: function (snap) {
      var key = snap && snap.family && snap.family.sharedDataKey;
      return downloadFamilyJson(JSON.stringify(snap || {}),
        'my_order_family_' + (key || 'invite') + '.json');
    },
    canUndoLeave: canUndoLeave,
    leaveUndoInfo: leaveUndoInfo,
    undoLeave: undoLeave,
    INVITE_ROUTE: INVITE_ROUTE,

    // Обмен
    pushNow: pushNow,
    pullNow: pullNow,
    syncNow: syncNow,
    mergeRemote: mergeRemote,
    buildFamilySnapshot: buildFamilySnapshot,
    looksLikeFamilySnapshot: looksLikeFamilySnapshot,

    // Транспорт
    fsaaSupported: fsaaSupported,
    obtainFamilyFile: obtainFamilyFile,
    hasFamilyFile: hasFamilyFile,
    hasTransport: hasTransport,
    vkCloudAvailable: vkCloudAvailable,
    forgetFamilyFile: forgetFamilyFile,
    transportInfo: transportInfo,
    transportRead: transportRead,
    transportWrite: transportWrite,

    // Политика видимости
    defaultScope: defaultScope,
    isShared: isShared,
    stampScope: stampScope,
    setScope: setScope,
    SHARED_STORES: SHARED_STORES,
    SHARED_PAYMENT_CATEGORIES: SHARED_PAYMENT_CATEGORIES,
    SCOPE_LABELS: SCOPE_LABELS,

    // Журнал удалений
    readTombstones: readTombstones,
    rememberDeletion: rememberDeletion,
    hookDeletes: hookDeletes,

    lastPushAt: lastPushAt,
    lastPull: lastPullAt2,
    SYNC_INTERVAL: SYNC_INTERVAL
  };

  console.info('[Family] Модуль загружен. API: window.Family');
})();
