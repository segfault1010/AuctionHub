import { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowDown, MessageCircle, Send, Shield, X } from 'lucide-react';
import { api, commandId, type ChatMessage, type Room } from './room';
import './manager-chat.css';

const clock = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });

type Props = {
  room: Room;
  messages: ChatMessage[];
  token: string;
  receive: (state: Room) => void;
  projector: boolean;
};

export function ManagerChat({ room, messages, token, receive, projector }: Props) {
  const latest = messages.at(-1)?.id ?? 0;
  const [open, setOpen] = useState(false);
  const [read, setRead] = useState(latest);
  const [following, setFollowing] = useState(true);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const retry = useRef<{ id: string; text: string } | null>(null);
  const panelRef = useRef<HTMLElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const visible = open && !projector;
  const unread = messages.filter(m => m.id > read && m.senderId !== room.me).length;
  const length = Array.from(draft.trim()).length;

  useLayoutEffect(() => {
    const viewport = window.visualViewport;
    const panel = panelRef.current;
    if (!visible || !viewport || !panel) return;
    function fitKeyboard() {
      if (!viewport || !panel) return;
      const inset = Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop);
      panel.style.setProperty('--keyboard', inset + 'px');
      panel.style.setProperty('--available', viewport.height + 'px');
    }
    fitKeyboard();
    viewport.addEventListener('resize', fitKeyboard);
    viewport.addEventListener('scroll', fitKeyboard);
    return () => {
      viewport.removeEventListener('resize', fitKeyboard);
      viewport.removeEventListener('scroll', fitKeyboard);
    };
  }, [visible]);

  useLayoutEffect(() => {
    if (visible && following && log.current) {
      log.current.scrollTop = log.current.scrollHeight;
      setRead(latest);
    }
  }, [visible, following, latest]);

  async function sendMessage() {
    if (sending || !length || length > 300) return;
    const text = draft.trim();
    const pending = retry.current?.text === text ? retry.current : { id: commandId(), text };
    retry.current = pending;
    setSending(true);
    setError('');
    try {
      const state = await api<Room>('rooms/' + room.code + '/commands', { type: 'chat', ...pending }, token);
      if (mounted.current) receive(state);
      retry.current = null;
      setDraft('');
      setFollowing(true);
    } catch (problem) {
      setError((problem as Error).message);
    } finally {
      setSending(false);
    }
  }

  function close() {
    setOpen(false);
    toggle.current?.focus({ preventScroll: true });
  }

  if (projector) return null;
  return <>
    <button ref={toggle} className="secondary" aria-expanded={visible} aria-controls={visible ? 'manager-chat' : undefined}
      onClick={() => { setFollowing(true); setOpen(!open); }}>
      <MessageCircle size={17} /> Chat
      {unread > 0 && <span className="chat-count" aria-label={unread + ' unread'}>{unread}</span>}
    </button>
    {visible && createPortal(
      <section ref={panelRef} id="manager-chat" aria-label="Manager chat" onKeyDown={event => {
        if (event.key === 'Escape') close();
      }}>
        <div className="chat-heading">
          <MessageCircle size={20} /><h2>Manager chat</h2>
          <button className="icon-button" aria-label="Close chat" onClick={close}><X size={18} /></button>
        </div>
        <div className="chat-log" role="log" aria-label="Messages" ref={log} onScroll={event => {
          const list = event.currentTarget;
          setFollowing(list.scrollHeight - list.scrollTop - list.clientHeight < 24);
        }}>
          {!messages.length && <p className="muted">Start a conversation with the host and franchise managers.</p>}
          {messages.map(message => {
            const team = room.teams.find(team => team.id === message.teamId);
            const mine = message.senderId === room.me;
            return <article key={message.id} className={mine ? 'chat-mine' : ''} style={{ borderColor: team?.color }}>
              <div className="chat-sender">
                {team ? <img src={'/teams/' + team.id + '.webp'} alt={team.id} title={team.name} width="26" height="26" /> : <Shield size={18} />}
                <strong>{message.name}{mine && ' (you)'}</strong>
                {message.host && <b>HOST</b>}
                <time dateTime={new Date(message.at).toISOString()}>{clock.format(message.at)}</time>
              </div>
              <p>{message.text}</p>
            </article>;
          })}
        </div>
        {!following && <button className="secondary chat-latest" onClick={() => setFollowing(true)}>
          <ArrowDown size={15} /> Jump to latest
        </button>}
        {error && <p role="alert">{error}</p>}
        <form onSubmit={event => { event.preventDefault(); void sendMessage(); }}>
          <input aria-label="Chat message" placeholder="Message managers…" autoComplete="off" value={draft}
            readOnly={sending} onChange={event => {
              setDraft(event.target.value);
              setError('');
              retry.current = null;
            }} />
          {length >= 260 && <small aria-live="polite">{length}/300</small>}
          <button className="primary" aria-label="Send message" disabled={sending || !length || length > 300}><Send size={17} /></button>
        </form>
      </section>, document.body)}
  </>;
}
