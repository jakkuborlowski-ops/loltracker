export default async function handler(req, res) {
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
    // 1. Pobierz PUUID po Riot ID
    const accountUrl = `https://${regionalRouting}.api.riotgames.com/riot/account/v1/accounts/by-riot-id/${encodeURIComponent(gameName)}/${encodeURIComponent(tagLine)}`;
    const accRes = await fetch(accountUrl, { headers });
    if (!accRes.ok) {
      return res.status(accRes.status).json({ error: `Nie znaleziono konta ${gameName}#${tagLine} (status ${accRes.status}).` });
    }
    const { puuid } = await accRes.json();

    // 2. Pobierz ID ostatnich meczów rankingowych (queue 420 = SoloQ, 440 = Flex)
    const matchCount = Math.min(Number(count) || 20, 40);
    const idsUrl = `https://${regionalRouting}.api.riotgames.com/lol/match/v5/matches/by-puuid/${puuid}/ids?queue=420&start=0&count=${matchCount}`;
    const idsRes = await fetch(idsUrl, { headers });
    if (!idsRes.ok) {
      return res.status(idsRes.status).json({ error: `Błąd pobierania listy meczów (status ${idsRes.status}).` });
    }
    const matchIds = await idsRes.json();

    // 3. Pobierz szczegóły meczów i zlicz role
    const roles = {
      TOP: { wins: 0, games: 0 },
      JUNGLE: { wins: 0, games: 0 },
      MIDDLE: { wins: 0, games: 0 },
      BOTTOM: { wins: 0, games: 0 },
      UTILITY: { wins: 0, games: 0 },
    };

    let totalWins = 0;
    let totalGames = 0;

    // Pobieranie równoległe (małe paczki, żeby nie wbić rate limitu)
    const chunkSize = 5;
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
        // Pomijaj remaki (gry poniżej 5 min)
        if (match.info.gameDuration < 300) continue;

        const me = match.info.participants.find((p) => p.puuid === puuid);
        if (!me) continue;

        const pos = me.teamPosition;
        if (roles[pos]) {
          roles[pos].games += 1;
          if (me.win) roles[pos].wins += 1;
        }
        totalGames += 1;
        if (me.win) totalWins += 1;
      }
    }

    return res.status(200).json({
      riotId: `${gameName}#${tagLine}`,
      region,
      totalWins,
      totalGames,
      roles,
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}