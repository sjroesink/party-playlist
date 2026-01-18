const express = require('express');
const router = express.Router();

// In-memory storage for active playlist
let activePlaylistId = null;

// In-memory storage for votes
// Format: { trackId: { upvotes: Set<sessionId>, downvotes: Set<sessionId> } }
const votes = {};

// Active playlist - the tracks that are actually playing (managed separately from Spotify playlist)
let activePlaylistTracks = [];

// Debounce timer for playlist updates
let debounceTimer = null;
const DEBOUNCE_MS = 1500; // 1.5 seconds

// Track the currently playing track to detect song changes
let currentlyPlayingTrackId = null;

// Polling interval for track changes
let trackPollingInterval = null;
const TRACK_POLL_MS = 5000; // Check every 5 seconds

// Helper function to get vote data for a track
const getVoteData = (trackId, sessionId = null) => {
  const trackVotes = votes[trackId] || { upvotes: new Set(), downvotes: new Set() };
  const upvoteCount = trackVotes.upvotes.size;
  const downvoteCount = trackVotes.downvotes.size;

  let userVote = null;
  if (sessionId) {
    if (trackVotes.upvotes.has(sessionId)) {
      userVote = 'up';
    } else if (trackVotes.downvotes.has(sessionId)) {
      userVote = 'down';
    }
  }

  return {
    trackId,
    upvotes: upvoteCount,
    downvotes: downvoteCount,
    score: upvoteCount - downvoteCount,
    userVote
  };
};

// Helper function to get all votes
const getAllVotes = (sessionId = null) => {
  const result = {};
  for (const trackId of Object.keys(votes)) {
    result[trackId] = getVoteData(trackId, sessionId);
  }
  return result;
};

// Helper function to sort activePlaylistTracks by votes
const getSortedPlaylist = () => {
  return [...activePlaylistTracks]
    .map((track, originalIndex) => ({ track, originalIndex }))
    .sort((a, b) => {
      const scoreA = getVoteData(a.track.id).score;
      const scoreB = getVoteData(b.track.id).score;
      if (scoreA !== scoreB) {
        return scoreB - scoreA; // Higher score first
      }
      return a.originalIndex - b.originalIndex; // Maintain insertion order for equal scores
    })
    .map(item => item.track);
};

// Helper function to check if a track is in the activePlaylistTracks
const isTrackInPlaylist = (trackId) => {
  return activePlaylistTracks.some(track => track.id === trackId);
};

// Update Spotify playback directly (debounced)
const updatePlayback = async (spotify, wss) => {
  try {
    const sortedTracks = getSortedPlaylist();
    if (sortedTracks.length === 0) return;

    // Get current playback state to preserve position
    const playbackState = await spotify.getPlaybackState();
    let currentTrackUri = null;
    let positionMs = 0;

    if (playbackState && playbackState.item) {
      currentTrackUri = playbackState.item.uri;
      positionMs = playbackState.progress_ms || 0;

      // Clear votes when a new song starts playing
      const playingTrackId = playbackState.item.id;
      if (playingTrackId && playingTrackId !== currentlyPlayingTrackId) {
        console.log(`New track started playing: ${playbackState.item.name}`);
        currentlyPlayingTrackId = playingTrackId;

        // Clear votes for this track
        if (votes[playingTrackId]) {
          votes[playingTrackId] = { upvotes: new Set(), downvotes: new Set() };
          console.log(`Cleared votes for track: ${playingTrackId}`);

          // Broadcast vote cleared (include clearUserVote flag to reset UI state)
          wss.broadcast({
            type: 'vote:updated',
            trackId: playingTrackId,
            upvotes: 0,
            downvotes: 0,
            score: 0,
            clearUserVote: true
          });
        }
      }
    }

    // Build URIs array with current track FIRST, then remaining tracks sorted by votes
    // This ensures all upcoming tracks appear in Spotify's playback
    let uris;
    let reorderedTracks;

    if (currentTrackUri) {
      // Find if current track is in our playlist
      const currentTrackIndex = sortedTracks.findIndex(t => t.uri === currentTrackUri);

      if (currentTrackIndex !== -1) {
        // Current track is in playlist - put it first, then rest sorted by votes
        const currentTrack = sortedTracks[currentTrackIndex];
        const otherTracks = sortedTracks.filter((_, i) => i !== currentTrackIndex);
        reorderedTracks = [currentTrack, ...otherTracks];
      } else {
        // Current track not in playlist (playing something else) - just use sorted order
        reorderedTracks = sortedTracks;
      }
    } else {
      // No current playback - use sorted order
      reorderedTracks = sortedTracks;
    }

    uris = reorderedTracks.map(track => track.uri);

    console.log(`UpdatePlayback: ${uris.length} tracks, current: ${currentTrackUri}`);
    reorderedTracks.forEach((track, i) => {
      const score = getVoteData(track.id).score;
      console.log(`  ${i + 1}. ${track.name} (score: ${score})`);
    });

    // Update Spotify playback - start from first track (current) with preserved position
    await spotify.startPlaybackWithQueue(uris, uris[0], positionMs);
    console.log('UpdatePlayback: Spotify playback updated');

    // Broadcast playlist reorder (send the vote-sorted order for UI)
    wss.broadcast({
      type: 'playlist:reordered',
      tracks: sortedTracks
    });
  } catch (error) {
    console.error('Failed to update playback:', error);
  }
};

