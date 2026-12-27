import mongoose from 'mongoose';
import type { ParamsDictionary, RequestHandler } from 'express-serve-static-core';
import Session, { type SessionDocument, type SessionMatch, type SessionPlayer, type MatchScore, type PlayerField, type PlayFormat } from './session.model.js';
import User, { type UserDocument } from '../users/user.model.js';
import glicko2 from 'glicko2';

interface StartSessionBody {
    title: string;
    numCourts: number;
    isDoubles: boolean;
    playerNames: string;
}

interface EndMatchBody {
    sessionId: string;
    matchId: string;
    winnerName?: string;
    winnerTeam?: 'team1' | 'team2';
    score?: Partial<MatchScore>;
}

interface SessionPlayerBody {
    sessionId: string;
    username: string;
}

interface ReplacePlayerBody {
    sessionId: string;
    matchId: string;
    field: PlayerField;
    replacementUsername: string;
}

interface EndSessionBody {
    sessionId: string;
}

interface RatingPlayer {
    username: string;
    user: UserDocument | null;
    session: SessionDocument;
    rating: number;
    rd: number;
    vol: number;
    isWinner: boolean;
    newRd?: number;
    newVol?: number;
}

interface RatingStats {
    rating: number;
    rd: number;
    vol: number;
}

const getErrorMessage = (error: unknown): string => error instanceof Error ? error.message : 'Unknown error';

// Because badminton is life, and ratings are just numbers
const ranking = new glicko2.Glicko2({ tau: 0.5, rating: 1500, rd: 350, vol: 0.06 });

const selectClosestByRating = (players: SessionPlayer[], basePlayer: SessionPlayer, sampleSize = 4): number => {
    const pool = players.slice(0, Math.min(sampleSize, players.length));
    let bestIndex = 0;
    let bestDiff = Math.abs(pool[0].rating - basePlayer.rating);

    for (let i = 1; i < pool.length; i += 1) {
        const diff = Math.abs(pool[i].rating - basePlayer.rating);
        if (diff < bestDiff) {
            bestDiff = diff;
            bestIndex = i;
        }
    }

    return bestIndex;
};

const buildMatches = (players: SessionPlayer[], numCourts: number, isDoubles: boolean): SessionMatch[] => {
    const neededPlayers = isDoubles ? 4 : 2;
    const sortedPlayers = [...players].sort((a, b) => {
        const joinedA = a.joinedAt ? new Date(a.joinedAt).getTime() : 0;
        const joinedB = b.joinedAt ? new Date(b.joinedAt).getTime() : 0;
        return joinedA - joinedB || a.rating - b.rating;
    });
    const matches = [];
    let court = 1;

    while (sortedPlayers.length >= neededPlayers && court <= numCourts) {
        const firstPlayer = sortedPlayers.shift();
        if (!firstPlayer) break;
        const matchPlayers = [firstPlayer];
        const remaining = sortedPlayers;

        if (isDoubles) {
            if (remaining.length < 3) break;
            const partnerIndex = selectClosestByRating(remaining, matchPlayers[0]!, 4);
            matchPlayers.push(...remaining.splice(partnerIndex, 1));
            matchPlayers.push(...remaining.splice(0, 2));
        } else {
            if (remaining.length < 1) break;
            const partnerIndex = selectClosestByRating(remaining, matchPlayers[0]!, 4);
            matchPlayers.push(...remaining.splice(partnerIndex, 1));
        }

        const match: SessionMatch = {
            player1: matchPlayers[0]!.username,
            player2: matchPlayers[1]!.username,
            court,
            isDoubles,
            status: 'ongoing',
            startTime: new Date(),
            score: {
                team1: 0,
                team2: 0
            },
            matchId: `match_${Date.now()}_${court}`
        };

        if (isDoubles) {
            match.player3 = matchPlayers[2]!.username;
            match.player4 = matchPlayers[3]!.username;
        }

        matches.push(match);
        court += 1;
    }

    return matches;
};

const findSessionPlayer = (session: SessionDocument, username: string): SessionPlayer | undefined => session.players.find((player) => player.username === username);

