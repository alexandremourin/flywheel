#!/usr/bin/env node
/**
 * fill-scripts.js
 * Récupère les colonnes de l'ancienne Flywheel_Scripts (Hook FR, Elements visuels,
 * Brief de tournage, Description Post) et les écrit comme blocs dans les pages
 * correspondantes de la nouvelle DB Flywheel.
 * Matching : par Hook FR en priorité, sinon par titre.
 */

require('dotenv').config({ path: require('path').join(__dirname, '.env') });
const https = require('https');

const NOTION_TOKEN = process.env.NOTION_TOKEN;
const DB_OLD       = process.env.NOTION_DB_FLYWHEEL_SCRIPTS;
const DB_NEW       = process.env.NOTION_DB_FLYWHEEL;
const DRY          = process.argv.includes('--dry');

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
  return '';
}

function normalize(s) {
  return (s || '').toLowerCase().trim().replace(/\s+/g, ' ').slice(0, 80);
}

function block(type, text, extra = {}) {
  return {
    object: 'block',
    type,
    [type]: {
      rich_text: [{ text: { content: text.slice(0, 2000) } }],
      ...extra
    }
  };
}

async function main() {
  console.log(`\n${'═'.repeat(55)}`);
  console.log('  fill-scripts.js — Remplissage corps de page');
  if (DRY) console.log('  DRY RUN');
  console.log(`${'═'.repeat(55)}\n`);

  // 1. Charger ancienne DB
  let oldAll = [], cursor = null;
  do {
    const res = await notionReq('POST', `/v1/databases/${DB_OLD}/query`, { page_size: 100, ...(cursor ? { start_cursor: cursor } : {}) });
    oldAll.push(...(res.results || []));
    cursor = res.next_cursor || null;
  } while (cursor);
  console.log(`Ancienne DB : ${oldAll.length} entrées`);

  // 2. Charger nouvelle DB (Script ready + To film sans script)
  let newAll = [], cursor2 = null;
  do {
    const res = await notionReq('POST', `/v1/databases/${DB_NEW}/query`, {
      filter: { or: [
        { property: 'Status', select: { equals: 'Script ready' } },
        { property: 'Status', select: { equals: 'To film' } },
      ]},
      page_size: 100,
      ...(cursor2 ? { start_cursor: cursor2 } : {})
    });
    newAll.push(...(res.results || []));
    cursor2 = res.next_cursor || null;
  } while (cursor2);
  console.log(`Nouvelle DB : ${newAll.length} entrées Script ready/To film\n`);

  // 3. Construire index de l'ancienne DB : hook → entry, titre → entry
  const oldByHook  = new Map();
  const oldByTitle = new Map();
  for (const e of oldAll) {
    const hook  = normalize(get(e, 'Hook FR'));
    const titre = normalize(get(e, 'TITRE'));
    if (hook)  oldByHook.set(hook, e);
    if (titre) oldByTitle.set(titre, e);
  }

  let done = 0, skipped = 0;

  for (const newEntry of newAll) {
    const newTitre = get(newEntry, 'TITRE');

    // Lire les données depuis les colonnes de la NOUVELLE DB
    const hook    = get(newEntry, 'Hook FR');
    const caption = get(newEntry, 'Caption');
    const hasData = hook || caption;

    const icon = hasData ? '' : '⚠️ VIDE —';
    console.log(`▶ Post ${newTitre} ${icon}`);
    if (hook)    console.log(`  Hook    : ${hook.slice(0, 70)}`);
    if (caption) console.log(`  Caption : ${caption.slice(0, 70)}`);

    if (!hasData) {
      console.log(`  Aucune donnée — à re-processer manuellement (mettre "To process" + Lien_Video)\n`);
      skipped++;
      continue;
    }

    if (DRY) { console.log(); continue; }

    // Construire les blocs
    const blocks = [];

    if (hook) {
      blocks.push(
        { object: 'block', type: 'heading_2', heading_2: { rich_text: [{ text: { content: 'Hook' } }] } },
        block('quote', hook)
      );
    }

    if (caption) {
      blocks.push(
        { object: 'block', type: 'divider', divider: {} },
        { object: 'block', type: 'heading_2', heading_2: { rich_text: [{ text: { content: 'Caption' } }] } },
        block('paragraph', caption)
      );
    }

    // Note pour indiquer que le script complet est manquant
    blocks.push(
      { object: 'block', type: 'divider', divider: {} },
      { object: 'block', type: 'callout', callout: {
        rich_text: [{ text: { content: 'Script complet manquant — données migrées depuis ancienne DB. Relance le pipeline avec "To process" + Lien_Video pour regénérer.' } }],
        icon: { type: 'emoji', emoji: '⚠️' }
      }}
    );

    try {
      await notionReq('POST', `/v1/blocks/${newEntry.id}/children`, { children: blocks });
      done++;
      console.log(`  ✅ ${blocks.length} blocs écrits\n`);
    } catch(e) {
      console.log(`  ERREUR : ${e.message}\n`);
      skipped++;
    }

    await new Promise(r => setTimeout(r, 350));
  }

  console.log(`${'═'.repeat(55)}`);
  console.log(`  ${done} posts remplis, ${skipped} ignorés`);
  console.log(`${'═'.repeat(55)}\n`);
}

main().catch(e => { console.error(e.message); process.exit(1); });
