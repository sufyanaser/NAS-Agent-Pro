import { useState, type ReactNode } from 'react';
import { CopyCommand } from '../setup/CopyCommand';
import { useApp } from '../state/app-state';
import { useRemote } from '../state/remote';

const CODE = /^[A-Za-z0-9]{4}-?[A-Za-z0-9]{4}$/;

/**
 * Where an installed copy hands the owner the link to add to ChatGPT, and where the owner types the approval code ChatGPT's page shows.
 * The link is the relay in this PC's configuration plus /mcp; the approval goes to the relay through the daemon's own command line.
 */
export function Connect(): ReactNode {
  const { request, bridge, state, t, num } = useApp();
  const config = useRemote('connect.config', () => request({ method: 'setup.config' }), true);
  const relayHost = config.data?.remote.relayHost ?? null;
  const configured = config.data?.remote.configured === true && relayHost !== null;
  // This PC's own identity and the owner's link switch: local facts, read without contacting the relay.
  const identity = useRemote('connect.identity', () => request({ method: 'connector.identity' }), configured, true);
  // An install with its own key pair talks to the relay only while the owner's switch is on. Until then the relay is not asked anything.
  const keyInstall = identity.data?.mode === 'key';
  const linked = !keyInstall || identity.data?.linked === true;
  const status = useRemote('connect.status', () => request({ method: 'setup.remote' }), configured && identity.data !== undefined ? linked : configured && identity.error !== undefined, true);
  const [linkBusy, setLinkBusy] = useState(false);
  const [linkError, setLinkError] = useState<string | null>(null);
  const setLink = (on: boolean): void => {
    if (!bridge) return;
    setLinkBusy(true); setLinkError(null);
    // Linking is confirmed by the owner in a native dialog that the main process shows; unlinking takes effect at once.
    void bridge.control({ method: on ? 'remote-link-on' : 'remote-link-off' }).then((reply) => {
      if (!reply.ok) setLinkError(reply.error);
      identity.reload(); status.reload();
    }).finally(() => setLinkBusy(false));
  };
  const [code, setCode] = useState('');
  const [result, setResult] = useState<{ kind: 'ok'; client: string } | { kind: 'error'; message: string } | { kind: 'invalid' } | null>(null);
  const [busy, setBusy] = useState(false);

  const approve = (): void => {
    if (!CODE.test(code.trim())) { setResult({ kind: 'invalid' }); return; }
    setBusy(true); setResult(null);
    void request({ method: 'connector.approve', code: code.trim() }).then((reply) => {
      setResult(reply.ok ? { kind: 'ok', client: reply.value.client } : { kind: 'error', message: reply.error });
      if (reply.ok) { setCode(''); status.reload(); }
    }).finally(() => setBusy(false));
  };

  return (
    <div className="stack">
      <p className="page-intro">{keyInstall && !linked ? t('connect.introUnlinked') : t('connect.intro')}</p>
      {config.error ? <p className="notice" role="alert">{t('common.error')} {config.error}</p> : null}
      {config.data && !configured ? <p className="notice" role="note">{t('connect.notConfigured')}</p> : null}
      {configured && keyInstall && identity.data ? (
        <section className="card stack" aria-labelledby="connect-pc">
          <h2 id="connect-pc">{t('connect.pc')}</h2>
          <dl className="kv">
            <dt>{t('connect.pcEngine')}</dt>
            <dd>{state.link === 'online' ? t('connect.pcEngineOn') : t('connect.pcEngineOff')}</dd>
            <dt>{t('connect.pcIdentity')}</dt>
            <dd>{identity.data.deviceId ? <bdi className="ltr mono">{identity.data.deviceId.slice(0, 8)}</bdi> : t('connect.pcIdentityPending')}</dd>
            <dt>{t('connect.pcKey')}</dt>
            <dd>{identity.data.deviceId === null ? t('connect.pcKeyPending') : identity.data.protection === 'dpapi-current-user' ? t('connect.pcKeyWindows') : identity.data.protection === 'macos-keychain' ? t('connect.pcKeyMac') : <bdi className="ltr mono">{identity.data.protection}</bdi>}</dd>
            <dt>{t('connect.pcLink')}</dt>
            <dd>{linked ? t('connect.pcLinkOn') : t('connect.pcLinkOff')}</dd>
          </dl>
          <p className="muted">{linked ? t('connect.pcLinkedHint') : t('connect.pcUnlinkedHint')}</p>
          <div className="row">
            <button type="button" className="btn" disabled={linkBusy || (!linked && identity.data.deviceId === null)} onClick={() => setLink(!linked)}>
              {linkBusy ? t('connect.pcWorking') : linked ? t('connect.pcUnlink') : t('connect.pcLinkAction')}
            </button>
            <a className="btn" href="#/permissions">{t('connect.pcPermissions')}</a>
          </div>
          <p role="status" aria-live="polite">{linkError ? t('connect.pcLinkFailed', { error: linkError }) : null}</p>
        </section>
      ) : null}
      {configured && linked ? (
        <>
          <section className="card stack" aria-labelledby="connect-step1">
            <h2 id="connect-step1">{t('connect.step1')}</h2>
            <p className="muted">{t('connect.step1Hint')}</p>
            <CopyCommand command={`https://${relayHost}/mcp`} label={t('connect.linkLabel')} />
            <p className="muted">{t('connect.portalLabel')}: <bdi className="ltr mono">https://{relayHost}/activate</bdi></p>
          </section>
          <section className="card stack" aria-labelledby="connect-step2">
            <h2 id="connect-step2">{t('connect.step2')}</h2>
            <p>{t('connect.step2Hint')}</p>
          </section>
          <section className="card stack" aria-labelledby="connect-step3">
            <h2 id="connect-step3">{t('connect.step3')}</h2>
            <form className="command-row" onSubmit={(event) => { event.preventDefault(); approve(); }}>
              <label htmlFor="connect-code">{t('connect.codeLabel')}</label>
              <input id="connect-code" className="ltr mono" dir="ltr" autoComplete="off" spellCheck={false} maxLength={9} value={code}
                onChange={(event) => { setCode(event.target.value); setResult(null); }} />
              <button type="submit" className="btn" disabled={busy}>{busy ? t('connect.approving') : t('connect.approve')}</button>
            </form>
            <p role="status" aria-live="polite">
              {result?.kind === 'ok' ? t('connect.approved', { client: result.client || 'ChatGPT' }) : null}
              {result?.kind === 'error' ? t('connect.failed', { error: result.message }) : null}
              {result?.kind === 'invalid' ? t('connect.codeInvalid') : null}
            </p>
          </section>
          <section className="card stack" aria-labelledby="connect-status">
            <h2 id="connect-status">{t('connect.status')}</h2>
            {status.data ? (
              <>
                <p>{status.data.deviceConnected ? t('connect.tunnelUp') : t('connect.tunnelDown')}</p>
                <p>{t('connect.grants', { n: num(status.data.grants) })}</p>
              </>
            ) : status.error ? <p className="notice" role="note">{t('connect.notRegistered')}</p> : null}
            <div><button type="button" className="btn" onClick={() => status.reload()}>{t('connect.refresh')}</button></div>
          </section>
        </>
      ) : null}
    </div>
  );
}
