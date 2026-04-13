#!/usr/bin/env node
/**
 * reset-to-process.js
 * Repasse tous les posts Script ready / To film en "To process"
 * pour que la pipeline les retraite proprement.
 * Ignore les posts Posted et les carousels sans Lien_Video (pas de source).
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
    }, res => { let d=''; res.on('data',c=>d+=c); res.on('end',()=>resolve(JSON.parse(d))); });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function get(page, name) {
  const p = page.properties[name];
  if (!p) return '';
  if (p.type === 'title')  return p.title?.[0]?.plain_text || '';
  if (p.type === 'select') return p.select?.name || '';
  if (p.type === 'number') return p.number ?? '';
  if (p.type === 'url')    return p.url || '';
  return '';
}

async function main() {
  console.log('\nReset → To process\n');

  let all = [], cursor = null;
  do {
    const res = await notionReq('POST', `/v1/databases/${DB_FLYWHEEL}/query`, {
      filter: { or: [
        { property: 'Status', select: { equals: 'Script ready' } },
        { property: 'Status', select: { equals: 'To film'      } },
      ]},
      page_size: 100,
      ...(cursor ? { start_cursor: cursor } : {})
    });
    all.push(...(res.results || []));
    cursor = res.next_cursor || null;
  } while (cursor);

  console.log(`${all.length} posts à repasser\n`);

  let reset = 0, skipped = 0;

  for (const entry of all) {
    const num  = get(entry, 'Post number');
    const titre = get(entry, 'TITRE');
    const type = get(entry, 'Type');
    const lien = get(entry, 'Lien_Video');

    // Carousels sans Lien_Video → on skip (pas de source pour télécharger)
    if (type === 'Carousel' && !lien) {
      console.log(`⏭  #${num} [Carousel] "${titre.slice(0,50)}" — pas de source, laissé en place`);
      skipped++;
      continue;
    }

    await notionReq('PATCH', `/v1/pages/${entry.id}`, {
      properties: { 'Status': { select: { name: 'To process' } } }
    });
    console.log(`✅ #${num} → To process — "${titre.slice(0,50)}"`);
    reset++;
    await new Promise(r => setTimeout(r, 200));
  }

  console.log(`\n${reset} repassés, ${skipped} skippés (carousels sans source)\n`);
  console.log('Lance maintenant : node pipeline.js');
}

main().catch(e => { console.error(e.message); process.exit(1); });
