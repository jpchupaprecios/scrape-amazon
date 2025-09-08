#!/usr/bin/env node
const express = require('express');
const cors = require('cors');
const path = require('path');
const { spawn } = require('child_process');

const app = express();

app.use(cors());
const PORT = 3007;

// Endpoint dinámico: /ASIN
// Endpoint: /product?asin=XXXX
app.get('/product', async (req, res) => {
    const asinParam = req.query.asin;
    const asin = (Array.isArray(asinParam) ? asinParam[0] : asinParam || '')
    .toString()
    .trim()
    .toUpperCase();
    if (!/^[A-Z0-9]{10}$/.test(asin)) {
      return res.status(400).json({ error: 'ASIN inválido' });
    }
  
    const scraperPath = path.join(__dirname, 'scrape_one_pdp.cjs');
  
    const start = Date.now();
    const proc = spawn('node', [
      scraperPath,
      `--asin=${asin}`,
      '--headless=true',
      '--timeout=60000'
    ]);
  
    let output = '';
    let errorOutput = '';
  
    proc.stdout.on('data', (data) => {
      output += data.toString();
    });
  
    proc.stderr.on('data', (data) => {
      errorOutput += data.toString();
    });
  
    proc.on('close', (code) => {
      const duration = Date.now() - start;
  
      if (code !== 0) {
        console.error(`❌ Error ejecutando scraper: ${errorOutput}`);
        return res.status(500).json({
          status: 500,
          duration_ms: duration,
          error: errorOutput || 'Error desconocido'
        });
      }
  
      try {
        const json = JSON.parse(output);
        res.setHeader('Content-Type', 'application/json');
        return res.status(json.status || 200).send(json);
      } catch (e) {
        console.error('❌ Error parseando JSON:', e, 'OUTPUT:', output);
        return res.status(500).json({
          status: 500,
          duration_ms: duration,
          error: 'Error parseando la respuesta del scraper',
          raw_output: output
        });
      }
    });
  });
  

app.listen(PORT, () => {
  console.log(`🚀 Servidor corriendo en http://localhost:${PORT}`);
});
