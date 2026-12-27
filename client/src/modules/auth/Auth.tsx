import { useEffect, useState, type FormEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';

interface AuthFormData {
    username: string;
    password: string;
    age?: string;
    level?: string;
    clubId?: string;
    clubCode?: string;
}

interface PublicClub {
    id: string;
    name: string;
}

interface AuthResponse {
    token?: string;
    username?: string;
    role?: 'player' | 'organiser';
    organiserAccess?: boolean;
    isFirstLogin?: boolean;
    error?: string;
}

interface AuthProps {
    onLoginSuccess?: (role: 'player' | 'organiser', organiserAccess: boolean) => void;
}

const getErrorMessage = (error: unknown): string => error instanceof Error ? error.message : 'Something went wrong';

const Auth = ({ onLoginSuccess }: AuthProps) => {
    const navigate = useNavigate();
    const [searchParams] = useSearchParams();
    const nextPath = searchParams.get('next');
    const sessionJoinPath = nextPath?.startsWith('/join/') ? nextPath : null;
    const [isLogin, setIsLogin] = useState(() => searchParams.get('mode') !== 'register');
    const [showPasswordReset, setShowPasswordReset] = useState(false);
    const [formData, setFormData] = useState<AuthFormData>({ username: '', password: '' });
    const [resetUsername, setResetUsername] = useState('');
    const [clubs, setClubs] = useState<PublicClub[]>([]);
    const [error, setError] = useState(() =>
        searchParams.get('sessionExpired') === '1'
            ? 'Your login needs to be renewed. Please sign in again to continue.'
            : ''
    );
    const [notice, setNotice] = useState('');
    const [busy, setBusy] = useState(false);

    useEffect(() => {
        if (isLogin || sessionJoinPath || showPasswordReset) return;
        let cancelled = false;
        const loadClubs = async () => {
            try {
                const response = await fetch(`${import.meta.env.VITE_BACKEND_URL}/api/clubs`);
                if (!response.ok) throw new Error('Could not load clubs');
                const data = await response.json() as PublicClub[];
                if (!cancelled) setClubs(data);
            } catch (requestError) {
                if (!cancelled) setError(getErrorMessage(requestError));
            }
        };
        void loadClubs();
        return () => {
            cancelled = true;
        };
    }, [isLogin, sessionJoinPath, showPasswordReset]);

    const changeMode = (nextIsLogin: boolean) => {
        setError('');
        setNotice('');
        setIsLogin(nextIsLogin);
        setShowPasswordReset(false);
    };

    const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        setError('');
        setNotice('');
        setBusy(true);
        const endpoint = isLogin ? '/api/auth/login' : '/api/auth/register';
        const payload = isLogin ? formData : {
            username: formData.username,
            password: formData.password,
            age: formData.age,
            level: formData.level || 'Beginner',
            ...(formData.clubId ? { clubId: formData.clubId, clubCode: formData.clubCode } : {})
        };

        try {
            const response = await fetch(`${import.meta.env.VITE_BACKEND_URL}${endpoint}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            });
            const data = await response.json() as AuthResponse;
            if (!response.ok) throw new Error(data.error ?? 'Something went wrong');

            if (isLogin) {
                if (!data.token || !data.username || !data.role) throw new Error('Invalid login response');
                localStorage.setItem('token', data.token);
                localStorage.setItem('username', data.username);
                localStorage.setItem('role', data.role);
                const organiserAccess = data.organiserAccess ?? data.role === 'organiser';
                localStorage.setItem('organiserAccess', String(organiserAccess));
                localStorage.setItem('isFirstLogin', String(data.isFirstLogin === true));
                onLoginSuccess?.(data.role, organiserAccess);
                navigate(sessionJoinPath ?? '/');
            } else {
                setIsLogin(true);
                setFormData({ username: '', password: '', age: '', level: 'Beginner' });
                setNotice(`Account created. Please sign in.${formData.clubId ? ' Your club membership request will be pending until an organiser approves it.' : ''}`);
            }
        } catch (requestError) {
            setError(getErrorMessage(requestError));
        } finally {
            setBusy(false);
        }
    };

    const requestPasswordReset = async (username: string): Promise<string> => {
        // TODO: Replace this UI-only boundary with a password-reset API when the service is available.
        return `Password reset is not connected yet. No reset email was sent for ${username}. Please contact your club organiser for help signing in.`;
    };

    const handleResetRequest = async (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        setError('');
        setNotice(await requestPasswordReset(resetUsername.trim()));
    };

    return (
        <main className="auth-page">
            <section className="auth-card" aria-labelledby="auth-title">
                <header className="auth-header">
                    <p className="auth-club-label">COURTSYNC · BADMINTON CLUB</p>
                    <h1 id="auth-title">Welcome to CourtSync</h1>
                    <p>{showPasswordReset
                        ? 'Get clear instructions for help accessing your account.'
                        : sessionJoinPath
                            ? 'Sign in or create an account to join this session.'
                            : 'Sign in to see your sessions, matches and club information.'}</p>
                </header>

                <div className="auth-body">
                    {error && (
                        <div className="auth-message auth-error" role="alert">
                            <span>{error}</span>
                            <button type="button" className="auth-dismiss" aria-label="Dismiss error" onClick={() => setError('')}>Dismiss</button>
                        </div>
                    )}
                    {notice && (
                        <div className="auth-message auth-success" role="status">
                            <span>{notice}</span>
                            <button type="button" className="auth-dismiss" aria-label="Dismiss message" onClick={() => setNotice('')}>Dismiss</button>
                        </div>
                    )}

                    {showPasswordReset ? (
                        <>
                            <h2>Forgot your password?</h2>
                            <p className="auth-help">Enter your username. Password-reset emails are not available yet; we’ll show you how to get help.</p>
                            <form className="auth-form" onSubmit={(event) => void handleResetRequest(event)}>
                                <label htmlFor="reset-username">Username</label>
                                <input
                                    id="reset-username"
                                    autoComplete="username"
                                    required
                                    value={resetUsername}
                                    onChange={(event) => setResetUsername(event.target.value)}
                                />
                                <button className="auth-primary" type="submit">Show reset instructions</button>
                            </form>
                            <button className="auth-back" type="button" onClick={() => { setShowPasswordReset(false); setError(''); setNotice(''); }}>
                                Back to sign in
                            </button>
                        </>
                    ) : (
                        <>
                            <div className="auth-switch" aria-label="Choose account action">
                                <button type="button" className={isLogin ? 'active' : ''} aria-pressed={isLogin} onClick={() => changeMode(true)}>Sign in</button>
                                <button type="button" className={!isLogin ? 'active' : ''} aria-pressed={!isLogin} onClick={() => changeMode(false)}>Create account</button>
                            </div>

                            <form className="auth-form" onSubmit={(event) => void handleSubmit(event)}>
                                <label htmlFor="auth-username">Username</label>
                                <input
                                    id="auth-username"
                                    type="text"
                                    autoComplete="username"
                                    required
                                    value={formData.username}
                                    onChange={(event) => setFormData({ ...formData, username: event.target.value })}
                                />

                                <label htmlFor="auth-password">Password</label>
                                <input
                                    id="auth-password"
                                    type="password"
                                    autoComplete={isLogin ? 'current-password' : 'new-password'}
                                    minLength={isLogin ? undefined : 8}
                                    required
                                    value={formData.password}
                                    onChange={(event) => setFormData({ ...formData, password: event.target.value })}
                                />

                                {!isLogin && (
                                    <>
                                        <label htmlFor="auth-age">Age <span className="auth-optional">(optional)</span></label>
                                        <input id="auth-age" type="number" min="1" max="120" value={formData.age || ''} onChange={(event) => setFormData({ ...formData, age: event.target.value })} />

                                        <label htmlFor="auth-level">Playing experience</label>
                                        <select id="auth-level" value={formData.level || 'Beginner'} onChange={(event) => setFormData({ ...formData, level: event.target.value })}>
                                            <option value="Beginner">Beginner</option>
                                            <option value="Weekly casual">Weekly casual</option>
                                            <option value="Tier 1/2/3 BE">Tier 1/2/3 BE</option>
                                            <option value="Bi-weekly casual">Bi-weekly casual</option>
                                            <option value="Occasional tournament player">Occasional tournament player</option>
                                            <option value="ISO medal holder">ISO medal holder</option>
                                            <option value="Badminton England rated">Badminton England rated</option>
                                        </select>
                                        {!sessionJoinPath && (
                                            <>
                                                <label htmlFor="auth-club">Club <span className="auth-optional">(optional)</span></label>
                                                <select id="auth-club" value={formData.clubId || ''} onChange={(event) => setFormData({ ...formData, clubId: event.target.value, clubCode: '' })}>
                                                    <option value="">Join a club later</option>
                                                    {clubs.map((club) => <option key={club.id} value={club.id}>{club.name}</option>)}
                                                </select>
                                                {formData.clubId && (
                                                    <>
                                                        <label htmlFor="auth-club-code">Club invite code</label>
                                                        <input id="auth-club-code" type="text" autoComplete="off" required value={formData.clubCode || ''} onChange={(event) => setFormData({ ...formData, clubCode: event.target.value })} />
                                                    </>
                                                )}
                                            </>
                                        )}
                                    </>
                                )}
                                <button className="auth-primary" type="submit" disabled={busy}>
                                    {busy ? 'Please wait…' : isLogin ? 'Sign in' : 'Create my account'}
                                </button>
                            </form>

                            {isLogin && (
                                <button className="auth-forgot" type="button" onClick={() => { setError(''); setNotice(''); setShowPasswordReset(true); }}>
                                    Forgot password?
                                </button>
                            )}
                            <p className="auth-switch-hint">
                                {isLogin ? 'New to CourtSync?' : 'Already have an account?'}
                                {' '}
                                <button type="button" onClick={() => changeMode(!isLogin)}>{isLogin ? 'Create an account' : 'Back to sign in'}</button>
                            </p>
                        </>
                    )}
                </div>
            </section>
        </main>
    );
};

export default Auth;
