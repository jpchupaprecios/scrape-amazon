/* scrapers/scrape_products.cjs
 * Scrapea páginas de producto (PDP) por ASIN y guarda todo en las tablas:
 *   - product_pdp
 *   - product_pdp_html (1–1)
 *   - product_pdp_thumbs
 *   - product_pdp_feature_groups / product_pdp_features
 *   - product_pdp_variants / product_pdp_variant_options
 *   - product_pdp_related_products
 *   - product_pdp_offers
 *
 * Requiere:
 *   - Playwright (lo trae ./common.cjs)
 *   - mysql2/promise (lo trae ./common.cjs)
 *   - cheerio: npm i cheerio
 *
 * Flags:
 *   --asin=ABC123...,XYZ987...      // 1 o varias ASIN separadas por coma (prioritario)
 *   --fromDb                        // toma ASINs de product_search
 *   --gtId=12345                    // (con --fromDb) sólo ids > gtId
 *   --limit=200                     // tope de ASINs a procesar (para --fromDb o fallback default)
 *   --concurrency=15
 *   --retry=1
 */

const {
    nowRunTs,
    humanPause,
    getDb,
    getBrowser,
    ensurePool,
    newContextWithGuestCookie,
    deactivateCookie,
} = require('./common.cjs');

const cheerio = require('cheerio');

/* ================== FLAGS ================== */
function parseArgs(argv) {
    const args = {};
    for (let i = 0; i < argv.length; i++) {
        let tok = argv[i];
        if (!tok.startsWith('--')) continue;
        tok = tok.slice(2);
        const eq = tok.indexOf('=');
        if (eq >= 0) {
            args[tok.slice(0, eq)] = tok.slice(eq + 1);
        } else {
            const key = tok;
            const val = (argv[i + 1] && !argv[i + 1].startsWith('--')) ? argv[++i] : true;
            args[key] = val;
        }
    }
    return args;
}

const ARGS        = parseArgs(process.argv.slice(2));
const CONC        = Math.max(1, Number(ARGS.concurrency || 100));
const RETRY_LIMIT = Math.max(0, Number(ARGS.retry || 1));
const CLEAN = (ARGS.clean === '1' || ARGS.clean === 'true') ? true : false;
const LIMIT_FETCH = Math.max(1, Number(ARGS.limit || 200));
const ASIN_LIST   = (ARGS.asin ? String(ARGS.asin).split(',').map(s => s.trim().toUpperCase()).filter(Boolean) : null);
const FROM_DB     = !!ARGS.fromDb;
const GT_ID       = Math.max(0, Number(ARGS.gtId || ARGS.fromId || 0));
const HEADLESS    = (ARGS.headless === '1' || ARGS.headless === 'true');
const RUN_TS   = nowRunTs();
const BASE_HOST = 'https://www.amazon.com';

