// simple_scraper.cjs
const { getBrowser, newContextWithGuestCookie, ensurePool, getDb, humanPause} = require('../common.cjs');

const argv = process.argv.slice(2);
const urlIndex = argv.indexOf('--url');
const url = (urlIndex !== -1) ? argv[urlIndex + 1] : null;

if (!url) {
    console.error('❌ Falta el parámetro --url');
    console.log(argv)
    process.exit(1);
}

(async () => {
    const conn = await getDb();
    await ensurePool(conn);

    const browser = await getBrowser();

    const { context, page, guest } = await newContextWithGuestCookie(browser, conn);
    if (!page) {
        console.error('❌ No se pudo obtener una cookie activa');
        await browser.close();
        await conn.end();
        process.exit(1);
    }

    try {
        await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60_000 });

        await page.mouse.wheel(0, 700);
        await humanPause();

        const html = await page.content();
        console.log(html);

        // 1) Intento principal: leer números de la paginación visible
        const totalPages = await page.$$eval('.s-pagination-container .s-pagination-item', nodes => {
            const nums = [];

            for (const el of nodes) {
                // texto tipo "1", "2", "Siguiente", "Anterior", "..."
                const t = (el.textContent || '').trim();
                const m = t.match(/^\d+$/);
                if (m) nums.push(Number(m[0]));

                // si es <a> o contiene <a>, leo el param page o sr_pg_#
                const a = el.tagName === 'A' ? el : el.querySelector('a');
                if (a && a.href) {
                    try {
                        const u = new URL(a.href, location.origin);
                        const p = u.searchParams.get('page');
                        if (p && /^\d+$/.test(p)) nums.push(Number(p));

                        const m2 = a.href.match(/sr_pg_(\d+)/); // ref=sr_pg_12
                        if (m2) nums.push(Number(m2[1]));
                    } catch(_) {}
                }
            }

            if (!nums.length) return 1;
            return Math.max(...nums);
        });
        console.log(`__TOTAL_PAGES__ ${totalPages}`);

    } catch (err) {
        console.error('❌ Error al cargar la página:', err.message);
    } finally {
        await context.close().catch(() => {});
        await browser.close();
        await conn.end();
    }
})();
