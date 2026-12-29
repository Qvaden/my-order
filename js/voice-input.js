/**
 * МОЙ ПОРЯДОК — Голосовой ввод дел, платежей и показаний (Voice Input)
 *
 * Распознавание русской речи через SpeechRecognition API:
 * «Свет 340», «Интернет 650 до 25», «Купить фильтр для воды»
 *
 * Экспортирует window.VoiceInput
 */

(function () {
  'use strict';

  var recognition = null;
  var isRecording = false;

  function getSpeechClass() {
    return window.SpeechRecognition || window.webkitSpeechRecognition || null;
  }

  function isSupported() {
    return Boolean(getSpeechClass());
  }

  /** Показывает сообщение пользователю в любом окружении (баг 7731883) */
  function notifyUser(message, type) {
    if (window.VK && typeof window.VK.notify === 'function') {
      try { window.VK.notify(message, type || 'info', 4200); return; } catch (e) {}
    }
    if (typeof window.showToast === 'function') {
      try { window.showToast(message, type || 'info'); return; } catch (e) {}
    }
    if (type === 'error') {
      try { alert(message); } catch (e) {}
    }
  }

  function resetButton(triggerBtn) {
    isRecording = false;
    if (triggerBtn) {
      triggerBtn.classList.remove('is-listening');
      triggerBtn.innerHTML = '🎙️';
      triggerBtn.setAttribute('title', 'Голосовой ввод');
      triggerBtn.removeAttribute('aria-busy');
    }
  }

  /**
   * Запрашивает доступ к микрофону, если браузер это умеет. Нужен, чтобы
   * на iOS/в WebView VK пользователь увидел системный запрос, даже когда
   * SpeechRecognition недоступен (баг 7731883).
   * @returns {Promise<boolean>}
   */
  function requestMicPermission() {
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
      return Promise.resolve(false);
    }
    return navigator.mediaDevices.getUserMedia({ audio: true }).then(function (stream) {
      try {
        stream.getTracks().forEach(function (t) { t.stop(); });
      } catch (e) {}
      return true;
    }).catch(function () {
      return false;
    });
  }

  function toggleRecord(targetInput, triggerBtn) {
    var Speech = getSpeechClass();
    if (!Speech) {
      if (triggerBtn) { triggerBtn.setAttribute('aria-busy', 'true'); }
      requestMicPermission().then(function (micOk) {
        if (triggerBtn) { triggerBtn.removeAttribute('aria-busy'); }
        if (!micOk) {
          notifyUser('Разрешите доступ к микрофону в настройках браузера или устройства, затем повторите.', 'error');
        } else {
          notifyUser('Распознавание речи не поддерживается в этом браузере VK. Введите текст вручную.', 'info');
        }
      });
      return;
    }

    if (isRecording && recognition) {
      recognition.stop();
      return;
    }

    try {
      recognition = new Speech();
      recognition.lang = 'ru-RU';
      recognition.interimResults = false;
      recognition.maxAlternatives = 1;

      recognition.onstart = function () {
        isRecording = true;
        if (triggerBtn) {
          triggerBtn.classList.add('is-listening');
          triggerBtn.innerHTML = '🔴';
          triggerBtn.setAttribute('title', 'Идёт запись... Говорите');
        }
        try {
          if (window.VK && window.VK.taptic) {
            window.VK.taptic('impact', 'medium');
          }
        } catch (e) {}
      };

      recognition.onresult = function (event) {
        if (!event.results || !event.results[0] || !event.results[0][0]) return;
        var text = event.results[0][0].transcript;
        if (text && targetInput) {
          targetInput.value = text;
          targetInput.dispatchEvent(new Event('input', { bubbles: true }));
          targetInput.focus();

          try {
            if (window.VK && window.VK.taptic) {
              window.VK.taptic('notification', 'success');
            }
          } catch (e) {}

          // Если распознано четко — через секунду автоматически сохраняем
          setTimeout(function () {
            var box = targetInput.closest('[data-quick-box]');
            var saveBtn = box ? box.querySelector('[data-quick-btn]') : null;
            if (saveBtn && targetInput.value.trim() === text) {
              saveBtn.click();
            }
          }, 800);
        }
      };

      recognition.onerror = function (event) {
        var code = event && event.error ? String(event.error) : 'unknown';
        console.warn('[VoiceInput] Ошибка распознавания:', code);
        if (code === 'not-allowed' || code === 'service-not-allowed' || code === 'audio-capture') {
          notifyUser('Разрешите доступ к микрофону в настройках устройства', 'error');
        } else if (code === 'no-speech') {
          notifyUser('Речь не распознана. Попробуйте ещё раз.', 'info');
        } else if (code === 'network') {
          notifyUser('Нет связи с сервисом распознавания речи. Попробуйте позже или введите текст.', 'error');
        } else {
          notifyUser('Не удалось распознать речь. Введите текст вручную.', 'error');
        }
        resetButton(triggerBtn);
      };

      recognition.onend = function () {
        resetButton(triggerBtn);
      };

      recognition.start();
    } catch (err) {
      console.error('[VoiceInput] Старт не удался:', err);
      resetButton(triggerBtn);
      notifyUser('Не удалось запустить микрофон. Проверьте разрешение и попробуйте снова.', 'error');
    }
  }

  // Делегированный обработчик для всех кнопок микрофона
  document.addEventListener('click', function (e) {
    var voiceBtn = e.target.closest('[data-voice-btn]');
    if (!voiceBtn) return;

    var box = voiceBtn.closest('[data-quick-box]');
    var input = box ? box.querySelector('[data-quick-input]') : document.querySelector('[data-quick-input]');
    toggleRecord(input, voiceBtn);
  });

  window.VoiceInput = {
    isSupported: isSupported,
    toggle: toggleRecord
  };
})();