/* ================== HELPERS DE PARSEO EN EL CONTEXTO DE LA PÁGINA ================== */
function pageExtractor() {
    // Esta función se ejecuta dentro del navegador (page.evaluate)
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
        if (/^(sí|si|yes|true)$/.test(v)) {
            type = 'boolean'; value_number = 1.0; valueText = 'Sí';
            return { name, valueText, type, value_number, value_min, value_max, unit, value_json };
        }
        if (/^(no|false)$/.test(v)) {
            type = 'boolean'; value_number = 0.0; valueText = 'No';
            return { name, valueText, type, value_number, value_min, value_max, unit, value_json };
        }

        const rxDim = /(\d+(?:[.,]\d+)?)\s*[x×]\s*(\d+(?:[.,]\d+)?)(?:\s*[x×]\s*(\d+(?:[.,]\d+)?))?\s*("?cm|mm|in|ft|kg|lb|g|l|ml|")?/i;
        const md = rawValue && rawValue.match(rxDim);
        if (md) {
            const nums = [md[1], md[2], md[3]].filter(Boolean).map(s => parseFloat(String(s).replace(',', '.')));
            unit = md[4] ? md[4].replace(/"/g, '').trim() : null;
            type = 'range';
            value_min = Math.min(...nums);
            value_max = Math.max(...nums);
            value_json = { dimensions: nums, unit };
            return { name, valueText, type, value_number, value_min, value_max, unit, value_json };
        }

        const rxNum = /(\d+(?:[.,]\d+)?)[\s]*((?:cm|mm|in|ft|kg|lb|g|l|ml|w|v|hz|eu)\b)?/i;
        const mn = rawValue && rawValue.match(rxNum);
        if (mn) {
            const num = parseFloat(String(mn[1]).replace(',', '.'));
            unit = mn[2] ? mn[2].toLowerCase() : null;
            if (Number.isFinite(num) && num !== 0) {
                type = 'number';
                value_number = num;
                return { name, valueText, type, value_number, value_min, value_max, unit, value_json };
            }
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
        if ((m = txt.match(/^\s*visit(?:a|e)?(?:\s+la)?\s+(?:tienda|loja|boutique)\s+(?:de|da|do)\s+(.+?)\s*$/i))) return m[1].trim();
        if ((m = txt.match(/^(.+?)\s+(?:store|tienda|loja|boutique)\s*$/i))) return m[1].trim();
        return txt
            .replace(/\bvisit(?:a|e)?\b|\bvisit\b/gi, '')
            .replace(/\bthe\b|\bla\b|\bel\b/gi, '')
            .replace(/\bde\b|\bda\b|\bdo\b/gi, '')
            .replace(/\bstore\b|\btienda\b|\bloja\b|\bboutique\b/gi, '')
            .replace(/^\s*marca\s*:\s*|\s*brand\s*:\s*/i, '')
            .replace(/\s+/g, ' ')
            .trim();
    };

    const extractScore = () => {
        const t = getText('#acrCustomerReviewText');
        const n = (t || '').replace(/[^\d]/g, '');
        return n ? Number(n) : 0;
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
        return a ? priceFormat(a.textContent || '') : 0;
    };

    const extractCurrentPrice = () => {
        const sels = [
            '#attach-base-product-price',
            '#corePriceDisplay_desktop_feature_div .priceToPay .a-offscreen',
            '#priceblock_ourprice',
            '#dp-container #ppd .a-price .a-offscreen',
            '#corePrice_desktop .a-offscreen',
        ];
        let best = 0;
        for (const sel of sels) {
            const n = document.querySelector(sel);
            if (n) {
                const p = priceFormat(n.textContent || '');
                if (p > best) best = p;
            }
            if (best > 0) break;
        }
        return best;
    };

    const extractShippingPrice = () => {
        const n = document.querySelector('#deliveryBlockMessage [data-csa-c-delivery-price]');
        if (!n) return 0;
        const txt = n.getAttribute('data-csa-c-delivery-price') || '';
        if (/gratis|free/i.test(txt)) return 0;
        const m = txt.match(/US?\$([0-9.,]+)/) || txt.match(/\$([0-9.]+)/);
        return m ? priceFormat(m[1]) : 0;
    };

    const extractImages = () => {
        let main = '';
        const thumbs = new Set();
        const canvas = document.querySelector('#img-canvas');
        if (canvas) {
            canvas.querySelectorAll('img').forEach(img => {
                const src = img.getAttribute('src') || img.getAttribute('data-src') || '';
                if (src && /\.jpg/i.test(src)) thumbs.add(src);
            });
        }
        if (!thumbs.size) {
            document.querySelectorAll('img[src*=".jpg"]').forEach(im => {
                const src = im.getAttribute('src');
                if (src) thumbs.add(src);
            });
        }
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
            'xpath=//*[contains(text(),"From the manufacturer")]/ancestor::*[self::div or self::section][1]',
            'xpath=//*[contains(text(),"Del fabricante")]/ancestor::*[self::div or self::section][1]',
            'xpath=//*[contains(text(),"Más información del producto")]/parent::*',
            'xpath=//*[contains(text(),"Descripción del producto")]/parent::*',
        ];

        const takeNode = (sel) => {
            if (sel.startsWith('xpath=')) {
                const xp = document.evaluate(sel.slice(6), document, null, XPathResult.FIRST_ORDERED_NODE_TYPE, null);
                return xp.singleNodeValue;
            }
            return document.querySelector(sel);
        };

        const seen = new Set();
        const parts = [];
        for (const sel of candidates) {
            const node = takeNode(sel);
            if (!node) continue;
            const div = node.cloneNode(true);
            // limpiar
            div.querySelectorAll('a,script,style,noscript').forEach(el => el.remove());
            div.querySelectorAll('img').forEach(img => {
                let src = img.getAttribute('src') || img.getAttribute('data-src') || '';
                const hires = img.getAttribute('data-a-hires') || img.getAttribute('data-old-hires') || '';
                if ((!src || src.startsWith('data:')) && hires) src = hires;
                if (src.startsWith('//')) src = 'https:' + src;
                if (src) img.setAttribute('src', src);
                ['data-src','data-old-hires','data-a-hires','data-a-dynamic-image','srcset','sizes'].forEach(a => img.removeAttribute(a));
            });
            const html = (div.outerHTML || '').trim();
            const lt = (div.textContent || '').toLowerCase();
            if (!html || /ver más|see more/.test(lt)) continue;
            if (!seen.has(html)) { seen.add(html); parts.push(html); }
        }
        return parts.length ? parts.join('<br/>') : '<div></div>';
    };

    const featureGroups = () => {
        const groups = [];
        let gpos = 0;

        const containers = document.querySelectorAll('#prodDetails .a-expander-section-container');
        containers.forEach(c => {
            let title =
                c.querySelector('.a-expander-header .a-expander-prompt')?.textContent ||
                c.querySelector('h2,h3')?.textContent || '';
            title = cleanSpecText(title);
            if (!title) return;

            const rows = c.querySelectorAll('table.prodDetTable tr');
            const features = [];
            let rpos = 0;
            rows.forEach(tr => {
                const th = tr.querySelector('th');
                const td = tr.querySelector('td');
                if (!th || !td) return;
                const rawName  = cleanSpecText(th.textContent || '');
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
                groups.push({
                    title,
                    slug: slugify(title),
                    position: gpos++,
                    locale: 'es_US',
                    product_pdp_features: features
                });
            }
        });

        if (!groups.length) {
            // Detail bullets como fallback → grupo "base"
            const lis = document.querySelectorAll('#detailBullets_feature_div li, #detailBulletsWrapper_feature_div li');
            if (lis.length) {
                const groupTitle = 'base';
                const features = [];
                let rpos = 0;
                lis.forEach(li => {
                    const k = li.querySelector('.a-text-bold');
                    if (!k) return;
                    let rawName = cleanSpecText(k.textContent || '').replace(/[:：]+$/u, '');
                    if (!rawName) return;
                    if (/Clasificación en los más vendidos|Opiniones de clientes/i.test(rawName)) return;

                    const v = li.querySelector('span:not(.a-text-bold)') || li;
                    let rawValue = cleanSpecText(v.textContent || '');
                    if (rawValue.toLowerCase().startsWith(rawName.toLowerCase()))
                        rawValue = cleanSpecText(rawValue.slice(rawName.length));

                    if (!rawValue) return;
                    const norm = normalizeFeature(rawName, rawValue);
                    features.push({
                        group_title: groupTitle,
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
                        source: 'detail_bullets',
                    });
                });
                if (features.length) {
                    groups.push({
                        title: groupTitle,
                        slug: slugify(groupTitle),
                        position: 0,
                        locale: 'es_US',
                        product_pdp_features: features,
                    });
                }
            }
        }
        return groups;
    };

    const extractVariants = (currentAsin) => {
        const names = [];
        const tw = document.querySelector('input[name="twisterDimKeys"]');
        if (tw && tw.value) {
            tw.value.split(',').map(s => s.trim()).filter(Boolean).forEach(n => names.push(n));
        } else {
            document.querySelectorAll('div[id]').forEach(d => {
                const id = d.id || '';
                if (/^inline-twister-row-[a-zA-Z_]+$/.test(id) || /^variation_[a-zA-Z_]+$/.test(id)) {
                    names.push(id.replace(/^inline-twister-row-|^variation_/, ''));
                }
            });
        }

        const uniq = [...new Set(names)];
        const variantsOut = [];
        let vpos = 0;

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
            const optionsOut = [];
            let ipos = 0;
            nodes.forEach(n => {
                let asin = n.getAttribute('data-csa-c-item-id')
                    || (n.getAttribute('data-dp-url') || '').match(/\/dp\/([^\/?]+)/i)?.[1]
                    || (n.getAttribute('value') || '');
                if (asin && asin.includes(',')) asin = asin.split(',').pop().trim();

                let cls = n.getAttribute('class') || '';
                const isAvail = !(cls.includes('swatchUnavailable') || cls.includes('dropdownUnavailable'));

                let text = '';
                let img = null;
                if (type === 'image') {
                    const im = n.querySelector('img');
                    if (im) {
                        img = im.getAttribute('src') || null;
                        text = im.getAttribute('alt') || '';
                    }
                } else {
                    const btn = n.querySelector('button .twisterTextDiv');
                    const spn = n.querySelector('.swatch-title-text-display');
                    const html = n.getAttribute('data-a-html-content');
                    if (btn) text = btn.textContent.trim();
                    else if (spn) text = spn.textContent.trim();
                    else if (html) text = html.trim();
                }
                text = text.replace(/\n+/g, ' ').replace(/\s*(US)?\$\d+(?:\.\d{2})?$/i, '').replace(/\s+/g, ' ').trim();

                if (asin) {
                    optionsOut.push({
                        asin: String(asin).toUpperCase(),
                        title: text,
                        position: ipos++,
                        thumbnail: img || null,
                        // Si querés guardar estos flags, la tabla tendría que tener columnas:
                        // available: isAvail, selected: ...
                    });
                }
            });

            variantsOut.push({
                type,
                title,
                position: vpos++,
                options: optionsOut
            });
        }
        return variantsOut;
    };

    const extractRelated = () => {
        const containers = [
            '#purchase-sims-feature',
            '#sims-consolidated-2_feature_div',
            '#similarities_feature_div',
            '[id*="sims-fbt"]',
            '.a-carousel'
        ];
        const seen = new Set();
        const out = [];

        const grab = (root) => {
            root.querySelectorAll('[data-asin]').forEach(card => {
                const asin = (card.getAttribute('data-asin') || '').toUpperCase();
                if (!asin || !/^[A-Z0-9]{10}$/.test(asin) || seen.has(asin)) return;

                let title = '';
                const paths = ['h2', '.a-truncate-full', 'a.a-link-normal[title]', '.p13n-sc-truncate'];
                for (const p of paths) {
                    const n = card.querySelector(p);
                    if (n) { title = (n.getAttribute('title') || n.textContent || '').trim(); if (title) break; }
                }

                const im = card.querySelector('img');
                const img = im ? (im.getAttribute('src') || im.getAttribute('data-src') || null) : null;

                const pn = card.querySelector('.a-price .a-offscreen');
                const price = pn ? priceFormat(pn.textContent || '') : null;

                let rating = null, score = null;
                const star = card.querySelector('i[class*="a-icon-star"], i[class*="a-icon-alt"]');
                if (star) {
                    const aria = (star.getAttribute('aria-label') || star.textContent || '').trim();
                    const m = aria.match(/(\d+(?:[.,]\d+)?)/);
                    if (m) rating = parseFloat(m[1].replace(',', '.'));
                }
                const sc = card.querySelector('span.a-size-base.s-underline-text');
                if (sc) {
                    const n = (sc.textContent || '').replace(/[^\d]/g, '');
                    if (n) score = Number(n);
                }
                const prime = !!(
                    card.querySelector('[class*="a-icon-prime"], [aria-label*="Prime"], [alt*="Prime"]') ||
                    /\bprime\b/i.test(card.textContent || '')
                );

                out.push({ asin, title: title || null, prime, price, before_price: null, shipping_price: null, rating, score, image: img });
                seen.add(asin);
            });
        };

        containers.forEach(sel => {
            document.querySelectorAll(sel).forEach(c => grab(c));
        });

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
        if (before > 0) before = Math.round((before + ship) * 100) / 100;
    }

    const featureGroupsArr = featureGroups();
    const variantsArr   = extractVariants(asin);
    const related       = extractRelated();
    const htmlShort     = extractShortHtml();

    return {
        product_pdp: {
            asin,
            title,
            price: Number.isFinite(price) ? price : 0,
            image: images.main || '',
            brand: brand || null,
            prime: !!prime,
            before_price: before || null,
            shipping_price: ship || null,
            rating: Number.isFinite(rating) && rating > 0 ? Math.round(rating * 10) / 10 : null,
            score: score || null,
            page: 1,
            category_id: null,
        },
        product_pdp_feature_groups: featureGroupsArr,
        product_pdp_html: { html: htmlShort },
        product_pdp_thumbs: (images.thumbnails || []).map(src => ({ src })),
        product_pdp_variants: variantsArr,
        product_pdp_related_products: related
    };
}

