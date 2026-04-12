#!/usr/bin/env node
/**
 * migrate-scripts.js
 * Lit toutes les entrées de Flywheel_Scripts et les copie dans Flywheel.
 * Passe en --dry pour voir ce qui sera créé sans toucher Notion.
 */

require('dotenv').config({ path: require('path').join(__dirname, '.env') });

const https = require('https');

const NOTION_TOKEN  = process.env.NOTION_TOKEN;
const DB_OLD        = process.env.NOTION_DB_FLYWHEEL_SCRIPTS; // old DB id (from .env)
const DB_NEW        = process.env.NOTION_DB_FLYWHEEL;         // unified DB id (from .env)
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

function getText(page, name) {
  const p = page.properties[name];
  if (!p) return '';
  if (p.type === 'title')     return p.title?.[0]?.plain_text || '';
  if (p.type === 'rich_text') return p.rich_text?.[0]?.plain_text || '';
  if (p.type === 'url')       return p.url || '';
  if (p.type === 'select')    return p.select?.name || '';
  if (p.type === 'date')      return p.date?.start || '';
  return '';
}

// Récupère tous les blocs enfants d'une page (le corps — script, slides, etc.)
async function getBlocks(pageId) {
  const res = await notionReq('GET', `/v1/blocks/${pageId}/children?page_size=100`, null);
  return res.results || [];
}

// Extrait le texte brut des blocs
function blocksToText(blocks) {
  return blocks
    .map(b => {
      const type = b.type;
      const rtArr = b[type]?.rich_text || [];
      const text = rtArr.map(t => t.plain_text).join('');
      return text;
    })
    .filter(Boolean)
    .join('\n');
}

// Normalise le status vers le nouveau schéma
function mapStatus(old) {
  if (!old) return 'Script ready';
  const map = {
    'Traité':   'Script ready',
    'À traiter': 'To process',
    'Script ready': 'Script ready',
    'To film':  'To film',
    'Filmed':   'Filmed',
    'Posted':   'Posted',
    'Idea':     'Idea',
  };
  return map[old] || 'Script ready';
}

// Normalise le type
function mapType(old) {
  const map = {
    'Vidéo FaceCam':  'Vidéo FaceCam',
    'Vidéo Faceless': 'Vidéo Faceless',
    'Vidéo Virale':   'Vidéo Virale',
    'Carousel':       'Carousel',
    'FaceCam':        'Vidéo FaceCam',
    'Faceless':       'Vidéo Faceless',
    'Virale':         'Vidéo Virale',
  };
  return map[old] || 'Vidéo Faceless';
}

// Normalise le thème
const THEMES_VALID = [
  'Web / App Build', 'Agent / Bot Build', 'AI Tools',
  'Finance / Trading', 'Revenue / Business', 'Productivity', 'Behind the Scenes'
];
function mapTheme(old) {
  if (!old) return 'AI Tools';
  if (THEMES_VALID.includes(old)) return old;
  // Essaie de matcher partiellement
  const match = THEMES_VALID.find(t => t.toLowerCase().includes(old.toLowerCase()) || old.toLowerCase().includes(t.split(' ')[0].toLowerCase()));
  return match || 'AI Tools';
}

// Normalise l'angle
const ANGLES_VALID = ['Résultat choc', 'Curiosité', 'Douleur', 'Transformation', 'Insider'];
function mapAngle(old) {
  if (!old) return 'Curiosité';
  if (ANGLES_VALID.includes(old)) return old;
  return 'Curiosité';
}

async function fetchAllOldEntries() {
  const entries = [];
  let cursor = null;
  do {
    const res = await notionReq('POST', `/v1/databases/${DB_OLD}/query`, {
      page_size: 100,
      ...(cursor ? { start_cursor: cursor } : {})
    });
    entries.push(...(res.results || []));
    cursor = res.next_cursor || null;
  } while (cursor);
  return entries;
}

