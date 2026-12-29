/**
 * МОЙ ПОРЯДОК — Мульти-недвижимость (Квартира / Дача / Родители / Аренда)
 *
 * 1 объект — бесплатно всем (Мой дом / Квартира).
 * 2+ объектов — эксклюзив PRO подписки с раздельным учетом счетчиков, платежей и дел.
 *
 * Экспортирует window.Properties
 */

(function () {
  'use strict';

  /**
   * Экранирование названия объекта перед вставкой в HTML. Название вводит
   * пользователь и оно же приходит из импорта/семейного файла (XSS, отчёт
   * VK Testers 7731934).
   * @param {*} value @returns {string}
   */
  function esc(value) {
    return String(value === null || value === undefined ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  var STORAGE_KEY = 'myorder_properties_list';
  var ACTIVE_KEY = 'myorder_active_property_id';

  var DEFAULT_PROPERTIES = [
    { id: 'primary', title: 'Моя квартира', icon: '🏠', isPrimary: true }
  ];

  function isPro() {
    return Boolean(window.ProManager && window.ProManager.isPro && window.ProManager.isPro());
  }

  function getList() {
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        var arr = JSON.parse(raw);
        if (Array.isArray(arr) && arr.length > 0) return arr;
      }
    } catch (e) {}
    return DEFAULT_PROPERTIES;
  }

  function saveList(list) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
    } catch (e) {}
  }

  function getActiveId() {
    try {
      return localStorage.getItem(ACTIVE_KEY) || 'primary';
    } catch (e) {
      return 'primary';
    }
  }

  function getActive() {
    var list = getList();
    var id = getActiveId();
    for (var i = 0; i < list.length; i++) {
      if (list[i].id === id) return list[i];
    }
    return list[0];
  }

  function setActive(id) {
    try {
      localStorage.setItem(ACTIVE_KEY, id);
      if (window.VK && window.VK.taptic) {
        window.VK.taptic('selection');
      }
    } catch (e) {}

    // Мгновенно обновляем кнопку-селектор в шапке
    var pill = document.querySelector('.property-pill');
    if (pill) {
      var act = getActive();
      var iconEl = pill.querySelector('.property-pill__icon');
      var titleEl = pill.querySelector('.property-pill__title');
      if (iconEl) iconEl.textContent = act.icon;
      if (titleEl) titleEl.textContent = act.title;
      pill.setAttribute('aria-label', 'Объект: ' + act.title + '. Нажмите для смены адреса');
    }

    // Мгновенное обновление текущего экрана
    if (window.App && window.App.getCurrentRoute) {
      var route = window.App.getCurrentRoute();
      if (route === 'home') {
        window.App.renderSection('home');
      } else if (route === 'tasks' && window.Tasks) {
        window.Tasks.invalidate(); window.Tasks.render();
      } else if (route === 'payments' && window.Payments) {
        window.Payments.invalidate(); window.Payments.render();
      } else if (route === 'meters' && window.Meters) {
        window.Meters.invalidate(); window.Meters.render();
      }
    }
  }

  function filterRecords(records) {
    if (!Array.isArray(records)) return [];
    var cur = getActiveId();
    if (!cur || cur === 'primary') {
      return records.filter(function (r) {
        return !r.propertyId || r.propertyId === 'primary';
      });
    }
    return records.filter(function (r) {
      return r.propertyId === cur;
    });
  }

  function stampRecord(record) {
    if (record && typeof record === 'object') {
      var cur = getActiveId();
      if (!record.propertyId) {
        record.propertyId = cur || 'primary';
      }
    }
    return record;
  }

  function deleteProperty(id) {
    if (!id || id === 'primary') return false;
    var list = getList().filter(function (item) { return item.id !== id; });
    saveList(list);
    if (getActiveId() === id) {
      setActive('primary');
    } else {
      setActive(getActiveId());
    }
    return true;
  }

  function addProperty(title, icon) {
    if (!isPro()) {
      if (window.Backup && window.Backup.openBuyProModal) {
        window.Backup.openBuyProModal('Управление несколькими объектами (дача, квартира родителей, аренда) доступно в тарифе PRO.');
      } else if (window.VK && window.VK.notify) {
        window.VK.notify('Мульти-недвижимость доступна в PRO подписке', 'info');
      }
      return false;
    }

    var list = getList();
    var cleanTitle = String(title || '')
      .replace(/[<>]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 32);
    // Баг 7732896: название только из букв, цифр, пробелов и дефисов.
    if (!cleanTitle || !/^[A-Za-zА-Яа-яЁё0-9 -]+$/.test(cleanTitle)) { return false; }
    var finalTitle = cleanTitle;
    // Уникальность названия без учёта регистра и лишних пробелов (баг 7731911)
    var key = finalTitle.toLowerCase();
    var duplicate = list.some(function (item) {
      return String(item.title || '').replace(/\s+/g, ' ').trim().toLowerCase() === key;
    });
    if (duplicate) { return false; }

    var newObj = {
      id: 'prop_' + Date.now() + '_' + Math.floor(Math.random() * 1000),
      title: finalTitle,
      icon: String(icon || '🏡').slice(0, 8),
      isPrimary: false
    };
    list.push(newObj);
    saveList(list);
    setActive(newObj.id);
    return true;
  }

  /**
   * Карманный селектор недвижимости для шапки.
   */
  function selectorPillHtml() {
    var active = getActive();
    var safeTitle = esc(active.title);
    return '<button type="button" class="property-pill" data-property-action="open-menu" ' +
      'aria-label="Объект: ' + safeTitle + '. Нажмите для смены адреса">' +
      '<span class="property-pill__icon">' + esc(active.icon) + '</span>' +
      '<span class="property-pill__title">' + safeTitle + '</span>' +
      '<span class="property-pill__arrow">▾</span>' +
    '</button>';
  }

  /**
   * Модальное окно выбора/добавления недвижимости.
   */
  function openMenu() {
    var existing = document.getElementById('property-modal');
    if (existing) {
      if (existing.parentNode) existing.parentNode.removeChild(existing);
      return;
    }

    var list = getList();
    var activeId = getActiveId();
    var hasPro = isPro();

    try {
      if (window.VK && window.VK.taptic) {
        window.VK.taptic('impact', 'light');
      }
    } catch (e) {}

    var itemsHtml = list.map(function (item) {
      var isCur = item.id === activeId;
      var canDel = !item.isPrimary && list.length > 1;
      var safeId = esc(item.id);
      var safeTitle = esc(item.title);
      return '<div class="property-menu-row" style="display:flex;align-items:center;gap:6px;">' +
        '<button type="button" class="property-menu-item' + (isCur ? ' is-active' : '') + '" ' +
          'data-property-select="' + safeId + '" style="flex:1;">' +
          '<span class="property-menu-item__icon">' + esc(item.icon) + '</span>' +
          '<span class="property-menu-item__title">' + safeTitle + '</span>' +
          (isCur ? '<span class="property-menu-item__check">✓</span>' : '') +
        '</button>' +
        (canDel
          ? '<button type="button" class="icon-btn icon-btn--danger" data-property-del="' + safeId + '" ' +
              'title="Удалить объект" aria-label="Удалить объект «' + safeTitle + '»" style="min-width:36px;min-height:36px;font-size:16px;">🗑️</button>'
          : '') +
      '</div>';
    }).join('');

    var overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    overlay.id = 'property-modal';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');

    var card = document.createElement('div');
    card.className = 'modal-content';
    card.style.maxWidth = '380px';
    card.innerHTML = '' +
      '<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:var(--space-2);">' +
        '<h3 class="modal-content__title" style="margin:0;">🏠 Мои объекты</h3>' +
        '<button type="button" class="icon-btn" data-action="close" aria-label="Закрыть" style="min-width:36px;min-height:36px;font-size:20px;line-height:1;">&times;</button>' +
      '</div>' +
      '<p class="modal-content__text" style="font-size:13px;color:var(--color-text-secondary);margin-bottom:var(--space-4);">' +
        'Переключайтесь между объектами для раздельного учёта платежей, счётчиков и дел.' +
      '</p>' +
      '<div class="property-menu-list">' + itemsHtml + '</div>' +
      '<div style="margin-top:var(--space-4);">' +
        '<button type="button" class="btn btn--secondary w-full" data-property-action="add-new">' +
          '<span>➕ Добавить объект</span>' +
          (hasPro ? '' : ' <span class="pro-badge">PRO</span>') +
        '</button>' +
      '</div>';

    overlay.appendChild(card);
    document.body.appendChild(overlay);
    document.body.classList.add('modal-open');

    requestAnimationFrame(function () {
      overlay.classList.add('is-open');
    });

    function close() {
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
        close();
        return;
      }

      var delBtn = e.target.closest('[data-property-del]');
      if (delBtn) {
        var delId = delBtn.getAttribute('data-property-del');
        var delItem = null;
        var allItems = getList();
        for (var di = 0; di < allItems.length; di++) {
          if (allItems[di].id === delId) { delItem = allItems[di]; break; }
        }
        var confirmMessage = 'Удалить объект «' + (delItem ? delItem.title : '') + '» из списка?';
        // window.confirm внутри iframe VK на iOS не показывается и молча
        // возвращает false — кнопка выглядела нерабочей (баг 7731873).
        var finishDelete = function () {
          deleteProperty(delId);
          close();
        };
        var bridge = window.vkBridge;
        if (bridge && typeof bridge.send === 'function') {
          bridge.send('VKWebAppShowConfirm', { title: 'Удаление объекта', message: confirmMessage })
            .then(function (res) {
              if (res && res.result === false) { return; }
              finishDelete();
            })
            .catch(function () {
              if (typeof window.confirm !== 'function' || window.confirm(confirmMessage)) {
                finishDelete();
              }
            });
          return;
        }
        if (typeof window.confirm !== 'function' || window.confirm(confirmMessage)) {
          finishDelete();
        }
        return;
      }

      var selectBtn = e.target.closest('[data-property-select]');
      if (selectBtn) {
        var id = selectBtn.getAttribute('data-property-select');
        setActive(id);
        close();
        return;
      }

      var addBtn = e.target.closest('[data-property-action="add-new"]');
      if (addBtn) {
        close();
        if (!hasPro) {
          if (window.App && window.App.navigate) {
            window.App.navigate('backup');
          }
          if (window.VK && window.VK.notify) {
            window.VK.notify('Мульти-недвижимость (дача, квартира родителей) доступна в тарифе PRO', 'info');
          }
          return;
        }

        setTimeout(openAddModal, 220);
      }
    });
  }

  /**
   * Нативное модальное окно добавления нового объекта (вместо prompt).
   */
  function openAddModal() {
    var selectedIcon = '🏡';
    var placeholders = {
      '🏡': 'Например: Любимая дача',
      '🏢': 'Например: Квартира',
      '🚗': 'Например: Гараж',
      '🏬': 'Например: Офис',
      '🏠': 'Например: Дом',
      '🔑': 'Например: Аренда'
    };

    var overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    overlay.id = 'property-add-modal';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');

    var card = document.createElement('div');
    card.className = 'modal-content';
    card.style.maxWidth = '380px';
    card.innerHTML = '' +
      '<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:var(--space-2);">' +
        '<h3 class="modal-content__title" style="margin:0;">Новый объект</h3>' +
        '<button type="button" class="icon-btn" data-action="close" aria-label="Закрыть" style="min-width:36px;min-height:36px;font-size:20px;line-height:1;">&times;</button>' +
      '</div>' +
      '<p class="modal-content__text" style="font-size:13px;color:var(--color-text-secondary);margin-bottom:var(--space-3);">' +
        'Выберите иконку и укажите название объекта.' +
      '</p>' +
      '<div class="property-icon-selector" style="display:flex;flex-wrap:wrap;gap:8px;margin-bottom:var(--space-3);">' +
        '<button type="button" class="chip chip--active" data-picon="🏡">🏡 Дача</button>' +
        '<button type="button" class="chip" data-picon="🏢">🏢 Квартира</button>' +
        '<button type="button" class="chip" data-picon="🚗">🚗 Гараж</button>' +
        '<button type="button" class="chip" data-picon="🏬">🏬 Офис</button>' +
        '<button type="button" class="chip" data-picon="🏠">🏠 Дом</button>' +
        '<button type="button" class="chip" data-picon="🔑">🔑 Аренда</button>' +
      '</div>' +
      '<div class="form-group" style="margin-bottom:var(--space-4);">' +
        '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">' +
          '<label class="form-label" for="prop-new-name">Название</label>' +
          '<span class="prop-name-counter" id="prop-name-counter" aria-live="polite">0 / 32</span>' +
        '</div>' +
        '<input type="text" class="form-input" id="prop-new-name" placeholder="' + placeholders[selectedIcon] + '" maxlength="32" autocomplete="off">' +
        '<div class="form-error" id="prop-name-error" role="alert"></div>' +
      '</div>' +
      '<div style="display:flex;gap:var(--space-2);">' +
        '<button type="button" class="btn btn--primary flex-1" id="prop-submit-btn">Добавить</button>' +
        '<button type="button" class="btn btn--secondary flex-1" data-action="close">Отмена</button>' +
      '</div>';

    overlay.appendChild(card);
    document.body.appendChild(overlay);
    document.body.classList.add('modal-open');

    requestAnimationFrame(function () {
      overlay.classList.add('is-open');
      var input = card.querySelector('#prop-new-name');
      if (input) input.focus();
    });

    function close() {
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

    card.querySelectorAll('[data-picon]').forEach(function (chip) {
      chip.addEventListener('click', function () {
        card.querySelectorAll('[data-picon]').forEach(function (c) { c.classList.remove('chip--active'); });
        chip.classList.add('chip--active');
        selectedIcon = chip.getAttribute('data-picon');
        // 7733354: плейсхолдер подсказывает пример под выбранную категорию
        var propInput = card.querySelector('#prop-new-name');
        if (propInput) {
          propInput.placeholder = placeholders[selectedIcon] || 'Например: Название объекта';
        }
      });
    });

    var nameInput = card.querySelector('#prop-new-name');
    var nameError = card.querySelector('#prop-name-error');
    var nameCounter = card.querySelector('#prop-name-counter');
    var MAX_PROP_NAME = 32;

    function updateCounter() {
      var len = nameInput ? nameInput.value.length : 0;
      if (nameCounter) {
        nameCounter.textContent = len + ' / ' + MAX_PROP_NAME;
        nameCounter.classList.toggle('prop-name-counter--limit', len >= MAX_PROP_NAME);
      }
      if (len >= MAX_PROP_NAME && nameCounter) {
        nameCounter.textContent = len + ' / ' + MAX_PROP_NAME + ' · достигнут лимит';
      }
    }

    if (nameInput) {
      nameInput.addEventListener('input', function () {
        if (nameError) { nameError.textContent = ''; }
        nameInput.classList.remove('is-invalid');
        updateCounter();
      });
      updateCounter();
    }

    card.querySelector('#prop-submit-btn').addEventListener('click', function () {
      var title = nameInput ? nameInput.value.replace(/\s+/g, ' ').trim() : '';
      if (!title || !/^[A-Za-zА-Яа-яЁё0-9 -]+$/.test(title)) {
        if (nameError) { nameError.textContent = 'Введите корректное название объекта'; }
        if (nameInput) {
          nameInput.classList.add('is-invalid');
          nameInput.focus();
        }
        if (window.Personalization && window.Personalization.triggerFeedback) {
          window.Personalization.triggerFeedback('validation_error');
        }
        return;
      }
      var key = title.toLowerCase();
      var duplicate = getList().some(function (item) {
        return String(item.title || '').replace(/\s+/g, ' ').trim().toLowerCase() === key;
      });
      if (duplicate) {
        if (nameError) { nameError.textContent = 'Объект с таким названием уже существует'; }
        if (nameInput) { nameInput.focus(); }
        return;
      }
      if (!addProperty(title, selectedIcon)) {
        if (nameError) { nameError.textContent = 'Не удалось добавить объект'; }
        return;
      }
      if (window.Personalization && window.Personalization.triggerFeedback) {
        window.Personalization.triggerFeedback('created');
      }
      close();
    });

    overlay.addEventListener('pointerdown', function (e) {
      overlay._downOnOverlay = e.target === overlay;
    });
    overlay.addEventListener('click', function (e) {
      if ((e.target === overlay && overlay._downOnOverlay) || e.target.closest('[data-action="close"]')) {
        close();
      }
    });
  }

  // Делегированный клик по селектору в шапке
  document.addEventListener('click', function (e) {
    if (e.target && e.target.closest('[data-property-action="open-menu"]')) {
      openMenu();
    }
  });

  window.Properties = {
    getAll: getList,
    getActive: getActive,
    getActiveId: getActiveId,
    setActive: setActive,
    add: addProperty,
    delete: deleteProperty,
    filter: filterRecords,
    stamp: stampRecord,
    pillHtml: selectorPillHtml,
    openMenu: openMenu,
    openAddModal: openAddModal
  };
})();
