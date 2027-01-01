/**
 * МОЙ ПОРЯДОК — Умный радар инсайтов и интеллектуальное добавление (PRO)
 *
 * 1. Smart Radar (Финансовый радар инсайтов):
 *    • Анализ аномалий (перерасход по ЖКУ относительно среднего)
 *    • Прогноз плановых расходов недели
 *    • Предупреждение о дедлайнах счётчиков
 *
 * 2. Quick Add Magic (Интеллектуальный ввод одной строкой):
 *    • Распознавание естественного текста («Свет 340», «Интернет 650 до 25», «Купить фильтр»)
 *    • Автоматическое создание показаний, платежей и дел
 *
 * Экспортирует window.SmartRadar
 */

(function () {
  'use strict';

  function isPro() {
    return Boolean(window.ProManager && window.ProManager.isPro && window.ProManager.isPro());
  }

  /* ================================================================
     1. SMART NLP PARSER
     ================================================================ */

  /**
   * Разбирает строку на тип записи и поля.
   * @param {string} text
   * @returns {{type: 'meter'|'payment'|'task', data: Object, previewText: string}|null}
   */
  /** Локальная дата YYYY-MM-DD (без UTC-сдвига, баг 7731881) */
  function localIsoDate(date) {
    var d = date || new Date();
    return d.getFullYear() + '-' +
      String(d.getMonth() + 1).padStart(2, '0') + '-' +
      String(d.getDate()).padStart(2, '0');
  }

  /** Русские месяца (родительный и именительный падеж) → номер 1..12 */
  var RU_MONTHS = {
    'января': 1, 'январь': 1,
    'февраля': 2, 'февраль': 2,
    'марта': 3, 'март': 3,
    'апреля': 4, 'апрель': 4,
    'мая': 5, 'май': 5,
    'июня': 6, 'июнь': 6,
    'июля': 7, 'июль': 7,
    'августа': 8, 'август': 8,
    'сентября': 9, 'сентябрь': 9,
    'октября': 10, 'октябрь': 10,
    'ноября': 11, 'ноябрь': 11,
    'декабря': 12, 'декабрь': 12
  };

  /** Базовые числительные дня (порядковые в родительном/винительном и количественные) */
  var RU_DAY_UNITS = {
    'первого': 1, 'первое': 1, 'первый': 1, 'одного': 1, 'один': 1,
    'второго': 2, 'второе': 2, 'второй': 2, 'два': 2, 'две': 2,
    'третьего': 3, 'третье': 3, 'третий': 3, 'три': 3,
    'четвертого': 4, 'четвёртого': 4, 'четвертое': 4, 'четвёртое': 4, 'четвертый': 4, 'четвёртый': 4, 'четыре': 4,
    'пятого': 5, 'пятое': 5, 'пятый': 5, 'пять': 5,
    'шестого': 6, 'шестое': 6, 'шестой': 6, 'шесть': 6,
    'седьмого': 7, 'седьмое': 7, 'седьмой': 7, 'семь': 7,
    'восьмого': 8, 'восьмое': 8, 'восьмой': 8, 'восемь': 8,
    'девятого': 9, 'девятое': 9, 'девятый': 9, 'девять': 9,
    'десятого': 10, 'десятое': 10, 'десятый': 10, 'десять': 10,
    'одиннадцатого': 11, 'одиннадцатое': 11, 'одиннадцать': 11,
    'двенадцатого': 12, 'двенадцатое': 12, 'двенадцать': 12,
    'тринадцатого': 13, 'тринадцатое': 13, 'тринадцать': 13,
    'четырнадцатого': 14, 'четырнадцатое': 14, 'четырнадцать': 14,
    'пятнадцатого': 15, 'пятнадцатое': 15, 'пятнадцать': 15,
    'шестнадцатого': 16, 'шестнадцатое': 16, 'шестнадцать': 16,
    'семнадцатого': 17, 'семнадцатое': 17, 'семнадцать': 17,
    'восемнадцатого': 18, 'восемнадцатое': 18, 'восемнадцать': 18,
    'девятнадцатого': 19, 'девятнадцатое': 19, 'девятнадцать': 19,
    'двадцатого': 20, 'двадцатое': 20, 'двадцатый': 20, 'двадцать': 20,
    'тридцатого': 30, 'тридцатое': 30, 'тридцатый': 30, 'тридцать': 30
  };

  var RU_TENS = {
    'двадцать': 20,
    'тридцать': 30,
    'сорок': 40,
    'пятьдесят': 50,
    'шестьдесят': 60,
    'семьдесят': 70,
    'восемьдесят': 80,
    'девяносто': 90
  };

  /** Разбирает словесный день месяца: «пятнадцатого», «двадцать седьмого» */
  function parseRussianDay(phrase) {
    var words = String(phrase || '').toLowerCase().trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) { return null; }
    if (words.length === 1) {
      if (/^\d{1,2}$/.test(words[0])) {
        var n = Number(words[0]);
        return (n >= 1 && n <= 31) ? n : null;
      }
      return RU_DAY_UNITS[words[0]] || null;
    }
    if (words.length === 2 && RU_TENS[words[0]] && RU_DAY_UNITS[words[1]]) {
      var val = RU_TENS[words[0]] + RU_DAY_UNITS[words[1]];
      return (val >= 1 && val <= 31) ? val : null;
    }
    return null;
  }

  /** Разбирает словесный год: «две тысячи двадцать седьмого года», «2027» */
  function parseRussianYear(phrase) {
    var cleaned = String(phrase || '').toLowerCase()
      .replace(/[.,]/g, ' ')
      .replace(/\s+/g, ' ').trim();
    if (!cleaned) { return null; }
    // «года/год/г» убираем как отдельные токены (кириллица и \b в JS не дружат)
    var words = cleaned.split(' ').filter(function (w) {
      return w !== 'года' && w !== 'год' && w !== 'г';
    });
    if (words.length === 0) { return null; }
    if (words.length === 1 && /^\d{4}$/.test(words[0])) {
      var y = Number(words[0]);
      return (y >= 2000 && y <= 2100) ? y : null;
    }
    var hasThousand = words.some(function (w) { return w === 'тысячи' || w === 'тысяч' || w === 'тысяча'; });
    if (!hasThousand) { return null; }
    var rest = words.filter(function (w) {
      return w !== 'две' && w !== 'два' && w !== 'тысячи' && w !== 'тысяч' && w !== 'тысяча';
    });
    var year = 2000;
    if (rest.length === 0) { return 2000; }
    if (RU_TENS[rest[0]]) {
      year += RU_TENS[rest[0]];
      rest.shift();
    }
    if (rest.length === 1) {
      var unit = RU_DAY_UNITS[rest[0]];
      if (unit === undefined) { return null; }
      return year + unit;
    }
    if (rest.length === 0) { return year; }
    return null;
  }

  /** День в ближайшем будущем месяце (для «до 15» / «до пятнадцатого») */
  function nearestMonthDay(day, today) {
    if (!(day >= 1 && day <= 31)) { return null; }
    var base = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    for (var shift = 0; shift < 12; shift++) {
      var candidate = new Date(base.getFullYear(), base.getMonth() + shift, day);
      if (candidate.getDate() !== day) { continue; }
      if (candidate < base) { continue; }
      return localIsoDate(candidate);
    }
    return null;
  }

  /**
   * Разбирает словесную дату: «пятнадцатого», «пятнадцатого января»,
   * «пятнадцатого января две тысячи двадцать седьмого года».
   * @returns {?string} ISO-дата или null
   */
  function parseRussianDatePhrase(phrase, today) {
    var cleaned = String(phrase || '').toLowerCase()
      .replace(/[.,;:!?]/g, ' ')
      .replace(/\s+/g, ' ').trim();
    if (!cleaned) { return null; }
    var words = cleaned.split(' ');
    if (words[0] === 'даты' || words[0] === 'дату' || words[0] === 'числа') { words.shift(); }
    if (words.length === 0) { return null; }

    var monthIdx = -1;
    var month = 0;
    for (var i = 0; i < words.length; i++) {
      if (RU_MONTHS[words[i]]) { monthIdx = i; month = RU_MONTHS[words[i]]; break; }
    }

    if (monthIdx === -1) {
      if (words.length === 1) {
        var onlyDay = parseRussianDay(words[0]);
        return onlyDay ? nearestMonthDay(onlyDay, today) : null;
      }
      return null;
    }
    if (monthIdx === 0) { return null; }
    var day = parseRussianDay(words.slice(0, monthIdx).join(' '));
    if (!day) { return null; }
    var yearPart = words.slice(monthIdx + 1).join(' ');
    var base = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    if (yearPart) {
      var year = parseRussianYear(yearPart);
      if (!year) { return null; }
      var explicit = new Date(year, month - 1, day);
      if (explicit.getFullYear() !== year || explicit.getMonth() !== month - 1 || explicit.getDate() !== day) {
        return null;
      }
      return localIsoDate(explicit);
    }
    // Год не указан — ближайший будущий (текущий или следующий)
    for (var shiftYear = 0; shiftYear < 3; shiftYear++) {
      var yy = base.getFullYear() + shiftYear;
      var cand = new Date(yy, month - 1, day);
      if (cand.getMonth() !== month - 1 || cand.getDate() !== day) { continue; }
      if (cand < base) { continue; }
      return localIsoDate(cand);
    }
    return null;
  }

  /**
   * Разбор срока «до 25», «на 29.12.2026» с проверкой существования даты.
   * @returns {?string} null, если дата не существует (баг 7732032)
   */
  function parseQuickDate(token, today) {
    if (!token) { return localIsoDate(today); }
    var base = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    var full = /^(\d{1,2})[./](\d{1,2})(?:[./](\d{2,4}))?$/.exec(token);
    if (full) {
      var dd = Number(full[1]);
      var mm = Number(full[2]);
      var yy = full[3] ? Number(full[3]) : base.getFullYear();
      if (yy < 100) { yy += 2000; }
      if (mm < 1 || mm > 12 || dd < 1 || dd > 31) { return null; }
      var explicit = new Date(yy, mm - 1, dd);
      if (explicit.getFullYear() !== yy || explicit.getMonth() !== mm - 1 || explicit.getDate() !== dd) {
        return null;
      }
      return localIsoDate(explicit);
    }
    var day = parseInt(token, 10);
    if (!/^\d{1,2}$/.test(token) || !(day >= 1 && day <= 31)) { return null; }
    // Ищем ближайший месяц (текущий или следующий), где такое число существует
    // и дата не раньше сегодняшней (баг 7732032: «до 32» больше не проходит).
    return nearestMonthDay(day, today);
  }

  /**
   * 7735140: выделяет из фразы хвост срока «до/на …» (числом или словами).
   * Возвращает заголовок без срока, распознанную дату и признак ошибки даты.
   */
  function splitDuePhrase(raw, today) {
    var m = /\s+(?:до|на)\s+([\s\S]+)$/i.exec(raw);
    if (!m) { return { title: raw, date: null, rawDue: null, error: false }; }
    var before = raw.slice(0, m.index).trim();
    if (!before) { return { title: raw, date: null, rawDue: null, error: false }; }
    var phrase = m[1].trim();
    var normalized = phrase.toLowerCase()
      .replace(/[.,;:!?]+$/g, '')
      .replace(/\s+/g, ' ').trim();
    var stripped = normalized.replace(/^(?:даты|дату|числа)\s+/, '');
    var numeric = stripped.replace(/\s*(?:года|год|г\.?)$/, '').trim();

    if (/^\d{1,2}(?:[./]\d{1,2}(?:[./]\d{2,4})?)?$/.test(numeric)) {
      var iso = parseQuickDate(numeric, today);
      return { title: before, date: iso, rawDue: phrase, error: !iso };
    }

    if (/^[а-яё\s-]+$/i.test(stripped)) {
      var words = stripped.split(/\s+/).filter(Boolean);
      if (words.length <= 10) {
        var hasDateWord = words.some(function (w) {
          return Boolean(RU_MONTHS[w] || RU_DAY_UNITS[w] || RU_TENS[w]) ||
            /^\d{1,2}$/.test(w) || w === 'тысячи' || w === 'тысяч';
        });
        if (hasDateWord) {
          var isoRu = parseRussianDatePhrase(stripped, today);
          if (isoRu) { return { title: before, date: isoRu, rawDue: phrase, error: false }; }
          // Похоже на дату (есть месяц или день-числительное), но не разобралось
          var likelyDate = words.some(function (w) {
            return Boolean(RU_MONTHS[w] || RU_DAY_UNITS[w] || RU_TENS[w]) || /^\d{1,2}$/.test(w);
          });
          if (likelyDate) {
            return { title: before, date: null, rawDue: phrase, error: true };
          }
        }
      }
    }
    return { title: raw, date: null, rawDue: null, error: false };
  }

  function escHtml(value) {
    return String(value === null || value === undefined ? '' : value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function parseQuickInput(text) {
    if (!text || typeof text !== 'string') return null;
    var raw = text.trim();
    if (!raw) return null;

    var lower = raw.toLowerCase();
    var today = new Date();

    // Платёжные маркеры: валюта (в т.ч. «руб.» с точкой — 7733356), слово
    // действия или срок «до/на N». Они важнее счётчика: «Оплатить
    // электричество 340 ₽ до 5» — это платёж, а не показание (7733359).
    var hasCurrency = /₽|(?:^|[^а-яё])(?:руб(?:\.|лей|ля|ль)?|р\.?)(?=$|[^а-яё])/i.test(lower);
    var hasPaymentWord = /оплат|заплат|платеж|платёж|квитанц/i.test(lower);

    // 7735140: срок понимаем и числом, и словами («до пятнадцатого»,
    // «до пятнадцатого января две тысячи двадцать седьмого года»).
    var dueInfo = splitDuePhrase(raw, today);
    var dueToken = dueInfo.rawDue ? (dueInfo.date || 'invalid') : null;
    var paymentBody = dueInfo.title;

    // 1. Платёж: «Название 650 руб.», «Название 340 ₽», «Название 650 до 25»
    var payMatch = /^(.+?)\s+(\d+(?:\s*\d+)*(?:[.,]\d{1,2})?)\s*(₽|руб(?:\.|лей|ля|ль)?\.?|р\.?)?\s*$/i.exec(paymentBody);
    var payment = null;
    if (payMatch && !/^(купить|позвонить|сделать|убрать|помыть|починить|проверить|заменить)\b/i.test(payMatch[1].trim())) {
      var title = payMatch[1].trim();
      var amountNum = parseFloat(payMatch[2].replace(/\s/g, '').replace(',', '.'));
      if (amountNum > 0 && title.length >= 2) {
        payment = {
          title: title,
          amount: amountNum,
          currency: payMatch[3] || '',
          dateToken: dueInfo.date
        };
      }
    }

    var paymentIntent = hasCurrency || hasPaymentWord || Boolean(dueInfo.rawDue);

    // 2. Счётчики: слова-маркеры воды/света/газа + число показания.
    // Без платёжных маркеров («Свет 340» по-прежнему показание счётчика).
    var meterMatch = lower.match(/(горячая\s+вода|холодная\s+вода|вода(?:\s+(?:гор|хол)[а-я]*)?|свет|электроэнергия|электричество|газ|отопление)\s*[:=]?\s*(\d+[.,]?\d*)/i);
    if (meterMatch && !paymentIntent) {
      var meterKey = meterMatch[1].trim();
      var readingVal = parseFloat(meterMatch[2].replace(',', '.'));
      var meterType = 'electricity';
      var meterTitle = 'Электричество';

      if (/горяч|гор\b|вода\s*гор/i.test(meterKey)) {
        meterType = 'hot'; meterTitle = 'Горячая вода';
      } else if (/холодн|хол\b|вода\s*хол/i.test(meterKey)) {
        meterType = 'cold'; meterTitle = 'Холодная вода';
      } else if (/вода/i.test(meterKey)) {
        meterType = 'water'; meterTitle = 'Вода';
      } else if (/газ/i.test(meterKey)) {
        meterType = 'gas'; meterTitle = 'Газ';
      } else if (/отопление/i.test(meterKey)) {
        meterType = 'other'; meterTitle = 'Отопление';
      }

      return {
        type: 'meter',
        data: { type: meterType, title: meterTitle, value: readingVal, raw: raw },
        previewText: 'Счётчик «' + meterTitle + '»: внести показание ' + readingVal
      };
    }

    if (dueInfo.error) {
      return {
        type: 'error',
        previewText: 'Такой даты не существует. Укажите день от 1 до 31 или дату в формате ДД.ММ.ГГГГ.'
      };
    }

    if (payment) {
      var targetDate = payment.dateToken || localIsoDate(today);
      return {
        type: 'payment',
        data: {
          title: capitalize(payment.title),
          amount: Math.round(payment.amount * 100),
          date: targetDate,
          category: guessCategory(payment.title),
          status: 'pending'
        },
        previewText: 'Платёж «' + capitalize(payment.title) + '»: ' + payment.amount + ' ₽ (срок: ' + targetDate + ')'
      };
    }

    // 3. Дела / Задачи (всё остальное)
    var taskTitle = dueInfo.date ? dueInfo.title : raw;
    var taskData = {
      title: capitalize(taskTitle),
      priority: /срочно|важно|быстро/i.test(lower) ? 'high' : 'medium',
      completed: false
    };
    if (dueInfo.date) { taskData.dueDate = dueInfo.date; }
    return {
      type: 'task',
      data: taskData,
      previewText: 'Дело: «' + capitalize(taskTitle) + '»' +
        (dueInfo.date ? ' · срок: ' + dueInfo.date : '')
    };
  }

  function pluralRu(n, one, few, many) {
    var mod10 = n % 10;
    var mod100 = n % 100;
    if (mod10 === 1 && mod100 !== 11) { return one; }
    if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) { return few; }
    return many;
  }

  function capitalize(str) {
    if (!str) return '';
    return str.charAt(0).toUpperCase() + str.slice(1);
  }

  function guessCategory(title) {
    var t = title.toLowerCase();
    // Значения обязаны совпадать со списком категорий платежей (баг 7731876).
    if (/свет|вода|газ|отопление|электрич|электро|жку|жкх|квартплата|капремонт/i.test(t)) return 'Коммунальные';
    if (/телефон|мобильн|связь|сим/i.test(t)) return 'Мобильная связь';
    if (/интернет|тв|провайдер/i.test(t)) return 'Интернет';
    if (/кредит|ипотека|банк|займ/i.test(t)) return 'Кредиты';
    if (/подписка|музыка|кино/i.test(t)) return 'Подписки';
    if (/налог|госуслуги|штраф|личн/i.test(t)) return 'Личные';
    return 'Другое';
  }

  /** Совместимость типа счётчика из умной строки с METER_TYPES */
  function meterTypeMatches(meter, parsedType) {
    var mt = String(meter && meter.type || '');
    if (parsedType === 'water') {
      return mt === 'cold' || mt === 'hot' || mt === 'cold_water' || mt === 'hot_water' || mt === 'water';
    }
    if (parsedType === 'hot') {
      return mt === 'hot' || mt === 'hot_water';
    }
    if (parsedType === 'cold') {
      return mt === 'cold' || mt === 'cold_water';
    }
    return mt === parsedType;
  }

  function meterTypeForCreate(parsedType) {
    if (parsedType === 'hot' || parsedType === 'hot_water') { return 'hot'; }
    if (parsedType === 'cold' || parsedType === 'cold_water' || parsedType === 'water') { return 'cold'; }
    if (parsedType === 'gas') { return 'gas'; }
    if (parsedType === 'electricity') { return 'electricity'; }
    return 'other';
  }

  function latestMeterValue(meter, readings) {
    var own = readings.filter(function (r) { return r.meterId === meter.id; });
    own.sort(function (a, b) {
      var cmp = String(b.date || '').localeCompare(String(a.date || ''));
      return cmp !== 0 ? cmp : (Number(b.id) || 0) - (Number(a.id) || 0);
    });
    if (own.length > 0) { return Number(own[0].value); }
    return typeof meter.initialValue === 'number' ? meter.initialValue : null;
  }

  /**
   * Сохраняет разобранный объект в БД.
   */
  function executeQuickAdd(parsed) {
    if (!parsed || !window.DB) {
      return Promise.reject(new Error('Некорректные данные'));
    }

    if (parsed.type === 'meter') {
      return Promise.all([
        window.DB.getAll('meters'),
        window.DB.getAll('meter_readings')
      ]).then(function (res) {
        var meters = res[0] || [];
        var readings = res[1] || [];
        // Буга 7731904: ищем счётчик только среди объектов текущего пользователя,
        // чтобы показание не ушло в другой объект (квартиру с дачи).
        var scoped = (window.Properties && window.Properties.filter)
          ? window.Properties.filter(meters)
          : meters;

        var matches = scoped.filter(function (m) {
          if (meterTypeMatches(m, parsed.data.type)) { return true; }
          var nm = String(m.name || m.title || '').toLowerCase();
          var q = String(parsed.data.title || '').toLowerCase();
          return q && nm.indexOf(q) !== -1;
        });

        if (matches.length > 1) {
          // Буга 7731967: при неоднозначном выборе просим уточнить счётчик.
          return Promise.reject(new Error(
            'Найдено несколько подходящих счётчиков. Уточните название счётчика в умной строке.'));
        }

        var found = matches.length === 1 ? matches[0] : null;

        // Если счётчик не найден на активном объекте, не пишем показание в
        // чужой объект (баг 7731904): предлагаем создать счётчик здесь.
        var askCreate = Promise.resolve(true);
        if (!found && meters.length > 0) {
          var activeName = (window.Properties && window.Properties.getActive)
            ? (window.Properties.getActive().title || 'выбранном объекте')
            : 'выбранном объекте';
          var confirmMsg = scoped.length === 0
            ? 'На объекте «' + activeName + '» нет счётчиков. Создать счётчик «' + parsed.data.title + '» и внести показание?'
            : 'На объекте «' + activeName + '» нет счётчика «' + parsed.data.title + '». Создать его и внести показание?';
          var bridge = window.vkBridge;
          if (bridge && typeof bridge.send === 'function') {
            askCreate = bridge.send('VKWebAppShowConfirm', {
              title: 'Новый счётчик',
              message: confirmMsg
            }).then(function (res) {
              return !(res && res.result === false);
            }).catch(function () {
              return typeof window.confirm === 'function' ? window.confirm(confirmMsg) : false;
            });
          } else {
            askCreate = Promise.resolve(typeof window.confirm === 'function' ? window.confirm(confirmMsg) : false);
          }
        }

        return askCreate.then(function (allowed) {
          if (!allowed) {
            return Promise.reject(new Error('Показание не сохранено: счётчик не создан.'));
          }
          var createdPromise = found
            ? Promise.resolve(found.id)
            : window.DB.add('meters', (function () {
                var data = {
                  name: parsed.data.title,
                  type: meterTypeForCreate(parsed.data.type),
                  unit: parsed.data.type === 'electricity' ? 'кВт·ч' : 'м³',
                  initialValue: null
                };
                if (window.Family && window.Family.stampScope) {
                  window.Family.stampScope(data, 'meters', false);
                }
                if (window.Properties && window.Properties.stamp) {
                  window.Properties.stamp(data);
                }
                return data;
              })());

          return createdPromise.then(function (mRes) {
            var mid = (typeof mRes === 'object' && mRes !== null) ? mRes.id : mRes;
            var meterObj = found || { id: Number(mid), initialValue: null };
            var prevValue = latestMeterValue(meterObj, readings);
            // Буга 7731961: запрещаем показание меньше предыдущего (как в форме счётчика).
            if (prevValue !== null && !isNaN(prevValue) && parsed.data.value < prevValue) {
              return Promise.reject(new Error(
                'Показание ' + parsed.data.value + ' меньше предыдущего (' + prevValue +
                '). Сохранение отменено.'));
            }
            var readingData = {
              meterId: Number(mid),
              value: parsed.data.value,
              date: localIsoDate(new Date())
            };
            if (window.Family && window.Family.stampScope) {
              window.Family.stampScope(readingData, 'meter_readings', false);
            }
            return window.DB.add('meter_readings', readingData);
          });
        });
      });
    }

    if (parsed.type === 'payment') {
      var item = Object.assign({
        title: parsed.data.title || 'Платёж',
        amount: parsed.data.amount || 0,
        date: parsed.data.date || localIsoDate(new Date()),
        category: parsed.data.category || 'Другое',
        status: 'pending'
      }, parsed.data);
      delete item.id;
      if (window.VK && window.VK.firstName) {
        item.authorName = window.VK.firstName();
      }
      if (window.Properties && window.Properties.stamp) {
        window.Properties.stamp(item);
      }
      return window.DB.add('payments', item);
    }

    if (parsed.type === 'task') {
      var taskItem = Object.assign({
        title: parsed.data.title || 'Новое дело',
        priority: parsed.data.priority || 'medium',
        completed: false
      }, parsed.data);
      delete taskItem.id;
      if (window.VK && window.VK.firstName) {
        taskItem.authorName = window.VK.firstName();
      }
      if (window.Properties && window.Properties.stamp) {
        window.Properties.stamp(taskItem);
      }
      return window.DB.add('tasks', taskItem);
    }

    return Promise.reject(new Error('Неизвестный тип'));
  }

  /* ================================================================
     2. QUICK ADD UI BAR
     ================================================================ */

  function renderQuickAddBar() {
    return '' +
      '<div class="quick-add-box" data-quick-box="true">' +
        '<span class="quick-add-box__icon" aria-hidden="true">⚡</span>' +
        '<input type="text" class="quick-add-box__input" data-quick-input="true" ' +
          'placeholder="Свет 340" ' +
          'title="Например: «Свет 340», «Интернет 650 до 25» или дело" ' +
          'aria-label="Умная строка: свет 340, интернет 650 до 25 или дело">' +
        '<button type="button" class="quick-add-box__voice" data-voice-btn="true" aria-label="Голосовой ввод" title="Сказать голосом">🎙️</button>' +
        '<button type="button" class="quick-add-box__btn" data-quick-btn="true">Добавить</button>' +
      '</div>' +
      '<div class="quick-add-preview-wrap" data-quick-preview="true" style="display:none;"></div>';
  }

  var eventsBound = false;

  function bindQuickAddEvents() {
    if (eventsBound) return;
    eventsBound = true;

    // Глобальная делегация ввода для всех умных строк
    document.addEventListener('input', function (e) {
      var input = e.target;
      if (!input || !input.hasAttribute('data-quick-input')) return;

      var box = input.closest('[data-quick-box]');
      var previewWrap = box ? box.nextElementSibling : null;
      if (!previewWrap || !previewWrap.hasAttribute('data-quick-preview')) {
        previewWrap = document.querySelector('[data-quick-preview]');
      }

      var val = input.value.trim();
      if (!val) {
        if (previewWrap) {
          previewWrap.style.display = 'none';
          previewWrap.innerHTML = '';
        }
        return;
      }

      var parsed = parseQuickInput(val);
      if (parsed && previewWrap) {
        previewWrap.style.display = 'block';
        var isErr = parsed.type === 'error';
        previewWrap.innerHTML = '<div class="quick-add-preview"' + (isErr ? ' style="color:var(--color-error);"' : '') + '>' +
          '<span>' + (isErr ? '⚠️ ' : '✨ ') + escHtml(parsed.previewText) + '</span>' +
          (isErr ? '' : '<small style="color:var(--text-secondary);" title="Умная строка распознаёт платежи, показания счётчиков и дела из одной фразы. Все возможности приложения открыты бесплатно.">' +
            'Умный ввод: платёж, показание или дело' + '</small>') +
          '</div>';
      }
    }, true);

    // Обработка кнопки «Добавить»
    document.addEventListener('click', function (e) {
      var btn = e.target.closest('[data-quick-btn]');
      if (!btn) return;

      var box = btn.closest('[data-quick-box]');
      if (!box) return;

      var input = box.querySelector('[data-quick-input]');
      if (!input) return;

      var val = input.value.trim();
      if (!val) {
        // Если поле пустое — в разделе дел открываем форму добавления, либо фокусируем поле
        var isTasks = window.App && window.App.getCurrentRoute && window.App.getCurrentRoute() === 'tasks';
        if (isTasks && window.Tasks && window.Tasks.openAddForm) {
          window.Tasks.openAddForm();
        } else {
          input.focus();
          if (window.VK && window.VK.notify) {
            window.VK.notify('Напишите текст дела, счёта или показания', 'info');
          }
        }
        return;
      }

      var parsed = parseQuickInput(val);
      if (!parsed) return;
      if (parsed.type === 'error') {
        var errMsg = parsed.previewText || 'Проверьте введённые данные';
        if (window.VK && window.VK.notify) { window.VK.notify(errMsg, 'error', 4000); }
        else { alert(errMsg); }
        return;
      }

      btn.disabled = true;

      executeQuickAdd(parsed).then(function (created) {
        input.value = '';
        btn.disabled = false;
        var createdId = (created && typeof created === 'object')
          ? (created.id !== undefined ? created.id : null)
          : created;

        var previewWrap = box.nextElementSibling;
        if (previewWrap && previewWrap.hasAttribute('data-quick-preview')) {
          previewWrap.style.display = 'none';
          previewWrap.innerHTML = '';
        }

        try {
          if (window.VK && window.VK.taptic) {
            window.VK.taptic('notification', 'success');
          }
          if (window.MicroFX && window.MicroFX.burst) {
            window.MicroFX.burst(btn);
          }
        } catch (err) {}

        // 7733743: обновляем только текущий раздел — иначе добавление
        // платежа из умной строки на «Главной» открывало «Мои дела».
        var route = (window.App && window.App.getCurrentRoute) ? window.App.getCurrentRoute() : '';
        if (parsed.type === 'task' && createdId && window.Tasks && window.Tasks.highlightTask) {
          window.Tasks.highlightTask(createdId);
          // 7735141: созданное из умной строки дело показываем в разделе «Дела»
          // с прокруткой и подсветкой, чтобы было видно, куда оно добавилось.
          if (route !== 'tasks' && window.App && typeof window.App.navigate === 'function') {
            if (window.Tasks.invalidate) { window.Tasks.invalidate(); }
            window.App.navigate('tasks');
            if (window.VK && window.VK.notify) {
              window.VK.notify('✨ Дело создано', 'success');
            }
            return;
          }
        }
        if (route === 'tasks' && window.Tasks && window.Tasks.invalidate && window.Tasks.render) {
          window.Tasks.invalidate();
          window.Tasks.render();
        } else if (window.Tasks && window.Tasks.invalidate) {
          window.Tasks.invalidate();
        }
        if (route === 'payments' && window.Payments && window.Payments.render) {
          if (window.Payments.invalidate) { window.Payments.invalidate(); }
          window.Payments.render();
        } else if (window.Payments && window.Payments.invalidate) {
          window.Payments.invalidate();
        }
        if (route === 'home' && window.App && window.App.renderSection) {
          window.App.renderSection('home');
        }
        if (window.VK && window.VK.notify) {
          window.VK.notify('✨ ' + (parsed.type === 'task' ? 'Дело создано' : (parsed.type === 'payment' ? 'Платёж добавлен' : 'Показание внесено')), 'success');
        }
      }).catch(function (err) {
        btn.disabled = false;
        var msg = (err && err.message) ? err.message : 'Не удалось сохранить';
        if (window.VK && window.VK.notify) { window.VK.notify(msg, 'error', 4200); }
        else { alert(msg); }
      });
    }, true);

    // Нажатие Enter в инпуте
    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter') return;
      var input = e.target;
      if (!input || !input.hasAttribute('data-quick-input')) return;

      var box = input.closest('[data-quick-box]');
      if (!box) return;
      var btn = box.querySelector('[data-quick-btn]');
      if (btn) btn.click();
    }, true);
  }

  // Привязываем слушатели сразу
  bindQuickAddEvents();

  /* ================================================================
     3. SMART RADAR INSIGHTS
     ================================================================ */

  /**
   * Считает инсайты для текущего пользователя.
   * @returns {Promise<Array<{icon: string, title: string, text: string}>>}
   */
  function generateInsights() {
    if (!window.DB) { return Promise.resolve([]); }

    return Promise.all([
      window.DB.getAll('payments'),
      window.DB.getAll('meters'),
      window.DB.getAll('meter_readings'),
      window.DB.getAll('tasks')
    ]).then(function (res) {
      var payments = res[0] || [];
      var meters = res[1] || [];
      var readings = res[2] || [];
      var tasks = res[3] || [];

      var insights = [];
      var today = new Date();
      var todayIso = localIsoDate(today);
      var nowYm = todayIso.slice(0, 7);

      // Активный объект: инсайты не должны смешивать платежи разных квартир
      if (window.Properties && window.Properties.filter) {
        payments = window.Properties.filter(payments);
        meters = window.Properties.filter(meters);
      }

      // Инсайт 1: Обязательные платежи до конца текущей недели (до воскресенья включительно)
      var weekSum = 0;
      var weekCount = 0;
      var dayOfWeek = today.getDay(); // 0 = воскресенье
      var daysToSunday = dayOfWeek === 0 ? 0 : 7 - dayOfWeek;
      var weekEnd = new Date(today.getFullYear(), today.getMonth(), today.getDate() + daysToSunday);
      var weekEndIso = localIsoDate(weekEnd);

      var overdueSum = 0;
      var overdueCount = 0;
      for (var i = 0; i < payments.length; i++) {
        var p = payments[i];
        if (p.status === 'pending' && p.date && p.date < todayIso) {
          overdueSum += (p.amount || 0);
          overdueCount++;
        }
        if (p.status === 'pending' && p.date && p.date >= todayIso && p.date <= weekEndIso) {
          weekSum += (p.amount || 0);
          weekCount++;
        }
      }

      // 7733766: при просрочке не сообщаем, что «все платежи в графике»
      if (overdueCount > 0) {
        var overdueRub = Math.round(overdueSum / 100);
        insights.push({
          icon: '⚠️',
          title: 'Есть просроченные платежи',
          text: overdueCount + ' ' + pluralRu(overdueCount, 'платёж', 'платежа', 'платежей') +
            ' с истёкшим сроком оплаты на сумму ' + overdueRub.toLocaleString('ru-RU') + ' ₽.'
        });
      }

      if (weekCount > 0) {
        var rub = Math.round(weekSum / 100);
        insights.push({
          icon: '⏱',
          title: 'Платежи до конца недели',
          text: 'Запланировано ' + weekCount + ' ' + pluralRu(weekCount, 'счёт', 'счёта', 'счетов') +
            ' на общую сумму ' + rub.toLocaleString('ru-RU') + ' ₽.'
        });
      } else if (overdueCount === 0) {
        insights.push({
          icon: '✨',
          title: 'Ближайшие дни свободны',
          text: 'На этой неделе срочных оплат нет. Все платежи в графике.'
        });
      } else {
        insights.push({
          icon: '⏱',
          title: 'До конца недели',
          text: 'Новых платежей с оплатой до воскресенья нет, но сначала закройте просроченные.'
        });
      }

      // Инсайт 2: Показания счётчиков
      var unreadMeters = 0;
      for (var m = 0; m < meters.length; m++) {
        var mid = meters[m].id;
        var hasThisMonth = false;
        for (var r = 0; r < readings.length; r++) {
          if (readings[r].meterId === mid && (readings[r].date || '').slice(0, 7) === nowYm) {
            hasThisMonth = true;
            break;
          }
        }
        if (!hasThisMonth) unreadMeters++;
      }

      if (unreadMeters > 0) {
        insights.push({
          icon: '💧',
          title: 'Передача показаний',
          text: 'Осталось передать данные по ' + unreadMeters + ' счётчикам за текущий месяц.'
        });
      }

      return insights;
    });
  }

  function radarHtml(insights) {
    if (!insights || insights.length === 0) return '';
    var out = '';
    for (var i = 0; i < insights.length; i++) {
      var item = insights[i];
      out += '<div class="smart-radar-card">' +
        '<span class="smart-radar-card__icon">' + item.icon + '</span>' +
        '<div class="smart-radar-card__content">' +
          '<h4 class="smart-radar-card__title">' + item.title + '</h4>' +
          '<p class="smart-radar-card__text">' + item.text + '</p>' +
        '</div>' +
      '</div>';
    }
    return out;
  }

  window.SmartRadar = {
    parse: parseQuickInput,
    execute: executeQuickAdd,
    barHtml: renderQuickAddBar,
    bindBarEvents: bindQuickAddEvents,
    insights: generateInsights,
    radarHtml: radarHtml
  };
})();
