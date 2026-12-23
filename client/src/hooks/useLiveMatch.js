import { useCallback, useEffect, useRef, useState } from 'react';
import { createLiveMatchSocket } from '../services/socketService';
import { matchAiService, mergeCommentary } from '../services/matchAiService';

export default function useLiveMatch(matchId = 'demo') {
  const [liveViewId, setLiveViewId] = useState(matchId);
  const [status, setStatus] = useState('connecting');
  const [balls, setBalls] = useState([]);
  const [error, setError] = useState(null);
  const [predictionEventRevision, setPredictionEventRevision] = useState(0);
  const [chatMessages, setChatMessages] = useState([]);
  const [commentaryView, setCommentaryView] = useState(() => ({
    matchId,
    records: [],
    error: null,
    loading: true
  }));
  const commentaryLoaderRef = useRef(() => {});
  const retryCommentary = useCallback(() => commentaryLoaderRef.current(), []);

  useEffect(() => {
    let active = true;
    setLiveViewId(matchId);
    setStatus('connecting');
    setBalls([]);
    setError(null);
    setPredictionEventRevision(0);
    setChatMessages([]);
    setCommentaryView({ matchId, records: [], error: null, loading: true });
    function loadCommentary() {
      setCommentaryView((current) => current.matchId !== matchId
        ? current
        : { ...current, error: null, loading: true });
      matchAiService.getCommentary(matchId)
        .then((result) => {
          if (active) {
            const matchCommentary = (result.commentary || [])
              .filter((record) => record.matchId === matchId);
            setCommentaryView((current) => current.matchId !== matchId
              ? current
              : {
                ...current,
                records: mergeCommentary(current.records, matchCommentary, matchId),
                error: null
              });
          }
        })
        .catch(() => {
          if (active) {
            setCommentaryView((current) => current.matchId !== matchId
              ? current
              : { ...current, error: new Error('Unable to load AI commentary.') });
          }
        })
        .finally(() => {
          if (active) {
            setCommentaryView((current) => current.matchId !== matchId
              ? current
              : { ...current, loading: false });
          }
        });
    }
    commentaryLoaderRef.current = loadCommentary;
    loadCommentary();
    const connection = createLiveMatchSocket({
      matchId,
      onBall(ball) {
        if (!active || ball?.matchId !== matchId) return;
        setBalls((current) => [...current, ball].slice(-30));
      },
      onPredictionEvent(event) {
        if (!active || event?.matchId !== matchId) return;
        setPredictionEventRevision((revision) => revision + 1);
      },
      onChatMessage(message) {
        if (!active || message?.matchId !== matchId) return;
        setChatMessages((current) => {
          if (current.some((item) => item.messageId === message.messageId)) return current;
          return [...current, message].slice(-100);
        });
      },
      onCommentaryUpdate(record) {
        if (!active || record.matchId !== matchId) return;
        setCommentaryView((current) => current.matchId !== matchId
          ? current
          : {
            ...current,
            records: mergeCommentary(current.records, [record], matchId)
          });
      },
      onCommentaryStatus(record) {
        if (!active || record.matchId !== matchId) return;
        setCommentaryView((current) => current.matchId !== matchId
          ? current
          : {
            ...current,
            records: mergeCommentary(current.records, [record], matchId)
          });
      },
      onStatus(nextStatus) {
        if (!active) return;
        setStatus(nextStatus);
        if (nextStatus === 'connected') {
          setPredictionEventRevision((revision) => revision + 1);
          loadCommentary();
        }
      },
      onError(error) {
        if (active) setError(error);
      }
    });
    return () => {
      active = false;
      if (commentaryLoaderRef.current === loadCommentary) {
        commentaryLoaderRef.current = () => {};
      }
      connection.disconnect();
    };
  }, [matchId]);

  const currentCommentaryView = commentaryView.matchId === matchId
    ? commentaryView
    : { records: [], error: null, loading: true };
  const isCurrentMatch = liveViewId === matchId;

  return {
    status: isCurrentMatch ? status : 'connecting',
    balls: isCurrentMatch ? balls : [],
    error: isCurrentMatch ? error : null,
    predictionEventRevision: isCurrentMatch ? predictionEventRevision : 0,
    chatMessages: isCurrentMatch ? chatMessages : [],
    commentary: currentCommentaryView.records,
    commentaryError: currentCommentaryView.error,
    commentaryLoading: currentCommentaryView.loading,
    retryCommentary
  };
}
