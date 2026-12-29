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

  function hasValidRequisites(req) {
    return Boolean(
      req &&
      String(req.name || '').trim() &&
      String(req.personalAcc || '').trim() &&
      String(req.bankName || '').trim() &&
      String(req.bic || '').trim() &&
      String(req.payeeInn || '').trim()
    );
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
          '<div style="display:flex;gap:8px;">' +
            '<input class="input" name="payeeInn" required placeholder="ИНН получателя" value="' + esc(req.payeeInn || '') + '">' +
            '<input class="input" name="kpp" placeholder="КПП (если есть)" value="' + esc(req.kpp || '') + '">' +
          '</div>' +
          '<input class="input" name="personalAcc" required placeholder="Расчётный счёт (20 цифр)" value="' + esc(req.personalAcc || '') + '">' +
          '<div style="display:flex;gap:8px;">' +
            '<input class="input" name="bankName" required placeholder="Название банка" value="' + esc(req.bankName || '') + '">' +
            '<input class="input" name="bic" required placeholder="БИК банка" value="' + esc(req.bic || '') + '">' +
          '</div>' +
          '<input class="input" name="correspAcc" placeholder="Корр. счёт (необязательно)" value="' + esc(req.correspAcc || '') + '">' +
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
      if (!hasValidRequisites(req)) {
        if (window.VK && window.VK.notify) {
          window.VK.notify('Заполните обязательные поля реквизитов', 'warning');
        }
        return;
      }
      saveRequisites(req, payment && payment.id);
      renderQrView();
    });

    overlay.addEventListener('click', function (e) {
      if (e.target === overlay) close();
      var act = e.target.closest('[data-gost-action]');
      if (act) {
        var a = act.getAttribute('data-gost-action');
        if (a === 'close') close();
        if (a === 'edit-req') {
          content.innerHTML = requisitesFormHtml(getRequisitesForPayment(payment && payment.id));
        }
        if (a === 'mark-paid') {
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
    saveRequisites: saveRequisites
  };

  console.info('[GostQr] Модуль платёжных QR-кодов ГОСТ загружен.');
})();