const createPlayerObject = async (name: string): Promise<SessionPlayer> => {
    const user = await User.findOne({ username: name, isDeleted: { $ne: true } });
    return {
        username: name,
        isGuest: !user,
        rating: user ? user.rating : 1500,
        rd: user ? user.rd : 350,
        vol: user ? user.vol : 0.06,
        joinedAt: new Date()
    };
};

const getQueuePlayers = (session: SessionDocument): SessionPlayer[] => {
    const assigned = session.matches
        .filter((match) => match.status !== 'finished')
        .flatMap((match) => [match.player1, match.player2, match.player3, match.player4])
        .filter((username): username is string => Boolean(username));
    return session.players.filter((player) => !assigned.includes(player.username));
};

const getTeamStats = (players: RatingPlayer[]): RatingStats => {
    const count = players.length;
    return {
        rating: players.reduce((sum, p) => sum + p.rating, 0) / count,
        rd: players.reduce((sum, p) => sum + p.rd, 0) / count,
        vol: players.reduce((sum, p) => sum + p.vol, 0) / count
    };
};

const applyRatingDelta = async (playerRecord: RatingPlayer, delta: number, opponentNames: string[]): Promise<void> => {
    const sessionPlayer = findSessionPlayer(playerRecord.session, playerRecord.username);
    const destination = playerRecord.user ?? sessionPlayer;

    if (!destination) return;

    const beforeRating = destination.rating;
    const newRating = Math.round(beforeRating + delta);

    if (playerRecord.user) {
        playerRecord.user.matchHistory.push({
            opponent: opponentNames.join(' & '),
            isWin: playerRecord.isWinner,
            eloBefore: beforeRating,
            eloAfter: newRating,
            matchDate: new Date()
        });
        playerRecord.user.rating = newRating;
        playerRecord.user.rd = playerRecord.newRd ?? playerRecord.rd;
        playerRecord.user.vol = playerRecord.newVol ?? playerRecord.vol;
        await playerRecord.user.save();
    } else if (sessionPlayer) {
        destination.rating = newRating;
        sessionPlayer.rd = playerRecord.newRd ?? playerRecord.rd;
        sessionPlayer.vol = playerRecord.newVol ?? playerRecord.vol;
    }
};

export const updateMatchRatings = async (
    session: SessionDocument,
    winnerNames: string[],
    loserNames: string[]
): Promise<void> => {
    const loadRatingPlayers = async (usernames: string[], isWinner: boolean): Promise<RatingPlayer[]> =>
        Promise.all(usernames.map(async (username): Promise<RatingPlayer> => {
            const user = await User.findOne({ username, isDeleted: { $ne: true } });
            const sessionPlayer = findSessionPlayer(session, username);
            return {
                username,
                user,
                session,
                rating: user ? user.rating : sessionPlayer?.rating ?? 1500,
                rd: user ? user.rd : sessionPlayer?.rd ?? 350,
                vol: user ? user.vol : sessionPlayer?.vol ?? 0.06,
                isWinner
            };
        }));

    const winnerPlayers = await loadRatingPlayers(winnerNames, true);
    const loserPlayers = await loadRatingPlayers(loserNames, false);
    const winnerStats = getTeamStats(winnerPlayers);
    const loserStats = getTeamStats(loserPlayers);
    const winnerGlicko = ranking.makePlayer(winnerStats.rating, winnerStats.rd, winnerStats.vol);
    const loserGlicko = ranking.makePlayer(loserStats.rating, loserStats.rd, loserStats.vol);
    ranking.updateRatings([[winnerGlicko, loserGlicko, 1]]);

    const winnerDelta = winnerGlicko.getRating() - winnerStats.rating;
    const loserDelta = loserGlicko.getRating() - loserStats.rating;
    for (const winner of winnerPlayers) {
        winner.newRd = winnerGlicko.getRd();
        winner.newVol = winnerGlicko.getVol();
        await applyRatingDelta(winner, winnerDelta, loserNames);
    }
    for (const loser of loserPlayers) {
        loser.newRd = loserGlicko.getRd();
        loser.newVol = loserGlicko.getVol();
        await applyRatingDelta(loser, loserDelta, winnerNames);
    }
};