/* ================== AOD (OFFERS) ================== */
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

/* ================== DB HELPERS ================== */
async function upsertPdp(conn, pdp) {
    const now = new Date();
    await conn.execute(
        `INSERT INTO product_pdp
       (asin,title,price,image,brand,prime,before_price,shipping_price,
        rating,score,page,category_id,available,blocked_or_captcha,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
       ON DUPLICATE KEY UPDATE
        title=VALUES(title),
        price=VALUES(price),
        image=VALUES(image),
        brand=VALUES(brand),
        prime=VALUES(prime),
        before_price=VALUES(before_price),
        shipping_price=VALUES(shipping_price),
        rating=VALUES(rating),
        score=VALUES(score),
        available=VALUES(available),
        blocked_or_captcha=VALUES(blocked_or_captcha),
        updated_at=VALUES(updated_at)`,
        [
            pdp.asin,
            pdp.title,
            pdp.price,
            pdp.image,
            pdp.brand,
            pdp.prime ? 1 : 0,
            pdp.before_price,
            pdp.shipping_price,
            pdp.rating,
            pdp.score,
            pdp.page || 1,
            pdp.category_id,
            pdp.available ?? 1,
            pdp.blocked_or_captcha ?? 0,
            now,
            now
        ]
    );

    const [[row]] = await conn.execute('SELECT id FROM product_pdp WHERE asin = ?', [pdp.asin]);
    return row?.id;
}


