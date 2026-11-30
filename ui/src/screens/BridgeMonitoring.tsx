import { useMemo, useRef, useState, type FormEvent, type ReactNode, type RefObject } from 'react';
import { MAX_WORKSPACE_PATH, windowsFolder, type ClaudeSession, type Handoff, type Monitor, type MonitorEvent } from '../../shared/desktop-api';
import { Badge, StatusBadge, monitorTone } from '../components/Badge';
import { Confirm } from '../components/Confirm';
import { Empty } from '../components/Empty';
import { ErrorNotice } from '../components/ErrorNotice';
import { useApp } from '../state/app-state';
import { MAX_MONITOR_EVENTS, useBridgeMonitor } from '../state/bridge-monitor';
import { bridgeStatusName, fileSize, humanError, isolate, monitorEventName, monitorStateName, platformChannel, registrableTitle } from '../state/labels';
import { useRemote } from '../state/remote';
import { stripAnsi } from '../state/text';
import { useDetailFocus } from '../state/visibility';
import { ConversationDetail, ConversationName, When } from './bridge-parts';

type T = ReturnType<typeof useApp>['t'];
/** What can be watched: a registry conversation, or a Claude Code session that is registered first. */
type WatchTarget = { conversationId: string } | { sessionId: string; workspace: string; title: string | null };
type Outcome = { ok: true; did: 'watch' | 'stop' } | { ok: false; error: string } | null;

const nameText = (t: T, id: string, title: string | null): string => title ?? `${t('bridge.untitled')} ${id.slice(0, 8)}`;

/**
 * Starting and stopping a watch through the daemon's own bridge tools. Watching only reads, so it starts without a question; a session
 * that is not in the registry yet is registered first (bridge_register), then watched (bridge_watch). What the daemon answers when it
 * refuses is kept word for word.
 */
function useWatchActions(after: () => void): { busy: boolean; outcome: Outcome; start: (target: WatchTarget) => Promise<void>; stop: (conversationId: string) => Promise<void>; clear: () => void } {
  const { request } = useApp();
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<Outcome>(null);
  const finish = (next: Outcome): void => { setOutcome(next); setBusy(false); after(); };
  const start = async (target: WatchTarget): Promise<void> => {
    setBusy(true); setOutcome(null);
    let id: string;
    if ('conversationId' in target) id = target.conversationId;
    else {
      const title = registrableTitle(target.title);
      const registered = await request({ method: 'bridge.register', sessionId: target.sessionId, workspace: target.workspace, ...(title ? { title } : {}) });
      if (!registered.ok) { finish({ ok: false, error: registered.error }); return; }
      id = registered.value.id;
    }
    const reply = await request({ method: 'bridge.watch', id });
    finish(reply.ok ? { ok: true, did: 'watch' } : { ok: false, error: reply.error });
  };
  const stop = async (conversationId: string): Promise<void> => {
    setBusy(true); setOutcome(null);
    const reply = await request({ method: 'bridge.watch', id: conversationId, stop: true });
    finish(reply.ok ? { ok: true, did: 'stop' } : { ok: false, error: reply.error });
  };
  return { busy, outcome, start, stop, clear: () => setOutcome(null) };
}

function OutcomeLine({ outcome }: { outcome: Outcome }): ReactNode {
  const { t } = useApp();
  if (!outcome) return null;
  return outcome.ok ? <p className="notice" data-tone="ok" role="status">{t(outcome.did === 'stop' ? 'bridge.mon.stopDone' : 'bridge.mon.watchDone')}</p>
    : <p className="notice" role="alert">{t('bridge.mon.notDone')} <bdi>{outcome.error}</bdi></p>;
}

