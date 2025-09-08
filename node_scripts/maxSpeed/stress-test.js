// stress-scrape.js
import got from "got";
import * as cheerio from "cheerio";
import { performance } from "perf_hooks";
import { URL } from "url";

const URL_BASE = "https://books.toscrape.com/";
const PAGE_URL = URL_BASE + "catalogue/page-";

const TOTAL_REQUESTS = 1000;  // cuántas requests lanzar
const CONCURRENCY = 50;      // cuántas en paralelo

async function scrapePage(i) {
    // rotamos entre las 50 páginas reales
    const page = ((i - 1) % 50) + 1;
    const url = `${PAGE_URL}${page}.html`;

    const response = await got(url, { timeout: { request: 10000 } });
    const $ = cheerio.load(response.body);

    const books = [];
    $(".product_pod").each((_, el) => {
        const title = $(el).find("h3 a").attr("title");
        const price = $(el).find(".price_color").text();
        const img = $(el).find("img").attr("src");
        const imgUrl = new URL(img, URL_BASE).href;

        books.push({ title, price, imgUrl });
    });

    return { page, books };
}

async function main() {
    const start = performance.now();

    const tasks = [];
    let active = 0;
    let completed = 0;

    // acumuladores
    let totalProducts = 0;
    const seen = new Set(); // para contar únicos

    const run = async (i) => {
        active++;
        try {
            const { page, books } = await scrapePage(i);
            completed++;
            totalProducts += books.length;

            // metemos clave única por combinación
            books.forEach((b) => {
                seen.add(`${b.title}|${b.price}|${b.imgUrl}`);
            });

            if (i % 100 === 0) {
                console.log(
                    `✔️ Request ${i} (página real ${page}) → ${books.length} libros`
                );
            }
        } catch (err) {
            console.error(`❌ Request ${i} falló: ${err.message}`);
        } finally {
            active--;
        }
    };

    for (let i = 1; i <= TOTAL_REQUESTS; i++) {
        while (active >= CONCURRENCY) {
            await new Promise((res) => setTimeout(res, 5));
        }
        tasks.push(run(i));
    }

    await Promise.allSettled(tasks);

    const end = performance.now();
    const totalTime = (end - start) / 1000;

    console.log(`\n🏁 Finalizado: ${completed}/${TOTAL_REQUESTS} requests completadas`);
    console.log(`⏱️ Tiempo total: ${totalTime.toFixed(2)} s`);
    console.log(`⚡ Promedio por request: ${(totalTime / TOTAL_REQUESTS).toFixed(4)} s`);
    console.log(`📈 Requests por segundo: ${(TOTAL_REQUESTS / totalTime).toFixed(2)} RPS`);
    console.log(`📄 Páginas scrapeadas: ${completed}`);
    console.log(`📚 Productos extraídos (con duplicados): ${totalProducts}`);
    console.log(`🔑 Productos únicos: ${seen.size}`);
}
main();
