const REGION_MAP = {
  EUNE: 'europe',
  EUW: 'europe',
  NA: 'americas'
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function riotFetch(url, apiKey, retries = 3) {
  for (let attempt = 0; attempt <= retries; attempt++) {
    const res = await fetch(url, {
      headers: { 'X-Riot-Token': apiKey }
    });

    if (res.status === 429 && attempt < retries) {
      const retryAfter = parseInt(res.headers.get('retry-after') || '2', 10);
      await sleep((retryAfter + 1) * 1000);
      continue;
    }

    return res;
  }
}

export default async function handler(req, res) {
  const { gameName, tagLine, region = 'EUNE', count = '20', start = '0' } = req.query;
  const apiKey = process.env.RIOT_API_KEY;

  if (!apiKey) {
    return res.status(500).json({ error: 'Brak zmiennej RIOT_API_KEY na Vercel' });
  }
  if (!gameName || !tagLine) {
    return res.status(400).json({ error: 'Brak gameName lub tagLine' });
  }

  const routing = REGION_MAP[region] || 'europe';
  const safeCount = Math.min(Math.max(parseInt(count, 10) || 20, 1), 40);
  const safeStart = Math.max(parseInt(start, 10) || 0, 0);

  try {
    const accUrl = `https://${routing}.api.riotgames.com/riot/account/v1/accounts/by-riot-id/${encodeURIComponent(gameName)}/${encodeURIComponent(tagLine)}`;
    const accRes = await riotFetch(accUrl, apiKey);
    if (!accRes.ok) {
      return res.status(accRes.status).json({ error: `Riot Account API błąd ${accRes.status}` });
    }
    const accData = await accRes.json();
    const puuid = accData.puuid;

    const idsUrl = `https://${routing}.api.riotgames.com/lol/match/v5/matches/by-puuid/${puuid}/ids?start=${safeStart}&count=${safeCount}`;
    const idsRes = await riotFetch(idsUrl, apiKey);
    if (!idsRes.ok) {
      return res.status(idsRes.status).json({ error: `Riot Match IDs błąd ${idsRes.status}` });
    }
    const matchIds = await idsRes.json();

    const matches = [];
    const accLabel = `${gameName}#${tagLine}`;

    for (const matchId of matchIds) {
      await sleep(120);
      const mUrl = `https://${routing}.api.riotgames.com/lol/match/v5/matches/${matchId}`;
      const mRes = await riotFetch(mUrl, apiKey);
      if (!mRes.ok) continue;

      const mData = await mRes.json();
      const info = mData.info;
      if (!info || !info.participants) continue;

      if (![420, 440, 400, 490].includes(info.queueId)) continue;

      const p = info.participants.find((part) => part.puuid === puuid);
      if (!p) continue;

      const gameDuration = info.gameDuration || 1;
      const myTeamKills = info.participants
        .filter((part) => part.teamId === p.teamId)
        .reduce((sum, part) => sum + (part.kills || 0), 0);

      const cs = (p.totalMinionsKilled || 0) + (p.neutralMinionsKilled || 0);
      const csPerMin = cs / (gameDuration / 60);
      const kp = myTeamKills > 0 ? Math.round((((p.kills || 0) + (p.assists || 0)) / myTeamKills) * 100) : 0;

      // Wyliczenie najlepszego wyniku w drużynie (MVP / ACE)
      const teamParts = info.participants.filter((part) => part.teamId === p.teamId);
      const maxDmgInTeam = Math.max(...teamParts.map((t) => t.totalDamageDealtToChampions || 0));
      const calcScore = (part) => {
        const kda = ((part.kills || 0) + (part.assists || 0)) / Math.max(part.deaths || 1, 1);
        const pcs = (part.totalMinionsKilled || 0) + (part.neutralMinionsKilled || 0);
        return kda * 2 + (part.totalDamageDealtToChampions || 0) / 5000 + pcs / 100 + (part.visionScore || 0) / 20;
      };
      const bestTeamMember = [...teamParts].sort((a, b) => calcScore(b) - calcScore(a))[0];
      const isBestInTeam = bestTeamMember && bestTeamMember.puuid === puuid;

      const participants = info.participants.map((part) => ({
        teamId: part.teamId,
        puuid: part.puuid,
        name: part.riotIdGameName
          ? `${part.riotIdGameName}${part.riotIdTagline ? '#' + part.riotIdTagline : ''}`
          : (part.summonerName || 'Unknown'),
        champion: part.championName,
        role: part.teamPosition || 'UNKNOWN',
        kills: part.kills || 0,
        deaths: part.deaths || 0,
        assists: part.assists || 0,
        win: Boolean(part.win),
        isMe: part.puuid === puuid
      }));

      // Tagi w stylu OP.GG
      const tags = [];
      if (isBestInTeam) tags.push(p.win ? 'MVP' : 'ACE');
      if (p.pentaKills > 0) tags.push('Penta Kill');
      else if (p.quadraKills > 0) tags.push('Quadra Kill');
      else if (p.tripleKills > 0) tags.push('Triple Kill');
      else if (p.doubleKills > 0) tags.push('Double Kill');

      if (csPerMin >= 7.0) tags.push('Good CS');
      if ((p.totalDamageDealtToChampions || 0) >= maxDmgInTeam && maxDmgInTeam > 0) tags.push('Top DMG');
      if (kp >= 65) tags.push('High KP');
      if ((p.deaths || 0) <= 1 && gameDuration >= 900) tags.push('Unkillable');
      if (p.firstBloodKill) tags.push('First Blood');
      if ((p.visionScore || 0) >= 35) tags.push('Vision');
      if (gameDuration >= 2100 && p.win && (p.kills || 0) + (p.assists || 0) >= 12) tags.push('Late Bloomer');
      if (!p.win && ((p.kills || 0) + (p.assists || 0)) / Math.max(p.deaths || 1, 1) >= 4) tags.push('Unlucky');

      matches.push({
        id: matchId,
        account: accLabel,
        timestamp: info.gameEndTimestamp || info.gameCreation || Date.now(),
        duration: gameDuration,
        role: p.teamPosition || 'UNKNOWN',
        champion: p.championName,
        win: Boolean(p.win),
        kills: p.kills || 0,
        deaths: p.deaths || 0,
        assists: p.assists || 0,
        cs,
        csPerMin: Number(csPerMin.toFixed(1)),
        kp,
        damage: p.totalDamageDealtToChampions || 0,
        vision: p.visionScore || 0,
        tags,
        participants
      });
    }

    return res.status(200).json({ matches });
  } catch (err) {
    return res.status(500).json({ error: err.message || 'Błąd serwera' });
  }
}
