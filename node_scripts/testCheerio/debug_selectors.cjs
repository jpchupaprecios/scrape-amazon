/* scrapers/debug_selectors_cheerio.cjs
 * Debug de selectores contra un HTML local usando Cheerio (sin browser).
 *
 * Uso:
 *   node scrapers/debug_selectors_cheerio.cjs --file=./test.html
 *   # para debug paso a paso:
 *   node --inspect-brk scrapers/debug_selectors_cheerio.cjs --file=./test.html
 *
 * Opcional:
 *   --dumpSel='.mi-selector'   -> imprime matches del selector que pases
 */

const fs = require('fs/promises');
const path = require('path');
const cheerio = require('cheerio');

/* ===== args ===== */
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
const FILE_PATH = path.resolve(String(ARGS.file || './htmlProd.html'));
const DUMP_SEL = ARGS.dumpSel ? String(ARGS.dumpSel) : null;

/* ===== helpers ===== */
function numFromText(t) {
  if (!t) return null;
  const clean = String(t).replace(/[^0-9.,]/g, '');
  let normalized = clean;
  const commas = (clean.match(/,/g) || []).length;
  const dots = (clean.match(/\./g) || []).length;
  if (commas && dots) normalized = clean.replace(/,/g, '');                     // en-US 1,234.56
  else if (commas && !dots) normalized = clean.replace(/\./g, '').replace(',', '.'); // es 1.234,56
  const n = parseFloat(normalized);
  return Number.isFinite(n) ? n : null;
}
const trimTxt = (s, n = 160) => (s || '').replace(/\s+/g, ' ').trim().slice(0, n);

/* ===== selectores a testear (mismos que en tu scraper) ===== */
const PRICE_SELECTORS = [
  '#attach-base-product-price',
  '#corePriceDisplay_desktop_feature_div .priceToPay .a-offscreen',
  '#priceblock_ourprice',
  '#dp-container #ppd .a-price .a-offscreen',
  '#corePrice_desktop .a-offscreen',
];

const BEFORE_SELECTORS = [
  '.aok-inline-block .a-price.a-text-price .a-offscreen',
  'td.a-span12.a-color-secondary.a-size-base .a-price.a-text-price.a-size-base .a-offscreen',
];

const RATING_SELECTORS = [
  '.reviewCountTextLinkedHistogram span',
  '[data-hook="rating-out-of-text"]',
];

const BRAND_SELECTORS = ['#bylineInfo', '#brandBylineInfo', '#brand'];

(async () => {
  const html = await fs.readFile(FILE_PATH, 'utf8');
  const $ = cheerio.load(html, { decodeEntities: false });

  /* dump opcional de un selector custom */
  if (DUMP_SEL) {
    const els = $(DUMP_SEL).toArray();
    console.log(`\n== Dump selector (${DUMP_SEL}) | matches: ${els.length} ==`);
    els.slice(0, 10).forEach((el, i) => {
      const $el = $(el);
      const tag = el.tagName;
      const id = $el.attr('id') || '';
      const cls = $el.attr('class') || '';
      console.log(`#${i + 1} <${tag}> id="${id}" class="${cls}" ->`, trimTxt($el.text()));
    });
  }

  /* title */
  const title = trimTxt($('#productTitle').text());

  /* price candidates */
  const priceCandidates = PRICE_SELECTORS.map((sel) => {
    const $el = $(sel).first();
    const text = $el.length ? $el.text().trim() : null;
    return { sel, matched: !!text, text, numeric: numFromText(text) };
  });
  const chosenPrice = priceCandidates.find(c => c.matched)?.numeric ?? null;

  /* before price candidates */
  const beforeCandidates = BEFORE_SELECTORS.map((sel) => {
    const $el = $(sel).first();
    const text = $el.length ? $el.text().trim() : null;
    return { sel, matched: !!text, text, numeric: numFromText(text) };
  });
  const chosenBefore = beforeCandidates.find(c => c.matched)?.numeric ?? null;

  /* rating candidates */
  const ratingCandidates = RATING_SELECTORS.map((sel) => {
    const $el = $(sel).first();
    const text = $el.length ? $el.text().trim() : null;
    const num = text ? numFromText((text.match(/(\d+[.,]?\d*)/) || [null, ''])[1]) : null;
    return { sel, matched: !!text, text, numeric: num };
  });
  const chosenRating = ratingCandidates.find(c => c.matched)?.numeric ?? null;

  /* brand candidates */
  const brandCandidates = BRAND_SELECTORS.map((sel) => {
    const $el = $(sel).first();
    const text = $el.length ? $el.text().trim() : null;
    return { sel, matched: !!text, text };
  });

  /* shipping via data-csa-c-delivery-price */
  const $ship = $('#deliveryBlockMessage [data-csa-c-delivery-price]').first();
  const shipAttr = $ship.attr('data-csa-c-delivery-price') || null;
  const shippingNumeric = numFromText(
    (shipAttr || '').match(/US?\$([0-9.,]+)/)?.[1] ||
    (shipAttr || '').match(/\$([0-9.]+)/)?.[1] || ''
  );

  /* prime detection (Cheerio soporta :contains) */
  const primeDetected = !!(
    $('[class*="a-icon-prime"], [aria-label*="Prime"], [alt*="Prime"]').length ||
    $('*:contains("Prime")').length
  );

  /* imágenes (muestra) */
  const images = $('img').toArray()
    .map(el => $(el).attr('src') || $(el).attr('data-src') || '')
    .filter(Boolean);

  /* score raw text */
  const scoreRaw = $('#acrCustomerReviewText').first().text().trim() || null;

  const report = {
    file: FILE_PATH,
    title,
    price: { chosen: chosenPrice, candidates: priceCandidates },
    before_price: { chosen: chosenBefore, candidates: beforeCandidates },
    rating: { chosen: chosenRating, candidates: ratingCandidates },
    score_raw_text: scoreRaw,
    brand: { candidates: brandCandidates },
    shipping: {
      selector: '#deliveryBlockMessage [data-csa-c-delivery-price]',
      attr: shipAttr,
      numeric: shippingNumeric
    },
    primeDetected,
    images: { count: images.length, sample: images.slice(0, 10) }
  };

  console.log('\n==== DEBUG SELECTORS (Cheerio) ====');
  console.dir(report, { depth: null, colors: true });

  /* Tips rápidos si no matchea el precio/rating */
  if (!chosenPrice) {
    console.log('\n[Hint] Ningún selector de precio matcheó. Revisá:');
    console.log('- ¿El HTML de test es el de la PDP completa o un fragmento?');
    console.log('- ¿El precio está renderizado por JS (no va a estar en el HTML estático)?');
    console.log('- Agregá un --dumpSel=".a-price .a-offscreen" para ver si aparece en otro contenedor.');
  }
  if (!chosenRating) {
    console.log('\n[Hint] Rating no encontrado. Probá --dumpSel="[data-hook=\\"rating-out-of-text\\"]"');
  }
})();
