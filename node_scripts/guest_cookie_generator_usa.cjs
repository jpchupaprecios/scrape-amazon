const { chromium } = require('playwright-extra');
const stealth      = require('puppeteer-extra-plugin-stealth')();
const mysql        = require('mysql2/promise');

chromium.use(stealth);

const dbConfig = {
    host    : process.env.DB_HOST     || '127.0.0.1',
    user    : process.env.DB_USERNAME || 'wapify',
    password: process.env.DB_PASSWORD || 'q1w2e3r4T%_2',
    database: process.env.DB_DATABASE || 'cat_amazon'
};
const args = Object.fromEntries(
    process.argv.slice(2).map(a => {
        const [k, v] = a.replace(/^--/, '').split('=');
        return [k, v];
    })
);

const HEADLESS       = args.headless === 'true';
const MAX_RETRIES    = Number(args.maxRetries || 1);
const BROWSERS_COUNT = Number(args.browsers || 5);

console.log({ HEADLESS, MAX_RETRIES, BROWSERS_COUNT });

async function insertCookies(cookies, userAgent) {
    const conn = await mysql.createConnection(dbConfig);
    try {
        const sessionId = cookies.find(c => c.name === 'session-id')?.value || null;
        const ubidMain  = cookies.find(c => c.name === 'ubid-main')?.value || null;

        if (!sessionId || !ubidMain) {
            console.log("❌ No encontré session-id o ubid-main en las cookies");
            return;
        }

        const cookieString = cookies.map(c => `${c.name}=${c.value}`).join('; ');
        const defaultExpire = new Date(Date.now() + 10*365*24*3600*1000);
        const expiresAt = new Date(
            Math.min(...cookies.map(c => c.expires || defaultExpire.getTime()/1000)) * 1000
        );

        const sql = `
            INSERT INTO amazon_guest_cookies
            (session_id, ubid_main, cookie_string, expires_at, created_at, is_active, user_agent)
            VALUES (?, ?, ?, ?, NOW(), 1, ?)
        `;
        await conn.execute(sql, [sessionId, ubidMain, cookieString, expiresAt, userAgent]);
        console.log("✅ Cookies insertadas en DB:", sessionId, ubidMain, "UA:", userAgent);
    } catch (err) {
        console.error("❌ Error insertando cookies:", err);
    } finally {
        await conn.end();
    }
}

async function waitForOrReload(page, selector, timeout = 5000, maxRetries = 3) {
    for (let i = 0; i < maxRetries; i++) {
        try {
            // Intentar esperar el selector
            await page.waitForSelector(selector, { timeout, state: 'visible' });
            return true; // lo encontró ✅
        } catch (err) {
            console.log(`⏳ Selector ${selector} no encontrado en ${timeout}ms → recargando... [Intento ${i+1}/${maxRetries}]`);
            await page.reload({ waitUntil: 'domcontentloaded' });
        }
    }
    return false; // no se encontró luego de maxRetries ❌
}

async function generateOneCookie(index) {
    const browser = await chromium.launch({ headless: HEADLESS });
    const context = await browser.newContext();
    const page    = await context.newPage();

    try {
        let attempt = 0;
        let success = false;

        while (attempt < MAX_RETRIES && !success) {
            attempt++;
            console.log(`🔄 [${index}] Intento #${attempt}`);

            await page.goto('https://www.amazon.com/', { waitUntil: 'domcontentloaded' });

            // 👇 chequeo si aparece el botón "Continue shopping"
            const continueBtn = await page.$('button.a-button-text[alt="Continue shopping"]');
            if (continueBtn) {
                console.log("⚠️ Apareció 'Continue shopping' → clickeando...");
                await continueBtn.click();
                // le das un segundo para que redirija
                await page.waitForTimeout(1000);
            }

            await page.reload();

            let waitTime = 5000;
            let retries = 3;
            //await page.waitForSelector('#glow-ingress-block');//1
            let ok = await waitForOrReload(page, '#glow-ingress-block', waitTime, retries);
            if (!ok) {
                console.log("No se encontró #glow-ingress-block después de "+retries+" recargas");
                //throw new Error("No se encontró #glow-ingress-block después de "+retries+" recargas");
            }   

            await page.click('#glow-ingress-block');

            //await page.waitForSelector('input#GLUXZipUpdateInput');//2

            ok = await waitForOrReload(page, 'input#GLUXZipUpdateInput', waitTime, retries);
            if (!ok) {

                await page.reload();

                //await page.waitForSelector('#glow-ingress-block');//1
                let ok = await waitForOrReload(page, '#glow-ingress-block', waitTime, retries);
                if (!ok) {
                    throw new Error("No se encontró #glow-ingress-block después de "+retries+" recargas");
                }

                await page.click('#glow-ingress-block');

                ok = await waitForOrReload(page, 'input#GLUXZipUpdateInput', waitTime, retries);
                if (!ok) {
                    throw new Error("No se encontró input#GLUXZipUpdateInput después de "+retries+" recargas");
                }
            }

            await page.waitForSelector('#glow-ingress-block');
            await page.fill('input#GLUXZipUpdateInput', '35004');

            await new Promise(r => setTimeout(r, 500));
            await page.click('input.a-button-input[aria-labelledby="GLUXZipUpdate-announce"]');
            await new Promise(r => setTimeout(r, 500));

            const signInBtn = await page.$('input.a-button-input[aria-label="Sign in to update your location"]');
            if (signInBtn) {
                console.log(`⚠️ [${index}] Apareció botón Sign in → clickeando...`);
                await signInBtn.click();
                await page.reload();
            } else {
                await page.reload();
            }

            await new Promise(r => setTimeout(r, 500));
            const userAgent = await page.evaluate(() => navigator.userAgent);
            

            ok = await waitForOrReload(page, '#glow-ingress-line2', waitTime, retries);
            if (!ok) {
                throw new Error("No se encontró #glow-ingress-line2 después de "+retries+" recargas");
            }

            if(ok){
                const locationText = await page.textContent('#glow-ingress-line2');
                const clean = locationText.replace(/\s+/g, ' ').trim();
                const normalized = clean.replace(/[\u200B-\u200D\uFEFF]/g, '');

                if (normalized === 'Moody 35004') {
                    const cookies = await context.cookies();
                    await insertCookies(cookies, userAgent);
                    success = true;
                } else if (normalized === 'Uruguay') {
                    console.log(`⚠️ [${index}] Todavía en Uruguay, reintentando...`);
                    await new Promise(r => setTimeout(r, 2000));
                } else {
                    console.log(`❌ [${index}] No coincidió ubicación →`, JSON.stringify(normalized));
                    break;
                }
            }
            
        }

        if (!success) {
            console.log(`❌ [${index}] No se logró cambiar ubicación`);
        }
    } catch (err) {
        console.error(`❌ [${index}] Error en flujo:`, err);
    } finally {
        await browser.close();
        console.log(`✅ [${index}] Navegador cerrado`);
    }
}

(async () => {
    await Promise.all(
        Array.from({ length: BROWSERS_COUNT }, (_, i) => generateOneCookie(i + 1))
    );
    console.log("🎉 Todos los navegadores terminaron");
})();



