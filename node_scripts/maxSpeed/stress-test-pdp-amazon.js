// stress-test-php-amazon.js
import got from "got";
import * as cheerio from "cheerio";
import { performance } from "perf_hooks";
import mysql from "mysql2/promise";

const BASE_URL = "https://www.amazon.com";

// ⚠️ Cookie que copiaste desde el navegador (para evitar bloqueos)
const COOKIE =
    "session-id=141-1093998-4389303; session-id-time=2082787201l; i18n-prefs=USD; lc-main=es_US; skin=noskin; csm-hit=tb:s-PJN63J4V7X9Z14TKCHM2|1757133996203&t:1757133997143&adb:adblk_no; ubid-main=130-4567213-1295233; rxc=AF4ObEgInhHVMcqctcU";

const CONCURRENCY = 100;

const dbConfig = {
    host: process.env.DB_HOST || "127.0.0.1",
    user: process.env.DB_USERNAME || "wapify",
    password: process.env.DB_PASSWORD || "q1w2e3r4T%_2",
    database: process.env.DB_DATABASE || "cat_amazon",
};


async function scrapePage(productId, asin) {
    const pageUrl = BASE_URL+`/dp/${asin}`;
    const response = await got(pageUrl, {
        headers: {
            "User-Agent":
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36",
            "Accept-Language": "es-ES,es;q=0.9,en;q=0.8",
            "Accept-Encoding": "gzip, deflate, br",
            Cookie: COOKIE,
        },
        timeout: { request: 20000 },
    });

    const $ = cheerio.load(response.body);

    let success = 0;
    let fail = 0;

    const title = $("#productTitle").text().trim() || "";

    if(title){
        success++;
    } else {
        fail++;
    }

    return { success, fail };
}

async function main() {
    const conn = await mysql.createConnection(dbConfig);
    const [rows] = await conn.execute(
        `SELECT id, asin FROM product_search`,
    );

    const start = performance.now();
    let active = 0;
    let tasks = [];
    let totalSuccess = 0;
    let totalFail = 0;
    let totalProducts = 0;

    let processedProducts = 0;

    function formatTime(seconds) {
        const h = String(Math.floor(seconds / 3600)).padStart(2, "0");
        const m = String(Math.floor((seconds % 3600) / 60)).padStart(2, "0");
        const s = String(Math.floor(seconds % 60)).padStart(2, "0");
        return `${h}:${m}:${s}`;
    }
    const run = async (productId, asin) => {
        active++;
        try {
            const { success, fail } = await scrapePage(productId, asin);
            totalSuccess += success;
            totalFail += fail;
            console.log(`✔️ ID ${productId} SKU ${asin}: ${success} OK / ${fail} fallidos`);

            processedProducts++;

            // 👇 cada 100 categorías, mostrar acumulado
            if (processedProducts % 100 === 0) {
                const elapsed = (performance.now() - start) / 1000;
                console.log(`\n📊 Checkpoint tras ${processedProducts} products`);
                console.log(`   ⏱️ Tiempo transcurrido: ${formatTime(elapsed)}`);
                console.log(`   ✅ Total OK acumulados: ${totalSuccess}`);
                console.log(`   ❌ Total fallidos acumulados: ${totalFail}`);
            }

        } catch (err) {
            console.error(`❌ Cat ${productId} SKU ${asin} falló: ${err.message}`);
        } finally {
            active--;
        }
    };


    for (const row of rows) {
        totalProducts++;
        const { id, asin } = row;
        console.log(`📂 Product ${id} → asin → ${asin}`);

        while (active >= CONCURRENCY) {
            await new Promise((res) => setTimeout(res, 25));
        }
        tasks.push(run(id, asin));
    }

    await Promise.allSettled(tasks);

    const end = performance.now();
    const totalTime = (end - start) / 1000;

    console.log(`\n🏁 Finalizado: ${totalProducts} páginas scrapeadas`);
    console.log(`⏱️ Tiempo total: ${totalTime.toFixed(2)} s`);
    console.log(`✅ Productos con título+imagen: ${totalSuccess}`);
    console.log(`❌ Fallidos reales (sin título/imagen): ${totalFail}`);
    console.log(
        `📈 Requests por segundo: ${(totalProducts / totalTime).toFixed(2)} RPS`
    );

    await conn.end();
}
main();
