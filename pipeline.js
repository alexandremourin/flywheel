#!/usr/bin/env node
/**
 * flywheel/pipeline.js
 * Pipeline unifiée — 1 seule DB Notion.
 * Lit les entrées "To process", génère le contenu, patch la même ligne.
 */

require('dotenv').config({ path: require('path').join(__dirname, '.env') });

const { execSync } = require('child_process');
const fs           = require('fs');
const path         = require('path');
const https        = require('https');
const FormData     = require('form-data');

const NOTION_TOKEN = process.env.NOTION_TOKEN;
const DB_FLYWHEEL  = process.env.NOTION_DB_FLYWHEEL;
const OPENAI_KEY   = process.env.OPENAI_API_KEY;
const ANTHROPIC_KEY= process.env.ANTHROPIC_API_KEY;
const AUDIO_DIR    = '/Users/alexandremourin/flywheel/audio';
const POSTS_DIR    = '/Users/alexandremourin/flywheel/posts';
const DA_PATH      = '/Users/alexandremourin/flywheel/design-assistant.md';
const YTDLP        = '/opt/homebrew/bin/yt-dlp';
const FFMPEG       = '/opt/homebrew/bin/ffmpeg';

// ─── Design Assistant ─────────────────────────────────────────────────────────

function loadDA() {
  if (fs.existsSync(DA_PATH)) return fs.readFileSync(DA_PATH, 'utf8');
  return '';
}

// ─── Notion helpers ───────────────────────────────────────────────────────────

function notionReq(method, notionPath, body) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;
    const req = https.request({
      hostname: 'api.notion.com', path: notionPath, method,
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

function getProp(page, name) {
  const p = page.properties[name];
  if (!p) return '';
  if (p.type === 'url')       return p.url || '';
  if (p.type === 'rich_text') return p.rich_text?.[0]?.plain_text || '';
  if (p.type === 'title')     return p.title?.[0]?.plain_text || '';
  if (p.type === 'select')    return p.select?.name || '';
  if (p.type === 'files')     return p.files?.[0]?.name || '';
  return '';
}

// ─── Claude API ───────────────────────────────────────────────────────────────

function claudeReq(system, userContent, maxTokens = 2000) {
  const messages = [{ role: 'user', content: userContent }];
  const body = JSON.stringify({
    model: 'claude-sonnet-4-6',
    max_tokens: maxTokens,
    system,
    messages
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
          if (d.error) reject(new Error(d.error.message));
          else resolve(d.content?.[0]?.text || '');
        } catch(e) { reject(e); }
      });
    });
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

function parseJSON(text) {
  const cleaned = text.trim().replace(/^```(?:json)?\n?/, '').replace(/\n?```$/, '');
  return JSON.parse(cleaned);
}

// ─── Scheduling ───────────────────────────────────────────────────────────────

async function buildSchedule() {
  const schedule = {}; // date → { count, carouselCount }
  let cursor = null;

  do {
    const res = await notionReq('POST', '/v1/databases/' + DB_FLYWHEEL + '/query', {
      filter: { property: 'Date_Pub', date: { is_not_empty: true } },
      page_size: 100,
      ...(cursor ? { start_cursor: cursor } : {})
    });
    for (const page of res.results || []) {
      const dateStr  = page.properties['Date_Pub']?.date?.start;
      const pageType = page.properties['Type']?.select?.name;
      if (!dateStr) continue;
      if (!schedule[dateStr]) schedule[dateStr] = { count: 0, carouselCount: 0 };
      schedule[dateStr].count++;
      if (pageType === 'Carousel') schedule[dateStr].carouselCount++;
    }
    cursor = res.next_cursor || null;
  } while (cursor);

  return schedule;
}

