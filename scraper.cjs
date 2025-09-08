const { chromium } = require('playwright');
const mysql = require('mysql2/promise');
const fs = require('fs');
const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });

const MAX_NAVIGATORS = 45;
const MAX_PAGES = 2;
const CATEGORY_TIMEOUT = 15 * 60 * 1000; // 15 min

const userAgents = [
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/115 Safari/537.36",
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Safari/605.1.15",
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/114 Safari/537.36",
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:109.0) Gecko/20100101 Firefox/117.0"
];

const COOKIES_DIR = path.join(__dirname, "cookies");
if (!fs.existsSync(COOKIES_DIR)) fs.mkdirSync(COOKIES_DIR);

const dbConfig = {
    host: process.env.DB_HOST || '127.0.0.1',
    user: process.env.DB_USERNAME || 'wapify',
    password: process.env.DB_PASSWORD || 'q1w2e3r4T%_2',
    database: process.env.DB_DATABASE || 'cat_amazon'
};

async function scrapeCategory(browser, category, connection) {
    const { id: categoryId, url: urlCategoria } = category;
    const context = await browser.newContext({
        userAgent: userAgents[Math.floor(Math.random() * userAgents.length)]
    });
    const page = await context.newPage();

    try {
        console.log(`🔹 [Cat ${categoryId}] Iniciando scraping: ${urlCategoria}`);
        const startTime = Date.now();

        for (let pageNum = 1; pageNum <= MAX_PAGES; pageNum++) {
            const url = `${urlCategoria}&page=${pageNum}`;
            await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 })
                     .catch(() => console.log("⏳ Timeout en:", url));
            await page.mouse.wheel(0, 500);
            await page.waitForTimeout(1000 + Math.random() * 500);

            if (await page.locator('text=Enter the characters you see').count() > 0) {
                console.log("⚠️ Captcha detectado en", url);
                continue;
            }

            const products = await page.$$eval('[data-asin]', items => {
                return items.map(i => {
                    const asin = i.getAttribute('data-asin');
                    if (!asin) return null;

                    const text = i.textContent.toLowerCase();
                    if (text.includes('patrocinado') || text.includes('sponsored')) return null;

                    const title = i.querySelector('h2.a-text-normal')?.innerText.trim() || '';
                    if (!title) return null;

                    const price = parseFloat(i.querySelector('.a-price .a-offscreen')?.innerText.replace(/[^0-9.]/g, '')) || 0;
                    const beforePrice = parseFloat(i.querySelector('.a-price.a-text-price .a-offscreen')?.innerText.replace(/[^0-9.]/g, '')) || 0;
                    const shippingText = i.querySelector('div[data-cy="delivery-recipe"] div')?.innerText || '';
                    let shipping = 0;
                    if (shippingText && !/free|gratis/i.test(shippingText)) {
                        const m = shippingText.match(/\d+(\.\d+)?/);
                        if (m) shipping = parseFloat(m[0]);
                    }
                    const rating = parseFloat(i.querySelector('.a-icon-alt')?.innerText) || 0;
                    const score = parseInt((i.querySelector('.a-size-base')?.innerText || '0').replace(/\D/g, '')) * 1000 || 0;
                    const brand = i.querySelector(".a-row.a-size-base.a-color-secondary .a-size-base-plus.a-color-base")?.innerText.trim() || '';
                    const image = i.querySelector('img.s-image')?.src || '';

                    return { asin, title, brand, price, beforePrice, shipping, rating, score, image };
                }).filter(Boolean);
            });

            for (const p of products) {
                await connection.execute(
                    `INSERT INTO products
                    (asin, title, brand, price, before_price, shipping_price, rating, score, image, url, category_id)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON DUPLICATE KEY UPDATE 
                        price=VALUES(price),
                        before_price=VALUES(before_price),
                        shipping_price=VALUES(shipping_price),
                        rating=VALUES(rating),
                        score=VALUES(score),
                        image=VALUES(image)`,
                    [p.asin, p.title, p.brand, p.price, p.beforePrice, p.shipping, p.rating, p.score,
                     p.image, `https://www.amazon.com/dp/${p.asin}`, categoryId]
                );
            }

            console.log(`✅ [Cat ${categoryId}] ${products.length} productos en página ${pageNum}`);
        }

        console.log(`⏱️ [Cat ${categoryId}] Finalizado en ${(Date.now() - startTime) / 1000}s`);
    } catch (e) {
        console.error("❌ Error en categoría:", categoryId, e);
    } finally {
        if (!page.isClosed()) await page.close().catch(() => {});
        await context.close().catch(() => {});
    }
}

(async () => {
    const connection = await mysql.createConnection(dbConfig);
    const [rows] = await connection.execute(
        "SELECT id, url FROM categories WHERE url IS NOT NULL AND url != ''"
    );

    const categorias = rows.map(r => ({ id: r.id, url: r.url }));
    console.log("📂 Categorías cargadas:", categorias.length);

    if (categorias.length === 0) {
        console.log("⚠️ No se encontraron categorías con URL en la base de datos.");
        await connection.end();
        return;
    }

    const chunkSize = Math.ceil(categorias.length / MAX_NAVIGATORS);
    const chunks = Array.from({ length: MAX_NAVIGATORS }, (_, i) => categorias.slice(i * chunkSize, (i + 1) * chunkSize));

    const browserInstances = [];
    for (const chunk of chunks) {
        const browser = await chromium.launch({ headless: true, args: ['--disable-dev-shm-usage'] });
        browserInstances.push({ browser, chunk, startTime: Date.now() });
    }

    // Watchdog que revisa cada 5 minutos y reinicia navegadores colgados
    setInterval(async () => {
    const now = Date.now();
    for (const instance of browserInstances) {
        if (now - instance.startTime > CATEGORY_TIMEOUT) {
            console.log("⚠️ Reiniciando navegador colgado...");
            try { await instance.browser.close(); } catch {}
            instance.browser = await chromium.launch({ headless: true });
            instance.startTime = Date.now();
        }
    }
}, 5 * 60 * 1000);

    await Promise.all(browserInstances.map(async ({ browser, chunk }) => {
        for (const cat of chunk) {
            await scrapeCategory(browser, cat, connection);
        }
        await browser.close();
    }));

    await connection.end();
})();
