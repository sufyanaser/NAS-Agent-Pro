import { useState, type ReactNode } from 'react';
import type { HubServer, HubTool } from '../../shared/api';
import { Badge } from '../components/Badge';
import { Empty } from '../components/Empty';
import { useApp } from '../state/app-state';
import { transportName } from '../state/labels';
import { useRemote } from '../state/remote';

/** The first line of a tool description is its summary; the rest is usage detail that does not belong in a list. */
export const summaryOf = (description: string): string => {
  const line = description.split(/\r?\n/).map((part) => part.trim()).find((part) => part.length > 0) ?? '';
  return line.length > 200 ? `${line.slice(0, 197)}…` : line;
};

type Loaded = { status: 'idle' } | { status: 'loading' } | { status: 'ready'; tools: HubTool[] } | { status: 'error'; error: string };

function ServerCard({ server, onConnectedChange }: { server: HubServer; onConnectedChange: () => void }): ReactNode {
  const { request, t, num } = useApp();
  const [loaded, setLoaded] = useState<Loaded>({ status: 'idle' });

  const load = (): void => {
    setLoaded({ status: 'loading' });
    void request({ method: 'hub.tools', server: server.name }).then((reply) => {
      setLoaded(reply.ok ? { status: 'ready', tools: reply.value } : { status: 'error', error: reply.error });
      onConnectedChange();
    });
  };

  return (
    <section className="card" aria-labelledby={`server-${server.name}`}>
      <div className="detail-head">
        <h2 id={`server-${server.name}`} className="grow"><bdi className="ltr">{server.name}</bdi></h2>
        <Badge tone={server.connected ? 'ok' : 'idle'}>{t(server.connected ? 'mcp.connected' : 'mcp.idle')}</Badge>
      </div>
      <dl className="kv">
        <dt>{t('mcp.transport')}</dt><dd>{transportName(t, server.transport)}</dd>
        {server.connected ? null : <><dt>{t('mcp.state')}</dt><dd>{t('mcp.idleHint')}</dd></>}
      </dl>
      <h3>{t('mcp.allowed', { n: num(server.allowedTools.length) })}</h3>
      {server.allowedTools.length === 0 ? <Empty compact title={t('mcp.noTools')} /> : (
        <div className="chips">{server.allowedTools.map((tool) => <span className="chip ltr mono" key={tool}>{tool}</span>)}</div>
      )}
      <div className="row stack-top">
        <button type="button" className="btn" onClick={load} disabled={loaded.status === 'loading'}>{t('mcp.load')}</button>
        <span className="muted">{loaded.status === 'loading' ? t('mcp.loading') : t('mcp.loadHint')}</span>
      </div>
      {loaded.status === 'error' ? <p className="notice" role="alert">{t('common.error')} {loaded.error}</p> : null}
      {loaded.status === 'ready' ? (
        <ul className="tool-list" aria-label={server.name}>
          {loaded.tools.map((tool) => (<li key={tool.name}><span className="ltr mono">{tool.name}</span><span className="muted ltr">{summaryOf(tool.description) || t('common.dash')}</span></li>))}
        </ul>
      ) : null}
    </section>
  );
}

export function Mcp(): ReactNode {
  const { state, request, t } = useApp();
  const online = state.link === 'online';
  const servers = useRemote('hub', () => request({ method: 'hub.servers' }), online, true);
  if (!online) return <section className="card"><p className="notice" role="note">{t('common.notConnected')}</p></section>;
  return (
    <>
      <p className="page-intro">{t('mcp.intro')}</p>
      {servers.error ? <p className="notice" role="alert">{t('common.error')} {servers.error}</p> : null}
      {servers.data === undefined && !servers.error ? <p className="page-intro" role="status">{t('common.loading')}</p> : null}
      {servers.data?.length === 0 ? <section className="card"><Empty level={2} title={t('mcp.empty')} text={t('mcp.emptyText')} /></section> : null}
      <div className="card-grid">
        {servers.data?.map((server) => <ServerCard key={server.name} server={server} onConnectedChange={servers.reload} />)}
      </div>
    </>
  );
}
