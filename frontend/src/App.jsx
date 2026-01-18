import { useState, useEffect, useCallback, useMemo } from 'react';
import { useWebSocket } from './hooks/useWebSocket';
import SearchBar from './components/SearchBar';
import Playlist from './components/Playlist';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:3001';
const WS_URL = (import.meta.env.VITE_WS_URL || 'ws://localhost:3001') + '/ws';

// Generate or retrieve sessionId from localStorage
const getSessionId = () => {
  let sessionId = localStorage.getItem('partyplaylist_sessionId');
  if (!sessionId) {
    sessionId = crypto.randomUUID();
    localStorage.setItem('partyplaylist_sessionId', sessionId);
  }
  return sessionId;
};

function App() {
  const [authStatus, setAuthStatus] = useState({ authenticated: false, user: null });
  const [activePlaylist, setActivePlaylist] = useState(null);
  const [tracks, setTracks] = useState([]);
  const [votes, setVotes] = useState({});
  const [loading, setLoading] = useState(true);

  const sessionId = useMemo(() => getSessionId(), []);

  const handleWebSocketMessage = useCallback((data) => {
    if (data.type === 'track:added') {
      setTracks(prev => [...prev, data.track]);
    } else if (data.type === 'vote:updated') {
      setVotes(prev => ({
        ...prev,
        [data.trackId]: {
          trackId: data.trackId,
          upvotes: data.upvotes,
          downvotes: data.downvotes,
          score: data.score,
          // Clear userVote if flag is set (votes were reset), otherwise preserve existing
          userVote: data.clearUserVote ? null : prev[data.trackId]?.userVote
        }
      }));
    }
    // Note: playlist:reordered is not handled here because the frontend
    // already sorts tracks by vote score in the Playlist component
  }, []);

  const { connected } = useWebSocket(WS_URL, handleWebSocketMessage);

  const fetchAuthStatus = async () => {
    try {
      const res = await fetch(`${API_URL}/auth/status`);
      const data = await res.json();
      setAuthStatus(data);
      return data.authenticated;
    } catch (error) {
      console.error('Failed to fetch auth status:', error);
      return false;
    }
  };

  const initPlaylist = async () => {
    try {
      const res = await fetch(`${API_URL}/api/playlist/init?sessionId=${sessionId}`, { method: 'POST' });
      if (res.ok) {
        const data = await res.json();
        setActivePlaylist(data.playlist);
        setTracks(data.tracks || []);
        setVotes(data.votes || {});
      }
    } catch (error) {
      console.error('Failed to init playlist:', error);
    }
  };

  useEffect(() => {
    const init = async () => {
      // Check for auth callback
      const params = new URLSearchParams(window.location.search);
      if (params.get('authenticated') === 'true') {
        window.history.replaceState({}, '', '/');
      }

      const isAuth = await fetchAuthStatus();
      if (isAuth) {
        await initPlaylist();
      }
      setLoading(false);
    };
    init();
  }, []);

  const handleLogin = () => {
    window.location.href = `${API_URL}/auth/login`;
  };

  const handleLogout = async () => {
    await fetch(`${API_URL}/auth/logout`, { method: 'POST' });
    setAuthStatus({ authenticated: false, user: null });
    setActivePlaylist(null);
    setTracks([]);
  };

  const handleAddTrack = async (track) => {
    try {
      const res = await fetch(`${API_URL}/api/playlist/tracks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ trackUri: track.uri, track, sessionId })
      });
      if (!res.ok) {
        throw new Error('Failed to add track');
      }
      const data = await res.json();

      // Handle upvote action - update local votes state
      if (data.action === 'upvoted') {
        // The vote:updated event from WebSocket will update the UI
        console.log(`Track "${track.name}" was upvoted (already in playlist)`);
      } else {
        console.log(`Track "${track.name}" was added to playlist`);
      }

      return data.action;
    } catch (error) {
      console.error('Failed to add track:', error);
      return null;
    }
  };

  const handleVote = async (trackId, vote) => {
    try {
      const res = await fetch(`${API_URL}/api/playlist/vote`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ trackId, sessionId, vote })
      });
      if (res.ok) {
        const data = await res.json();
        // Update local votes state with the response (includes userVote)
        setVotes(prev => ({
          ...prev,
          [trackId]: data.votes
        }));
      }
    } catch (error) {
      console.error('Failed to vote:', error);
    }
  };

  if (loading) {
    return (
      <div className="app">
        <div className="loading">Loading...</div>
      </div>
    );
  }

  return (
    <div className="app">
      <header className="header">
        <h1>Party Playlist</h1>
        <div className="header-right">
          <span className={`connection-status ${connected ? 'connected' : 'disconnected'}`}>
            {connected ? 'Live' : 'Offline'}
          </span>
          {authStatus.authenticated ? (
            <div className="user-info">
              <span>{authStatus.user?.display_name}</span>
              <button onClick={handleLogout} className="btn btn-secondary">Logout</button>
            </div>
          ) : (
            <button onClick={handleLogin} className="btn btn-primary">Login with Spotify</button>
          )}
        </div>
      </header>

      <main className="main">
        {!authStatus.authenticated ? (
          <div className="welcome">
            <h2>Welcome to Party Playlist</h2>
            <p>The host needs to login with Spotify to get started.</p>
            <button onClick={handleLogin} className="btn btn-primary btn-large">
              Login with Spotify
            </button>
          </div>
        ) : !activePlaylist ? (
          <div className="loading">Initializing playlist...</div>
        ) : (
          <div className="playlist-view">
            <div className="content">
              <div className="search-section">
                <SearchBar
                  apiUrl={API_URL}
                  onAddTrack={handleAddTrack}
                  onVote={handleVote}
                  playlistTracks={tracks}
                  votes={votes}
                />
              </div>
              <div className="playlist-section">
                <Playlist tracks={tracks} votes={votes} onVote={handleVote} />
              </div>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}

export default App;
