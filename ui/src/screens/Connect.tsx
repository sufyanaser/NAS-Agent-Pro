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
  const { request, t, num } = useApp();
  const config = useRemote('connect.config', () => request({ method: 'setup.config' }), true);
  const relayHost = config.data?.remote.relayHost ?? null;
  const configured = config.data?.remote.configured === true && relayHost !== null;
  const status = useRemote('connect.status', () => request({ method: 'setup.remote' }), configured, true);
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
      <p className="page-intro">{t('connect.intro')}</p>
      {config.error ? <p className="notice" role="alert">{t('common.error')} {config.error}</p> : null}
      {config.data && !configured ? <p className="notice" role="note">{t('connect.notConfigured')}</p> : null}
      {configured ? (
        <>
          <section className="card stack" aria-labelledby="connect-step1">
            <h2 id="connect-step1">{t('connect.step1')}</h2>
            <p className="muted">{t('connect.step1Hint')}</p>
            <CopyCommand command={`https://${relayHost}/mcp`} label={t('connect.linkLabel')} />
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