async function refreshHtml(conn, pdpId, html) {
    const now = new Date();
    await conn.execute(
        `INSERT INTO product_pdp_html (html, product_pdp_id, created_at, updated_at)
     VALUES (?,?,?,?)
     ON DUPLICATE KEY UPDATE html=VALUES(html), updated_at=VALUES(updated_at)`,
        [html, pdpId, now, now]
    );
}

async function refreshThumbs(conn, pdpId, thumbs) {
    await conn.execute('DELETE FROM product_pdp_thumbs WHERE product_pdp_id = ?', [pdpId]);
    const now = new Date();
    for (const t of thumbs || []) {
        await conn.execute(
            `INSERT INTO product_pdp_thumbs (src, product_pdp_id, created_at, updated_at)
       VALUES (?,?,?,?)
       ON DUPLICATE KEY UPDATE updated_at=VALUES(updated_at)`,
            [t.src, pdpId, now, now]
        );
    }
}

async function refreshFeatures(conn, pdpId, groups) {
    // Limpieza completa por simplicidad
    await conn.execute('DELETE FROM product_pdp_features WHERE product_pdp_id = ?', [pdpId]);
    await conn.execute('DELETE FROM product_pdp_feature_groups WHERE product_pdp_id = ?', [pdpId]);

    const now = new Date();
    for (const g of groups || []) {
        const [res] = await conn.execute(
            `INSERT INTO product_pdp_feature_groups
        (product_pdp_id,title,slug,position,locale,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?)
       ON DUPLICATE KEY UPDATE slug=VALUES(slug), position=VALUES(position), locale=VALUES(locale), updated_at=VALUES(updated_at)`,
            [pdpId, g.title, g.slug || null, g.position || 0, g.locale || null, now, now]
        );
        // obtener id
        let groupId = res.insertId;
        if (!groupId) {
            const [[row]] = await conn.execute(
                'SELECT id FROM product_pdp_feature_groups WHERE product_pdp_id = ? AND title = ?',
                [pdpId, g.title]
            );
            groupId = row?.id;
        }

        for (const f of (g.product_pdp_features || [])) {
            await conn.execute(
                `INSERT INTO product_pdp_features
          (product_pdp_id, product_pdp_feature_group_id, name, display_name, display_name_en, display_name_es, value,
           position, type, raw_name, raw_value, value_number, value_min, value_max, unit, value_json, locale, source,
           created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
         ON DUPLICATE KEY UPDATE
           display_name=VALUES(display_name), value=VALUES(value), position=VALUES(position),
           type=VALUES(type), raw_name=VALUES(raw_name), raw_value=VALUES(raw_value),
           value_number=VALUES(value_number), value_min=VALUES(value_min), value_max=VALUES(value_max),
           unit=VALUES(unit), value_json=VALUES(value_json), locale=VALUES(locale),
           source=VALUES(source), updated_at=VALUES(updated_at)`,
                [
                    pdpId, groupId,
                    f.name, f.display_name, f.display_name_en, f.display_name_es, f.value,
                    f.position || 0, f.type || 'discrete',
                    f.raw_name || null, f.raw_value || null,
                    f.value_number, f.value_min, f.value_max, f.unit, f.value_json,
                    f.locale || null, f.source || null,
                    now, now
                ]
            );
        }
    }
}

