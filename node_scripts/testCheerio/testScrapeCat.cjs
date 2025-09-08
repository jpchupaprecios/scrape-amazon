// simple_scraper.cjs
const cheerio = require('cheerio');

function getTotalPagesFromHtml(html, baseHref = 'https://www.amazon.com') {
    const $ = cheerio.load(html);
    const nums = [];

    $('.s-pagination-container .s-pagination-item').each((_, el) => {
      const $el = $(el);
      const t = $el.text().trim();
      if (/^\d+$/.test(t)) nums.push(Number(t));

      const $a = $el.is('a') ? $el : $el.find('a').first();
      const href = $a.attr('href');
      if (href) {
        try {
          const u = new URL(href, baseHref);
          const p = u.searchParams.get('page');
          if (p && /^\d+$/.test(p)) nums.push(Number(p));
        } catch (_) {}
        const m2 = href.match(/sr_pg_(\d+)/); // ref=sr_pg_12
        if (m2) nums.push(Number(m2[1]));
      }
    });

    return nums.length ? Math.max(...nums) : 1;
  }

const html = require('fs').readFileSync('htmlCat.html', 'utf8');

let total = getTotalPagesFromHtml(html, 'https://www.amazon.com');
return total;

