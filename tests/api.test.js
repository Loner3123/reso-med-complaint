const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../create-app');

/**
 * Создаёт потокобезопасную in-memory заглушку пула mysql2 для модульного тестирования маршрутов.
 */
function createInMemoryPool() {
  const clients = [
    {
      id: 1,
      last_name: 'Иванов',
      first_name: 'Пётр',
      middle_name: 'Сергеевич',
      birth_date: '1988-04-12',
      phone: '+7 (912) 345-67-89',
      email: 'ivanov@mail.ru',
      oms_policy: '5900000000000001',
      region: 'Пермский край',
      registration_address: 'г. Пермь, ул. Ленина, д. 1, кв. 2'
    }
  ];
  const appeals = [];
  let nextClientId = 2;
  let nextAppealId = 1;

  return {
    clients,
    appeals,
    async query(sql, params = []) {
      const normalized = sql.replace(/\s+/g, ' ').trim();

      if (normalized.startsWith('SELECT 1')) {
        return [[{ ok: 1 }]];
      }

      if (normalized.includes('FROM registered_clients WHERE oms_policy = ?')) {
        const found = clients.filter((c) => c.oms_policy === params[0]);
        return [found];
      }

      if (normalized.startsWith('INSERT INTO registered_clients')) {
        const [
          last_name,
          first_name,
          middle_name,
          birth_date,
          phone,
          email,
          oms_policy,
          region,
          registration_address
        ] = params;
        const id = nextClientId++;
        clients.push({
          id,
          last_name,
          first_name,
          middle_name,
          birth_date,
          phone,
          email,
          oms_policy,
          region,
          registration_address
        });
        return [{ insertId: id }];
      }

      if (normalized.startsWith('INSERT INTO client_appeals')) {
        const id = nextAppealId++;
        appeals.push({
          id,
          appeal_number: params[0],
          client_id: params[1],
          oms_policy: params[7],
          medical_org: params[10],
          event_date: params[12],
          category: params[14],
          description: params[15],
          requirements: params[16],
          attachments: params[17],
          response_method: params[18],
          status: 'Зарегистрировано',
          created_at: new Date().toISOString()
        });
        return [{ insertId: id }];
      }

      if (normalized.includes('FROM client_appeals WHERE appeal_number = ? AND oms_policy = ?')) {
        const found = appeals.filter(
          (a) => a.appeal_number === params[0] && a.oms_policy === params[1]
        );
        return [found];
      }

      throw new Error(`Неподдерживаемый SQL-запрос в тесте: ${normalized}`);
    }
  };
}

async function startTestServer() {
  const pool = createInMemoryPool();
  const app = createApp({
    getDbPool: () => pool,
    ensureDbReady: null
  });

  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const { port } = server.address();
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    pool,
    close: () => new Promise((resolve) => server.close(resolve))
  };
}

test('HTML-страницы «Подать жалобу» и «Регистрация» отдаются корректно', async () => {
  const srv = await startTestServer();
  try {
    const indexRes = await fetch(`${srv.baseUrl}/`);
    assert.equal(indexRes.status, 200);
    const indexHtml = await indexRes.text();
    assert.match(indexHtml, /Подать жалобу/);
    assert.match(indexHtml, /Как оформить полис/);

    const regRes = await fetch(`${srv.baseUrl}/register.html`);
    assert.equal(regRes.status, 200);
    const regHtml = await regRes.text();
    assert.match(regHtml, /Регистрация нового клиента/);
  } finally {
    await srv.close();
  }
});

test('Проверка полиса ОМС: валидация, зарегистрированный и незарегистрированный клиент', async () => {
  const srv = await startTestServer();
  try {
    const badRes = await fetch(`${srv.baseUrl}/api/clients/check?policy=123`);
    assert.equal(badRes.status, 400);

    const foundRes = await fetch(`${srv.baseUrl}/api/clients/check?policy=5900%200000%200000%200001`);
    assert.equal(foundRes.status, 200);
    const foundData = await foundRes.json();
    assert.equal(foundData.registered, true);
    assert.equal(foundData.client.lastName, 'Иванов');

    const missingRes = await fetch(`${srv.baseUrl}/api/clients/check?policy=5900000099999999`);
    assert.equal(missingRes.status, 200);
    const missingData = await missingRes.json();
    assert.equal(missingData.registered, false);
  } finally {
    await srv.close();
  }
});

