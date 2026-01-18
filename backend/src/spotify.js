const https = require('https');
const querystring = require('querystring');
const fs = require('fs');
const path = require('path');

const TOKEN_FILE = path.join(__dirname, '..', 'data', 'tokens.json');

class SpotifyClient {
  constructor({ clientId, clientSecret, redirectUri }) {
    this.clientId = clientId;
    this.clientSecret = clientSecret;
    this.redirectUri = redirectUri;
    this.accessToken = null;
    this.refreshToken = null;
    this.tokenExpiry = null;
    this.user = null;

    // Load saved tokens on startup
    this._loadTokens();
  }

  _ensureDataDir() {
    const dir = path.dirname(TOKEN_FILE);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }

  _saveTokens() {
    try {
      this._ensureDataDir();
      const data = {
        accessToken: this.accessToken,
        refreshToken: this.refreshToken,
        tokenExpiry: this.tokenExpiry,
        user: this.user
      };
      fs.writeFileSync(TOKEN_FILE, JSON.stringify(data, null, 2));
    } catch (error) {
      console.error('Failed to save tokens:', error.message);
    }
  }

  _loadTokens() {
    try {
      if (fs.existsSync(TOKEN_FILE)) {
        const data = JSON.parse(fs.readFileSync(TOKEN_FILE, 'utf8'));
        this.accessToken = data.accessToken;
        this.refreshToken = data.refreshToken;
        this.tokenExpiry = data.tokenExpiry;
        this.user = data.user;
        console.log('Loaded saved tokens for user:', this.user?.display_name);
      }
    } catch (error) {
      console.error('Failed to load tokens:', error.message);
    }
  }

  getAuthUrl(scopes) {
    const params = querystring.stringify({
      client_id: this.clientId,
      response_type: 'code',
      redirect_uri: this.redirectUri,
      scope: scopes.join(' '),
      show_dialog: true
    });
    return `https://accounts.spotify.com/authorize?${params}`;
  }

  async handleCallback(code) {
    const data = querystring.stringify({
      grant_type: 'authorization_code',
      code,
      redirect_uri: this.redirectUri
    });

    const response = await this._tokenRequest(data);
    this.accessToken = response.access_token;
    this.refreshToken = response.refresh_token;
    this.tokenExpiry = Date.now() + (response.expires_in * 1000);

    // Fetch user info
    this.user = await this.getMe();

    // Save tokens for persistence
    this._saveTokens();
  }

  async refreshAccessToken() {
    if (!this.refreshToken) {
      throw new Error('No refresh token available');
    }

    const data = querystring.stringify({
      grant_type: 'refresh_token',
      refresh_token: this.refreshToken
    });

    const response = await this._tokenRequest(data);
    this.accessToken = response.access_token;
    this.tokenExpiry = Date.now() + (response.expires_in * 1000);

    if (response.refresh_token) {
      this.refreshToken = response.refresh_token;
    }

    // Save updated tokens
    this._saveTokens();
  }

