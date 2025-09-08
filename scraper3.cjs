const { chromium } = require('playwright');
const mysql  = require('mysql2/promise');
const fs     = require('fs');
const path   = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });

/* CONFIGURACIÓN */
const MAX_CONCURRENT_CONTEXTS = 40;
const MAX_PAGES               = 2;
const RETRY_LIMIT             = 3;

/* USER-AGENTS */
const userAgents = [
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/115 Safari/537.36",
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Safari/605.1.15",
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/114 Safari/537.36",
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:109.0) Gecko/20100101 Firefox/117.0"
];

/* DB */
const dbConfig = {
  host    : process.env.DB_HOST     || '127.0.0.1',
  user    : process.env.DB_USERNAME || 'wapify',
  password: process.env.DB_PASSWORD || 'q1w2e3r4T%_2',
  database: process.env.DB_DATABASE || 'cat_amazon'
};

/* Carpetas de logs */
const HTML_DIR  = path.join(__dirname, 'html_logs');
const ERROR_DIR = path.join(__dirname, 'error_logs');

/* Vacía y recrea directorios */
[HTML_DIR, ERROR_DIR].forEach(dir => {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
});

/* Selector universal */
const SELECTOR_ITEMS =
  '[data-asin],' +
  'div._octopus-search-result-card_style_apbSearchResultItem__2-mx4,' +
  'div[data-component-type="s-search-result"][data-asin]';

