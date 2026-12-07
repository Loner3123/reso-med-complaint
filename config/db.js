const mysql = require('mysql2/promise');

let poolInstance = null;
let initPromise = null;

const SEED_CLIENTS = [
  [
    'Иванов',
    'Пётр',
    'Сергеевич',
    '1988-04-12',
    '+7 (912) 345-67-89',
    'ivanov@mail.ru',
    '5900000000000001',
    'Пермский край',
    'г. Пермь, ул. Ленина, д. 1, кв. 2'
  ],
  [
    'Смирнова',
    'Анна',
    'Александровна',
    '1994-09-23',
    '+7 (902) 811-22-33',
    'smirnova.aa@yandex.ru',
    '5900000000000002',
    'Пермский край',
    'г. Пермь, ул. Мира, д. 45, кв. 18'
  ],
  [
    'Кузнецов',
    'Дмитрий',
    'Викторович',
    '1979-11-05',
    '+7 (950) 444-55-66',
    'kuznetsov79@mail.ru',
    '5900000000000003',
    'Пермский край',
    'г. Березники, ул. Пятилетки, д. 12, кв. 7'
  ],
  [
    'Соколова',
    'Елена',
    'Игоревна',
    '1991-02-18',
    '+7 (919) 700-80-90',
    'sokolova.ei@gmail.com',
    '5900000000000004',
    'Свердловская область',
    'г. Екатеринбург, пр. Космонавтов, д. 31, кв. 104'
  ],
  [
    'Попов',
    'Алексей',
    'Николаевич',
    '1985-07-30',
    '+7 (922) 123-45-67',
    'popov.an@bk.ru',
    '5900000000000005',
    'Пермский край',
    'г. Пермь, Комсомольский проспект, д. 60, кв. 15'
  ]
];

/**
 * Проверяет наличие обязательных переменных окружения для подключения к MySQL.
 */
function validateDbEnv() {
  const required = ['DB_HOST', 'DB_USER', 'DB_NAME'];
  const missing = required.filter((key) => !process.env[key]);
  if (missing.length > 0) {
    throw new Error(
      `Не заданы переменные окружения для БД: ${missing.join(', ')}. Проверьте файл .env.`
    );
  }
}

/**
 * Создаёт и возвращает пул подключений mysql2/promise.
 */
function getPool() {
  if (poolInstance) {
    return poolInstance;
  }

  validateDbEnv();

  const config = {
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_NAME,
    waitForConnections: true,
    connectionLimit: 5,
    queueLimit: 0,
    charset: 'utf8mb4',
    connectTimeout: 10000
  };

  if (String(process.env.DB_SSL).toLowerCase() === 'true') {
    config.ssl = { rejectUnauthorized: false };
  }

  poolInstance = mysql.createPool(config);
  return poolInstance;
}

/**
 * Инициализирует таблицы и добавляет тестовых клиентов при первом обращении.
 */
async function ensureSchema(pool) {
  if (!initPromise) {
    initPromise = (async () => {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS registered_clients (
          id INT AUTO_INCREMENT PRIMARY KEY,
          last_name VARCHAR(100) NOT NULL,
          first_name VARCHAR(100) NOT NULL,
          middle_name VARCHAR(100) NULL,
          birth_date DATE NULL,
          phone VARCHAR(30) NOT NULL,
          email VARCHAR(150) NOT NULL,
          oms_policy VARCHAR(16) NOT NULL UNIQUE,
          region VARCHAR(150) NULL,
          registration_address VARCHAR(255) NULL,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
      `);

      await pool.query(`
        CREATE TABLE IF NOT EXISTS client_appeals (
          id INT AUTO_INCREMENT PRIMARY KEY,
          appeal_number VARCHAR(32) NOT NULL UNIQUE,
          client_id INT NOT NULL,
          last_name VARCHAR(100) NOT NULL,
          first_name VARCHAR(100) NOT NULL,
          middle_name VARCHAR(100) NULL,
          phone VARCHAR(30) NOT NULL,
          email VARCHAR(150) NOT NULL,
          oms_policy VARCHAR(16) NOT NULL,
          region VARCHAR(150) NOT NULL,
          registration_address VARCHAR(255) NULL,
          medical_org VARCHAR(255) NOT NULL,
          doctor_name VARCHAR(200) NULL,
          event_date DATE NOT NULL,
          care_type VARCHAR(120) NOT NULL,
          category VARCHAR(150) NOT NULL,
          description TEXT NOT NULL,
          requirements TEXT NULL,
          attachments TEXT NULL,
          response_method VARCHAR(80) NOT NULL,
          consent_personal_data TINYINT(1) NOT NULL DEFAULT 1,
          consent_truthfulness TINYINT(1) NOT NULL DEFAULT 1,
          status VARCHAR(50) NOT NULL DEFAULT 'Зарегистрировано',
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          CONSTRAINT fk_appeals_client
            FOREIGN KEY (client_id) REFERENCES registered_clients(id)
            ON DELETE RESTRICT ON UPDATE CASCADE
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
      `);

      const [rows] = await pool.query('SELECT COUNT(*) AS cnt FROM registered_clients');
      if (rows[0].cnt === 0) {
        await pool.query(
          `INSERT IGNORE INTO registered_clients
            (last_name, first_name, middle_name, birth_date, phone, email, oms_policy, region, registration_address)
           VALUES ?`,
          [SEED_CLIENTS]
        );
      }
    })().catch((err) => {
      initPromise = null;
      throw err;
    });
  }

  return initPromise;
}

module.exports = {
  getPool,
  ensureSchema
};
