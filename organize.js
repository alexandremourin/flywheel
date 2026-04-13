#!/usr/bin/env node
/**
 * organize.js
 * Remet en ordre les entrées "Script ready" / "To film" de Flywheel :
 * - Renomme les titres en numéro séquentiel
 * - Analyse le contenu avec Claude pour assigner le bon Thème et Angle
 * - Corrige le Type si manquant
 * - Assigne Date_Pub aux entrées qui n'en ont pas
 *
 * --dry  = affiche ce qui sera fait sans toucher Notion
 */

require('dotenv').config({ path: require('path').join(__dirname, '.env') });

const https = require('https');

const NOTION_TOKEN  = process.env.NOTION_TOKEN;
const DB_FLYWHEEL   = process.env.NOTION_DB_FLYWHEEL;
const ANTHROPIC_KEY = process.env.ANTHROPIC_API_KEY;
const DRY           = process.argv.includes('--dry');

// ─── Notion helpers ───────────────────────────────────────────────────────────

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

async function getPageText(pageId) {
  try {
    const res = await notionReq('GET', `/v1/blocks/${pageId}/children?page_size=100`, null);
    return (res.results || [])
      .map(b => {
        const rt = b[b.type]?.rich_text || [];
        return rt.map(t => t.plain_text).join('');
      })
      .filter(Boolean)
      .join('\n')
      .slice(0, 3000);
  } catch { return ''; }
}

// ─── Claude ───────────────────────────────────────────────────────────────────

function claudeReq(prompt) {
  const body = JSON.stringify({
    model: 'claude-sonnet-4-6',
    max_tokens: 300,
    messages: [{ role: 'user', content: prompt }]
  });
  return new Promise((resolve, reject) => {
    const req = https.request({
      hostname: 'api.anthropic.com',
      path: '/v1/messages',
      method: 'POST',
      headers: {
        'x-api-key': ANTHROPIC_KEY,
        'anthropic-version': '2023-06-01',
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body)
      }
    }, res => {
      let data = '';
      res.on('data', c => data += c);
      res.on('end', () => {
        try {
          const d = JSON.parse(data);
          resolve(d.content?.[0]?.text || '');
        } catch(e) { reject(e); }
      });
    });
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

async function analyzePost(hook, bodyText, type) {
  const prompt = `Tu analyses un post Instagram pour entrepreneurs français sur l'IA et le business.

Hook : ${hook || '(pas de hook)'}
Type : ${type}
Contenu :
${bodyText || '(pas de contenu)'}

Réponds UNIQUEMENT avec un JSON sur une ligne, sans markdown :
{"theme":"<theme>","angle":"<angle>"}

Thèmes disponibles (choisis le plus précis) :
- Web / App Build → si le post parle de builder un site, une app, un outil web
- Agent / Bot Build → si le post parle de créer un agent IA, un bot, une automatisation
- AI Tools → si le post présente un outil IA existant (Claude, ChatGPT, Midjourney, etc.)
- Finance / Trading → si le post parle d'argent, marchés, trading, crypto, Bloomberg
- Revenue / Business → si le post parle de CA, clients, offre, business model, vente
- Productivity → si le post parle de workflow perso, organisation, gain de temps
- Behind the Scenes → si le post montre les coulisses d'Alex, son setup, sa routine

Angles disponibles :
- Résultat choc → résultat concret, chiffre, avant/après
- Curiosité → révèle quelque chose d'inattendu, d'inconnu
- Douleur → pointe un problème, une frustration que l'audience ressent
- Transformation → avant IA vs après IA
- Insider → info que peu de gens connaissent, accès exclusif`;

  const text = await claudeReq(prompt);
  try {
    return JSON.parse(text.trim());
  } catch {
    // fallback si JSON malformé
    const themeMatch = text.match(/"theme"\s*:\s*"([^"]+)"/);
    const angleMatch = text.match(/"angle"\s*:\s*"([^"]+)"/);
    return {
      theme: themeMatch?.[1] || 'AI Tools',
      angle: angleMatch?.[1] || 'Curiosité'
    };
  }
}