// Debounced version of updatePlayback
const updatePlaybackDebounced = (spotify, wss) => {
  clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    updatePlayback(spotify, wss);
  }, DEBOUNCE_MS);
};

// Get configured playlist name from env
const PLAYLIST_NAME = process.env.PLAYLIST_NAME;

// Middleware to check authentication
const requireAuth = (req, res, next) => {
  const spotify = req.app.get('spotify');
  if (!spotify.isAuthenticated()) {
    return res.status(401).json({ error: 'Not authenticated' });
  }
  next();
};

// Get user's playlists
router.get('/playlists', requireAuth, async (req, res) => {
  try {
    const spotify = req.app.get('spotify');
    const result = await spotify.getUserPlaylists();
    res.json(result.items);
  } catch (error) {
    console.error('Get playlists error:', error);
    res.status(500).json({ error: error.message });
  }
});

// Initialize playlist - find by name or create collaborative playlist
router.post('/playlist/init', requireAuth, async (req, res) => {
  try {
    if (!PLAYLIST_NAME) {
      return res.status(400).json({ error: 'PLAYLIST_NAME not configured' });
    }

    const spotify = req.app.get('spotify');

    // Try to find existing playlist by name
    let playlist = await spotify.findPlaylistByName(PLAYLIST_NAME);

    if (!playlist) {
      // Create new collaborative playlist
      playlist = await spotify.createPlaylist(
        PLAYLIST_NAME,
        'Party Queue - collaborative playlist',
        false,
        true
      );
    }

    activePlaylistId = playlist.id;

    // Get tracks from playlist and populate activePlaylistTracks
    const tracksResult = await spotify.getPlaylistTracks(activePlaylistId);
    activePlaylistTracks = tracksResult.items
      .map(item => item.track)
      .filter(track => track !== null);

    console.log(`Init: loaded ${activePlaylistTracks.length} tracks into activePlaylistTracks`);

    const { sessionId } = req.query;

    // Return sorted playlist
    res.json({
      playlist,
      tracks: getSortedPlaylist(),
      votes: getAllVotes(sessionId)
    });
  } catch (error) {
    console.error('Init playlist error:', error);
    res.status(500).json({ error: error.message });
  }
});

// Set active playlist
router.post('/playlist/select', requireAuth, async (req, res) => {
  try {
    const { playlistId } = req.body;
    const spotify = req.app.get('spotify');

    // Verify playlist exists
    const playlist = await spotify.getPlaylist(playlistId);
    activePlaylistId = playlistId;

    // Broadcast playlist change
    const wss = req.app.get('wss');
    wss.broadcast({ type: 'playlist:selected', playlist });

    res.json(playlist);
  } catch (error) {
    console.error('Select playlist error:', error);
    res.status(500).json({ error: error.message });
  }
});

