import { useMemo } from 'react';
import TrackItem from './TrackItem';

function Playlist({ tracks, votes, onVote }) {
  // Sort tracks by score (highest first), preserving original order for equal scores
  const sortedTracks = useMemo(() => {
    return tracks
      .map((track, originalIndex) => ({ track, originalIndex }))
      .sort((a, b) => {
        const scoreA = votes[a.track.id]?.score || 0;
        const scoreB = votes[b.track.id]?.score || 0;

        // If scores are different, sort by score (descending)
        if (scoreA !== scoreB) {
          return scoreB - scoreA;
        }

        // If scores are equal, maintain original order
        return a.originalIndex - b.originalIndex;
      })
      .map(item => item.track);
  }, [tracks, votes]);

  return (
    <div className="playlist">
      <h3>Playlist ({tracks.length})</h3>
      {tracks.length === 0 ? (
        <div className="empty-playlist">
          <p>No tracks in playlist yet.</p>
          <p>Search for songs and add them!</p>
        </div>
      ) : (
        <div className="playlist-tracks">
          {sortedTracks.map((track, index) => (
            <TrackItem
              key={`${track.id}-${index}`}
              track={track}
              index={index + 1}
              showNumber
              voteData={votes[track.id]}
              onVote={onVote}
            />
          ))}
        </div>
      )}
    </div>
  );
}

export default Playlist;
