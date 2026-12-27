import type { SettingsPageProps } from '../dashboard.types';
import ClubMembershipSection from './ClubMembershipSection';

const SettingsPage = ({
    username,
    bio,
    setBio,
    onSaveBio,
    error,
    message,
    onDismissError,
    onDismissMessage,
    busy,
    currentPassword,
    newPassword,
    confirmNewPassword,
    deletePassword,
    deleteConfirmation,
    setCurrentPassword,
    setNewPassword,
    setConfirmNewPassword,
    setDeletePassword,
    setDeleteConfirmation,
    onPasswordChange,
    onExport,
    onDelete
}: SettingsPageProps) => (
    <section>
        <h3>Settings</h3>
        {error && (
            <div className="error-banner settings-alert" role="alert">
                <span>{error}</span>
                <button type="button" className="dashboard-alert-dismiss" onClick={onDismissError}>Dismiss</button>
            </div>
        )}
        {message && (
            <div className="account-success settings-alert" role="status">
                <span>{message}</span>
                <button type="button" className="dashboard-alert-dismiss" onClick={onDismissMessage}>Dismiss</button>
            </div>
        )}
        <div className="settings-card account-settings">
            <form className="account-form" onSubmit={onSaveBio}>
                <h5>Profile bio</h5>
                <p>Add a short introduction to your profile. Avatars will be available later.</p>
                <label htmlFor="player-bio">Bio (100 characters maximum)
                    <textarea
                        id="player-bio"
                        value={bio}
                        rows={3}
                        onChange={(event) => setBio([...event.target.value].slice(0, 100).join(''))}
                        placeholder="Tell the club a little about yourself"
                    />
                </label>
                <small>{[...bio].length}/100 characters</small>
                <button className="btn-primary" type="submit" disabled={busy}>Save bio</button>
            </form>
            <div className="settings-intro">
                <span className="section-kicker">ACCOUNT SECURITY</span>
                <h4>Protect your account</h4>
                <p>Update your credentials, keep a copy of your data, or remove your account.</p>
            </div>
            <form className="account-form" onSubmit={onPasswordChange}>
                <h5>Change password</h5>
                <label>Current password
                    <input type="password" autoComplete="current-password" required value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} />
                </label>
                <div className="account-form-grid">
                    <label>New password
                        <input type="password" autoComplete="new-password" minLength={8} required value={newPassword} onChange={(event) => setNewPassword(event.target.value)} />
                    </label>
                    <label>Confirm new password
                        <input type="password" autoComplete="new-password" minLength={8} required value={confirmNewPassword} onChange={(event) => setConfirmNewPassword(event.target.value)} />
                    </label>
                </div>
                <button className="btn-primary" type="submit" disabled={busy}>Update password</button>
            </form>
            <section className="account-export">
                <div>
                    <h5>Export account data in JSON format</h5>
                    <p>Download your profile details, match history, and recorded lifetime points.</p>
                </div>
                <button className="btn-primary secondary" type="button" disabled={busy} onClick={onExport}>
                    {busy ? 'Please wait…' : 'Download my data'}
                </button>
            </section>
            <form className="account-form danger-zone" onSubmit={onDelete}>
                <h5>Delete account</h5>
                <p>Past sessions and match results will be preserved under your username, which cannot be reused.</p>
                <label>Current password
                    <input type="password" autoComplete="current-password" required value={deletePassword} onChange={(event) => setDeletePassword(event.target.value)} />
                </label>
                <label>Type <strong>{username}</strong> to confirm
                    <input type="text" autoComplete="off" required value={deleteConfirmation} onChange={(event) => setDeleteConfirmation(event.target.value)} />
                </label>
                <button className="btn-danger" type="submit" disabled={busy}>Delete my account</button>
            </form>
            <ClubMembershipSection />
        </div>
    </section>
);

export default SettingsPage;
