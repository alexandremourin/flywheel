#!/usr/bin/env node
/**
 * audit-notion.js
 * Liste tous les posts de la DB Flywheel avec leur état complet.
 */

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
    }, res => {
      let data = '';
      res.on('data', c => data += c);
      res.on('end', () => resolve(JSON.parse(data)));
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function get(page, name) {
  const p = page.properties[name];
  if (!p) return '';
  if (p.type === 'title')     return p.title?.[0]?.plain_text || '';
  if (p.type === 'rich_text') return p.rich_text?.[0]?.plain_text || '';
  if (p.type === 'url')       return p.url || '';
  if (p.type === 'select')    return p.select?.name || '';
  if (p.type === 'date')      return p.date?.start || '';
  return '';
}

async function main() {
  let all = [], cursor = null;
  do {
    const res = await notionReq('POST', `/v1/databases/${DB_FLYWHEEL}/query`, {
      page_size: 100,
      sorts: [{ property: 'Date_Pub', direction: 'ascending' }],
      ...(cursor ? { start_cursor: cursor } : {})
    });
    all.push(...(res.results || []));
    cursor = res.next_cursor || null;
  } while (cursor);

  console.log(`\n${all.length} entrées dans Flywheel\n`);
  console.log('ID | TITRE | Status | Type | Thème | Angle | Hook FR | Date_Pub');
  console.log('─'.repeat(120));

  for (const p of all) {
    const titre  = get(p, 'TITRE').slice(0, 40).padEnd(40);
    const status = get(p, 'Status').padEnd(14);
    const type   = get(p, 'Type').padEnd(18);
    const theme  = get(p, 'Thème').padEnd(22);
    const angle  = get(p, 'Angle').padEnd(16);
    const hook   = (get(p, 'Hook FR') || '—').slice(0, 50);
    const date   = get(p, 'Date_Pub') || '—';
    console.log(`${p.id.slice(0,8)} | ${titre} | ${status} | ${type} | ${theme} | ${angle} | ${hook.slice(0,30)} | ${date}`);
  }
}

main().catch(e => { console.error(e.message); process.exit(1); });
