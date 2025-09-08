#!/usr/bin/env node
/**
 * Abre un navegador Playwright con cookies (guest cookie pool) 
 * y navega al PDP indicado. 
 * No cierra ni el context ni el browser, así podés interactuar manualmente.
 *
 * Uso:
 *   node open_pdp_manual.cjs --asin=B0CXXXXXXX [--headless=false]
 */

const { getBrowser, newContextWithGuestCookie, newMobileContext } = require('./common.cjs');

const BASE_HOST = 'https://www.amazon.com';

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    let tok = argv[i];
    if (!tok.startsWith('--')) continue;
    tok = tok.slice(2);
    const eq = tok.indexOf('=');
    if (eq >= 0) args[tok.slice(0, eq)] = tok.slice(eq + 1);
    else {
      const key = tok;
      const val = (argv[i + 1] && !argv[i + 1].startsWith('--')) ? argv[++i] : true;
      args[key] = val;
    }
  }
  return args;
}

const ARGS = parseArgs(process.argv.slice(2));
const ASIN = String(ARGS.asin || '').trim().toUpperCase();
const HEADLESS = (ARGS.headless === 'false' ? false : true);

if (!/^[A-Z0-9]{10}$/.test(ASIN)) {
  console.error('❌ Debes pasar un ASIN válido con --asin=XXXXXXXXXX');
  process.exit(2);
}

(async () => {
  const browser = await getBrowser(HEADLESS);
  let context, page;

  try {
    const ctx = await newContextWithGuestCookie(browser, { execute: async()=>{} }, HEADLESS)
      .catch(() => ({ context: null, page: null }));

    if (ctx && ctx.context && ctx.page) {
      ({ context, page } = ctx);
    } else {
      context = await newMobileContext(browser, null, HEADLESS);
      page = await context.newPage();
    }

    const dpUrl = `${BASE_HOST}/dp/${encodeURIComponent(ASIN)}`;
    await page.goto(dpUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });

    console.log(`✅ Navegador abierto en ${dpUrl}`);
    console.log('👉 Podés interactuar manualmente ahora.');
    console.log('   (No se cerrará automáticamente el browser ni el context)');
  } catch (err) {
    console.error('❌ Error abriendo PDP:', err);
  }
})();
