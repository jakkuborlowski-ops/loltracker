const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

module.exports = async function handler(req, res) {
  const { gameName, tagLine, region = 'EUNE', count = 20 } = req.query;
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

    const matchCount = Math.min(Number(count) || 20, 40);
    const idsUrl = `https://${regionalRouting}.api.riotgames.com/lol/match/v5/matches/by-puuid/${puuid}/ids?queue=420&start=0&count=${matchCount}`;
    const idsRes = await fetch(idsUrl, { headers });
    if (!idsRes.ok) {
      return res.status(idsRes.status).json({ error: `Błąd listy meczów (status ${idsRes.status}).` });
    }
    const matchIds = await idsRes.json();

    const createEmptyBucket = () => ({
      wins: 0,
      games: 0,
      kills: 0,
      deaths: 0,
      assists: 0,
    });

    const roles = {
      TOP: createEmptyBucket(),
      JUNGLE: createEmptyBucket(),
      MIDDLE: createEmptyBucket(),
      BOTTOM: createEmptyBucket(),
      UTILITY: createEmptyBucket(),
    };

    const champions = {};
    let totalWins = 0;
    let totalGames = 0;
    let totalKills = 0;
    let totalDeaths = 0;
    let totalAssists = 0;

    // Mniejszy chunk + pauza, żeby nie wpaść w limit 429 Riotu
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
        if (match.info.gameDuration < 300) continue;

        const me = match.info.participants.find((p) => p.puuid === puuid);
        if (!me) continue;

        const pos = me.teamPosition;
        const champ = me.championName || 'Unknown';
        const k = me.kills || 0;
        const d = me.deaths || 0;
        const a = me.assists || 0;
        const w = me.win ? 1 : 0;

        if (roles[pos]) {
          roles[pos].games += 1;
          roles[pos].wins += w;
          roles[pos].kills += k;
          roles[pos].deaths += d;
          roles[pos].assists += a;
        }

        if (!champions[champ]) {
          champions[champ] = createEmptyBucket();
        }
        champions[champ].games += 1;
        champions[champ].wins += w;
        champions[champ].kills += k;
        champions[champ].deaths += d;
        champions[champ].assists += a;

        totalGames += 1;
        totalWins += w;
        totalKills += k;
        totalDeaths += d;
        totalAssists += a;
      }

      if (i + chunkSize < matchIds.length) {
        await sleep(350);
      }
    }

    return res.status(200).json({
      riotId: `${gameName}#${tagLine}`,
      region,
      totalWins,
      totalGames,
      totalKills,
      totalDeaths,
      totalAssists,
      roles,
      champions,
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
};
