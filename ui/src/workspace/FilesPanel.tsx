import { useState, type FormEvent, type ReactNode } from 'react';
import type { ApiReply } from '../../shared/api';
import type { FileText, SearchResult } from '../../shared/api-workbench';
import { useApp } from '../state/app-state';
import { useRemote } from '../state/remote';
import { contentFor, crumbs, joinPath, parentOf, wholeFileShape } from './file-edit';
import { ConfirmButton } from '../components/Confirm';
import { Outcome, Untrusted } from './parts';

const PAGE = 400;

function FileView({ sessionId, path, startLine, onChanged, onClosed }: { sessionId: string; path: string; startLine: number; onChanged: () => void; onClosed: () => void }): ReactNode {
  const { request, t, num } = useApp();
  const [start, setStart] = useState(startLine);
  const [tick, setTick] = useState(0);
  const file = useRemote(`read:${sessionId}:${path}:${start}:${tick}`, () => request({ method: 'ws.read', sessionId, path, startLine: start, endLine: start + PAGE - 1 }), true);
  const [mode, setMode] = useState<'view' | 'edit' | 'replace'>('view');
  const [draft, setDraft] = useState('');
  const [oldText, setOldText] = useState('');
  const [newText, setNewText] = useState('');
  const [replaceAll, setReplaceAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [reply, setReply] = useState<ApiReply<unknown> | null>(null);
  const [deleted, setDeleted] = useState(false);

  const done = (answer: ApiReply<unknown>, reload = true): void => { setReply(answer); setBusy(false); if (answer.ok) { setMode('view'); onChanged(); if (reload) setTick((n) => n + 1); } };

  if (deleted) return <div className="stack"><p className="notice" data-tone="ok" role="status">{t('ws.deleted', { path })}</p><Outcome reply={reply} /><div><button type="button" className="btn" onClick={onClosed}>{t('ws.closeFile')}</button></div></div>;
  if (file.error) return <div className="stack"><p className="notice" role="alert"><strong>{t('ws.refused')}</strong> <span className="ltr">{file.error}</span></p><Outcome reply={reply} /><div><button type="button" className="btn" onClick={onClosed}>{t('ws.closeFile')}</button></div></div>;
  if (!file.data) return <p className="page-intro" role="status">{t('common.loading')}</p>;
  const value: FileText = file.data;
  const shape = wholeFileShape(value);

  const save = (): void => {
    if (!shape) return;
    setBusy(true);
    void request({ method: 'ws.write', sessionId, path: value.path, content: contentFor(draft, shape), expectedSha256: value.sha256 }).then((answer) => done(answer));
  };
  const replace = (event: FormEvent): void => {
    event.preventDefault();
    if (!oldText) return;
    setBusy(true);
    void request({ method: 'ws.edit', sessionId, path: value.path, oldText, newText, replaceAll }).then((answer) => done(answer));
  };
  const remove = (): void => {
    setBusy(true);
    void request({ method: 'ws.delete', sessionId, path: value.path }).then((answer) => { setReply(answer); setBusy(false); if (answer.ok) { setDeleted(true); onChanged(); } });
  };

  return (
    <div className="stack ws-file">
      <div className="detail-head">
        <h3 className="ltr mono">{value.path}</h3>
        <button type="button" className="btn" onClick={onClosed}>{t('ws.closeFile')}</button>
      </div>
      <dl className="kv">
        <dt>{t('ws.lines')}</dt><dd>{t('ws.linesOf', { from: num(value.startLine), to: num(value.endLine), total: num(value.lineCount) })}</dd>
        <dt>{t('ws.size')}</dt><dd>{t('ws.bytes', { n: num(value.bytes) })}</dd>
        <dt>{t('ws.lineEnding')}</dt><dd><bdi className="ltr">{value.lineEnding.toUpperCase()}</bdi></dd>
        <dt>SHA-256</dt><dd><bdi className="ltr mono">{value.sha256}</bdi></dd>
      </dl>
      {value.truncated ? <p className="notice" role="note">{t('ws.truncated')}</p> : null}
      <div className="row">
        <button type="button" className="btn" disabled={value.startLine <= 1} onClick={() => setStart(Math.max(1, value.startLine - PAGE))}>{t('ws.earlier')}</button>
        <button type="button" className="btn" disabled={value.endLine >= value.lineCount} onClick={() => setStart(value.endLine + 1)}>{t('ws.later')}</button>
      </div>

      {mode === 'edit' && shape ? (
        <div className="stack">
          <label htmlFor="ws-edit-text">{t('ws.editLabel')}</label>
          <textarea id="ws-edit-text" className="input textarea ltr mono" rows={18} value={draft} onChange={(event) => setDraft(event.target.value)} spellCheck={false} />
          <p className="muted">{t('ws.editHint')}</p>
          <div className="row">
            <button type="button" className="btn btn-primary" disabled={busy} onClick={save}>{t('ws.save')}</button>
            <button type="button" className="btn" onClick={() => setMode('view')}>{t('ws.discard')}</button>
          </div>
        </div>
      ) : mode === 'replace' ? (
        <form className="stack" onSubmit={replace}>
          <label htmlFor="ws-old">{t('ws.oldText')}</label>
          <textarea id="ws-old" className="input textarea ltr mono" rows={5} value={oldText} onChange={(event) => setOldText(event.target.value)} spellCheck={false} required />
          <label htmlFor="ws-new">{t('ws.newText')}</label>
          <textarea id="ws-new" className="input textarea ltr mono" rows={5} value={newText} onChange={(event) => setNewText(event.target.value)} spellCheck={false} />
          <label className="switch-row"><input type="checkbox" checked={replaceAll} onChange={(event) => setReplaceAll(event.target.checked)} />{t('ws.replaceAll')}</label>
          <p className="muted">{t('ws.replaceHint')}</p>
          <div className="row">
            <button type="submit" className="btn btn-primary" disabled={busy || !oldText}>{t('ws.replace')}</button>
            <button type="button" className="btn" onClick={() => setMode('view')}>{t('ws.discard')}</button>
          </div>
        </form>
      ) : (
        <>
          <Untrusted text={value.text} label={value.path} />
          <div className="row">
            {shape ? <button type="button" className="btn" onClick={() => { setDraft(value.text); setReply(null); setMode('edit'); }}>{t('ws.edit')}</button> : null}
            <button type="button" className="btn" onClick={() => { setOldText(''); setNewText(''); setReply(null); setMode('replace'); }}>{t('ws.replaceMode')}</button>
            <ConfirmButton label={t('ws.delete')} question={t('ws.deleteConfirm', { path: value.path })} yes={t('ws.deleteYes')} busy={busy} onConfirm={remove} />
          </div>
          {shape ? null : <p className="muted">{t('ws.noWholeEdit')}</p>}
        </>
      )}
      <Outcome reply={reply} />
    </div>
  );
}

function NewFile({ sessionId, folder, onCreated }: { sessionId: string; folder: string; onCreated: (path: string) => void }): ReactNode {
  const { request, t } = useApp();
  const [name, setName] = useState('');
  const [content, setContent] = useState('');
  const [busy, setBusy] = useState(false);
  const [reply, setReply] = useState<ApiReply<unknown> | null>(null);
  const [exists, setExists] = useState<string | null>(null);
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    const path = joinPath(folder, name.trim());
    if (!name.trim()) return;
    setBusy(true); setExists(null); setReply(null);
    // fs_write replaces an existing file; a new file must not silently replace one, so the window reads first and stops if it exists.
    void request({ method: 'ws.read', sessionId, path, startLine: 1, endLine: 1 }).then((found) => {
      if (found.ok) { setExists(path); setBusy(false); return; }
      void request({ method: 'ws.write', sessionId, path, content }).then((answer) => { setReply(answer); setBusy(false); if (answer.ok) { setName(''); setContent(''); onCreated(path); } });
    });
  };
  return (
    <form className="stack" onSubmit={submit} aria-labelledby="ws-new-file">
      <h4 id="ws-new-file">{t('ws.newFile')}</h4>
      <label htmlFor="ws-new-name">{t('ws.newFileName', { folder: folder === '.' ? t('ws.root') : folder })}</label>
      <input id="ws-new-name" className="input ltr mono" value={name} onChange={(event) => setName(event.target.value)} maxLength={300} required />
      <label htmlFor="ws-new-content">{t('ws.newFileContent')}</label>
      <textarea id="ws-new-content" className="input textarea ltr mono" rows={6} value={content} onChange={(event) => setContent(event.target.value)} spellCheck={false} />
      <div><button type="submit" className="btn btn-primary" disabled={busy || !name.trim()}>{t('ws.create')}</button></div>
      {exists ? <p className="notice" role="alert">{t('ws.exists', { path: exists })}</p> : null}
      <Outcome reply={reply} />
    </form>
  );
}