export const getFreeCourts = (session: SessionDocument): number[] => {
    const busyCourts = session.matches.filter((m) => m.status !== 'finished').map((m) => m.court);
    return Array.from({ length: session.numCourts }, (_, i) => i + 1).filter((court) => !busyCourts.includes(court));
};

interface RecentPairHistory {
    playedTogether: Set<string>;
    wereTeammates: Set<string>;
}

const getRecentPlayerPairs = (session: SessionDocument): RecentPairHistory => {
    const recentMatches = session.matches
        .filter((match) => match.status === 'finished')
        .sort((a, b) => new Date(b.finishedAt ?? b.startTime ?? 0).getTime() - new Date(a.finishedAt ?? a.startTime ?? 0).getTime())
        .slice(0, 3);
    const history: RecentPairHistory = {
        playedTogether: new Set(),
        wereTeammates: new Set()
    };
    if (recentMatches.length < 3) return history;
    const pairKey = (first: string, second: string) => [first, second].sort().join('\u0000');
    for (const match of recentMatches) {
        const players = [match.player1, match.player2, match.player3, match.player4]
            .filter((username): username is string => Boolean(username));
        for (let first = 0; first < players.length - 1; first += 1) {
            for (let second = first + 1; second < players.length; second += 1) {
                history.playedTogether.add(pairKey(players[first]!, players[second]!));
            }
        }
        const teams = match.isDoubles
            ? [[match.player1, match.player2], [match.player3, match.player4]]
            : [];
        for (const [first, second] of teams) {
            if (first && second) history.wereTeammates.add(pairKey(first, second));
        }
    }
    return history;
};

const choosePlayersForMatch = (
    eligiblePlayers: SessionPlayer[],
    neededPlayers: number,
    recentPairs: RecentPairHistory,
    isDoubles: boolean,
    canWaitForAnotherMatch: boolean
): { players: SessionPlayer[]; awaitingNextFinish: boolean } | null => {
    const candidates = eligiblePlayers.slice(0, 14);
    if (candidates.length < neededPlayers) return null;

    const pairKey = (first: SessionPlayer, second: SessionPlayer) =>
        [first.username, second.username].sort().join('\u0000');

    if (!isDoubles) {
        let bestPair: SessionPlayer[] | null = null;
        let fewestRepeats = Number.POSITIVE_INFINITY;
        for (let first = 0; first < candidates.length - 1; first += 1) {
            for (let second = first + 1; second < candidates.length; second += 1) {
                const players = [candidates[first]!, candidates[second]!];
                const repeats = Number(recentPairs.playedTogether.has(pairKey(players[0]!, players[1]!)));
                if (repeats < fewestRepeats) {
                    bestPair = players;
                    fewestRepeats = repeats;
                }
            }
        }
        if (!bestPair) return null;
        return {
            players: bestPair,
            awaitingNextFinish: canWaitForAnotherMatch && fewestRepeats > 0
        };
    }

    let bestSelection: SessionPlayer[] | null = null;
    let bestScore = Number.POSITIVE_INFINITY;
    let bestRecentPairCount = 0;
    for (let first = 0; first < candidates.length - 3; first += 1) {
        for (let second = first + 1; second < candidates.length - 2; second += 1) {
            for (let third = second + 1; third < candidates.length - 1; third += 1) {
                for (let fourth = third + 1; fourth < candidates.length; fourth += 1) {
                    const group = [candidates[first]!, candidates[second]!, candidates[third]!, candidates[fourth]!];
                    let recentPairCount = 0;
                    for (let left = 0; left < group.length - 1; left += 1) {
                        for (let right = left + 1; right < group.length; right += 1) {
                            if (recentPairs.playedTogether.has(pairKey(group[left]!, group[right]!))) {
                                recentPairCount += 1;
                            }
                        }
                    }

                    const teamArrangements = [
                        [group[0]!, group[1]!, group[2]!, group[3]!],
                        [group[0]!, group[2]!, group[1]!, group[3]!],
                        [group[0]!, group[3]!, group[1]!, group[2]!]
                    ];
                    for (const arrangement of teamArrangements) {
                        const teammateRepeats =
                            Number(recentPairs.wereTeammates.has(pairKey(arrangement[0]!, arrangement[1]!))) +
                            Number(recentPairs.wereTeammates.has(pairKey(arrangement[2]!, arrangement[3]!)));
                        const score = recentPairCount + teammateRepeats * 2;
                        if (score < bestScore) {
                            bestSelection = arrangement;
                            bestScore = score;
                            bestRecentPairCount = recentPairCount;
                        }
                    }
                }
            }
        }
    }

    if (!bestSelection) return null;
    return {
        players: bestSelection,
        awaitingNextFinish: canWaitForAnotherMatch && bestRecentPairCount >= 4
    };
};