function localDateStr(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function getNextPublishDate(schedule, type) {
  // Règles : max 3 posts/jour, max 2 carousels/jour
  const start = new Date();
  start.setHours(0, 0, 0, 0);

  for (let i = 0; i < 90; i++) {
    const dateStr = localDateStr(start);
    const slot    = schedule[dateStr] || { count: 0, carouselCount: 0 };

    const totalOk    = slot.count < 3;
    const carouselOk = type !== 'Carousel' || slot.carouselCount < 2;

    if (totalOk && carouselOk) {
      if (!schedule[dateStr]) schedule[dateStr] = { count: 0, carouselCount: 0 };
      schedule[dateStr].count++;
      if (type === 'Carousel') schedule[dateStr].carouselCount++;
      return dateStr;
    }
    start.setDate(start.getDate() + 1);
  }

  return localDateStr(start);
}

// ─── Audio download + Whisper ─────────────────────────────────────────────────

function downloadAudio(url) {
  const ts  = Date.now();
  const out = path.join(AUDIO_DIR, `audio_${ts}.mp3`);
  try {
    execSync(`${YTDLP} --cookies-from-browser chrome --ffmpeg-location ${FFMPEG} -x --audio-format mp3 --audio-quality 0 -o "${out}" "${url}" 2>&1`, { timeout: 60000 });
  } catch {
    execSync(`${YTDLP} --ffmpeg-location ${FFMPEG} -x --audio-format mp3 --audio-quality 0 -o "${out}" "${url}" 2>&1`, { timeout: 60000 });
  }
  if (fs.existsSync(out)) return out;
  const found = fs.readdirSync(AUDIO_DIR).find(f => f.includes(`audio_${ts}`));
  if (!found) throw new Error('Audio introuvable après téléchargement');
  return path.join(AUDIO_DIR, found);
}

function transcribe(audioPath) {
  return new Promise((resolve, reject) => {
    const form = new FormData();
    form.append('file', fs.createReadStream(audioPath), path.basename(audioPath));
    form.append('model', 'whisper-1');
    form.append('language', 'en');
    const req = https.request({
      hostname: 'api.openai.com',
      path: '/v1/audio/transcriptions',
      method: 'POST',
      headers: { 'Authorization': `Bearer ${OPENAI_KEY}`, ...form.getHeaders() }
    }, res => {
      let data = '';
      res.on('data', c => data += c);
      res.on('end', () => {
        const parsed = JSON.parse(data);
        if (parsed.error) reject(new Error(parsed.error.message));
        else resolve(parsed.text || '');
      });
    });
    req.on('error', reject);
    form.pipe(req);
  });
}

// ─── VIDEO adaptation ─────────────────────────────────────────────────────────

async function adaptVideo(transcript, notes) {
  const system = `Tu es un expert en contenu viral Instagram pour entrepreneurs français.
Tu transformes des transcripts US en scripts filmables FR optimisés pour la viralité.

AUDIENCE : entrepreneurs français (0-50k€/mois), veulent scaler avec l'IA, sans équipe.
STYLE : cash, direct, énergique. Phrases courtes (max 15 mots). Français oral.
JAMAIS : "Salut tout le monde", intro molle, promesses vides, jargon corporate.

HOOKS :
- Résultat choc : "J'ai [résultat] en [temps] avec l'IA"
- Curiosité : "Personne te dit ça sur [sujet]"
- Douleur : "Tu perds [temps/argent] chaque semaine à cause de ça"
- Transformation : "Avant : [galère]. Après IA : [résultat]"
- Insider : "La méthode que les [experts] ne veulent pas que tu saches"

FORMAT SCRIPT :
[HOOK — 3s] Phrase choc. Arrête le scroll.
[CONTEXTE — 5s] Une phrase : pourquoi c'est important.
[CORPS — 25s] 3-4 points concrets. Une idée par ligne. Filmable.
[RÉSULTAT — 5s] Ce que ça change.
[CTA — 7s] "Lien en bio" ou "Abonne-toi"

THÈMES : Web / App Build, Agent / Bot Build, AI Tools, Finance / Trading, Revenue / Business, Productivity, Behind the Scenes

Réponds UNIQUEMENT avec un JSON valide, sans markdown, sans commentaire.`;

  const prompt = `Transcript vidéo US à adapter :
${notes ? `\nContexte : ${notes}\n` : ''}
${transcript}

JSON attendu :
{
  "titre": "titre court en français (max 60 chars)",
  "sujet": "tag court 2-4 mots — ex: polymarket bot, skills claude, website builder",
  "theme": "un des 7 thèmes disponibles",
  "angle": "Résultat choc | Curiosité | Douleur | Transformation | Insider",
  "hook_fr": "première phrase max 12 mots, prête face caméra",
  "script_fr": "script complet avec timing entre crochets, une ligne par bloc — analyser la vidéo source en profondeur pour adapter le contenu réel",
  "visuels": "ce qu'il faut montrer à l'écran, une ligne par élément",
  "tournage": "2-3 lignes : ce qu'il faut préparer avant de filmer",
  "caption": "2-3 phrases MAX. Accroche forte + 'DM moi [MOT-CLÉ] pour recevoir [la ressource/la liste/le lien]' + 2-3 hashtags. Pas de bullet points. Ex: 'J'ai trouvé un outil qui [résultat]. DM moi OUTIL pour recevoir le lien direct. #IA #entrepreneur'",
  "priorite": "Importante | Normale"
}`;

  const text = await claudeReq(system, prompt, 2500);
  return parseJSON(text);
}

// ─── VIDÉO depuis image de référence (screencast muet) ───────────────────────
// Utilisé quand Fichier_Path pointe vers une image .jpg/.png et que le type est vidéo

async function adaptVideoFromImage(imagePath, notes, da) {
  const { mediaType, data } = imageToBase64(imagePath);

  const content = [
    {
      type: 'text',
      text: `Tu analyses un screenshot d'une vidéo Instagram muette (screencast, pas de voix).
Alex va l'éditer lui-même — tu lui donnes les éléments visuels détaillés + caption Instagram.
${notes ? `\nContexte : ${notes}` : ''}
${da ? `\nDESIGN ASSISTANT D'ALEX :\n${da}` : ''}

AUDIENCE : entrepreneurs français (0-50k€/mois). Veulent scaler avec l'IA.
STYLE caption : 2-3 phrases MAX, accroche forte + DM moi [MOT-CLÉ] pour recevoir [...] + 2-3 hashtags.
THÈMES : Web / App Build, Agent / Bot Build, AI Tools, Finance / Trading, Revenue / Business, Productivity, Behind the Scenes

Réponds UNIQUEMENT avec un JSON valide, sans markdown.`
    },
    {
      type: 'image',
      source: { type: 'base64', media_type: mediaType, data }
    },
    {
      type: 'text',
      text: `JSON attendu :
{
  "titre": "titre descriptif court en français (max 60 chars)",
  "theme": "un des 7 thèmes",
  "angle": "Résultat choc | Curiosité | Douleur | Transformation | Insider",
  "hook_fr": "première phrase accroche max 12 mots — reprends le texte principal visible sur l'image",
  "visuels": "LISTE EXACTE des éléments textuels visibles sur la vidéo/image — extrait tous les textes, chiffres, noms d'outils, prix, logos que tu vois. Format : 'Outil = Prix/valeur' ou 'Texte exact visible'. Une ligne par élément. C'est ce qu'Alex doit reproduire à l'écran pendant le montage.",
  "montage": "brief de montage : ordre d'apparition des éléments, timing (ex: 0-2s : hook, 2-5s : outil 1...), style de transitions recommandé, polices/couleurs si visibles",
  "caption": "2-3 phrases MAX. Accroche + DM moi [MOT-CLÉ] + 2-3 hashtags.",
  "priorite": "Importante | Normale"
}`
    }
  ];

  const text = await claudeReq(
    'Tu analyses des screenshots de vidéos Instagram pour créer des briefs de montage.',
    content,
    2000
  );
  return parseJSON(text);
}

// ─── CAROUSEL adaptation ──────────────────────────────────────────────────────

function imageToBase64(filePath) {
  const ext       = path.extname(filePath).toLowerCase().replace('.', '');
  const mediaType = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : `image/${ext}`;
  const data      = fs.readFileSync(filePath).toString('base64');
  return { mediaType, data };
}

function downloadCarouselImages(url) {
  const ts          = Date.now();
  const outTemplate = path.join(AUDIO_DIR, `carousel_${ts}_%(autonumber)s.%(ext)s`);
  try {
    execSync(`${YTDLP} --cookies-from-browser chrome -o "${outTemplate}" "${url}" 2>&1`, { timeout: 60000 });
  } catch {
    execSync(`${YTDLP} -o "${outTemplate}" "${url}" 2>&1`, { timeout: 60000 });
  }
  return fs.readdirSync(AUDIO_DIR)
    .filter(f => f.startsWith(`carousel_${ts}_`))
    .sort()
    .map(f => path.join(AUDIO_DIR, f));
}

async function adaptCarousel(imagePaths, localPaths, notes, da) {
  const content = [];

  content.push({
    type: 'text',
    text: `Tu adaptes un carousel Instagram source pour Alex.
${notes ? `\nContexte : ${notes}\n` : ''}
${da ? `\nDESIGN ASSISTANT D'ALEX :\n${da}\n` : ''}
THÈMES : Web / App Build, Agent / Bot Build, AI Tools, Finance / Trading, Revenue / Business, Productivity, Behind the Scenes
Réponds UNIQUEMENT avec un JSON valide, sans markdown, sans commentaire.`
  });

  [...imagePaths.slice(0, 5), ...localPaths.slice(0, 5)].forEach(imgPath => {
    const p = imgPath.trim ? imgPath.trim() : imgPath;
    if (fs.existsSync(p)) {
      try {
        const { mediaType, data } = imageToBase64(p);
        content.push({ type: 'image', source: { type: 'base64', media_type: mediaType, data } });
      } catch { /* skip */ }
    }
  });

  content.push({
    type: 'text',
    text: `JSON attendu :
{
  "titre": "titre descriptif du carousel en français",
  "sujet": "tag court 2-4 mots",
  "theme": "un des 7 thèmes disponibles",
  "angle": "Résultat choc | Curiosité | Douleur | Transformation | Insider",
  "hook_fr": "texte slide 1 — hook fort",
  "slides": "Slide 1 | Texte exact | Direction visuelle\\nSlide 2 | ...",
  "visuels": "éléments visuels clés à reproduire",
  "caption": "2-3 phrases MAX. Accroche forte + 'DM moi [MOT-CLÉ] pour recevoir [la ressource/la liste/le lien]' + 2-3 hashtags. Pas de bullet points.",
  "priorite": "Importante | Normale"
}`
  });

  const text = await claudeReq('Tu adaptes des carousels Instagram en contenu FR selon un guide de style.', content, 2000);
  return parseJSON(text);
}

// ─── Post folder ─────────────────────────────────────────────────────────────

function writePostMeta(num, data, type, url) {
  const dir = path.join(POSTS_DIR, String(num));
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

  const meta = {
    num,
    type,
    theme:    data.theme   || '',
    angle:    data.angle   || '',
    hook_fr:  data.hook_fr || '',
    caption:  data.caption || '',
    priorite: data.priorite || 'Normale',
    date_pub: data.date_pub || '',
    source:   url || '',
    // Pour carousel : dépose tes slides ici sous slide_1.png, slide_2.png...
    // Pour vidéo    : dépose ton fichier sous video.mp4
    fichier_attendu: type === 'Carousel' ? 'slide_1.png, slide_2.png...' : 'video.mp4'
  };

  if (data.script_fr || data.slides) {
    meta.script = data.slides || data.script_fr;
  }

  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify(meta, null, 2), 'utf8');
  return dir;
}

// ─── Notion update (PATCH page + append blocks) ───────────────────────────────

async function updateEntry(entryId, data, type, url, projetVisuel, num, existingNum, existingDate) {
  const {
    titre, theme, angle,
    hook_fr, visuels, script_fr, slides,
    tournage, caption, priorite, date_pub
  } = data;

  const isCarousel = type === 'Carousel';

  // Titre : [Carousel] + hook court comme titre descriptif
  const hook_short = (hook_fr || titre || 'Sans titre').replace(/["""]/g, '').trim();
  const titreLabel = isCarousel
    ? `[Carousel] ${hook_short.slice(0, 240)}`
    : hook_short.slice(0, 255);

  // Preserve le Post number et la Date_Pub si déjà définis
  const finalNum  = existingNum  || num;
  const finalDate = existingDate || date_pub;

  // 1. Patch propriétés
  const patchRes = await notionReq('PATCH', '/v1/pages/' + entryId, {
    properties: {
      'Post number': { number: finalNum },
      'TITRE':       { title:  [{ text: { content: titreLabel } }] },
      'Thème':       { select: { name: theme    || 'AI Tools'  } },
      'Angle':       { select: { name: angle    || 'Curiosité' } },
      'Hook FR':     { rich_text: [{ text: { content: (hook_fr || '').slice(0, 2000) } }] },
      'Caption':     { rich_text: [{ text: { content: (caption || '').slice(0, 2000) } }] },
      'Script':      { rich_text: [{ text: { content: (script_fr || slides || '').slice(0, 2000) } }] },
      'Priorité':    { select: { name: priorite === 'Importante' ? 'Important' : 'Normal' } },
      'Date_Pub':    { date:   { start: finalDate } },
      'Status':      { select: { name: 'Script ready' } },
      ...(projetVisuel ? { 'Projet_Visuel': { rich_text: [{ text: { content: projetVisuel.slice(0, 2000) } }] } } : {})
    }
  });

  if (patchRes.object !== 'page') {
    throw new Error('PATCH page failed: ' + (patchRes.message || JSON.stringify(patchRes)));
  }

  // 2. Append blocs dans le corps de la page
  const blocks = [];

  const calloutText = [
    url ? `Source : ${url}` : 'Fichier local',
    angle ? `Angle : ${angle}` : ''
  ].filter(Boolean).join('  ·  ');

  blocks.push(
    { object: 'block', type: 'callout', callout: {
      rich_text: [{ text: { content: calloutText } }],
      icon: { type: 'emoji', emoji: isCarousel ? '🖼️' : '🎬' }
    }},
    { object: 'block', type: 'divider', divider: {} }
  );

  if (isCarousel && slides) {
    blocks.push({ object: 'block', type: 'heading_2', heading_2: { rich_text: [{ text: { content: 'Slides' } }] } });
    slides.split('\n').filter(l => l.trim()).forEach(line => {
      blocks.push({ object: 'block', type: 'quote', quote: { rich_text: [{ text: { content: line } }] } });
    });
  } else if (script_fr) {
    blocks.push({ object: 'block', type: 'heading_2', heading_2: { rich_text: [{ text: { content: 'Script' } }] } });
    script_fr.split('\n').filter(l => l.trim()).forEach(line => {
      blocks.push({ object: 'block', type: 'quote', quote: {
        rich_text: [{ text: { content: line.replace(/^[""]|[""]$/g, '') } }]
      }});
    });
  }

  if (visuels) {
    blocks.push(
      { object: 'block', type: 'divider', divider: {} },
      { object: 'block', type: 'heading_2', heading_2: { rich_text: [{ text: { content: 'Visuels' } }] } },
      ...visuels.split('\n').filter(l => l.trim()).map(line => ({
        object: 'block', type: 'bulleted_list_item',
        bulleted_list_item: { rich_text: [{ text: { content: line } }] }
      }))
    );
  }

  if (tournage) {
    // Label adapté : "Brief de montage" si c'est une vidéo muette avec image de référence
    const tournageLabel = tournage.includes('montage') || tournage.includes('transition')
      ? 'Brief de montage'
      : 'Brief de tournage';
    blocks.push(
      { object: 'block', type: 'heading_2', heading_2: { rich_text: [{ text: { content: tournageLabel } }] } },
      { object: 'block', type: 'paragraph', paragraph: { rich_text: [{ text: { content: tournage } }] } }
    );
  }

  if (projetVisuel) {
    blocks.push(
      { object: 'block', type: 'divider', divider: {} },
      { object: 'block', type: 'heading_2', heading_2: { rich_text: [{ text: { content: 'Projet visuel' } }] } },
      { object: 'block', type: 'paragraph', paragraph: { rich_text: [{ text: { content: projetVisuel } }] } }
    );
  }

  await notionReq('PATCH', '/v1/blocks/' + entryId + '/children', { children: blocks });
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  if (!DB_FLYWHEEL) {
    console.error('NOTION_DB_FLYWHEEL manquant dans .env — lance d\'abord : node setup-notion.js');
    process.exit(1);
  }

  console.log('Lecture Flywheel...');
  const da = loadDA();
  if (da) console.log('Design Assistant chargé.');

  const [queueRes, scheduleData] = await Promise.all([
    notionReq('POST', '/v1/databases/' + DB_FLYWHEEL + '/query', {
      filter: { property: 'Status', select: { equals: 'To process' } }
    }),
    buildSchedule()
  ]);

  const entries = queueRes.results || [];
  if (entries.length === 0) {
    console.log('Aucune entrée "To process" dans Flywheel.');
    return;
  }

  // Compter les posts déjà traités pour numérotation
  const totalRes = await notionReq('POST', '/v1/databases/' + DB_FLYWHEEL + '/query', {
    filter: {
      property: 'Status',
      select: { does_not_equal: 'Idea' }
    },
    page_size: 1
  });
  // Approximation : on compte via pagination
  let processedTotal = 0;
  let cur = null;
  do {
    const r = await notionReq('POST', '/v1/databases/' + DB_FLYWHEEL + '/query', {
      filter: { or: [
        { property: 'Status', select: { equals: 'Script ready' } },
        { property: 'Status', select: { equals: 'To film'      } },
        { property: 'Status', select: { equals: 'Filmed'       } },
        { property: 'Status', select: { equals: 'Posted'       } },
      ]},
      page_size: 100,
      ...(cur ? { start_cursor: cur } : {})
    });
    processedTotal += r.results?.length || 0;
    cur = r.next_cursor || null;
  } while (cur);

  console.log(`${entries.length} entrée(s) à traiter. Numérotation à partir de #${processedTotal + 1}.\n`);

  let done = 0;

  for (const entry of entries) {
    const url              = getProp(entry, 'Lien_Video');
    const fichierRaw       = getProp(entry, 'Fichier_Path') || getProp(entry, 'Fichier_Local');
    // Si c'est un nom de fichier simple (pas un chemin absolu), cherche dans posts/{num}/ puis inbox/
    let fichierLocal = fichierRaw;
    if (fichierRaw && !fichierRaw.startsWith('/')) {
      const inPosts = path.join(POSTS_DIR, String(processedTotal + done + 1), fichierRaw);
      const inInbox = path.join(__dirname, 'inbox', fichierRaw);
      if      (fs.existsSync(inPosts)) fichierLocal = inPosts;
      else if (fs.existsSync(inInbox)) fichierLocal = inInbox;
    }
    const notes        = getProp(entry, 'Notes');
    const projetVisuel = getProp(entry, 'Projet_Visuel');
    const type         = getProp(entry, 'Type') || 'Vidéo Faceless';
    // Préserver Post number et Date_Pub si déjà assignés
    const existingNum  = entry.properties['Post number']?.number || null;
    const existingDate = entry.properties['Date_Pub']?.date?.start || null;
    const source       = url || fichierLocal || '(sans source)';
    const num          = processedTotal + done + 1;

    console.log(`▶ [${type}] ${source}`);

    const datePub = getNextPublishDate(scheduleData, type);
    let result    = null;

    // ── CAROUSEL ──────────────────────────────────────────────────────────────
    if (type === 'Carousel') {
      let imagePaths = [];
      const localPaths = fichierLocal
        ? fichierLocal.split(',').map(p => p.trim()).filter(Boolean)
        : [];

      if (localPaths.length === 0 && url) {
        console.log('  Téléchargement images...');
        try {
          imagePaths = downloadCarouselImages(url);
          console.log(`  ${imagePaths.length} image(s)`);
        } catch(e) {
          console.log('  Téléchargement échoué :', e.message.slice(0, 80));
        }
      }

      if (imagePaths.length === 0 && localPaths.length === 0) {
        console.log('  Pas d\'images — ignoré');
        continue;
      }

      console.log('  Vision + adaptation...');
      try {
        result = await adaptCarousel(imagePaths, localPaths, notes, da);
        result.script_fr = result.slides;
        console.log(`  ${result.slides?.split('\n').filter(l => l.trim()).length || 0} slides`);
      } catch(e) {
        console.log('  Erreur Vision :', e.message.slice(0, 80));
        continue;
      }
      imagePaths.forEach(p => { try { fs.unlinkSync(p); } catch {} });
    }

    // ── VIDÉO VIRALE — télécharge audio + transcrit comme les autres ────────────
    else if (type === 'Vidéo Virale') {
      let transcript = '';
      try {
        if (url) {
          console.log('  Téléchargement audio (virale)...');
          const audioPath = downloadAudio(url);
          console.log('  Transcription Whisper...');
          transcript = await transcribe(audioPath);
          console.log(`  ${transcript.split(' ').length} mots`);
          try { fs.unlinkSync(audioPath); } catch {}
        }
      } catch(e) {
        console.log('  Audio virale :', e.message.slice(0, 80));
      }

      if (transcript) {
        console.log('  Adaptation Claude (virale)...');
        try {
          result = await adaptVideo(transcript, notes);
          result.tournage = 'Utiliser la vidéo source telle quelle — pas de tournage nécessaire.\n' + (result.tournage || '');
        } catch(e) {
          console.log('  Erreur Claude :', e.message.slice(0, 80));
        }
      }

      if (!result) {
        // Fallback si pas d'audio
        result = {
          titre:     (notes || url || 'Vidéo virale').slice(0, 60),
          theme:     'AI Tools',
          angle:     'Résultat choc',
          hook_fr:   notes || '',
          script_fr: notes ? `Vidéo source à utiliser telle quelle.\n\nContexte : ${notes}` : 'Vidéo source à utiliser telle quelle.',
          visuels:   '',
          tournage:  'Récupérer la vidéo source. Pas d\'adaptation nécessaire.',
          caption:   '',
          priorite:  'Normale'
        };
      }
    }

    // ── VIDÉO depuis image de référence (screen muet) ────────────────────────
    else if (fichierLocal && /\.(jpg|jpeg|png|webp)$/i.test(fichierLocal) && fs.existsSync(fichierLocal)) {
      console.log('  Image de référence détectée — mode Vision...');
      try {
        const raw = await adaptVideoFromImage(fichierLocal, notes, da);
        result = {
          ...raw,
          script_fr: raw.montage || raw.visuels || '',
          tournage:  raw.montage || ''
        };
        console.log(`  Hook : ${result.hook_fr || '?'}`);
      } catch(e) {
        console.log('  Erreur Vision :', e.message.slice(0, 80));
        continue;
      }
    }

    // ── VIDÉO FACELESS / FACECAM ──────────────────────────────────────────────
    else {
      let transcript = '';
      let audioPath  = null;

      try {
        if (fichierLocal && fs.existsSync(fichierLocal)) {
          audioPath = fichierLocal;
        } else if (url) {
          console.log('  Téléchargement audio...');
          audioPath = downloadAudio(url);
        }

        if (audioPath) {
          console.log('  Transcription Whisper...');
          transcript = await transcribe(audioPath);
          console.log(`  ${transcript.split(' ').length} mots`);
          fs.writeFileSync(audioPath.replace(/\.[^.]+$/, '.txt'), transcript);
          if (audioPath !== fichierLocal && /\.(mp3|m4a)$/.test(audioPath)) {
            fs.unlinkSync(audioPath);
          }
        } else {
          transcript = notes || '';
        }
      } catch(e) {
        console.log('  Audio :', e.message.slice(0, 80));
        transcript = notes || '';
      }

      if (!transcript) {
        console.log('  Transcript vide — ignoré');
        continue;
      }

      console.log('  Adaptation Claude...');
      try {
        result = await adaptVideo(transcript, notes);
      } catch(e) {
        console.log('  Erreur Claude :', e.message.slice(0, 80));
        continue;
      }
      console.log(`  Angle : ${result.angle || '?'}`);
    }

    // ── PATCH Notion ──────────────────────────────────────────────────────────
    result.date_pub = datePub;

    // Effacer anciens blocs seulement maintenant qu'on a un résultat valide
    try {
      const oldBlocks = await notionReq('GET', `/v1/blocks/${entry.id}/children?page_size=100`, null);
      for (const b of oldBlocks.results || []) {
        try { await notionReq('DELETE', `/v1/blocks/${b.id}`, null); } catch {}
        await new Promise(r => setTimeout(r, 80));
      }
    } catch {}

    try {
      await updateEntry(entry.id, result, type, url || null, projetVisuel, num, existingNum, existingDate);
    } catch(e) {
      console.log('  Erreur Notion :', e.message.slice(0, 120));
      continue;
    }

    const postDir = writePostMeta(num, result, type, url);

    done++;
    console.log(`\n✅ #${num}`);
    console.log(`   Type    → ${type}`);
    console.log(`   Thème   → ${result.theme || '—'}`);
    console.log(`   Hook    → ${result.hook_fr || '—'}`);
    console.log(`   Date    → ${datePub}`);
    console.log(`   Dossier → ${postDir}`);
    console.log();
  }

  console.log('═'.repeat(47));
  console.log('  /flywheel:go — Pipeline terminée');
  console.log(`  ${done}/${entries.length} entrée(s) traitée(s)`);
  console.log('  → Ouvre Notion → Flywheel');
  console.log('═'.repeat(47));
}

main().catch(err => {
  console.error('Erreur pipeline :', err.message);
  process.exit(1);
});
