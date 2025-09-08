// stress-test-amazon-db.js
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

async function getTotalPages(url) {
    try {
        const response = await got(url, {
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

        let nums = [];
        $(".s-pagination-container .s-pagination-item").each((_, el) => {
            const t = ($(el).text() || "").trim();
            if (/^\d+$/.test(t)) nums.push(Number(t));

            const a = el.tagName === "A" ? el : $(el).find("a")[0];
            if (a && a.attribs && a.attribs.href) {
                try {
                    const u = new URL(a.attribs.href, BASE_URL);
                    const p = u.searchParams.get("page");
                    if (p && /^\d+$/.test(p)) nums.push(Number(p));
                } catch {}
                const m2 = a.attribs.href.match(/sr_pg_(\d+)/);
                if (m2) nums.push(Number(m2[1]));
            }
        });

        return nums.length ? Math.max(...nums) : 1;
    } catch {
        return 1;
    }
}

async function scrapePage(url, page) {
    const pageUrl = `${url}&page=${page}`;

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
    $("div.s-result-item[data-asin]").each((_, el) => {
        const asin = $(el).attr("data-asin");
        if (!asin) return;

        const title = $(el).find("h2 span, h2").text().trim() || "";
        const priceNode = $(el).find(".a-price .a-offscreen").first();
        const price = priceNode.length
            ? Number(priceNode.text().replace(/[^0-9.]/g, ""))
            : 0;
        const image =
            $(el).find("img.s-image, div.s-image-fixed-height img").attr("src") || "";

        if (title && image) {
            success++;
        } else {
            fail++;
        }
    });

    return { success, fail };
}

async function main() {
    const conn = await mysql.createConnection(dbConfig);
    const [rows] = await conn.execute(
        `SELECT id, url FROM categories WHERE url != '' and id >= 112 ORDER BY id ASC`,
    );

    const start = performance.now();
    let active = 0;
    let tasks = [];
    let totalSuccess = 0;
    let totalFail = 0;
    let totalPages = 0;

    let processedCats = 0;

    function formatTime(seconds) {
        const h = String(Math.floor(seconds / 3600)).padStart(2, "0");
        const m = String(Math.floor((seconds % 3600) / 60)).padStart(2, "0");
        const s = String(Math.floor(seconds % 60)).padStart(2, "0");
        return `${h}:${m}:${s}`;
    }
    const run = async (catId, url, page) => {
        active++;
        try {
            const { success, fail } = await scrapePage(url, page);
            totalSuccess += success;
            totalFail += fail;
            console.log(`✔️ Cat ${catId} P${page}: ${success} OK / ${fail} fallidos`);

            processedCats++;

            // 👇 cada 100 categorías, mostrar acumulado
            if (processedCats % 100 === 0) {
                const elapsed = (performance.now() - start) / 1000;
                console.log(`\n📊 Checkpoint tras ${processedCats} categorías`);
                console.log(`   ⏱️ Tiempo transcurrido: ${formatTime(elapsed)}`);
                console.log(`   ✅ Total OK acumulados: ${totalSuccess}`);
                console.log(`   ❌ Total fallidos acumulados: ${totalFail}`);
            }

        } catch (err) {
            console.error(`❌ Cat ${catId} P${page} falló: ${err.message}`);
        } finally {
            active--;
        }
    };


    for (const row of rows) {
        const { id, url } = row;
        const pages = await getTotalPages(url);
        totalPages += pages;
        console.log(`📂 Categoría ${id} → ${pages} páginas → ${url}`);

        for (let p = 1; p <= pages; p++) {
            while (active >= CONCURRENCY) {
                await new Promise((res) => setTimeout(res, 25));
            }
            tasks.push(run(id, url, p));
        }
    }

    await Promise.allSettled(tasks);

    const end = performance.now();
    const totalTime = (end - start) / 1000;

    console.log(`\n🏁 Finalizado: ${totalPages} páginas scrapeadas`);
    console.log(`⏱️ Tiempo total: ${totalTime.toFixed(2)} s`);
    console.log(`✅ Productos con título+imagen: ${totalSuccess}`);
    console.log(`❌ Fallidos reales (sin título/imagen): ${totalFail}`);
    console.log(
        `📈 Requests por segundo: ${(totalPages / totalTime).toFixed(2)} RPS`
    );

    await conn.end();
}
main();
