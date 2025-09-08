/* scrapers/scrape-products.cjs
 * Scrapea resultados de búsqueda/listado y guarda en product_search
 * Flags:
 *   --maxPages=7
 *   --concurrency=55
 *   --retry=1
 */

const {
    SELECTOR_ITEMS,
    nowRunTs,
    humanPause,
    getDb,
    getBrowser,
    ensurePool,
    newContextWithGuestCookie,
    deactivateCookie,
} = require('./common.cjs');

/* ================== FLAGS (robusto) ================== */
function parseArgs(argv) {
    const args = {};
    for (let i = 0; i < argv.length; i++) {
        let tok = argv[i];
        if (!tok.startsWith('--')) continue;
        tok = tok.slice(2);
        const eq = tok.indexOf('=');
        if (eq >= 0) {
            args[tok.slice(0, eq)] = tok.slice(eq + 1);
        } else {
            const key = tok;
            const val = (argv[i + 1] && !argv[i + 1].startsWith('--')) ? argv[++i] : true;
            args[key] = val;
        }
    }
    return args;
}

const ARGS = parseArgs(process.argv.slice(2));
const MAX_PAGES_ARG = Math.max(0, Number(ARGS.maxPages || 0)); // 0 = sin tope
const CONC          = Math.max(1, Number(ARGS.concurrency || 55));
const RETRY_LIMIT   = Math.max(0, Number(ARGS.retry || 1));

const RUN_TS = nowRunTs();

/* ================== SCRAPE POR CATEGORÍA ================== */
async function scrapeCategory(page, cat, conn, guest) {
    // 1) Cargar primera página
    const first = new URL(cat.url, 'https://www.amazon.com');
    first.searchParams.set('page', '1');

    await page.goto(first.toString(), { waitUntil: 'domcontentloaded', timeout: 60_000 })
        .catch(() => { /* si falla, que reintente el caller */ });

    // 2) Captcha/Bloqueo?
    let html = await page.content();
    let blocked = /something went wrong/i.test(html) ||
        (await page.locator('text=Enter the characters you see').count()) > 0;
    if (blocked) {
        await deactivateCookie(conn, guest?.id).catch(()=>{});
        throw new Error('Captcha/Bloqueo detectado');
    }

    // 3) Esperar que exista el contenedor de resultados/paginación
    await page.waitForSelector('.s-main-slot, .s-pagination-container', { timeout: 15000 })
        .catch(() => {});

    // 4) Calcular totalPages (DOM)
    let totalPages = await page.$$eval('.s-pagination-container .s-pagination-item', nodes => {
        const nums = [];
        for (const el of nodes) {
            const t = (el.textContent || '').trim();
            if (/^\d+$/.test(t)) nums.push(Number(t));

            const a = el.tagName === 'A' ? el : el.querySelector('a');
            if (a && a.href) {
                try {
                    const u = new URL(a.href, location.origin);
                    const p = u.searchParams.get('page');
                    if (p && /^\d+$/.test(p)) nums.push(Number(p));
                } catch(_) {}
                const m2 = a.href.match(/sr_pg_(\d+)/);
                if (m2) nums.push(Number(m2[1]));
            }
        }
        return nums.length ? Math.max(...nums) : 1;
    }).catch(() => 1);

    // 4b) Fallback por HTML si hiciera falta
    if (!totalPages || totalPages < 1) {
        const nums = [];
        for (const m of html.matchAll(/(?:[?&])page=(\d+)/g)) nums.push(Number(m[1]));
        for (const m of html.matchAll(/sr_pg_(\d+)/g)) nums.push(Number(m[1]));
        totalPages = nums.length ? Math.max(...nums) : 1;
    }

    console.log(`__TOTAL_PAGES__ ${cat.id} ${totalPages}`);

    // 5) Determinar cuántas páginas visitar
    const pagesToVisit = MAX_PAGES_ARG ? Math.min(MAX_PAGES_ARG, totalPages) : totalPages;

    await conn.execute(
        'UPDATE categories SET total_pages = ? WHERE id = ?',
        [totalPages, cat.id]
    );

    // 6) Loop de páginas
    let ok = false;

    for (let p = 1; p <= pagesToVisit; p++) {
        const u = new URL(cat.url, 'https://www.amazon.com');
        u.searchParams.set('page', String(p));

        try {
            await page.goto(u.toString(), { waitUntil: 'domcontentloaded', timeout: 60_000 });
        } catch {
            continue; // si una página falla, intento con la siguiente
        }

        html = await page.content();
        blocked = /something went wrong/i.test(html) ||
            (await page.locator('text=Enter the characters you see').count()) > 0;
        if (blocked) {
            await deactivateCookie(conn, guest?.id).catch(()=>{});
            break; // cookie quemada, corto esta categoría
        }

        await page.mouse.wheel(0, 700);
        await humanPause();

        const products = await page.$$eval(
            SELECTOR_ITEMS,
            (nodes, currentPage) => nodes.map(card => {
                const take = (s, rx) => s?.match(rx)?.[1] || null;

                const asin = card.getAttribute('data-asin')
                    || take(card.querySelector('[data-csa-c-item-id]')?.getAttribute('data-csa-c-item-id'),
                        /amzn1\.asin\.([A-Z0-9]{10})/)
                    || take(card.querySelector('a[href*="/dp/"]')?.getAttribute('href'),
                        /\/dp\/([A-Z0-9]{10})/);
                if (!asin) return null;

                const txt = (card.textContent || '').toLowerCase();
                if (card.classList.contains('AdHolder')
                    || card.querySelector('.puis-sponsored-label-text')
                    || txt.includes('patrocinado') || txt.includes('sponsored')) return null;

                const title = card.querySelector('h2 span, h2')?.innerText.trim() || '';
                if (!title) return null;

                const priceNode = card.querySelector('.a-price .a-offscreen');
                const price     = priceNode ? Number(priceNode.textContent.replace(/[^0-9.]/g, '')) : 0;
                const before    = Number(card.querySelector('.a-price.a-text-price .a-offscreen')
                    ?.textContent.replace(/[^0-9.]/g, '')) || 0;

                let shipping = 0;
                const ship = card.querySelector('[data-cy="delivery-recipe"] div');
                if (ship && !/free|gratis/i.test(ship.innerText)) {
                    const m = ship.innerText.match(/\d+(\.\d+)?/); if (m) shipping = Number(m[0]);
                }

                const rating = Number(card.querySelector('.a-icon-alt')?.innerText) || 0;
                const score  = Number((card.querySelector('.a-size-base')?.innerText || '')
                    .replace(/\D/g, '')) * 1000 || 0;

                const brand  = card.querySelector('.a-size-base-plus.a-color-base, .a-size-base.a-color-base')
                    ?.innerText.trim() || '';
                const image  = card.querySelector('img.s-image, div.s-image-fixed-height img')?.src || '';

                return {
                    asin, title, brand, price, beforePrice: before, shipping,
                    rating, score, image, page: currentPage
                };
            }).filter(Boolean),
            p
        );

        for (const pr of products) {
            await conn.execute(
                `INSERT INTO product_search
          (asin,title,brand,price,before_price,shipping_price,rating,score,image,url,category_id,page,populate_search)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
         ON DUPLICATE KEY UPDATE
          price=VALUES(price), before_price=VALUES(before_price), shipping_price=VALUES(shipping_price),
          rating=VALUES(rating), score=VALUES(score), image=VALUES(image), page=VALUES(page),
          populate_search=VALUES(populate_search)`,
                [
                    pr.asin, pr.title, pr.brand, pr.price, pr.beforePrice, pr.shipping, pr.rating, pr.score,
                    pr.image, `https://www.amazon.com/dp/${pr.asin}`, cat.id, pr.page, RUN_TS
                ]
            );
        }

        ok = true;
    }

    return ok;
}