export const buildWaitingMatches = (
    players: SessionPlayer[],
    freeCourts: number[],
    session: SessionDocument,
    proposed = false,
    waitAlreadyUsedOnCourts: ReadonlySet<number> = new Set()
): SessionMatch[] => {
    const sortedPlayers = [...players].sort((a, b) => {
        const joinedA = a.joinedAt ? new Date(a.joinedAt).getTime() : 0;
        const joinedB = b.joinedAt ? new Date(b.joinedAt).getTime() : 0;
        return joinedA - joinedB || a.rating - b.rating;
    });
    const initialPlayersByFormat = new Map<PlayFormat, SessionPlayer[]>();
    for (const court of freeCourts) {
        const format = session.courtFormats[court - 1] ?? (session.isDoubles ? 'doubles' : 'singles');
        if (!initialPlayersByFormat.has(format)) {
            initialPlayersByFormat.set(format, sortedPlayers.filter((player) =>
                !session.courtFormats.length || player.preferredFormat === format
            ));
        }
    }
    const newMatches = [];
    const hasCourtPreferences = session.courtFormats.length > 0;
    const recentPairs = getRecentPlayerPairs(session);

    for (const court of freeCourts) {
        const format: PlayFormat = session.courtFormats[court - 1] ?? (session.isDoubles ? 'doubles' : 'singles');
        const isDoubles = format === 'doubles';
        const neededPlayers = isDoubles ? 4 : 2;
        const sameFormatCourts = freeCourts.filter((freeCourt) =>
            (session.courtFormats[freeCourt - 1] ?? (session.isDoubles ? 'doubles' : 'singles')) === format
        );
        const courtOrder = sameFormatCourts.indexOf(court);
        const initialEligiblePlayers = initialPlayersByFormat.get(format) ?? [];
        const preferredPlayers = initialEligiblePlayers.filter((_, index) =>
            index % sameFormatCourts.length === courtOrder
        );
        const preferredSet = new Set(preferredPlayers);
        const canWaitForAnotherMatch = proposed && session.matches.some((match) =>
            !waitAlreadyUsedOnCourts.has(court) &&
            match.status === 'ongoing' &&
            [match.player1, match.player2, match.player3, match.player4].some((username) => {
                if (!username) return false;
                const player = session.players.find((sessionPlayer) => sessionPlayer.username === username);
                return Boolean(player && (!hasCourtPreferences || player.preferredFormat === format));
            })
        );
        const getEligiblePlayers = () => sortedPlayers.filter((player) =>
            !hasCourtPreferences || player.preferredFormat === format
        );
        const eligiblePlayers = getEligiblePlayers();
        const balancedEligiblePlayers = [
            ...preferredPlayers.filter((player) => eligiblePlayers.includes(player)),
            ...eligiblePlayers.filter((player) => !preferredSet.has(player))
        ];
        const chosen = choosePlayersForMatch(
            balancedEligiblePlayers,
            neededPlayers,
            proposed ? recentPairs : { playedTogether: new Set(), wereTeammates: new Set() },
            isDoubles,
            canWaitForAnotherMatch
        );
        if (!chosen) continue;
        const matchPlayers = chosen.players;
        matchPlayers.forEach((player) => sortedPlayers.splice(sortedPlayers.indexOf(player), 1));

        const match: SessionMatch = {
            player1: matchPlayers[0]!.username,
            player2: matchPlayers[1]!.username,
            court,
            isDoubles,
            status: proposed ? 'proposed' : 'ongoing',
            awaitingNextFinish: chosen.awaitingNextFinish,
            manualOverride: false,
            ...(proposed ? {} : { startTime: new Date() }),
            score: {
                team1: 0,
                team2: 0
            },
            matchId: `match_${Date.now()}_${court}`
        };

        if (isDoubles) {
            match.player3 = matchPlayers[2]!.username;
            match.player4 = matchPlayers[3]!.username;
        }

        newMatches.push(match);
    }

    return newMatches;
};