async function refreshVariants(conn, pdpId, variants) {
    // Borramos variantes actuales (cascada borra options)
    await conn.execute('DELETE FROM product_pdp_variants WHERE product_pdp_id = ?', [pdpId]);

    const now = new Date();
    for (const v of variants || []) {
        const [insV] = await conn.execute(
            `INSERT INTO product_pdp_variants (type, title, product_pdp_id, created_at, updated_at)
       VALUES (?,?,?, ?, ?)`,
            [v.type || 'button', v.title || null, pdpId, now, now]
        );
        const variantId = insV.insertId;

        for (const o of (v.options || [])) {
            await conn.execute(
                `INSERT INTO product_pdp_variant_options
          (asin, product_pdp_variant_id, title, position, thumbnail, extra_price, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?)
         ON DUPLICATE KEY UPDATE
          product_pdp_variant_id=VALUES(product_pdp_variant_id),
          title=VALUES(title), position=VALUES(position),
          thumbnail=VALUES(thumbnail), extra_price=VALUES(extra_price), updated_at=VALUES(updated_at)`,
                [
                    o.asin, variantId, o.title || null, o.position || 0, o.thumbnail || null,
                    o.extra_price ?? null, now, now
                ]
            );
        }
    }
}

async function refreshRelated(conn, pdpId, related) {
    await conn.execute('DELETE FROM product_pdp_related_products WHERE product_pdp_id = ?', [pdpId]);
    const now = new Date();
    for (const r of related || []) {
        await conn.execute(
            `INSERT INTO product_pdp_related_products
        (asin,title,prime,price,before_price,shipping_price,rating,score,image,product_pdp_id,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
       ON DUPLICATE KEY UPDATE
        title=VALUES(title), prime=VALUES(prime), price=VALUES(price),
        before_price=VALUES(before_price), shipping_price=VALUES(shipping_price),
        rating=VALUES(rating), score=VALUES(score), image=VALUES(image),
        updated_at=VALUES(updated_at)`,
            [
                r.asin, r.title || null, r.prime ? 1 : 0,
                r.price ?? null, r.before_price ?? null, r.shipping_price ?? null,
                r.rating ?? null, r.score ?? null, r.image || null,
                pdpId, now, now
            ]
        );
    }
}