// Create new playlist
router.post('/playlist/create', requireAuth, async (req, res) => {
  try {
    const { name, description } = req.body;
    const spotify = req.app.get('spotify');

    const playlist = await spotify.createPlaylist(name, description || 'Party Queue playlist');
    activePlaylistId = playlist.id;

    // Broadcast playlist creation
    const wss = req.app.get('wss');
    wss.broadcast({ type: 'playlist:selected', playlist });

    res.json(playlist);
  } catch (error) {
    console.error('Create playlist error:', error);
    res.status(500).json({ error: error.message });
  }
});

// Get active playlist
router.get('/playlist', async (req, res) => {
  try {
    if (!activePlaylistId) {
      return res.json({ playlist: null, tracks: [], votes: {} });
    }

    const spotify = req.app.get('spotify');
    if (!spotify.isAuthenticated()) {
      return res.status(401).json({ error: 'Not authenticated' });
    }

    const { sessionId } = req.query;

    const playlist = await spotify.getPlaylist(activePlaylistId);

    // Return sorted activePlaylistTracks instead of fetching from Spotify
    res.json({
      playlist,
      tracks: getSortedPlaylist(),
      votes: getAllVotes(sessionId)
    });
  } catch (error) {
    console.error('Get playlist error:', error);
    res.status(500).json({ error: error.message });
  }
});

// Add track to playlist (or upvote if already exists)
router.post('/playlist/tracks', async (req, res) => {
  try {
    if (!activePlaylistId) {
      return res.status(400).json({ error: 'No playlist selected' });
    }

    const spotify = req.app.get('spotify');
    if (!spotify.isAuthenticated()) {
      return res.status(401).json({ error: 'Not authenticated' });
    }

    const { trackUri, track, sessionId } = req.body;
    const wss = req.app.get('wss');

    // Check if track is already in activePlaylistTracks
    if (isTrackInPlaylist(track.id)) {
      // Track exists - automatically upvote it
      if (!votes[track.id]) {
        votes[track.id] = { upvotes: new Set(), downvotes: new Set() };
      }

      const trackVotes = votes[track.id];
      // Only upvote if not already upvoted by this session
      if (!trackVotes.upvotes.has(sessionId)) {
        trackVotes.downvotes.delete(sessionId);
        trackVotes.upvotes.add(sessionId);

        const voteData = getVoteData(track.id, sessionId);

        // Broadcast vote update
        wss.broadcast({
          type: 'vote:updated',
          trackId: track.id,
          upvotes: voteData.upvotes,
          downvotes: voteData.downvotes,
          score: voteData.score
        });

        // Update Spotify playback (debounced)
        updatePlaybackDebounced(spotify, wss);
      }

      return res.json({
        success: true,
        action: 'upvoted',
        track
      });
    }

    // Track doesn't exist - add to activePlaylistTracks and playlist
    activePlaylistTracks.push(track);
    await spotify.addTrackToPlaylist(activePlaylistId, trackUri);

    console.log(`Added track to playlist: ${track.name} (total: ${activePlaylistTracks.length})`);

    // Broadcast track addition
    wss.broadcast({
      type: 'track:added',
      track,
      playlistId: activePlaylistId
    });

    // Update Spotify playback (debounced)
    updatePlaybackDebounced(spotify, wss);

    res.json({
      success: true,
      action: 'added',
      track
    });
  } catch (error) {
    console.error('Add track error:', error);
    res.status(500).json({ error: error.message });
  }
});