export const startSession: RequestHandler<ParamsDictionary, unknown, StartSessionBody> = async (req, res) => {
    try {
        const { title, numCourts, isDoubles, playerNames } = req.body;
        const nameArray = playerNames.split(',').map((name) => name.trim()).filter(Boolean);

        if (nameArray.length < (isDoubles ? 4 : 2)) {
            return res.status(400).json({ error: `Please enter at least ${isDoubles ? 4 : 2} player names.` });
        }

        await Session.updateMany({ adminId: req.user.id, isActive: true }, { $set: { isActive: false } });

        const playerObjects = await Promise.all(nameArray.map(async (name): Promise<SessionPlayer> => {
            const user = await User.findOne({ username: name, isDeleted: { $ne: true } });
            return {
                username: name,
                isGuest: !user,
                rating: user ? user.rating : 1500,
                rd: user ? user.rd : 350,
                vol: user ? user.vol : 0.06,
                joinedAt: new Date()
            };
        }));

        const matches = buildMatches(playerObjects, numCourts, isDoubles);

        const newSession = new Session({
            title,
            numCourts,
            isDoubles,
            adminId: new mongoose.Types.ObjectId(req.user.id),
            players: playerObjects,
            matches,
            isActive: matches.length > 0,
            status: 'active'
        });

        await newSession.save();
        res.status(201).json(newSession);
    } catch (err) {
        console.error('START SESSION ERROR:', err);
        res.status(500).json({ error: getErrorMessage(err) });
    }
};

export const endMatch: RequestHandler<ParamsDictionary, unknown, EndMatchBody> = async (req, res) => {
    try {
        const { sessionId, matchId, winnerName, winnerTeam, score } = req.body;
        const session = await Session.findById(sessionId);

        if (!session) {
            return res.status(404).json({ error: 'Session not found' });
        }

        if (session.adminId.toString() !== req.user.id) {
            return res.status(403).json({ error: 'Forbidden' });
        }

        let match = session.matches.find((m) => m.matchId === matchId);

        if (!match) {
            return res.status(404).json({ error: 'Match not found' });
        }

        if (match.status !== 'ongoing') {
            return res.status(400).json({ error: 'Only a live match can be ended' });
        }

        const requiredPlayers = (match.isDoubles ?? session.isDoubles)
            ? [match.player1, match.player2, match.player3, match.player4]
            : [match.player1, match.player2];
        if (requiredPlayers.some((player) => !player)) {
            return res.status(400).json({ error: 'Cannot finish a match with a vacant player spot. Fill all required slots before ending the match.' });
        }

        const teamOnePlayers = [match.player1, match.player2].filter((player): player is string => Boolean(player));
        const teamTwoPlayers = [match.player3, match.player4].filter((player): player is string => Boolean(player));
        const isDoublesMatch = teamTwoPlayers.length === 2;
        if (isDoublesMatch && !winnerTeam) {
            return res.status(400).json({ error: 'Select the winning team' });
        }
        if (!isDoublesMatch && (!winnerName || !teamOnePlayers.includes(winnerName))) {
            return res.status(400).json({ error: 'Select a valid winning player' });
        }

        const winnerNames = isDoublesMatch
            ? (winnerTeam === 'team2' ? teamTwoPlayers : teamOnePlayers)
            : [winnerName!];
        const loserNames = isDoublesMatch
            ? (winnerTeam === 'team2' ? teamOnePlayers : teamTwoPlayers)
            : (winnerName === match.player1 ? [match.player2!] : [match.player1!]);

        await updateMatchRatings(session, winnerNames, loserNames);

        match.status = 'finished';
        match.finishedAt = new Date();
        match.winner = winnerNames.join(' & ');
        match.winnerTeam = match.player3 && match.player4 ? winnerTeam : winnerName;
        if (score) {
            match.score = { ...match.score, ...score };
        }

        const finishedPlayers = [match.player1, match.player2, match.player3, match.player4].filter((player): player is string => Boolean(player));
        session.players.forEach((player) => {
            if (finishedPlayers.includes(player.username)) {
                player.joinedAt = new Date();
            }
        });

        const waitingPlayers = getQueuePlayers(session);

        const freeCourts = getFreeCourts(session);
        const newMatches = buildWaitingMatches(waitingPlayers, freeCourts, session);
        if (newMatches.length > 0) {
            session.matches.push(...newMatches);
        }

        const hasOngoing = session.matches.some((m) => m.status === 'ongoing');
        const hasWaitingPlayers = waitingPlayers.length > 0;
        session.isActive = hasOngoing || hasWaitingPlayers;

        await session.save();

        res.json({ message: 'Match ended', session });
    } catch (err) {
        console.error('END MATCH ERROR:', err);
        res.status(500).json({ error: getErrorMessage(err) });
    }
};

