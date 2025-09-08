#!/usr/bin/env node
const { chromium } = require('playwright-extra');
const stealth = require('puppeteer-extra-plugin-stealth')();
chromium.use(stealth);

(async () => {
    const proxy = {
        server: `${process.env.OXYLABS_PROXY || "pr.oxylabs.io"}:${process.env.OXYLABS_PORT || "7777"}`,
        username: process.env.OXYLABS_USER_US || "customer-chupaprecios_COPc8-cc-us-sessid-0202204567-sesstime-10",
        password: process.env.OXYLABS_PASS || "g4cir9dx2ghmdI2",
    };

    console.log("🔌 Conectando con proxy:", proxy.server);

    const browser = await chromium.launch({
        headless: true, // cambia a false si querés ver el navegador
        proxy,          // el proxy va acá
    });

    const context = await browser.newContext();
    const page = await context.newPage();

    // Paso 1: verificar la IP pública
    console.log("🌍 Verificando IP pública...");
    await page.goto("https://api.ipify.org/?format=json", {
        waitUntil: "domcontentloaded",
        timeout: 60000,
    });
    const ipData = await page.evaluate(() => document.body.innerText);
    console.log("📡 IP pública detectada:", ipData);

    // Paso 2: ir a Amazon
    console.log("🌐 Visitando amazon.com...");
    await page.goto("https://www.amazon.com/", {
        waitUntil: "domcontentloaded",
        timeout: 60000,
    });

    await page.waitForTimeout(5000); // dejar que se generen cookies

    const cookies = await context.cookies();
    console.log("🍪 Cookies generadas:");
    console.log(cookies);

    await browser.close();
})();