test('Незарегистрированный клиент получает 403 при отправке жалобы, после регистрации жалоба сохраняется', async () => {
  const srv = await startTestServer();
  try {
    const newPolicy = '5900000088887777';

    // 1. Попытка отправить жалобу без регистрации -> 403
    const formUnreg = new FormData();
    formUnreg.append('lastName', 'Петров');
    formUnreg.append('firstName', 'Алексей');
    formUnreg.append('phone', '+7 (912) 111-22-33');
    formUnreg.append('email', 'petrov@example.ru');
    formUnreg.append('omsPolicy', newPolicy);
    formUnreg.append('region', 'Пермский край');
    formUnreg.append('medicalOrg', 'Поликлиника № 5, г. Пермь');
    formUnreg.append('eventDate', '2026-12-01');
    formUnreg.append('careType', 'Амбулаторная (поликлиника)');
    formUnreg.append('category', 'Нарушение сроков ожидания медицинской помощи');
    formUnreg.append('description', 'Ожидание приёма составило более 20 дней.');
    formUnreg.append('responseMethod', 'На электронную почту');
    formUnreg.append('consentPersonalData', 'true');
    formUnreg.append('consentTruthfulness', 'true');

    const rejectRes = await fetch(`${srv.baseUrl}/api/appeals`, {
      method: 'POST',
      body: formUnreg
    });
    assert.equal(rejectRes.status, 403);
    const rejectJson = await rejectRes.json();
    assert.equal(rejectJson.registered, false);
    assert.equal(rejectJson.redirectTo, '/register.html');

    // 2. Регистрация клиента -> 201
    const regRes = await fetch(`${srv.baseUrl}/api/clients/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        lastName: 'Петров',
        firstName: 'Алексей',
        middleName: 'Иванович',
        birthDate: '1990-05-10',
        phone: '+7 (912) 111-22-33',
        email: 'petrov@example.ru',
        omsPolicy: newPolicy,
        region: 'Пермский край',
        registrationAddress: 'г. Пермь, ул. Попова, 10',
        consentPersonalData: true
      })
    });
    assert.equal(regRes.status, 201);

    // 3. Повторная регистрация тем же полисом -> 409
    const dupRes = await fetch(`${srv.baseUrl}/api/clients/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        lastName: 'Петров',
        firstName: 'Алексей',
        phone: '+7 (912) 111-22-33',
        email: 'petrov@example.ru',
        omsPolicy: newPolicy,
        region: 'Пермский край',
        consentPersonalData: true
      })
    });
    assert.equal(dupRes.status, 409);

    // 4. Теперь отправка жалобы с вложением -> 201
    const formValid = new FormData();
    formValid.append('lastName', 'Петров');
    formValid.append('firstName', 'Алексей');
    formValid.append('middleName', 'Иванович');
    formValid.append('phone', '+7 (912) 111-22-33');
    formValid.append('email', 'petrov@example.ru');
    formValid.append('omsPolicy', newPolicy);
    formValid.append('region', 'Пермский край');
    formValid.append('registrationAddress', 'г. Пермь, ул. Попова, 10');
    formValid.append('medicalOrg', 'Поликлиника № 5, г. Пермь');
    formValid.append('doctorName', 'Сидоров С. С.');
    formValid.append('eventDate', '2026-12-01');
    formValid.append('careType', 'Амбулаторная (поликлиника)');
    formValid.append('category', 'Нарушение сроков ожидания медицинской помощи');
    formValid.append('description', 'Ожидание приёма составило более 20 дней.');
    formValid.append('requirements', JSON.stringify(['Провести проверку действий врача / организации']));
    formValid.append('responseMethod', 'На электронную почту');
    formValid.append('consentPersonalData', 'true');
    formValid.append('consentTruthfulness', 'true');
    formValid.append('attachments', new Blob(['test pdf content'], { type: 'application/pdf' }), 'check.pdf');

    const okRes = await fetch(`${srv.baseUrl}/api/appeals`, {
      method: 'POST',
      body: formValid
    });
    assert.equal(okRes.status, 201);
    const okJson = await okRes.json();
    assert.equal(okJson.success, true);
    assert.match(okJson.appealNumber, /^RM-\d{4}-\d{6}$/);
    assert.equal(srv.pool.appeals.length, 1);

    const savedAttachments = JSON.parse(srv.pool.appeals[0].attachments);
    assert.equal(savedAttachments.length, 1);
    assert.equal(savedAttachments[0].originalName, 'check.pdf');

    // 5. Проверка статуса созданной жалобы
    const statusRes = await fetch(
      `${srv.baseUrl}/api/appeals/status?number=${encodeURIComponent(okJson.appealNumber)}&policy=${newPolicy}`
    );
    assert.equal(statusRes.status, 200);
    const statusJson = await statusRes.json();
    assert.equal(statusJson.found, true);
    assert.equal(statusJson.appeal.appealNumber, okJson.appealNumber);
    assert.equal(statusJson.appeal.status, 'Зарегистрировано');

    const missingStatusRes = await fetch(
      `${srv.baseUrl}/api/appeals/status?number=RM-2026-000000&policy=${newPolicy}`
    );
    assert.equal(missingStatusRes.status, 404);
  } finally {
    await srv.close();
  }
});