async function refreshOffers(conn, pdpId, offers) {
    await conn.execute('DELETE FROM product_pdp_offers WHERE product_pdp_id = ?', [pdpId]);
    const now = new Date();
    for (const o of offers || []) {
        await conn.execute(
            `INSERT INTO product_pdp_offers
             (product_pdp_id, \`condition\`, condition_label, price, base_price, shipping_price, currency, is_pinned, created_at, updated_at)
             VALUES (?,?,?,?,?,?,?,?,?,?)`,
            [
                pdpId, o.condition, o.condition_label || null, o.price, o.base_price ?? null, o.shipping_price ?? null,
                o.currency || 'USD', o.is_pinned ? 1 : 0, now, now
            ]
        );
    }
}

/* ============ LECTURA DE ASINs DESDE product_search (id > X, limit Y) ============ */
async function getAsinsFromDb(conn, { gtId = 0, limit = 500 } = {}) {
    const [rows] = await conn.execute(
        `SELECT id, UPPER(asin) AS asin
       FROM product_search
      WHERE asin <> '' AND id > ?
      ORDER BY id ASC
      LIMIT ?`,
        [gtId, limit]
    );
    const out = [];
    const seen = new Set();
    for (const r of rows) {
        const a = (r.asin || '').trim().toUpperCase();
        if (/^[A-Z0-9]{10}$/.test(a) && !seen.has(a)) {
            seen.add(a);
            out.push(a);
        }
    }
    return out;
}

