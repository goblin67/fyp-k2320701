import { useState, useEffect, useCallback, useRef, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import type { LeaderboardRow, MatchHistoryEntry, MatchScore, PlayerField, SessionData, SessionMatch, UserStats, WinnerTeam } from '../../types/domain';
import OrganiserPanel from '../organiser/OrganiserPanel';
import type { Achievement, DashboardView } from './dashboard.types';
import ActiveMatchPage from './pages/ActiveMatchPage';
import AchievementsPage from './pages/AchievementsPage';
import LeaderboardPage from './pages/LeaderboardPage';
import MatchHistoryPage from './pages/MatchHistoryPage';
import OverviewPage from './pages/OverviewPage';
import SessionHistoryPage from './pages/SessionHistoryPage';
import SessionSummaryPage from './pages/SessionSummaryPage';
import SettingsPage from './pages/SettingsPage';

interface UserProfileResponse {
    username: string;
    bio?: string;
    loginDays?: string[];
    matchHistory?: MatchHistoryEntry[];
    completedMatches?: number;
    pointsFor?: number;
    pointsAgainst?: number;
}

interface SessionResponse {
    session: SessionData;
    message?: string;
    error?: string;
}

interface ErrorResponse {
    error?: string;
    msg?: string;
}

interface DashboardProps {
    onLogout: () => void;
    hasOrganiserAccess: boolean;
}

const getErrorMessage = (error: unknown): string => error instanceof Error ? error.message : 'An unexpected error occurred';

const readJson = async <T,>(response: Response): Promise<T> => response.json() as Promise<T>;

const Dashboard = ({ onLogout, hasOrganiserAccess }: DashboardProps) => {
    const [view, setView] = useState<DashboardView>('overview');
    const [isFirstLogin] = useState(() => localStorage.getItem('isFirstLogin') === 'true');
    const [showOrganiserPanel, setShowOrganiserPanel] = useState(false);
    const [showBetaAccess, setShowBetaAccess] = useState(false);
    const [userStats, setUserStats] = useState<UserStats>({ username: '', bio: '', loginDays: [], matchHistory: [], completedMatches: 0, pointsFor: 0, pointsAgainst: 0 });
    const [bioDraft, setBioDraft] = useState('');
    const [loading, setLoading] = useState(true);
    const [leaderboardRows, setLeaderboardRows] = useState<LeaderboardRow[]>([]);
    const [leaderboardLoading, setLeaderboardLoading] = useState(false);
    const [leaderboardError, setLeaderboardError] = useState('');
    const [currentPassword, setCurrentPassword] = useState('');
    const [newPassword, setNewPassword] = useState('');
    const [confirmNewPassword, setConfirmNewPassword] = useState('');
    const [deletePassword, setDeletePassword] = useState('');
    const [deleteConfirmation, setDeleteConfirmation] = useState('');
    const [accountActionError, setAccountActionError] = useState('');
    const [accountActionMessage, setAccountActionMessage] = useState('');
    const [accountActionBusy, setAccountActionBusy] = useState(false);
    const [activeSession, setActiveSession] = useState<SessionData | null>(null);
    const [selectedSession, setSelectedSession] = useState<SessionData | null>(null);
    const [sessionHistory, setSessionHistory] = useState<SessionData[]>([]);
    const [errorMessage, setErrorMessage] = useState('');
    const [matchTimer, setMatchTimer] = useState(0);
    const [selectedWinner, setSelectedWinner] = useState<Record<string, string>>({});
    const [matchScores, setMatchScores] = useState<Record<string, Partial<MatchScore>>>({});
    const [newPlayerName, setNewPlayerName] = useState('');
    const [replacementSelection, setReplacementSelection] = useState<Record<string, string>>({});
    const [endingMatchId, setEndingMatchId] = useState<string | null>(null);
    const [matchActionError, setMatchActionError] = useState('');

    const navigate = useNavigate();
    const authRedirecting = useRef(false);

    const API_URL = import.meta.env.VITE_BACKEND_URL;

    const redirectToLogin = useCallback(() => {
        if (authRedirecting.current) return;
        authRedirecting.current = true;
        const sessionId = selectedSession?._id ?? activeSession?._id;
        if (sessionId) sessionStorage.setItem('resumeSessionId', sessionId);
        onLogout();
        navigate('/auth?sessionExpired=1', { replace: true });
    }, [activeSession?._id, navigate, onLogout, selectedSession?._id]);

    const waitingQueue = activeSession?.players
        .filter((player) => !activeSession.matches.some((m) => m.status === 'ongoing' && [m.player1, m.player2, m.player3, m.player4].includes(player.username)))
        .sort((a, b) => {
            const aTime = new Date(a.joinedAt || activeSession?.createdAt || Date.now()).getTime();
            const bTime = new Date(b.joinedAt || activeSession?.createdAt || Date.now()).getTime();
            return aTime - bTime;
        }) || [];

    const queueWaitTime = (joinedAt?: string | Date) => {
        const start = new Date(joinedAt || activeSession?.createdAt || Date.now()).getTime();
        return formatTimer(Math.floor((Date.now() - start) / 1000));
    };

    const totalGames = userStats.matchHistory.length;
    const totalWins = userStats.matchHistory.filter((match) => match.isWin).length;
    const winRate = totalGames > 0 ? Math.round((totalWins / totalGames) * 100) : 0;
    const orderedMatchHistory = [...userStats.matchHistory].sort(
        (a, b) => new Date(a.matchDate).getTime() - new Date(b.matchDate).getTime()
    );
    const currentStreak = (() => {
        let streak = 0;
        for (let i = orderedMatchHistory.length - 1; i >= 0; i -= 1) {
            if (orderedMatchHistory[i].isWin) {
                streak += 1;
            } else if (streak > 0) {
                break;
            } else {
                streak -= 1;
                break;
            }
        }
        return streak;
    })();
    const streakLabel = currentStreak >= 0 ? `${currentStreak} Wins` : `${-currentStreak} Loss`;
    const playerMatchRecords = sessionHistory.flatMap((session) => session.matches.flatMap((match) => {
        if (match.status !== 'finished') return [];
        const isDoubles = match.isDoubles || Boolean(match.player3 || match.player4);
        const sideOne = isDoubles ? [match.player1, match.player2] : [match.player1];
        const sideTwo = isDoubles ? [match.player3, match.player4] : [match.player2];
        const playerSide = sideOne.some((name) => name?.toLowerCase() === userStats.username.toLowerCase())
            ? 1
            : sideTwo.some((name) => name?.toLowerCase() === userStats.username.toLowerCase()) ? 2 : 0;
        if (!playerSide) return [];
        const opponents = playerSide === 1 ? sideTwo : sideOne;
        const playedAt = match.startTime ?? match.finishedAt ?? session.scheduledAt ?? session.createdAt;
        return [{
            date: playedAt ? new Date(playedAt) : null,
            won: match.winner
                ? match.winner.split(' & ').some((name) => name.trim().toLowerCase() === userStats.username.toLowerCase())
                : match.winnerTeam
                    ? match.winnerTeam === `team${playerSide}`
                    : userStats.matchHistory.find((entry) =>
                        entry.opponent.toLowerCase() === opponents.filter(Boolean).join(' & ').toLowerCase() &&
                        new Date(entry.matchDate).getTime() === new Date(match.finishedAt ?? 0).getTime()
                    )?.isWin ?? false,
            pointsFor: playerSide === 1 ? match.score.team1 : match.score.team2,
            pointsAgainst: playerSide === 1 ? match.score.team2 : match.score.team1,
            durationMinutes: match.startTime && match.finishedAt
                ? (new Date(match.finishedAt).getTime() - new Date(match.startTime).getTime()) / 60_000
                : undefined,
            opponents: opponents.filter((name): name is string => Boolean(name)).sort().join(' & ')
        }];
    })).sort((a, b) => (a.date?.getTime() ?? 0) - (b.date?.getTime() ?? 0));
    const matchDates = userStats.matchHistory
        .map((match) => new Date(match.matchDate))
        .filter((date) => Number.isFinite(date.getTime()))
        .sort((a, b) => a.getTime() - b.getTime());
    const longestStreak = (won: boolean) => {
        let best = 0;
        let current = 0;
        orderedMatchHistory.forEach((match) => {
            current = match.isWin === won ? current + 1 : 0;
            best = Math.max(best, current);
        });
        return best;
    };
    const sameOpponentStreak = (() => {
        let best = 0;
        let current = 0;
        let previous = '';
        orderedMatchHistory.forEach((match) => {
            current = match.opponent === previous ? current + 1 : 1;
            previous = match.opponent;
            best = Math.max(best, current);
        });
        return best;
    })();
    const matchesByDay = new Map<string, number>();
    matchDates.forEach((date) => {
        const day = date.toISOString().slice(0, 10);
        matchesByDay.set(day, (matchesByDay.get(day) ?? 0) + 1);
    });
    const playAndLoginDays = [...matchesByDay.keys()]
        .filter((day) => userStats.loginDays.includes(day))
        .sort();
    let consecutivePlayLoginDays = 0;
    let currentPlayLoginDays = 0;
    playAndLoginDays.forEach((day, index) => {
        const previous = index > 0
            ? new Date(`${playAndLoginDays[index - 1]}T00:00:00Z`).getTime()
            : Number.NaN;
        const current = new Date(`${day}T00:00:00Z`).getTime();
        currentPlayLoginDays = index > 0 && current - previous === 86_400_000
            ? currentPlayLoginDays + 1
            : 1;
        consecutivePlayLoginDays = Math.max(consecutivePlayLoginDays, currentPlayLoginDays);
    });
    const daysBetween = (later: Date, earlier: Date) => Math.floor((later.getTime() - earlier.getTime()) / 86_400_000);
    const longestAbsenceReturn = matchDates.some((date, index) =>
        index > 0 && daysBetween(date, matchDates[index - 1]!) >= 30
    );
    const addAchievement = (
        id: string, title: string, tagline: string, requirement: string, progress: number, target: number,
        available = true
    ) => ({ id, title, tagline, requirement, progress, target, available });
    const achievements: Achievement[] = [
        addAchievement('points-100', 'Baby Steps', 'You’re officially dangerous. Well, mostly to your own wrist.', 'Score 100 points', userStats.pointsFor, 100),
        addAchievement('points-1000', 'Point Factory', 'Look at you go! Your opponent is starting to question their life choices.', 'Score 1,000 points', userStats.pointsFor, 1000),
        addAchievement('points-5000', 'Feather Shredder', 'At this rate, the local goose population has filed a restraining order against you.', 'Score 5,000 points', userStats.pointsFor, 5000),
        addAchievement('points-10000', 'Legend of the Court', 'Absolute royalty. Please sign our racket (digital or otherwise).', 'Score 10,000 points', userStats.pointsFor, 10000),
        addAchievement('points-conceded-100', 'Generous Host', 'Giving points away like they’re party favors. So thoughtful of you!', 'Concede 100 points', userStats.pointsAgainst, 100),
        addAchievement('points-conceded-1000', 'Professional Retriever', 'You’ve spent more time picking the shuttlecock off the floor than actually playing. Cardio is cardio!', 'Concede 1,000 points', userStats.pointsAgainst, 1000),
        addAchievement('whitewash', 'Absolute Menace', 'Who hurt you? Leave some dignity for the rest of them.', 'Win a match 21-0', playerMatchRecords.some((match) => match.won && match.pointsFor === 21 && match.pointsAgainst === 0) ? 1 : 0, 1),
        addAchievement('close-win', 'Heart Attack Central', 'Unclench. You survived, but your blood pressure definitely didn’t.', 'Win by 2 points or fewer with both sides scoring at least 20', playerMatchRecords.some((match) => match.won && match.pointsFor >= 20 && match.pointsAgainst >= 20 && match.pointsFor - match.pointsAgainst <= 2) ? 1 : 0, 1),
        addAchievement('match-point-loss', 'Snatching Defeat from the Jaws of Victory', 'That victory practically packed its bags, then you slammed the door.', 'Lose after reaching match point (requires point-by-point scoring)', 0, 1, false),
        addAchievement('dawn-patrol', 'Dawn Patrol', 'The early bird gets the worm... or gets smoked by a guy named Dave who’s been playing since 1994.', 'Play your first match at 6:00 AM or earlier', playerMatchRecords[0]?.date && playerMatchRecords[0].date.getHours() <= 6 ? 1 : 0, 1),
        addAchievement('nocturnal-racket', 'Nocturnal Racket', 'Nothing says “healthy lifestyle” like aggressively smashing a feathered object at midnight.', 'Play a match past 10:00 PM', playerMatchRecords.some((match) => match.date && match.date.getHours() >= 22) ? 1 : 0, 1),
        addAchievement('three-matches-day', 'Glutton for Punishment', 'Your legs are writing a formal letter of complaint as we speak.', 'Play 3 matches in a single day', Math.max(0, ...matchesByDay.values()), 3),
        addAchievement('cone-status', 'Cone Status', 'At least a traffic cone provides a minor obstacle. You just provided scenery.', 'Lose a match while scoring fewer than 5 points', playerMatchRecords.some((match) => !match.won && match.pointsFor < 5) ? 1 : 0, 1),
        addAchievement('speedrun', 'Speedrun Any%', 'In and out. Faster than a microwave dinner. Was it even fun?', 'Play a match that lasts under 5 minutes', playerMatchRecords.some((match) => match.durationMinutes !== undefined && match.durationMinutes < 5) ? 1 : 0, 1),
        addAchievement('marathoner', 'Marathoner with a Racket', 'You came for a casual game and accidentally stumbled into a multi-hour psychological thriller.', 'Play a match lasting over 20 minutes', playerMatchRecords.some((match) => match.durationMinutes !== undefined && match.durationMinutes > 20) ? 1 : 0, 1),
        addAchievement('giant-slayer', 'Giant Slayer', 'David vs. Goliath—with a carbon-fiber frame.', 'Win against a higher-ranked opponent (historical opponent ratings are not tracked)', 0, 1, false),
        addAchievement('groundhog-day', 'Groundhog Day', 'Blink twice if you guys are actually best friends who refuse to speak to anyone else.', 'Play 5 matches in a row against the exact same opponent', sameOpponentStreak, 5),
        addAchievement('win-streak-5', 'On a Tear', 'Careful, your ego is starting to leak out of your gym bag.', 'Win 5 matches in a row', longestStreak(true), 5),
        addAchievement('loss-streak-5', 'Character Building', 'It’s not a losing streak, it’s an extensive research phase into what not to do.', 'Lose 5 matches in a row', longestStreak(false), 5),
        addAchievement('no-days-off', 'No Off Days', 'Do you ever sit on a couch, or is badminton your entire personality now?', 'Log in and play at least one match 7 days in a row', consecutivePlayLoginDays, 7),
        addAchievement('lazarus-return', 'The Lazarus Return', 'Look who decided to grace us with their presence. Did you remember which end of the racket to hold?', 'Play your first match after a 30+ day absence', longestAbsenceReturn ? 1 : 0, 1),
        addAchievement('influencer-mode', 'Influencer Mode', 'Looking sharp. Now let’s see if your drop shot matches.', 'Add a bio to your profile (avatar feature coming later)', userStats.bio.trim() ? 1 : 0, 1),
        addAchievement('first-login', 'First Login', 'You made it to the court. Now make it count.', 'Sign in to your account', userStats.loginDays.length ? 1 : 0, 1),
        addAchievement('first-match', 'First Match', 'No warm-up like the real thing.', 'Complete your first match', userStats.completedMatches, 1),
        addAchievement('first-win', 'First Win', 'The scoreboard knows your name.', 'Win your first match', totalWins, 1),
        addAchievement('matches-50', 'Another One Bites the Dust', 'Fifty matches. Still standing.', 'Complete 50 matches', userStats.completedMatches, 50)
    ].map((achievement) => ({
        ...achievement,
        unlocked: achievement.progress >= achievement.target,
        displayProgress: Math.min(achievement.progress, achievement.target)
    }));

    const isMatchComplete = (match: SessionMatch) => {
        if (!activeSession) return false;
        if (activeSession.isDoubles) {
            return Boolean(match.player1 && match.player2 && match.player3 && match.player4);
        }
        return Boolean(match.player1 && match.player2);
    };

    const fetchLeaderboard = async () => {
        setLeaderboardLoading(true);
        setLeaderboardError('');
        try {
            const token = localStorage.getItem('token');
            const res = await fetch(`${API_URL}/api/session/leaderboard`, {
                headers: { 'Authorization': `Bearer ${token}` }
            });

            if (!res.ok) {
                const errorData = await readJson<ErrorResponse>(res).catch((): ErrorResponse => ({}));
                throw new Error(errorData.error ?? 'Failed to load leaderboard');
            }

            const data = await readJson<LeaderboardRow[]>(res);
            setLeaderboardRows(Array.isArray(data) ? data : []);
        } catch (err) {
            console.error('Leaderboard fetch error:', err);
            setLeaderboardError('Could not load leaderboard.');
            setLeaderboardRows([]);
        } finally {
            setLeaderboardLoading(false);
        }
    };

    useEffect(() => {
        fetchData();
    }, []);

    useEffect(() => {
        localStorage.removeItem('isFirstLogin');
    }, []);

    useEffect(() => {
        const ongoingMatch = activeSession?.matches?.find((m) => m.status === 'ongoing');
        if (!ongoingMatch) {
            setMatchTimer(0);
            return;
        }

        const start = ongoingMatch.startTime ? new Date(ongoingMatch.startTime).getTime() : Date.now();
        const updateTimer = () => setMatchTimer(Math.floor((Date.now() - start) / 1000));

        updateTimer();
        const interval = setInterval(updateTimer, 1000);
        return () => clearInterval(interval);
    }, [activeSession]);

    const formatTimer = (seconds: number) => {
        const mins = Math.floor(seconds / 60);
        const secs = seconds % 60;
        return `${mins}:${secs.toString().padStart(2, '0')}`;
    };

    const fetchData = async () => {
        setErrorMessage('');
        try {
            const token = localStorage.getItem('token');
            if (!token) {
                navigate('/auth');
                return;
            }

            const userRes = await fetch(`${API_URL}/api/users/me`, {
                headers: { 'Authorization': `Bearer ${token}` }
            });

            if (userRes.ok) {
                const userData = await readJson<UserProfileResponse>(userRes);
                setUserStats({
                    username: userData.username || 'User',
                    bio: userData.bio ?? '',
                    loginDays: userData.loginDays ?? [],
                    matchHistory: userData.matchHistory || [],
                    completedMatches: userData.completedMatches ?? userData.matchHistory?.length ?? 0,
                    pointsFor: userData.pointsFor ?? 0,
                    pointsAgainst: userData.pointsAgainst ?? 0
                });
                setBioDraft(userData.bio ?? '');
            } else {
                setErrorMessage('Failed to load profile. Backend might be down.');
            }

            const sessionRes = await fetch(`${API_URL}/api/session/active`, {
                headers: { 'Authorization': `Bearer ${token}` }
            });

            if (sessionRes.ok) {
                const sessionData = await readJson<SessionData | null>(sessionRes);
                if (sessionData) {
                    setActiveSession(sessionData);
                    setView(sessionData.isActive ? 'active-match' : 'session-summary');
                } else {
                    setActiveSession(null);
                    setView('overview');
                }
            }

            const sessions = await fetchSessionHistory();
            const resumeSessionId = sessionStorage.getItem('resumeSessionId');
            if (resumeSessionId) {
                const resumeSession = sessions.find((session) => session._id === resumeSessionId);
                sessionStorage.removeItem('resumeSessionId');
                if (resumeSession) {
                    setSelectedSession(resumeSession);
                    setView('session-summary');
                }
            }
            await fetchLeaderboard();
        } catch (err) {
            console.error("Dashboard Fetch Error:", err);
            setErrorMessage('Connection lost. Please refresh or check backend logs.');
        } finally {
            setLoading(false);
        }
    };

    const handlePasswordChange = async (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        setAccountActionError('');
        setAccountActionMessage('');
        if (newPassword !== confirmNewPassword) {
            setAccountActionError('The new passwords do not match.');
            return;
        }

        setAccountActionBusy(true);
        try {
            const token = localStorage.getItem('token');
            if (!token) throw new Error('Your session has expired. Please log in again.');
            const response = await fetch(`${API_URL}/api/users/me/password`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${token}`
                },
                body: JSON.stringify({ currentPassword, newPassword })
            });
            const result = await readJson<ErrorResponse & { message?: string }>(response);
            if (!response.ok) throw new Error(result.error ?? 'Could not update password.');
            setCurrentPassword('');
            setNewPassword('');
            setConfirmNewPassword('');
            setAccountActionMessage(result.message ?? 'Password updated.');
        } catch (error) {
            setAccountActionError(getErrorMessage(error));
        } finally {
            setAccountActionBusy(false);
        }
    };

    const handleSaveBio = async (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        setAccountActionError('');
        setAccountActionMessage('');
        setAccountActionBusy(true);
        try {
            const response = await fetch(`${API_URL}/api/users/me/bio`, {
                method: 'PATCH',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `******'token')}`
                },
                body: JSON.stringify({ bio: bioDraft })
            });
            const result = await readJson<ErrorResponse & { bio?: string }>(response);
            if (!response.ok) throw new Error(result.error ?? 'Could not update your bio.');
            const savedBio = result.bio ?? '';
            setBioDraft(savedBio);
            setUserStats((current) => ({ ...current, bio: savedBio }));
            setAccountActionMessage('Your bio has been updated.');
        } catch (error) {
            setAccountActionError(getErrorMessage(error));
        } finally {
            setAccountActionBusy(false);
        }
    };

    const handleAccountExport = async () => {
        setAccountActionError('');
        setAccountActionMessage('');
        setAccountActionBusy(true);
        try {
            const token = localStorage.getItem('token');
            if (!token) throw new Error('Your session has expired. Please log in again.');
            const response = await fetch(`${API_URL}/api/users/me/export`, {
                headers: { 'Authorization': `Bearer ${token}` }
            });
            if (!response.ok) {
                const result = await readJson<ErrorResponse>(response);
                throw new Error(result.error ?? result.msg ?? 'Could not export account data.');
            }
            const downloadUrl = URL.createObjectURL(await response.blob());
            const link = document.createElement('a');
            link.href = downloadUrl;
            link.download = 'courtsync-account-data.json';
            document.body.append(link);
            link.click();
            link.remove();
            window.setTimeout(() => URL.revokeObjectURL(downloadUrl), 1000);
            setAccountActionMessage('Your account data export has been downloaded.');
        } catch (error) {
            setAccountActionError(getErrorMessage(error));
        } finally {
            setAccountActionBusy(false);
        }
    };

    const handleAccountDeletion = async (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        setAccountActionError('');
        setAccountActionMessage('');
        if (deleteConfirmation !== userStats.username) {
            setAccountActionError('Type your username exactly to confirm account deletion.');
            return;
        }
        if (!window.confirm('Delete your account? Past sessions and match results will remain under your username. This cannot be undone.')) return;

        setAccountActionBusy(true);
        try {
            const token = localStorage.getItem('token');
            if (!token) throw new Error('Your session has expired. Please log in again.');
            const response = await fetch(`${API_URL}/api/users/me`, {
                method: 'DELETE',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${token}`
                },
                body: JSON.stringify({ password: deletePassword, confirmation: deleteConfirmation })
            });
            const result = await readJson<ErrorResponse & { message?: string }>(response);
            if (!response.ok) throw new Error(result.error ?? 'Could not delete account.');
            onLogout();
            navigate('/auth');
        } catch (error) {
            setAccountActionError(getErrorMessage(error));
        } finally {
            setAccountActionBusy(false);
        }
    };

    const fetchSessionHistory = useCallback(async (): Promise<SessionData[]> => {
        try {
            if (!localStorage.getItem('token')) {
                redirectToLogin();
                return [];
            }
            const res = await fetch(`${API_URL}/api/session/history`, {
                headers: {
                    'Authorization': `Bearer ${localStorage.getItem('token')}`
                },
                cache: 'no-store'
            });
            if (res.status === 401) {
                redirectToLogin();
                return [];
            }
            if (res.ok) {
                const data = await readJson<SessionData[]>(res);
                const sessions = data || [];
                setSessionHistory(sessions);
                setSelectedSession((current) => current
                    ? sessions.find((session) => session._id === current._id) ?? current
                    : null);
                setActiveSession((current) => current
                    ? sessions.find((session) => session._id === current._id) ?? current
                    : null);
                return sessions;
            } else {
                throw new Error('Could not load your sessions.');
            }
        } catch (err) {
            console.error('Session history fetch error:', err);
            setErrorMessage(getErrorMessage(err));
            return [];
        }
    }, [API_URL, redirectToLogin]);

    useEffect(() => {
        if (view !== 'session-history') return;
        const interval = window.setInterval(() => void fetchSessionHistory(), 15000);
        return () => window.clearInterval(interval);
    }, [fetchSessionHistory, view]);

    const handleSessionSelect = async (sessionId: string) => {
        try {
            const res = await fetch(`${API_URL}/api/session/history`, {
                headers: {
                    'Authorization': `Bearer ${localStorage.getItem('token')}`
                },
                cache: 'no-store'
            });
            if (res.status === 401) {
                redirectToLogin();
                return;
            }
            if (!res.ok) throw new Error('Could not load session details.');
            const sessions = await readJson<SessionData[]>(res);
            const session = sessions.find((item) => item._id === sessionId);
            if (!session) throw new Error('This session is no longer available.');
            setSelectedSession(session);
            setView('session-summary');
        } catch (err) {
            console.error('Failed to load session details:', err);
            setErrorMessage(getErrorMessage(err));
        }
    };

    useEffect(() => {
        const viewedSession = selectedSession ?? activeSession;
        const sessionId = viewedSession?._id;
        if (view !== 'session-summary' || !sessionId ||
            (viewedSession.status !== 'active' && !viewedSession.isActive)) return;
        let refreshing = false;
        const refreshSession = async () => {
            if (refreshing) return;
            refreshing = true;
            try {
                await fetchSessionHistory();
            } finally {
                refreshing = false;
            }
        };
        void refreshSession();
        const interval = window.setInterval(() => void refreshSession(), 5000);
        return () => window.clearInterval(interval);
    }, [activeSession?._id, activeSession?.isActive, activeSession?.status, fetchSessionHistory, selectedSession?._id, selectedSession?.isActive, selectedSession?.status, view]);

    const handleEndMatch = async (match: SessionMatch) => {
        if (!activeSession) return;
        setMatchActionError('');
        const winner = selectedWinner[match.matchId];

        if (!winner) {
            setMatchActionError('Select a winner before finishing the match.');
            return;
        }

        setEndingMatchId(match.matchId);
        try {
            const currentScore = matchScores[match.matchId] ?? {};
            const payload: {
                sessionId: string;
                matchId: string;
                score: Partial<MatchScore>;
                winnerTeam?: WinnerTeam;
                winnerName?: string;
            } = {
                sessionId: activeSession._id,
                matchId: match.matchId,
                score: currentScore
            };

            if (match.player3 && match.player4) {
                if (winner !== 'team1' && winner !== 'team2') {
                    setMatchActionError('Select a valid winning team.');
                    return;
                }
                payload.winnerTeam = winner;
            } else {
                payload.winnerName = winner;
            }

            const res = await fetch(`${API_URL}/api/session/end`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${localStorage.getItem('token')}`
                },
                body: JSON.stringify(payload)
            });

            const data = await readJson<SessionResponse & ErrorResponse>(res);
            if (!res.ok) throw new Error(data.error ?? 'Failed to end match');
            setActiveSession(data.session);
            setView(data.session.isActive ? 'active-match' : 'session-summary');
        } catch (err) {
            setMatchActionError(getErrorMessage(err));
        } finally {
            setEndingMatchId(null);
        }
    };

    const handleEndSession = async () => {
        if (!activeSession) return;
        setMatchActionError('');
        setEndingMatchId('session');
        try {
            const res = await fetch(`${API_URL}/api/session/close`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${localStorage.getItem('token')}`
                },
                body: JSON.stringify({ sessionId: activeSession._id })
            });
            const data = await readJson<SessionResponse & ErrorResponse>(res);
            if (!res.ok) throw new Error(data.error ?? 'Failed to end session');
            setActiveSession(data.session);
            setView('session-summary');
        } catch (err) {
            setMatchActionError(getErrorMessage(err));
        } finally {
            setEndingMatchId(null);
        }
    };

    const handleAddPlayer = async () => {
        if (!activeSession) return;
        if (!newPlayerName.trim()) {
            setMatchActionError('Enter a name to add a player.');
            return;
        }

        setMatchActionError('');
        try {
            const res = await fetch(`${API_URL}/api/session/player/add`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${localStorage.getItem('token')}`
                },
                body: JSON.stringify({ sessionId: activeSession._id, username: newPlayerName.trim() })
            });
            const data = await readJson<SessionResponse & ErrorResponse>(res);
            if (!res.ok) throw new Error(data.error ?? 'Failed to add player');
            setActiveSession(data.session);
            setNewPlayerName('');
        } catch (err) {
            setMatchActionError(getErrorMessage(err));
        }
    };

    const handleRemoveQueuePlayer = async (username: string) => {
        if (!activeSession) return;
        setMatchActionError('');
        try {
            const res = await fetch(`${API_URL}/api/session/player/remove`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${localStorage.getItem('token')}`
                },
                body: JSON.stringify({ sessionId: activeSession._id, username })
            });
            const data = await readJson<SessionResponse & ErrorResponse>(res);
            if (!res.ok) throw new Error(data.error ?? 'Failed to remove player');
            setActiveSession(data.session);
        } catch (err) {
            setMatchActionError(getErrorMessage(err));
        }
    };

    const handleReplacePlayer = async (match: SessionMatch, field: PlayerField) => {
        if (!activeSession) return;
        const key = `${match.matchId}-${field}`;
        const replacementUsername = replacementSelection[key];

        if (!replacementUsername) {
            setMatchActionError('Select a replacement from the queue first.');
            return;
        }

        setMatchActionError('');
        try {
            const res = await fetch(`${API_URL}/api/session/player/replace`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${localStorage.getItem('token')}`
                },
                body: JSON.stringify({
                    sessionId: activeSession._id,
                    matchId: match.matchId,
                    field,
                    replacementUsername
                })
            });
            const data = await readJson<SessionResponse & ErrorResponse>(res);
            if (!res.ok) throw new Error(data.error ?? 'Failed to replace player');
            setActiveSession(data.session);
            setReplacementSelection((prev) => ({ ...prev, [key]: '' }));
        } catch (err) {
            setMatchActionError(getErrorMessage(err));
        }
    };

    const handleScoreChange = (matchId: string, field: keyof MatchScore, value: string) => {
        setMatchScores((prev) => ({
            ...prev,
            [matchId]: {
                ...prev[matchId],
                [field]: Number(value)
            }
        }));
    };

    const handleLogout = () => {
        localStorage.removeItem('token');
        onLogout();
        navigate('/auth');
    };

    const sessionToShow = selectedSession || activeSession;

    if (showOrganiserPanel) {
        return (
            <OrganiserPanel
                onLogout={onLogout}
                onBackToDashboard={() => setShowOrganiserPanel(false)}
            />
        );
    }

    if (loading) return <div style={{ color: 'white', textAlign: 'center', marginTop: '50px' }}>Connecting to CourtSync...</div>;

    return (
        <div className="dashboard-container">
            <style>
                {`
                .dashboard-container { position: relative; isolation: isolate; overflow: hidden; background: radial-gradient(ellipse at 82% 0%, rgba(98,215,223,.09), transparent 34rem), linear-gradient(90deg, transparent calc(50% - .5px), rgba(174,209,211,.035) 50%, transparent calc(50% + .5px)), #080d11; color: #e8edf2; min-height: 100vh; padding: 34px 20px; font-family: Inter, 'Segoe UI', sans-serif; }
                .dashboard-container::before { content: ''; position: absolute; z-index: -1; inset: 0; pointer-events: none; opacity: .14; background: linear-gradient(90deg, transparent 24.9%, rgba(174,209,211,.26) 25%, transparent 25.1%, transparent 74.9%, rgba(174,209,211,.26) 75%, transparent 75.1%), linear-gradient(0deg, transparent 49.9%, rgba(174,209,211,.24) 50%, transparent 50.1%); }
                .dash-card { background: rgba(11,17,21,.92); border: 1px solid rgba(190,215,222,.14); border-radius: 12px; padding: 25px; max-width: 1200px; margin: 0 auto; box-shadow: 0 24px 80px rgba(0,0,0,.32); backdrop-filter: blur(12px); }
                .dash-card > header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 26px; }
                .dash-card > nav { display: flex; gap: 8px; margin-bottom: 25px; border-bottom: 1px solid rgba(190,215,222,.14); padding-bottom: 14px; }
                .dash-card > nav button { background: #111a20; color: #a4b3b8; border: 1px solid rgba(190,215,222,.1); padding: 10px 16px; cursor: pointer; font-weight: 700; transition: 0.2s; }
                .dash-card > nav button:hover { color: #edf4f5; background: #19262c; }
                .dash-card > nav button.active { color: #111910; background: #c8f169; border-color: #c8f169; }
                .topbar { display: flex; justify-content: space-between; align-items: center; gap: 20px; background: linear-gradient(112deg, #c8f169, #62d7df); padding: 24px 28px; border-radius: 10px; margin-bottom: 20px; color: #101914; }
                .brand { font-size: 1.75rem; letter-spacing: 0.08em; text-transform: uppercase; }
                .brand strong { font-weight: 800; }
                .subtext { margin: 6px 0 0; color: rgba(16,25,20,0.72); font-size: 0.95rem; font-weight: 600; }
                .user-slot { display: flex; gap: 18px; align-items: center; }
                .user-slot .small-label { margin: 0 0 4px; color: rgba(16,25,20,0.65); font-size: 0.75rem; text-transform: uppercase; letter-spacing: 0.14em; }
                .top-tabs { display: flex; gap: 12px; flex-wrap: wrap; margin-bottom: 20px; }
                .top-tabs button { background: #111a20; color: #aab9bd; border: 1px solid rgba(190,215,222,.12); border-radius: 9px; padding: 11px 15px; transition: all 0.2s ease; }
                .top-tabs button.active { background: #c8f169; color: #101914; border-color: #c8f169; }
                .top-tabs .beta-unlock { display: inline-flex; align-items: center; background: #111a20; color: #c8f169; border: 1px solid rgba(200,241,105,.4); border-radius: 9px; padding: 11px 15px; font-weight: 700; text-decoration: none; transition: all 0.2s ease; }
                .top-tabs .beta-unlock:hover { background: #202d25; color: #e5ffad; }
                .beta-access-note { margin: -8px 0 20px; color: #b5b8c7; font-size: 0.9rem; }
                .beta-access-note a { color: #8db7ff; }
                .beta-request-card { display: flex; justify-content: space-between; align-items: center; gap: 20px; flex-wrap: wrap; margin: 0 0 24px; padding: 22px 24px; background: #111a20; border: 1px solid rgba(98,215,223,.25); border-radius: 10px; }
                .beta-request-card h3 { margin: 0 0 8px; }
                .beta-request-card p { margin: 0; color: #aab9bd; line-height: 1.6; }
                .beta-request-card a { color: #62d7df; }
                .beta-request-card .beta-unlock { flex: 0 0 auto; padding: 12px 20px; border-radius: 9px; background: #c8f169; color: #101914; font-weight: 800; text-decoration: none; }
                .hero-card { display: flex; justify-content: space-between; align-items: center; gap: 20px; background: linear-gradient(112deg, #18262b, #142126); border: 1px solid rgba(98,215,223,.22); padding: 26px 30px; border-radius: 10px; margin-bottom: 20px; box-shadow: inset 3px 0 #c8f169; }
                .hero-card h2 { margin: 0; color: #f0f6f5; font-size: clamp(1.35rem, 3vw, 2rem); letter-spacing: -0.02em; }
                .hero-card p { margin: 10px 0 0; color: #aab9bd; }
                .summary-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 16px; margin-bottom: 30px; }
                .summary-card { background: #111a20; border: 1px solid rgba(190,215,222,.12); border-radius: 9px; padding: 21px; }
                .summary-card span { display: block; color: #9aabb2; font-size: 0.78rem; letter-spacing: 0.12em; text-transform: uppercase; margin-bottom: 12px; }
                .summary-card strong { display: block; color: #c8f169; font-size: 2rem; }
                .settings-card { background: #1f232d; border: 1px solid #333; border-radius: 12px; padding: 28px; margin: 0 auto 24px; max-width: 900px; }
                .settings-card h4 { margin: 0 0 14px; color: #fff; font-size: 1.05rem; letter-spacing: 0.04em; }
                .settings-card p { margin: 0; color: #c2d1ff; }
                .match-card { background: rgba(255,255,255,0.04); border: 1px solid rgba(255,255,255,0.08); border-radius: 10px; padding: 18px 20px; display: grid; gap: 12px; }
                .match-card-header { display: flex; justify-content: space-between; align-items: center; gap: 12px; font-size: 0.95rem; color: #d0d7ff; }
                .match-card-body { display: flex; justify-content: space-between; align-items: center; gap: 10px; flex-wrap: wrap; }
                .match-title { margin: 0; font-weight: 700; font-size: 1rem; color: #fff; }
                .match-score { margin: 0; color: #bbb; }
                .match-win { color: #4CAF50; font-weight: 700; }
                .match-loss { color: #f44336; font-weight: 700; }
                .player-session-card { padding: 20px; border: 1px solid rgba(190,215,222,.14); border-radius: 14px; background: linear-gradient(135deg, rgba(24,38,43,.96), rgba(15,23,28,.98)); box-shadow: 0 12px 28px rgba(0,0,0,.18); transition: transform .18s ease, border-color .18s ease, box-shadow .18s ease; }
                .player-session-card:hover { transform: translateY(-2px); border-color: rgba(98,215,223,.36); box-shadow: 0 16px 34px rgba(0,0,0,.28); }
                .player-session-card.is-live { border-color: rgba(255,73,73,.42); box-shadow: inset 3px 0 #f04444, 0 12px 28px rgba(0,0,0,.2); }
                .player-live-badge { display: inline-flex; align-items: center; gap: 8px; padding: 7px 11px; border: 1px solid rgba(255,75,75,.28); border-radius: 999px; color: #ff7777; background: rgba(125,29,35,.18); font-size: .74rem; font-weight: 850; letter-spacing: .1em; white-space: nowrap; }
                .player-live-badge.compact { font-size: .68rem; }
                .player-live-dot { width: 9px; height: 9px; flex: 0 0 9px; border-radius: 50%; background: #ff4040; box-shadow: 0 0 0 0 rgba(255,64,64,.65); animation: player-live-pulse 1.5s infinite; }
                @keyframes player-live-pulse { 0% { box-shadow: 0 0 0 0 rgba(255,64,64,.65); } 70% { box-shadow: 0 0 0 7px rgba(255,64,64,0); } 100% { box-shadow: 0 0 0 0 rgba(255,64,64,0); } }
                .player-session-status { display: inline-flex; padding: 7px 11px; border: 1px solid rgba(190,215,222,.16); border-radius: 999px; color: #b6c4c8; background: rgba(255,255,255,.035); font-size: .72rem; font-weight: 800; letter-spacing: .08em; }
                .player-session-status.status-scheduled { color: #c8f169; border-color: rgba(200,241,105,.24); }
                .player-session-status.status-proposed { color: #f3cf75; border-color: rgba(243,207,117,.28); }
                .player-session-card .btn-primary { min-height: 42px; }
                .player-session-header { display: flex; align-items: center; justify-content: space-between; gap: 18px; margin: 0 auto 20px; padding: 24px 26px; border: 1px solid rgba(98,215,223,.2); border-radius: 15px; background: radial-gradient(ellipse at 0% 50%, rgba(98,215,223,.14), transparent 55%), linear-gradient(120deg, #17242a, #10171b); box-shadow: inset 3px 0 #62d7df, 0 16px 34px rgba(0,0,0,.2); }
                .player-session-header h2 { margin: 6px 0; color: #f1f6f5; }
                .player-session-header p { margin: 0; color: #aab9bd; }
                .player-session-kicker { color: #62d7df; font-size: .7rem; font-weight: 800; letter-spacing: .16em; }
                .player-session-overview { display: grid; grid-template-columns: repeat(auto-fit, minmax(145px, 1fr)); gap: 12px; margin: 0 auto 18px; }
                .player-session-stat { display: grid; gap: 8px; min-height: 82px; padding: 16px; border: 1px solid rgba(190,215,222,.12); border-radius: 12px; background: linear-gradient(145deg, #141f24, #10171b); }
                .player-session-stat span { color: #93a6ac; font-size: .73rem; font-weight: 750; letter-spacing: .09em; text-transform: uppercase; }
                .player-session-stat strong { color: #e8f0ee; }
                .player-session-panel { max-width: 900px; margin: 0 auto 18px; padding: 20px; border: 1px solid rgba(190,215,222,.13); border-radius: 14px; background: rgba(16,24,29,.9); box-shadow: 0 12px 28px rgba(0,0,0,.18); }
                .player-session-panel-heading { display: flex; justify-content: space-between; align-items: center; gap: 12px; margin-bottom: 14px; }
                .player-session-panel-heading h3, .player-session-panel-heading h4 { margin: 0; color: #eaf1ef; }
                .player-session-panel-heading > span { color: #91a5aa; font-size: .82rem; }
                .player-session-queue { display: flex; flex-wrap: wrap; gap: 9px; }
                .player-session-queue-item { padding: 8px 12px; border: 1px solid rgba(190,215,222,.13); border-radius: 999px; color: #c5d1d2; background: rgba(255,255,255,.035); }
                .player-session-queue-item.is-you, .player-current-match .is-you, .player-history-match .is-you { color: #e5ff83; font-size: 1.12em; font-weight: 900; text-shadow: 0 0 12px rgba(200,241,105,.32); }
                .player-session-queue-item.is-you { border-color: rgba(200,241,105,.72); background: rgba(200,241,105,.15); }
                .player-current-match { padding: 20px; border: 1px solid rgba(98,215,223,.24); border-radius: 13px; background: radial-gradient(ellipse at 100% 0%, rgba(98,215,223,.1), transparent 50%), #111b20; }
                .player-current-match > header { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
                .player-current-match-court { color: #62d7df; font-size: .76rem; font-weight: 850; letter-spacing: .12em; }
                .player-current-match-lineup { display: flex; align-items: center; justify-content: center; flex-wrap: wrap; gap: 10px; margin: 24px 0 18px; }
                .player-current-match-lineup > span:not(.player-current-match-separator):not(.player-current-match-versus) { padding: 11px 15px; border: 1px solid rgba(190,215,222,.12); border-radius: 10px; color: #eff5f3; background: rgba(255,255,255,.045); font-size: 1.02rem; font-weight: 750; }
                .player-current-match-lineup > span.is-you { border-color: rgba(200,241,105,.54); background: rgba(200,241,105,.12); box-shadow: 0 0 18px rgba(200,241,105,.12); }
                .player-current-match-separator, .player-current-match-versus { color: #91a5aa; font-weight: 800; }
                .player-current-match-versus { padding: 0 5px; color: #62d7df; font-size: .72rem; letter-spacing: .1em; }
                .player-current-match > p, .player-session-empty { margin: 0; color: #91a5aa; text-align: center; }
                .player-history-match { margin-top: 12px; padding: 16px; border: 1px solid rgba(190,215,222,.1); border-radius: 11px; background: rgba(255,255,255,.025); }
                .player-history-match > p { line-height: 1.7; }
                .player-history-match-score { color: #aab9bd; }
                .player-session-back { display: block; margin: 20px auto 0; }
                .leaderboard-table { width: 100%; border-collapse: collapse; min-width: 760px; margin-top: 18px; }
                .leaderboard-table th { background: #19272c; color: #c8f169; text-transform: uppercase; font-size: 0.78rem; letter-spacing: 0.12em; padding: 18px 16px; text-align: left; }
                .leaderboard-table td { padding: 18px 16px; border-bottom: 1px solid rgba(255,255,255,0.06); color: #e6ecff; vertical-align: middle; }
                .leaderboard-row:nth-child(odd) { background: rgba(255,255,255,0.03); }
                .player-name { font-weight: 700; color: #fff; }
                .overview-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 18px; margin-top: 18px; }
                .profile-card { background: #181a20; border: 1px solid #333; border-radius: 9px; padding: 24px; }
                .profile-card h4 { margin: 0 0 14px; color: #fff; }
                .profile-line { display: flex; justify-content: space-between; align-items: center; padding: 12px 0; border-bottom: 1px solid rgba(255,255,255,0.06); color: #c5d1ff; }
                .profile-line:last-child { border-bottom: none; }
                .recent-match { display: flex; justify-content: space-between; align-items: center; padding: 14px 16px; border-radius: 8px; background: #141820; margin-bottom: 12px; }
                .recent-match:last-child { margin-bottom: 0; }
                .recent-match strong { color: #fff; }
                .leaderboard-summary { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 14px; margin-top: 22px; }
                .summary-pill { background: #11171f; border: 1px solid rgba(255,255,255,0.08); border-radius: 9px; padding: 18px; text-align: center; }
                .summary-pill span { display: block; color: #a7b6ff; font-size: 0.78rem; margin-bottom: 8px; text-transform: uppercase; letter-spacing: 0.12em; }
                .summary-pill strong { font-size: 1.9rem; color: #fff; }
                table { width: 100%; border-collapse: collapse; margin-top: 15px; }
                th { text-align: left; color: #666; font-size: 0.8rem; text-transform: uppercase; padding: 12px; border-bottom: 1px solid #333; }
                td { padding: 15px 12px; border-bottom: 1px solid #2a2a2a; }
                .text-green { color: #4CAF50; font-weight: bold; }
                .text-red { color: #f44336; font-weight: bold; }
                .error-banner { background: #f4433622; color: #f44336; padding: 10px; border-radius: 6px; margin-bottom: 20px; text-align: center; border: 1px solid #f44336; }
                .btn-primary { background: #4CAF50; color: white; border: none; padding: 12px; border-radius: 6px; cursor: pointer; font-weight: bold; }
                .logout-btn { background: #333; color: #ff5252; border: 1px solid #444; padding: 8px 15px; border-radius: 6px; cursor: pointer; }
                @media (max-width: 960px) {
                    .summary-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
                }
                @media (max-width: 700px) {
                    .dashboard-container { padding: 18px 10px; }
                    .dash-card { width: 100%; padding: 16px; }
                    .topbar, .hero-card { flex-direction: column; align-items: flex-start; gap: 14px; padding: 18px; }
                    .user-slot { width: 100%; justify-content: space-between; }
                    .top-tabs { justify-content: flex-start; gap: 8px; }
                    .top-tabs button, .top-tabs .beta-unlock { flex: 1 1 135px; justify-content: center; min-width: 0; padding: 10px 12px; text-align: center; white-space: normal; }
                    .player-session-header { align-items: flex-start; flex-direction: column; padding: 20px; }
                    .player-current-match-lineup { gap: 7px; }
                    .player-current-match-lineup > span:not(.player-current-match-separator):not(.player-current-match-versus) { padding: 9px 10px; font-size: .9rem; }
                    .summary-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
                    .summary-card { padding: 16px; }
                    .summary-card span { font-size: 0.72rem; letter-spacing: 0.08em; }
                    .summary-card strong { font-size: 1.65rem; }
                    .overview-grid { grid-template-columns: 1fr; gap: 12px; }
                    .profile-card { padding: 18px; }
                    .leaderboard-summary { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
                    .summary-pill { padding: 14px 10px; }
                    .beta-request-card { align-items: stretch; flex-direction: column; padding: 18px; }
                    .beta-request-card .beta-unlock { justify-content: center; text-align: center; }
                    .settings-card { padding: 18px; }
                    .dashboard-container table { display: block; max-width: 100%; overflow-x: auto; }
                    .dashboard-container th, .dashboard-container td { padding: 11px 9px; }
                    .dashboard-container section { min-width: 0; }
                }
                @media (max-width: 420px) {
                    .dashboard-container { padding: 10px 6px; }
                    .dash-card { padding: 12px; }
                    .topbar, .hero-card { padding: 15px; }
                    .brand { font-size: 1.5rem; }
                    .top-tabs button, .top-tabs .beta-unlock { flex-basis: 120px; font-size: 0.88rem; }
                    .summary-card { padding: 13px 10px; }
                    .summary-card strong { font-size: 1.45rem; }
                }
                .dashboard-container h3 { color: #eef4f3; letter-spacing: -0.02em; }
                .summary-card, .profile-card, .settings-card, .match-card, .recent-match, .summary-pill { border-color: rgba(190,215,222,.12); background-color: #111a20; }
                .profile-card h4, .settings-card h4, .recent-match strong, .summary-pill strong { color: #eef4f3; }
                .profile-line { color: #aab9bd; border-color: rgba(190,215,222,.1); }
                .profile-line strong, .match-title, .player-name { color: #c8f169; }
                .summary-pill span, .summary-card span { color: #9aabb2; }
                .leaderboard-table th { background: #19272c; color: #c8f169; border-bottom: 1px solid rgba(200,241,105,.35); }
                .leaderboard-table td { border-color: rgba(190,215,222,.1); }
                .leaderboard-row:nth-child(odd) { background: rgba(190,215,222,.035); }
                .btn-primary { background: #c8f169; color: #101914; }
                .logout-btn { background: #111a20; color: #ff8c86; border-color: rgba(255,109,105,.3); }
                .error-banner { background: rgba(255,109,105,.09); border-color: rgba(255,109,105,.34); color: #ffaaa7; }
                .settings-card, .profile-card, .summary-card, .summary-pill, .recent-match { border-radius: 9px; }
                .account-settings { display: grid; gap: 20px; }
                .settings-intro { padding-bottom: 16px; border-bottom: 1px solid rgba(190,215,222,.12); }
                .settings-intro h4, .account-form h5, .account-export h5 { margin: 6px 0; color: #eef4f3; font-size: 1rem; }
                .settings-intro p, .account-form > p, .account-export p { margin: 0; color: #9aabb2; line-height: 1.55; }
                .section-kicker { color: #62d7df; font-size: .72rem; font-weight: 800; letter-spacing: .14em; }
                .account-form { display: grid; gap: 14px; padding: 18px; border: 1px solid rgba(190,215,222,.12); background: #0d1519; border-radius: 8px; }
                .account-form label { display: grid; gap: 7px; color: #aab9bd; font-size: .88rem; font-weight: 650; }
                .account-form input, .account-form textarea { width: 100%; min-height: 42px; padding: 10px 12px; color: #eef4f3; background: #080f12; border: 1px solid rgba(190,215,222,.18); border-radius: 6px; font: inherit; }
                .account-form textarea { resize: vertical; }
                .account-form input:focus, .account-form textarea:focus { outline: 2px solid rgba(98,215,223,.65); outline-offset: 1px; border-color: #62d7df; }
                .account-form-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px; }
                .account-export { display: flex; justify-content: space-between; align-items: center; gap: 18px; padding: 18px; border: 1px solid rgba(190,215,222,.12); border-radius: 8px; background: #0d1519; }
                .account-export .btn-primary { flex: 0 0 auto; }
                .btn-primary.secondary { color: #eaf3f3; background: #172229; border: 1px solid rgba(190,215,222,.22); }
                .danger-zone { border-color: rgba(255,109,105,.26); }
                .btn-danger { justify-self: start; padding: 11px 16px; color: #fff; background: #913b3b; border: 1px solid rgba(255,109,105,.55); border-radius: 7px; font-weight: 750; }
                .btn-danger:hover:not(:disabled) { background: #aa4545; }
                .account-success { margin-bottom: 18px; padding: 12px 14px; color: #d7f6a0; border: 1px solid rgba(200,241,105,.3); background: rgba(200,241,105,.07); border-radius: 7px; }
                .section-heading { margin: 4px 0 22px; }
                .section-heading h3 { margin: 6px 0; }
                .section-heading p { margin: 0; color: #9aabb2; }
                .achievement-sections { display: grid; gap: 24px; }
                .achievement-group { padding: 18px; border: 1px solid rgba(190,215,222,.12); border-radius: 10px; background: #0e171b; }
                .achievement-group-heading { display: flex; align-items: center; gap: 10px; margin-bottom: 16px; padding-bottom: 12px; border-bottom: 1px solid rgba(190,215,222,.12); }
                .achievement-group-heading h4 { margin: 0; color: #edf4f3; font-size: 1rem; }
                .achievement-group-heading span { min-width: 26px; padding: 2px 7px; color: #c8f169; background: rgba(200,241,105,.1); border-radius: 4px; text-align: center; font-size: .8rem; font-weight: 800; }
                .achievement-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(225px, 1fr)); gap: 12px; }
                .achievement-card { min-width: 0; padding: 16px; border: 1px solid rgba(190,215,222,.12); border-left: 3px solid #35444a; border-radius: 7px; background: #111b20; }
                .achievement-card.is-unlocked { border-left-color: #c8f169; }
                .achievement-state { color: #90a2a8; font-size: .67rem; font-weight: 800; letter-spacing: .12em; }
                .is-unlocked .achievement-state { color: #c8f169; }
                .achievement-card h5 { margin: 8px 0 5px; color: #edf4f3; font-size: 1rem; }
                .achievement-card p { margin: 6px 0; color: #9aabb2; font-size: .88rem; }
                .achievement-card .achievement-tagline { color: #62d7df; font-weight: 650; }
                .achievement-card small { color: #9aabb2; }
                .achievement-progress { height: 5px; margin: 13px 0 6px; overflow: hidden; background: #263237; border-radius: 3px; }
                .achievement-progress span { display: block; height: 100%; background: #62d7df; }
                .achievement-empty { margin: 0; color: #9aabb2; }
                @media (max-width: 600px) {
                    .account-form-grid { grid-template-columns: 1fr; }
                    .account-export { align-items: stretch; flex-direction: column; }
                    .account-export .btn-primary { width: 100%; }
                    .achievement-group { padding: 14px; }
                }
                `}
            </style>

            <div className="dash-card">
                {errorMessage && (
                    <div className="error-banner" role="alert">
                        <span>{errorMessage}</span>
                        <button type="button" className="dashboard-alert-dismiss" onClick={() => setErrorMessage('')}>Dismiss</button>
                    </div>
                )}
                
                <header className="topbar">
                    <div>
                        <div className="brand">
                            <span>COURT</span><strong>SYNC</strong>
                        </div>
                        <p className="subtext">Player Portal</p>
                    </div>
                    <div className="user-slot">
                        <div>
                            <p className="small-label">Logged in as</p>
                            <strong>{userStats.username}</strong>
                        </div>
                        <button className="logout-btn" onClick={handleLogout}>Logout</button>
                    </div>
                </header>

                <nav className="top-tabs">
                    <button className={view === 'overview' ? 'active' : ''} onClick={() => {
                        setSelectedSession(null);
                        setView('overview');
                    }}>My Stats</button>
                    <button className={view === 'leaderboard' ? 'active' : ''} onClick={() => {
                        setSelectedSession(null);
                        setView('leaderboard');
                        fetchLeaderboard();
                    }}>Leaderboard</button>
                    <button className={view === 'match-history' ? 'active' : ''} onClick={() => {
                        setSelectedSession(null);
                        setView('match-history');
                    }}>Match History</button>
                    <button className={view === 'achievements' ? 'active' : ''} onClick={() => {
                        setSelectedSession(null);
                        setView('achievements');
                    }}>Achievements</button>
                    <button className={view === 'session-history' ? 'active' : ''} onClick={() => {
                        setSelectedSession(null);
                        void fetchSessionHistory();
                        setView('session-history');
                    }}>My Sessions</button>
                    {hasOrganiserAccess ? (
                        <button className="beta-unlock" type="button" onClick={() => setShowOrganiserPanel(true)}>Organiser panel</button>
                    ) : (
                        <button className={`beta-unlock${showBetaAccess ? ' active' : ''}`} type="button" onClick={() => setShowBetaAccess((visible) => !visible)}>Create/Organise Sessions</button>
                    )}
                    <button className={view === 'settings' ? 'active' : ''} onClick={() => {
                        setSelectedSession(null);
                        setView('settings');
                    }}>Settings</button>
                    {activeSession?.isActive && (
                        <button className={view === 'active-match' ? 'active' : ''} onClick={() => {
                            setSelectedSession(null);
                            setView('active-match');
                        }}>
                            <span className="player-live-dot" aria-hidden="true" style={{ display: 'inline-block', marginRight: 8, verticalAlign: 'middle' }} />
                            Current Match
                        </button>
                    )}
                </nav>
                {!hasOrganiserAccess && showBetaAccess && (
                    <section className="beta-request-card" aria-label="Session creation beta access">
                        <div>
                            <h3>Session creation is in beta</h3>
                            <p>To request access, email <a href="mailto:miscellaneousaffairs21@gmail.com?subject=Session%20Creation%20Beta%20Access%20Request">miscellaneousaffairs21@gmail.com</a> with the subject <strong>Session Creation Beta Access Request</strong>.</p>
                        </div>
                        <a className="beta-unlock" href="mailto:miscellaneousaffairs21@gmail.com?subject=Session%20Creation%20Beta%20Access%20Request">Unlock beta</a>
                    </section>
                )}

                <section className="hero-card">
                    <div>
                        <h2>{isFirstLogin ? 'WELCOME' : 'WELCOME BACK'}, {userStats.username.toUpperCase()}</h2>
                    </div>
                </section>

                <section className="summary-grid">
                    <div className="summary-card">
                        <span>Games Played</span>
                        <strong>{totalGames}</strong>
                    </div>
                    <div className="summary-card">
                        <span>Wins</span>
                        <strong>{totalWins}</strong>
                    </div>
                    <div className="summary-card">
                        <span>Win Rate</span>
                        <strong>{winRate}%</strong>
                    </div>
                    <div className="summary-card">
                        <span>Current Streak</span>
                        <strong>{streakLabel}</strong>
                    </div>
                </section>

                {view === 'overview' && (
                    <OverviewPage totalGames={totalGames} totalWins={totalWins} winRate={winRate} streakLabel={streakLabel} matchHistory={userStats.matchHistory} />
                )}

                {view === 'leaderboard' && (
                    <LeaderboardPage
                        loading={leaderboardLoading}
                        error={leaderboardError}
                        rows={leaderboardRows}
                        totalGames={totalGames}
                        winRate={winRate}
                        activePlayerCount={activeSession?.players?.length || 8}
                    />
                )}

                {view === 'match-history' && <MatchHistoryPage matchHistory={userStats.matchHistory} />}

                {view === 'session-history' && (
                    <SessionHistoryPage sessions={sessionHistory} username={userStats.username} onSelect={handleSessionSelect} />
                )}

                {view === 'achievements' && <AchievementsPage achievements={achievements} />}

                {view === 'settings' && (
                    <SettingsPage
                        username={userStats.username}
                        bio={bioDraft}
                        setBio={setBioDraft}
                        onSaveBio={handleSaveBio}
                        error={accountActionError}
                        message={accountActionMessage}
                        onDismissError={() => setAccountActionError('')}
                        onDismissMessage={() => setAccountActionMessage('')}
                        busy={accountActionBusy}
                        currentPassword={currentPassword}
                        newPassword={newPassword}
                        confirmNewPassword={confirmNewPassword}
                        deletePassword={deletePassword}
                        deleteConfirmation={deleteConfirmation}
                        setCurrentPassword={setCurrentPassword}
                        setNewPassword={setNewPassword}
                        setConfirmNewPassword={setConfirmNewPassword}
                        setDeletePassword={setDeletePassword}
                        setDeleteConfirmation={setDeleteConfirmation}
                        onPasswordChange={handlePasswordChange}
                        onExport={() => void handleAccountExport()}
                        onDelete={handleAccountDeletion}
                    />
                )}

                {view === 'session-summary' && sessionToShow && (
                    <SessionSummaryPage
                        session={sessionToShow}
                        selectedSession={selectedSession}
                        username={userStats.username}
                        onBack={() => {
                            setSelectedSession(null);
                            setView(selectedSession ? 'session-history' : 'overview');
                        }}
                    />
                )}

                {view === 'active-match' && activeSession?.isActive && (
                    <ActiveMatchPage
                        session={activeSession}
                        username={userStats.username}
                        endingMatchId={endingMatchId}
                        matchActionError={matchActionError}
                        onDismissMatchActionError={() => setMatchActionError('')}
                        matchTimer={formatTimer(matchTimer)}
                        newPlayerName={newPlayerName}
                        setNewPlayerName={setNewPlayerName}
                        onEndSession={handleEndSession}
                        onAddPlayer={handleAddPlayer}
                        waitingQueue={waitingQueue}
                        queueWaitTime={queueWaitTime}
                        onRemoveQueuePlayer={handleRemoveQueuePlayer}
                        isMatchComplete={isMatchComplete}
                        selectedWinner={selectedWinner}
                        setSelectedWinner={setSelectedWinner}
                        replacementSelection={replacementSelection}
                        setReplacementSelection={setReplacementSelection}
                        onReplacePlayer={handleReplacePlayer}
                        matchScores={matchScores}
                        onScoreChange={handleScoreChange}
                        onEndMatch={handleEndMatch}
                    />
                )}
            </div>
        </div>
    );
};

export default Dashboard;