export const addPlayerToSession: RequestHandler<ParamsDictionary, unknown, SessionPlayerBody> = async (req, res) => {
    try {
        const { sessionId, username } = req.body;
        if (!username) {
            return res.status(400).json({ error: 'Username is required' });
        }

        const session = await Session.findById(sessionId);
        if (!session) {
            return res.status(404).json({ error: 'Session not found' });
        }

        if (session.adminId.toString() !== req.user.id) {
            return res.status(403).json({ error: 'Forbidden' });
        }

        if (session.players.some((player) => player.username === username)) {
            return res.status(400).json({ error: 'Player already in session' });
        }

        const newPlayer = await createPlayerObject(username);
        session.players.push(newPlayer);

        const waitingPlayers = getQueuePlayers(session);
        const freeCourts = getFreeCourts(session);
        const newMatches = buildWaitingMatches(waitingPlayers, freeCourts, session);
        if (newMatches.length > 0) {
            session.matches.push(...newMatches);
        }

        const hasOngoing = session.matches.some((m) => m.status === 'ongoing');
        session.isActive = hasOngoing || waitingPlayers.length > 0;

        await session.save();
        res.json({ message: 'Player added', session });
    } catch (err) {
        console.error('ADD PLAYER ERROR:', err);
        res.status(500).json({ error: getErrorMessage(err) });
    }
};

export const removePlayerFromSession: RequestHandler<ParamsDictionary, unknown, SessionPlayerBody> = async (req, res) => {
    try {
        const { sessionId, username } = req.body;
        if (!username) {
            return res.status(400).json({ error: 'Username is required' });
        }

        const session = await Session.findById(sessionId);
        if (!session) {
            return res.status(404).json({ error: 'Session not found' });
        }

        if (session.adminId.toString() !== req.user.id) {
            return res.status(403).json({ error: 'Forbidden' });
        }

        if (!session.players.some((player) => player.username === username)) {
            return res.status(404).json({ error: 'Player not found in session' });
        }

        session.matches.forEach((match) => {
            if (match.status === 'finished') return;
            (['player1', 'player2', 'player3', 'player4'] as PlayerField[]).forEach((field) => {
                if (match[field] === username) {
                    match[field] = undefined;
                }
            });
        });

        session.players = session.players.filter((player) => player.username !== username);

        const waitingPlayers = getQueuePlayers(session);
        const freeCourts = getFreeCourts(session);
        const newMatches = buildWaitingMatches(waitingPlayers, freeCourts, session);
        if (newMatches.length > 0) {
            session.matches.push(...newMatches);
        }

        const hasOngoing = session.matches.some((m) => m.status === 'ongoing');
        session.isActive = hasOngoing || waitingPlayers.length > 0;

        await session.save();
        res.json({ message: 'Player removed', session });
    } catch (err) {
        console.error('REMOVE PLAYER ERROR:', err);
        res.status(500).json({ error: getErrorMessage(err) });
    }
};

