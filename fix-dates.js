#!/usr/bin/env node
/**
 * fix-dates.js
 * Corrige les dates assignées en avril 12 (bug timezone) et
 * remet en "To process" les carousels qui n'ont pas pu être traités.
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
  if (p.type === 'date')   return p.date?.start || '';
  return '';
}

function localDateStr(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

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
      if (!schedule[dateStr]) schedule[dateStr] = { count: 0, carouselCount: 0 };
      schedule[dateStr].count++;
      if (pageType === 'Carousel') schedule[dateStr].carouselCount++;
    }
    cursor = res.next_cursor || null;
  } while (cursor);
  return schedule;
}

function getNextDate(schedule, type) {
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

async function main() {
  console.log('\nFix dates + carousels bloqués\n');

  // 1. Entrées avec date 2026-04-12 (bug timezone) → recalculer
  const badDateRes = await notionReq('POST', `/v1/databases/${DB_FLYWHEEL}/query`, {
    filter: { property: 'Date_Pub', date: { equals: '2026-04-12' } },
    page_size: 100
  });

  // 2. Carousels en "To process" encore (pas traités car pas d'images)
  const stuckRes = await notionReq('POST', `/v1/databases/${DB_FLYWHEEL}/query`, {
    filter: { and: [
      { property: 'Status', select: { equals: 'To process' } },
      { property: 'Type',   select: { equals: 'Carousel'   } }
    ]},
    page_size: 100
  });

  const toFix = [...(badDateRes.results || []), ...(stuckRes.results || [])];
  // Déduplique
  const seen = new Set();
  const unique = toFix.filter(e => { if (seen.has(e.id)) return false; seen.add(e.id); return true; });

  console.log(`${badDateRes.results?.length || 0} dates à corriger`);
  console.log(`${stuckRes.results?.length || 0} carousels bloqués\n`);

  // Rebuild schedule SANS les entrées bugguées
  const schedule = await buildSchedule();
  // Retirer les dates April 12 du schedule
  delete schedule['2026-04-12'];

  for (const entry of unique) {
    const titre  = get(entry, 'TITRE');
    const type   = get(entry, 'Type') || 'Vidéo Virale';
    const status = get(entry, 'Status');
    const isStuck = status === 'To process';

    if (isStuck) {
      // Carousel bloqué : garder To process, assigner juste une date
      const newDate = getNextDate(schedule, type);
      await notionReq('PATCH', `/v1/pages/${entry.id}`, {
        properties: { 'Date_Pub': { date: { start: newDate } } }
      });
      console.log(`📅 Carousel "${titre}" → ${newDate} (attente images manuelles)`);
    } else {
      // Date bugguée → recalculer
      const newDate = getNextDate(schedule, type);
      await notionReq('PATCH', `/v1/pages/${entry.id}`, {
        properties: { 'Date_Pub': { date: { start: newDate } } }
      });
      console.log(`🔧 Post "${titre}" → date corrigée : ${newDate}`);
    }
    await new Promise(r => setTimeout(r, 300));
  }

  console.log('\nTerminé.');
}

main().catch(e => { console.error(e.message); process.exit(1); });
