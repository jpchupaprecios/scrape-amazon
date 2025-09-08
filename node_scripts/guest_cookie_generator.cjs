/*  Genera N cookies Amazon “guest” y las inserta en la tabla
    amazon_guest_cookies (MySQL)                                   */

const mysql  = require('mysql2/promise');
require('dotenv').config();          // lee .env con credenciales

/* ---------- CONFIG ---------- */
const NUM_COOKIES   = 100;           // cuántas quieres pre-generar
const YEARS_EXPIRE  = 10;            // vida útil → ahora +10 años

const dbConfig = {
    host    : process.env.DB_HOST     || '127.0.0.1',
    user    : process.env.DB_USERNAME || 'wapify',
    password: process.env.DB_PASSWORD || 'q1w2e3r4T%_2',
    database: process.env.DB_DATABASE || 'cat_amazon'
};

/* ---------- HELPERS ---------- */
// genera números Amazon tipo 137-9763534-0656329
const randTriple = () =>
    `${Math.floor(100+Math.random()*900)}-${Math.floor(100000000+Math.random()*900000000)}-${Math.floor(100000000+Math.random()*900000000)}`;

// time_t del ejemplo Amazon (=seg Unix, sin “l” final)
const futureEpoch  = () => Math.floor(Date.now()/1000) + YEARS_EXPIRE*365*24*3600;

const buildCookieString = (sessionId, ubid) => [
    `session-id=${sessionId}`,
    `session-id-time=${futureEpoch()}l`,
    `i18n-prefs=USD`,
    `lc-main=en_US`,
    `ubid-main=${ubid}`
].join('; ');

/* ---------- MAIN ---------- */
(async () => {
    const conn = await mysql.createConnection(dbConfig);

    const sql = `INSERT INTO amazon_guest_cookies
               (session_id,ubid_main,cookie_string,expires_at,created_at,is_active)
               VALUES (?,?,?,?,NOW(),1)`;

    for (let i=0;i<NUM_COOKIES;i++) {
        const sessionId = randTriple();
        const ubid      = randTriple();
        const cookieStr = buildCookieString(sessionId, ubid);
        const expires   = new Date(Date.now() + YEARS_EXPIRE*365*24*3600*1000);

        await conn.execute(sql, [sessionId, ubid, cookieStr, expires]);
        console.log(`✅ cookie guest #${i+1} guardada`);
    }

    await conn.end();
})();
