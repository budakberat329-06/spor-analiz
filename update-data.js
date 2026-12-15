#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');

const DATA_PATH = path.join(__dirname, 'data.json');
const ESPN_BASE = 'https://site.api.espn.com/apis/site/v2/sports';
const ESPN_V2_STANDINGS = 'https://site.api.espn.com/apis/v2/sports';

const FOOTBALL_LEAGUES = [
  { slug: 'tur.1', label: 'Süper Lig', prefix: 'tr' },
  { slug: 'uefa.champions', label: 'Şampiyonlar Ligi', prefix: 'ucl' },
  { slug: 'uefa.europa', label: 'UEFA Avrupa Ligi', prefix: 'uel' },
  { slug: 'uefa.europa.conf', label: 'UEFA Konferans Ligi', prefix: 'uecl' },
  { slug: 'eng.1', label: 'Premier Lig', prefix: 'epl' },
  { slug: 'esp.1', label: 'La Liga', prefix: 'laliga' },
  { slug: 'ger.1', label: 'Bundesliga', prefix: 'buli' },
  { slug: 'ita.1', label: 'Serie A', prefix: 'seriea' },
  { slug: 'fra.1', label: 'Ligue 1', prefix: 'ligue1' }
];

const TEAM_NAME_MAP = {
  'Amed SFK': 'Amed SK',
  'Besiktas': 'Beşiktaş',
  'Fenerbahce': 'Fenerbahçe',
  'Istanbul Basaksehir': 'Başakşehir',
  'Kasimpasa': 'Kasımpaşa',
  'Caykur Rizespor': 'Çaykur Rizespor',
  'Goztepe': 'Göztepe',
  'Genclerbirligi': 'Gençlerbirliği',
  'Erzurum BB': 'Erzurumspor FK',
  'Eyupspor': 'Eyüpspor',
  'Malaga': 'Málaga',
  'Atletico Madrid': 'Atlético Madrid',
  'Alaves': 'Alavés',
  'Leganes': 'Leganés',
  'Saint-Etienne': 'Saint-Étienne',
  'FC Koln': '1. FC Köln',
  'Bayern Munich': 'Bayern Münih',
  'Bayer Leverkusen': 'Bayer Leverkusen',
  'Borussia Monchengladbach': 'Borussia Mönchengladbach',
  'Paris Saint-Germain': 'PSG',
  'Olympique Lyonnais': 'Lyon',
  'Olympique Marseille': 'Marsilya',
  'AS Monaco': 'Monaco',
  'Internazionale': 'Inter',
  'AC Milan': 'Milan',
  'AS Roma': 'Roma',
  'SSC Napoli': 'Napoli',
  'Sporting CP': 'Sporting',
  'FC Porto': 'Porto',
  'Dortmund': 'Borussia Dortmund'
};

function normName(name) {
  if (!name) return '';
  return TEAM_NAME_MAP[name] || name;
}

function normKey(s) {
  return String(s || '')
    .toLocaleLowerCase('tr-TR')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function sameTeam(a, b) {
  const na = normKey(normName(a));
  const nb = normKey(normName(b));
  if (!na || !nb) return false;
  if (na === nb) return true;
  if (na.length >= 5 && nb.length >= 5 && (na.includes(nb) || nb.includes(na))) return true;
  return false;
}

function toIstanbulISO(isoStr) {
  const dt = new Date(isoStr);
  if (Number.isNaN(dt.getTime())) return isoStr;
  const tr = new Date(dt.getTime() + 3 * 3600 * 1000);
  const pad = (n) => String(n).padStart(2, '0');
  return `${tr.getUTCFullYear()}-${pad(tr.getUTCMonth() + 1)}-${pad(tr.getUTCDate())}T${pad(tr.getUTCHours())}:${pad(tr.getUTCMinutes())}:00+03:00`;
}

function yyyymmddOffset(days) {
  const dt = new Date(Date.now() + 3 * 3600 * 1000 + days * 86400 * 1000);
  const pad = (n) => String(n).padStart(2, '0');
  return `${dt.getUTCFullYear()}${pad(dt.getUTCMonth() + 1)}${pad(dt.getUTCDate())}`;
}

let successfulFetches = 0;

async function fetchJson(url) {
  const res = await fetch(url, {
    headers: { 'User-Agent': 'SporAnaliz-Sync/1.0', Accept: 'application/json' },
    signal: AbortSignal.timeout(12000)
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} (${url})`);
  successfulFetches++;
  return res.json();
}

async function sendNtfyNotification({ title, message, tags = 'soccer', priority = 'default' }) {
  const topic = (process.env.NTFY_TOPIC || '').trim();
  if (!topic) {
    console.log('NTFY_TOPIC tanımlı değil, bildirim atlandı.');
    return false;
  }
  try {
    const res = await fetch(`https://ntfy.sh/${encodeURIComponent(topic)}`, {
      method: 'POST',
      headers: {
        'Title': title,
        'Priority': priority,
        'Tags': tags,
        'Content-Type': 'text/plain; charset=utf-8'
      },
      body: message,
      signal: AbortSignal.timeout(10000)
    });
    if (!res.ok) {
      console.error(`ntfy bildirim hatası: HTTP ${res.status}`);
      return false;
    }
    console.log(`ntfy bildirimi gönderildi -> ${title}`);
    return true;
  } catch (err) {
    console.error('ntfy bağlantı hatası:', err.message);
    return false;
  }
}

async function fetchScoreboardRange(sportPath, dayOffsets) {
  const seen = new Map();
  const results = await Promise.allSettled(
    dayOffsets.map((d) => fetchJson(`${ESPN_BASE}/${sportPath}/scoreboard?dates=${yyyymmddOffset(d)}`))
  );
  for (const r of results) {
    if (r.status === 'fulfilled' && Array.isArray(r.value.events)) {
      for (const ev of r.value.events) {
        if (ev && ev.id) seen.set(ev.id, ev);
      }
    }
  }
  if (seen.size === 0) {
    try {
      const def = await fetchJson(`${ESPN_BASE}/${sportPath}/scoreboard`);
      if (Array.isArray(def.events)) {
        for (const ev of def.events) if (ev && ev.id) seen.set(ev.id, ev);
      }
    } catch (_) {}
  }
  return Array.from(seen.values());
}