  async _tokenRequest(data) {
    return new Promise((resolve, reject) => {
      const auth = Buffer.from(`${this.clientId}:${this.clientSecret}`).toString('base64');

      const options = {
        hostname: 'accounts.spotify.com',
        path: '/api/token',
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'Authorization': `Basic ${auth}`,
          'Content-Length': Buffer.byteLength(data)
        }
      };

      const req = https.request(options, (res) => {
        let body = '';
        res.on('data', chunk => body += chunk);
        res.on('end', () => {
          try {
            const parsed = JSON.parse(body);
            if (res.statusCode >= 400) {
              reject(new Error(parsed.error_description || 'Token request failed'));
            } else {
              resolve(parsed);
            }
          } catch (e) {
            reject(e);
          }
        });
      });

      req.on('error', reject);
      req.write(data);
      req.end();
    });
  }

  async _apiRequest(method, endpoint, body = null) {
    // Check if token needs refresh
    if (this.tokenExpiry && Date.now() >= this.tokenExpiry - 60000) {
      await this.refreshAccessToken();
    }

    return new Promise((resolve, reject) => {
      const options = {
        hostname: 'api.spotify.com',
        path: endpoint,
        method,
        headers: {
          'Authorization': `Bearer ${this.accessToken}`,
          'Content-Type': 'application/json'
        }
      };

      const req = https.request(options, (res) => {
        let data = '';
        res.on('data', chunk => data += chunk);
        res.on('end', () => {
          try {
            if (res.statusCode === 204) {
              resolve({});
            } else if (res.statusCode >= 400) {
              const error = JSON.parse(data);
              reject(new Error(error.error?.message || 'API request failed'));
            } else {
              resolve(JSON.parse(data));
            }
          } catch (e) {
            reject(e);
          }
        });
      });

      req.on('error', reject);

      if (body) {
        req.write(JSON.stringify(body));
      }
      req.end();
    });
  }

  isAuthenticated() {
    return !!this.accessToken;
  }

  getUser() {
    return this.user;
  }

  logout() {
    this.accessToken = null;
    this.refreshToken = null;
    this.tokenExpiry = null;
    this.user = null;

    // Remove saved tokens
    try {
      if (fs.existsSync(TOKEN_FILE)) {
        fs.unlinkSync(TOKEN_FILE);
      }
    } catch (error) {
      console.error('Failed to remove tokens file:', error.message);
    }
  }

  async getMe() {
    return this._apiRequest('GET', '/v1/me');
  }

  async search(query, types = ['track'], limit = 20) {
    const params = querystring.stringify({
      q: query,
      type: types.join(','),
      limit
    });
    return this._apiRequest('GET', `/v1/search?${params}`);
  }

  async getPlaylist(playlistId) {
    return this._apiRequest('GET', `/v1/playlists/${playlistId}`);
  }

  async getPlaylistTracks(playlistId, limit = 50, offset = 0) {
    const params = querystring.stringify({ limit, offset });
    return this._apiRequest('GET', `/v1/playlists/${playlistId}/tracks?${params}`);
  }

  async addTrackToPlaylist(playlistId, trackUri) {
    return this._apiRequest('POST', `/v1/playlists/${playlistId}/tracks`, {
      uris: [trackUri]
    });
  }

  async getUserPlaylists(limit = 50) {
    const params = querystring.stringify({ limit });
    return this._apiRequest('GET', `/v1/me/playlists?${params}`);
  }

  async createPlaylist(name, description = '', isPublic = true, collaborative = false) {
    if (!this.user) {
      throw new Error('User not authenticated');
    }
    return this._apiRequest('POST', `/v1/users/${this.user.id}/playlists`, {
      name,
      description,
      public: collaborative ? false : isPublic,
      collaborative
    });
  }

  async findPlaylistByName(name) {
    const result = await this.getUserPlaylists();
    return result.items.find(p => p.name === name) || null;
  }

  async reorderPlaylistTracks(playlistId, rangeStart, insertBefore, snapshotId = null) {
    const body = {
      range_start: rangeStart,
      insert_before: insertBefore,
      range_length: 1
    };
    if (snapshotId) {
      body.snapshot_id = snapshotId;
    }
    return this._apiRequest('PUT', `/v1/playlists/${playlistId}/tracks`, body);
  }

  async replacePlaylistTracks(playlistId, uris) {
    // Replace all tracks in playlist with new order
    return this._apiRequest('PUT', `/v1/playlists/${playlistId}/tracks`, { uris });
  }

  async getPlaybackState() {
    try {
      return await this._apiRequest('GET', '/v1/me/player');
    } catch (error) {
      // No active device or not playing
      return null;
    }
  }

  async startPlayback(playlistUri, offsetUri = null, positionMs = 0) {
    const body = {
      context_uri: playlistUri
    };
    if (offsetUri) {
      body.offset = { uri: offsetUri };
    }
    if (positionMs > 0) {
      body.position_ms = positionMs;
    }
    return this._apiRequest('PUT', '/v1/me/player/play', body);
  }

  async startPlaybackWithQueue(trackUris, offsetUri = null, positionMs = 0) {
    // Start playback with a direct list of track URIs (not playlist context)
    // This gives us full control over the playback order
    const body = { uris: trackUris };
    if (offsetUri) {
      body.offset = { uri: offsetUri };
    }
    if (positionMs > 0) {
      body.position_ms = positionMs;
    }
    return this._apiRequest('PUT', '/v1/me/player/play', body);
  }
}

module.exports = { SpotifyClient };
