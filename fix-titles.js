#!/usr/bin/env node
/**
 * fix-titles.js
 * Met à jour Post number + TITRE pour tous les posts Script ready/To film/Filmed/Posted.
 * Génère un titre descriptif depuis le Hook FR ou le corps de page si disponible.
 */

require('dotenv').config({ path: require('path').join(__dirname, '.env') });
const https = require('https');

const NOTION_TOKEN  = process.env.NOTION_TOKEN;
const DB_FLYWHEEL   = process.env.NOTION_DB_FLYWHEEL;
const ANTHROPIC_KEY = process.env.ANTHROPIC_API_KEY;
const DRY           = process.argv.includes('--dry');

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
  if (p.type === 'rich_text') return p.rich_text?.map(t => t.plain_text).join('') || '';
  if (p.type === 'select')    return p.select?.name || '';
  if (p.type === 'number')    return p.number ?? '';
  if (p.type === 'date')      return p.date?.start || '';
  return '';
}

// Génère un titre court depuis le hook
function makeTitre(hook, type, currentTitre) {
  if (!hook || hook.trim() === '—') {
    // Si l'ancien titre avait un vrai nom (pas juste un numéro), le garder
    if (currentTitre && !/^\d+$/.test(currentTitre.trim()) && !currentTitre.startsWith('POST') && !currentTitre.startsWith('#')) {
      return currentTitre.replace(/^\[Carousel\]\s*/, '').trim().slice(0, 80);
    }
    return 'À remplir';
  }
  // Raccourcir le hook à 60 chars max pour faire un titre propre
  return hook.replace(/["""]/g, '').trim().slice(0, 80);
}

async function main() {
  console.log(`\n${'═'.repeat(55)}`);
  console.log('  fix-titles.js — Mise à jour Post number + TITRE');
  if (DRY) console.log('  DRY RUN');
  console.log(`${'═'.repeat(55)}\n`);

  // Récupérer tous les posts avec un statut actif (pas Idea, pas To process)
  const statuses = ['Script ready', 'To film', 'Filmed', 'Posted'];
  let all = [], cursor = null;
  do {
    const res = await notionReq('POST', `/v1/databases/${DB_FLYWHEEL}/query`, {
      filter: { or: statuses.map(s => ({ property: 'Status', select: { equals: s } })) },
      sorts: [{ property: 'Date_Pub', direction: 'ascending' }],
      page_size: 100,
      ...(cursor ? { start_cursor: cursor } : {})
    });
    all.push(...(res.results || []));
    cursor = res.next_cursor || null;
  } while (cursor);

  console.log(`${all.length} posts trouvés\n`);

  // Trier par Date_Pub puis par ordre de création pour numérotation stable
  all.sort((a, b) => {
    const da = get(a, 'Date_Pub') || 'zzzz';
    const db = get(b, 'Date_Pub') || 'zzzz';
    return da.localeCompare(db);
  });

  // Les posted en premier (déjà publiés → numéros 1, 2, ...)
  const posted  = all.filter(p => get(p, 'Status') === 'Posted');
  const others  = all.filter(p => get(p, 'Status') !== 'Posted');
  const ordered = [...posted, ...others];

  let num = 1;
  let done = 0;

  for (const entry of ordered) {
    const currentTitre = get(entry, 'TITRE');
    const hook         = get(entry, 'Hook FR');
    const type         = get(entry, 'Type');
    const status       = get(entry, 'Status');
    const existingNum  = get(entry, 'Post number');
    const isCarousel   = type === 'Carousel';

    const titre = makeTitre(hook, type, currentTitre);
    const titreLabel = isCarousel ? `[Carousel] ${titre}` : titre;

    console.log(`${status === 'Posted' ? '✅' : '📋'} #${num} — ${titreLabel.slice(0, 60)}`);
    if (DRY) { num++; continue; }

    try {
      await notionReq('PATCH', `/v1/pages/${entry.id}`, {
        properties: {
          'Post number': { number: num },
          'TITRE':       { title: [{ text: { content: titreLabel.slice(0, 255) } }] }
        }
      });
      done++;
    } catch(e) {
      console.log(`  ERREUR : ${e.message}`);
    }

    num++;
    await new Promise(r => setTimeout(r, 300));
  }

  console.log(`\n${'═'.repeat(55)}`);
  console.log(`  ${done} posts mis à jour`);
  console.log(`${'═'.repeat(55)}\n`);
}

main().catch(e => { console.error(e.message); process.exit(1); });
