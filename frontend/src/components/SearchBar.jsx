import { useState, useCallback, useMemo } from 'react';
import TrackItem from './TrackItem';

function SearchBar({ apiUrl, onAddTrack, onVote, playlistTracks = [], votes = {} }) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState([]);
  const [loading, setLoading] = useState(false);
  const [addingTrack, setAddingTrack] = useState(null);
  const [feedback, setFeedback] = useState(null); // { trackId, message }

  // Create a Map of playlist tracks by ID for fast lookup
  const playlistTrackMap = useMemo(() => new Map(playlistTracks.map(t => [t.id, t])), [playlistTracks]);

  // Split API results into those in playlist and those not in playlist
  const { inPlaylistResults, newResults } = useMemo(() => {
    const inPlaylist = [];
    const notInPlaylist = [];
    for (const track of results) {
      if (playlistTrackMap.has(track.id)) {
        // Use the playlist version of the track (has same data but ensures consistency)
        inPlaylist.push(playlistTrackMap.get(track.id));
      } else {
        notInPlaylist.push(track);
      }
    }
    return { inPlaylistResults: inPlaylist, newResults: notInPlaylist };
  }, [results, playlistTrackMap]);

  const debounce = (fn, delay) => {
    let timeoutId;
    return (...args) => {
      clearTimeout(timeoutId);
      timeoutId = setTimeout(() => fn(...args), delay);
    };
  };

  const searchTracks = useCallback(
    debounce(async (searchQuery) => {
      if (!searchQuery.trim()) {
        setResults([]);
        return;
      }

      setLoading(true);
      try {
        const res = await fetch(`${apiUrl}/api/search?q=${encodeURIComponent(searchQuery)}`);
        if (res.ok) {
          const data = await res.json();
          setResults(data.tracks || []);
        }
      } catch (error) {
        console.error('Search error:', error);
      } finally {
        setLoading(false);
      }
    }, 300),
    [apiUrl]
  );

  const handleInputChange = (e) => {
    const value = e.target.value;
    setQuery(value);
    searchTracks(value);
  };

  const handleClearSearch = () => {
    setQuery('');
    setResults([]);
  };

  const handleAddTrack = async (track) => {
    setAddingTrack(track.id);
    try {
      const action = await onAddTrack(track);
      // Show feedback based on action
      if (action === 'upvoted') {
        setFeedback({ trackId: track.id, message: 'Upvoted!' });
      } else if (action === 'added') {
        setFeedback({ trackId: track.id, message: 'Added!' });
      }
      // Clear feedback after delay, then remove from results
      setTimeout(() => {
        setFeedback(null);
        setResults(prev => prev.filter(t => t.id !== track.id));
      }, 1000);
    } finally {
      setAddingTrack(null);
    }
  };

  const hasResults = inPlaylistResults.length > 0 || newResults.length > 0;

  return (
    <div className="search-bar">
      <h3>Search Songs</h3>
      <div className="search-input-wrapper">
        <input
          type="text"
          className="search-input"
          placeholder="Search for a song..."
          value={query}
          onChange={handleInputChange}
        />
        {query && (
          <button className="clear-search-btn" onClick={handleClearSearch} title="Clear search">
            &times;
          </button>
        )}
      </div>
      {loading && <div className="loading-indicator">Searching...</div>}
      <div className="search-results">
        {inPlaylistResults.length > 0 && (
          <div className="search-group">
            <div className="search-group-header">In Playlist</div>
            {inPlaylistResults.map((track) => (
              <TrackItem
                key={track.id}
                track={track}
                voteData={votes[track.id]}
                onVote={onVote}
              />
            ))}
          </div>
        )}
        {newResults.length > 0 && (
          <div className="search-group">
            {inPlaylistResults.length > 0 && <div className="search-group-header">Add New</div>}
            {newResults.map((track) => (
              <TrackItem
                key={track.id}
                track={track}
                onAdd={() => handleAddTrack(track)}
                isAdding={addingTrack === track.id}
                feedbackMessage={feedback?.trackId === track.id ? feedback.message : null}
              />
            ))}
          </div>
        )}
        {query && !loading && !hasResults && (
          <div className="no-results">No songs found</div>
        )}
      </div>
    </div>
  );
}

export default SearchBar;