export const replaceMatchPlayer: RequestHandler<ParamsDictionary, unknown, ReplacePlayerBody> = async (req, res) => {
    try {
        const { sessionId, matchId, field, replacementUsername } = req.body;
        if (!field || !replacementUsername) {
            return res.status(400).json({ error: 'Both field and replacementUsername are required' });
        }

        const allowedFields: PlayerField[] = ['player1', 'player2', 'player3', 'player4'];
        if (!allowedFields.includes(field)) {
            return res.status(400).json({ error: 'Invalid match field' });
        }

        const session = await Session.findById(sessionId);
        if (!session) {
            return res.status(404).json({ error: 'Session not found' });
        }

        if (session.adminId.toString() !== req.user.id) {
            return res.status(403).json({ error: 'Forbidden' });
        }

        const match = session.matches.find((m) => m.matchId === matchId);
        if (!match) {
            return res.status(404).json({ error: 'Match not found' });
        }
        if (match.status === 'finished') {
            return res.status(400).json({ error: 'Finished matches cannot be edited' });
        }

        const queuePlayers = getQueuePlayers(session).map((player) => player.username);
        const existingPlayer = session.players.some((player) => player.username === replacementUsername);
        const currentPlayer = match[field];
        const courtFormat = session.courtFormats[match.court - 1];
        const isDoublesMatch = match.isDoubles ?? (courtFormat ? courtFormat === 'doubles' : session.isDoubles);
        const matchFormat: PlayFormat = isDoublesMatch ? 'doubles' : 'singles';

        if (replacementUsername === currentPlayer) {
            return res.status(400).json({ error: 'Replacement must be a different player' });
        }

        const replacementPlayer = session.players.find((player) => player.username === replacementUsername);
        if (replacementPlayer?.preferredFormat && replacementPlayer.preferredFormat !== matchFormat) {
            return res.status(400).json({ error: `${replacementUsername} prefers ${replacementPlayer.preferredFormat} and cannot be assigned to this ${matchFormat} match` });
        }

        if (!queuePlayers.includes(replacementUsername) && existingPlayer) {
            return res.status(400).json({ error: 'Replacement player must be waiting in the queue or be a new name' });
        }

        if (!queuePlayers.includes(replacementUsername) && !existingPlayer) {
            const newPlayer = await createPlayerObject(replacementUsername);
            session.players.push(newPlayer);
        }

        match[field] = replacementUsername;

        if (currentPlayer) {
            session.players = session.players.filter((player) => player.username !== currentPlayer);
        }

        const waitingPlayers = getQueuePlayers(session);
        const freeCourts = getFreeCourts(session);
        const newMatches = buildWaitingMatches(waitingPlayers, freeCourts, session);
        if (newMatches.length > 0) {
            session.matches.push(...newMatches);
        }

        const hasOngoing = session.matches.some((m) => m.status === 'ongoing');
        session.isActive = hasOngoing || waitingPlayers.length > 0;

        await session.save();
        res.json({ message: 'Player replaced', session });
    } catch (err) {
        console.error('REPLACE PLAYER ERROR:', err);
        res.status(500).json({ error: getErrorMessage(err) });
    }
};

export const endSession: RequestHandler<ParamsDictionary, unknown, EndSessionBody> = async (req, res) => {
    try {
        const { sessionId } = req.body;
        const session = await Session.findById(sessionId);

        if (!session) {
            return res.status(404).json({ error: 'Session not found' });
        }

        if (session.adminId.toString() !== req.user.id) {
            return res.status(403).json({ error: 'Forbidden' });
        }

        session.isActive = false;
        session.status = 'completed';
        session.endedAt = new Date();
        await session.save();

        res.json({ message: 'Session closed', session });
    } catch (err) {
        console.error('END SESSION ERROR:', err);
        res.status(500).json({ error: getErrorMessage(err) });
    }
};