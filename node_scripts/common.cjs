/* scrapers/common.cjs */
const { chromium, devices } = require('playwright-extra');
const stealth      = require('puppeteer-extra-plugin-stealth')();
const mysql        = require('mysql2/promise');
const path         = require('path');
const { spawnSync }= require('child_process');
const MAX_USE_COOKIE = 100;


chromium.use(stealth);

/* ================== CONFIG ================== */
const MOBILE_DEVICES = [
    'iPhone 12',
    'iPhone 13',
    'iPhone 14',
    'Pixel 5',
    'Pixel 7',
    'Galaxy S9+',
    'Galaxy Note 10',
    'Galaxy S20 Ultra',
];

const args = Object.fromEntries(
    process.argv.slice(2).map(a => {
        const [k, v] = a.replace(/^--/, '').split('=');
        return [k, v];
    })
);

const HEADLESS_ARG   = args.headless === 'true' ? 'true' : 'false';
const MAX_RETRIES_ARG= args.maxRetries || '1';
const BROWSERS_ARG   = args.browsers || '5';

const DEFAULT_UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36';
const MIN_ACTIVE_COOKIES = Number(process.env.MIN_ACTIVE_COOKIES || 200);

const dbConfig = {
    host    : process.env.DB_HOST     || '127.0.0.1',
    user    : process.env.DB_USERNAME || 'wapify',
    password: process.env.DB_PASSWORD || 'q1w2e3r4T%_2',
    database: process.env.DB_DATABASE || 'cat_amazon',
};

const SELECTOR_ITEMS =
    '[data-asin],' +
    'div._octopus-search-result-card_style_apbSearchResultItem__2-mx4,' +
    'div[data-component-type="s-search-result"][data-asin]';

function nowRunTs() {
    return new Date().toISOString().slice(0, 19).replace('T', ' ');
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const humanPause = (min = 0, max = 0) =>
    sleep(Math.floor(Math.random() * (max - min + 1)) + min);

/* ================== COOKIES ================== */
function parseCookieStringToPW(cookieStr) {
    // "a=1; b=2" -> [{name:'a',value:'1',...},{name:'b',value:'2',...}]
    return cookieStr.split(';').map(tok => {
        const [name, ...rest] = tok.trim().split('=');
        return {
            name,
            value   : rest.join('='),
            domain  : '.amazon.com',
            path    : '/',
            httpOnly: false,
            secure  : true,
            sameSite: 'Lax',
        };
    });
}

async function fetchCookieFromPool(conn) {
    const [rows] = await conn.execute(`
        SELECT id, cookie_string, user_agent, counter
          FROM amazon_guest_cookies
         WHERE is_active = 1
           AND counter < ?
      ORDER BY used_at IS NULL DESC, used_at ASC
         LIMIT 1
    `,[MAX_USE_COOKIE]);
    if (!rows.length) return null;

    const row = rows[0];
    await conn.execute(`
        UPDATE amazon_guest_cookies 
           SET used_at = NOW(), counter = counter + 1 
         WHERE id = ?`, [row.id]);

    return { 
        id: row.id, 
        cookies: parseCookieStringToPW(row.cookie_string), 
        userAgent: row.user_agent || null,
        counter: row.counter + 1
    };
}


async function deactivateCookie(conn, cookieId) {
    if (!cookieId) return;
    await conn.execute(`
        UPDATE amazon_guest_cookies 
           SET is_active = 0 
         WHERE id = ? OR counter >= ?
    `, [cookieId,MAX_USE_COOKIE]);
}


async function ensurePool(conn, pRequired = 20) {
    let required = Math.floor(pRequired / 2);
    const [[{ n }]] = await conn.execute(`
        SELECT COUNT(*) AS n 
          FROM amazon_guest_cookies 
         WHERE is_active = 1 AND counter < ?
    `, [MAX_USE_COOKIE]);
    if (n < required) {
        const toGenerate = required - n;
        console.log(`🔄 Pool bajo (${n}/${required}); generando ${toGenerate} nuevas cookies…`);

        const argsSpawn = [
            './guest_cookie_generator_usa.cjs',
            `--headless=${HEADLESS_ARG}`,
            `--maxRetries=${MAX_RETRIES_ARG}`,
            `--browsers=${toGenerate}`
        ];

        const res = spawnSync('node', argsSpawn, { stdio: 'inherit' });

        if (res.status !== 0) {
            console.warn('⚠️ guest_cookie_generator terminó con error');
        }
    }
}


/* ================== DB / BROWSER HELPERS ================== */
async function getDb() {
    return mysql.createConnection(dbConfig);
}

async function getBrowser(headless = true, x = 0, y = 0, width = 960, height = 540) {
    return chromium.launch({
        headless,
        args: [
            '--no-sandbox',
            '--disable-dev-shm-usage',
            `--window-position=${x},${y}`,
            `--window-size=${width},${height}`
        ]
    });
}

function getRandomMobileDevice() {
    const name = MOBILE_DEVICES[Math.floor(Math.random() * MOBILE_DEVICES.length)];
    return devices[name];
}

/**
 * Contexto móvil SIEMPRE.
 * - Si pasás `ua`, lo usamos.
 * - Si NO, usamos el UA propio del device móvil elegido (mejor fingerprint).
 */
async function newMobileContext(browser, ua = null, headless = true) {
    const device = getRandomMobileDevice();
    const context = await browser.newContext({
        ...device,
        userAgent: ua || device.userAgent || DEFAULT_UA,
        locale: 'en-US',
        extraHTTPHeaders: { 'Accept-Language': 'en-US,en;q=0.9' },
    });

    // (Opcional) Bloquear recursos pesados para ahorrar RAM/ancho de banda
    if(headless){
        await context.route('**/*', (route) => { const type = route.request().resourceType(); if (['image','stylesheet','font','media','other'].includes(type)) { return route.abort(); } return route.continue(); });
    }
   

    return context;
}

/**
 * Crea contexto móvil + aplica cookies guest (y UA si viene con la cookie)
 */
async function newContextWithGuestCookie(browser, conn, headless) {
    const guest = await fetchCookieFromPool(conn);
    if (!guest) return { context: null, page: null, guest: null };

    // ⬇️ usamos newMobileContext con el UA de la cookie (si hay)
    const context = await newMobileContext(browser, guest.userAgent, headless);

    try {
        await context.addCookies(guest.cookies);

        const page = await context.newPage();
        return { context, page, guest };
    } catch {
        throw new Error('No cargó PDP');
    }

    return { context, page, guest };
}

/* ================== EXPORTS ================== */
module.exports = {
    dbConfig,
    SELECTOR_ITEMS,
    DEFAULT_UA,
    nowRunTs,
    sleep,
    humanPause,
    getDb,
    getBrowser,
    ensurePool,
    fetchCookieFromPool,
    deactivateCookie,
    newContextWithGuestCookie,
    newMobileContext, // por si querés llamarlo directo
};