function collectStandingsEntries(node, out = []) {
  if (!node) return out;
  if (node.standings && Array.isArray(node.standings.entries)) {
    out.push(...node.standings.entries);
  }
  if (Array.isArray(node.children)) {
    for (const ch of node.children) collectStandingsEntries(ch, out);
  }
  return out;
}

function getStat(entry, name) {
  if (!entry || !Array.isArray(entry.stats)) return null;
  const s = entry.stats.find((x) => x.name === name);
  return s && s.value != null ? Number(s.value) : null;
}

function parseFootballStandings(json) {
  const entries = collectStandingsEntries(json);
  const rows = [];
  const byTeam = {};
  for (const e of entries) {
    const team = normName(e.team && e.team.displayName);
    if (!team) continue;
    const gp = getStat(e, 'gamesPlayed') ?? 0;
    const w = getStat(e, 'wins') ?? 0;
    const d = getStat(e, 'ties') ?? 0;
    const l = getStat(e, 'losses') ?? 0;
    const gf = getStat(e, 'pointsFor') ?? 0;
    const ga = getStat(e, 'pointsAgainst') ?? 0;
    const av = getStat(e, 'pointDifferential') ?? (gf - ga);
    const pts = getStat(e, 'points') ?? (w * 3 + d);
    const rank = getStat(e, 'rank') ?? (rows.length + 1);
    rows.push({ team, rank, gp, w, d, l, gf, ga, av, pts });
  }
  rows.sort((a, b) => a.rank - b.rank || b.pts - a.pts || b.av - a.av);
  rows.forEach((r, idx) => {
    r.rank = idx + 1;
    byTeam[r.team] = r;
  });
  return { rows, byTeam };
}

function parseNbaStandings(json) {
  const entries = collectStandingsEntries(json);
  const byTeam = {};
  for (const e of entries) {
    const team = normName(e.team && e.team.displayName);
    if (!team) continue;
    const w = getStat(e, 'wins') ?? 0;
    const l = getStat(e, 'losses') ?? 0;
    const gp = w + l;
    const avgFor = getStat(e, 'avgPointsFor') ?? 112;
    const avgAgainst = getStat(e, 'avgPointsAgainst') ?? 112;
    const diff = getStat(e, 'differential') ?? (avgFor - avgAgainst);
    const winPct = getStat(e, 'winPercent') ?? (gp > 0 ? w / gp : 0.5);
    const streak = getStat(e, 'streak') ?? 0;
    byTeam[team] = { team, gp, w, l, winPct, avgFor, avgAgainst, diff, streak };
  }
  return byTeam;
}

function americanToProb(ml) {
  const n = Number(ml);
  if (!Number.isFinite(n) || n === 0) return null;
  return n > 0 ? 100 / (n + 100) : Math.abs(n) / (Math.abs(n) + 100);
}

function parseRecordSummary(summary) {
  if (!summary) return null;
  const m = String(summary).match(/(\d+)-(\d+)(?:-(\d+))?/);
  if (!m) return null;
  const w = parseInt(m[1], 10);
  const a = parseInt(m[2], 10);
  const b = m[3] != null ? parseInt(m[3], 10) : null;
  return b != null ? { w, d: a, l: b } : { w, d: 0, l: a };
}

function formScoreRatio(formStr) {
  if (!formStr) return 0.5;
  let pts = 0;
  for (const ch of formStr) {
    if (ch === 'W') pts += 3;
    else if (ch === 'D') pts += 1;
  }
  return pts / (formStr.length * 3);
}

function poisson(lambda, k) {
  let p = Math.exp(-lambda);
  for (let i = 1; i <= k; i++) p *= lambda / i;
  return p;
}

function normalizeProbs(arr) {
  const sum = arr.reduce((a, b) => a + b, 0) || 1;
  const raw = arr.map((v) => (v / sum) * 100);
  const floored = raw.map((v) => Math.floor(v));
  let rem = 100 - floored.reduce((a, b) => a + b, 0);
  const order = raw
    .map((v, i) => ({ i, frac: v - floored[i] }))
    .sort((a, b) => b.frac - a.frac);
  for (let k = 0; k < rem; k++) floored[order[k % order.length].i]++;
  return floored;
}

function extractOddsProbs(comp, isThreeWay) {
  const odds = comp && Array.isArray(comp.odds) && comp.odds[0];
  if (!odds) return null;
  const mlHome = odds.homeTeamOdds && odds.homeTeamOdds.moneyLine != null
    ? odds.homeTeamOdds.moneyLine
    : odds.moneyline && odds.moneyline.home && odds.moneyline.home.close && odds.moneyline.home.close.odds;
  const mlAway = odds.awayTeamOdds && odds.awayTeamOdds.moneyLine != null
    ? odds.awayTeamOdds.moneyLine
    : odds.moneyline && odds.moneyline.away && odds.moneyline.away.close && odds.moneyline.away.close.odds;
  const mlDraw = odds.drawOdds && odds.drawOdds.moneyLine != null
    ? odds.drawOdds.moneyLine
    : odds.moneyline && odds.moneyline.draw && odds.moneyline.draw.close && odds.moneyline.draw.close.odds;

  const pH = americanToProb(mlHome);
  const pA = americanToProb(mlAway);
  if (pH == null || pA == null) return null;
  if (isThreeWay) {
    const pD = americanToProb(mlDraw);
    if (pD == null) return null;
    const tot = pH + pD + pA;
    return [pH / tot, pD / tot, pA / tot];
  }
  const tot = pH + pA;
  return [pH / tot, 0, pA / tot];
}

