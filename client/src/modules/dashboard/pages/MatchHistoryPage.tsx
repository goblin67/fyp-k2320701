import type { MatchHistoryPageProps } from '../dashboard.types';

const MatchHistoryPage = ({ matchHistory }: MatchHistoryPageProps) => (
    <section className="match-history-page">
        <h3>Match History</h3>
        {matchHistory.length > 0 ? (
            <table>
                <thead>
                    <tr><th>Date</th><th>Opponent</th><th>Result</th></tr>
                </thead>
                <tbody>
                    {matchHistory.slice().reverse().map((match, index) => (
                        <tr key={index}>
                            <td>{new Date(match.matchDate).toLocaleDateString()}</td>
                            <td>{match.opponent}</td>
                            <td className={match.isWin ? 'text-green' : 'text-red'}>{match.isWin ? 'WIN' : 'LOSS'}</td>
                        </tr>
                    ))}
                </tbody>
            </table>
        ) : (
            <div className="match-history-empty">
                <img src="/images/shuttlecock-bg.svg" alt="" aria-hidden="true" />
                <p>No matches recorded yet. Start a session to play!</p>
            </div>
        )}
    </section>
);

export default MatchHistoryPage;
