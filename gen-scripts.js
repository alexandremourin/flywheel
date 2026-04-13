#!/usr/bin/env node
/**
 * gen-scripts.js
 * Génère ou régénère le script de tournage dans le corps de chaque post.
 * - Efface les anciens blocs (Hook/Caption mal écrits par fill-scripts)
 * - Appelle Claude avec les données disponibles (Hook, Thème, Angle, Caption, Notes)
 * - Écrit le script proprement dans la page Notion
 *
 * --dry : aperçu sans modifier Notion
 * --num=12 : traiter seulement le post numéro X
 */

require('dotenv').config({ path: require('path').join(__dirname, '.env') });
const https = require('https');

const NOTION_TOKEN  = process.env.NOTION_TOKEN;
const DB_FLYWHEEL   = process.env.NOTION_DB_FLYWHEEL;
const ANTHROPIC_KEY = process.env.ANTHROPIC_API_KEY;
const DRY           = process.argv.includes('--dry');
const ONLY_NUM      = process.argv.find(a => a.startsWith('--num='))?.split('=')[1];

// ─── Notion ───────────────────────────────────────────────────────────────────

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
  if (p.type === 'url')       return p.url || '';
  return '';
}

// Supprime tous les blocs enfants d'une page
async function clearBlocks(pageId) {
  const res = await notionReq('GET', `/v1/blocks/${pageId}/children?page_size=100`, null);
  const blocks = res.results || [];
  for (const b of blocks) {
    try {
      await notionReq('DELETE', `/v1/blocks/${b.id}`, null);
      await new Promise(r => setTimeout(r, 100));
    } catch {}
  }
}

// ─── Claude ───────────────────────────────────────────────────────────────────

function claudeReq(system, userMsg, maxTokens = 2500) {
  const body = JSON.stringify({
    model: 'claude-sonnet-4-6',
    max_tokens: maxTokens,
    system,
    messages: [{ role: 'user', content: userMsg }]
  });
  return new Promise((resolve, reject) => {
    const req = https.request({
      hostname: 'api.anthropic.com', path: '/v1/messages', method: 'POST',
      headers: {
        'x-api-key': ANTHROPIC_KEY, 'anthropic-version': '2023-06-01',
        'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body)
      }
    }, res => { let d=''; res.on('data',c=>d+=c); res.on('end',()=>{
      const r = JSON.parse(d);
      if (r.error) reject(new Error(r.error.message));
      else resolve(r.content?.[0]?.text || '');
    }); });
    req.on('error', reject);
    req.write(body); req.end();
  });
}

function parseJSON(text) {
  const clean = text.trim().replace(/^```(?:json)?\n?/, '').replace(/\n?```$/, '');
  return JSON.parse(clean);
}

// ─── Génération script vidéo ──────────────────────────────────────────────────

async function generateVideoScript(hook, theme, angle, caption, notes, type) {
  const system = `Tu génères des scripts Instagram filmables pour Alex — entrepreneur français qui enseigne l'IA.

AUDIENCE : entrepreneurs français (0-50k€/mois). Veulent scaler avec l'IA sans équipe ni dev.
STYLE : cash, direct, phrases courtes (max 15 mots), français oral. Zéro blabla.
TYPE DE POST : ${type}

FORMAT SCRIPT OBLIGATOIRE :
[HOOK — 3s] ${hook || 'Phrase choc qui arrête le scroll'}
[CONTEXTE — 5s] 1 phrase : pourquoi c'est important maintenant
[CORPS — 20-25s] 3-4 points concrets, une idée par ligne, filmable
[RÉSULTAT — 5s] Ce que ça change concrètement pour eux
[CTA — 5s] "DM moi [MOT-CLÉ] pour [ce qu'ils reçoivent]"

Réponds UNIQUEMENT avec un JSON valide, sans markdown.`;

  const prompt = `Génère un script complet pour ce post Instagram.

Hook : ${hook || '(à inventer depuis le thème)'}
Thème : ${theme}
Angle : ${angle}
Caption Instagram prévue : ${caption || '(pas encore définie)'}
${notes ? `Notes/contexte : ${notes}` : ''}

JSON attendu :
{
  "script": "script complet avec timing entre crochets, une ligne par bloc",
  "visuels": "ce qu'Alex montre à l'écran — une ligne par élément",
  "tournage": "brief de 2-3 lignes : setup, éclairage, ce qu'il faut préparer"
}`;

  const text = await claudeReq(system, prompt);
  return parseJSON(text);
}

// ─── Génération script carousel ───────────────────────────────────────────────

async function generateCarouselScript(hook, theme, angle, caption, notes) {
  const system = `Tu génères des briefs de carousel Instagram pour Alex.

AUDIENCE : entrepreneurs français (0-50k€/mois). Veulent scaler avec l'IA.
STYLE : minimaliste, percutant, chaque slide = 1 idée forte max.
Structure : Hook slide → 3-5 slides de contenu → Slide CTA

Réponds UNIQUEMENT avec un JSON valide, sans markdown.`;

  const prompt = `Génère le brief slides pour ce carousel Instagram.

Hook slide 1 : ${hook || '(à inventer depuis le thème)'}
Thème : ${theme}
Angle : ${angle}
Caption Instagram : ${caption || ''}
${notes ? `Notes/contexte : ${notes}` : ''}

JSON attendu :
{
  "slides": "Slide 1 | Texte exact (hook) | Direction visuelle\\nSlide 2 | Texte | Visuel\\n...",
  "visuels": "éléments visuels clés : couleurs, style, icônes",
  "nb_slides": 6
}`;

  const text = await claudeReq(system, prompt);
  return parseJSON(text);
}

// ─── Écriture blocs Notion ────────────────────────────────────────────────────

