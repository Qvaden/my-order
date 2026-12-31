/**
 * МОЙ ПОРЯДОК — Налоговый вычет и Годовой архив платежей (PRO)
 *
 * Формирует официальную справку-реестр оплат ЖКУ и налогов за год
 * для подачи декларации 3-НДФЛ на налоговый вычет или отчёта перед арендодателем.
 *
 * Экспортирует window.TaxDeduction
 */

(function () {
  'use strict';

  function isPro() {
    return Boolean(window.ProManager && window.ProManager.isPro && window.ProManager.isPro());
  }

  /** Экранирование пользовательских строк в HTML (XSS). */
  function esc(v) {
    return String(v === null || v === undefined ? '' : v)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  /**
   * Относится ли платёж к расходам на жильё и ЖКУ для справки 3-НДФЛ.
   * «Личные», «Подписки», «Кредиты» и прочие категории сюда не входят
   * (отчёт VK Testers 7733353: билет в кино больше не попадает в справку).
   * @param {Object} p
   * @returns {boolean}
   */
  function isHousingPayment(p) {
    var category = String((p && p.category) || '').toLowerCase();
    if (!category) { return false; }
    return /коммунальн|жку|жкх|жиль|квартплат|капремонт/.test(category);
  }

  function getPaidYear(year) {
    var targetYear = String(year || new Date().getFullYear());
    return window.DB.getAll('payments').then(function (all) {
      return {
        year: targetYear,
        payments: (all || []).filter(function (p) {
          return p.status === 'paid' && p.date && p.date.indexOf(targetYear) === 0 &&
            isHousingPayment(p);
        })
      };
    });
  }

  /**
   * Скачивает PDF через Blob-ссылку: работает и в вебвью/iframe ВКонтакте,
   * где doc.save() и window.print() могут быть недоступны (баг 7731852).
   */
  function downloadPdf(doc, fileName) {
    // 7733573: внутри VK — через нативный мост скачивания,
    // обычная blob-ссылка в мобильном клиенте не сохранялась.
    return new Promise(function (resolve) {
      try {
        var blob = doc.output('blob');
        var url = URL.createObjectURL(blob);

        function anchorDownload() {
          var a = document.createElement('a');
          a.href = url;
          a.download = fileName;
          a.style.display = 'none';
          document.body.appendChild(a);
          a.click();
          setTimeout(function () {
            if (a.parentNode) { a.parentNode.removeChild(a); }
            URL.revokeObjectURL(url);
          }, 2000);
          resolve({ ok: true, cancelled: false });
        }

        if (window.VK && typeof window.VK.isVK === 'function' && window.VK.isVK() &&
            typeof window.VK.downloadFileResult === 'function') {
          window.VK.downloadFileResult(url, fileName).then(function (res) {
            if (res && res.ok) {
              setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
              resolve({ ok: true, cancelled: false });
              return;
            }
            if (res && res.cancelled) {
              URL.revokeObjectURL(url);
              resolve({ ok: false, cancelled: true });
              return;
            }
            anchorDownload();
          });
          return;
        }

        anchorDownload();
      } catch (e) {
        try {
          doc.save(fileName);
          resolve({ ok: true, cancelled: false });
        } catch (e2) {
          resolve({ ok: false, cancelled: false });
        }
      }
    });
  }

  /**
   * Генерирует PDF-справку (А4, книжная) с таблицей платежей.
   * @param {string} year
   * @returns {Promise<string>} имя файла
   */
  function generateTaxPdf(year) {
    var deps = [];
    if (window.Lazy && window.Lazy.loadPdfKit) {
      deps.push(window.Lazy.loadPdfKit());
    } else if (!(window.jspdf && window.jspdf.jsPDF)) {
      return Promise.reject(new Error('Библиотека PDF не загружена'));
    }
    return Promise.all([getPaidYear(year)].concat(deps)).then(function (res) {
      var data = res[0];
      var ctor = window.jspdf && (window.jspdf.jsPDF || window.jspdf);
      if (typeof ctor !== 'function') { throw new Error('PDF недоступен'); }
      var doc = new ctor({ unit: 'pt', format: 'a4', orientation: 'portrait' });
      var font = window.PdfFontCyrillic;
      if (font && font.base64) {
        doc.addFileToVFS(font.fileName, font.base64);
        doc.addFont(font.fileName, font.family, 'normal');
        doc.setFont(font.family, 'normal');
      }
      doc.setTextColor(0);
      var M = 40, W = 595.28, H = 841.89, BOTTOM = H - 60;
      var totalKop = 0;
      data.payments.forEach(function (p) { totalKop += (p.amount || 0); });
      var totalRub = totalKop / 100;

      doc.setFontSize(15);
      doc.text('Справка-реестр расходов на оплату жилья и ЖКУ', M, M + 12);
      doc.setFontSize(9);
      doc.text('Отчётный период: 01.01.' + data.year + ' — 31.12.' + data.year, M, M + 28);
      doc.setLineWidth(1);
      doc.line(M, M + 36, W - M, M + 36);
      var y = M + 50;

      // 7733552: увеличенный запас по ширине и более широкое «Назначение»,
      // чтобы категория не наезжала на текст платежа.
      var cols = [
        { t: '№', w: 22, a: 'left' },
        { t: 'Дата', w: 56, a: 'left' },
        { t: 'Назначение платежа', w: 196, a: 'left' },
        { t: 'Категория', w: 104, a: 'left' },
        { t: 'Сумма', w: (W - M * 2) - 378, a: 'right' }
      ];

      function fit(text, maxW, size) {
        var value = String(text);
        var sz = size || 8.5;
        doc.setFontSize(sz);
        var safe = value.length * sz * 0.72 + 4;
        if (safe <= maxW && doc.getTextWidth(value) <= maxW) { return value; }
        var cut = value.length;
        while (cut > 1 && (cut * sz * 0.72 + 4 > maxW || doc.getTextWidth(value.slice(0, cut) + '…') > maxW)) {
          cut--;
        }
        return value.slice(0, cut) + '…';
      }

      function header(yy) {
        doc.setFontSize(8);
        var x = M;
        cols.forEach(function (c) {
          doc.text(fit(c.t.toUpperCase(), c.w - 6, 8), c.a === 'right' ? x + c.w - 4 : x + 3, yy + 12,
            { align: c.a === 'right' ? 'right' : 'left' });
          x += c.w;
        });
        doc.setLineWidth(0.8);
        doc.line(M, yy + 17, W - M, yy + 17);
        return yy + 20;
      }

      y = header(y);
      data.payments.forEach(function (p, idx) {
        if (y + 16 > BOTTOM) {
          doc.addPage();
          y = header(M);
        }
        var rub = ((p.amount || 0) / 100).toLocaleString('ru-RU', { minimumFractionDigits: 2 });
        var vals = [String(idx + 1), p.date || '—', p.title || 'Платёж', p.category || 'ЖКУ', rub + ' ₽'];
        var x = M;
        doc.setFontSize(8.5);
        vals.forEach(function (v, ci) {
          var c = cols[ci];
          var txt = fit(v, c.w - 6, 8.5);
          doc.text(txt, c.a === 'right' ? x + c.w - 4 : x + 3, y + 10,
            { align: c.a === 'right' ? 'right' : 'left' });
          x += c.w;
        });
        doc.setDrawColor(210);
        doc.setLineWidth(0.4);
        doc.line(M, y + 15, W - M, y + 15);
        doc.setDrawColor(0);
        y += 16;
      });
      if (!data.payments.length) {
        doc.setFontSize(9);
        doc.text('Нет оплаченных счетов за этот год', M, y + 12);
        y += 20;
      }

      if (y + 70 > BOTTOM) { doc.addPage(); y = M; }
      y += 16;
      doc.setLineWidth(0.8);
      doc.rect(M, y, W - M * 2, 52);
      doc.setFontSize(10);
      doc.text('ИТОГО ОПЛАЧЕНО ЗА ' + data.year + ' Г.: ' +
        totalRub.toLocaleString('ru-RU', { minimumFractionDigits: 2 }) + ' ₽', M + 8, y + 20);
      doc.setFontSize(9);
      doc.text('Потенциальный налоговый вычет (13%): ' +
        Math.round(totalRub * 0.13).toLocaleString('ru-RU') + ' ₽', M + 8, y + 38);

      var pages = doc.internal.getNumberOfPages();
      for (var i = 1; i <= pages; i++) {
        doc.setPage(i);
        doc.setFontSize(7.5);
        doc.setTextColor(120);
        doc.text('«Мой Порядок» · справка сформирована автоматически', M, H - 28);
        doc.text('Стр. ' + i + ' из ' + pages, W - M, H - 28, { align: 'right' });
      }

      var fileName = 'spravka_ZhKU_' + data.year + '.pdf';
      return downloadPdf(doc, fileName).then(function (res) {
        if (!res || !res.ok) {
          var cancelErr = new Error(res && res.cancelled ? 'Скачивание отменено' : 'Не удалось сохранить PDF');
          if (res && res.cancelled) { cancelErr.cancelled = true; }
          throw cancelErr;
        }
        return fileName;
      });
    });
  }

  function generateTaxReportHtml(year) {
    if (!window.DB) return Promise.reject(new Error('База данных не готова'));

    var targetYear = year || new Date().getFullYear();

    return window.DB.getAll('payments').then(function (all) {
      var paidYear = (all || []).filter(function (p) {
        return p.status === 'paid' && p.date && p.date.indexOf(String(targetYear)) === 0 &&
          isHousingPayment(p);
      });

      var totalKopecks = 0;
      for (var i = 0; i < paidYear.length; i++) {
        totalKopecks += (paidYear[i].amount || 0);
      }

      var totalRubles = (totalKopecks / 100);
      var taxReturn13 = Math.round(totalRubles * 0.13);

      var rowsHtml = paidYear.map(function (p, idx) {
        var rub = ((p.amount || 0) / 100).toLocaleString('ru-RU', { minimumFractionDigits: 2 });
        return '<tr>' +
          '<td style="padding:10px 12px;border-bottom:1px solid #e2e8f0;text-align:center;color:#1e293b;">' + (idx + 1) + '</td>' +
          '<td style="padding:10px 12px;border-bottom:1px solid #e2e8f0;color:#1e293b;">' + esc(p.date || '—') + '</td>' +
          '<td style="padding:10px 12px;border-bottom:1px solid #e2e8f0;color:#0f172a;overflow-wrap:anywhere;word-break:break-word;"><strong>' + esc(p.title || 'Платёж') + '</strong></td>' +
          '<td style="padding:10px 12px;border-bottom:1px solid #e2e8f0;color:#334155;overflow-wrap:anywhere;">' + esc(p.category || 'ЖКУ') + '</td>' +
          '<td style="padding:10px 12px;border-bottom:1px solid #e2e8f0;text-align:right;font-weight:700;color:#0f172a;">' + rub + ' ₽</td>' +
        '</tr>';
      }).join('');

      var contentHtml =
        '<div class="header" style="border-bottom:2px solid #0f172a;padding-bottom:16px;margin-bottom:24px;">' +
          '<h1 class="title" style="font-size:22px;font-weight:800;text-transform:uppercase;margin:0 0 8px 0;color:#0f172a;letter-spacing:0.02em;">Справка-реестр расходов на оплату жилья и ЖКУ</h1>' +
          '<div class="meta" style="font-size:13px;color:#64748b;">Отчётный период: 01.01.' + targetYear + ' — 31.12.' + targetYear + ' · Сформировано в сервисе «Мой Порядок»</div>' +
        '</div>' +
        '<table style="width:100%;max-width:100%;table-layout:fixed;border-collapse:collapse;margin-top:16px;font-size:13px;background:transparent;">' +
          '<thead>' +
            '<tr>' +
              '<th style="width:40px;text-align:center;background:#f8fafc;padding:10px 12px;border-bottom:2px solid #cbd5e1;color:#0f172a;font-weight:700;">№</th>' +
              '<th style="width:110px;background:#f8fafc;padding:10px 12px;border-bottom:2px solid #cbd5e1;color:#0f172a;font-weight:700;">Дата</th>' +
              '<th style="background:#f8fafc;padding:10px 12px;border-bottom:2px solid #cbd5e1;color:#0f172a;font-weight:700;">Назначение платежа</th>' +
              '<th style="width:140px;background:#f8fafc;padding:10px 12px;border-bottom:2px solid #cbd5e1;color:#0f172a;font-weight:700;">Категория</th>' +
              '<th style="width:130px;text-align:right;background:#f8fafc;padding:10px 12px;border-bottom:2px solid #cbd5e1;color:#0f172a;font-weight:700;">Сумма</th>' +
            '</tr>' +
          '</thead>' +
          '<tbody>' +
            (rowsHtml || '<tr><td colspan="5" style="text-align:center;padding:28px 16px;color:#64748b;font-style:italic;">Нет оплаченных счетов за этот год</td></tr>') +
          '</tbody>' +
        '</table>' +
        '<div class="summary-box" style="margin-top:32px;padding:20px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:12px;">' +
          '<div class="summary-total" style="font-size:16px;font-weight:800;color:#0f172a;">ИТОГО ОПЛАЧЕНО ЗА ' + targetYear + ' Г.: ' + totalRubles.toLocaleString('ru-RU', { minimumFractionDigits: 2 }) + ' ₽</div>' +
          '<div class="tax-hint" style="font-size:14px;font-weight:700;color:#16a34a;">Потенциальный налоговый вычет (13%): ' + taxReturn13.toLocaleString('ru-RU') + ' ₽</div>' +
        '</div>' +
        '<div class="stamp" style="margin-top:40px;border-top:1px dashed #94a3b8;padding-top:16px;font-size:12px;color:#64748b;text-align:center;">✓ Электронный реестр подтверждённых транзакций · МОЙ ПОРЯДОК: ПЛАТЕЖИ И ДЕЛА</div>';

      var fullHtml = '<!DOCTYPE html>' +
        '<html lang="ru">' +
        '<head>' +
          '<meta charset="UTF-8">' +
          '<title>Справка о расходах на ЖКУ за ' + targetYear + ' год</title>' +
          '<style>' +
            'body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; padding: 40px; color: #0f172a; background: #ffffff; line-height: 1.5; }' +
            '.header { border-bottom: 2px solid #0f172a; padding-bottom: 16px; margin-bottom: 24px; }' +
            '.title { font-size: 22px; font-weight: bold; text-transform: uppercase; margin: 0 0 8px 0; color: #0f172a; }' +
            '.meta { font-size: 13px; color: #64748b; }' +
            'table { width: 100%; max-width: 100%; table-layout: fixed; border-collapse: collapse; margin-top: 16px; font-size: 13px; }' +
            'th { background: #f8fafc; padding: 10px 12px; border-bottom: 2px solid #cbd5e1; text-align: left; color: #0f172a; overflow-wrap: anywhere; }' +
            'td { padding: 8px 12px; border-bottom: 1px solid #e2e8f0; color: #1e293b; overflow-wrap: anywhere; word-break: break-word; }' +
            '.summary-box { margin-top: 32px; padding: 20px; background: #f8fafc; border-radius: 8px; display: flex; justify-content: space-between; align-items: center; border: 1px solid #e2e8f0; }' +
            '.summary-total { font-size: 16px; font-weight: bold; color: #0f172a; }' +
            '.tax-hint { font-size: 14px; font-weight: 600; color: #16a34a; }' +
            '.stamp { margin-top: 40px; border-top: 1px dashed #94a3b8; padding-top: 16px; font-size: 12px; color: #64748b; text-align: center; }' +
          '</style>' +
        '</head>' +
        '<body>' +
          contentHtml +
          '<script>window.onload = function() { window.print(); };<\/script>' +
        '</body>' +
        '</html>';

      return fullHtml;
    });
  }

  function openTaxReport(year) {
    if (!isPro()) {
      if (window.Backup && window.Backup.openBuyProModal) {
        window.Backup.openBuyProModal('Формирование годовых отчётов и справок для налогового вычета доступно в тарифе PRO.');
      } else if (window.VK && window.VK.notify) {
        window.VK.notify('Справка для налогового вычета доступна в PRO', 'info');
      }
      return;
    }

    if (window.Lazy && window.Lazy.loadStyle) {
      window.Lazy.loadStyle('print').catch(function () {});
    }

    generateTaxReportHtml(year).then(function (html) {
      var prevHost = document.getElementById('tax-deduction-print-host');
      if (prevHost && prevHost.parentNode) {
        prevHost.parentNode.removeChild(prevHost);
      }

      // Извлекаем тело документа без обрамления <!DOCTYPE html> и <script>
      var bodyMatch = html.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
      var innerBody = bodyMatch ? bodyMatch[1].replace(/<script[\s\S]*?<\/script>/gi, '') : html;

      var host = document.createElement('div');
      host.id = 'tax-deduction-print-host';
      host.className = 'print-host';
      host.innerHTML =
        '<div class="print-host__bar">' +
          '<div class="print-host__actions" style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;">' +
            '<button type="button" class="btn btn--primary" data-tax-action="pdf">Скачать PDF</button>' +
            '<button type="button" class="btn btn--secondary" data-tax-action="print">Печать</button>' +
            '<button type="button" class="btn btn--secondary" data-tax-action="close">Закрыть</button>' +
          '</div>' +
          '<span class="print-host__hint" data-tax-status>PDF сохраняется файлом — работает в приложении ВКонтакте.</span>' +
        '</div>' +
        '<div class="print-host__paper" style="background:#FFFFFF !important;color:#0F172A !important;">' +
          innerBody +
        '</div>';

      document.body.appendChild(host);
      document.body.classList.add('printing-mode');

      function close() {
        window.removeEventListener('keydown', onKeyDown);
        if (host && host.parentNode) host.parentNode.removeChild(host);
        document.body.classList.remove('printing-mode');
      }

      function onKeyDown(e) {
        if (e.key === 'Escape') close();
      }
      window.addEventListener('keydown', onKeyDown);

      host.addEventListener('click', function (e) {
        if (e.target === host) close();
      });

      var statusEl = host.querySelector('[data-tax-status]');
      var pdfBtn = host.querySelector('[data-tax-action="pdf"]');
      if (pdfBtn) {
        pdfBtn.addEventListener('click', function () {
          if (pdfBtn.disabled) { return; }
          pdfBtn.disabled = true;
          generateTaxPdf(year).then(function (fileName) {
            if (statusEl) { statusEl.textContent = 'Файл сохранён: ' + fileName; }
            if (window.VK && window.VK.notify) {
              window.VK.notify('Файл сохранён: ' + fileName, 'success');
            }
          }).catch(function (err) {
            if (err && err.cancelled) {
              if (statusEl) { statusEl.textContent = 'Скачивание отменено.'; }
              if (window.VK && window.VK.notify) { window.VK.notify('Скачивание отменено', 'info'); }
              return;
            }
            if (statusEl) { statusEl.textContent = 'Не удалось сохранить PDF: ' + (err && err.message || err); }
            if (window.VK && window.VK.notify) { window.VK.notify('Не удалось сохранить PDF', 'error'); }
          }).then(function () { pdfBtn.disabled = false; });
        });
      }

      var printBtn = host.querySelector('[data-tax-action="print"]');
      if (printBtn) {
        printBtn.addEventListener('click', function () {
          try { window.print(); } catch (e) {
            if (window.VK && window.VK.notify) { window.VK.notify('Печать недоступна — скачайте PDF', 'error'); }
          }
        });
      }

      var closeBtn = host.querySelector('[data-tax-action="close"]');
      if (closeBtn) {
        closeBtn.addEventListener('click', close);
      }
    });
  }

  window.TaxDeduction = {
    generateHtml: generateTaxReportHtml,
    generatePdf: generateTaxPdf,
    openReport: openTaxReport
  };
})();
