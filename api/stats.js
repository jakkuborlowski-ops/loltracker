const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

module.exports = async function handler(req, res) {
  const { gameName, tagLine, region = 'EUNE', count = 40, start = 0 } = req.query;
  const API_KEY = process.env.RIOT_API_KEY;

  if (!API_KEY) {
    return res.status(500).json({ error: 'Brak ustawionego RIOT_API_KEY w zmiennych środowiskowych Vercel.' });
  }
  if (!gameName || !tagLine) {
    return res.status(400).json({ error: 'Podaj gameName i tagLine.' });
  }

  const regionalRouting = region.toUpperCase() === 'NA' ? 'americas' : 'europe';
  const headers = { 'X-Riot-Token': API_KEY };

  try {
    const accountUrl = `https://${regionalRouting}.api.riotgames.com/riot/account/v1/accounts/by-riot-id/${encodeURIComponent(gameName)}/${encodeURIComponent(tagLine)}`;
    const accRes = await fetch(accountUrl, { headers });
    if (!accRes.ok) {
      return res.status(accRes.status).json({ error: `Błąd konta ${gameName}#${tagLine} (status ${accRes.status}).` });
    }
    const { puuid } = await accRes.json();

    const matchCount = Math.min(Number(count) || 40, 40);
    const startIndex = Math.max(Number(start) || 0, 0);
    const idsUrl = `https://${regionalRouting}.api.riotgames.com/lol/match/v5/matches/by-puuid/${puuid}/ids?queue=420&start=${startIndex}&count=${matchCount}`;
    const idsRes = await fetch(idsUrl, { headers });
    if (!idsRes.ok) {
      return res.status(idsRes.status).json({ error: `Błąd listy meczów (status ${idsRes.status}).` });
    }
    const matchIds = await idsRes.json();

    const matches = [];
    const chunkSize = 4;

    for (let i = 0; i < matchIds.length; i += chunkSize) {
      const chunk = matchIds.slice(i, i + chunkSize);
      const responses = await Promise.all(
        chunk.map((id) =>
          fetch(`https://${regionalRouting}.api.riotgames.com/lol/match/v5/matches/${id}`, { headers })
            .then((r) => (r.ok ? r.json() : null))
            .catch(() => null)
        )
      );

      for (const match of responses) {
        if (!match?.info?.participants) continue;
        if (match.info.gameDuration < 300) continue; // pomija remake

        const me = match.info.participants.find((p) => p.puuid === puuid);
        if (!me) continue;

        matches.push({
          id: match.metadata.matchId,
          account: `${gameName}#${tagLine}`,
          timestamp: match.info.gameCreation || 0,
          role: me.teamPosition || 'UNKNOWN',
          champion: me.championName || 'Unknown',
          win: Boolean(me.win),
          kills: me.kills || 0,
          deaths: me.deaths || 0,
          assists: me.assists || 0,
        });
      }

      if (i + chunkSize < matchIds.length) {
        await sleep(350);
      }
    }

    return res.status(200).json({
      riotId: `${gameName}#${tagLine}`,
      region,
      start: startIndex,
      matches,
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
};
