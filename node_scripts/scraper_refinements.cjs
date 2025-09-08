/* scrapers/scrape-refinements.cjs
 * Extrae bloques de refinamientos y guarda en:
 *   - category_refinements
 *   - category_refinement_options
 * Flags:
 *   --fromId=100
 *   --limit=5
 *   --reset=true|false   (borra tablas antes de correr)
 */
const {
    DEFAULT_UA,
    getDb,
    getBrowser,
    ensurePool,
    newContextWithGuestCookie,
    deactivateCookie,
} = require('./common.cjs');

const args = Object.fromEntries(
    process.argv.slice(2).map(a => {
        const [k, v] = a.replace(/^--/, '').split('=');
        return [k, v ?? true];
    })
);

const FROM_ID = Number(args.fromId || 100);
const LIMIT   = Math.max(1, Math.min(Number(args.limit || 5), 500));
const RESET   = String(args.reset || 'false').toLowerCase() === 'true';

async function extractRefinementsOnPage(page) {
    return page.evaluate(() => {
        const results = [];
        const blocks  = document.querySelectorAll('#s-refinements .a-section.a-spacing-none');

        blocks.forEach(block => {
            const titleEl = block.querySelector('span');
            if (!titleEl) return;

            const displayName = titleEl.innerText.trim();
            const titleId     = titleEl.getAttribute('id') || '';
            const expectedKey = titleId.replace(/-title$/, '').replace(/^filter-/, '');

            const ul       = block.querySelector('ul');
            const liParent = ul || block.nextElementSibling;
            const liNodes  = liParent ? liParent.querySelectorAll('li') : [];

            const links = [];
            liNodes.forEach(li => {
                const a    = li.querySelector('a');
                const span = li.querySelector('span');
                if (!(a && span)) return;

                let rawName = (span.innerText || a.getAttribute('title') || '').trim();
                let slug    = rawName.toLowerCase().replace(/\s+/g, '_');
                const url   = a.href;

                const dup = slug.match(/^(\d+(\.\d+)?)_\1$/);
                if (dup) { slug = dup[1]; rawName = dup[1]; }

                const urlDecoded = decodeURIComponent(url);
                if (expectedKey && !urlDecoded.includes(expectedKey)) return;

                const params    = new URL(url).searchParams;
                const amazonKey = params.toString() || url;

                let type = 'discrete';
                if (
                    slug.includes('up_to') ||
                    slug.includes('more_than') ||
                    slug.includes('less_than') ||
                    /^\d+(\.\d+)?_to_\d+(\.\d+)?$/.test(slug) ||
                    /^\d+(\.\d+)?(_[a-z]+)?_&_above$/.test(slug) ||
                    /^\$?\d+(\.\d+)?_to_\$?\d+(\.\d+)?$/i.test(slug) ||
                    /^\$?\d+(\.\d+)?_&_above$/.test(slug)
                ) { type = 'range'; }

                links.push({
                    name: slug,
                    display_name: rawName,
                    amazon_url: url,
                    amazon_key: amazonKey,
                    type
                });
            });

            if (links.length) {
                results.push({
                    name: displayName.toLowerCase().replace(/\s+/g, '_'),
                    display_name: displayName,
                    links
                });
            }
        });
        return results;
    });
}

(async () => {
    const conn = await getDb();
    await ensurePool(conn);

    if (RESET) {
        await conn.execute('DELETE FROM category_refinement_options');
        await conn.execute('DELETE FROM category_refinements');
    }

    const [categories] = await conn.execute(
        `SELECT id, name, url
       FROM categories
      WHERE id > ?
      ORDER BY id ASC
      LIMIT ?`,
        [FROM_ID, LIMIT]
    );

    if (!categories.length) {
        console.log('No hay categorías para procesar');
        await conn.end();
        return;
    }

    const browser = await getBrowser();
    const { context, page, guest } = await newContextWithGuestCookie(browser, conn, DEFAULT_UA);
    if (!page) {
        console.error('❌ No hay cookies disponibles');
        await browser.close();
        await conn.end();
        return;
    }

    let total = 0, success = 0, error = 0;

    for (const cat of categories) {
        total++;
        console.log(`Scrapeando: ${cat.name} -> ${cat.url}`);

        try {
            await page.goto(cat.url, { waitUntil: 'domcontentloaded', timeout: 60_000 });

            const html = await page.content();
            const isCaptcha = /something went wrong/i.test(html) ||
                (await page.locator('text=Enter the characters you see').count()) > 0;

            if (isCaptcha) throw new Error('Captcha/Bloqueo detectado');

            const refinements = await extractRefinementsOnPage(page);

            for (const ref of refinements) {
                const [res] = await conn.execute(
                    `INSERT INTO category_refinements (category_id, name, display_name)
           VALUES (?,?,?)
           ON DUPLICATE KEY UPDATE display_name = VALUES(display_name)`,
                    [cat.id, ref.name, ref.display_name]
                );

                const refinementId = res.insertId ||
                    (await conn.execute(
                        `SELECT id FROM category_refinements WHERE category_id=? AND name=? LIMIT 1`,
                        [cat.id, ref.name]
                    ))[0][0]?.id;

                for (const link of ref.links) {
                    await conn.execute(
                        `INSERT INTO category_refinement_options
              (category_refinement_id, name, display_name, amazon_url, amazon_key, type)
             VALUES (?,?,?,?,?,?)
             ON DUPLICATE KEY UPDATE
               display_name=VALUES(display_name),
               amazon_url  =VALUES(amazon_url),
               type        =VALUES(type)`,
                        [refinementId, link.name, link.display_name, link.amazon_url, link.amazon_key, link.type]
                    );
                }
            }

            await conn.execute(`UPDATE categories SET has_refinements = 1 WHERE id = ?`, [cat.id]);
            console.log(`✅ ${refinements.length} filtros para: ${cat.name}`);
            success++;
        } catch (e) {
            console.log(`❌ Error en categoría ${cat.name}: ${e.message}`);
            error++;
            if (/captcha/i.test(e.message) || /Bloqueo/i.test(e.message)) {
                try { await deactivateCookie(conn, guest?.id); } catch(_) {}
                break; // salir para regenerar cookie en un próximo run
            }
        }

        console.log(`STATUS total=${total} success=${success} error=${error}`);
    }

    await context.close().catch(()=>{});
    await browser.close();
    await conn.end();
})().catch(e => {
    console.error('❌ Fatal:', e);
    process.exit(1);
});
