const { chromium } = require('playwright-extra');
const stealth      = require('playwright-extra-plugin-stealth')();
chromium.use(stealth);

const mysql  = require('mysql2/promise');
require('dotenv').config({ path: require('path').resolve(__dirname, '../.env') });

/* ====== COOKIES AMAZON ====== */
const COOKIE_STRING =
    'session-id=137-9763534-0656329; session-id-time=2082787201l; i18n-prefs=USD; lc-main=en_US; ubid-main=135-5666527-2418563; ...'; // ← tu cookie completa
const cookiesAmazon = COOKIE_STRING.split(';').map(tok => {
    const [name, ...rest] = tok.trim().split('=');
    return { name, value: rest.join('='), domain: '.amazon.com', path: '/', secure: true, sameSite: 'Lax' };
});

/* ========== CONFIG ========== */
const MAX_CONCURRENT_CONTEXTS = 8;   // más prudente
const MAX_PAGES               = 2;
const RETRY_LIMIT             = 0;

const userAgents = [
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36"
];

/* DB */
const dbConfig = {
    host     : process.env.DB_HOST     || '127.0.0.1',
    user     : process.env.DB_USERNAME || 'wapify',
    password : process.env.DB_PASSWORD || 'q1w2e3r4T%_2',
    database : process.env.DB_DATABASE || 'cat_amazon'
};

/* Selector universal */
const SELECTOR_ITEMS =
    '[data-asin],' +
    'div._octopus-search-result-card_style_apbSearchResultItem__2-mx4,' +
    'div[data-component-type="s-search-result"][data-asin]';

/* Pausa aleatoria tipo “humano” */
const humanPause = (min = 800, max = 2000) =>
    new Promise(r => setTimeout(r, Math.random() * (max - min) + min));

/* ------------ SCRAPER ------------- */
async function scrapeCategory(browser, { id: catId, url }, conn) {
    const context = await browser.newContext({
        userAgent: userAgents[Math.floor(Math.random() * userAgents.length)],
        viewport : { width: 1280, height: 800 },
        locale   : 'en-US'
    });
    await context.setExtraHTTPHeaders({
        'accept-language': 'en-US,en;q=0.9',
        referer: 'https://www.amazon.com/'
    });
    await context.addCookies(cookiesAmazon);

    const page = await context.newPage();

    try {
        console.log(`🔹 [Cat ${catId}] ${url}`);

        for (let p = 1; p <= MAX_PAGES; p++) {
            const pageUrl = `${url}&page=${p}`;
            try { await page.goto(pageUrl, { waitUntil: 'domcontentloaded', timeout: 60_000 }); }
            catch { console.log(`⏳ Timeout ${pageUrl}`); continue; }

            const html = await page.content();
            if (/something went wrong/i.test(html)) {
                console.log(`❗ 503/500 detectado (Cat ${catId} p${p})`);
                continue;
            }

            if (await page.locator('text=Enter the characters you see').count()) {
                console.log(`⚠️ Captcha ${pageUrl}`); continue;
            }

            await page.mouse.wheel(0, 600);
            await humanPause();

            /* EXTRAER */
            const products = await page.$$eval(SELECTOR_ITEMS, nodes => nodes.map(card => {
                /* ASIN */
                let asin = card.getAttribute('data-asin') ||
                    card.querySelector('[data-csa-c-item-id]')?.getAttribute('data-csa-c-item-id')?.match(/amzn1\.asin\.([A-Z0-9]{10})/)?.[1] ||
                    card.querySelector('a[href*="/dp/"]')?.getAttribute('href')?.match(/\/dp\/([A-Z0-9]{10})/)?.[1];
                if (!asin) return null;

                /* sponsored */
                const txt = (card.textContent || '').toLowerCase();
                if (card.classList.contains('AdHolder') ||
                    card.querySelector('.puis-sponsored-label-text') ||
                    txt.includes('patrocinado') || txt.includes('sponsored')) return null;

                /* título y precios */
                const title = card.querySelector('h2 span, h2')?.innerText.trim() || '';
                if (!title) return null;

                const priceNode   = card.querySelector('.a-price .a-offscreen');
                const price       = priceNode ? Number(priceNode.textContent.replace(/[^0-9.]/g, '')) : 0;
                const beforePrice = Number(card.querySelector('.a-price.a-text-price .a-offscreen')?.textContent.replace(/[^0-9.]/g, '')) || 0;

                /* envío */
                let shipping = 0;
                const ship = card.querySelector('[data-cy="delivery-recipe"] div');
                if (ship && !/free|gratis/i.test(ship.innerText)) {
                    const m = ship.innerText.match(/\d+(\.\d+)?/); if (m) shipping = Number(m[0]);
                }

                /* otros datos */
                const rating = Number(card.querySelector('.a-icon-alt')?.innerText) || 0;
                const score  = Number((card.querySelector('.a-size-base')?.innerText || '').replace(/\D/g, '')) * 1000 || 0;
                const brand  = card.querySelector('.a-size-base-plus.a-color-base, .a-size-base.a-color-base')?.innerText.trim() || '';
                const image  = card.querySelector('img.s-image, div.s-image-fixed-height img')?.src || '';

                return { asin, title, brand, price, beforePrice, shipping, rating, score, image };
            }).filter(Boolean));

            /* INSERTS */
            for (const pr of products) {
                await conn.execute(
                    `INSERT INTO product_search
           (asin,title,brand,price,before_price,shipping_price,rating,score,image,url,category_id,populate_search)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,NOW())
           ON DUPLICATE KEY UPDATE
             price=VALUES(price), before_price=VALUES(before_price),
             shipping_price=VALUES(shipping_price), rating=VALUES(rating),
             score=VALUES(score), image=VALUES(image),
             populate_search=VALUES(populate_search)`,
                    [
                        pr.asin, pr.title, pr.brand, pr.price, pr.beforePrice,
                        pr.shipping, pr.rating, pr.score, pr.image,
                        `https://www.amazon.com/dp/${pr.asin}`, catId
                    ]
                );
            }

            console.log(`✅ [Cat ${catId}] ${products.length} productos p${p}`);
        }

    } finally { await context.close().catch(() => {}); }
}

/* ---------- RETRIES ---------- */
async function retry(browser, cat, conn) {
    for (let i = 1; i <= RETRY_LIMIT; i++) {
        try { return await scrapeCategory(browser, cat, conn); }
        catch { console.log(`🔄 Retry ${i}/${RETRY_LIMIT} Cat ${cat.id}`); await humanPause(1500, 3000); }
    }
    console.log(`🚫 Cat ${cat.id} KO`);
}

/* ---------------- MAIN ---------------- */
(async () => {
    const conn = await mysql.createConnection(dbConfig);

    const [rows] = await conn.execute("SELECT id, url FROM categories WHERE url != ''");
    const cats = rows.map(r => ({ id: r.id, url: r.url }));
    console.log('📂 Categorías:', cats.length);
    if (!cats.length) { await conn.end(); return; }

    const browser = await chromium.launch({ headless: true, args: ['--disable-dev-shm-usage'] });

    for (let i = 0; i < cats.length; i += MAX_CONCURRENT_CONTEXTS) {
        await Promise.all(cats.slice(i, i + MAX_CONCURRENT_CONTEXTS)
            .map(c => retry(browser, c, conn)));
    }

    await browser.close();
    await conn.end();
})();