// Vote on a track
router.post('/playlist/vote', async (req, res) => {
  try {
    const { trackId, sessionId, vote } = req.body;

    if (!trackId || !sessionId) {
      return res.status(400).json({ error: 'trackId and sessionId are required' });
    }

    if (!['up', 'down', 'remove'].includes(vote)) {
      return res.status(400).json({ error: 'vote must be "up", "down", or "remove"' });
    }

    if (!activePlaylistId) {
      return res.status(400).json({ error: 'No playlist selected' });
    }

    const spotify = req.app.get('spotify');
    if (!spotify.isAuthenticated()) {
      return res.status(401).json({ error: 'Not authenticated' });
    }

    // Initialize track votes if not exists
    if (!votes[trackId]) {
      votes[trackId] = { upvotes: new Set(), downvotes: new Set() };
    }

    const trackVotes = votes[trackId];

    // Handle vote
    if (vote === 'remove') {
      trackVotes.upvotes.delete(sessionId);
      trackVotes.downvotes.delete(sessionId);
    } else if (vote === 'up') {
      // If already upvoted, remove the vote (toggle)
      if (trackVotes.upvotes.has(sessionId)) {
        trackVotes.upvotes.delete(sessionId);
      } else {
        // Remove any existing downvote and add upvote
        trackVotes.downvotes.delete(sessionId);
        trackVotes.upvotes.add(sessionId);
      }
    } else if (vote === 'down') {
      // If already downvoted, remove the vote (toggle)
      if (trackVotes.downvotes.has(sessionId)) {
        trackVotes.downvotes.delete(sessionId);
      } else {
        // Remove any existing upvote and add downvote
        trackVotes.upvotes.delete(sessionId);
        trackVotes.downvotes.add(sessionId);
      }
    }

    const voteData = getVoteData(trackId, sessionId);

    // Broadcast vote update
    const wss = req.app.get('wss');
    wss.broadcast({
      type: 'vote:updated',
      trackId,
      upvotes: voteData.upvotes,
      downvotes: voteData.downvotes,
      score: voteData.score
    });

    // Update Spotify playback (debounced to avoid interrupting playback)
    updatePlaybackDebounced(spotify, wss);

    res.json({
      success: true,
      votes: voteData
    });
  } catch (error) {
    console.error('Vote error:', error);
    res.status(500).json({ error: error.message });
  }
});

// Search tracks
router.get('/search', async (req, res) => {
  try {
    const spotify = req.app.get('spotify');
    if (!spotify.isAuthenticated()) {
      return res.status(401).json({ error: 'Not authenticated' });
    }

    const { q } = req.query;
    if (!q) {
      return res.json({ tracks: [] });
    }

    const result = await spotify.search(q, ['track'], 20);
    res.json({ tracks: result.tracks.items });
  } catch (error) {
    console.error('Search error:', error);
    res.status(500).json({ error: error.message });
  }
});

// Check for track changes and clear votes when a new song starts
const checkTrackChange = async (spotify, wss) => {
  try {
    if (!spotify.isAuthenticated()) return;

    const playbackState = await spotify.getPlaybackState();
    if (!playbackState || !playbackState.item) return;

    const playingTrackId = playbackState.item.id;
    if (playingTrackId && playingTrackId !== currentlyPlayingTrackId) {
      console.log(`Track changed to: ${playbackState.item.name}`);
      currentlyPlayingTrackId = playingTrackId;

      // Clear votes for this track
      if (votes[playingTrackId]) {
        votes[playingTrackId] = { upvotes: new Set(), downvotes: new Set() };
        console.log(`Cleared votes for track: ${playingTrackId}`);

        // Broadcast vote cleared (include clearUserVote flag to reset UI state)
        wss.broadcast({
          type: 'vote:updated',
          trackId: playingTrackId,
          upvotes: 0,
          downvotes: 0,
          score: 0,
          clearUserVote: true
        });
      }
    }
  } catch (error) {
    console.error('Error checking track change:', error.message);
  }
};

// Start polling for track changes
const startTrackPolling = (spotify, wss) => {
  if (trackPollingInterval) {
    clearInterval(trackPollingInterval);
  }
  trackPollingInterval = setInterval(() => {
    checkTrackChange(spotify, wss);
  }, TRACK_POLL_MS);
  console.log('Track change polling started');
};

module.exports = router;
module.exports.startTrackPolling = startTrackPolling;
