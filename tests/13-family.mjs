/**
 * МОЙ ПОРЯДОК — Этап 12.7: Семейный доступ (Shared Lists, PRO ONLY).
 *
 * Проверяемые инварианты:
 *   1. Free-пользователи не могут создавать семьи и вступать в них (PRO-gate);
 *   2. Создание семьи админом (Smith Family), генерация ссылки-приглашения;
 *   3. Вступление участника (User B) по ссылке в отдельном браузере;
 *   4. Eventual consistency синхронизация: общий платёж виден второму участнику;
 *   5. Обновление статуса вторым участником долетает до первого (latest wins);
 *   6. Удаление записи одним пользователем приводит к soft delete (tombstone) у другого;
 *   7. Приватность: личные задачи и документы не утекают в семейный обмен;
 *   8. Управление составом: админ может исключить участника, участник может выйти;
 *   9. В шапке #home отображается имя активной семьи;
 *  10. Консоль чистая от ошибок.
 */

import {
  open, resetAll, gotoSection, seed, setProTier, report, BASE
} from './harness.mjs';
import fs from 'node:fs';
import path from 'node:path';

const R = [];
const check = (name, pass, value) => R.push({ name, pass: !!pass, value });

// Общий семейный «файл» в памяти Node: тест подменяет localhost-канал
// /family/<key>, чтобы два браузера синхронизировались без бэкенда.
const familyStore = new Map();
async function routeFamily(page) {
  await page.route('**/family/*', async (route) => {
    const req = route.request();
    const key = decodeURIComponent(new URL(req.url()).pathname.split('/').pop() || '');
    if (req.method() === 'PUT') {
      familyStore.set(key, req.postData() || '');
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' });
    }
    if (req.method() === 'GET') {
      const body = familyStore.get(key);
      if (body == null) { return route.fulfill({ status: 204, body: '' }); }
      return route.fulfill({ status: 200, contentType: 'application/json', body });
    }
    return route.fulfill({ status: 405, body: '' });
  });
}

/* ================================================================
   1. v30: семейный доступ бесплатен для всех
   ================================================================ */
const { browser: browserA, ctx: ctxA, page: pageA, log: logA } = await open();
await routeFamily(pageA);
await pageA.goto(BASE + '/#home', { waitUntil: 'domcontentloaded' });
await resetAll(pageA);

await pageA.goto(BASE + '/#backup', { waitUntil: 'networkidle' });
await pageA.waitForTimeout(600);

// Вкладка «Ещё» содержит блок семьи
await pageA.click('[data-settings-tab="pro"]');
await pageA.waitForTimeout(200);

const v30Gate = await pageA.evaluate(() => {
  const vis = (sel) => {
    const el = document.querySelector(sel);
    return Boolean(el && el.offsetParent !== null);
  };
  return {
    createVisible: vis('[data-family-action="create"]'),
    isPro: window.ProManager ? window.ProManager.isPro() : null,
    hasBuy: Boolean(document.querySelector('[data-backup-action="buy-pro"]'))
  };
});

check('13.1.1 v30: форма создания семьи видна без покупки подписки',
  v30Gate.createVisible && !v30Gate.hasBuy, v30Gate);
check('13.1.2 v30: PRO-доступ открыт по умолчанию (все функции бесплатны)',
  v30Gate.isPro === true, v30Gate.isPro);

/* ================================================================
   2. USER A: Создание семьи "Smith Family" и платежа
   ================================================================ */
const createRes = await pageA.evaluate(async () => {
  const nameInput = document.querySelector('[data-family-input="name"]');
  if (nameInput) {
    nameInput.value = 'Smith Family';
    nameInput.dispatchEvent(new Event('input', { bubbles: true }));
  }
  const createBtn = document.querySelector('[data-family-action="create"]');
  if (createBtn) {
    createBtn.click();
  }
  await new Promise((r) => setTimeout(r, 600));

  const fam = await window.Family.activeFamily();
  const invite = fam ? await window.Family.inviteLink(fam) : '';
  const parsedInvite = invite ? window.Family.parseInviteUrl(invite) : null;
  return {
    isActive: window.Family.isActive(),
    name: window.Family.activeName(),
    isAdmin: window.Family.isAdmin(),
    sharedDataKey: fam ? fam.sharedDataKey : '',
    inviteLink: invite,
    parsedInvite: parsedInvite
  };
});

check('13.2.1 Семья создана, пользователь стал админом',
  createRes.isActive && createRes.name === 'Smith Family' && createRes.isAdmin, createRes);
