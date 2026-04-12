#!/usr/bin/env node
/**
 * flywheel/setup-notion.js
 * Crée la DB Flywheel unifiée dans Notion (run une seule fois).
 * Usage : node setup-notion.js
 */

require('dotenv').config({ path: require('path').join(__dirname, '.env') });
const https = require('https');

const NOTION_TOKEN = process.env.NOTION_TOKEN;
const DB_QUEUE    = process.env.NOTION_DB_FLYWHEEL_QUEUE;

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

async function main() {
  console.log('Récupération de la DB existante...');
  const existing = await notionReq('GET', '/v1/databases/' + DB_QUEUE);

  if (!existing.parent) {
    console.error('Parent introuvable :', JSON.stringify(existing));
    process.exit(1);
  }

  const parent = existing.parent;
  console.log('Parent trouvé :', JSON.stringify(parent));

  console.log('\nCréation de la DB Flywheel unifiée...');

  const db = await notionReq('POST', '/v1/databases', {
    parent,
    title: [{ text: { content: 'Flywheel' } }],
    properties: {

      // ── Titre (required title property) ──────────────────────────────
      'Titre': { title: {} },

      // ── Input — Alex remplit ──────────────────────────────────────────
      'Type': {
        select: {
          options: [
            { name: 'Vidéo FaceCam',  color: 'blue'   },
            { name: 'Vidéo Faceless', color: 'purple' },
            { name: 'Vidéo Virale',   color: 'orange' },
            { name: 'Carousel',       color: 'green'  }
          ]
        }
      },
      'Lien_Video':    { url: {} },
      'Fichier_Local': { rich_text: {} },
      'Notes':         { rich_text: {} },
      'Projet_Visuel': { rich_text: {} },

      // ── Output — pipeline remplit ─────────────────────────────────────
      'Sujet': { rich_text: {} },

      'Thème': {
        select: {
          options: [
            { name: 'Web / App Build',    color: 'blue'   },
            { name: 'Agent / Bot Build',  color: 'purple' },
            { name: 'AI Tools',           color: 'pink'   },
            { name: 'Finance / Trading',  color: 'yellow' },
            { name: 'Revenue / Business', color: 'orange' },
            { name: 'Productivity',       color: 'green'  },
            { name: 'Behind the Scenes',  color: 'gray'   }
          ]
        }
      },

      'Angle': {
        select: {
          options: [
            { name: 'Résultat choc',  color: 'red'    },
            { name: 'Curiosité',      color: 'orange' },
            { name: 'Douleur',        color: 'brown'  },
            { name: 'Transformation', color: 'green'  },
            { name: 'Insider',        color: 'purple' }
          ]
        }
      },

      'Hook FR':  { rich_text: {} },
      'Caption':  { rich_text: {} },

      'Priorité': {
        select: {
          options: [
            { name: 'Normal',    color: 'gray'   },
            { name: 'Important', color: 'yellow' },
            { name: 'Urgent',    color: 'red'    }
          ]
        }
      },

      'Date_Pub': { date: {} },

      'Status': {
        select: {
          options: [
            { name: 'Idea',         color: 'gray'   },
            { name: 'To process',   color: 'yellow' },
            { name: 'Script ready', color: 'blue'   },
            { name: 'To film',      color: 'orange' },
            { name: 'Filmed',       color: 'purple' },
            { name: 'Posted',       color: 'green'  }
          ]
        }
      }
    }
  });

  if (db.object !== 'database') {
    console.error('\nErreur création DB :', db.message || JSON.stringify(db));
    process.exit(1);
  }

  const dbId = db.id.replace(/-/g, '');

  console.log('\n✅ DB Flywheel créée avec succès !');
  console.log(`\nAjoute cette ligne dans ton .env :\n`);
  console.log(`NOTION_DB_FLYWHEEL=${dbId}`);
  console.log(`\nLien Notion : https://notion.so/${dbId}`);
}

main().catch(err => {
  console.error('Erreur :', err.message);
  process.exit(1);
});