function computeFootballMetrics({ home, away, hStat, aStat, hRec, aRec, hForm, aForm, comp }) {
  const avgLeague = 1.42;
  const hGp = hStat && hStat.gp > 0 ? hStat.gp : hRec ? hRec.w + hRec.d + hRec.l : 0;
  const aGp = aStat && aStat.gp > 0 ? aStat.gp : aRec ? aRec.w + aRec.d + aRec.l : 0;

  let hAttack = 1, hDefense = 1, aAttack = 1, aDefense = 1;
  if (hStat && hStat.gp > 0) {
    hAttack = Math.max(0.45, Math.min(2.2, (hStat.gf / hStat.gp) / avgLeague));
    hDefense = Math.max(0.45, Math.min(2.2, (hStat.ga / hStat.gp) / avgLeague));
  } else if (hGp > 0 && hRec) {
    const wr = (hRec.w * 3 + hRec.d) / (hGp * 3);
    hAttack = 0.75 + wr * 0.65;
    hDefense = 1.35 - wr * 0.6;
  }

  if (aStat && aStat.gp > 0) {
    aAttack = Math.max(0.45, Math.min(2.2, (aStat.gf / aStat.gp) / avgLeague));
    aDefense = Math.max(0.45, Math.min(2.2, (aStat.ga / aStat.gp) / avgLeague));
  } else if (aGp > 0 && aRec) {
    const wr = (aRec.w * 3 + aRec.d) / (aGp * 3);
    aAttack = 0.75 + wr * 0.65;
    aDefense = 1.35 - wr * 0.6;
  }

  const hFormRatio = formScoreRatio(hForm);
  const aFormRatio = formScoreRatio(aForm);
  const hFormMult = 0.88 + hFormRatio * 0.24;
  const aFormMult = 0.88 + aFormRatio * 0.24;

  const lh = Math.max(0.35, Math.min(3.5, avgLeague * hAttack * aDefense * 1.08 * hFormMult));
  const la = Math.max(0.35, Math.min(3.5, avgLeague * aAttack * hDefense / 1.08 * aFormMult));

  let p1 = 0, px = 0, p2 = 0, pBTTS = 0, pO15 = 0, pO25 = 0, pU35 = 0;
  for (let i = 0; i < 8; i++) {
    for (let j = 0; j < 8; j++) {
      const p = poisson(lh, i) * poisson(la, j);
      if (i > j) p1 += p;
      else if (i === j) px += p;
      else p2 += p;
      if (i > 0 && j > 0) pBTTS += p;
      if (i + j > 1) pO15 += p;
      if (i + j > 2) pO25 += p;
      if (i + j < 4) pU35 += p;
    }
  }

  const oddsProbs = extractOddsProbs(comp, true);
  if (oddsProbs) {
    p1 = p1 * 0.7 + oddsProbs[0] * 0.3;
    px = px * 0.7 + oddsProbs[1] * 0.3;
    p2 = p2 * 0.7 + oddsProbs[2] * 0.3;
  }

  const pr = normalizeProbs([p1, px, p2]);
  const dc1x = pr[0] + pr[1];
  const dcx2 = pr[1] + pr[2];
  const maxWin = Math.max(pr[0], pr[2]);
  const bttsPct = Math.round(pBTTS * 100);
  const o25Pct = Math.round(pO25 * 100);
  const u35Pct = Math.round(pU35 * 100);

  let pick = null;
  let pickProb = 0;
  let why = '';
  let c = 1;

  if (pr[0] >= 62) {
    pick = `${home} MS 1`;
    pickProb = pr[0];
    why = `${home} evinde gol ortalaması ve formda belirgin önde (%${pr[0]})`;
    c = pr[0] >= 72 ? 3 : 2;
  } else if (pr[2] >= 62) {
    pick = `${away} MS 2`;
    pickProb = pr[2];
    why = `${away} deplasmanda form ve gol istatistiğiyle net favori (%${pr[2]})`;
    c = pr[2] >= 72 ? 3 : 2;
  } else if (dc1x >= 72 && dc1x >= dcx2) {
    pick = 'Çifte şans 1-X';
    pickProb = dc1x;
    why = `${home} iç saha avantajı, yenilmeme ihtimali %${dc1x}`;
    c = dc1x >= 80 ? 3 : 2;
  } else if (dcx2 >= 72) {
    pick = 'Çifte şans X-2';
    pickProb = dcx2;
    why = `${away} puan alma ihtimali %${dcx2}`;
    c = dcx2 >= 80 ? 3 : 2;
  } else if (bttsPct >= 62) {
    pick = 'Karşılıklı gol var';
    pickProb = bttsPct;
    why = `İki takımın beklenen golü yüksek (${lh.toFixed(1)} – ${la.toFixed(1)})`;
    c = 1;
  } else if (u35Pct >= 78) {
    pick = '3.5 alt';
    pickProb = u35Pct;
    why = `Düşük tempolu maç beklentisi (%${u35Pct})`;
    c = 1;
  } else if (maxWin >= 46) {
    pick = pr[0] >= pr[2] ? 'Çifte şans 1-X' : 'Çifte şans X-2';
    pickProb = pr[0] >= pr[2] ? dc1x : dcx2;
    why = `Dengeli eşleşmede çifte şans koruması (%${pickProb})`;
    c = 1;
  }

  const bf = [];
  if (pr[0] >= 58) bf.push([`${home} MS 1`, pr[0] >= 70 ? 'Yüksek' : 'Orta']);
  else if (pr[2] >= 58) bf.push([`${away} MS 2`, pr[2] >= 70 ? 'Yüksek' : 'Orta']);
  if (dc1x >= 70) bf.push([`1X (${home} kazanır ya da berabere)`, dc1x >= 80 ? 'Yüksek' : 'Orta']);
  if (dcx2 >= 70) bf.push([`X-2 (${away} kazanır ya da berabere)`, dcx2 >= 80 ? 'Yüksek' : 'Orta']);
  if (bttsPct >= 56) bf.push(['Karşılıklı gol var', bttsPct >= 65 ? 'Orta' : 'Düşük']);
  if (o25Pct >= 58) bf.push(['2.5 üst', o25Pct >= 66 ? 'Orta' : 'Düşük']);
  else if (u35Pct >= 75) bf.push(['3.5 alt', 'Düşük']);

  const hSummary = hStat
    ? `${home} ${hStat.gp} maçta ${hStat.w}G ${hStat.d}B ${hStat.l}M (${hStat.pts} puan, ${hStat.rank}. sıra).`
    : hRec ? `${home} kayıtlı derecesi: ${hRec.w}G ${hRec.d}B ${hRec.l}M.` : '';
  const aSummary = aStat
    ? `${away} ${aStat.gp} maçta ${aStat.w}G ${aStat.d}B ${aStat.l}M (${aStat.pts} puan, ${aStat.rank}. sıra).`
    : aRec ? `${away} kayıtlı derecesi: ${aRec.w}G ${aRec.d}B ${aRec.l}M.` : '';

  const fnote = [hSummary, aSummary].filter(Boolean).join(' ');
  const favName = pr[0] > pr[2] ? `${home} (%${pr[0]})` : pr[2] > pr[0] ? `${away} (%${pr[2]})` : 'Dengeli';
  const v = pr[0] >= 62
    ? `${home} evinde favori. Beklenen gol: ${lh.toFixed(2)} – ${la.toFixed(2)}.`
    : pr[2] >= 62
      ? `${away} deplasmanda favori. Beklenen gol: ${lh.toFixed(2)} – ${la.toFixed(2)}.`
      : `Dengeli eşleşme, önde görünen taraf: ${favName}.`;

  return { pr, c, pick, pickProb, why, bf: bf.slice(0, 3), fnote, v };
}