check('13.2.2 Ссылка-приглашение содержит только одноразовый токен, без ключа семьи и данных администратора',
  Boolean(createRes.inviteLink && createRes.parsedInvite && createRes.parsedInvite.token &&
    !createRes.parsedInvite.key && !createRes.parsedInvite.snap && !createRes.parsedInvite.from &&
    !createRes.inviteLink.includes(createRes.sharedDataKey)),
  createRes);

// Проверяем отображение семьи в шапке #home
await pageA.goto(BASE + '/#home', { waitUntil: 'networkidle' });
await pageA.waitForTimeout(500);

const homeHeroFamily = await pageA.evaluate(() => {
  const el = document.querySelector('.home-hero__family');
  return {
    exists: !!el,
    text: el ? el.textContent.trim() : ''
  };
});

check('13.2.3 Шапка #home отображает название активной семьи с иконкой',
  homeHeroFamily.exists && homeHeroFamily.text.includes('Smith Family'), homeHeroFamily);

// Добавляем платёж "Интернет" (в категории Интернет по умолчанию familyScope='family')
const paymentAddRes = await pageA.evaluate(async () => {
  const data = {
    title: 'Интернет 500₽',
    amount: 50000,
    date: '2026-11-20',
    category: 'Интернет',
    status: 'pending'
  };
  window.Family.stampScope(data, 'payments', false);
  const id = await window.DB.add('payments', data);
  const pushRes = await window.Family.pushNow({ silent: true });
  return {
    id: id,
    scoped: data.familyScoped,
    scope: data.familyScope,
    pushOk: pushRes.ok
  };
});

check('13.2.4 Платёж категории «Интернет» помечен как семейный (familyScoped=true) и выгружен',
  paymentAddRes.id > 0 && paymentAddRes.scoped === true && paymentAddRes.scope === 'family' && paymentAddRes.pushOk,
  paymentAddRes);

/* ================================================================
   3. USER B (PRO, Browser 2): Вступление по ссылке-приглашению
   ================================================================ */
const { browser: browserB, ctx: ctxB, page: pageB, log: logB } = await open();
await routeFamily(pageB);
await pageB.goto(BASE + '/#home', { waitUntil: 'domcontentloaded' });
await resetAll(pageB);

// User B открывает приглашение и отправляет заявку — вступление только после одобрения администратора
const inviteUrl = createRes.inviteLink;
await pageB.goto(inviteUrl, { waitUntil: 'networkidle' });
await pageB.waitForTimeout(700);
const hadModal = await pageB.locator('[data-family-invite-confirm]').count();
if (hadModal) {
  await pageB.click('[data-invite-choice="accept"]');
}
await pageB.waitForTimeout(900);

const userBRequest = await pageB.evaluate(async () => {
  const fam = await window.Family.activeFamily();
  const pj = window.Family.pendingJoin ? window.Family.pendingJoin() : null;
  return { isActive: window.Family.isActive(), hasFamily: Boolean(fam), pending: Boolean(pj && pj.token) };
});
check('13.3.1 User B отправил заявку и НЕ вступил до одобрения администратора',
  hadModal === 1 && !userBRequest.isActive && userBRequest.pending, userBRequest);

const userARequests = await pageA.evaluate(async () => {
  await window.Family.syncNow({ silent: true });
  const reqs = window.Family.inviteRequests ? window.Family.inviteRequests() : [];
  return { count: reqs.length, name: reqs[0] ? reqs[0].name : '', token: reqs[0] ? reqs[0].token : '' };
});
check('13.3.2 Администратор увидел заявку на вступление после синхронизации',
  userARequests.count === 1 && Boolean(userARequests.token), userARequests);

const approveRes = await pageA.evaluate(async (token) => {
  return window.Family.approveJoinRequest(token);
}, userARequests.token);
check('13.3.3 Администратор одобрил заявку', approveRes.ok === true, approveRes);

const userBJoin = await pageB.evaluate(async () => {
  const checkRes = await window.Family.checkPendingJoin();
  const fam = await window.Family.activeFamily();
  const payments = await window.DB.getAll('payments');
  return {
    ok: checkRes.ok,
    message: checkRes.message,
    isActive: window.Family.isActive(),
    name: window.Family.activeName(),
    isAdmin: window.Family.isAdmin(),
    role: window.Family.myRole(),
    paymentsCount: payments.length,
    paymentTitle: payments[0] ? payments[0].title : '',
    paymentStatus: payments[0] ? payments[0].status : '',
    paymentScoped: payments[0] ? payments[0].familyScoped : false
  };
});