/* ---------------- SCRAPER POR CATEGORÍA ---------------- */
async function scrapeCategory(browser, { id: catId, url }, conn) {
  const context = await browser.newContext({
    userAgent: userAgents[Math.floor(Math.random() * userAgents.length)]
  });
  const page = await context.newPage();

  try {
    console.log(`🔹 [Cat ${catId}] ${url}`);

    for (let p = 1; p <= MAX_PAGES; p++) {
      const pageUrl = `${url}&page=${p}`;
      try { await page.goto(pageUrl, { waitUntil: 'domcontentloaded', timeout: 60_000 }); }
      catch { console.log(`⏳ Timeout ${pageUrl}`); continue; }

      /* --- Guardar HTML (siempre) --- */
      const html = await page.content();
      const htmlName = p === 1 ? `${catId}.html` : `${catId}_${p}.html`;
      fs.writeFileSync(path.join(HTML_DIR, htmlName), html, 'utf8');

      /* --- Detectar página de error Amazon 500/503 --- */
      if (/something went wrong/i.test(html)) {
        fs.appendFileSync(path.join(ERROR_DIR, `${catId}.log`), `${pageUrl}\n`, 'utf8');
        console.log(`❗ Error 5xx registrado (Cat ${catId}, pág ${p})`);
        continue; // saltar extracción
      }

      /* Scroll ligero para lazy-load */
      await page.mouse.wheel(0, 800);
      await page.waitForTimeout(800);

      if (await page.locator('text=Enter the characters you see').count()) {
        console.log(`⚠️ Captcha en ${pageUrl}`); continue;
      }

      /* --- EXTRAER PRODUCTOS --- */
      const products = await page.$$eval(SELECTOR_ITEMS, nodes => nodes.map(card => {
        /* ASIN */
        let asin = card.getAttribute('data-asin') || null;
        if (!asin) {
          const m = (card.querySelector('[data-csa-c-item-id]')?.getAttribute('data-csa-c-item-id') || '')
                    .match(/amzn1\.asin\.([A-Z0-9]{10})/);
          asin = m ? m[1] : null;
        }
        if (!asin) {
          const m = (card.querySelector('a[href*="/dp/"]')?.getAttribute('href') || '')
                    .match(/\/dp\/([A-Z0-9]{10})/);
          asin = m ? m[1] : null;
        }
        if (!asin) return null;

        /* Filtrar patrocinados */
        const txt = (card.textContent || '').toLowerCase();
        if (card.classList.contains('AdHolder') ||
            card.querySelector('.puis-sponsored-label-text') ||
            txt.includes('patrocinado') || txt.includes('sponsored')) return null;

        /* TÍTULO */
        const title =
          card.querySelector('[data-cy="title-recipe"] h2 span')?.innerText.trim() ||
          card.querySelector('[data-cy="title-recipe"] h2')?.innerText.trim()      ||
          card.querySelector('h2 span')?.innerText.trim()                          ||
          card.querySelector('h2')?.innerText.trim()                               || '';
        if (!title) return null;

        /* PRECIO */
        const priceNode =
          card.querySelector('[data-cy="price-recipe"] .a-offscreen') ||
          card.querySelector('.a-price .a-offscreen')                 ||
          card.querySelector('[data-cy="price-recipe"] span.a-color-base') ||
          card.querySelector('span.a-color-base');
        const price = priceNode ? parseFloat(priceNode.innerText.replace(/[^0-9.]/g, '')) : 0;

        const beforePrice =
          parseFloat(card.querySelector('.a-price.a-text-price .a-offscreen')?.innerText.replace(/[^0-9.]/g, '')) || 0;

        /* ENVÍO */
        let shipping = 0;
        const ship = card.querySelector('[data-cy="delivery-recipe"] div');
        if (ship && !/free|gratis/i.test(ship.innerText)) {
          const m = ship.innerText.match(/\d+(\.\d+)?/); if (m) shipping = parseFloat(m[0]);
        }

        /* RATING & SCORE */
        const rating = parseFloat(card.querySelector('.a-icon-alt')?.innerText) || 0;
        const score  = parseInt((card.querySelector('.a-size-base')?.innerText || '').replace(/\D/g, ''))*1000 || 0;

        /* MARCA */
        const brand =
          card.querySelector('.a-size-base-plus.a-color-base')?.innerText.trim() ||
          card.querySelector('.a-size-base.a-color-base')?.innerText.trim()      || '';

        /* IMG */
        const image =
          card.querySelector('img.s-image')?.src ||
          card.querySelector('div.s-image-fixed-height img')?.src || '';

        return { asin, title, brand, price, beforePrice, shipping, rating, score, image };
      }).filter(Boolean));

      /* --- GUARDAR BD --- */
      for (const p of products) {
        await conn.execute(
          `INSERT INTO products
           (asin,title,brand,price,before_price,shipping_price,rating,score,image,url,category_id)
           VALUES (?,?,?,?,?,?,?,?,?,?,?)
           ON DUPLICATE KEY UPDATE
             price=VALUES(price),before_price=VALUES(before_price),
             shipping_price=VALUES(shipping_price),rating=VALUES(rating),
             score=VALUES(score),image=VALUES(image)`,
          [p.asin,p.title,p.brand,p.price,p.beforePrice,p.shipping,
           p.rating,p.score,p.image,`https://www.amazon.com/dp/${p.asin}`,catId]
        );
      }

      console.log(`✅ [Cat ${catId}] ${products.length} productos p${p}`);
    }

  } finally { await context.close().catch(() => {}); }
}

/* ---------- WRAPPER CON REINTENTOS ---------- */
async function retry(browser, cat, conn){
  for(let i=1;i<=RETRY_LIMIT;i++){
    try { return await scrapeCategory(browser,cat,conn); }
    catch { console.log(`🔄 Retry ${i}/${RETRY_LIMIT} Cat ${cat.id}`); }
  }
  console.log(`🚫 Cat ${cat.id} agotó reintentos`);
}

/* ------------------------ MAIN ------------------------ */
(async ()=>{
  const conn = await mysql.createConnection(dbConfig);
  const [rows] = await conn.execute("SELECT id,url FROM categories WHERE url!=''");
  const cats = rows.map(r=>({id:r.id,url:r.url}));
  console.log('📂 Categorías:', cats.length);
  if(!cats.length){await conn.end();return;}

  const browser = await chromium.launch({headless:true,args:['--disable-dev-shm-usage']});

  for(let i=0;i<cats.length;i+=MAX_CONCURRENT_CONTEXTS){
    await Promise.all(cats.slice(i,i+MAX_CONCURRENT_CONTEXTS)
      .map(c=>retry(browser,c,conn)));
  }

  await browser.close();
  await conn.end();
})();
