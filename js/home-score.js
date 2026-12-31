/**
 * МОЙ ПОРЯДОК — Геймификация: Рейтинг «Идеальный хозяин» (Home Score & Achievements)
 *
 * Индекс порядка дома (0–100%), динамический ранг, серия месяцев (стрик)
 * и интерактивная коллекция медалей за образцовый порядок.
 *
 * Экспортирует window.HomeScore
 */

(function () {
  'use strict';

  var BADGES_DEF = [
    {
      id: 'bill_master',
      title: 'Гроза счетов',
      desc: 'Все обязательные платежи закрыты вовремя без задолженностей.',
      icon: '⚡'
    },
    {
      id: 'meter_keeper',
      title: 'Хранитель счётчиков',
      desc: 'Все показания воды, света и тепла переданы в срок.',
      icon: '💧'
    },
    {
      id: 'task_hero',
      title: 'Мастер порядка',
      desc: 'Ни одного просроченного домашнего дела.',
      icon: '🎯'
    },
    {
      id: 'safe_home',
      title: 'Мой дом — крепость',
      desc: 'Приложение надёжно защищено персональным PIN-кодом.',
      icon: '🛡️'
    },
    {
      id: 'first_step',
      title: 'Первый шаг',
      desc: 'Добавлена первая запись в «Мой Порядок».',
      icon: '🚀'
    }
  ];

  /**
   * Считает индекс порядка и состояние ачивок.
   * @returns {Promise<Object>}
   */
  function calculate() {
    if (!window.DB) {
      return Promise.resolve(fallbackResult());
    }

    var today = new Date();
    var nowYm = today.toISOString().slice(0, 7);
    var todayIso = today.toISOString().slice(0, 10);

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

      var deductions = 0;

      // 1. Платежи
      var overduePayments = 0;
      var pendingPayments = 0;
      var paidPayments = 0;
      for (var i = 0; i < payments.length; i++) {
        var p = payments[i];
        if (p.status === 'paid') {
          paidPayments++;
        } else if (p.status === 'pending') {
          pendingPayments++;
          if (p.date && p.date < todayIso) {
            overduePayments++;
          }
        }
      }
      deductions += (overduePayments * 20);
      deductions += (pendingPayments * 4);

      // 2. Счётчики
      var unreadMeters = 0;
      for (var m = 0; m < meters.length; m++) {
        var mid = meters[m].id;
        var has = false;
        for (var r = 0; r < readings.length; r++) {
          if (readings[r].meterId === mid && (readings[r].date || '').slice(0, 7) === nowYm) {
            has = true; break;
          }
        }
        if (!has) unreadMeters++;
      }
      deductions += (unreadMeters * 15);

      // 3. Задачи
      var overdueTasks = 0;
      for (var t = 0; t < tasks.length; t++) {
        var task = tasks[t];
        if (!task.completed && !task.archived && task.dueDate && task.dueDate < todayIso) {
          overdueTasks++;
        }
      }
      deductions += (overdueTasks * 10);

      // 7735034: показания — тоже записи; без них (и без платежей/дел)
      // награда «Первый шаг» не должна оставаться после удаления данных.
      var isEmpty = (payments.length === 0 && meters.length === 0 &&
        readings.length === 0 && tasks.length === 0);
      var hasRecords = (payments.length > 0 || readings.length > 0 || tasks.length > 0);
      if (isEmpty) {
        return {
          isEmpty: true,
          score: 0,
          rank: 'Начало работы',
          rankIcon: '✨',
          streakMonths: 0,
          badges: BADGES_DEF.map(function (b) { return Object.assign({}, b, { unlocked: false }); }),
          unlockedCount: 0
        };
      }

      var score = Math.max(15, Math.min(100, 100 - deductions));

      // Если всё закрыто — ставим 100%
      if (deductions === 0) {
        score = 100;
      }

      var isPin = Boolean(window.Security && window.Security.isPinSet && window.Security.isPinSet());

      var badges = BADGES_DEF.map(function (b) {
        var unlocked = false;
        // 7733747: награда только когда все платежи закрыты, а не при 0 оплат
        if (b.id === 'bill_master') {
          unlocked = (overduePayments === 0 && pendingPayments === 0 && paidPayments > 0);
        }
        if (b.id === 'meter_keeper') unlocked = (unreadMeters === 0 && meters.length > 0 && readings.length > 0);
        if (b.id === 'task_hero') unlocked = (overdueTasks === 0 && tasks.length > 0);
        if (b.id === 'safe_home') unlocked = isPin;
        if (b.id === 'first_step') unlocked = hasRecords;
        return Object.assign({}, b, { unlocked: unlocked });
      });

      var rank = 'Идеальный порядок';
      var rankIcon = '🏆';
      if (score < 50) {
        rank = 'Требует внимания';
        rankIcon = '⚡';
      } else if (score < 75) {
        rank = 'Порядок наводится';
        rankIcon = '🌱';
      } else if (score < 90 || deductions > 0) {
        // 7733747: «Идеальный порядок» — только при нулевых штрафах
        rank = 'Домашний мастер';
        rankIcon = '⭐';
      }

      var streakMonths = 1;
      try {
        var savedStreak = parseInt(localStorage.getItem('myorder_streak_months') || '1', 10);
        streakMonths = Math.max(1, savedStreak);
      } catch (e) {}

      return {
        score: score,
        rank: rank,
        rankIcon: rankIcon,
        streakMonths: streakMonths,
        badges: badges,
        unlockedCount: badges.filter(function (x) { return x.unlocked; }).length
      };
    });
  }

  function fallbackResult() {
    return {
      isEmpty: true,
      score: 0,
      rank: 'Начало работы',
      rankIcon: '✨',
      streakMonths: 0,
      badges: BADGES_DEF.map(function (b) { return Object.assign({}, b, { unlocked: false }); }),
      unlockedCount: 0
    };
  }

  /**
   * HTML плашки рейтинга для Bento-виджета.
   */
  function scoreBadgeHtml(data) {
    if (!data) return '';
    if (data.isEmpty) {
      return '<button type="button" class="home-score-pill" id="home-tour-trigger" ' +
        'aria-label="Пройти короткий тур по приложению">' +
        '<span class="home-score-pill__icon">✨</span>' +
        '<span class="home-score-pill__score">Короткий тур (3 шага)</span>' +
      '</button>';
    }
    return '<button type="button" class="home-score-pill" id="home-score-trigger" ' +
      'aria-label="Индекс порядка дома: ' + data.score + '%. Нажмите для просмотра наград.">' +
      '<span class="home-score-pill__icon">' + data.rankIcon + '</span>' +
      '<span class="home-score-pill__score">' + data.score + '%</span>' +
      '<span class="home-score-pill__streak">🔥 ' + data.streakMonths + ' мес.</span>' +
      '<span class="home-score-pill__medals">🎖️ ' + data.unlockedCount + '/' + data.badges.length + '</span>' +
    '</button>';
  }

  /**
   * Модальное окно ачивок.
   */
  function openAchievementsModal() {
    calculate().then(function (data) {
      try {
        if (window.VK && window.VK.taptic) {
          window.VK.taptic('impact', 'light');
        }
      } catch (e) {}

      var listHtml = data.badges.map(function (b) {
        var un = b.unlocked;
        return '<div class="achievement-card' + (un ? ' is-unlocked' : ' is-locked') + '">' +
          '<div class="achievement-card__icon">' + b.icon + '</div>' +
          '<div class="achievement-card__content">' +
            '<div class="achievement-card__header">' +
              '<h4 class="achievement-card__title">' + b.title + '</h4>' +
              '<span class="achievement-card__badge">' + (un ? 'Получено' : 'В процессе') + '</span>' +
            '</div>' +
            '<p class="achievement-card__desc">' + b.desc + '</p>' +
          '</div>' +
        '</div>';
      }).join('');

      var overlay = document.createElement('div');
      overlay.className = 'modal-overlay';
      overlay.id = 'achievements-modal';
      overlay.setAttribute('role', 'dialog');
      overlay.setAttribute('aria-modal', 'true');

      var card = document.createElement('div');
      card.className = 'modal-content';
      card.style.maxWidth = '440px';
      card.innerHTML = '' +
        '<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:var(--space-2);">' +
          '<h3 class="modal-content__title" style="margin:0;">' + data.rankIcon + ' Индекс: ' + data.score + '%</h3>' +
          '<button type="button" class="icon-btn" data-action="close" aria-label="Закрыть" style="min-width:36px;min-height:36px;font-size:20px;line-height:1;">&times;</button>' +
        '</div>' +
        '<div class="achievement-hero">' +
          '<div class="achievement-hero__ring">' +
            '<span class="achievement-hero__val">' + data.score + '%</span>' +
          '</div>' +
          '<div class="achievement-hero__info">' +
            '<strong>' + data.rank + '</strong>' +
            '<small>Серия образцового дома: ' + data.streakMonths + ' мес. подряд 🔥</small>' +
          '</div>' +
        '</div>' +
        '<h4 style="font-size:12px;font-weight:700;margin:16px 0 10px 0;color:var(--color-text-secondary);text-transform:uppercase;letter-spacing:0.05em;">Коллекция наград</h4>' +
        '<div class="achievement-list">' + listHtml + '</div>';

      overlay.appendChild(card);
      document.body.appendChild(overlay);
      document.body.classList.add('modal-open');

      requestAnimationFrame(function () {
        overlay.classList.add('is-open');
      });

      function closeModal() {
        if (overlay._closing) return;
        overlay._closing = true;
        overlay.classList.remove('is-open');
        setTimeout(function () {
          if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
          if (!document.querySelector('.modal-overlay')) {
            document.body.classList.remove('modal-open');
          }
        }, 200);
      }

      overlay.addEventListener('pointerdown', function (e) {
        overlay._downOnOverlay = e.target === overlay;
      });
      overlay.addEventListener('click', function (e) {
        if ((e.target === overlay && overlay._downOnOverlay) || e.target.closest('[data-action="close"]')) {
          closeModal();
        }
      });
    });
  }

  // Привязка клика по бейджу рейтинга и кнопке тура
  document.addEventListener('click', function (e) {
    if (e.target && e.target.closest('#home-score-trigger')) {
      openAchievementsModal();
      return;
    }
    if (e.target && e.target.closest('#home-tour-trigger')) {
      if (window.App && window.App.openTour) {
        window.App.openTour();
      }
    }
  });

  window.HomeScore = {
    calculate: calculate,
    badgeHtml: scoreBadgeHtml,
    openModal: openAchievementsModal
  };
})();