check('13.3.4 User B после одобрения вступил в семью как member',
  userBJoin.ok && userBJoin.isActive && userBJoin.name === 'Smith Family' &&
  userBJoin.isAdmin === false && userBJoin.role === 'member',
  userBJoin);
check('13.3.5 User B получил платёж «Интернет 500₽» со статусом pending',
  userBJoin.paymentsCount === 1 && userBJoin.paymentTitle === 'Интернет 500₽' && userBJoin.paymentStatus === 'pending',
  userBJoin);

const inviteLifecycle = await pageA.evaluate(async (token) => {
  const rec = await window.Family.readInviteRecord(token);
  const parsedExpired = window.Family.parseInviteUrl(
    window.location.origin + '/#family-invite?invite=' + token + '&exp=1');
  return {
    status: rec && rec.status,
    payloadCleared: rec && rec.payload === null,
    expired: parsedExpired && parsedExpired.expired
  };
}, userARequests.token);
check('13.3.6 Приглашение одноразовое (consumed после вступления) и срок действия проверяется',
  inviteLifecycle.status === 'consumed' && inviteLifecycle.payloadCleared === true &&
  inviteLifecycle.expired === true, inviteLifecycle);

const tamperRes = await pageB.evaluate(async () => {
  const fam = await window.Family.activeFamily();
  const me = window.Family.myUserId();
  const adminId = fam.adminUserId;
  const tampered = fam.members.map((m) => Object.assign({}, m, { role: m.userId === me ? 'admin' : 'member' }));
  await window.DB.update('families', fam.id, { adminUserId: me, members: tampered });
  const after = await window.Family.activeFamily(true);
  const removeRes = await window.Family.removeMember(adminId);
  const transferRes = await window.Family.transferAdmin(adminId);
  return {
    restoredAdmin: after.adminUserId === adminId,
    role: window.Family.myRole(),
    isAdmin: window.Family.isAdmin(),
    removeOk: removeRes.ok,
    transferOk: transferRes.ok
  };
});
check('13.3.7 7733817: подмена ролей/администратора в IndexedDB не даёт удалять участников и менять роли',
  tamperRes.restoredAdmin && tamperRes.role === 'member' && tamperRes.isAdmin === false &&
  tamperRes.removeOk === false && tamperRes.transferOk === false, tamperRes);

// Проверяем отображение иконки 👥 в списке платежей User B
await pageB.goto(BASE + '/#payments', { waitUntil: 'networkidle' });
await pageB.waitForTimeout(600);

const userBPaymentsUI = await pageB.evaluate(() => {
  const card = document.querySelector('.payment-card');
  const flag = card ? card.querySelector('.family-flag') : null;
  return {
    hasCard: !!card,
    hasFlag: !!flag,
    flagText: flag ? flag.textContent.trim() : ''
  };
});

check('13.3.3 В списке платежей User B отображается карточка со значком 👥',
  userBPaymentsUI.hasCard && userBPaymentsUI.hasFlag && userBPaymentsUI.flagText === '👥',
  userBPaymentsUI);

/* ================================================================
   4. USER B: Оплата платежа → USER A: Синхронизация и подтверждение
   ================================================================ */
const userBPayRes = await pageB.evaluate(async () => {
  const payments = await window.DB.getAll('payments');
  const p = payments[0];
  await window.DB.update('payments', p.id, { status: 'paid', updatedAt: new Date().toISOString() });
  const pushRes = await window.Family.pushNow({ silent: true });
  return { pushOk: pushRes.ok };
});

check('13.4.1 User B перевёл платёж в paid и выгрузил изменения', userBPayRes.pushOk, userBPayRes);

// User A забирает изменения
const userASyncRes = await pageA.evaluate(async () => {
  const pullRes = await window.Family.pullNow({ force: true, silent: true });
  const payments = await window.DB.getAll('payments');
  return {
    pullOk: pullRes.ok,
    status: payments[0] ? payments[0].status : null
  };
});

check('13.4.2 User A после синхронизации видит статус paid (latest wins)',
  userASyncRes.pullOk && userASyncRes.status === 'paid', userASyncRes);

/* ================================================================
   5. USER A: Удаление платежа → USER B: Soft delete (исчезновение)
   ================================================================ */
const userADeleteRes = await pageA.evaluate(async () => {
  const payments = await window.DB.getAll('payments');
  const p = payments[0];
  await window.DB.delete('payments', p.id);
  const pushRes = await window.Family.pushNow({ silent: true });
  return { pushOk: pushRes.ok };
});