// ─── Scheduling ───────────────────────────────────────────────────────────────

async function buildSchedule() {
  const schedule = {};
  let cursor = null;
  do {
    const res = await notionReq('POST', `/v1/databases/${DB_FLYWHEEL}/query`, {
      filter: { property: 'Date_Pub', date: { is_not_empty: true } },
      page_size: 100,
      ...(cursor ? { start_cursor: cursor } : {})
    });
    for (const page of res.results || []) {
      const dateStr  = page.properties['Date_Pub']?.date?.start;
      const pageType = page.properties['Type']?.select?.name;
      if (!dateStr) continue;
      if (!schedule[dateStr]) schedule[dateStr] = { count: 0, types: new Set() };
      schedule[dateStr].count++;
      if (pageType) schedule[dateStr].types.add(pageType);
    }
    cursor = res.next_cursor || null;
  } while (cursor);
  return schedule;
}

function getNextDate(schedule, type) {
  // Démarre à demain pour ne pas assigner une date passée ou aujourd'hui déjà chargée
  const start = new Date();
  start.setDate(start.getDate() + 1);
  start.setHours(0, 0, 0, 0);
  for (let i = 0; i < 90; i++) {
    const dateStr = start.toISOString().split('T')[0];
    const slot    = schedule[dateStr] || { count: 0, types: new Set() };
    if (slot.count < 3 && !slot.types.has(type)) {
      if (!schedule[dateStr]) schedule[dateStr] = { count: 0, types: new Set() };
      schedule[dateStr].count++;
      schedule[dateStr].types.add(type);
      return dateStr;
    }
    start.setDate(start.getDate() + 1);
  }
  return start.toISOString().split('T')[0];
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log(`\n${'═'.repeat(55)}`);
  console.log('  organize.js — Mise en ordre Flywheel');
  if (DRY) console.log('  MODE DRY RUN');
  console.log(`${'═'.repeat(55)}\n`);

  // 1. Charger toutes les entrées
  let all = [], cursor = null;
  do {
    const res = await notionReq('POST', `/v1/databases/${DB_FLYWHEEL}/query`, {
      page_size: 100,
      ...(cursor ? { start_cursor: cursor } : {})
    });
    all.push(...(res.results || []));
    cursor = res.next_cursor || null;
  } while (cursor);

  // 2. Compter les "Posted" pour savoir le prochain numéro
  const posted = all.filter(p => get(p, 'Status') === 'Posted');
  console.log(`Posts déjà publiés : ${posted.length}`);

  // 3. Identifier les entrées à corriger : Script ready + To film avec titres mal formés
  //    (titres qui contiennent "POST", "#", "—", "Sans titre", "Post ")
  const toFix = all.filter(p => {
    const status = get(p, 'Status');
    if (!['Script ready', 'To film'].includes(status)) return false;
    const titre = get(p, 'TITRE');
    // Titre "propre" = juste un nombre
    return !/^\d+$/.test(titre.trim());
  });

  // Entrées sans date parmi Script ready / To film
  const needsDate = all.filter(p => {
    const status = get(p, 'Status');
    if (!['Script ready', 'To film'].includes(status)) return false;
    return !get(p, 'Date_Pub');
  });

  console.log(`Entrées à corriger (titre) : ${toFix.length}`);
  console.log(`Entrées sans Date_Pub      : ${needsDate.length}\n`);

  // 4. Numérotation : commence après les posts publiés
  //    On trie par date existing puis sans date en dernier
  const withDate = toFix
    .filter(p => get(p, 'Date_Pub'))
    .sort((a, b) => get(a, 'Date_Pub').localeCompare(get(b, 'Date_Pub')));
  const withoutDate = toFix.filter(p => !get(p, 'Date_Pub'));
  const ordered = [...withDate, ...withoutDate];

  let nextNum = posted.length + 1;
  const schedule = await buildSchedule();

  let done = 0;

  for (const entry of ordered) {
    const titre    = get(entry, 'TITRE');
    const rawType  = get(entry, 'Type');  // valeur brute, peut être vide
    const type     = rawType || 'Vidéo Faceless';
    const hook     = get(entry, 'Hook FR');
    const datePub  = get(entry, 'Date_Pub');
    const num      = nextNum++;

    console.log(`▶ "${titre.slice(0, 50)}" → Post ${num}`);

    // Lire le contenu de la page pour analyser
    const bodyText = await getPageText(entry.id);

    // Analyser avec Claude
    console.log(`  Analyse thème/angle...`);
    let classification = { theme: 'AI Tools', angle: 'Curiosité' };
    try {
      classification = await analyzePost(hook, bodyText, type);
    } catch(e) {
      console.log(`  Erreur Claude : ${e.message.slice(0, 60)}`);
    }

    // Déterminer la date
    let newDate = datePub;
    if (!datePub) {
      newDate = getNextDate(schedule, type);
    }

    // Déterminer le type (corriger si vide dans Notion)
    let correctedType = rawType || '';
    if (!correctedType) {
      const t = titre.toLowerCase();
      if (t.includes('caroussel') || t.includes('carousel')) correctedType = 'Carousel';
      else correctedType = 'Vidéo Faceless';
    }

    console.log(`  Titre   : "${titre}" → "${num}"`);
    console.log(`  Thème   : ${classification.theme}`);
    console.log(`  Angle   : ${classification.angle}`);
    console.log(`  Type    : ${correctedType}`);
    console.log(`  Date    : ${newDate}`);

    if (DRY) { console.log(); continue; }

    // PATCH Notion
    const properties = {
      'TITRE':  { title:  [{ text: { content: String(num) } }] },
      'Thème':  { select: { name: classification.theme } },
      'Angle':  { select: { name: classification.angle } },
      'Type':   { select: { name: correctedType } },
    };
    if (newDate) properties['Date_Pub'] = { date: { start: newDate } };

    try {
      const res = await notionReq('PATCH', `/v1/pages/${entry.id}`, { properties });
      if (res.object === 'page') {
        done++;
        console.log(`  ✅ OK\n`);
      } else {
        console.log(`  ERREUR : ${res.message || JSON.stringify(res).slice(0, 80)}\n`);
      }
    } catch(e) {
      console.log(`  ERREUR : ${e.message}\n`);
    }

    await new Promise(r => setTimeout(r, 400));
  }

  // 5. Assigner les dates manquantes sur les entrées déjà bien titrées (numéros)
  const numberedNeedDate = all.filter(p => {
    const status = get(p, 'Status');
    if (!['Script ready', 'To film'].includes(status)) return false;
    if (!get(p, 'Date_Pub') === false) return false; // has date, skip
    const titre = get(p, 'TITRE');
    return /^\d+$/.test(titre.trim()) && !get(p, 'Date_Pub');
  });

  if (numberedNeedDate.length > 0) {
    console.log(`\nEntrées numérotées sans date : ${numberedNeedDate.length}`);
    for (const entry of numberedNeedDate) {
      const type    = get(entry, 'Type') || 'Vidéo Faceless';
      const newDate = getNextDate(schedule, type);
      console.log(`  Post "${get(entry, 'TITRE')}" → ${newDate}`);
      if (!DRY) {
        await notionReq('PATCH', `/v1/pages/${entry.id}`, {
          properties: { 'Date_Pub': { date: { start: newDate } } }
        });
        await new Promise(r => setTimeout(r, 300));
      }
    }
  }

  console.log(`\n${'═'.repeat(55)}`);
  console.log(`  Terminé — ${done} entrée(s) mise(s) à jour`);
  if (DRY) console.log('  (dry run — rien modifié)');
  console.log(`${'═'.repeat(55)}\n`);
}

main().catch(e => { console.error('Erreur :', e.message); process.exit(1); });