function computeNbaMetrics({ home, away, hStat, aStat, hRec, aRec, comp }) {
  const hNet = hStat ? hStat.diff : hRec ? ((hRec.w - hRec.l) / Math.max(1, hRec.w + hRec.l)) * 10 : 0;
  const aNet = aStat ? aStat.diff : aRec ? ((aRec.w - aRec.l) / Math.max(1, aRec.w + aRec.l)) * 10 : 0;
  const hStreakBonus = hStat ? Math.max(-2, Math.min(2, hStat.streak * 0.4)) : 0;
  const aStreakBonus = aStat ? Math.max(-2, Math.min(2, aStat.streak * 0.4)) : 0;

  const expectedMargin = (hNet - aNet) + 2.4 + (hStreakBonus - aStreakBonus);
  let pH = 1 / (1 + Math.exp(-expectedMargin / 8.5));
  let pA = 1 - pH;

  const oddsProbs = extractOddsProbs(comp, false);
  if (oddsProbs) {
    pH = pH * 0.65 + oddsProbs[0] * 0.35;
    pA = 1 - pH;
  }

  const pr = normalizeProbs([pH, 0, pA]);
  const maxP = Math.max(pr[0], pr[2]);
  const fav = pr[0] >= pr[2] ? home : away;
  const favShort = fav.split(' ').slice(-1)[0];
  const c = maxP >= 72 ? 3 : maxP >= 60 ? 2 : 1;

  const hInfo = hStat ? `${home} (${hStat.w}-${hStat.l}, ort. ${hStat.avgFor.toFixed(1)} sayı)` : home;
  const aInfo = aStat ? `${away} (${aStat.w}-${aStat.l}, ort. ${aStat.avgFor.toFixed(1)} sayı)` : away;

  return {
    pr,
    c,
    pick: maxP >= 58 ? `${favShort} kazanır` : null,
    pickProb: maxP,
    why: `${fav} sayı farkı ve galibiyet oranıyla önde (%${maxP})`,
    fnote: `${hInfo} — ${aInfo}.`,
    v: maxP >= 64 ? `${fav} belirgin favori (%${maxP}).` : `Çekişmeli NBA eşleşmesi, ${fav} hafif önde (%${maxP}).`,
    bf: maxP >= 58 ? [[`${favShort} kazanır`, c === 3 ? 'Yüksek' : c === 2 ? 'Orta' : 'Düşük']] : []
  };
}

function computeMmaMetrics({ home, away, hRecStr, aRecStr }) {
  const parseRec = (s) => {
    const m = String(s || '').match(/(\d+)-(\d+)/);
    if (!m) return { w: 10, l: 4 };
    return { w: parseInt(m[1], 10), l: parseInt(m[2], 10) };
  };
  const hr = parseRec(hRecStr);
  const ar = parseRec(aRecStr);
  const hRate = hr.w / Math.max(1, hr.w + hr.l);
  const aRate = ar.w / Math.max(1, ar.w + ar.l);
  const diff = (hRate - aRate) * 4.2;
  const pH = 1 / (1 + Math.exp(-diff));
  const pr = normalizeProbs([pH, 0, 1 - pH]);
  const maxP = Math.max(pr[0], pr[2]);
  const fav = pr[0] >= pr[2] ? home : away;
  const favLast = fav.split(' ').slice(-1)[0];
  const c = maxP >= 70 ? 3 : maxP >= 59 ? 2 : 1;

  return {
    pr,
    c,
    pick: maxP >= 58 ? `${favLast} kazanır` : null,
    pickProb: maxP,
    why: `Kariyer galibiyet oranı avantajı (${hr.w}-${hr.l} vs ${ar.w}-${ar.l}, %${maxP})`,
    fnote: `${home} (${hr.w}-${hr.l}) ile ${away} (${ar.w}-${ar.l}) karşılaşıyor.`,
    v: maxP >= 62 ? `${fav} istatistiksel olarak favori (%${maxP}).` : `Dengeli dövüş, ${fav} hafif önde (%${maxP}).`,
    rg: [
      { l: `${home.split(' ').slice(-1)[0]} galibiyet (${hr.w}-${hr.l})`, p: Math.round(hRate * 100) },
      { l: `${away.split(' ').slice(-1)[0]} galibiyet (${ar.w}-${ar.l})`, p: Math.round(aRate * 100) }
    ]
  };
}

