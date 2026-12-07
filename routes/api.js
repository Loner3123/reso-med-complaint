const express = require('express');
const path = require('path');
const multer = require('multer');

const ALLOWED_EXTENSIONS = new Set(['.pdf', '.jpg', '.jpeg', '.png', '.docx']);
const MAX_FILE_SIZE_BYTES = 10 * 1024 * 1024; // 10 МБ
const MAX_FILES_COUNT = 5;

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_FILE_SIZE_BYTES,
    files: MAX_FILES_COUNT
  },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (!ALLOWED_EXTENSIONS.has(ext)) {
      const err = new Error(
        `Недопустимый формат файла "${file.originalname}". Разрешены: PDF, JPG, PNG, DOCX.`
      );
      err.status = 400;
      return cb(err);
    }
    return cb(null, true);
  }
});

/**
 * Оставляет только цифры в номере полиса ОМС.
 */
function normalizePolicy(value) {
  return String(value || '').replace(/\D/g, '');
}

/**
 * Проверяет корректность 16-значного полиса ОМС.
 */
function isValidPolicy(digits) {
  return /^\d{16}$/.test(digits);
}

/**
 * Базовая проверка формата e-mail.
 */
function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email || '').trim());
}

/**
 * Разбирает флаг согласия из JSON или FormData.
 */
function parseBooleanFlag(value) {
  return value === true || value === 'true' || value === '1' || value === 1 || value === 'on';
}

/**
 * Разбирает список требований из тела запроса.
 */
function parseRequirements(raw) {
  if (!raw) return [];
  if (Array.isArray(raw)) {
    return raw.map((item) => String(item).trim()).filter(Boolean);
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        return Array.isArray(parsed)
          ? parsed.map((item) => String(item).trim()).filter(Boolean)
          : [];
      } catch {
        return [trimmed];
      }
    }
    return [trimmed];
  }
  return [];
}

/**
 * Генерирует уникальный номер обращения вида RM-2026-123456.
 */
function generateAppealNumber() {
  const year = new Date().getFullYear();
  const suffix = String(Math.floor(100000 + Math.random() * 900000));
  return `RM-${year}-${suffix}`;
}

/**
 * Обработчик загрузки файлов с понятными сообщениями об ошибках.
 */
function handleUpload(req, res, next) {
  upload.array('attachments', MAX_FILES_COUNT)(req, res, (err) => {
    if (!err) return next();

    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(400).json({
          success: false,
          message: 'Размер каждого файла не должен превышать 10 МБ.'
        });
      }
      if (err.code === 'LIMIT_FILE_COUNT') {
        return res.status(400).json({
          success: false,
          message: `Можно прикрепить не более ${MAX_FILES_COUNT} файлов.`
        });
      }
      return res.status(400).json({
        success: false,
        message: `Ошибка загрузки файла: ${err.message}`
      });
    }

    return res.status(err.status || 400).json({
      success: false,
      message: err.message || 'Ошибка при обработке прикреплённых файлов.'
    });
  });
}

/**
 * Создаёт роутер API с внедрённым провайдером пула БД.
 */