function rt(text) {
  return [{ text: { content: (text || '').slice(0, 2000) } }];
}

function buildBlocks(result, type, hook, url) {
  const isCarousel = type === 'Carousel';
  const blocks = [];

  // En-tête source
  if (url) {
    blocks.push({ object: 'block', type: 'callout', callout: {
      rich_text: rt(`Source : ${url}`),
      icon: { type: 'emoji', emoji: isCarousel ? '🖼️' : '🎬' }
    }});
    blocks.push({ object: 'block', type: 'divider', divider: {} });
  }

  if (isCarousel && result.slides) {
    // Carousel : slides
    blocks.push({ object: 'block', type: 'heading_2', heading_2: { rich_text: rt('Slides') } });
    result.slides.split('\n').filter(l => l.trim()).forEach(line => {
      blocks.push({ object: 'block', type: 'quote', quote: { rich_text: rt(line) } });
    });
  } else if (result.script) {
    // Vidéo : script avec timing
    blocks.push({ object: 'block', type: 'heading_2', heading_2: { rich_text: rt('Script') } });
    result.script.split('\n').filter(l => l.trim()).forEach(line => {
      blocks.push({ object: 'block', type: 'quote', quote: {
        rich_text: rt(line.replace(/^[""]|[""]$/g, ''))
      }});
    });
  }

  if (result.visuels) {
    blocks.push({ object: 'block', type: 'divider', divider: {} });
    blocks.push({ object: 'block', type: 'heading_2', heading_2: { rich_text: rt('Visuels') } });
    result.visuels.split('\n').filter(l => l.trim()).forEach(line => {
      blocks.push({ object: 'block', type: 'bulleted_list_item',
        bulleted_list_item: { rich_text: rt(line) }
      });
    });
  }

  if (result.tournage) {
    blocks.push({ object: 'block', type: 'divider', divider: {} });
    blocks.push({ object: 'block', type: 'heading_2', heading_2: { rich_text: rt('Brief de tournage') } });
    blocks.push({ object: 'block', type: 'paragraph', paragraph: { rich_text: rt(result.tournage) } });
  }

  return blocks;
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log(`\n${'═'.repeat(55)}`);
  console.log('  gen-scripts.js — Génération scripts Notion');
  if (DRY) console.log('  DRY RUN');
  if (ONLY_NUM) console.log(`  Seulement post #${ONLY_NUM}`);
  console.log(`${'═'.repeat(55)}\n`);

  // Charger les posts actifs (Script ready + To film)
  const statuses = ['Script ready', 'To film'];
  let all = [], cursor = null;
  do {
    const res = await notionReq('POST', `/v1/databases/${DB_FLYWHEEL}/query`, {
      filter: { or: statuses.map(s => ({ property: 'Status', select: { equals: s } })) },
      sorts: [{ property: 'Post number', direction: 'ascending' }],
      page_size: 100,
      ...(cursor ? { start_cursor: cursor } : {})
    });
    all.push(...(res.results || []));
    cursor = res.next_cursor || null;
  } while (cursor);

  if (ONLY_NUM) {
    all = all.filter(p => String(get(p, 'Post number')) === String(ONLY_NUM));
  }

  console.log(`${all.length} post(s) à traiter\n`);

  let done = 0;
  for (const entry of all) {
    const num     = get(entry, 'Post number');
    const titre   = get(entry, 'TITRE');
    const hook    = get(entry, 'Hook FR');
    const theme   = get(entry, 'Thème') || 'AI Tools';
    const angle   = get(entry, 'Angle') || 'Curiosité';
    const type    = get(entry, 'Type') || 'Vidéo Faceless';
    const caption = get(entry, 'Caption');
    const notes   = get(entry, 'Notes');
    const url     = get(entry, 'Lien_Video');
    const isCarousel = type === 'Carousel';

    console.log(`▶ Post #${num} — ${titre?.replace(/^\[Carousel\]\s*/, '').slice(0, 50)}`);
    console.log(`  Type : ${type} | Thème : ${theme} | Angle : ${angle}`);

    if (DRY) {
      console.log(`  → Génèrerait ${isCarousel ? 'brief slides' : 'script vidéo'}\n`);
      continue;
    }

    // Générer le script
    let result;
    try {
      if (isCarousel) {
        result = await generateCarouselScript(hook, theme, angle, caption, notes);
      } else {
        result = await generateVideoScript(hook, theme, angle, caption, notes, type);
      }
    } catch(e) {
      console.log(`  ERREUR Claude : ${e.message.slice(0, 80)}\n`);
      continue;
    }

    // Effacer anciens blocs puis écrire les nouveaux
    await clearBlocks(entry.id);
    const blocks = buildBlocks(result, type, hook, url);

    try {
      await notionReq('PATCH', `/v1/blocks/${entry.id}/children`, {
        children: blocks.slice(0, 100)
      });
      done++;

      const preview = isCarousel
        ? `${result.slides?.split('\n').filter(l => l.trim()).length || 0} slides`
        : result.script?.split('\n').filter(l => l.trim()).slice(0, 1).join('') || '';
      console.log(`  ✅ ${isCarousel ? 'Slides' : 'Script'} écrit (${blocks.length} blocs)`);
      if (preview) console.log(`     "${preview.slice(0, 70)}"`);
    } catch(e) {
      console.log(`  ERREUR Notion : ${e.message.slice(0, 80)}`);
    }

    console.log();
    await new Promise(r => setTimeout(r, 500));
  }

  console.log(`${'═'.repeat(55)}`);
  console.log(`  ${done}/${all.length} scripts générés`);
  console.log(`${'═'.repeat(55)}\n`);
}

main().catch(e => { console.error(e.message); process.exit(1); });