/* --- Otomatik Skor / Kupon Değerlendirme (index.html ile birebir uyumlu) --- */
function normTr(s) {
  return String(s || '').toLocaleLowerCase('tr-TR').replace(/[’']/g, "'").trim();
}

function parseScore(fin) {
  if (!fin) return null;
  const m = String(fin).match(/(\d+)\s*[–\-:]\s*(\d+)/);
  if (!m) return null;
  return [parseInt(m[1], 10), parseInt(m[2], 10)];
}

function matchSide(pickText, match) {
  const pt = normTr(pickText);
  const hw = normTr(match.h).split(/\s+/).filter((w) => w.length > 2);
  const aw = normTr(match.a).split(/\s+/).filter((w) => w.length > 2);
  const hScore = hw.reduce((acc, w) => acc + (pt.includes(w) ? w.length : 0), 0);
  const aScore = aw.reduce((acc, w) => acc + (pt.includes(w) ? w.length : 0), 0);
  if (hScore > aScore && hScore > 0) return 'h';
  if (aScore > hScore && aScore > 0) return 'a';
  return null;
}

function evaluatePick(pick, match) {
  const sc = parseScore(match && match.fin);
  if (!sc || !pick || !pick.p) return null;
  const [hs, as] = sc;
  const total = hs + as;
  const txt = normTr(pick.p);

  if (/1\s*-\s*x|\b1x\b/.test(txt)) return hs >= as ? 't' : 'm';
  if (/x\s*-\s*2|\bx2\b/.test(txt)) return as >= hs ? 't' : 'm';
  if (/1\s*-\s*2|\b12\b/.test(txt)) return hs !== as ? 't' : 'm';

  const hcp = txt.match(/([+-]\s*\d+(?:[.,]\d+)?)\s*handikap/);
  if (hcp) {
    const line = parseFloat(hcp[1].replace(/\s+/g, '').replace(',', '.'));
    const side = matchSide(txt, match);
    if (side === 'h') return (hs + line) > as ? 't' : (hs + line) < as ? 'm' : null;
    if (side === 'a') return (as + line) > hs ? 't' : (as + line) < hs ? 'm' : null;
  }

  const ou = txt.match(/(\d+(?:[.,]\d+)?)\s*(alt|üst)/);
  if (ou) {
    const ouLine = parseFloat(ou[1].replace(',', '.'));
    return ou[2] === 'alt' ? (total < ouLine ? 't' : 'm') : (total > ouLine ? 't' : 'm');
  }

  if (txt.includes('karşılıklı gol') || /\bkg\s*(var|yok)\b/.test(txt)) {
    if (txt.includes('yok')) return (hs === 0 || as === 0) ? 't' : 'm';
    return (hs > 0 && as > 0) ? 't' : 'm';
  }

  if (/\bms\s*1\b/.test(txt)) return hs > as ? 't' : 'm';
  if (/\bms\s*2\b/.test(txt)) return as > hs ? 't' : 'm';
  if (/\bms\s*x\b|\bberabere\b/.test(txt)) return hs === as ? 't' : 'm';

  const winnerSide = matchSide(txt, match);
  if (winnerSide === 'h') return hs > as ? 't' : 'm';
  if (winnerSide === 'a') return as > hs ? 't' : 'm';
  return null;
}

function findExistingMatch(list, home, away, isoDate) {
  const tTarget = new Date(isoDate).getTime();
  return list.find((m) => {
    const tExisting = new Date(m.d).getTime();
    const closeInTime = Math.abs(tTarget - tExisting) <= 48 * 3600 * 1000;
    if (!closeInTime) return false;
    const direct = sameTeam(m.h, home) && sameTeam(m.a, away);
    const swapped = sameTeam(m.h, away) && sameTeam(m.a, home);
    return direct || swapped;
  });
}

function upsertPick(pkList, PP, match, metrics, isLiveUpdateOnly) {
  if (!metrics || !metrics.pick) return;
  const existing = pkList.find((p) => p.id === match.id);
  if (existing) {
    if (!PP[match.id] && metrics.pickProb) PP[match.id] = Math.round(metrics.pickProb);
    return;
  }
  if (isLiveUpdateOnly || match.fin) return;
  pkList.push({
    id: match.id,
    p: metrics.pick,
    why: metrics.why,
    c: metrics.c
  });
  if (metrics.pickProb) PP[match.id] = Math.round(metrics.pickProb);
}

async function main() {
  console.log('ESPN Public JSON verileri çekiliyor...');

  const data = fs.existsSync(DATA_PATH)
    ? JSON.parse(fs.readFileSync(DATA_PATH, 'utf8'))
    : {
        D: {
          f: { n: 'Futbol', ic: '⚽', c: '#18b765', c2: '#0b6e3e', ct: 'Futbol kuponu', pk: [], ms: [] },
          b: { n: 'Basket', ic: '🏀', c: '#ff8a3d', c2: '#c2410c', ct: 'Basket kuponu', pk: [], ms: [] },
          t: { n: 'Tenis', ic: '🎾', c: '#b6d91a', c2: '#5c7a0a', ct: 'Tenis kuponu', pk: [], ms: [] },
          v: { n: 'Voleybol', ic: '🏐', c: '#ff5fa2', c2: '#a21a5d', ct: 'Voleybol kuponu', pk: [], ms: [] },
          m: { n: 'MMA', ic: '🥊', c: '#ff4d4d', c2: '#9b1313', ct: 'MMA kuponu', pk: [], ms: [] }
        },
        SL: [], ST: [], STANDINGS: {}, TEAMS: {}, R: {}, PR: {}, FMT: {}, GFA: {}, PP: {}, NOTE: {}, NOTIFIED: {}
      };

  if (!data.STANDINGS) data.STANDINGS = {};
  if (!data.NOTIFIED) data.NOTIFIED = {};

  const dayRange = [-2, -1, 0, 1, 2, 3, 4];

  // 1) Tüm futbol puan durumları & fikstürleri, NBA ve UFC paralel çek
  const [footballData, nbaSb, nbaStRaw, ufcSb] = await Promise.all([
    Promise.all(
      FOOTBALL_LEAGUES.map(async (lg) => {
        const [events, stRaw] = await Promise.all([
          fetchScoreboardRange(`soccer/${lg.slug}`, dayRange),
          fetchJson(`${ESPN_V2_STANDINGS}/soccer/${lg.slug}/standings`).catch(() => null)
        ]);
        return { lg, events, st: stRaw ? parseFootballStandings(stRaw) : { rows: [], byTeam: {} } };
      })
    ),
    fetchScoreboardRange('basketball/nba', [-2, -1, 0, 1, 2, 3]),
    fetchJson(`${ESPN_V2_STANDINGS}/basketball/nba/standings`).catch(() => null),
    fetchJson(`${ESPN_BASE}/mma/ufc/scoreboard`).catch(() => ({ events: [] }))
  ]);

  if (successfulFetches === 0) {
    throw new Error('ESPN uç noktalarının hiçbirine ulaşılamadı (ağ bağlantısı yok).');
  }

  const nbaStats = nbaStRaw ? parseNbaStandings(nbaStRaw) : {};

  // 2) Tüm futbol liglerinin puan durumlarını STANDINGS altında ve Süper Lig'i ST/GFA altında güncelle
  for (const { lg, st } of footballData) {
    if (st && st.rows.length > 0) {
      data.STANDINGS[lg.prefix] = {
        label: lg.label,
        rows: st.rows.map((r) => [r.team, r.w, r.d, r.l, r.av, r.pts])
      };
    }
  }

  const turBundle = footballData.find((x) => x.lg.slug === 'tur.1');
  if (turBundle && turBundle.st.rows.length > 0) {
    data.ST = turBundle.st.rows.map((r) => [r.team, r.w, r.d, r.l, r.av, r.pts]);
    for (const r of turBundle.st.rows) {
      data.GFA[r.team] = [r.gf, r.ga];
      const formRev = data.FMT[r.team] ? data.FMT[r.team].split('').map((c) => ({ W: 'G', D: 'B', L: 'M' }[c])).join('-') : '';
      const existingTeam = data.TEAMS[r.team] || { p: [] };
      const playedTxt = `${r.gp} maçta ${r.w}G ${r.d}B ${r.l}M, averaj ${r.av > 0 ? '+' + r.av : r.av}, ${r.pts} puan (${r.rank}. sıra).`;
      data.TEAMS[r.team] = {
        p: existingTeam.p || [],
        n: existingTeam.p && existingTeam.p.length
          ? `${existingTeam.n ? existingTeam.n.split(' | ')[0] : r.team} | Süper Lig: ${playedTxt}`
          : `Süper Lig güncel durum: ${playedTxt} ${r.gf} gol attı, ${r.ga} gol yedi.${formRev ? ' Son 5 maç: ' + formRev + '.' : ''}`,
        s: existingTeam.p && existingTeam.p.length ? `${existingTeam.s || 'Kadro verisi'}, ESPN` : 'ESPN Public JSON (Süper Lig)'
      };
    }
  }

  let updatedMatches = 0;
  let addedMatches = 0;
  const candidateFootballPicks = [];
  const candidateNbaPicks = [];
  const candidateMmaPicks = [];

  // 3) Futbol maçlarını işle
  for (const { lg, events, st } of footballData) {
    for (const ev of events) {
      const comp = ev.competitions && ev.competitions[0];
      if (!comp || !Array.isArray(comp.competitors) || comp.competitors.length < 2) continue;

      const homeComp = comp.competitors.find((c) => c.homeAway === 'home') || comp.competitors[0];
      const awayComp = comp.competitors.find((c) => c.homeAway === 'away') || comp.competitors[1];
      const home = normName(homeComp.team && homeComp.team.displayName);
      const away = normName(awayComp.team && awayComp.team.displayName);
      if (!home || !away) continue;

      const iso = toIstanbulISO(ev.date);
      const status = comp.status && comp.status.type;
      const completed = Boolean(status && status.completed);
      const fin = completed && homeComp.score != null && awayComp.score != null
        ? `${homeComp.score}–${awayComp.score}`
        : null;

      const hForm = homeComp.form ? homeComp.form.split('').reverse().join('').slice(-5) : (data.FMT[home] || '');
      const aForm = awayComp.form ? awayComp.form.split('').reverse().join('').slice(-5) : (data.FMT[away] || '');
      if (lg.slug === 'tur.1') {
        if (hForm) data.FMT[home] = hForm;
        if (aForm) data.FMT[away] = aForm;
      }

      const hStat = st.byTeam[home] || (turBundle && turBundle.st.byTeam[home]) || null;
      const aStat = st.byTeam[away] || (turBundle && turBundle.st.byTeam[away]) || null;
      const hRec = parseRecordSummary(homeComp.records && homeComp.records[0] && homeComp.records[0].summary);
      const aRec = parseRecordSummary(awayComp.records && awayComp.records[0] && awayComp.records[0].summary);

      const metrics = computeFootballMetrics({ home, away, hStat, aStat, hRec, aRec, hForm, aForm, comp });

      for (const [tName, tStat] of [[home, hStat], [away, aStat]]) {
        if (!data.TEAMS[tName]) {
          data.TEAMS[tName] = {
            p: [],
            n: tStat
              ? `${lg.label}: ${tStat.gp} maçta ${tStat.w}G ${tStat.d}B ${tStat.l}M, ${tStat.pts} puan (${tStat.rank}. sıra).`
              : `${lg.label} katılımcısı.`,
            s: `ESPN Public JSON (${lg.label})`
          };
        }
      }

      const existing = findExistingMatch(data.D.f.ms, home, away, iso);
      if (existing) {
        existing.d = iso;
        if (fin) existing.fin = fin;
        if (!existing.pr || !existing.fin) existing.pr = metrics.pr;
        if (hStat && aStat && !existing.bn) {
          existing.bn = [[`${hStat.pts} puan`, existing.h], [`${aStat.pts} puan`, existing.a]];
        }
        if (lg.slug === 'tur.1' && (hForm || aForm)) {
          existing.fm = [hForm || null, aForm || null];
        }
        if (!existing.fnote && metrics.fnote) existing.fnote = metrics.fnote;
        if (!existing.v || existing.v.includes('Yeterli güncel veri yok')) {
          existing.v = metrics.v;
          existing.c = metrics.c;
        }
        if (!existing.bf && metrics.bf.length) existing.bf = metrics.bf;
        data.PR[existing.id] = existing.pr;
        candidateFootballPicks.push({ match: existing, metrics });
        updatedMatches++;
      } else {
        const id = `espn-${lg.prefix}-${ev.id}`;
        const mObj = {
          id,
          lig: lg.label,
          d: iso,
          h: home,
          a: away,
          pr: metrics.pr,
          v: metrics.v,
          c: metrics.c
        };
        if (fin) mObj.fin = fin;
        if (hStat && aStat) {
          mObj.bn = [[`${hStat.pts} puan`, home], [`${aStat.pts} puan`, away]];
          mObj.rg = [
            { l: `${home} galibiyet`, p: Math.round((hStat.w / Math.max(1, hStat.gp)) * 100) },
            { l: `${away} galibiyet`, p: Math.round((aStat.w / Math.max(1, aStat.gp)) * 100) }
          ];
        }
        if (lg.slug === 'tur.1' && (hForm || aForm)) mObj.fm = [hForm || null, aForm || null];
        if (metrics.fnote) mObj.fnote = metrics.fnote;
        if (metrics.bf.length) mObj.bf = metrics.bf;

        data.D.f.ms.push(mObj);
        data.PR[id] = mObj.pr;
        candidateFootballPicks.push({ match: mObj, metrics });
        addedMatches++;
      }
    }
  }

  // Süper Lig SL özet dizisini güncel tut
  const slMatches = data.D.f.ms
    .filter((m) => String(m.lig || '').includes('Süper Lig'))
    .sort((a, b) => new Date(a.d) - new Date(b.d));
  if (slMatches.length > 0 && turBundle) {
    data.SL = slMatches.map((m) => {
      const hs = turBundle.st.byTeam[m.h];
      const as = turBundle.st.byTeam[m.a];
      const dtPart = String(m.d).slice(8, 16);
      return [
        dtPart,
        m.h,
        m.a,
        hs ? hs.pts : 0,
        as ? as.pts : 0,
        hs ? Math.round((hs.w / Math.max(1, hs.gp)) * 100) : 0,
        as ? Math.round((as.w / Math.max(1, as.gp)) * 100) : 0,
        m.pr || [34, 32, 34],
        m.v || ''
      ];
    });
  }

  // 4) NBA maçlarını işle
  for (const ev of nbaSb) {
    const comp = ev.competitions && ev.competitions[0];
    if (!comp || !Array.isArray(comp.competitors) || comp.competitors.length < 2) continue;

    const homeComp = comp.competitors.find((c) => c.homeAway === 'home') || comp.competitors[0];
    const awayComp = comp.competitors.find((c) => c.homeAway === 'away') || comp.competitors[1];
    const home = normName(homeComp.team && homeComp.team.displayName);
    const away = normName(awayComp.team && awayComp.team.displayName);
    if (!home || !away) continue;

    const iso = toIstanbulISO(ev.date);
    const status = comp.status && comp.status.type;
    const completed = Boolean(status && status.completed);
    const fin = completed && homeComp.score != null && awayComp.score != null
      ? `${homeComp.score}–${awayComp.score}`
      : null;

    const hStat = nbaStats[home] || null;
    const aStat = nbaStats[away] || null;
    const hRec = parseRecordSummary(homeComp.records && homeComp.records[0] && homeComp.records[0].summary);
    const aRec = parseRecordSummary(awayComp.records && awayComp.records[0] && awayComp.records[0].summary);

    const metrics = computeNbaMetrics({ home, away, hStat, aStat, hRec, aRec, comp });
    const existing = findExistingMatch(data.D.b.ms, home, away, iso);
    if (existing) {
      existing.d = iso;
      if (fin) existing.fin = fin;
      if (!existing.fin) existing.pr = metrics.pr;
      if (!existing.fnote && metrics.fnote) existing.fnote = metrics.fnote;
      if (!existing.v || existing.v.includes('Yeterli')) {
        existing.v = metrics.v;
        existing.c = metrics.c;
      }
      data.PR[existing.id] = existing.pr;
      candidateNbaPicks.push({ match: existing, metrics });
      updatedMatches++;
    } else {
      const id = `espn-nba-${ev.id}`;
      const mObj = {
        id,
        lig: 'NBA',
        d: iso,
        h: home,
        a: away,
        pr: metrics.pr,
        bn: [
          [`%${metrics.pr[0]}`, `${home.split(' ').slice(-1)[0]} · ESPN/Model`],
          [`%${metrics.pr[2]}`, away.split(' ').slice(-1)[0]]
        ],
        fnote: metrics.fnote,
        v: metrics.v,
        c: metrics.c,
        bf: metrics.bf
      };
      if (fin) mObj.fin = fin;
      data.D.b.ms.push(mObj);
      data.PR[id] = mObj.pr;
      candidateNbaPicks.push({ match: mObj, metrics });
      addedMatches++;
    }
  }

  // 5) UFC / MMA maçlarını işle
  const ufcEvents = Array.isArray(ufcSb.events) ? ufcSb.events : [];
  for (const ev of ufcEvents) {
    const comps = Array.isArray(ev.competitions) ? ev.competitions : [];
    const mainCard = comps.slice(-5);
    for (let idx = 0; idx < mainCard.length; idx++) {
      const comp = mainCard[idx];
      if (!Array.isArray(comp.competitors) || comp.competitors.length < 2) continue;
      const f1 = comp.competitors[0];
      const f2 = comp.competitors[1];
      const name1 = f1.athlete && f1.athlete.displayName;
      const name2 = f2.athlete && f2.athlete.displayName;
      if (!name1 || !name2) continue;

      const iso = toIstanbulISO(comp.date || ev.date);
      const completed = Boolean(comp.status && comp.status.type && comp.status.type.completed);
      const rec1 = f1.records && f1.records[0] && f1.records[0].summary;
      const rec2 = f2.records && f2.records[0] && f2.records[0].summary;

      const existing = findExistingMatch(data.D.m.ms, name1, name2, iso);
      if (existing) {
        const swapped = sameTeam(existing.h, name2) && sameTeam(existing.a, name1);
        const hName = existing.h;
        const aName = existing.a;
        const hRecStr = swapped ? rec2 : rec1;
        const aRecStr = swapped ? rec1 : rec2;
        const hWin = swapped ? f2.winner : f1.winner;
        const aWin = swapped ? f1.winner : f2.winner;
        existing.d = iso;
        if (completed && (hWin || aWin)) {
          existing.fin = hWin ? '1–0' : '0–1';
        }
        const metrics = computeMmaMetrics({ home: hName, away: aName, hRecStr, aRecStr });
        if (!existing.pr) existing.pr = metrics.pr;
        if (!existing.rg) existing.rg = metrics.rg;
        data.PR[existing.id] = existing.pr;
        candidateMmaPicks.push({ match: existing, metrics });
        updatedMatches++;
      } else {
        const id = `espn-ufc-${comp.id}`;
        const metrics = computeMmaMetrics({ home: name1, away: name2, hRecStr: rec1, aRecStr: rec2 });
        const mObj = {
          id,
          lig: `${ev.shortName || ev.name || 'UFC'} · ${idx === mainCard.length - 1 ? 'Ana maç' : 'Ana kart'}`,
          d: iso,
          h: name1,
          a: name2,
          pr: metrics.pr,
          fnote: metrics.fnote,
          v: metrics.v,
          rg: metrics.rg,
          c: metrics.c
        };
        if (completed && (f1.winner || f2.winner)) {
          mObj.fin = f1.winner ? '1–0' : '0–1';
        }
        data.D.m.ms.push(mObj);
        data.PR[id] = mObj.pr;
        candidateMmaPicks.push({ match: mObj, metrics });
        addedMatches++;
      }
    }
  }

  // 6) Kupon önerilerini (pk) otomatik üret
  const addTopPicks = (spKey, candidates, maxPerDay = 4) => {
    const msById = {};
    data.D[spKey].ms.forEach((m) => { msById[m.id] = m; });

    const byDayCount = {};
    data.D[spKey].pk.forEach((p) => {
      const m = msById[p.id];
      if (!m) return;
      const dayKey = String(m.d).slice(0, 10);
      byDayCount[dayKey] = (byDayCount[dayKey] || 0) + 1;
    });

    const sorted = candidates
      .filter((x) => x.metrics && x.metrics.pick && !x.match.fin)
      .sort((a, b) => (b.metrics.pickProb || 0) - (a.metrics.pickProb || 0));

    for (const item of sorted) {
      const dayKey = String(item.match.d).slice(0, 10);
      byDayCount[dayKey] = byDayCount[dayKey] || 0;
      const already = data.D[spKey].pk.some((p) => p.id === item.match.id);
      if (!already && byDayCount[dayKey] >= maxPerDay) continue;
      if (!already) byDayCount[dayKey]++;
      upsertPick(data.D[spKey].pk, data.PP, item.match, item.metrics, false);
    }
  };

  addTopPicks('f', candidateFootballPicks, 6);
  addTopPicks('b', candidateNbaPicks, 3);
  addTopPicks('m', candidateMmaPicks, 3);

  // 7) Biten maçların skorlarına göre R[id] sonuçlarını hesapla ve yeni sonuçlananları topla
  const allMatchesById = {};
  Object.keys(data.D).forEach((sp) => {
    data.D[sp].ms.forEach((m) => { allMatchesById[m.id] = m; });
  });

  const isFirstNotificationRun = Object.keys(data.NOTIFIED).length === 0;
  const newlySettled = [];

  let scoredCount = 0;
  Object.keys(data.D).forEach((sp) => {
    const sportName = data.D[sp].n || sp;
    data.D[sp].pk.forEach((p) => {
      const m = allMatchesById[p.id];
      if (!m || !m.fin) return;
      const res = evaluatePick(p, m);
      if (res === 't' || res === 'm') {
        data.R[p.id] = res;
        scoredCount++;
        if (!data.NOTIFIED[p.id]) {
          data.NOTIFIED[p.id] = { res, at: new Date().toISOString() };
          if (!isFirstNotificationRun) {
            newlySettled.push({ sportName, match: m, pick: p, res });
          }
        }
      }
    });
  });

  // 8) Yeni sonuçlanan kupon maçları için ntfy.sh bildirimi gönder
  if (newlySettled.length > 0) {
    const won = newlySettled.filter((x) => x.res === 't').length;
    const lost = newlySettled.filter((x) => x.res === 'm').length;
    const lines = newlySettled.map((x) => {
      const icon = x.res === 't' ? '✅ TUTTU' : '❌ TUTMADI';
      return `${icon} | ${x.match.h} ${x.match.fin} ${x.match.a} (${x.pick.p})`;
    });
    await sendNtfyNotification({
      title: `Spor Analiz: ${won} Tuttu, ${lost} Tutmadı`,
      message: lines.join('\n'),
      tags: won > 0 ? 'white_check_mark,soccer' : 'x,soccer',
      priority: 'high'
    });
  } else if (String(process.env.NTFY_TEST || '').toLowerCase() === 'evet') {
    await sendNtfyNotification({
      title: 'Spor Analiz · Test Bildirimi',
      message: `Bildirim hattı aktif! Toplam ${scoredCount} sonuçlanmış tahmin izleniyor.`,
      tags: 'bell,rocket',
      priority: 'default'
    });
  }

  data.meta = {
    updatedAt: new Date().toISOString(),
    source: 'ESPN Public JSON'
  };

  // 10 günden eski bitmiş maçları temizle (Mobil uygulamanın hızlı açılması için)
  const TEN_DAYS_MS = 10 * 86400 * 1000;
  const nowMs = Date.now();
  Object.keys(data.D).forEach((sp) => {
    data.D[sp].ms = data.D[sp].ms.filter((m) => {
      if (!m.fin) return true;
      const t = new Date(m.d).getTime();
      return Number.isNaN(t) || (nowMs - t) <= TEN_DAYS_MS;
    });
  });

  // JSON bütünlüğünü doğrula ve tek satır sıkıştırılmış kaydet (310 KB -> ~140 KB düşürür)
  const serialized = JSON.stringify(data);
  JSON.parse(serialized); // Hatalı JSON yazımını önler
 fs.writeFileSync(DATA_PATH, serialized, 'utf8');
  console.log(
    `Senkronizasyon tamamlandı -> Güncellenen maç: ${updatedMatches}, Yeni maç: ${addedMatches}, ` +
    `Süper Lig takım: ${data.ST.length}, Değerlendirilen kupon tahmini: ${scoredCount}, Yeni bildirim: ${newlySettled.length}`
  );
}

main().catch((err) => {
  console.error('Senkronizasyon hatası:', err);
  process.exit(1);
});