function createApiRouter({ getDbPool, ensureDbReady }) {
  const router = express.Router();

  // Middleware: гарантирует готовность подключения и таблиц БД перед запросом
  router.use(async (_req, res, next) => {
    try {
      const pool = getDbPool();
      if (ensureDbReady) {
        await ensureDbReady(pool);
      }
      res.locals.pool = pool;
      return next();
    } catch (error) {
      console.error('Ошибка подключения к БД:', error.message);
      return res.status(500).json({
        success: false,
        message: 'Не удалось подключиться к базе данных. Проверьте настройки .env и доступность MySQL.'
      });
    }
  });

  /**
   * GET /api/health — проверка состояния сервера и подключения к БД.
   */
  router.get('/health', async (_req, res) => {
    try {
      await res.locals.pool.query('SELECT 1 AS ok');
      return res.json({ ok: true, database: 'connected' });
    } catch (error) {
      return res.status(500).json({ ok: false, error: error.message });
    }
  });

  /**
   * GET /api/clients/check?policy=... — проверка наличия клиента в таблице registered_clients.
   */
  router.get('/clients/check', async (req, res) => {
    try {
      const policy = normalizePolicy(req.query.policy);
      if (!isValidPolicy(policy)) {
        return res.status(400).json({
          success: false,
          registered: false,
          message: 'Номер полиса ОМС должен содержать ровно 16 цифр.'
        });
      }

      const [rows] = await res.locals.pool.query(
        `SELECT id, last_name, first_name, middle_name, oms_policy, region, registration_address
         FROM registered_clients
         WHERE oms_policy = ?
         LIMIT 1`,
        [policy]
      );

      if (rows.length === 0) {
        return res.json({
          success: true,
          registered: false,
          message:
            'Вы не зарегистрированы в нашей страховой компании «РЕСО-мед». Для подачи жалобы необходимо зарегистрироваться.'
        });
      }

      const client = rows[0];
      return res.json({
        success: true,
        registered: true,
        message: 'Полис ОМС подтверждён в базе застрахованных граждан «РЕСО-мед».',
        client: {
          id: client.id,
          lastName: client.last_name,
          firstName: client.first_name,
          middleName: client.middle_name || '',
          omsPolicy: client.oms_policy,
          region: client.region || '',
          registrationAddress: client.registration_address || ''
        }
      });
    } catch (error) {
      console.error('Ошибка проверки полиса ОМС:', error);
      return res.status(500).json({
        success: false,
        message: 'Внутренняя ошибка сервера при проверке полиса ОМС.'
      });
    }
  });

  /**
   * POST /api/clients/register — регистрация нового клиента в таблице registered_clients.
   */
  router.post('/clients/register', async (req, res) => {
    try {
      const {
        lastName,
        firstName,
        middleName,
        birthDate,
        phone,
        email,
        omsPolicy,
        region,
        registrationAddress,
        consentPersonalData
      } = req.body || {};

      const cleanLastName = String(lastName || '').trim();
      const cleanFirstName = String(firstName || '').trim();
      const cleanMiddleName = String(middleName || '').trim() || null;
      const cleanBirthDate = String(birthDate || '').trim() || null;
      const cleanPhone = String(phone || '').trim();
      const cleanEmail = String(email || '').trim();
      const cleanPolicy = normalizePolicy(omsPolicy);
      const cleanRegion = String(region || '').trim();
      const cleanAddress = String(registrationAddress || '').trim() || null;

      if (!cleanLastName || !cleanFirstName || !cleanPhone || !cleanEmail || !cleanRegion) {
        return res.status(400).json({
          success: false,
          message: 'Заполните все обязательные поля: Фамилия, Имя, Телефон, E-mail, Полис ОМС и Субъект РФ.'
        });
      }

      if (!isValidEmail(cleanEmail)) {
        return res.status(400).json({
          success: false,
          message: 'Укажите корректный адрес электронной почты.'
        });
      }

      if (!isValidPolicy(cleanPolicy)) {
        return res.status(400).json({
          success: false,
          message: 'Номер полиса ОМС должен состоять ровно из 16 цифр.'
        });
      }

      if (!parseBooleanFlag(consentPersonalData)) {
        return res.status(400).json({
          success: false,
          message: 'Необходимо дать согласие на обработку персональных данных по 152-ФЗ.'
        });
      }

      const [existing] = await res.locals.pool.query(
        'SELECT id FROM registered_clients WHERE oms_policy = ? LIMIT 1',
        [cleanPolicy]
      );

      if (existing.length > 0) {
        return res.status(409).json({
          success: false,
          message: 'Клиент с таким номером полиса ОМС уже зарегистрирован в системе.'
        });
      }

      const [result] = await res.locals.pool.query(
        `INSERT INTO registered_clients
          (last_name, first_name, middle_name, birth_date, phone, email, oms_policy, region, registration_address)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          cleanLastName,
          cleanFirstName,
          cleanMiddleName,
          cleanBirthDate,
          cleanPhone,
          cleanEmail,
          cleanPolicy,
          cleanRegion,
          cleanAddress
        ]
      );

      return res.status(201).json({
        success: true,
        message: 'Вы успешно зарегистрированы в страховой компании «РЕСО-мед».',
        client: {
          id: result.insertId,
          lastName: cleanLastName,
          firstName: cleanFirstName,
          middleName: cleanMiddleName || '',
          phone: cleanPhone,
          email: cleanEmail,
          omsPolicy: cleanPolicy,
          region: cleanRegion,
          registrationAddress: cleanAddress || ''
        }
      });
    } catch (error) {
      console.error('Ошибка регистрации клиента:', error);
      return res.status(500).json({
        success: false,
        message: 'Внутренняя ошибка сервера при регистрации клиента.'
      });
    }
  });

  /**
   * POST /api/appeals — сохранение обращения в таблицу client_appeals (только для зарегистрированных клиентов).
   */
  router.post('/appeals', handleUpload, async (req, res) => {
    try {
      const body = req.body || {};

      const cleanLastName = String(body.lastName || '').trim();
      const cleanFirstName = String(body.firstName || '').trim();
      const cleanMiddleName = String(body.middleName || '').trim() || null;
      const cleanPhone = String(body.phone || '').trim();
      const cleanEmail = String(body.email || '').trim();
      const cleanPolicy = normalizePolicy(body.omsPolicy);
      const cleanRegion = String(body.region || '').trim();
      const cleanAddress = String(body.registrationAddress || '').trim() || null;
      const cleanMedicalOrg = String(body.medicalOrg || '').trim();
      const cleanDoctorName = String(body.doctorName || '').trim() || null;
      const cleanEventDate = String(body.eventDate || '').trim();
      const cleanCareType = String(body.careType || '').trim() || 'Амбулаторная (поликлиника)';
      const cleanCategory = String(body.category || '').trim();
      const cleanDescription = String(body.description || '').trim();
      const cleanResponseMethod = String(body.responseMethod || '').trim() || 'На электронную почту';
      const requirements = parseRequirements(body.requirements);

      const consentPersonalData = parseBooleanFlag(body.consentPersonalData);
      const consentTruthfulness = parseBooleanFlag(body.consentTruthfulness);

      if (
        !cleanLastName ||
        !cleanFirstName ||
        !cleanPhone ||
        !cleanEmail ||
        !cleanRegion ||
        !cleanMedicalOrg ||
        !cleanEventDate ||
        !cleanCategory ||
        !cleanDescription
      ) {
        return res.status(400).json({
          success: false,
          message: 'Пожалуйста, заполните все обязательные поля, отмеченные звёздочкой (*).'
        });
      }

      if (!isValidEmail(cleanEmail)) {
        return res.status(400).json({
          success: false,
          message: 'Укажите корректный адрес электронной почты.'
        });
      }

      if (!isValidPolicy(cleanPolicy)) {
        return res.status(400).json({
          success: false,
          message: 'Укажите корректный 16-значный номер полиса ОМС.'
        });
      }

      if (!consentPersonalData) {
        return res.status(400).json({
          success: false,
          message: 'Необходимо дать согласие на обработку персональных данных по 152-ФЗ.'
        });
      }

      // Проверяем наличие клиента в таблице зарегистрированных клиентов
      const [clients] = await res.locals.pool.query(
        'SELECT id FROM registered_clients WHERE oms_policy = ? LIMIT 1',
        [cleanPolicy]
      );

      if (clients.length === 0) {
        return res.status(403).json({
          success: false,
          registered: false,
          redirectTo: '/register.html',
          message:
            'Вы не зарегистрированы в нашей страховой компании «РЕСО-мед». Пройдите регистрацию нового клиента, чтобы отправить обращение.'
        });
      }

      const clientId = clients[0].id;
      const appealNumber = generateAppealNumber();
      const attachmentsMeta = (req.files || []).map((file) => ({
        originalName: file.originalname,
        mimeType: file.mimetype,
        sizeBytes: file.size
      }));

      await res.locals.pool.query(
        `INSERT INTO client_appeals (
          appeal_number, client_id, last_name, first_name, middle_name,
          phone, email, oms_policy, region, registration_address,
          medical_org, doctor_name, event_date, care_type, category,
          description, requirements, attachments, response_method,
          consent_personal_data, consent_truthfulness
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          appealNumber,
          clientId,
          cleanLastName,
          cleanFirstName,
          cleanMiddleName,
          cleanPhone,
          cleanEmail,
          cleanPolicy,
          cleanRegion,
          cleanAddress,
          cleanMedicalOrg,
          cleanDoctorName,
          cleanEventDate,
          cleanCareType,
          cleanCategory,
          cleanDescription,
          JSON.stringify(requirements),
          JSON.stringify(attachmentsMeta),
          cleanResponseMethod,
          consentPersonalData ? 1 : 0,
          consentTruthfulness ? 1 : 0
        ]
      );

      return res.status(201).json({
        success: true,
        appealNumber,
        status: 'Зарегистрировано',
        message: `Обращение № ${appealNumber} успешно сохранено и принято к рассмотрению (до 30 календарных дней по 59-ФЗ).`
      });
    } catch (error) {
      console.error('Ошибка при сохранении обращения:', error);
      return res.status(500).json({
        success: false,
        message: 'Внутренняя ошибка сервера при сохранении обращения.'
      });
    }
  });

  /**
   * GET /api/appeals/status?number=...&policy=... — проверка статуса поданной жалобы.
   */
  router.get('/appeals/status', async (req, res) => {
    try {
      const appealNumber = String(req.query.number || '').trim().toUpperCase();
      const policy = normalizePolicy(req.query.policy);

      if (!appealNumber || !isValidPolicy(policy)) {
        return res.status(400).json({
          success: false,
          message: 'Укажите номер обращения (например, RM-2026-123456) и 16 цифр полиса ОМС.'
        });
      }

      const [rows] = await res.locals.pool.query(
        `SELECT appeal_number, status, category, medical_org, event_date, response_method, created_at
         FROM client_appeals
         WHERE appeal_number = ? AND oms_policy = ?
         LIMIT 1`,
        [appealNumber, policy]
      );

      if (rows.length === 0) {
        return res.status(404).json({
          success: false,
          found: false,
          message: 'Обращение с указанным номером и полисом ОМС не найдено.'
        });
      }

      const row = rows[0];
      return res.json({
        success: true,
        found: true,
        appeal: {
          appealNumber: row.appeal_number,
          status: row.status,
          category: row.category,
          medicalOrg: row.medical_org,
          eventDate: row.event_date,
          responseMethod: row.response_method,
          createdAt: row.created_at
        }
      });
    } catch (error) {
      console.error('Ошибка проверки статуса обращения:', error);
      return res.status(500).json({
        success: false,
        message: 'Ошибка сервера при поиске обращения.'
      });
    }
  });

  return router;
}

module.exports = {
  createApiRouter,
  normalizePolicy,
  isValidPolicy,
  isValidEmail
};
