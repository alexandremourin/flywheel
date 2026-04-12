#!/usr/bin/env node
/**
 * add-posts.js
 * Seed the Flywheel Notion database with new entries at Status "To process".
 * Edit the POSTS array below with your own source ideas, then run `node add-posts.js`.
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

// ─── Posts to create ───────────────────────────────────────────────────────────
// type : one of your Notion "Type" select options (e.g. Short Video | Carousel)
// lien : source URL (a reference video/post you want to adapt)
// notes: any extra context or resource links
const POSTS = [
  {
    titre: 'Example idea #1',
    type:  'Short Video',
    lien:  'https://example.com/source-1',
    notes: 'Context or extra resources for this idea.'
  },
  {
    titre: 'Example idea #2',
    type:  'Carousel',
    lien:  'https://example.com/source-2',
    notes: ''
  }
];

async function main() {
  console.log(`\n${'═'.repeat(50)}`);
  console.log(`  add-posts.js — creating ${POSTS.length} Notion entries`);
  console.log(`${'═'.repeat(50)}\n`);

  let done = 0;
  for (const post of POSTS) {
    const properties = {
      'TITRE':  { title:     [{ text: { content: post.titre } }] },
      'Type':   { select:    { name: post.type } },
      'Status': { select:    { name: 'To process' } },
    };
    if (post.lien)  properties['Lien_Video'] = { url: post.lien };
    if (post.notes) properties['Notes']      = { rich_text: [{ text: { content: post.notes.slice(0, 2000) } }] };

    const res = await notionReq('POST', '/v1/pages', {
      parent: { database_id: DB_FLYWHEEL },
      properties
    });

    if (res.object === 'page') {
      done++;
      console.log(`✅ "${post.titre}" [${post.type}]`);
    } else {
      console.log(`❌ "${post.titre}" — ${res.message || JSON.stringify(res).slice(0, 80)}`);
    }
    await new Promise(r => setTimeout(r, 300));
  }

  console.log(`\n${'═'.repeat(50)}`);
  console.log(`  ${done}/${POSTS.length} entries created → run node pipeline.js`);
  console.log(`${'═'.repeat(50)}\n`);
}

main().catch(e => { console.error(e.message); process.exit(1); });