/** The one question before a watch ends (shared confirmation; the safe answer keeps watching). */
function StopQuestion({ name, busy, restoreFocus, onYes, onNo }: { name: string; busy: boolean; restoreFocus: RefObject<HTMLElement | null>; onYes: () => void; onNo: () => void }): ReactNode {
  const { t } = useApp();
  return <Confirm label={t('bridge.mon.stop')} text={t('bridge.mon.stopConfirm', { title: isolate(name) })} yes={t('bridge.mon.stopYes')} no={t('bridge.mon.keepWatching')} danger={false}
    busy={busy} restoreFocus={restoreFocus} onYes={onYes} onNo={onNo} />;
}

// ---- monitored conversations -----------------------------------------------------------------------------------------------------------

function Monitors({ monitors, loading, filter, onFilter, onChanged }: { monitors: Monitor[] | undefined; loading: boolean; filter: string | null; onFilter: (id: string | null) => void; onChanged: () => void }): ReactNode {
  const { t, dateTime } = useApp();
  const actions = useWatchActions(onChanged);
  const [stopping, setStopping] = useState<Monitor | null>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const confirmStop = async (): Promise<void> => { if (!stopping) return; await actions.stop(stopping.conversationId); setStopping(null); };
  return (
    <section className="card" aria-labelledby="monitors-title">
      <h2 id="monitors-title">{t('bridge.mon.title')}</h2>
      <p className="muted">{t('bridge.mon.readOnly')}</p>
      {loading ? <p className="page-intro" role="status">{t('common.loading')}</p> : null}
      {monitors?.length === 0 ? <Empty compact title={t('bridge.mon.empty')} /> : null}
      {monitors && monitors.length > 0 ? (
        <div className="table-wrap">
          <table className="table">
            <caption className="visually-hidden">{t('bridge.mon.title')}</caption>
            <thead><tr>
              <th scope="col">{t('bridge.colTitle')}</th><th scope="col">{t('bridge.colPlatform')}</th><th scope="col">{t('bridge.mon.colState')}</th><th scope="col">{t('bridge.mon.colDoing')}</th>
              <th scope="col">{t('bridge.mon.colPending')}</th><th scope="col">{t('bridge.mon.colActivity')}</th><th scope="col">{t('bridge.mon.colWatching')}</th>
            </tr></thead>
            <tbody>
              {monitors.map((monitor) => {
                const id = monitor.conversationId; const name = nameText(t, id, monitor.title);
                const since = monitor.pendingSince && !Number.isNaN(Date.parse(monitor.pendingSince)) ? t('bridge.mon.pendingSince', { time: dateTime(monitor.pendingSince) }) : null;
                return (
                  <tr key={id} data-selected={filter === id || stopping?.conversationId === id}>
                    <th scope="row"><button type="button" className="row-button" aria-pressed={filter === id} onClick={() => onFilter(filter === id ? null : id)}><ConversationName id={id} title={monitor.title} /></button></th>
                    <td>{platformChannel(t, monitor.platform, monitor.channel) || t('common.dash')}</td>
                    <td><Badge tone={monitorTone(monitor.state)}>{monitorStateName(t, monitor.state)}</Badge></td>
                    {/* What the conversation or the daemon says it is doing: plain text from outside, in its own direction. */}
                    <td>{monitor.detail ? <bdi>{monitor.detail}</bdi> : t('common.dash')}</td>
                    <td>{monitor.pendingTool ? <><bdi className="ltr mono">{monitor.pendingTool}</bdi>{since ? <div className="muted">{since}</div> : null}</> : t('common.dash')}</td>
                    <td><When iso={monitor.lastActivityAt} /></td>
                    <td>
                      {monitor.active
                        ? <button type="button" className="btn" disabled={actions.busy} aria-label={`${t('bridge.mon.stop')}: ${name}`} onClick={(event) => { trigger.current = event.currentTarget; actions.clear(); setStopping(monitor); }}>{t('bridge.mon.stop')}</button>
                        : (
                          <div className="row">
                            <span className="muted">{t('bridge.mon.notWatched')}</span>
                            <button type="button" className="btn" disabled={actions.busy} aria-label={`${t('bridge.mon.watchAgain')}: ${name}`} onClick={() => void actions.start({ conversationId: id })}>{t('bridge.mon.watchAgain')}</button>
                          </div>
                        )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : null}
      {stopping ? <StopQuestion name={nameText(t, stopping.conversationId, stopping.title)} busy={actions.busy} restoreFocus={trigger} onYes={() => void confirmStop()} onNo={() => setStopping(null)} /> : null}
      <OutcomeLine outcome={actions.outcome} />
    </section>
  );
}

// ---- live events -----------------------------------------------------------------------------------------------------------------------

interface Opened { seq: number; conversationId: string; messageId: number | null }

function Events({ events, loaded, loading, fresh, today, filter, titles, opened, onOpen, onShowAll }: {
  events: MonitorEvent[]; loaded: boolean; loading: boolean; fresh: number; today: number | null; filter: string | null; titles: Map<string, string | null>; opened: Opened | null; onOpen: (event: MonitorEvent) => void; onShowAll: () => void;
}): ReactNode {
  const { t, num } = useApp();
  const heading = useRef<HTMLHeadingElement>(null);
  // Newest first, like the Activity screen.
  const rows = useMemo(() => events.filter((event) => filter === null || event.conversationId === filter).reverse(), [events, filter]);
  const showAll = (): void => { onShowAll(); heading.current?.focus(); }; // the button leaves with the filter: the focus goes to the heading, not nowhere
  return (
    <section className="card" aria-labelledby="events-title">
      <div className="detail-head">
        <h2 id="events-title" className="grow" ref={heading} tabIndex={-1}>{t('bridge.events.title')}</h2>
        {filter ? <button type="button" className="btn" onClick={showAll}>{t('bridge.events.showAll')}</button> : null}
      </div>
      <p className="muted">{filter ? t('bridge.events.of', { title: isolate(nameText(t, filter, titles.get(filter) ?? null)) }) : `${t('bridge.events.all')} ${t('bridge.mon.filterHint')}`}</p>
      {/* The list itself is not a live region: only this short line is announced, politely, when a poll brings new events. */}
      <p className="visually-hidden" role="status">{fresh > 0 ? t('bridge.events.new', { n: num(fresh) }) : ''}</p>
      {loading ? <p className="page-intro" role="status">{t('common.loading')}</p> : null}
      {loaded && rows.length === 0 ? <Empty compact title={t(filter ? 'bridge.events.emptyFor' : 'bridge.events.empty')} /> : null}
      {rows.length > 0 ? (
        <>
          <p className="notice" role="note">{t('common.untrusted')}</p>
          <div className="table-wrap table-scroll" role="group" aria-labelledby="events-title" tabIndex={0}>
            <table className="table">
              <caption className="visually-hidden">{t('bridge.events.title')}</caption>
              {/* Three columns, so the list fits beside the detail pane without scrolling sideways: when, what kind (with the state it
                  left the conversation in), and what happened (with the conversation it belongs to while all are shown). */}
              <thead><tr><th scope="col">{t('bridge.events.colTime')}</th><th scope="col">{t('bridge.events.colType')}</th><th scope="col">{t('bridge.events.colSummary')}</th></tr></thead>
              <tbody>
                {rows.map((event) => (
                  <tr key={event.seq} data-selected={opened?.seq === event.seq}>
                    <td><When iso={event.at} today={today} /></td>
                    <td>
                      <div className="stack-tight">
                        <span>{monitorEventName(t, event.type)}</span>
                        {event.state ? <Badge tone={monitorTone(event.state)}>{monitorStateName(t, event.state)}</Badge> : null}
                      </div>
                    </td>
                    {/* The summary is plain text from the conversation. A message event opens that conversation's recorded messages. */}
                    <th scope="row">
                      {filter === null ? <div className="muted"><ConversationName id={event.conversationId} title={titles.get(event.conversationId) ?? null} /></div> : null}
                      {event.type === 'message'
                        ? <button type="button" className="row-button row-button-block" aria-pressed={opened?.seq === event.seq} onClick={() => onOpen(event)}><bdi className="clamp-2">{event.summary}</bdi></button>
                        : <bdi>{event.summary}</bdi>}
                    </th>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {events.length >= MAX_MONITOR_EVENTS ? <p className="muted">{t('bridge.events.kept', { n: num(MAX_MONITOR_EVENTS) })}</p> : null}
        </>
      ) : null}
    </section>
  );
}

// ---- hand-offs -------------------------------------------------------------------------------------------------------------------------

function Handoffs({ handoffs, loaded, loading, titles }: { handoffs: Handoff[]; loaded: boolean; loading: boolean; titles: Map<string, string | null> }): ReactNode {
  const { t } = useApp();
  return (
    <section className="card" aria-labelledby="handoffs-title">
      <div className="detail-head"><h2 id="handoffs-title" className="grow">{t('bridge.handoffs')}</h2><a className="btn" href="#/tasks?view=queue">{t('bridge.openTasks')}</a></div>
      <p className="muted">{t('bridge.handoffsText')}</p>
      {loading ? <p className="page-intro" role="status">{t('common.loading')}</p> : null}
      {loaded && handoffs.length === 0 ? <Empty compact title={t('bridge.handoffsEmpty')} /> : null}
      {handoffs.length > 0 ? (
        <div className="table-wrap">
          <table className="table">
            <caption className="visually-hidden">{t('bridge.handoffs')}</caption>
            <thead><tr>
              <th scope="col">{t('bridge.colInstruction')}</th><th scope="col">{t('bridge.colTo')}</th><th scope="col">{t('bridge.colStatus')}</th><th scope="col">{t('tasks.colUpdated')}</th>
              <th scope="col">{t('bridge.colTask')}</th><th scope="col">{t('bridge.colError')}</th>
            </tr></thead>
            <tbody>
              {handoffs.map((handoff) => (
                <tr key={handoff.handoffId}>
                  <th scope="row"><bdi>{handoff.instruction || t('common.dash')}</bdi></th>
                  <td>{handoff.conversationId ? <ConversationName id={handoff.conversationId} title={titles.get(handoff.conversationId) ?? null} /> : t('bridge.handoffNew')}</td>
                  <td><StatusBadge status={handoff.status}>{bridgeStatusName(t, handoff.status)}</StatusBadge></td>
                  <td><When iso={handoff.updatedAt ?? handoff.createdAt} /></td>
                  <td>{handoff.jobId ? <bdi className="ltr mono" title={handoff.jobId}>{handoff.jobId.slice(0, 8)}</bdi> : t('common.dash')}</td>
                  <td>{handoff.error ? <bdi className="ltr" lang="en">{humanError(t, stripAnsi(handoff.error).slice(0, 200))}</bdi> : t('common.dash')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </section>
  );
}

// ---- discovering Claude Code sessions --------------------------------------------------------------------------------------------------

function SessionRows({ workspace, changes, onChanged }: { workspace: string; changes: number; onChanged: () => void }): ReactNode {
  const { request, t, num } = useApp();
  // keepPrevious: after a watch starts or stops the list is read again and stays on screen meanwhile. A new folder is a new component.
  const list = useRemote(`bridge-sessions:${changes}`, () => request({ method: 'bridge.sessions', workspace }), true, true);
  const actions = useWatchActions(onChanged);
  const [stopping, setStopping] = useState<ClaudeSession | null>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const confirmStop = async (): Promise<void> => { if (!stopping?.conversationId) return; await actions.stop(stopping.conversationId); setStopping(null); };
  const name = (session: ClaudeSession): string => session.title ?? `${t('bridge.discover.untitled')} ${session.sessionId.slice(0, 8)}`;
  return (
    <div className="stack stack-top">
      {/* The daemon's own sentence, word for word (for example a folder it may not read). */}
      {list.error ? <p className="notice" role="alert">{t('bridge.discover.notListed')} <bdi>{list.error}</bdi></p> : null}
      {list.data === undefined && !list.error ? <p className="page-intro" role="status">{t('bridge.discover.reading')}</p> : null}
      {list.data ? (
        <>
          <p className="muted">{t('bridge.discover.found')} <bdi className="ltr mono">{list.data.workspace}</bdi></p>
          {list.data.sessions.length === 0 ? <Empty compact title={t('bridge.discover.empty')} /> : (
            <div className="table-wrap">
              <table className="table">
                <caption className="visually-hidden">{t('bridge.discover.title')}</caption>
                <thead><tr>
                  <th scope="col">{t('bridge.discover.colSession')}</th><th scope="col">{t('bridge.discover.colChanged')}</th><th scope="col">{t('bridge.discover.colSize')}</th>
                  <th scope="col">{t('bridge.discover.colRegistry')}</th><th scope="col">{t('bridge.mon.colWatching')}</th>
                </tr></thead>
                <tbody>
                  {list.data.sessions.map((session) => (
                    <tr key={session.sessionId} data-selected={stopping?.sessionId === session.sessionId}>
                      <th scope="row">{session.title ? <bdi>{session.title}</bdi> : t('bridge.discover.untitled')}<div className="muted"><bdi className="ltr mono">{session.sessionId.slice(0, 8)}</bdi></div></th>
                      <td><When iso={session.modifiedAt} /></td>
                      <td className="nowrap">{session.sizeBytes === null ? t('common.dash') : fileSize(t, num, session.sizeBytes)}</td>
                      <td>{t(session.monitored ? 'bridge.discover.watched' : session.conversationId ? 'bridge.discover.registered' : 'bridge.discover.unregistered')}</td>
                      <td>
                        {session.monitored && session.conversationId
                          ? <button type="button" className="btn" disabled={actions.busy} aria-label={`${t('bridge.mon.stop')}: ${name(session)}`} onClick={(event) => { trigger.current = event.currentTarget; actions.clear(); setStopping(session); }}>{t('bridge.mon.stop')}</button>
                          : <button type="button" className="btn" disabled={actions.busy} aria-label={`${t('bridge.mon.watch')}: ${name(session)}`}
                              onClick={() => void actions.start(session.conversationId ? { conversationId: session.conversationId } : { sessionId: session.sessionId, workspace: list.data!.workspace, title: session.title })}>{t('bridge.mon.watch')}</button>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      ) : null}
      {stopping ? <StopQuestion name={name(stopping)} busy={actions.busy} restoreFocus={trigger} onYes={() => void confirmStop()} onNo={() => setStopping(null)} /> : null}
      <OutcomeLine outcome={actions.outcome} />
    </div>
  );
}

function Discover({ changes, onChanged }: { changes: number; onChanged: () => void }): ReactNode {
  const { request, t } = useApp();
  const [path, setPath] = useState('');
  const [invalid, setInvalid] = useState(false);
  const [asked, setAsked] = useState<{ workspace: string; n: number } | null>(null);
  // Suggestions, both read from the daemon: the folders of Claude Code conversations already in the registry, and the roots it may read.
  const registry = useRemote('bridge-claude-folders', () => request({ method: 'bridge.conversations' }), true);
  const caps = useRemote('setup.local', () => request({ method: 'setup.local' }), true);
  const known = useMemo(() => [...new Set((registry.data ?? []).flatMap((item) => (item.channel === 'claude-code' && item.workspace ? [item.workspace] : [])))].slice(0, 8), [registry.data]);
  const roots = caps.data?.readRoots ?? [];
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    const workspace = windowsFolder(path);
    setInvalid(workspace === null);
    if (workspace) setAsked((before) => ({ workspace, n: (before?.n ?? 0) + 1 }));
  };
  const suggestions = (label: string, folders: string[]): ReactNode => (folders.length === 0 ? null : (
    <div className="stack">
      <span className="muted">{label}</span>
      <div className="chips">{folders.map((folder) => <button type="button" key={folder} className="chip chip-button ltr mono" onClick={() => { setPath(folder); setInvalid(false); }} aria-label={`${t('bridge.discover.use')}: ${folder}`}>{folder}</button>)}</div>
    </div>
  ));
  return (
    <section className="card" aria-labelledby="discover-title">
      <h2 id="discover-title">{t('bridge.discover.title')}</h2>
      <p className="muted">{t('bridge.discover.text')}</p>
      <form className="stack stack-top" onSubmit={submit} aria-labelledby="discover-title">
        <label htmlFor="discover-path">{t('bridge.discover.path')}</label>
        <div className="row">
          <input id="discover-path" className="input wide ltr mono" value={path} maxLength={MAX_WORKSPACE_PATH} required aria-invalid={invalid || undefined} aria-describedby={invalid ? 'discover-path-error' : undefined}
            onChange={(event) => { setPath(event.target.value); setInvalid(false); }} />
          <button type="submit" className="btn btn-primary" disabled={!path.trim()}>{t('bridge.discover.button')}</button>
        </div>
        {invalid ? <p id="discover-path-error" className="notice" role="alert">{t('bridge.discover.invalid')}</p> : null}
        {suggestions(t('bridge.discover.known'), known)}
        {suggestions(t('bridge.discover.roots'), roots)}
      </form>
      {asked ? <SessionRows key={`${asked.workspace}:${asked.n}`} workspace={asked.workspace} changes={changes} onChanged={onChanged} /> : null}
    </section>
  );
}

// ---- the section -----------------------------------------------------------------------------------------------------------------------

/**
 * The Monitoring section of the Conversation bridge screen: what the daemon's read-only monitoring follows (bridge_monitor, polled while
 * this section is on screen and the window is visible), its events, the hand-offs with their real state, and the discovery of Claude
 * Code sessions (bridge_sessions). The only things it changes are which conversations are watched and, for a session not yet known,
 * its entry in the registry; it never writes into a conversation.
 */
export function Monitoring(): ReactNode {
  const { t } = useApp();
  const monitor = useBridgeMonitor(true);
  const [filter, setFilter] = useState<string | null>(null);
  const [opened, setOpened] = useState<Opened | null>(null);
  const [changes, setChanges] = useState(0);
  const detailHeading = useRef<HTMLHeadingElement>(null);
  useDetailFocus(detailHeading, opened ? String(opened.seq) : null);
  const titles = useMemo(() => new Map((monitor.monitors ?? []).map((item) => [item.conversationId, item.title])), [monitor.monitors]);
  const loaded = monitor.monitors !== undefined;
  // Before the first answer: loading, unless the daemon already failed to answer (then the failure above says so, and nothing is claimed empty).
  const loading = !loaded && monitor.error === undefined;
  const changed = (): void => { monitor.reload(); setChanges((value) => value + 1); };
  return (
    <div className="stack">
      {monitor.error ? <ErrorNotice error={monitor.error} /> : null}
      <Monitors monitors={monitor.monitors} loading={loading} filter={filter} onFilter={setFilter} onChanged={changed} />
      <div className="split">
        <Events events={monitor.events} loaded={loaded} loading={loading} fresh={monitor.fresh} today={monitor.answeredAt} filter={filter} titles={titles} opened={opened}
          onOpen={(event) => setOpened({ seq: event.seq, conversationId: event.conversationId, messageId: event.messageId })} onShowAll={() => setFilter(null)} />
        <section className="card detail-pane" aria-labelledby="monitor-conversation-title">
          <h2 id="monitor-conversation-title" ref={detailHeading} tabIndex={-1}>{t('bridge.detail')}</h2>
          {opened ? <ConversationDetail key={`${opened.conversationId}:${opened.seq}`} id={opened.conversationId} current={opened.messageId} /> : <p className="muted">{t('bridge.events.pick')}</p>}
        </section>
      </div>
      <Handoffs handoffs={monitor.handoffs} loaded={loaded} loading={loading} titles={titles} />
      <Discover changes={changes} onChanged={changed} />
    </div>
  );
}
