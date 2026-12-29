/**
 * МОЙ ПОРЯДОК — Банковский QR-код стандарта ГОСТ Р 56042-2014 (Этап 12.10)
 *
 * Формирует платёжный QR-код национального стандарта РФ исключительно по реквизитам,
 * которые пользователь сам вводит со своей квитанции и сохраняет локально.
 *
 * Формат строки:
 * ST00012|Name=...|PersonalAcc=...|BankName=...|BIC=...|CorrespAcc=...|Sum=...|PayeeINN=...|Purpose=...
 *
 * Экспортирует window.GostQr
 */

(function () {
  'use strict';

  var STORAGE_KEY = 'myorder_default_bank_requisites';
  var PER_PAYMENT_KEY = 'myorder_payment_bank_requisites';

  /**
   * Проверяет реквизиты по формату банковских полей (баги 7731982, 7732013):
   * ИНН — 10 или 12 цифр, КПП — 9, расчётный и корр. счёт — 20, БИК — 9.
   * @param {Object} req
   * @returns {string} пустая строка, если всё корректно, иначе текст ошибки
   */
  function validateRequisites(req) {
    req = req || {};
    var name = String(req.name || '').trim();
    var bankName = String(req.bankName || '').trim();
    var inn = String(req.payeeInn || '').trim();
    var kpp = String(req.kpp || '').trim();
    var acc = String(req.personalAcc || '').trim();
    var bic = String(req.bic || '').trim();
    var corr = String(req.correspAcc || '').trim();

    if (!name) { return 'Укажите получателя'; }
    if (!bankName) { return 'Укажите название банка'; }
    if (!/^(?:\d{10}|\d{12})$/.test(inn)) { return 'ИНН должен состоять из 10 или 12 цифр'; }
    if (kpp && !/^\d{9}$/.test(kpp)) { return 'КПП должен состоять из 9 цифр'; }
    if (!/^\d{20}$/.test(acc)) { return 'Расчётный счёт должен состоять из 20 цифр'; }
    if (!/^\d{9}$/.test(bic)) { return 'БИК должен состоять из 9 цифр'; }
    if (corr && !/^\d{20}$/.test(corr)) { return 'Корр. счёт должен состоять из 20 цифр'; }
    return '';
  }

  function hasValidRequisites(req) {
    return !validateRequisites(req);
  }

  function getSavedRequisites() {
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        var parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          return parsed;
        }
      }
    } catch (e) { /* ignore */ }
    return null;
  }

  function getPerPaymentMap() {
    try {
      var raw = localStorage.getItem(PER_PAYMENT_KEY);
      if (raw) {
        var parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          return parsed;
        }
      }
    } catch (e) { /* ignore */ }
    return {};
  }

  /**
   * Реквизиты конкретного платежа. Если для него ещё не сохраняли
   * собственные — возвращаются общие реквизиты (обратная совместимость).
   * Баг 7731979: изменения QR одного платежа не должны менять другой.
   */
  function getRequisitesForPayment(paymentId) {
    if (paymentId !== undefined && paymentId !== null && paymentId !== '') {
      var map = getPerPaymentMap();
      var own = map[String(paymentId)];
      if (own && typeof own === 'object') { return own; }
    }
    return getSavedRequisites();
  }

  function saveRequisites(req, paymentId) {
    try {
      if (paymentId !== undefined && paymentId !== null && paymentId !== '') {
        var map = getPerPaymentMap();
        map[String(paymentId)] = req;
        localStorage.setItem(PER_PAYMENT_KEY, JSON.stringify(map));
        return true;
      }
      localStorage.setItem(STORAGE_KEY, JSON.stringify(req));
      return true;
    } catch (e) {
      return false;
    }
  }

  function esc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  /**
   * Формирует каноническую строку по ГОСТ Р 56042-2014.
   * Если реквизиты не заполнены пользователем — возвращает пустую строку.
   * @param {Object} payment
   * @param {Object} [customReq]
   * @returns {string}
   */
  function buildGostPayload(payment, customReq) {
    var req = customReq || getRequisitesForPayment(payment && payment.id);
    if (!hasValidRequisites(req)) {
      return '';
    }

    var sumKopecks = Number(payment.amount) || 0;
    var cleanTitle = String(payment.title || 'Оплата услуг').replace(/[\r\n|]/g, ' ').slice(0, 80);
    var pId = payment.id ? String(payment.id).padStart(6, '0') : '000001';

    var parts = [
      'ST00012',
      'Name=' + String(req.name).trim(),
      'PersonalAcc=' + String(req.personalAcc).trim(),
      'BankName=' + String(req.bankName).trim(),
      'BIC=' + String(req.bic).trim()
    ];

    if (req.correspAcc && String(req.correspAcc).trim()) {
      parts.push('CorrespAcc=' + String(req.correspAcc).trim());
    }
    parts.push('PayeeINN=' + String(req.payeeInn).trim());

    if (req.kpp && String(req.kpp).trim()) {
      parts.push('KPP=' + String(req.kpp).trim());
    }

    if (sumKopecks > 0) {
      parts.push('Sum=' + Math.round(sumKopecks));
    }

    parts.push('Purpose=' + cleanTitle + ' (№' + pId + ')');
    parts.push('persAcc=МП-' + pId);

    return parts.join('|');
  }

  function requisitesFormHtml(req) {
    req = req || {};
    return '' +
      '<div class="gost-qr-modal">' +
        '<div class="gost-qr-header">' +
          '<div class="gost-qr-title">Реквизиты для QR-кода</div>' +
          '<div class="gost-qr-sub">Реквизиты берутся только из того, что вы введёте сами со своей квитанции. Они сохраняются локально на вашем устройстве.</div>' +
        '</div>' +
        '<form data-gost-form style="display:flex;flex-direction:column;gap:10px;text-align:left;margin:12px 0;">' +
          '<input class="input" name="name" required placeholder="Получатель (например, УК или организация)" value="' + esc(req.name || '') + '">' +
          '<div class="gost-qr-fields">' +
            '<input class="input" name="payeeInn" required inputmode="numeric" maxlength="12" data-digits="12" placeholder="ИНН (10 или 12 цифр)" value="' + esc(req.payeeInn || '') + '">' +
            '<input class="input" name="kpp" inputmode="numeric" maxlength="9" data-digits="9" placeholder="КПП (9 цифр, если есть)" value="' + esc(req.kpp || '') + '">' +
          '</div>' +
          '<input class="input" name="personalAcc" required inputmode="numeric" maxlength="20" data-digits="20" placeholder="Расчётный счёт (20 цифр)" value="' + esc(req.personalAcc || '') + '">' +
          '<input class="input" name="bankName" required placeholder="Название банка" value="' + esc(req.bankName || '') + '">' +
          '<div class="gost-qr-fields">' +
            '<input class="input" name="bic" required inputmode="numeric" maxlength="9" data-digits="9" placeholder="БИК банка (9 цифр)" value="' + esc(req.bic || '') + '">' +
            '<input class="input" name="correspAcc" inputmode="numeric" maxlength="20" data-digits="20" placeholder="Корр. счёт (20 цифр, необязательно)" value="' + esc(req.correspAcc || '') + '">' +
          '</div>' +
          '<div class="form-error" data-gost-error role="alert"></div>' +
          '<div class="gost-qr-footer" style="margin-top:6px;">' +
            '<button type="submit" class="btn btn--primary">Сохранить и сформировать QR</button>' +
            '<button type="button" class="btn btn--secondary" data-gost-action="close">Закрыть</button>' +
          '</div>' +
        '</form>' +
      '</div>';
  }

  /**
   * Генерирует интерактивное модальное окно с формой реквизитов или банковским QR-кодом.
   * @param {Object} payment
   * @returns {Promise<void>}
   */
  function showPaymentQrModal(payment) {
    var overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');

    var content = document.createElement('div');
    content.className = 'modal-content';
    overlay.appendChild(content);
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
        if (overlay && overlay.parentNode) {
          overlay.parentNode.removeChild(overlay);
        }
        if (!document.querySelector('.modal-overlay')) {
          document.body.classList.remove('modal-open');
        }
      }, 200);
    }

    function renderQrView() {
      var req = getRequisitesForPayment(payment && payment.id);
      if (!hasValidRequisites(req)) {
        content.innerHTML = requisitesFormHtml(req);
        return Promise.resolve();
      }

      var payload = buildGostPayload(payment, req);
      return window.Lazy.loadQrcode().then(function (qrcode) {
        var qr = qrcode(0, 'M');
        qr.addData(payload);
        qr.make();
        var svg = qr.createSvgTag({ cellSize: 5, margin: 2, scalable: true });

        content.innerHTML = '' +
          '<div class="gost-qr-modal">' +
            '<div class="gost-qr-header">' +
              '<div class="gost-qr-title">QR-код по вашим реквизитам</div>' +
              '<div class="gost-qr-sub">Сформирован по данным, которые вы указали вручную</div>' +
            '</div>' +
            '<div class="gost-qr-code-wrap">' + svg + '</div>' +
            '<div class="gost-qr-details">' +
              '<div class="gost-qr-row"><span>Получатель:</span><strong>' + esc(req.name) + '</strong></div>' +
              '<div class="gost-qr-row"><span>Назначение:</span><strong>' + esc(payment.title || 'Платёж') + '</strong></div>' +
              '<div class="gost-qr-row"><span>Сумма:</span><strong class="gost-qr-sum">' + ((payment.amount || 0) / 100).toFixed(2).replace('.', ',') + ' ₽</strong></div>' +
              '<div class="gost-qr-row"><span>Стандарт:</span><small>ГОСТ Р 56042-2014 (ST00012)</small></div>' +
            '</div>' +
            '<div class="gost-qr-footer">' +
              '<button type="button" class="btn btn--primary" data-gost-action="mark-paid">Отметить как оплаченный</button>' +
              '<button type="button" class="btn btn--secondary" data-gost-action="edit-req">Изменить реквизиты</button>' +
              '<button type="button" class="btn btn--secondary" data-gost-action="close">Закрыть</button>' +
            '</div>' +
          '</div>';
      });
    }

    // В числовые поля реквизитов пропускаем только цифры (баг 7732013).
    overlay.addEventListener('input', function (e) {
      var input = e.target.closest ? e.target.closest('[data-digits]') : null;
      if (!input) return;
      var max = parseInt(input.getAttribute('data-digits'), 10) || 20;
      var digits = input.value.replace(/\D+/g, '').slice(0, max);
      if (digits !== input.value) { input.value = digits; }
      var err = overlay.querySelector('[data-gost-error]');
      if (err) { err.textContent = ''; }
    });

    overlay.addEventListener('submit', function (e) {
      var form = e.target.closest('[data-gost-form]');
      if (!form) return;
      e.preventDefault();
      var req = {
        name: form.elements.name.value.trim(),
        payeeInn: form.elements.payeeInn.value.trim(),
        kpp: form.elements.kpp.value.trim(),
        personalAcc: form.elements.personalAcc.value.trim(),
        bankName: form.elements.bankName.value.trim(),
        bic: form.elements.bic.value.trim(),
        correspAcc: form.elements.correspAcc.value.trim()
      };
      var error = validateRequisites(req);
      if (error) {
        var errEl = form.querySelector('[data-gost-error]');
        if (errEl) { errEl.textContent = error; }
        if (window.VK && window.VK.notify) {
          window.VK.notify(error, 'warning');
        }
        return;
      }
      saveRequisites(req, payment && payment.id);
      renderQrView();
    });

    overlay.addEventListener('pointerdown', function (e) {
      overlay._downOnOverlay = e.target === overlay;
    });
    overlay.addEventListener('click', function (e) {
      if (e.target === overlay && overlay._downOnOverlay) close();
      var act = e.target.closest('[data-gost-action]');
      if (act) {
        var a = act.getAttribute('data-gost-action');
        if (a === 'close') close();
        if (a === 'edit-req') {
          content.innerHTML = requisitesFormHtml(getRequisitesForPayment(payment && payment.id));
        }
        if (a === 'mark-paid') {
          if (payment.status !== 'paid') {
            if (window.Payments && typeof window.Payments.toggleStatus === 'function') {
              window.Payments.toggleStatus(payment.id);
            } else if (window.DB) {
              window.DB.update('payments', payment.id, { status: 'paid' }).then(function () {
                if (window.Payments && window.Payments.render) window.Payments.render();
              });
            }
            if (window.Personalization) {
              window.Personalization.triggerFeedback('task_done');
            }
          }
          close();
        }
      }
    });

    return renderQrView();
  }

  window.GostQr = {
    buildGostPayload: buildGostPayload,
    showPaymentQrModal: showPaymentQrModal,
    getSavedRequisites: getSavedRequisites,
    getRequisitesForPayment: getRequisitesForPayment,
    hasValidRequisites: hasValidRequisites,
    validateRequisites: validateRequisites,
    saveRequisites: saveRequisites
  };

  console.info('[GostQr] Модуль платёжных QR-кодов ГОСТ загружен.');
})();