async function main() {
  console.log(`\n${'═'.repeat(50)}`);
  console.log('  Migration Flywheel_Scripts → Flywheel');
  if (DRY) console.log('  MODE DRY RUN — rien ne sera créé dans Notion');
  console.log(`${'═'.repeat(50)}\n`);

  // 1. Lire toutes les entrées anciennes
  console.log('Lecture Flywheel_Scripts...');
  const oldEntries = await fetchAllOldEntries();
  console.log(`${oldEntries.length} entrée(s) trouvée(s)\n`);

  if (oldEntries.length === 0) {
    console.log('Rien à migrer.');
    return;
  }

  // 2. Afficher les propriétés disponibles (debug 1ère entrée)
  const sampleProps = Object.keys(oldEntries[0].properties);
  console.log('Colonnes détectées :', sampleProps.join(', '), '\n');

  let migrated = 0;
  let skipped  = 0;

  for (const entry of oldEntries) {
    // Lire toutes les colonnes disponibles
    const props = entry.properties;

    // Titre — cherche plusieurs noms possibles
    const titre = getText(entry, 'TITRE') || getText(entry, 'Titre') || getText(entry, 'Title') || getText(entry, 'Name') || 'Sans titre';
    const type  = mapType(getText(entry, 'Type'));
    const status = mapStatus(getText(entry, 'Status'));
    const theme = mapTheme(getText(entry, 'Thème') || getText(entry, 'Theme'));
    const angle = mapAngle(getText(entry, 'Angle'));
    const hookFr = getText(entry, 'Hook FR') || getText(entry, 'Hook') || getText(entry, 'Hook_FR') || '';
    // ancienne DB : "Description Post" = Caption
    const caption = getText(entry, 'Description Post') || getText(entry, 'Caption') || '';
    const lienVideo = getText(entry, 'Lien_Video') || getText(entry, 'Lien Video') || getText(entry, 'URL') || '';
    const datePub = getText(entry, 'Date_Pub') || getText(entry, 'Date Pub') || '';
    const priorite = getText(entry, 'Priorité') || getText(entry, 'Priorite') || 'Normal';
    // ancienne DB : "Contenu dans le dossier téléchargement" → Notes
    const notes = getText(entry, 'Notes') || getText(entry, 'Contenu dans le dossier téléchargement') || '';

    console.log(`▶ "${titre.slice(0, 60)}" [${type}] → ${status}`);

    if (DRY) {
      console.log(`  Thème: ${theme} | Angle: ${angle} | Hook: ${hookFr.slice(0, 50) || '—'}`);
      migrated++;
      continue;
    }

    // 3. Récupérer le corps de la page (script/slides)
    let bodyBlocks = [];
    let bodyText = '';
    try {
      bodyBlocks = await getBlocks(entry.id);
      bodyText = blocksToText(bodyBlocks);
    } catch(e) {
      // pas de corps — ok
    }

    // 4. Créer la nouvelle entrée dans Flywheel
    const properties = {
      'TITRE':    { title:     [{ text: { content: titre.slice(0, 255) } }] },
      'Type':     { select:    { name: type } },
      'Status':   { select:    { name: status } },
      'Thème':    { select:    { name: theme } },
      'Angle':    { select:    { name: angle } },
      'Hook FR':  { rich_text: [{ text: { content: hookFr.slice(0, 2000) } }] },
      'Caption':  { rich_text: [{ text: { content: caption.slice(0, 2000) } }] },
      'Priorité': { select:    { name: ['Important', 'Urgent'].includes(priorite) ? priorite : 'Normal' } },
    };

    if (lienVideo) {
      properties['Lien_Video'] = { url: lienVideo };
    }
    if (datePub) {
      properties['Date_Pub'] = { date: { start: datePub } };
    }
    if (notes) {
      properties['Notes'] = { rich_text: [{ text: { content: notes.slice(0, 2000) } }] };
    }

    try {
      const newPage = await notionReq('POST', '/v1/pages', {
        parent: { database_id: DB_NEW },
        properties
      });

      if (newPage.object !== 'page') {
        console.log(`  ERREUR création : ${newPage.message || JSON.stringify(newPage).slice(0, 100)}`);
        skipped++;
        continue;
      }

      // 5. Copier le corps de page si existant
      if (bodyText.trim()) {
        const blocksToWrite = [];

        // Recréer les blocs depuis le texte original
        blocksToWrite.push({
          object: 'block', type: 'heading_2',
          heading_2: { rich_text: [{ text: { content: 'Script (migré)' } }] }
        });

        // Découper en paragraphes
        bodyText.split('\n').filter(l => l.trim()).forEach(line => {
          blocksToWrite.push({
            object: 'block', type: 'paragraph',
            paragraph: { rich_text: [{ text: { content: line.slice(0, 2000) } }] }
          });
        });

        try {
          await notionReq('POST', `/v1/blocks/${newPage.id}/children`, { children: blocksToWrite.slice(0, 100) });
        } catch(e) {
          // corps échoué — pas bloquant
        }
      }

      migrated++;
      console.log(`  ✅ Créé dans Flywheel`);
    } catch(e) {
      console.log(`  ERREUR : ${e.message}`);
      skipped++;
    }

    // Petite pause pour éviter le rate limit Notion
    await new Promise(r => setTimeout(r, 300));
  }

  console.log(`\n${'═'.repeat(50)}`);
  console.log(`  Migration terminée`);
  console.log(`  ✅ ${migrated} migrée(s)   ⏭  ${skipped} ignorée(s)`);
  if (DRY) console.log('  (dry run — rien n\'a été modifié dans Notion)');
  console.log(`${'═'.repeat(50)}\n`);
}

main().catch(err => {
  console.error('Erreur migration :', err.message);
  process.exit(1);
});