/* ================== RETRIES ================== */
async function retryWith(page, cat, conn, guest) {
    for (let i = 0; i <= RETRY_LIMIT; i++) {
        try { return await scrapeCategory(page, cat, conn, guest); }
        catch (e) { await humanPause(1500, 3000); }
    }
    return false;
}

/* ================== MAIN ================== */
(async () => {
    const conn = await getDb();

    await conn.execute(
        `INSERT INTO schedules (name,value)
     VALUES (?,?)
     ON DUPLICATE KEY UPDATE value = VALUES(value)`,
        ['populate_search', RUN_TS]
    );

    const [rows] = await conn.execute(
        `SELECT id, url FROM categories WHERE url != ''`
    );
    const cats = rows.map(r => ({ id: r.id, url: r.url }));
    console.log(`__TOTAL_CATS__ ${cats.length}`);
    if (!cats.length) { await conn.end(); return; }

    const browser = await getBrowser();

    for (let i = 0; i < cats.length; i += CONC) {
        await ensurePool(conn);

        const chunk = cats.slice(i, i + CONC);
        await Promise.all(chunk.map(async (cat) => {
            console.log(`__START_CAT__ ${cat.id}`);
            const { context, page, guest } = await newContextWithGuestCookie(browser, conn);
            if (!page) { console.log(`__ERROR_CAT__ ${cat.id} ❌ Sin cookies`); return; }

            let ok = false;
            try { ok = await retryWith(page, cat, conn, guest); }
            finally { await context.close().catch(() => {}); }

            console.log(ok ? `__SUCCESS_CAT__ ${cat.id}` : `__ERROR_CAT__ ${cat.id}`);
        }));
    }

    await browser.close();
    await conn.end();
})().catch(e => {
    console.error('❌ Fatal:', e);
    process.exit(1);
});
