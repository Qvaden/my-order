/**
 * МОЙ ПОРЯДОК — Раздел «Счётчики» (Этап 5)
 *
 * Учёт показаний счётчиков: холодная/горячая вода, электричество, газ.
 * Карточки счётчиков с текущим показанием и расходом, форма счётчика,
 * форма показания с живым расходом и валидацией monotонности,
 * история показаний с удалением, каскадное удаление счётчика.
 *
 * Хранилища DB: 'meters' + 'meter_readings'.
 * Все операции только через window.DB.
 *
 * Экспортирует window.Meters.
 */

(function () {
  'use strict';

  /* ================================================================
     1. КОНСТАНТЫ
     ================================================================ */

  /** @const {string} Хранилище счётчиков */
  var STORE_METERS = 'meters';

  /** @const {string} Хранилище показаний */
  var STORE_READINGS = 'meter_readings';

  /**
   * Типы счётчиков: подпись, цвета бейджа, единица по умолчанию.
   * @const {Array<{type: string, label: string, bg: string, fg: string, unit: string}>}
   */
  var METER_TYPES = [
    { type: 'cold',        label: 'Холодная вода', bg: '#DBEAFE', fg: '#1D4ED8', unit: 'м³' },
    { type: 'hot',         label: 'Горячая вода',  bg: '#FEE2E2', fg: '#B91C1C', unit: 'м³' },
    { type: 'electricity', label: 'Электричество', bg: '#FEF9C3', fg: '#A16207', unit: 'кВт·ч' },
    // 7733796: двухтарифный учёт — отдельные счётчики и тарифы день/ночь.
    { type: 'electricity_day',   label: 'Электричество — день (Т1)', bg: '#FEF9C3', fg: '#A16207', unit: 'кВт·ч' },
    { type: 'electricity_night', label: 'Электричество — ночь (Т2)', bg: '#E0E7FF', fg: '#4338CA', unit: 'кВт·ч' },
    { type: 'gas',         label: 'Газ',           bg: '#FFEDD5', fg: '#C2410C', unit: 'м³' },
    // 7733373: у каждой услуги из «Другое» — свой тип и свой тариф.
    { type: 'heating',     label: 'Теплоснабжение', bg: '#FFE4E6', fg: '#BE123C', unit: 'Гкал' },
    { type: 'sewage',      label: 'Водоотведение', bg: '#E0F2FE', fg: '#0369A1', unit: 'м³' },
    { type: 'garbage',     label: 'Вывоз мусора',  bg: '#F3F4F6', fg: '#4B5563', unit: 'чел.' },
    { type: 'other',       label: 'Другое',        bg: '#E2E8F0', fg: '#475569', unit: '' }
  ];

  /**
   * Счётчик с фиксированной единицей «чел.» (вывоз мусора): значение —
   * количество проживающих, оно не растёт каждый месяц, а плата считается
   * как значение × тариф (7734375).
   * @param {Object} meter
   * @returns {boolean}
   */
  function isFlatRateMeter(meter) {
    if (!meter) { return false; }
    if (meter.type === 'garbage') { return true; }
    return String(meter.unit || '').trim() === 'чел.';
  }

  /** @const {number} Расход больше среднего × N считается аномальным */
  var ANOMALY_FACTOR = 3;

  /** @const {string} SVG-иконка корзины */
  var ICON_TRASH =
    '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" ' +
    'stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<polyline points="3 6 5 6 21 6"/>' +
    '<path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>';

  /** @const {string} SVG-иконка часов (история) */
  var ICON_HISTORY =
    '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" ' +
    'stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/>' +
    '<path d="M3 3v5h5"/><path d="M12 7v5l4 2"/></svg>';

  /** @const {string} SVG-стрелка «назад» */
  var ICON_BACK =
    '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" ' +
    'stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<line x1="19" y1="12" x2="5" y2="12"/><polyline points="12 19 5 12 12 5"/></svg>';

  /* ================================================================
     2. СОСТОЯНИЕ МОДУЛЯ
     ================================================================ */

  /** @type {Array<Object>} Все счётчики */
  var meters = [];

  /** @type {Array<Object>} Все показания (все счётчики) */
  var allReadings = [];

  /** @type {Array<Object>} Платежи (для определения оплаты счетов по счётчикам) */
  var allPayments = [];

  /** @type {boolean} Идёт загрузка (показан skeleton) */
  var loading = false;

  /** @type {boolean} Привязаны ли делегаты */
  var listenersBound = false;

  /** 7735126: фильтр счётчиков по передаче показаний: all | submitted | not_submitted | due */
  var activeTransferFilter = 'all';

  /** YYYY-MM текущего и предыдущего месяца */
  function monthYm(d) {
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
  }

  /**
   * 7735129 / 7735130: статус передачи показаний счётчика.
   * Зелёный бейдж допустим только если последнее показание отмечено
   * переданным и переданное показание есть в текущем или прошлом месяце.
   * @param {Object} meter
   * @param {Array<Object>} readingsDesc
   * @returns {{hasReadings: boolean, lastSubmitted: boolean, hasRecentSubmitted: boolean, ok: boolean}}
   */
  function meterSubmissionStatus(meter, readingsDesc) {
    var readings = readingsDesc || [];
    var now = new Date();
    var nowYm = monthYm(now);
    var prevYm = monthYm(new Date(now.getFullYear(), now.getMonth() - 1, 1));
    var last = readings.length ? readings[0] : null;
    var lastSubmitted = Boolean(last && last.submitted === true);
    var hasRecentSubmitted = readings.some(function (r) {
      var ym = String(r && r.date || '').slice(0, 7);
      return Boolean(r && r.submitted === true && (ym === nowYm || ym === prevYm));
    });
    return {
      hasReadings: readings.length > 0,
      lastSubmitted: lastSubmitted,
      hasRecentSubmitted: hasRecentSubmitted,
      ok: lastSubmitted && hasRecentSubmitted
    };
  }

  /** @returns {HTMLElement} Контейнер разделов */
  function appEl() {
    return document.getElementById('app');
  }

  /* ================================================================
     3. УТИЛИТЫ ФОРМАТИРОВАНИЯ
     ================================================================ */

  /**
   * Экранирует текст для безопасной вставки в HTML.
   * @param {*} text
   * @returns {string}
   */
  function esc(text) {
    if (text === null || text === undefined) { return ''; }
    return String(text)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  /**
   * ISO-дата → ДД.ММ.ГГГГ.
   * @param {string|null} iso
   * @returns {string}
   */
  function formatDate(iso) {
    if (!iso) { return '—'; }
    var d = new Date(iso);
    if (isNaN(d.getTime())) { return '—'; }
    var day = String(d.getDate()).padStart(2, '0');
    var month = String(d.getMonth() + 1).padStart(2, '0');
    return day + '.' + month + '.' + d.getFullYear();
  }

  /** Сегодня как YYYY-MM-DD */
  function todayISO() {
    var d = new Date();
    var m = String(d.getMonth() + 1).padStart(2, '0');
    var day = String(d.getDate()).padStart(2, '0');
    return d.getFullYear() + '-' + m + '-' + day;
  }

  /** Конфигурация типа по ключу */
  function typeConfig(type) {
    for (var i = 0; i < METER_TYPES.length; i++) {
      if (METER_TYPES[i].type === type) { return METER_TYPES[i]; }
    }
    return null;
  }

  /**
   * Цвета бейджа типа счётчика.
   * @param {string} type
   * @returns {{bg: string, fg: string}}
   */
  function getTypeColor(type) {
    var t = typeConfig(type);
    return t ? { bg: t.bg, fg: t.fg } : { bg: '#E2E8F0', fg: '#475569' };
  }

  /** Подпись типа */
  function getTypeLabel(type) {
    var t = typeConfig(type);
    return t ? t.label : (type || 'Другое');
  }

  /** Единица измерения по умолчанию для типа */
  function getTypeUnit(type) {
    var t = typeConfig(type);
    return t ? t.unit : '';
  }

  /**
   * Проверяет, что единица измерения подходит типу счётчика.
   * Для воды/газа — м³, для электричества — кВт·ч; допускаем варианты
   * написания (м3, kWh, кВт*ч) и не пропускаем мусор вроде «кВт·ч2222».
   * @param {string} type
   * @param {string} unit
   * @returns {boolean}
   */
  function isValidUnitForType(type, unit) {
    var normalized = String(unit || '').toLowerCase()
      .replace(/\s+/g, '')
      .replace(/\u00B3/g, '3')
      .replace(/[.\u00B7\u2022*^]/g, '');
    if (type === 'electricity' || type === 'electricity_day' || type === 'electricity_night') {
      return normalized === 'квтч' || normalized === 'kwh' || normalized === 'kwth';
    }
    if (type === 'cold' || type === 'hot' || type === 'gas') {
      return normalized === 'м3' || normalized === 'm3' || normalized === 'кубм';
    }
    return true;
  }

  /**
   * Итоговая единица конкретного счётчика: сохранённая или по типу.
   * @param {Object} meter
   * @returns {string}
   */
  function unitFor(meter) {
    if (meter && typeof meter.unit === 'string') { return meter.unit; }
    return meter ? getTypeUnit(meter.type) : '';
  }

  /**
   * Показание с единицей: formatReading(123, 'м³') → '123 м³'.
   * Вторым аргументом можно передать тип — подставится его единица.
   * @param {number|string} value
   * @param {string} unitOrType
   * @returns {string}
   */
  /** Максимальное показание счётчика (защита от экспоненциальной записи). */
  var MAX_READING = 999999999;

  /**
   * Русское склонение числительных: plural(2, 'запись', 'записи', 'записей').
   * @param {number} n
   * @param {string} one
   * @param {string} few
   * @param {string} many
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
   * Число без экспоненциальной записи и с разрядами через пробел.
   * @param {number} num
   * @returns {string}
   */
  function formatNumber(num) {
    if (typeof num !== 'number' || !isFinite(num)) { return '—'; }
    try {
      return num.toLocaleString('ru-RU', { maximumFractionDigits: 3 });
    } catch (e) {
      return String(num);
    }
  }

  function formatReading(value, unitOrType) {
    var num = typeof value === 'number' ? value : parseFloat(String(value).replace(',', '.'));
    if (value === null || value === undefined || isNaN(num)) { return '—'; }
    var unit = typeConfig(unitOrType) ? getTypeUnit(unitOrType) : (unitOrType || '');
    return formatNumber(num) + (unit ? ' ' + unit : '');
  }

  /**
   * Расход: formatConsumption(12, 'м³') → '+12 м³', 0 → '0 м³'.
   * @param {number} value
   * @param {string} unitOrType
   * @returns {string}
   */
  function formatConsumption(value, unitOrType) {
    if (typeof value !== 'number' || isNaN(value)) { return '—'; }
    var unit = typeConfig(unitOrType) ? getTypeUnit(unitOrType) : (unitOrType || '');
    // Баг 7732890: 112.1 - 111.5 в двоичной арифметике даёт
    // 0.5999999999999943. Округляем до тысячных, чтобы убрать хвост.
    var rounded = Math.round((value + (value >= 0 ? 1 : -1) * Number.EPSILON) * 1000) / 1000;
    if (rounded === 0) { rounded = 0; }
    var sign = rounded > 0 ? '+' : '';
    return sign + formatNumber(rounded) + (unit ? ' ' + unit : '');
  }

  /**
   * Разбирает десятичное число с одной цифрой после разделителя.
   * Принимает и запятую, и точку. 123 → 123; 12,5 → 12.5; '12,75' → null.
   * @param {string} raw
   * @returns {number|null}
   */
  function parseDecimal(raw) {
    if (raw === null || raw === undefined) { return null; }
    var str = String(raw).trim().replace(',', '.');
    if (!/^\d+(\.\d)?$/.test(str)) { return null; }
    var num = parseFloat(str);
    return isNaN(num) ? null : num;
  }

  /* ================================================================
     4. РАБОТА С ДАННЫМИ
     ================================================================ */

  /** Счётчик по id из кэша */
  function findMeter(id) {
    for (var i = 0; i < meters.length; i++) {
      if (meters[i].id === id) { return meters[i]; }
    }
    return null;
  }

  /**
   * Показания счётчика, отсортированные по дате desc (новые сверху).
   * @param {number} meterId
   * @returns {Array<Object>}
   */
  function readingsOf(meterId) {
    return allReadings
      .filter(function (r) { return r.meterId === meterId; })
      .sort(function (a, b) {
        var cmp = String(b.date).localeCompare(String(a.date));
        // При одинаковых датах — по id (последнее добавление сверху)
        return cmp !== 0 ? cmp : b.id - a.id;
      });
  }

  /**
   * Значение, от которого считаем расход: последнее показание,
   * а если показаний нет — начальное показание счётчика.
   * @param {Object} meter
   * @param {Array<Object>} readingsDesc — readingsOf(meter.id)
   * @returns {{value: number|null, isInitial: boolean}}
   */
  function previousValue(meter, readingsDesc) {
    if (readingsDesc.length > 0) {
      return { value: readingsDesc[0].value, isInitial: false };
    }
    var init = typeof meter.initialValue === 'number' ? meter.initialValue : null;
    return { value: init, isInitial: true };
  }

  /**
   * Средний расход по последним разностям (до 3 последних показаний).
   * @param {Array<Object>} readingsDesc
   * @param {number|null} initialValue
   * @returns {number|null}
   */
  function avgConsumption(readingsDesc, initialValue, meter) {
    // 7734375: для услуги в «чел.» расход не растёт разностью показаний —
    // ежемесячное значение равно количеству проживающих.
    if (isFlatRateMeter(meter)) {
      if (readingsDesc.length > 0) { return Number(readingsDesc[0].value); }
      return typeof initialValue === 'number' ? initialValue : null;
    }
    if (readingsDesc.length === 0) { return null; }

    // Цепочка значений: новые → старые, в конце начальное (если есть)
    var values = readingsDesc.map(function (r) { return r.value; });
    if (typeof initialValue === 'number') { values.push(initialValue); }

    // Берём не больше 4 значений → не больше 3 разностей
    var window_ = values.slice(0, 4);
    if (window_.length < 2) { return null; }

    var sum = 0;
    for (var i = 1; i < window_.length; i++) {
      var diff = window_[i - 1] - window_[i];
      sum += diff > 0 ? diff : 0; // откаты не участвуют в среднем
    }
    return sum / (window_.length - 1);
  }

  /**
   * Соседние по хронологии показания для новой записи на дату dateIso.
   * Новая запись того же дня считается добавленной после существующих
   * (id больше), поэтому все равные даты попадают в «предыдущее».
   * @returns {{prev: Object|null, next: Object|null, prevValue: number|null}}
   */
  /** Локальная ISO-дата создания счётчика (YYYY-MM-DD) или null */
  function meterCreatedIso(meter) {
    if (!meter || !meter.createdAt) { return null; }
    var d = new Date(meter.createdAt);
    if (isNaN(d.getTime())) { return null; }
    return d.getFullYear() + '-' +
      String(d.getMonth() + 1).padStart(2, '0') + '-' +
      String(d.getDate()).padStart(2, '0');
  }

  function readingNeighbors(meter, readings, dateIso) {
    var list = (readings || []).slice().sort(function (a, b) {
      var cmp = String(a.date || '').localeCompare(String(b.date || ''));
      return cmp !== 0 ? cmp : (Number(a.id) || 0) - (Number(b.id) || 0);
    });
    var prev = null;
    var next = null;
    for (var i = 0; i < list.length; i++) {
      if (String(list[i].date || '') <= String(dateIso || '')) {
        prev = list[i];
      } else if (!next) {
        next = list[i];
      }
    }
    // 7733783: начальное показание относится к дате создания счётчика.
    // Для более ранней даты оно не ограничивает значение снизу — иначе
    // нельзя внести показание, предшествующее начальному.
    var createdIso = meterCreatedIso(meter);
    var initialApplies = typeof meter.initialValue === 'number' &&
      (!createdIso || String(dateIso || '') >= createdIso);
    var prevValue = prev
      ? Number(prev.value)
      : (initialApplies ? meter.initialValue : null);
    return { prev: prev, next: next, prevValue: prevValue };
  }

  /**
   * Проверка монотонности с учётом даты (баг 7731856): показание за более
   * раннюю дату не может быть больше последующего, иначе расход станет
   * отрицательным.
   * @returns {?string} текст ошибки или null
   */
  function chronologyError(meter, readings, value, dateIso) {
    // 7734375: количество проживающих может как уменьшаться, так и расти —
    // монотонность показаний для услуги в «чел.» не требуется.
    if (isFlatRateMeter(meter)) { return null; }
    var nb = readingNeighbors(meter, readings, dateIso);
    var unit = unitFor(meter);
    if (nb.prevValue !== null && !isNaN(nb.prevValue) && value < nb.prevValue) {
      // 7733815: читаемое сообщение, число с запятой и единицей измерения,
      // без вложенных скобок.
      if (!nb.prev) {
        return 'Показание меньше начального (' + formatReading(nb.prevValue, unit) + '). Проверьте дату и значение.';
      }
      return 'Показание меньше предыдущего (' + formatReading(nb.prevValue, unit) + ' от ' + formatDate(nb.prev.date) + '). Проверьте дату и значение.';
    }
    if (nb.next && !isNaN(Number(nb.next.value)) && value > Number(nb.next.value)) {
      return 'Показание за ' + formatDate(dateIso) + ' не может быть больше последующего (' +
        formatReading(Number(nb.next.value), unit) + ' от ' + formatDate(nb.next.date) + '). Проверьте дату и значение.';
    }
    return null;
  }

  /** Аномален ли расход (> среднего × ANOMALY_FACTOR) */
  function isAnomalous(consumption, readingsDesc, initialValue, meter) {
    if (isFlatRateMeter(meter)) { return false; }
    if (!(consumption > 0)) { return false; }
    var avg = avgConsumption(readingsDesc, initialValue, meter);
    if (!avg || avg <= 0) { return false; }
    return consumption > avg * ANOMALY_FACTOR;
  }

  /** Читает счётчики и показания в кэш состояния */
  function loadData() {
    return Promise.all([
      DB.getAll(STORE_METERS).then(function (rows) { meters = rows || []; }),
      DB.getAll(STORE_READINGS).then(function (rows) { allReadings = rows || []; }),
      DB.getAll('payments').then(function (rows) { allPayments = rows || []; })
    ]);
  }

  /* ================================================================
     5. РЕНДЕР
     ================================================================ */

  /** Skeleton списка счётчиков */
  function skeletonHtml() {
    var cards = '';
    for (var i = 0; i < 3; i++) {
      cards +=
        '<div class="card">' +
          '<div class="flex items-center gap-3">' +
            '<div class="flex flex-col gap-2" style="flex: 1;">' +
              '<div class="skeleton skeleton--text" style="width: ' + (45 + i * 12) + '%;"></div>' +
              '<div class="skeleton skeleton--text" style="width: 30%;"></div>' +
            '</div>' +
            '<div class="skeleton skeleton--text" style="width: 22%; height: 26px;"></div>' +
          '</div>' +
        '</div>';
    }

    return '<div class="header-actions">' +
        '<h1 class="page-header">Счётчики</h1>' +
        '<div class="skeleton" style="width: 48px; height: 48px; border-radius: var(--radius-full);"></div>' +
      '</div>' +
      '<div class="flex flex-col gap-3">' + cards + '</div>';
  }

  /** Empty state раздела */
  function emptyHtml() {
    return '<section class="empty-state">' +
      '<div class="empty-state__icon" aria-hidden="true">⏱️</div>' +
      '<h2 class="empty-state__title">Пока нет счётчиков</h2>' +
      '<p class="empty-state__text">Добавьте первый счётчик — например, холодную воду — и передавайте показания вовремя.</p>' +
      '<button type="button" class="btn btn--primary" data-action="add-meter">Добавить счётчик</button>' +
      '</section>';
  }

  /** Сообщение об ошибке загрузки */
  function errorHtml(message) {
    return '<div class="header-actions">' +
        '<h1 class="page-header">Счётчики</h1>' +
      '</div>' +
      '<section class="empty-state">' +
        '<div class="empty-state__icon" aria-hidden="true">⚠️</div>' +
        '<h2 class="empty-state__title">Не удалось загрузить счётчики</h2>' +
        '<p class="empty-state__text">' + esc(message) + '</p>' +
        '<button type="button" class="btn btn--primary" data-action="retry">Попробовать снова</button>' +
      '</section>';
  }

  /**
   * HTML карточки счётчика.
   * @param {Object} meter
   * @returns {string}
   */
  function meterCardHtml(meter) {
    var readings = readingsOf(meter.id);
    var last = readings.length ? readings[0] : null;
    var prev = previousValue(meter, readings);
    var unit = unitFor(meter);
    var colors = getTypeColor(meter.type);

    // Текущее показание: последнее или начальное
    var currentDisplay = prev.value !== null
      ? formatReading(prev.value, unit)
      : '—';

    // Расход с прошлого раза: только если есть хотя бы одно показание.
    // 7735031: пока начисление за текущий месяц не оплачено (нет оплаченного
    // платежа «Коммунальные»), бейдж предупреждающий, а не зелёный.
    var dueInfo = (window.ValuePack && window.ValuePack.calcMeterBillsDue)
      ? window.ValuePack.calcMeterBillsDue(meters, allReadings, allPayments)
      : { items: [] };
    var isUnpaid = dueInfo.items.some(function (it) { return it.meterId === meter.id; });
    var submission = meterSubmissionStatus(meter, readings);
    // 7735129/7735130: нет свежей передачи показаний — красный бейдж, не зелёный
    function badgeClass(extraWarn) {
      if (last && !submission.ok) { return 'consumption-badge--danger'; }
      if (extraWarn || (last && !submission.lastSubmitted)) { return 'consumption-badge--warn'; }
      return 'consumption-badge--ok';
    }
    var consumptionHtml = '';
    var deltaForTariff = 0;
    if (isFlatRateMeter(meter)) {
      // 7734375: для услуги в «чел.» плата ежемесячная — значение × тариф
      var persons = typeof prev.value === 'number' ? prev.value : 0;
      if (persons > 0) {
        var flatCost = (window.ValuePack && window.ValuePack.calcConsumptionRub)
          ? Number(window.ValuePack.calcConsumptionRub(meter, persons)).toFixed(2).replace('.', ',')
          : '';
        consumptionHtml =
          '<span class="consumption-badge ' + badgeClass(isUnpaid) + '">' +
            '<span>' + formatReading(persons, unit) + ' в месяц' +
              (flatCost ? '\u00A0·\u00A0<strong>' + flatCost + '\u00A0\u20BD</strong>' : '') +
            '</span>' +
          '</span>';
      }
    } else if (last && readings.length >= 2 || (last && prev.isInitial === false && readings.length >= 2)) {
      // расход между последними двумя показаниями
      var cons = readings[0].value - readings[1].value;
      deltaForTariff = cons > 0 ? cons : 0;
      var anomalous = isAnomalous(cons, readings, meter.initialValue, meter);
      var costBadge = (window.ValuePack && deltaForTariff > 0)
        ? '\u00A0·\u00A0<strong>' + Number(window.ValuePack.calcConsumptionRub(meter, deltaForTariff)).toFixed(2).replace('.', ',') + '\u00A0\u20BD</strong>'
        : '';
      consumptionHtml =
        '<span class="consumption-badge ' + badgeClass(anomalous || isUnpaid) + '">' +
          '<span>' + formatConsumption(cons, unit) + ' за период' + costBadge + '</span>' +
        '</span>';
    } else if (last && typeof meter.initialValue === 'number') {
      // Одно показание: расход от начального
      var cons0 = last.value - meter.initialValue;
      if (cons0 >= 0) {
        deltaForTariff = cons0;
        var costBadge0 = (window.ValuePack && deltaForTariff > 0)
          ? '\u00A0·\u00A0<strong>' + Number(window.ValuePack.calcConsumptionRub(meter, deltaForTariff)).toFixed(2).replace('.', ',') + '\u00A0\u20BD</strong>'
          : '';
        consumptionHtml =
          '<span class="consumption-badge ' + badgeClass(isUnpaid) + '">' +
            '<span>' + formatConsumption(cons0, unit) + ' с начала учёта' + costBadge0 + '</span>' +
          '</span>';
      }
    }

    var lastDateHtml = last
      ? '<span class="meter-card__date">' + formatDate(last.date) + '</span>'
      : '<span class="meter-card__date">показаний ещё не было</span>';

    return '' +
    '<article class="card meter-card" data-id="' + meter.id + '" tabindex="0" role="button" ' +
      'aria-label="Счётчик «' + esc(meter.name) + '», ' + currentDisplay + '. Нажмите, чтобы добавить показание.">' +

      '<div class="meter-card__top">' +
        '<div class="meter-card__info">' +
          '<h3 class="meter-card__name">' + esc(meter.name) + '</h3>' +
          '<div class="meter-card__meta">' +
            '<span class="badge" style="background: ' + colors.bg + '; color: ' + colors.fg +
              '; --badge-fg: ' + colors.fg + ';">' +
              esc(getTypeLabel(meter.type)) +
            '</span>' +
            lastDateHtml +
            (window.FamilyUI ? window.FamilyUI.badgeHtml(meter) : '') +
          '</div>' +
        '</div>' +
        '<div class="meter-card__reading">' + currentDisplay + '</div>' +
      '</div>' +

      (consumptionHtml ? '<div>' + consumptionHtml + '</div>' : '') +

      '<div class="meter-card__actions">' +
        '<button type="button" class="btn btn--secondary btn--sm" data-action="add-reading" data-id="' + meter.id + '" ' +
          'aria-label="Добавить показание для «' + esc(meter.name) + '»">+ Показание</button>' +
        '<button type="button" class="icon-btn" data-action="edit-meter" data-id="' + meter.id + '" ' +
          'aria-label="Редактировать счётчик «' + esc(meter.name) + '»">✏️</button>' +
        '<button type="button" class="icon-btn" data-action="history" data-id="' + meter.id + '" ' +
          'aria-label="История показаний «' + esc(meter.name) + '»">' + ICON_HISTORY + '</button>' +
        '<button type="button" class="icon-btn" data-action="delete-meter" data-id="' + meter.id + '" ' +
          'aria-label="Удалить счётчик «' + esc(meter.name) + '»">' + ICON_TRASH + '</button>' +
      '</div>' +
    '</article>';
  }

  /** 7735126: чипы фильтра по статусу передачи показаний */
  function transferFiltersHtml() {
    var defs = [
      { value: 'all',           label: 'Все' },
      { value: 'submitted',     label: 'Переданные' },
      { value: 'not_submitted', label: 'Непереданные' },
      { value: 'due',           label: 'Требуют передачи' }
    ];
    var chips = defs.map(function (f) {
      var active = activeTransferFilter === f.value;
      return '<button type="button" class="chip' + (active ? ' chip--active' : '') + '" ' +
        'data-meter-filter="' + f.value + '" aria-pressed="' + active + '">' + f.label + '</button>';
    }).join('');
    return '<div class="filter-row meter-filter-row" style="margin-bottom:var(--space-3);">' + chips + '</div>';
  }

  /** Соответствует ли счётчик выбранному фильтру передачи */
  function meterMatchesTransferFilter(meter) {
    if (activeTransferFilter === 'all') { return true; }
    var st = meterSubmissionStatus(meter, readingsOf(meter.id));
    if (activeTransferFilter === 'submitted') { return st.lastSubmitted; }
    if (activeTransferFilter === 'not_submitted') { return !st.lastSubmitted; }
    if (activeTransferFilter === 'due') { return !st.hasRecentSubmitted; }
    return true;
  }

  /** Разрисовывает список счётчиков */
  function paint() {
    var el = appEl();
    if (!el) { return; }

    var scopedMeters = (window.Properties && window.Properties.filter)
      ? window.Properties.filter(meters)
      : meters;

    var allVisibleMeters = scopedMeters.filter(function (m) {
      return !(window.FamilyUI && window.FamilyUI.isHidden(m));
    });
    var visibleMeters = allVisibleMeters.filter(meterMatchesTransferFilter);

    var toolbarHtml = (allVisibleMeters.length > 0 && window.ValuePack && window.ValuePack.renderMetersToolbarHtml)
      ? window.ValuePack.renderMetersToolbarHtml(allVisibleMeters, allReadings)
      : '';

    var listHtml = visibleMeters.length > 0
      ? '<div class="flex flex-col gap-3">' + visibleMeters.map(meterCardHtml).join('') + '</div>'
      : '<section class="empty-state"><h2 class="empty-state__title">Ничего не найдено</h2>' +
          '<p class="empty-state__text">В этом фильтре счётчиков нет.</p>' +
          '<button type="button" class="btn btn--secondary" data-meter-filter="all">Показать все</button></section>';

    var body = allVisibleMeters.length === 0
      ? emptyHtml()
      : toolbarHtml + transferFiltersHtml() + listHtml;

    el.innerHTML = '' +
      '<div class="header-actions">' +
        '<h1 class="page-header">Счётчики</h1>' +
        '<button type="button" class="btn btn--primary btn--icon" data-action="add-meter" aria-label="Добавить счётчик">' +
          '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>' +
        '</button>' +
      '</div>' + body;
  }

  /**
   * Рендер раздела: skeleton → данные → контент.
   */
  function render() {
    var el = appEl();
    if (!el) { return; }

    init();

    if (meters.length > 0) {
      paint();
      return;
    }

    if (loading) { return; }
    loading = true;
    el.innerHTML = skeletonHtml();

    loadData().then(function () {
      loading = false;
      paint();
    }).catch(function (err) {
      loading = false;
      console.error('[Meters] Ошибка загрузки:', err);
      el.innerHTML = errorHtml(err.message);
    });
  }

  /** Сброс кэша — вызывается роутером при входе в раздел */
  function invalidate() {
    meters = [];
    allReadings = [];
    allPayments = [];
    loading = false;
    activeTransferFilter = 'all';
  }

  /* ================================================================
     6. МОДАЛЬНОЕ ОКНО (те же паттерны, что в payments.js)
     ================================================================ */

  /**
   * Создаёт overlay с карточкой, запускает анимацию появления.
   * @param {string} innerHtml — содержимое карточки
   * @param {function(HTMLElement, function(): void): void} onMount
   */
  function openModal(innerHtml, onMount, options) {
    options = options || {};
    // Защита от «стопки» одинаковых диалогов (Этап 11, баг №6): быстрый
    // повторный клик по той же кнопке открывал несколько идентичных окон,
    // и закрытие одного оставляло висеть остальные. Диалог с тем же
    // содержимым, который уже открыт, повторно не открываем. Разные
    // диалоги (история показаний → подтверждение удаления) наслаиваются
    // по-прежнему, потому что их разметка различается.
    var opened = document.querySelectorAll('.modal-overlay');
    for (var i = 0; i < opened.length; i++) {
      if (!opened[i]._closing && opened[i]._signature === innerHtml) { return; }
    }

    var overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay._signature = innerHtml;

    var card = document.createElement('div');
    card.className = 'modal-content';
    card.innerHTML = innerHtml;

    overlay.appendChild(card);
    document.body.appendChild(overlay);
    document.body.classList.add('modal-open');

    requestAnimationFrame(function () {
      overlay.classList.add('is-open');
    });

    function close() {
      closeModal(overlay);
    }

    // 7733362: закрываем по фону только если нажатие началось на фоне.
    // 7733357: форму счётчика клик по фону не закрывает вовсе.
    overlay.addEventListener('pointerdown', function (e) {
      overlay._downOnOverlay = e.target === overlay;
    });
    overlay.addEventListener('click', function (e) {
      if (options.closeOnBackdrop === false) { return; }
      if (e.target === overlay && overlay._downOnOverlay) { close(); }
    });

    // Escape закрывает только верхнюю (последнюю открытую) модалку
    overlay._onKeydown = function (e) {
      if (e.key !== 'Escape') { return; }
      var list = document.querySelectorAll('.modal-overlay');
      if (list.length && list[list.length - 1] !== overlay) { return; }
      close();
    };
    document.addEventListener('keydown', overlay._onKeydown);

    if (onMount) { onMount(card, close); }
  }

  /** Плавно закрывает overlay */
  function closeModal(overlay) {
    if (!overlay || overlay._closing) { return; }
    overlay._closing = true;

    document.removeEventListener('keydown', overlay._onKeydown);
    overlay.classList.remove('is-open');

    setTimeout(function () {
      if (overlay.parentNode) { overlay.parentNode.removeChild(overlay); }
      if (!document.querySelector('.modal-overlay')) {
        document.body.classList.remove('modal-open');
      }
    }, 250);
  }

  /* ================================================================
     7. ФОРМА СЧЁТЧИКА
     ================================================================ */

  /**
   * Разметка формы добавления счётчика.
   * @returns {string}
   */
  function meterFormHtml(meter) {
    var editing = Boolean(meter);
    var curType = meter ? meter.type : METER_TYPES[0].type;
    var curUnit = meter ? (meter.unit || getTypeUnit(meter.type)) : METER_TYPES[0].unit;
    var curInitial = meter && typeof meter.initialValue === 'number' ? String(meter.initialValue).replace('.', ',') : '0';
    var typeOptions = METER_TYPES.map(function (t) {
      return '<option value="' + t.type + '"' + (t.type === curType ? ' selected' : '') + '>' + esc(t.label) + '</option>';
    }).join('');

    return '' +
      '<h2 class="modal-content__title">' + (editing ? 'Редактировать счётчик' : 'Новый счётчик') + '</h2>' +

      '<form id="meter-form" novalidate>' +
        '<div class="form-group">' +
          '<label class="form-label" for="f-name">Название</label>' +
          '<input class="form-input" id="f-name" name="name" type="text" maxlength="60" ' +
            'autocomplete="off" placeholder="Холодная вода" value="' + esc(meter ? meter.name : '') + '">' +
          '<div class="form-error" id="e-name"></div>' +
        '</div>' +

        '<div class="form-group">' +
          '<label class="form-label" for="f-type">Тип</label>' +
          '<select class="form-select" id="f-type" name="type">' + typeOptions + '</select>' +
          '<div class="form-error" id="e-type"></div>' +
        '</div>' +

        '<div class="form-group">' +
          '<label class="form-label" for="f-unit">Единица измерения</label>' +
          '<input class="form-input" id="f-unit" name="unit" type="text" maxlength="10" ' +
            'autocomplete="off" placeholder="м³" value="' + esc(curUnit) + '"' +
            (curType !== 'other' ? ' readonly aria-readonly="true" style="background:var(--color-surface-secondary, #f3f4f6);"' : '') + '>' +
          '<div class="form-hint" id="h-unit" style="font-size:12px;color:var(--color-text-secondary);margin-top:4px;">' +
            (curType !== 'other' ? 'Для выбранного типа единица измерения задаётся автоматически.' : 'Можно указать свою единицу измерения.') +
          '</div>' +
          '<div class="form-error" id="e-unit"></div>' +
        '</div>' +

        '<div class="form-group">' +
          '<label class="form-label" for="f-initial">Начальное показание</label>' +
          '<input class="form-input" id="f-initial" name="initial" type="text" inputmode="decimal" ' +
            'autocomplete="off" placeholder="0" value="' + esc(curInitial) + '" maxlength="12">' +
          '<div class="form-error" id="e-initial"></div>' +
        '</div>' +

        '<div class="form-error" id="e-save" role="alert"></div>' +

        '<div class="flex gap-3 mt-4">' +
          '<button type="button" class="btn btn--secondary" style="flex: 1;" data-action="cancel">Отмена</button>' +
          '<button type="submit" class="btn btn--primary" style="flex: 1;">Сохранить</button>' +
        '</div>' +
      '</form>';
  }

  /** Открывает форму добавления счётчика */
  function openAddMeterForm() {
    openModal(meterFormHtml(null), function (card, close) {
      bindMeterForm(card, close, null);
    }, { closeOnBackdrop: false });
  }

  /** 7733771: редактирование счётчика, в т.ч. начального показания */
  function openEditMeterForm(meterId) {
    var meter = findMeter(meterId);
    if (!meter) { return; }
    openModal(meterFormHtml(meter), function (card, close) {
      bindMeterForm(card, close, meter.id);
    }, { closeOnBackdrop: false });
  }

  /**
   * Привязывает обработчики формы счётчика.
   * @param {HTMLElement} card
   * @param {function(): void} close
   */
  function bindMeterForm(card, close, meterId) {
    var typeSelect = card.querySelector('#f-type');
    var unitInput = card.querySelector('#f-unit');
    var hint = card.querySelector('#h-unit');

    // 7733802: для типов, кроме «Другое», единица задаётся автоматически
    // и не стирается — пользователю не нужно заново набирать «м³».
    function syncUnitByType() {
      if (typeSelect.value === 'other') {
        unitInput.removeAttribute('readonly');
        unitInput.style.background = '';
        if (unitInput.dataset.touched !== '1') { unitInput.value = ''; }
        if (hint) { hint.textContent = 'Можно указать свою единицу измерения.'; }
      } else {
        unitInput.setAttribute('readonly', 'readonly');
        unitInput.style.background = 'var(--color-surface-secondary, #f3f4f6)';
        unitInput.value = getTypeUnit(typeSelect.value);
        unitInput.dataset.touched = '0';
        if (hint) { hint.textContent = 'Для выбранного типа единица измерения задаётся автоматически.'; }
      }
      unitInput.classList.remove('is-invalid');
      card.querySelector('#e-unit').textContent = '';
    }
    syncUnitByType();

    typeSelect.addEventListener('change', syncUnitByType);
    unitInput.addEventListener('input', function () {
      if (unitInput.hasAttribute('readonly')) { return; }
      unitInput.dataset.touched = '1';
      unitInput.classList.remove('is-invalid');
      card.querySelector('#e-unit').textContent = '';
    });

    ['name', 'initial'].forEach(function (name) {
      var input = card.querySelector('[name="' + name + '"]');
      input.addEventListener('input', function () {
        input.classList.remove('is-invalid');
        card.querySelector('#e-' + name).textContent = '';
      });
    });

    card.querySelector('[data-action="cancel"]').addEventListener('click', close);

    card.querySelector('#meter-form').addEventListener('submit', function (e) {
      e.preventDefault();
      saveMeter(card, close, meterId);
    });

    setTimeout(function () {
      // 7733363: автофокус не должен прокручивать форму/системный скролл.
      var nameInput = card.querySelector('#f-name');
      if (!nameInput) { return; }
      try { nameInput.focus({ preventScroll: true }); } catch (err) { nameInput.focus(); }
    }, 260);
  }

  /**
   * Валидирует форму счётчика.
   * @param {HTMLElement} card
   * @returns {Object|null}
   */
  function readMeterForm(card) {
    var ok = true;

    function fail(name, message) {
      var input = card.querySelector('[name="' + name + '"]');
      if (input) { input.classList.add('is-invalid'); }
      card.querySelector('#e-' + name).textContent = message;
      ok = false;
    }

    var name = card.querySelector('[name="name"]').value.trim();
    var type = card.querySelector('[name="type"]').value;
    var unit = card.querySelector('[name="unit"]').value.trim();
    var rawInitial = card.querySelector('[name="initial"]').value.trim();

    if (!name) {
      fail('name', 'Укажите название счётчика');
    } else if (name.length > 100) {
      fail('name', 'Не длиннее 100 символов');
    }

    if (!typeConfig(type)) { fail('type', 'Выберите тип счётчика'); }

    // Начальное показание: optional, default 0, >= 0, ≤ 1 знака
    var initial = 0;
    if (rawInitial !== '') {
      var parsed = parseDecimal(rawInitial);
      if (parsed === null) {
        fail('initial', 'Число, не больше одного знака после запятой');
      } else if (parsed < 0) {
        fail('initial', 'Начальное показание не может быть отрицательным');
      } else if (parsed > MAX_READING) {
        fail('initial', 'Слишком большое показание — не более 999 999 999');
      } else {
        initial = parsed;
      }
    }

    if (unit.length > 10) {
      fail('unit', 'Не длиннее 10 символов');
    } else if (type !== 'other' && !isValidUnitForType(type, unit)) {
      // Баг 7732857: единица измерения должна соответствовать типу счётчика.
      var expected = getTypeUnit(type);
      fail('unit', 'Для этого типа счётчика укажите «' + expected + '»');
    }

    if (!ok) { return null; }

    return {
      name: name,
      type: type,
      unit: unit,
      initialValue: initial
    };
  }

  /**
   * Сохраняет новый счётчик в БД.
   * @param {HTMLElement} card
   * @param {function(): void} close
   */
  function saveMeter(card, close, meterId) {
    var data = readMeterForm(card);
    if (!data) { return; }

    if (window.Family && window.Family.stampScope) {
      window.Family.stampScope(data, STORE_METERS, false);
    }

    if (window.Properties && window.Properties.stamp) {
      window.Properties.stamp(data);
    }

    var op;
    if (meterId !== undefined && meterId !== null) {
      var existing = findMeter(meterId);
      if (!existing) {
        card.querySelector('#e-save').textContent = 'Счётчик не найден';
        return;
      }
      // не затираем привязку к объекту/семье и createdAt
      var patch = {
        name: data.name,
        type: data.type,
        unit: data.unit,
        initialValue: data.initialValue
      };
      op = DB.update(STORE_METERS, meterId, patch);
    } else {
      op = DB.add(STORE_METERS, data);
    }

    op.then(function () {
      close();
      return loadData();
    }).then(function () {
      paint();
    }).catch(function (err) {
      console.error('[Meters] Ошибка сохранения счётчика:', err);
      card.querySelector('#e-save').textContent = 'Не удалось сохранить: ' + err.message;
    });
  }

  /* ================================================================
     8. ФОРМА ПОКАЗАНИЯ
     ================================================================ */

  /**
   * Разметка формы добавления показания.
   * @param {Object} meter
   * @param {number|null} prevValue — значение для отсчёта расхода
   * @param {boolean} isInitial — prevValue это начальное показание?
   * @param {number|null} avg — средний расход или null
   * @param {string} unit
   * @returns {string}
   */
  function readingFormHtml(meter, prevValue, isInitial, avg, unit) {
    var flatRate = isFlatRateMeter(meter);
    var prevDisplay = prevValue !== null ? formatReading(prevValue, unit) : '—';
    var prevLabel = prevValue !== null
      ? (flatRate
          ? 'Проживает: <strong>' + prevDisplay + '</strong>'
          : (isInitial ? 'Начальное: <strong>' + prevDisplay + '</strong>' : 'Последнее: <strong>' + prevDisplay + '</strong>'))
      : 'Показаний ещё нет';
    var avgDisplay = avg !== null ? formatReading(Math.round(avg * 10) / 10, unit) : '—';
    var avgLabel = flatRate ? 'В месяц' : 'Средний расход';
    var valueLabel = flatRate ? 'Количество проживающих' : 'Текущее показание';
    var placeholder = flatRate
      ? String(prevValue !== null ? prevValue : 4)
      : (prevValue !== null ? formatReading(prevValue + 5, '') : '105');

    return '' +
      '<h2 class="modal-content__title">Новое показание</h2>' +
      '<p class="modal-content__text mb-4">' + esc(meter.name) + ' · ' + esc(getTypeLabel(meter.type)) + '</p>' +

      '<div class="reading-context mb-4">' +
        '<span>' + prevLabel + '</span>' +
        '<span>' + avgLabel + ': <strong>' + avgDisplay + '</strong></span>' +
      '</div>' +
      (flatRate
        ? '<p class="modal-content__text mb-4">Плата за эту услугу считается по количеству проживающих — повторно вводить то же значение каждый месяц не нужно.</p>'
        : '') +

      '<form id="reading-form" novalidate>' +
        '<div class="form-group">' +
          '<label class="form-label" for="f-value">' + valueLabel + (unit ? ' (' + esc(unit) + ')' : '') + '</label>' +
          '<input class="form-input" id="f-value" name="value" type="text" inputmode="decimal" ' +
            'autocomplete="off" maxlength="12" placeholder="Например: ' + placeholder + '" ' +
            'aria-describedby="e-value">' +
          '<div class="form-error" id="e-value"></div>' +
        '</div>' +

        '<div class="form-group">' +
          '<label class="form-label" for="f-rdate">Дата показания</label>' +
          '<input class="form-input" id="f-rdate" name="date" type="date" value="' + todayISO() + '">' +
          '<div class="form-error" id="e-date"></div>' +
        '</div>' +

        '<div class="form-group">' +
          '<label for="f-submitted" style="display:flex;align-items:flex-start;gap:10px;cursor:pointer;font-size:13px;line-height:1.35;">' +
            '<input type="checkbox" id="f-submitted" name="submitted" style="width:18px;height:18px;margin-top:1px;flex:0 0 auto;">' +
            '<span>Показания уже переданы в УК</span>' +
          '</label>' +
        '</div>' +

        '<div class="form-error" id="e-preview" role="status" style="min-height: 1.5rem;"></div>' +
        '<div class="form-error" id="e-save" role="alert"></div>' +

        '<div class="flex gap-3 mt-4">' +
          '<button type="button" class="btn btn--secondary" style="flex: 1;" data-action="cancel">Отмена</button>' +
          '<button type="submit" class="btn btn--primary" style="flex: 1;">Сохранить</button>' +
        '</div>' +
      '</form>';
  }

  /**
   * Открывает форму добавления показания.
   * @param {number} meterId
   */
  function openAddReadingForm(meterId) {
    var meter = findMeter(meterId);
    if (!meter) {
      console.warn('[Meters] Счётчик не найден:', meterId);
      return;
    }

    var readings = readingsOf(meterId);
    var prev = previousValue(meter, readings);
    var avg = avgConsumption(readings, meter.initialValue, meter);
    var unit = unitFor(meter);

    openModal(readingFormHtml(meter, prev.value, prev.isInitial, avg, unit), function (card, close) {
      var valueInput = card.querySelector('#f-value');
      var dateInput = card.querySelector('[name="date"]');
      var previewBox = card.querySelector('#e-preview');

      function updatePreview() {
        previewBox.textContent = '';
        previewBox.className = 'form-error';

        var value = parseDecimal(valueInput.value);
        if (value === null) { return; }
        if (isFlatRateMeter(meter)) {
          var flatCostPreview = (window.ValuePack && window.ValuePack.calcConsumptionRub)
            ? Number(window.ValuePack.calcConsumptionRub(meter, value)).toFixed(2).replace('.', ',')
            : '';
          previewBox.textContent = 'Количество проживающих: ' + formatReading(value, unit) +
            (flatCostPreview ? '. Плата в месяц: ' + flatCostPreview + '\u00A0\u20BD' : '');
          previewBox.classList.add('success-text');
          return;
        }
        var dateValue = dateInput.value || todayISO();
        var orderErr = chronologyError(meter, readings, value, dateValue);
        if (orderErr) {
          previewBox.textContent = orderErr + ' Сохранить нельзя.';
          previewBox.classList.add('error-text');
          return;
        }

        var nb = readingNeighbors(meter, readings, dateValue);
        if (nb.prevValue === null) { return; }
        var cons = Math.round((value - nb.prevValue) * 10) / 10;

        if (isAnomalous(cons, readings, meter.initialValue, meter)) {
          previewBox.textContent = 'Расход ' + formatConsumption(cons, unit) +
            ' — аномально много (средний ' + formatReading(Math.round((avg || 0) * 10) / 10, unit) +
            '). Проверьте, верно ли переписано.';
          previewBox.classList.add('warning-text');
        } else {
          previewBox.textContent = 'Расход за период: ' + formatConsumption(cons, unit);
          previewBox.classList.add('success-text');
        }
      }

      // Живой расчёт расхода при вводе значения или смене даты
      valueInput.addEventListener('input', function () {
        valueInput.classList.remove('is-invalid');
        card.querySelector('#e-value').textContent = '';
        card.querySelector('#e-save').textContent = '';
        updatePreview();
      });
      dateInput.addEventListener('input', updatePreview);
      dateInput.addEventListener('change', updatePreview);

      ['value', 'date'].forEach(function (name) {
        var input = card.querySelector('[name="' + name + '"]');
        input.addEventListener('input', function () {
          input.classList.remove('is-invalid');
          card.querySelector('#e-' + name).textContent = '';
        });
      });

      card.querySelector('[data-action="cancel"]').addEventListener('click', close);

      card.querySelector('#reading-form').addEventListener('submit', function (e) {
        e.preventDefault();
        saveReading(meterId, card, close);
      });

      setTimeout(function () {
        valueInput.focus();
      }, 260);
    });
  }

  /**
   * Валидирует и сохраняет показание.
   * @param {number} meterId
   * @param {HTMLElement} card
   * @param {function(): void} close
   */
  function saveReading(meterId, card, close) {
    var meter = findMeter(meterId);
    if (!meter) { return; }

    var readings = readingsOf(meterId);
    var unit = unitFor(meter);
    var ok = true;

    function fail(name, message) {
      var input = card.querySelector('[name="' + name + '"]');
      if (input) { input.classList.add('is-invalid'); }
      card.querySelector('#e-' + name).textContent = message;
      ok = false;
    }

    var rawValue = card.querySelector('[name="value"]').value.trim();
    var date = card.querySelector('[name="date"]').value;

    var value = parseDecimal(rawValue);
    if (!rawValue) {
      fail('value', 'Введите текущее показание');
    } else if (value === null) {
      fail('value', 'Число, не больше одного знака после запятой');
    } else if (value < 0) {
      fail('value', 'Показание не может быть отрицательным');
    } else if (value > MAX_READING) {
      fail('value', 'Слишком большое показание — не более 999 999 999');
    }

    if (!date) {
      fail('date', 'Выберите дату показания');
    } else if (isNaN(new Date(date).getTime())) {
      fail('date', 'Некорректная дата');
    } else if (ok) {
      // КРИТИЧЕСКАЯ ВАЛИДАЦИЯ из ТЗ + проверка с учётом даты: нельзя
      // вписать в прошлое значение больше последующего (баг 7731856).
      var seqErr = chronologyError(meter, readings, value, date);
      if (seqErr) {
        if (!seqErr || seqErr.indexOf('последующего') === -1) {
          seqErr = seqErr + ' Если счётчик заменён — удалите старые показания или создайте новый счётчик.';
        }
        fail('value', seqErr);
      }
    }

    if (!ok) { return; }

    // Расход: от хронологически предыдущего показания (или начального).
    // Для услуги в «чел.» месячный расход — само количество проживающих.
    var nbFinal = readingNeighbors(meter, readings, date);
    var consumption = isFlatRateMeter(meter)
      ? value
      : (nbFinal.prevValue !== null
        ? Math.round((value - nbFinal.prevValue) * 10) / 10
        : 0);

    var submittedBox = card.querySelector('#f-submitted');
    var readingData = {
      meterId: meterId,
      value: value,          // number (integer или 1 знак после запятой)
      date: date,            // YYYY-MM-DD, ISO
      consumption: consumption,
      submitted: Boolean(submittedBox && submittedBox.checked)
    };
    if (window.Family && window.Family.stampScope) {
      window.Family.stampScope(readingData, STORE_READINGS, false);
    }

    DB.add(STORE_READINGS, readingData).then(function () {
      close();
      return loadData();
    }).then(function () {
      paint();
    }).catch(function (err) {
      console.error('[Meters] Ошибка сохранения показания:', err);
      card.querySelector('#e-save').textContent = 'Не удалось сохранить: ' + err.message;
    });
  }

  /* ================================================================
     9. ИСТОРИЯ ПОКАЗАНИЙ
     ================================================================ */

  /**
   * Разметка таблицы истории.
   * @param {Object} meter
   * @param {Array<Object>} readingsDesc
   * @returns {string}
   */
  function historyHtml(meter, readingsDesc) {
    var unit = unitFor(meter);

    var rows = readingsDesc.map(function (r, idx) {
      // Расход: значение минус следующее по старости показание,
      // для самого старого — минус начальное показание счётчика.
      // 7734375: для услуги в «чел.» расход — количество проживающих.
      var older = idx + 1 < readingsDesc.length ? readingsDesc[idx + 1].value : meter.initialValue;
      var hasBase = typeof older === 'number';
      var cons = isFlatRateMeter(meter)
        ? r.value
        : (hasBase ? Math.round((r.value - older) * 10) / 10 : null);

      var consHtml;
      if (cons === null) {
        consHtml = '—';
      } else if (isAnomalous(cons, readingsDesc.slice(idx), meter.initialValue, meter)) {
        consHtml = '<span class="consumption-badge consumption-badge--warn">' + formatConsumption(cons, unit) + '</span>';
      } else {
        consHtml = '<span class="consumption-badge consumption-badge--ok">' + formatConsumption(cons, unit) + '</span>';
      }

      return '<tr>' +
        '<td class="reading-history__date">' + formatDate(r.date) + '</td>' +
        '<td class="reading-history__value">' + formatReading(r.value, unit) + '</td>' +
        '<td>' + consHtml + '</td>' +
        '<td><button type="button" class="icon-btn" data-action="del-reading" data-id="' + r.id + '" ' +
          'aria-label="Удалить показание от ' + formatDate(r.date) + '">' + ICON_TRASH + '</button></td>' +
      '</tr>';
    }).join('');

    var table = readingsDesc.length === 0
      ? '<p class="text-secondary text-center" style="padding: var(--space-6);">Показаний ещё нет.</p>'
      : '<div class="reading-history__scroll"><table class="reading-history">' +
          '<thead><tr><th>Дата</th><th>Показание</th><th>Расход</th><th></th></tr></thead>' +
          '<tbody>' + rows + '</tbody>' +
        '</table></div>';

    return '' +
      '<div class="history-header">' +
        '<button type="button" class="icon-btn" data-action="back" aria-label="Назад к списку счётчиков">' + ICON_BACK + '</button>' +
        '<div style="min-width: 0;">' +
          '<h2 class="modal-content__title" style="margin-bottom: 0;">История показаний</h2>' +
          '<p class="modal-content__text">' + esc(meter.name) + ' · ' + readingsDesc.length + ' ' + plural(readingsDesc.length, 'запись', 'записи', 'записей') + '</p>' +
        '</div>' +
      '</div>' +
      '<div class="form-error" id="e-delete" role="alert"></div>' +
      table;
  }

  /**
   * Открывает модалку истории показаний счётчика.
   * @param {number} meterId
   */
  function showHistory(meterId) {
    var meter = findMeter(meterId);
    if (!meter) { return; }

    openModal(historyHtml(meter, readingsOf(meterId)), function (card, close) {
      card.addEventListener('click', function (e) {
        var back = e.target.closest('[data-action="back"]');
        if (back) {
          close();
          return;
        }

        var del = e.target.closest('[data-action="del-reading"]');
        if (del) {
          // Удаление отдельного показания — только с подтверждением
          confirmDeleteReading(meterId, Number(del.getAttribute('data-id')), function () {
            card.innerHTML = historyHtml(meter, readingsOf(meterId));
            paint();
          });
        }
      });
    });
  }

  /**
   * Удаляет показание и пересчитывает сохранённый расход у соседа,
   * который считался от удалённого значения.
   * @param {number} meterId
   * @param {number} readingId
   * @returns {Promise}
   */
  function deleteReadingAndFixChain(meterId, readingId) {
    var readingsDesc = readingsOf(meterId);
    var index = -1;
    for (var i = 0; i < readingsDesc.length; i++) {
      if (readingsDesc[i].id === readingId) { index = i; break; }
    }
    if (index === -1) { return Promise.reject(new Error('Показание не найдено.')); }

    // Более новое показание, чей расход считался от удаляемого
    var affected = index > 0 ? readingsDesc[index - 1] : null;
    var newBase = index + 1 < readingsDesc.length ? readingsDesc[index + 1].value : meter0initial(meterId);

    return DB.delete(STORE_READINGS, readingId).then(function () {
      if (affected && typeof newBase === 'number') {
        var cons = Math.round((affected.value - newBase) * 10) / 10;
        return DB.update(STORE_READINGS, affected.id, { consumption: cons });
      }
    }).then(loadData);
  }

  /** Начальное показание счётчика по id (для пересчёта цепочки) */
  function meter0initial(meterId) {
    var m = findMeter(meterId);
    return m && typeof m.initialValue === 'number' ? m.initialValue : null;
  }

  /**
   * Диалог подтверждения удаления одного показания.
   * @param {number} meterId
   * @param {number} readingId
   * @param {function(): void} onDeleted — после успешного удаления и обновления кэша
   */
  function confirmDeleteReading(meterId, readingId, onDeleted) {
    var reading = null;
    for (var i = 0; i < allReadings.length; i++) {
      if (allReadings[i].id === readingId) { reading = allReadings[i]; break; }
    }
    if (!reading) { return; }

    var meter = findMeter(meterId);
    var unit = unitFor(meter || {});

    var html = '' +
      '<h2 class="modal-content__title">Удалить показание?</h2>' +
      '<p class="modal-content__text">Показание ' + formatReading(reading.value, unit) +
        ' от ' + formatDate(reading.date) + ' будет удалено. Это действие нельзя отменить.</p>' +
      '<div class="form-error" id="e-delete" role="alert"></div>' +
      '<div class="flex gap-3 mt-4">' +
        '<button type="button" class="btn btn--secondary" style="flex: 1;" data-action="cancel">Отмена</button>' +
        '<button type="button" class="btn btn--danger" style="flex: 1;" data-action="confirm">Удалить</button>' +
      '</div>';

    openModal(html, function (card, close) {
      card.querySelector('[data-action="cancel"]').addEventListener('click', close);

      card.querySelector('[data-action="confirm"]').addEventListener('click', function () {
        var btn = this;
        btn.disabled = true;

        deleteReadingAndFixChain(meterId, readingId).then(function () {
          close();
          if (onDeleted) { onDeleted(); }
        }).catch(function (err) {
          btn.disabled = false;
          console.error('[Meters] Ошибка удаления показания:', err);
          card.querySelector('#e-delete').textContent = 'Не удалось удалить: ' + err.message;
        });
      });
    });
  }

  /* ================================================================
     10. УДАЛЕНИЕ С ЧИСТКОЙ ПОКАЗАНИЙ
     ================================================================ */

  /**
   * Удаляет показания счётчика (каскадно, через цикл DB.delete).
   * @param {number} meterId
   * @returns {Promise}
   */
  function deleteReadingsOf(meterId) {
    var ids = allReadings
      .filter(function (r) { return r.meterId === meterId; })
      .map(function (r) { return r.id; });

    // Последовательно, чтобы не держать много открытых транзакций
    return ids.reduce(function (chain, id) {
      return chain.then(function () { return DB.delete(STORE_READINGS, id); });
    }, Promise.resolve());
  }

  /**
   * Диалог удаления счётчика с подтверждением.
   * @param {number} meterId
   */
  function removeMeter(meterId) {
    var meter = findMeter(meterId);
    if (!meter) { return; }

    var readingsCount = readingsOf(meterId).length;
    var countNote = readingsCount > 0
      ? ' Вместе с ним будут удалены все ' + readingsCount + ' показаний(я).'
      : ' Показаний у этого счётчика нет.';

    var html = '' +
      '<h2 class="modal-content__title">Удалить счётчик?</h2>' +
      '<p class="modal-content__text">Счётчик «' + esc(meter.name) + '» будет удалён без возможности восстановления.' +
        countNote + '</p>' +
      '<div class="form-error" id="e-delete" role="alert"></div>' +
      '<div class="flex gap-3 mt-4">' +
        '<button type="button" class="btn btn--secondary" style="flex: 1;" data-action="cancel">Отмена</button>' +
        '<button type="button" class="btn btn--danger" style="flex: 1;" data-action="confirm">Удалить</button>' +
      '</div>';

    openModal(html, function (card, close) {
      card.querySelector('[data-action="cancel"]').addEventListener('click', close);

      card.querySelector('[data-action="confirm"]').addEventListener('click', function () {
        var btn = this;
        btn.disabled = true;

        deleteReadingsOf(meterId).then(function () {
          return DB.delete(STORE_METERS, meterId);
        }).then(function () {
          close();
          return loadData();
        }).then(function () {
          paint();
        }).catch(function (err) {
          btn.disabled = false;
          console.error('[Meters] Ошибка удаления счётчика:', err);
          card.querySelector('#e-delete').textContent = 'Не удалось удалить: ' + err.message;
        });
      });
    });
  }

  /* ================================================================
     11. ДЕЛЕГИРОВАНИЕ СОБЫТИЙ
     ================================================================ */

  /** Единый обработчик кликов по #app */
  function onAppClick(e) {
    if (window.App && window.App.getCurrentRoute && window.App.getCurrentRoute() !== 'meters') { return; }
    var meterFilterBtn = e.target.closest('[data-meter-filter]');
    if (meterFilterBtn) {
      activeTransferFilter = meterFilterBtn.getAttribute('data-meter-filter') || 'all';
      paint();
      return;
    }
    var actionEl = e.target.closest('[data-action]');

    if (actionEl) {
      var action = actionEl.getAttribute('data-action');
      var id = actionEl.hasAttribute('data-id') ? Number(actionEl.getAttribute('data-id')) : null;

      switch (action) {
        case 'add-meter':
          openAddMeterForm();
          return;
        case 'add-reading':
          openAddReadingForm(id);
          return;
        case 'edit-meter':
          openEditMeterForm(id);
          return;
        case 'history':
          showHistory(id);
          return;
        case 'delete-meter':
          removeMeter(id);
          return;
        case 'tariffs':
          if (window.ValuePack && window.ValuePack.openTariffsModal) {
            window.ValuePack.openTariffsModal(function () { paint(); });
          }
          return;
        case 'share-readings':
          if (window.ValuePack && window.ValuePack.shareReadings) {
            var visible = meters.filter(function (m) {
              return !(window.FamilyUI && window.FamilyUI.isHidden(m));
            });
            window.ValuePack.shareReadings(visible, allReadings);
          }
          return;
        case 'retry':
          loading = false;
          render();
          return;
      }
      return;
    }

    // Клик по карточке мимо кнопок — быстрое добавление показания
    var card = e.target.closest('.meter-card');
    if (card) {
      openAddReadingForm(Number(card.getAttribute('data-id')));
    }
  }

  /** Enter/Space на карточке — форма показания */
  function onAppKeydown(e) {
    if (e.key !== 'Enter' && e.key !== ' ') { return; }
    if (!e.target.closest) { return; }

    var card = e.target.closest('.meter-card');
    if (!card || card.contains(e.target.closest('button'))) { return; }

    e.preventDefault();
    openAddReadingForm(Number(card.getAttribute('data-id')));
  }

  /* ================================================================
     12. ИНИЦИАЛИЗАЦИЯ И ПУБЛИЧНЫЙ API
     ================================================================ */

  /** Привязывает делегаты к #app. Повторные вызовы игнорируются. */
  function init() {
    if (listenersBound) { return; }

    var el = appEl();
    if (!el) { return; }

    el.addEventListener('click', onAppClick);
    el.addEventListener('keydown', onAppKeydown);

    listenersBound = true;
    console.info('[Meters] Делегаты событий привязаны.');
  }

  window.Meters = {
    init: init,
    render: render,
    invalidate: invalidate,
    openAddMeterForm: openAddMeterForm,
    openAddReadingForm: openAddReadingForm,

    /**
     * Есть ли счётчик в рабочем кэше модуля. Нужно быстрым действиям:
     * openAddReadingForm() принимает только meterId и молча выходит, если
     * кэш ещё не загружен (после navigate()), а проверять готовность
     * по-другому снаружи нельзя.
     * @param {number} id
     * @returns {boolean}
     */
    hasMeter: function (id) {
      return Boolean(findMeter(id));
    },

    showHistory: showHistory,
    saveMeter: saveMeter,
    saveReading: saveReading,
    deleteMeter: removeMeter,

    /**
     * Удаление показания с подтверждением.
     * @param {number} readingId
     */
    deleteReading: function (readingId) {
      var reading = null;
      for (var i = 0; i < allReadings.length; i++) {
        if (allReadings[i].id === readingId) { reading = allReadings[i]; break; }
      }
      if (!reading) { return; }

      var meter = findMeter(reading.meterId);
      var html = '' +
        '<h2 class="modal-content__title">Удалить показание?</h2>' +
        '<p class="modal-content__text">Показание ' + formatReading(reading.value, unitFor(meter || {})) +
          ' от ' + formatDate(reading.date) + ' будет удалено.</p>' +
        '<div class="flex gap-3 mt-4">' +
          '<button type="button" class="btn btn--secondary" style="flex: 1;" data-action="cancel">Отмена</button>' +
          '<button type="button" class="btn btn--danger" style="flex: 1;" data-action="confirm">Удалить</button>' +
        '</div>';

      openModal(html, function (card, close) {
        card.querySelector('[data-action="cancel"]').addEventListener('click', close);
        card.querySelector('[data-action="confirm"]').addEventListener('click', function () {
          DB.delete(STORE_READINGS, readingId).then(function () {
            close();
            return loadData();
          }).then(function () {
            paint();
          }).catch(function (err) {
            console.error('[Meters] Ошибка удаления показания:', err);
          });
        });
      });
    },

    /**
     * История показаний счётчика (Promise, desc по дате).
     * @param {number} meterId
     * @returns {Promise<Array<Object>>}
     */
    getHistory: function (meterId) {
      return DB.getByIndex(STORE_READINGS, 'meterId', meterId).then(function (rows) {
        return (rows || []).sort(function (a, b) { return String(b.date).localeCompare(String(a.date)); });
      });
    },

    /** Утилиты форматирования */
    formatReading: formatReading,
    formatConsumption: formatConsumption,
    getTypeColor: getTypeColor,
    getTypeUnit: getTypeUnit,
    isFlatRateMeter: isFlatRateMeter,
    METER_TYPES: METER_TYPES
  };

  console.info('[Meters] Модуль загружен. API: window.Meters');
})();
