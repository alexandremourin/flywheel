#!/usr/bin/env node
// Vérifie quels posts "Script ready" n'ont pas de contenu dans le corps de page
require('dotenv').config({ path: require('path').join(__dirname, '.env') });
const https = require('https');

const NOTION_TOKEN = process.env.NOTION_TOKEN;
const DB_FLYWHEEL  = process.env.NOTION_DB_FLYWHEEL;

function notionReq(method, path, body) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;
    const req = https.request({
      hostname: 'api.notion.com', path, method,
      headers: {
        'Authorization': 'Bearer ' + NOTION_TOKEN,
        'Notion-Version': '2022-06-28',
        'Content-Type': 'application/json',
        ...(payload ? { 'Content-Length': Buffer.byteLength(payload) } : {})
      }
    }, res => { let d=''; res.on('data',c=>d+=c); res.on('end',()=>resolve(JSON.parse(d))); });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function get(page, name) {
  const p = page.properties[name];
  if (!p) return '';
  if (p.type === 'title')     return p.title?.[0]?.plain_text || '';
  if (p.type === 'select')    return p.select?.name || '';
  return '';
}

async function main() {
  // Récupérer les Script ready et To film
  const res = await notionReq('POST', `/v1/databases/${DB_FLYWHEEL}/query`, {
    filter: { or: [
      { property: 'Status', select: { equals: 'Script ready' } },
      { property: 'Status', select: { equals: 'To film' } },
    ]},
    page_size: 100
  });

  const entries = res.results || [];
  console.log(`\n${entries.length} entrées Script ready / To film\n`);

  for (const entry of entries) {
    const titre  = get(entry, 'TITRE');
    const status = get(entry, 'Status');
    const blocks = await notionReq('GET', `/v1/blocks/${entry.id}/children?page_size=10`, null);
    const hasContent = (blocks.results || []).some(b => {
      const rt = b[b.type]?.rich_text || [];
      return rt.some(t => t.plain_text?.trim());
    });
    const icon = hasContent ? '✅' : '❌';
    console.log(`${icon} Post ${titre.padEnd(4)} [${status}] — ${hasContent ? 'script présent' : 'PAS DE SCRIPT'}`);
    await new Promise(r => setTimeout(r, 150));
  }
}

main().catch(e => { console.error(e.message); process.exit(1); });
