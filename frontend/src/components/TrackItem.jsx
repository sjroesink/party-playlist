function TrackItem({ track, index, showNumber, onAdd, isAdding, voteData, onVote, feedbackMessage }) {
  const formatDuration = (ms) => {
    const minutes = Math.floor(ms / 60000);
    const seconds = ((ms % 60000) / 1000).toFixed(0);
    return `${minutes}:${seconds.padStart(2, '0')}`;
  };

  const albumImage = track.album?.images?.[2]?.url || track.album?.images?.[0]?.url;
  const artistNames = track.artists?.map(a => a.name).join(', ');

  const score = voteData?.score || 0;
  const userVote = voteData?.userVote || null;

  const handleUpvote = () => {
    if (onVote) {
      onVote(track.id, 'up');
    }
  };

  const handleDownvote = () => {
    if (onVote) {
      onVote(track.id, 'down');
    }
  };

  return (
    <div className="track-item">
      {showNumber && <span className="track-number">{index}</span>}
      {albumImage && <img src={albumImage} alt="" />}
      <div className="track-info">
        <div className="track-name" title={track.name}>{track.name}</div>
        <div className="track-artist" title={artistNames}>{artistNames}</div>
      </div>
      <span className="track-duration">{formatDuration(track.duration_ms)}</span>
      {onVote && (
        <div className="vote-controls">
          <button
            className={`vote-btn vote-up ${userVote === 'up' ? 'active' : ''}`}
            onClick={handleUpvote}
            title="Upvote"
          >
            ▲
          </button>
          {score !== 0 && (
            <span className={`vote-score ${score > 0 ? 'positive' : 'negative'}`}>
              {score > 0 ? `+${score}` : score}
            </span>
          )}
          <button
            className={`vote-btn vote-down ${userVote === 'down' ? 'active' : ''}`}
            onClick={handleDownvote}
            title="Downvote"
          >
            ▼
          </button>
        </div>
      )}
      {onAdd && (
        feedbackMessage ? (
          <span className={`feedback-message ${feedbackMessage === 'Upvoted!' ? 'upvoted' : 'added'}`}>
            {feedbackMessage}
          </span>
        ) : (
          <button
            className="add-btn"
            onClick={onAdd}
            disabled={isAdding}
          >
            {isAdding ? '...' : 'Add'}
          </button>
        )
      )}
    </div>
  );
}

export default TrackItem;
