require('dotenv').config();

const express = require('express');
const cors = require('cors');
const http = require('http');
const { setupWebSocket } = require('./websocket');
const { SpotifyClient } = require('./spotify');
const playlistRoutes = require('./routes/playlist');
const { startTrackPolling } = require('./routes/playlist');

const app = express();
const server = http.createServer(app);
const PORT = process.env.PORT || 3001;

// Initialize Spotify client
const spotify = new SpotifyClient({
  clientId: process.env.SPOTIFY_CLIENT_ID,
  clientSecret: process.env.SPOTIFY_CLIENT_SECRET,
  redirectUri: process.env.SPOTIFY_REDIRECT_URI
});

// Setup WebSocket
const wss = setupWebSocket(server);

// Middleware
app.use(cors({
  origin: true,
  credentials: true
}));
app.use(express.json());

// Make spotify and wss available to routes
app.set('spotify', spotify);
app.set('wss', wss);

// Auth routes
app.get('/auth/login', (req, res) => {
  const scopes = [
    'playlist-read-private',
    'playlist-read-collaborative',
    'playlist-modify-public',
    'playlist-modify-private',
    'user-read-playback-state',
    'user-modify-playback-state'
  ];
  const authUrl = spotify.getAuthUrl(scopes);
  res.redirect(authUrl);
});

app.get('/auth/callback', async (req, res) => {
  const { code, error } = req.query;

  if (error) {
    return res.redirect(`${process.env.FRONTEND_URL}?error=${error}`);
  }

  try {
    await spotify.handleCallback(code);
    res.redirect(`${process.env.FRONTEND_URL}?authenticated=true`);
  } catch (err) {
    console.error('Auth callback error:', err);
    res.redirect(`${process.env.FRONTEND_URL}?error=auth_failed`);
  }
});

app.get('/auth/status', (req, res) => {
  res.json({
    authenticated: spotify.isAuthenticated(),
    user: spotify.getUser()
  });
});

app.post('/auth/logout', (req, res) => {
  spotify.logout();
  res.json({ success: true });
});

// Playlist routes
app.use('/api', playlistRoutes);

// Health check
app.get('/health', (req, res) => {
  res.json({ status: 'ok' });
});

server.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);

  // Start polling for track changes to clear votes when songs start playing
  startTrackPolling(spotify, wss);
});