check('13.5.1 User A удалил платёж и выгрузил tombstone', userADeleteRes.pushOk, userADeleteRes);

// User B забирает удаление
const userBDeleteRes = await pageB.evaluate(async () => {
  const pullRes = await window.Family.pullNow({ force: true, silent: true });
  const allInDb = await window.DB.getAll('payments');
  const activeInDb = allInDb.filter((x) => !window.FamilyUI.isHidden(x));
  return {
    pullOk: pullRes.ok,
    stats: pullRes.stats,
    allCount: allInDb.length,
    activeCount: activeInDb.length,
    isSoftDeleted: allInDb[0] ? allInDb[0].deleted === true : false
  };
});

check('13.5.2 User B после синхронизации: запись soft-deleted, в активном списке 0',
  userBDeleteRes.pullOk && userBDeleteRes.activeCount === 0 && userBDeleteRes.isSoftDeleted,
  userBDeleteRes);

/* ================================================================
   6. PRIVACY: Личные записи не утекают в семейный обмен
   ================================================================ */
const privacyRes = await pageB.evaluate(async () => {
  // семейный доступ в v30 не требует включения PRO-режима
  // User B создаёт личную задачу
  const taskData = {
    title: 'Купить подарок маме',
    completed: false,
    priority: 'medium',
    familyScope: 'personal',
    familyScoped: false
  };
  window.Family.stampScope(taskData, 'tasks', false);
  const id = await window.DB.add('tasks', taskData);
  const pushRes = await window.Family.pushNow({ silent: true });
  return { id: id, pushOk: pushRes.ok, scope: taskData.familyScope };
});

check('13.6.1 User B создал личную задачу с familyScope: personal',
  privacyRes.id > 0 && privacyRes.scope === 'personal', privacyRes);

// User A синхронизируется и проверяет задачи
const userACheckPrivacy = await pageA.evaluate(async () => {
  await window.Family.pullNow({ force: true, silent: true });
  const tasks = await window.DB.getAll('tasks');
  return {
    tasksCount: tasks.length,
    titles: tasks.map((t) => t.title)
  };
});

check('13.6.2 Личная задача User B НЕ попала к User A (приватность сохранена)',
  userACheckPrivacy.tasksCount === 0 && !userACheckPrivacy.titles.includes('Купить подарок маме'),
  userACheckPrivacy);

/* ================================================================
   7. MEMBER MANAGEMENT: Просмотр участников, выход и удаление
   ================================================================ */
const memberRowsCheck = await pageA.evaluate(() => {
  const members = window.Family.memberRows();
  return {
    count: members.length,
    adminExists: members.some((m) => m.role === 'admin' && m.isMe),
    memberExists: members.some((m) => m.role === 'member' && !m.isMe)
  };
});

check('13.7.1 Список участников семьи у админа содержит организатора и участника',
  memberRowsCheck.count === 2 && memberRowsCheck.adminExists && memberRowsCheck.memberExists,
  memberRowsCheck);

// User B покидает семью
const userBLeaveRes = await pageB.evaluate(async () => {
  const leaveRes = await window.Family.leave();
  return {
    ok: leaveRes.ok,
    isActive: window.Family.isActive()
  };
});

check('13.7.2 User B успешно покинул семью (активная семья сброшена)',
  userBLeaveRes.ok && userBLeaveRes.isActive === false, userBLeaveRes);

// User A забирает обновлённый список участников
const userASyncMembers = await pageA.evaluate(async () => {
  await window.Family.pullNow({ force: true, silent: true });
  const fam = await window.Family.activeFamily(true);
  return {
    membersCount: fam ? fam.members.length : 0
  };
});

check('13.7.3 User A после выхода участника видит обновлённый состав (1 участник)',
  userASyncMembers.membersCount === 1, userASyncMembers);

/* ================================================================
   8. КОНСОЛЬ И ЗАВЕРШЕНИЕ
   ================================================================ */
const cleanConsoleA = logA().filter((m) => !/DevTools|Download the React/i.test(m));
const cleanConsoleB = logB().filter((m) => !/DevTools|Download the React/i.test(m));

check('13.8 Консоль обоих браузеров чиста от ошибок',
  cleanConsoleA.length === 0 && cleanConsoleB.length === 0,
  { logA: cleanConsoleA, logB: cleanConsoleB });

await browserA.close();
await browserB.close();

// Отчёт
report('Семейный доступ (12.7)', R);
