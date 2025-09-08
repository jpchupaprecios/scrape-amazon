#!/usr/bin/env node
/* scrapers/scrape_one_pdp.cjs
 * Uso:
 *   node scrapers/scrape_one_pdp.cjs --asin=B0CXXXXXXX [--headless=true] [--timeout=60000]
 *
 * Salida:
 *   JSON por stdout con la forma:
 *   {
 *     product_pdp: {...},
 *     product_pdp_html: { html: "<div>...</div>" },
 *     product_pdp_thumbs: [{src: "..."}],
 *     product_pdp_feature_groups: [...],
 *     product_pdp_variants: [...],
 *     product_pdp_related_products: [...],
 *     product_pdp_offers: [...]
 *   }
 */

const { getBrowser, newContextWithGuestCookie, newMobileContext, humanPause } = require('./common.cjs');
const cheerio = require('cheerio');

const BASE_HOST = 'https://www.amazon.com';

/* ================== FLAGS ================== */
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
const TIMEOUT = Math.max(10_000, Number(ARGS.timeout || 60_000));

if (!/^[A-Z0-9]{10}$/.test(ASIN)) {
  console.error('❌ Debes pasar un ASIN válido con --asin=XXXXXXXXXX');
  process.exit(2);
}

/* ================== HELPERS (copias ligeras del scraper principal) ================== */
function pageExtractor() {
  const getText = (sel) => {
    const el = document.querySelector(sel);
    return el ? (el.textContent || '').trim() : '';
  };
  const priceFormat = (s) => {
    const t = (s || '').replace(/[^\d.,]/g, '').replace(',', '');
    const n = parseFloat(t);
    return Number.isFinite(n) ? n : 0;
  };
  const cleanSpecText = (t) => (t || '')
    .replace(/[\u200E\u200F\u061C]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[:：\-\s]+/, '')
    .replace(/[:：\s]+$/, '');
  const slugify = (t) => {
    t = (t || '').normalize('NFD').replace(/\p{Diacritic}+/gu, '');
    t = t.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
    return t || 'attr';
  };
  const normalizeFeature = (rawName, rawValue) => {
    const name = slugify(rawName);
    let valueText = rawValue;
    let type = 'discrete';
    let value_number = null, value_min = null, value_max = null, unit = null, value_json = null;
    const v = (rawValue || '').toLowerCase().trim();
    if (/^(sí|si|yes|true)$/.test(v)) { type='boolean'; value_number=1.0; valueText='Sí'; return { name, valueText, type, value_number, value_min, value_max, unit, value_json }; }
    if (/^(no|false)$/.test(v)) { type='boolean'; value_number=0.0; valueText='No'; return { name, valueText, type, value_number, value_min, value_max, unit, value_json }; }
    const rxDim = /(\d+(?:[.,]\d+)?)\s*[x×]\s*(\d+(?:[.,]\d+)?)(?:\s*[x×]\s*(\d+(?:[.,]\d+)?))?\s*("?cm|mm|in|ft|kg|lb|g|l|ml|")?/i;
    const md = rawValue && rawValue.match(rxDim);
    if (md) {
      const nums = [md[1], md[2], md[3]].filter(Boolean).map(s => parseFloat(String(s).replace(',', '.')));
      unit = md[4] ? md[4].replace(/"/g, '').trim() : null;
      type = 'range'; value_min = Math.min(...nums); value_max = Math.max(...nums);
      value_json = { dimensions: nums, unit };
      return { name, valueText, type, value_number, value_min, value_max, unit, value_json };
    }
    const rxNum = /(\d+(?:[.,]\d+)?)[\s]*((?:cm|mm|in|ft|kg|lb|g|l|ml|w|v|hz|eu)\b)?/i;
    const mn = rawValue && rawValue.match(rxNum);
    if (mn) {
      const num = parseFloat(String(mn[1]).replace(',', '.'));
      unit = mn[2] ? mn[2].toLowerCase() : null;
      if (Number.isFinite(num) && num !== 0) { type='number'; value_number=num; return { name, valueText, type, value_number, value_min, value_max, unit, value_json }; }
    }
    return { name, valueText, type, value_number, value_min, value_max, unit, value_json };
  };
  const extractTitle = () => {
    const t = getText('#productTitle');
    return t ? t.replace(/%/g, ' Porciento ') : '';
  };
  const extractBrand = () => {
    let txt = getText('#bylineInfo') || getText('#brandBylineInfo') || getText('#brand') || '';
    if (!txt) return '';
    txt = txt.replace(/[\u200E\u200F\u061C]/g, '').replace(/\s+/g, ' ').trim();
    let m;
    if ((m = txt.match(/^\s*(?:marca|brand)\s*:\s*(.+)$/i))) return m[1].trim();
    if ((m = txt.match(/^\s*visit\s+the\s+(.+?)\s+store\s*$/i))) return m[1].trim();
    if ((m = txt.match(/^\s*visit(?:a|e)?.*tienda.*\s+(.+?)\s*$/i))) return m[1].trim();
    if ((m = txt.match(/^(.+?)\s+(?:store|tienda|loja|boutique)\s*$/i))) return m[1].trim();
    return txt.replace(/\bvisit(?:a|e)?\b|\bvisit\b/gi,'')
              .replace(/\bthe\b|\bla\b|\bel\b/gi,'')
              .replace(/\bde\b|\bda\b|\bdo\b/gi,'')
              .replace(/\bstore\b|\btienda\b|\bloja\b|\bboutique\b/gi,'')
              .replace(/^\s*marca\s*:\s*|\s*brand\s*:\s*/i,'')
              .replace(/\s+/g,' ').trim();
  };
  const extractScore = () => {
    const t = getText('#acrCustomerReviewText');
    const n = (t || '').replace(/[^\d]/g,''); return n ? Number(n) : 0;
  };
  const extractRating = () => {
    let t = getText('.reviewCountTextLinkedHistogram span') || getText('[data-hook="rating-out-of-text"]');
    if (!t) return 0;
    const m = t.match(/(\d+(?:[.,]\d+)?)/);
    return m ? parseFloat(m[1].replace(',', '.')) : 0;
  };
  const extractBeforePrice = () => {
    const a = document.querySelector('.aok-inline-block .a-price.a-text-price .a-offscreen')
      || document.querySelector('td.a-span12.a-color-secondary.a-size-base .a-price.a-text-price.a-size-base .a-offscreen');
    return a ? (a.textContent || '').replace(/[^\d.,]/g,'') : '';
  };
  const priceToNumber = (s) => {
    if (!s) return 0;
    const m = String(s).match(/(\d{1,3}(?:,\d{3})*(?:\.\d{2})?|\d+(?:\.\d{2})?)/);
    if (!m) return 0;
    return Number(m[1].replace(/,/g,''));
  };
  const extractCurrentPrice = () => {
    const sels = [
      '#attach-base-product-price',
      '#corePriceDisplay_desktop_feature_div .priceToPay .a-offscreen',
      '#priceblock_ourprice',
      '#dp-container #ppd .a-price .a-offscreen',
      '#corePrice_desktop .a-offscreen',
    ];
    let best=0;
    for (const sel of sels) {
      const n = document.querySelector(sel);
      if (n) {
        const p = priceToNumber(n.textContent || '');
        if (p > best) best = p;
      }
      if (best>0) break;
    }
    return best;
  };
  const extractShippingPrice = () => {
    const n = document.querySelector('#deliveryBlockMessage [data-csa-c-delivery-price]');
    if (!n) return 0;
    const txt = n.getAttribute('data-csa-c-delivery-price') || '';
    if (/gratis|free/i.test(txt)) return 0;
    const m = txt.match(/US?\$([0-9.,]+)/) || txt.match(/\$([0-9.]+)/);
    return m ? priceToNumber(m[1]) : 0;
  };
  const extractImages = () => {
    let main=''; const thumbs=new Set();
    const canvas = document.querySelector('#img-canvas');
    if (canvas) { canvas.querySelectorAll('img').forEach(img => {
      const src = img.getAttribute('src') || img.getAttribute('data-src') || '';
      if (src && /\.jpg/i.test(src)) thumbs.add(src);
    });}
    if (!thumbs.size) document.querySelectorAll('img[src*=".jpg"]').forEach(im => {
      const src = im.getAttribute('src'); if (src) thumbs.add(src);
    });
    const arr = Array.from(thumbs);
    if (arr.length) main = arr[0];
    return { main, thumbnails: arr.slice(0, 12) };
  };
  const extractShortHtml = () => {
    const candidates = [
      '#aplus_feature_div',
      '#aplus3p_feature_div',
      '[id*="aplus"]',
      '#productDescription_feature_div',
      '#productDescription',
    ];
    const seen=new Set(); const parts=[];
    const cleanNode = (node) => {
      const div = node.cloneNode(true);
      div.querySelectorAll('a,script,style,noscript').forEach(el => el.remove());
      div.querySelectorAll('img').forEach(img => {
        let src = img.getAttribute('src') || img.getAttribute('data-src') || '';
        const hires = img.getAttribute('data-a-hires') || img.getAttribute('data-old-hires') || '';
        if ((!src || src.startsWith('data:')) && hires) src = hires;
        if (src && src.startsWith('//')) src = 'https:' + src;
        if (src) img.setAttribute('src', src);
        ['data-src','data-old-hires','data-a-hires','data-a-dynamic-image','srcset','sizes'].forEach(a => img.removeAttribute(a));
      });
      return div;
    };
    for (const sel of candidates) {
      const node = document.querySelector(sel);
      if (!node) continue;
      const div = cleanNode(node);
      const html = (div.outerHTML || '').trim();
      const lt = (div.textContent || '').toLowerCase();
      if (!html || /ver más|see more/.test(lt)) continue;
      if (!seen.has(html)) { seen.add(html); parts.push(html); }
    }
    return parts.length ? parts.join('<br/>') : '<div></div>';
  };
  const featureGroups = () => {
    const groups = []; let gpos=0;
    const containers = document.querySelectorAll('#prodDetails .a-expander-section-container');
    containers.forEach(c => {
      let title = c.querySelector('.a-expander-header .a-expander-prompt')?.textContent || c.querySelector('h2,h3')?.textContent || '';
      title = cleanSpecText(title);
      if (!title) return;
      const rows = c.querySelectorAll('table.prodDetTable tr');
      const features=[]; let rpos=0;
      rows.forEach(tr => {
        const th = tr.querySelector('th'); const td = tr.querySelector('td');
        if (!th || !td) return;
        const rawName = cleanSpecText(th.textContent || '');
        const rawValue = cleanSpecText(td.textContent || '');
        if (!rawName || !rawValue) return;
        const norm = normalizeFeature(rawName, rawValue);
        features.push({
          group_title: title,
          name: norm.name,
          display_name: rawName,
          display_name_en: null,
          display_name_es: null,
          value: norm.valueText,
          raw_name: rawName,
          raw_value: rawValue,
          type: norm.type,
          value_number: norm.value_number,
          value_min: norm.value_min,
          value_max: norm.value_max,
          unit: norm.unit,
          value_json: norm.value_json ? JSON.stringify(norm.value_json) : null,
          position: rpos++,
          locale: 'es_US',
          source: 'specs_table',
        });
      });
      if (features.length) {
        groups.push({ title, slug: slugify(title), position: gpos++, locale: 'es_US', product_pdp_features: features });
      }
    });
    if (!groups.length) {
      const lis = document.querySelectorAll('#detailBullets_feature_div li, #detailBulletsWrapper_feature_div li');
      if (lis.length) {
        const groupTitle = 'base'; const features=[]; let rpos=0;
        lis.forEach(li => {
          const k = li.querySelector('.a-text-bold'); if (!k) return;
          let rawName = cleanSpecText(k.textContent || '').replace(/[:：]+$/u, ''); if (!rawName) return;
          if (/Clasificación en los más vendidos|Opiniones de clientes/i.test(rawName)) return;
          const v = li.querySelector('span:not(.a-text-bold)') || li;
          let rawValue = cleanSpecText(v.textContent || '');
          if (rawValue.toLowerCase().startsWith(rawName.toLowerCase())) rawValue = cleanSpecText(rawValue.slice(rawName.length));
          if (!rawValue) return;
          const norm = normalizeFeature(rawName, rawValue);
          features.push({
            group_title: groupTitle, name: norm.name, display_name: rawName,
            display_name_en: null, display_name_es: null, value: norm.valueText,
            raw_name: rawName, raw_value: rawValue, type: norm.type,
            value_number: norm.value_number, value_min: norm.value_min, value_max: norm.value_max,
            unit: norm.unit, value_json: norm.value_json ? JSON.stringify(norm.value_json) : null,
            position: rpos++, locale: 'es_US', source: 'detail_bullets',
          });
        });
        if (features.length) groups.push({ title: groupTitle, slug: slugify(groupTitle), position: 0, locale: 'es_US', product_pdp_features: features });
      }
    }
    return groups;
  };
  const extractVariants = (currentAsin) => {
    const names = [];
    const tw = document.querySelector('input[name="twisterDimKeys"]');
    if (tw && tw.value) tw.value.split(',').map(s => s.trim()).filter(Boolean).forEach(n => names.push(n));
    else {
      document.querySelectorAll('div[id]').forEach(d => {
        const id = d.id || '';
        if (/^inline-twister-row-[a-zA-Z_]+$/.test(id) || /^variation_[a-zA-Z_]+$/.test(id)) {
          names.push(id.replace(/^inline-twister-row-|^variation_/, ''));
        }
      });
    }
    const uniq = [...new Set(names)];
    const variantsOut = []; let vpos=0;
    for (const name of uniq) {
      const block = document.querySelector(`#variation_${name}`) || document.querySelector(`#inline-twister-row-${name}`);
      if (!block) continue;
      let title = (block.querySelector('label')?.textContent || block.querySelector('.dimension-text')?.textContent || '').trim();
      if (title.includes(':')) title = title.split(':')[0].trim();
      if (!title || /^seleccionar$|^select$/i.test(title)) title = name;
      const hasImgs = !!block.querySelector('img');
      const hasSelect = !!block.querySelector('select');
      const type = hasImgs ? 'image' : (hasSelect ? 'dropdown' : 'button');
      const nodes = block.querySelectorAll('li, option');
      const optionsOut=[]; let ipos=0;
      nodes.forEach(n => {
        let asin = n.getAttribute('data-csa-c-item-id')
          || (n.getAttribute('data-dp-url') || '').match(/\/dp\/([^\/?]+)/i)?.[1]
          || (n.getAttribute('value') || '');
        if (asin && asin.includes(',')) asin = asin.split(',').pop().trim();
        let cls = n.getAttribute('class') || '';
        const isAvail = !(cls.includes('swatchUnavailable') || cls.includes('dropdownUnavailable')); // por si querés usar
        let text=''; let img=null;
        if (type === 'image') {
          const im = n.querySelector('img'); if (im) { img = im.getAttribute('src') || null; text = im.getAttribute('alt') || ''; }
        } else {
          const btn = n.querySelector('button .twisterTextDiv');
          const spn = n.querySelector('.swatch-title-text-display');
          const html = n.getAttribute('data-a-html-content');
          if (btn) text = btn.textContent.trim(); else if (spn) text = spn.textContent.trim(); else if (html) text = html.trim();
        }
        text = text.replace(/\n+/g,' ').replace(/\s*(US)?\$\d+(?:\.\d{2})?$/i,'').replace(/\s+/g,' ').trim();
        if (asin) optionsOut.push({ asin: String(asin).toUpperCase(), title: text, position: ipos++, thumbnail: img || null });
      });
      variantsOut.push({ type, title, position: vpos++, options: optionsOut });
    }
    return variantsOut;
  };
  const extractRelated = () => {
    const containers = ['#purchase-sims-feature','#sims-consolidated-2_feature_div','#similarities_feature_div','[id*="sims-fbt"]','.a-carousel'];
    const seen=new Set(); const out=[];
    const priceToNumber = (txt) => { if (!txt) return null; const m = String(txt).match(/(\d{1,3}(?:,\d{3})*(?:\.\d{2})?|\d+(?:\.\d{2})?)/); return m?Number(m[1].replace(/,/g,'')):null; };
    const grab = (root) => {
      root.querySelectorAll('[data-asin]').forEach(card => {
        const asin = (card.getAttribute('data-asin') || '').toUpperCase();
        if (!asin || !/^[A-Z0-9]{10}$/.test(asin) || seen.has(asin)) return;
        let title=''; const paths=['h2','.a-truncate-full','a.a-link-normal[title]','.p13n-sc-truncate'];
        for (const p of paths) { const n = card.querySelector(p); if (n) { title = (n.getAttribute('title') || n.textContent || '').trim(); if (title) break; } }
        const im = card.querySelector('img'); const img = im ? (im.getAttribute('src') || im.getAttribute('data-src') || null) : null;
        const pn = card.querySelector('.a-price .a-offscreen'); const price = priceToNumber(pn ? pn.textContent : null);
        let rating=null, score=null;
        const star = card.querySelector('i[class*="a-icon-star"], i[class*="a-icon-alt"]');
        if (star) { const aria = (star.getAttribute('aria-label') || star.textContent || '').trim(); const m = aria.match(/(\d+(?:[.,]\d+)?)/); if (m) rating = parseFloat(m[1].replace(',', '.')); }
        const sc = card.querySelector('span.a-size-base.s-underline-text'); if (sc) { const n = (sc.textContent || '').replace(/[^\d]/g,''); if (n) score = Number(n); }
        const prime = !!(card.querySelector('[class*="a-icon-prime"], [aria-label*="Prime"], [alt*="Prime"]') || /\bprime\b/i.test(card.textContent || ''));
        out.push({ asin, title: title || null, prime, price, before_price: null, shipping_price: null, rating, score, image: img });
        seen.add(asin);
      });
    };
    containers.forEach(sel => { document.querySelectorAll(sel).forEach(c => grab(c)); });
    return out;
  };
  const extractPrime = () => {
    const t = (document.body.textContent || '').toLowerCase();
    return t.includes('prime') && (t.includes('envío') || t.includes('delivery'));
  };

  const asin = (location.pathname.match(/\/dp\/([A-Z0-9]{10})/) || [null, ''])[1] || '';
  const title  = extractTitle();
  const brand  = extractBrand();
  const score  = extractScore();
  const rating = extractRating();
  const prime  = extractPrime();
  const images = extractImages();

  let before = extractBeforePrice();
  let price  = extractCurrentPrice();
  const ship = extractShippingPrice();

  if (price > 0 && ship > 0) {
    price  = Math.round((price + ship) * 100) / 100;
    if (before) { const b = Number(before.replace(/[^0-9.]/g,'')) || 0; if (b>0) before = String(Math.round((b + ship) * 100)/100); }
  }

  const featureGroupsArr = featureGroups();
  const variantsArr   = extractVariants(asin);
  const related       = extractRelated();
  const htmlShort     = extractShortHtml();

  // normalizar before_price a número si existe
  const beforeNumber = before ? Number(before.replace(/[^0-9.]/g,'')) || null : null;

  return {
    product_pdp: {
      asin,
      title,
      price: Number.isFinite(price) ? price : 0,
      image: images.main || '',
      brand: brand || null,
      prime: !!prime,
      before_price: beforeNumber,
      shipping_price: ship || null,
      rating: Number.isFinite(rating) && rating > 0 ? Math.round(rating * 10) / 10 : null,
      score: score || null,
      page: 1,
      category_id: null,
      available: 1,
      blocked_or_captcha: 0
    },
    product_pdp_feature_groups: featureGroupsArr,
    product_pdp_html: { html: htmlShort },
    product_pdp_thumbs: (images.thumbnails || []).map(src => ({ src })),
    product_pdp_variants: variantsArr,
    product_pdp_related_products: related
  };
}

function normalizeCondition(label) {
  const t = String(label || '').toLowerCase();
  if (/^nuevo\b|^new\b/.test(t)) return 'new';
  if (/renewed|refurbish|reacondicionad|renovad/.test(t)) return 'refurbished';
  if (t.includes('usado') || t.includes('used')) {
    if (t.includes('como nuevo') || t.includes('like new')) return 'used_like_new';
    if (t.includes('muy bueno') || t.includes('very good')) return 'used_very_good';
    if (/\bbueno\b|\bgood\b/.test(t)) return 'used_good';
    if (t.includes('aceptable') || t.includes('acceptable')) return 'used_acceptable';
    return 'used';
  }
  return null;
}

function parseOffersHtml(aodHtml) {
  const $ = cheerio.load(aodHtml || '');
  const blocks = $('#aod-offer, #aod-pinned-offer').toArray();
  const offers = [];
  for (const b of blocks) {
    const $b = $(b);
    const priceNode =
      $b.find('.aok-offscreen').first().text().trim() ||
      $b.find('#aod-offer-price').first().text().trim() ||
      $b.find('#aod-pinned-offer-price .a-offscreen').first().text().trim();
    if (!priceNode) continue;

    const header = $b.find('#aod-offer-heading').text().trim().replace(/\s+/g, ' ');
    if (!header) continue;
    const condition = normalizeCondition(header);
    if (!condition) continue;

    const allTxt = $b.text().toLowerCase().replace(/\s+/g, ' ');
    if (allTxt.includes('no se puede enviar') || allTxt.includes('cannot be shipped')) continue;

    const priceStr = (priceNode.match(/(US)?\$\d{1,3}(?:,\d{3})*(?:\.\d{2})?/) || [null])[0];
    if (!priceStr) continue;
    const num = Number(priceStr.replace(/[^0-9.]/g, '')) || 0;
    if (num <= 0) continue;

    let shipping = 0;
    const m1 = allTxt.match(/\$([\d]+(?:\.\d{2})?)\s+delivery/) || allTxt.match(/entrega por\s+(?:us)?\$([\d]+(?:\.\d{2})?)/i);
    if (m1) shipping = Number(m1[1]);

    offers.push({
      condition,
      condition_label: header,
      base_price: num,
      shipping_price: shipping,
      price: Math.round((num + shipping) * 100) / 100,
      currency: 'USD',
      is_pinned: $b.attr('id') === 'aod-pinned-offer'
    });
  }
  offers.sort((a, b) => a.price - b.price);
  return offers;
}

function buildOutput(data, offers, status, startTime) {
    return {
      status,
      duration_ms: Date.now() - startTime,
      ...data,
      product_pdp_offers: offers || []
    };
  }

/* ================== MAIN ================== */
(async () => {
  const startTime = Date.now();
  const browser = await getBrowser(HEADLESS);
  let context, page, guest = null;
  try {
    // intenta con cookie pool; si no hay, cae a contexto móvil "limpio"
    const ctx = await newContextWithGuestCookie(browser, /*conn*/ { execute: async()=>{} }, HEADLESS)
      .catch(() => ({ context: null, page: null, guest: null }));
    if (ctx && ctx.context && ctx.page) {
      ({ context, page, guest } = ctx);
    } else {
      context = await newMobileContext(browser, null, HEADLESS);
      page = await context.newPage();
    }

    const dpUrl  = `${BASE_HOST}/dp/${encodeURIComponent(ASIN)}`;
    const aodUrl = `${BASE_HOST}/gp/aod/ajax?asin=${encodeURIComponent(ASIN)}&pc=dp`;

    await page.goto(dpUrl, { waitUntil: 'domcontentloaded', timeout: TIMEOUT });

    // ¿Captcha/bloqueo?
    const blocked = (await page.locator('text=Enter the characters you see').count()) > 0
                 || (await page.locator('#captchacharacters').count()) > 0;
    if (blocked) {
    const out = buildOutput({
        product_pdp: {
        asin: ASIN, title: null, price: 0, image: '', brand: null, prime: false,
        before_price: null, shipping_price: null, rating: null, score: null,
        page: 1, category_id: null, available: 0, blocked_or_captcha: 1
        },
        product_pdp_html: { html: '<div></div>' },
        product_pdp_thumbs: [],
        product_pdp_feature_groups: [],
        product_pdp_variants: [],
        product_pdp_related_products: []
    }, [], 403, startTime);
    
    console.log(JSON.stringify(out, null, 2));
    await context.close().catch(()=>{});
    await browser.close();
    process.exit(0);
    }
                  

    await page.waitForSelector('#ppd, #centerCol, #imgTagWrapperId', { timeout: Math.min(15000, TIMEOUT) }).catch(() => {});
    await page.mouse.wheel(0, 600);
    await humanPause();

    const data = await page.evaluate(pageExtractor);

    // Unavailable flag
    const html = await page.content();
    const unavailable = /To discuss automated/i.test(html);    

    data.product_pdp.available = unavailable ? 0 : 1;
    let status = unavailable ? 404 : 200;

    // Offers (AOD)
    let offers = [];
    try {
      const resp = await context.request.get(aodUrl, {
        headers: { 'X-Requested-With': 'XMLHttpRequest','Accept': 'text/html,*/*;q=0.9','Referer': dpUrl },
        timeout: Math.min(30000, TIMEOUT)
      });
      if (resp && resp.ok()) {
        const aodHtml = await resp.text();
        offers = parseOffersHtml(aodHtml);
        if ((!data.product_pdp.price || data.product_pdp.price <= 0) && offers.length) {
          data.product_pdp.price = offers[0].price;
        }
      }
    } catch (_) {}

    const out = buildOutput(data, offers, status, startTime);
    console.log(JSON.stringify(out, null, 2));

    await context.close().catch(()=>{});
    await browser.close();
    process.exit(0);
  } catch (err) {
    try { if (context) await context.close(); } catch {}
    try { if (browser) await browser.close(); } catch {}
    const out = buildOutput({
  product_pdp: {
    asin: ASIN, title: null, price: 0, image: '', brand: null, prime: false,
    before_price: null, shipping_price: null, rating: null, score: null,
    page: 1, category_id: null, available: 0, blocked_or_captcha: 0
  },
  product_pdp_html: { html: '<div></div>' },
  product_pdp_thumbs: [],
  product_pdp_feature_groups: [],
  product_pdp_variants: [],
  product_pdp_related_products: []
}, [], 500, startTime);

console.log(JSON.stringify(out, null, 2));
process.exit(1);

  }
})();