/* ================== SCRAPE DE UN ASIN ================== */
async function scrapeOneAsin(context, page, asin, conn, guest) {
    const dpUrl  = `${BASE_HOST}/dp/${encodeURIComponent(asin)}`;
    const aodUrl = `${BASE_HOST}/gp/aod/ajax?asin=${encodeURIComponent(asin)}&pc=dp`;

    try {
        await page.goto(dpUrl, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    } catch {
        throw new Error('No cargó PDP');
    }

    // bloqueo/captcha?
    let html = await page.content();
    /*
    /something went wrong/i.test(html)
    */
    const blocked = 
        (await page.locator('text=Enter the characters you see').count()) > 0
        || (await page.locator('#captchacharacters').count()) > 0;

    if (blocked) {
        let testBlock = 1;
        await conn.execute(
            `INSERT INTO product_pdp (asin, blocked_or_captcha)
             VALUES (?, 1)
                 ON DUPLICATE KEY UPDATE blocked_or_captcha=1`,
            [asin]
        );
        await deactivateCookie(conn, guest?.id).catch(()=>{});
        throw new Error('Captcha/Bloqueo detectado');
    }

    // Espera mínima de contenido
    await page.waitForSelector('#ppd, #centerCol, #imgTagWrapperId', { timeout: 15000 }).catch(() => {});
    await page.mouse.wheel(0, 600);
    await humanPause();

    // Extraer PDP (DOM)
    const data = await page.evaluate(pageExtractor);

    const unavailable = /Currently unavailable/i.test(html);
    if (unavailable) {
        data.product_pdp.available = 0; // flag en la inserción
    } else {
        data.product_pdp.available = 1;
    }

    // AOD (offers)
    let offers = [];
    try {
        const resp = await context.request.get(aodUrl, {
            headers: {
                'X-Requested-With': 'XMLHttpRequest',
                'Accept': 'text/html,*/*;q=0.9',
                'Referer': dpUrl,
            },
            timeout: 30000
        });
        if (resp && resp.ok()) {
            const aodHtml = await resp.text();
            offers = parseOffersHtml(aodHtml);
            // si PDP no trajo precio, tomar el mínimo de AOD
            if ((!data.product_pdp.price || data.product_pdp.price <= 0) && offers.length) {
                data.product_pdp.price = offers[0].price;
            }
        }
    } catch (_) {}

    // Persistencia
    const pdpId = await upsertPdp(conn, data.product_pdp);
    if (!pdpId) throw new Error('No se pudo obtener product_pdp_id');

    // Hacemos un "refresh" completo de hijos
    await refreshHtml(conn, pdpId, data.product_pdp_html?.html || '<div></div>');
    await refreshThumbs(conn, pdpId, data.product_pdp_thumbs || []);
    await refreshFeatures(conn, pdpId, data.product_pdp_feature_groups || []);
    await refreshVariants(conn, pdpId, data.product_pdp_variants || []);
    await refreshRelated(conn, pdpId, data.product_pdp_related_products || []);
    await refreshOffers(conn, pdpId, offers);

    return true;
}

/* ================== RETRIES ================== */
async function retryAsin(context, page, asin, conn, guest) {
    for (let i = 0; i <= RETRY_LIMIT; i++) {
        try { return await scrapeOneAsin(context, page, asin, conn, guest); }
        catch (e) {
            if (i === RETRY_LIMIT) throw e;
            //await humanPause(1500, 3000);
            await humanPause(500, 1000);
        }
    }
}

/* ================== MAIN ================== */
(async () => {
    const conn = await getDb();

    if (CLEAN) {
        console.log('🧹 Limpiando tablas antes de comenzar…');
        await conn.query('SET FOREIGN_KEY_CHECKS=0');
        await conn.query('TRUNCATE TABLE amazon_guest_cookies');
        await conn.query('TRUNCATE TABLE product_pdp_variant_options');
        await conn.query('TRUNCATE TABLE product_pdp_variants');
        await conn.query('TRUNCATE TABLE product_pdp_thumbs');
        await conn.query('TRUNCATE TABLE product_pdp_features');
        await conn.query('TRUNCATE TABLE product_pdp_feature_groups');
        await conn.query('TRUNCATE TABLE product_pdp_html');
        await conn.query('TRUNCATE TABLE product_pdp_related_products');
        await conn.query('TRUNCATE TABLE product_pdp_offers');
        await conn.query('TRUNCATE TABLE product_pdp');
        await conn.query('SET FOREIGN_KEY_CHECKS=1');
        console.log('✅ Tablas limpiadas');
    }

    // Marcar run actual (opcional)
    /*await conn.execute(
        `INSERT INTO schedules (name,value)
     VALUES (?,?)
     ON DUPLICATE KEY UPDATE value = VALUES(value)`,
        ['populate_pdp', RUN_TS]
    );*/

    // Resolver ASINs a procesar
    let asins = ASIN_LIST;

    if (!asins && FROM_DB) {
        asins = await getAsinsFromDb(conn, { gtId: GT_ID, limit: LIMIT_FETCH });
    }

    // Fallback: ASINs de product_search que aún no están en product_pdp
    if (!asins || !asins.length) {
        const [rows] = await conn.execute(
            `SELECT DISTINCT ps.asin
         FROM product_search ps
    LEFT JOIN product_pdp pp ON pp.asin = ps.asin
        WHERE ps.asin <> '' AND pp.id IS NULL
        LIMIT ?`, [LIMIT_FETCH]
        );
        asins = rows.map(r => String(r.asin).toUpperCase());
    }

    // Dedup y sanity
    asins = Array.from(new Set(asins.filter(a => /^[A-Z0-9]{10}$/.test(a))));

    console.log(`__TOTAL_ASINS__ ${asins.length}`);
    if (!asins.length) { await conn.end(); return; }

    const browser = await getBrowser(HEADLESS);

    for (let i = 0; i < asins.length; i += CONC) {
        await ensurePool(conn, CONC);

        const chunk = asins.slice(i, i + CONC);
        await Promise.all(chunk.map(async (asin, idx) => {
            const col = idx % 3; // 3 columnas
            const row = Math.floor(idx / 3);
            const x = col * 640;
            const y = row * 360;

            const browser = await getBrowser(HEADLESS, x, y, 640, 360);
            console.log(`__START_PDP__ ${asin}`);
            const { context, page, guest } = await newContextWithGuestCookie(browser, conn, HEADLESS);
            if (!page) { console.log(`__ERROR_PDP__ ${asin} ❌ Sin cookies`); return; }

            let ok = false;
            try {
                ok = await retryAsin(context, page, asin, conn, guest);
            } catch (e) {
                console.log(`__ERROR_PDP__ ${asin} ❌ ${e.message || e}`);
            } finally {
                await context.close().catch(() => {});
            }

            console.log(ok ? `__SUCCESS_PDP__ ${asin}` : `__ERROR_PDP__ ${asin}`);
        }));
    }

    await browser.close();
    await conn.end();
})().catch(e => {
    console.error('❌ Fatal:', e);
    process.exit(1);
});

/*

node node_scripts/scraper_products.cjs
    --gtId=0
    --fromDb=true
    --headless=false
    --maxRetries=1
    --browsers=20
    --clean=1
    --concurrency=100
    --limit=2000000


node node_scripts/scraper_products.cjs
    --gtId=0
    --fromDb=true
    --headless=false
    --maxRetries=1
    --browsers=1
    --clean=1
    --concurrency=100
    --limit=200

* */