function Search({ sessionId, onOpen }: { sessionId: string; onOpen: (path: string, line: number) => void }): ReactNode {
  const { request, t, num } = useApp();
  const [text, setText] = useState('');
  const [regex, setRegex] = useState(false);
  const [ignoreCase, setIgnoreCase] = useState(true);
  const [include, setInclude] = useState('');
  const [result, setResult] = useState<ApiReply<SearchResult> | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (!text) return;
    setBusy(true);
    void request({ method: 'ws.search', sessionId, text, regex, ignoreCase, ...(include.trim() ? { include: include.trim() } : {}) }).then((answer) => { setResult(answer); setBusy(false); });
  };
  return (
    <form className="stack" onSubmit={submit} aria-labelledby="ws-search">
      <h4 id="ws-search">{t('ws.search')}</h4>
      <div className="row">
        <label className="visually-hidden" htmlFor="ws-search-text">{t('ws.searchText')}</label>
        <input id="ws-search-text" className="input wide" type="search" value={text} placeholder={t('ws.searchText')} onChange={(event) => setText(event.target.value)} maxLength={500} />
        <label className="visually-hidden" htmlFor="ws-search-include">{t('ws.searchInclude')}</label>
        <input id="ws-search-include" className="input ltr mono" value={include} placeholder="**/*.ts" onChange={(event) => setInclude(event.target.value)} maxLength={100} aria-describedby="ws-include-hint" />
        <button type="submit" className="btn" disabled={busy || !text}>{t('ws.searchRun')}</button>
      </div>
      <span id="ws-include-hint" className="muted">{t('ws.searchInclude')}</span>
      <div className="row">
        <label className="switch-row"><input type="checkbox" checked={regex} onChange={(event) => setRegex(event.target.checked)} />{t('ws.regex')}</label>
        <label className="switch-row"><input type="checkbox" checked={ignoreCase} onChange={(event) => setIgnoreCase(event.target.checked)} />{t('ws.ignoreCase')}</label>
      </div>
      {result && !result.ok ? <Outcome reply={result} /> : null}
      {result?.ok ? (
        <>
          <p className="muted" role="status">{t(result.value.truncated ? 'ws.searchCountMore' : 'ws.searchCount', { n: num(result.value.matches.length), files: num(result.value.filesScanned) })}</p>
          {result.value.matches.length > 0 ? <p className="notice" role="note">{t('ws.untrusted')}</p> : null}
          <ul className="plain-list ws-hits">
            {result.value.matches.map((hit) => (
              <li key={`${hit.path}:${hit.line}`}>
                <button type="button" className="row-button ltr mono" onClick={() => onOpen(hit.path, hit.line)}>{hit.path}:{hit.line}</button>
                <span className="muted ltr mono ws-hit-text">{hit.text}</span>
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </form>
  );
}

function Patch({ sessionId, onChanged }: { sessionId: string; onChanged: () => void }): ReactNode {
  const { request, t } = useApp();
  const [patch, setPatch] = useState('');
  const [busy, setBusy] = useState(false);
  const [reply, setReply] = useState<ApiReply<unknown> | null>(null);
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (!patch.trim()) return;
    setBusy(true);
    void request({ method: 'ws.patch', sessionId, patch }).then((answer) => { setReply(answer); setBusy(false); if (answer.ok) { setPatch(''); onChanged(); } });
  };
  return (
    <form className="stack" onSubmit={submit} aria-labelledby="ws-patch">
      <h4 id="ws-patch">{t('ws.patch')}</h4>
      <label htmlFor="ws-patch-text">{t('ws.patchLabel')}</label>
      <textarea id="ws-patch-text" className="input textarea ltr mono" rows={8} value={patch} onChange={(event) => setPatch(event.target.value)} spellCheck={false} />
      <p className="muted">{t('ws.patchHint')}</p>
      <div><button type="submit" className="btn btn-primary" disabled={busy || !patch.trim()}>{t('ws.patchApply')}</button></div>
      <Outcome reply={reply} />
    </form>
  );
}

export function FilesPanel({ sessionId, onChanged }: { sessionId: string; onChanged: () => void }): ReactNode {
  const { request, t, num } = useApp();
  const [folder, setFolder] = useState('.');
  const [tick, setTick] = useState(0);
  const [file, setFile] = useState<{ path: string; line: number } | null>(null);
  const [tool, setTool] = useState<'none' | 'new' | 'search' | 'patch'>('none');
  const listing = useRemote(`list:${sessionId}:${folder}:${tick}`, () => request({ method: 'ws.list', sessionId, ...(folder === '.' ? {} : { path: folder }) }), true, true);
  const changed = (): void => { setTick((n) => n + 1); onChanged(); };
  const entries = [...(listing.data?.entries ?? [])].sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1));

  return (
    <div className="stack">
      <nav aria-label={t('ws.breadcrumb')} className="row ws-crumbs">
        <button type="button" className="row-button" onClick={() => { setFolder('.'); setFile(null); }} aria-current={folder === '.' ? 'location' : undefined}>{t('ws.root')}</button>
        {crumbs(folder).map((crumb) => (
          <span key={crumb.path} className="row"><span aria-hidden="true" className="muted">/</span>
            <button type="button" className="row-button ltr mono" onClick={() => { setFolder(crumb.path); setFile(null); }} aria-current={crumb.path === folder ? 'location' : undefined}>{crumb.name}</button>
          </span>
        ))}
      </nav>
      <div className="row">
        {folder !== '.' ? <button type="button" className="btn" onClick={() => setFolder(parentOf(folder))}>{t('ws.up')}</button> : null}
        <button type="button" className="btn" onClick={() => setTick((n) => n + 1)}>{t('common.refresh')}</button>
        <button type="button" className="btn" aria-pressed={tool === 'new'} onClick={() => setTool(tool === 'new' ? 'none' : 'new')}>{t('ws.newFile')}</button>
        <button type="button" className="btn" aria-pressed={tool === 'search'} onClick={() => setTool(tool === 'search' ? 'none' : 'search')}>{t('ws.search')}</button>
        <button type="button" className="btn" aria-pressed={tool === 'patch'} onClick={() => setTool(tool === 'patch' ? 'none' : 'patch')}>{t('ws.patch')}</button>
      </div>
      {tool === 'new' ? <NewFile sessionId={sessionId} folder={folder} onCreated={(path) => { changed(); setFile({ path, line: 1 }); }} /> : null}
      {tool === 'search' ? <Search sessionId={sessionId} onOpen={(path, line) => setFile({ path, line: Math.max(1, line - 20) })} /> : null}
      {tool === 'patch' ? <Patch sessionId={sessionId} onChanged={changed} /> : null}

      <div className="ws-files">
        <section aria-labelledby="ws-folder">
          <h4 id="ws-folder">{t('ws.folder', { n: num(entries.length) })}</h4>
          {listing.error ? <p className="notice" role="alert"><strong>{t('ws.refused')}</strong> <span className="ltr">{listing.error}</span></p> : null}
          {listing.data && entries.length === 0 ? <p className="page-intro">{t('ws.emptyFolder')}</p> : null}
          {!listing.data && !listing.error ? <p className="page-intro" role="status">{t('common.loading')}</p> : null}
          <ul className="plain-list ws-entries">
            {entries.map((entry) => (
              <li key={`${entry.type}:${entry.name}`}>
                <button type="button" className="row-button ltr mono" onClick={() => (entry.type === 'dir' ? (setFolder(joinPath(folder, entry.name)), setFile(null)) : setFile({ path: joinPath(folder, entry.name), line: 1 }))}
                  aria-label={`${t(entry.type === 'dir' ? 'ws.typeDir' : 'ws.typeFile')}: ${entry.name}`}>
                  {entry.type === 'dir' ? `${entry.name}/` : entry.name}
                </button>
                {entry.bytes !== null ? <span className="muted">{t('ws.bytes', { n: num(entry.bytes) })}</span> : null}
              </li>
            ))}
          </ul>
          <p className="muted">{t('ws.listHint')}</p>
        </section>
        {file ? <FileView key={`${file.path}:${file.line}`} sessionId={sessionId} path={file.path} startLine={file.line} onChanged={changed} onClosed={() => setFile(null)} /> : null}
      </div>
    </div>
  );
}
