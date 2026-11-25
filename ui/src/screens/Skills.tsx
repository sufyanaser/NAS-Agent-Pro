import { useCallback, useEffect, useId, useMemo, useReducer, useRef, useState, type ReactNode } from 'react';
import type { SkillDetail, SkillItem, SkillsOverview, SkillToolRequirement } from '../../shared/skills-api';
import { Badge } from '../components/Badge';
import { Segmented } from '../components/Segmented';
import { useApp } from '../state/app-state';
import type { Tone } from '../state/mascot-state';
import { useRemote } from '../state/remote';
import {
  addCategory, addProject, draftStore, editorReducer, filterSkills, isAbsolutePath, isDirty, saveSha, toLf, withLineEnding, type StateFilter,
} from './skills-logic';
import './skills.css';

const REQ_TONE: Record<SkillToolRequirement['status'], Tone> = { available: 'ok', equivalent: 'warn', unavailable: 'bad' };

/** An inline confirmation: focus moves to its first button so a keyboard user lands on the choice, Escape picks the safe answer. */
function Confirm({ label, text, children, onEscape }: { label: string; text: string; children: ReactNode; onEscape: () => void }): ReactNode {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { box.current?.querySelector('button')?.focus(); }, []);
  return (
    <div className="confirm" role="alertdialog" aria-label={label} ref={box} onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); onEscape(); } }}>
      <p>{text}</p>
      <div className="row">{children}</div>
    </div>
  );
}

function StateBadge({ skill }: { skill: SkillItem }): ReactNode {
  const { t } = useApp();
  if (!skill.valid) return <Badge tone="bad">{t('skills.stateInvalid')}</Badge>;
  if (skill.disabledOnDisk) return <Badge tone="idle">{t('skills.stateDisabledOnDisk')}</Badge>;
  return skill.enabled ? <Badge tone="ok">{t('skills.stateEnabled')}</Badge> : <Badge tone="idle">{t('skills.stateDisabled')}</Badge>;
}

function OffState({ overview }: { overview: Extract<SkillsOverview, { enabled: false }> }): ReactNode {
  const { t } = useApp();
  return (
    <section className="card stack" aria-labelledby="skills-off">
      <h2 id="skills-off">{t('skills.offTitle')}</h2>
      <p>{t('skills.offText')}</p>
      <h3>{t('skills.offDaemon')}</h3>
      <p>{overview.reason} {overview.howToEnable}</p>
      {overview.example ? (<><h4>{t('skills.offExample')}</h4><pre className="code ltr" dir="ltr">{overview.example}</pre></>) : null}
    </section>
  );
}

function Roots({ overview }: { overview: Extract<SkillsOverview, { enabled: true }> }): ReactNode {
  const { t, num } = useApp();
  return (
    <section className="card stack" aria-labelledby="skills-roots">
      <h2 id="skills-roots">{t('skills.roots')}</h2>
      <ul className="skills-roots">
        {overview.roots.map((root) => (
          <li key={root.label} className="skills-root">
            <span className="row"><strong>{root.label}</strong><Badge tone={root.writable ? 'ok' : 'idle'}>{t(root.writable ? 'skills.rootWritable' : 'skills.rootReadOnly')}</Badge>
              {root.importTarget ? <Badge tone="idle">{t('skills.rootImport')}</Badge> : null}</span>
            <span className="ltr mono muted skills-path">{root.path}</span>
            <span className="muted">{root.exists ? t('skills.rootCount', { n: num(root.skills) }) : t('skills.rootMissing', { reason: root.problem ?? t('common.dash') })}</span>
          </li>
        ))}
      </ul>
      {overview.truncated ? <p className="notice" role="note">{t('skills.truncated')}</p> : null}
      {overview.problems.length > 0 ? (
        <details className="skills-problems">
          <summary>{t('skills.problems', { n: num(overview.problems.length) })}</summary>
          <ul className="plain-list">{overview.problems.map((problem) => <li key={`${problem.path}:${problem.reason}`}><span className="ltr mono skills-path">{problem.path}</span><span className="muted">{problem.reason}</span></li>)}</ul>
        </details>
      ) : null}
    </section>
  );
}

function ImportPanel({ importDir, onImported, onClose }: { importDir: string; onImported: () => void; onClose: () => void }): ReactNode {
  const { request, t, num } = useApp();
  const ids = { source: useId(), name: useId(), overwrite: useId() };
  const [source, setSource] = useState('');
  const [name, setName] = useState('');
  const [overwrite, setOverwrite] = useState(false);
  const [busy, setBusy] = useState(false);
  const [scripts, setScripts] = useState<string[] | null>(null);
  const [outcome, setOutcome] = useState<{ tone: 'ok' | 'bad'; text: string } | null>(null);
  const valid = isAbsolutePath(source);

  const run = (confirmScripts: boolean): void => {
    setBusy(true); setOutcome(null);
    void request({ method: 'skills.import', source: source.trim(), ...(name.trim() ? { name: name.trim() } : {}), overwrite, confirmScripts }).then((reply) => {
      setBusy(false);
      if (!reply.ok) { setScripts(null); setOutcome({ tone: 'bad', text: t('skills.importFailed', { error: reply.error }) }); return; }
      const value = reply.value;
      if (!value.imported) { setScripts(value.scripts); return; }
      setScripts(null);
      setOutcome({ tone: 'ok', text: `${t('skills.importDone', { folder: value.folder, n: num(value.files) })}${value.replaced ? ` ${t('skills.importReplaced')}` : ''}` });
      onImported();
    });
  };

  return (
    <section className="card stack" aria-labelledby="skills-import">
      <div className="detail-head"><h2 id="skills-import">{t('skills.import')}</h2><button type="button" className="btn" onClick={onClose}>{t('skills.importClose')}</button></div>
      <p className="page-intro">{t('skills.importIntro', { dir: importDir })}</p>
      <form className="stack" onSubmit={(event) => { event.preventDefault(); if (valid && !busy) run(false); }}>
        <label htmlFor={ids.source}>{t('skills.importSource')}</label>
        <input id={ids.source} className="input ltr" dir="ltr" value={source} onChange={(event) => { setSource(event.target.value); setScripts(null); }} spellCheck={false} aria-invalid={source !== '' && !valid} aria-describedby={`${ids.source}-hint`} />
        <span id={`${ids.source}-hint`} className="muted">{t('skills.importPathInvalid')}</span>
        <label htmlFor={ids.name}>{t('skills.importName')}</label>
        <input id={ids.name} className="input" dir="auto" value={name} maxLength={64} onChange={(event) => setName(event.target.value)} />
        <label className="switch-row" htmlFor={ids.overwrite}><input id={ids.overwrite} type="checkbox" checked={overwrite} onChange={(event) => setOverwrite(event.target.checked)} /><span>{t('skills.importOverwrite')}</span></label>
        <div className="row"><button type="submit" className="btn" disabled={!valid || busy}>{busy ? t('skills.importing') : t('skills.importRun')}</button></div>
      </form>
      {scripts ? (
        <Confirm label={t('skills.import')} text={t('skills.importScripts')} onEscape={() => setScripts(null)}>
          {scripts.length > 0 ? <ul className="chips">{scripts.slice(0, 30).map((file) => <li key={file} className="chip ltr mono">{file}</li>)}</ul> : null}
          <button type="button" className="btn btn-danger" onClick={() => run(true)} disabled={busy}>{t('skills.importScriptsYes')}</button>
          <button type="button" className="btn" onClick={() => setScripts(null)} disabled={busy}>{t('skills.importScriptsNo')}</button>
        </Confirm>
      ) : null}
      {outcome ? <p className={outcome.tone === 'bad' ? 'notice' : 'muted'} role={outcome.tone === 'bad' ? 'alert' : 'status'}>{outcome.text}</p> : null}
    </section>
  );
}

function Requirements({ items }: { items: SkillToolRequirement[] }): ReactNode {
  const { t } = useApp();
  if (items.length === 0) return <p className="muted">{t('skills.toolsNone')}</p>;
  return (
    <div className="table-wrap">
      <table className="table">
        <caption className="visually-hidden">{t('skills.requirements')}</caption>
        <thead><tr><th scope="col">{t('skills.reqDeclared')}</th><th scope="col">{t('skills.reqStatus')}</th><th scope="col">{t('skills.reqProvides')}</th></tr></thead>
        <tbody>
          {items.map((item) => (
            <tr key={item.declared}>
              <th scope="row" className="ltr mono">{item.declared}</th>
              <td><Badge tone={REQ_TONE[item.status]}>{t(item.status === 'available' ? 'skills.reqAvailable' : item.status === 'equivalent' ? 'skills.reqEquivalent' : 'skills.reqUnavailable')}</Badge></td>
              <td><span className="ltr mono">{item.provides.join(', ') || t('common.dash')}</span>{item.note ? <span className="muted"> · {item.note}</span> : null}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function FileViewer({ id, path, onClose }: { id: string; path: string; onClose: () => void }): ReactNode {
  const { request, t } = useApp();
  const file = useRemote(`skill-file:${id}:${path}`, () => request({ method: 'skills.get', id, file: path }), true);
  return (
    <div className="stack">
      <div className="detail-head"><h4 className="ltr mono">{path}</h4><button type="button" className="btn" onClick={onClose}>{t('skills.fileClose')}</button></div>
      {file.error ? <p className="notice" role="alert">{t('common.error')} {file.error}</p> : null}
      {file.loading && !file.data ? <p className="page-intro" role="status">{t('common.loading')}</p> : null}
      {file.data?.file ? <pre className="code" dir="auto">{file.data.file.content}</pre> : null}
    </div>
  );
}

function Editor({ detail, onSaved, onDirty }: { detail: SkillDetail; onSaved: () => void; onDirty: (dirty: boolean) => void }): ReactNode {
  const { request, t } = useApp();
  const id = detail.skill.id;
  const textareaId = useId();
  const stored = draftStore.get(id);
  const [editor, dispatch] = useReducer(editorReducer, stored ? { mode: 'editing', base: stored.base, draft: stored.draft, status: 'idle', currentSha256: null, error: null, restored: true } : { mode: 'closed' });
  const [asking, setAsking] = useState<null | 'close' | 'revert'>(null);
  const dirty = isDirty(editor);
  useEffect(() => { onDirty(dirty); }, [dirty, onDirty]);
  useEffect(() => () => { onDirty(false); }, [onDirty]);

  if (editor.mode === 'closed') {
    return (
      <>
        {detail.skill.writable ? <div><button type="button" className="btn" onClick={() => dispatch({ type: 'open', base: detail.manifest })}>{t('skills.edit')}</button></div> : null}
        <pre className="code" dir="auto">{detail.manifest.content}</pre>
      </>
    );
  }

  const save = (overwrite: boolean): void => {
    const expected = saveSha(editor, overwrite);
    if (!expected) return;
    dispatch({ type: 'saving' });
    void request({ method: 'skills.save', id, content: withLineEnding(editor.draft, editor.base.lineEnding), expectedSha256: expected }).then((reply) => {
      if (!reply.ok) { dispatch({ type: 'failed', error: reply.error }); return; }
      if (!reply.value.saved) { dispatch({ type: 'conflict', currentSha256: reply.value.currentSha256 }); return; }
      dispatch({ type: 'saved', sha256: reply.value.sha256 });
      draftStore.clear(id);
      onSaved();
    });
  };
  const reloadFromDisk = (): void => {
    void request({ method: 'skills.get', id }).then((reply) => {
      if (!reply.ok) { dispatch({ type: 'failed', error: reply.error }); return; }
      draftStore.clear(id);
      dispatch({ type: 'reload', base: reply.value.manifest });
    });
  };
  const discard = (): void => {
    draftStore.clear(id);
    if (asking === 'close') dispatch({ type: 'close' }); else dispatch({ type: 'reload', base: editor.base });
    setAsking(null);
  };

  return (
    <div className="stack">
      <div className="detail-head">
        <h4><label htmlFor={textareaId}>{t('skills.editorLabel')}</label></h4>
        {dirty ? <Badge tone="warn">{t('skills.unsaved')}</Badge> : null}
      </div>
      {editor.restored ? <p className="muted" role="status">{t('skills.draftRestored')}</p> : null}
      <textarea id={textareaId} className="input skills-editor" dir="auto" spellCheck={false} value={editor.draft} disabled={editor.status === 'saving'}
        onChange={(event) => {
          dispatch({ type: 'change', draft: event.target.value });
          if (toLf(event.target.value) !== toLf(editor.base.content)) draftStore.set(id, editor.base, event.target.value); else draftStore.clear(id);
        }} />
      <div className="row">
        <button type="button" className="btn" onClick={() => save(false)} disabled={!dirty || editor.status === 'saving'}>{editor.status === 'saving' ? t('skills.saving') : t('skills.save')}</button>
        <button type="button" className="btn" onClick={() => (dirty ? setAsking('revert') : undefined)} disabled={!dirty || editor.status === 'saving'}>{t('skills.revert')}</button>
        <button type="button" className="btn" onClick={() => (dirty ? setAsking('close') : dispatch({ type: 'close' }))} disabled={editor.status === 'saving'}>{t('skills.closeEditor')}</button>
      </div>
      {editor.status === 'saved' ? <p className="muted" role="status">{t('skills.saved')}</p> : null}
      {editor.status === 'failed' && editor.error ? <p className="notice" role="alert">{t('skills.saveFailed', { error: editor.error })}</p> : null}
      {editor.status === 'conflict' ? (
        <Confirm label={t('skills.conflict')} text={t('skills.conflict')} onEscape={() => dispatch({ type: 'dismiss' })}>
          <button type="button" className="btn" onClick={() => dispatch({ type: 'dismiss' })}>{t('skills.conflictKeep')}</button>
          <button type="button" className="btn" onClick={reloadFromDisk}>{t('skills.conflictReload')}</button>
          {editor.currentSha256 ? <button type="button" className="btn btn-danger" onClick={() => save(true)}>{t('skills.conflictOverwrite')}</button> : null}
        </Confirm>
      ) : null}
      {asking ? (
        <Confirm label={t('skills.discardConfirm')} text={t('skills.discardConfirm')} onEscape={() => setAsking(null)}>
          <button type="button" className="btn" onClick={() => setAsking(null)}>{t('skills.discardNo')}</button>
          <button type="button" className="btn btn-danger" onClick={discard}>{t('skills.discardYes')}</button>
        </Confirm>
      ) : null}
    </div>
  );
}

function SkillPane({ id, candidates, onChanged, onDirty }: { id: string; candidates: string[]; onChanged: () => void; onDirty: (dirty: boolean) => void }): ReactNode {
  const { request, t, num, dateTime } = useApp();
  const detail = useRemote(`skill:${id}`, () => request({ method: 'skills.get', id }), true, true);
  const ids = { category: useId(), project: useId(), projects: useId(), rename: useId() };
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: 'ok' | 'bad'; text: string } | null>(null);
  const [rename, setRename] = useState(false);
  const [category, setCategory] = useState('');
  const [project, setProject] = useState('');
  const [viewing, setViewing] = useState<string | null>(null);

  if (detail.error && !detail.data) return <p className="notice" role="alert">{t('common.error')} {detail.error}</p>;
  if (!detail.data) return <p className="page-intro" role="status">{t('common.loading')}</p>;
  const value = detail.data;
  const skill = value.skill;

  const finish = (reply: { ok: true } | { ok: false; error: string }, okText: string): void => {
    setBusy(false);
    if (reply.ok) { setMessage({ tone: 'ok', text: okText }); detail.reload(); onChanged(); } else setMessage({ tone: 'bad', text: t('skills.actionFailed', { error: reply.error }) });
  };
  const setEnabled = (enabled: boolean, mode: 'flag' | 'rename'): void => {
    setBusy(true); setMessage(null);
    void request({ method: 'skills.setEnabled', id, enabled, mode }).then((reply) => finish(reply, t(enabled ? 'skills.enabledDone' : 'skills.disabledDone')));
  };
  const setCategories = (categories: string[], after?: () => void): void => {
    setBusy(true); setMessage(null);
    void request({ method: 'skills.setCategories', id, categories }).then((reply) => { finish(reply, t('skills.changeSaved')); if (reply.ok) after?.(); });
  };
  const setProjects = (projects: string[], after?: () => void): void => {
    setBusy(true); setMessage(null);
    void request({ method: 'skills.setProjects', id, projects }).then((reply) => { finish(reply, t('skills.changeSaved')); if (reply.ok) after?.(); });
  };
  const nextCategories = addCategory(skill.categories, category);
  const nextProjects = addProject(skill.projects, project);

  return (
    <div className="stack">
      <div className="detail-head">
        <h3 dir="auto">{skill.name}</h3>
        <StateBadge skill={skill} />
        {!skill.writable ? <Badge tone="idle">{t('skills.rootReadOnly')}</Badge> : null}
      </div>
      {skill.description ? <p dir="auto">{skill.description}</p> : null}
      <p className="notice" role="note">{t('skills.untrusted')}</p>
      {!skill.valid ? <p className="notice" role="alert">{t('skills.invalidNote', { reason: skill.problem ?? t('common.dash') })}</p> : null}
      {!skill.writable ? <p className="muted">{t('skills.readOnlyNote')}</p> : null}
      <dl className="kv">
        <dt>{t('skills.folder')}</dt><dd className="ltr mono skills-path">{skill.path}</dd>
        <dt>{t('skills.root')}</dt><dd>{skill.root}</dd>
        <dt>{t('skills.version')}</dt><dd className="ltr">{skill.version ?? t('common.dash')}</dd>
        <dt>{t('skills.frontCategory')}</dt><dd dir="auto">{skill.category ?? t('common.dash')}</dd>
        <dt>{t('skills.tags')}</dt><dd>{skill.tags.length > 0 ? <span className="chips">{skill.tags.map((tag) => <span className="chip" dir="auto" key={tag}>{tag}</span>)}</span> : t('common.dash')}</dd>
        <dt>{t('skills.manifestFile')}</dt><dd className="ltr mono">{skill.manifest}</dd>
        <dt>{t('skills.modified')}</dt><dd>{skill.modifiedAt ? <time dateTime={skill.modifiedAt}>{dateTime(skill.modifiedAt)}</time> : t('common.dash')}</dd>
        <dt>{t('skills.size')}</dt><dd>{t('skills.bytes', { n: num(skill.size) })}</dd>
      </dl>
      {skill.warnings.length > 0 ? (<><h4>{t('skills.warnings')}</h4><ul className="skills-bullets">{skill.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul></>) : null}

      {skill.valid ? (
        <div className="stack">
          {skill.disabledOnDisk ? (
            <>
              <p className="muted">{t('skills.diskNote')}</p>
              {skill.writable ? <div><button type="button" className="btn" onClick={() => setEnabled(true, 'rename')} disabled={busy}>{t('skills.enableRestore')}</button></div> : null}
            </>
          ) : skill.enabled ? (
            <>
              {skill.writable ? <label className="switch-row" htmlFor={ids.rename}><input id={ids.rename} type="checkbox" checked={rename} onChange={(event) => setRename(event.target.checked)} /><span>{t('skills.alsoRename')}</span></label> : null}
              <div><button type="button" className="btn" onClick={() => setEnabled(false, rename && skill.writable ? 'rename' : 'flag')} disabled={busy}>{t('skills.disable')}</button></div>
            </>
          ) : <div><button type="button" className="btn" onClick={() => setEnabled(true, 'flag')} disabled={busy}>{t('skills.enable')}</button></div>}
        </div>
      ) : null}
      {message ? <p className={message.tone === 'bad' ? 'notice' : 'muted'} role={message.tone === 'bad' ? 'alert' : 'status'}>{message.text}</p> : null}

      <h4>{t('skills.requirements')}</h4>
      <p className="muted">{t('skills.requirementsIntro')}</p>
      <Requirements items={value.toolRequirements} />
      {skill.requires.length > 0 ? (<><h4>{t('skills.requires')}</h4><ul className="skills-bullets">{skill.requires.map((item) => <li key={item} className="ltr mono">{item}</li>)}</ul></>) : null}

      <h4>{t('skills.categories')}</h4>
      <p className="muted">{t('skills.categoriesIntro')}</p>
      {skill.categories.length > 0 ? (
        <ul className="chips">{skill.categories.map((item) => (
          <li key={item} className="chip skills-chip"><span dir="auto">{item}</span>
            <button type="button" className="btn-ghost skills-chip-remove" aria-label={t('skills.categoryRemove', { name: item })} disabled={busy} onClick={() => setCategories(skill.categories.filter((entry) => entry !== item))}>×</button>
          </li>))}
        </ul>
      ) : <p className="muted">{t('skills.categoriesNone')}</p>}
      <form className="row" onSubmit={(event) => { event.preventDefault(); if (nextCategories && !busy) setCategories(nextCategories, () => setCategory('')); }}>
        <label className="visually-hidden" htmlFor={ids.category}>{t('skills.categoryNew')}</label>
        <input id={ids.category} className="input" dir="auto" maxLength={40} value={category} placeholder={t('skills.categoryNew')} onChange={(event) => setCategory(event.target.value)}
          aria-invalid={category.trim() !== '' && !nextCategories} />
        <button type="submit" className="btn" disabled={!nextCategories || busy}>{t('skills.categoryAdd')}</button>
      </form>
      {category.trim() !== '' && !nextCategories ? <p className="muted">{t('skills.categoryInvalid')}</p> : null}

      <h4>{t('skills.projects')}</h4>
      <p className="muted">{t('skills.projectsIntro')}</p>
      {skill.projects.length > 0 ? (
        <ul className="plain-list">{skill.projects.map((path) => (
          <li key={path}><span className="grow ltr mono skills-path">{path}</span>
            <button type="button" className="btn" aria-label={t('skills.projectRemove', { path })} disabled={busy} onClick={() => setProjects(skill.projects.filter((entry) => entry !== path))}>×</button>
          </li>))}
        </ul>
      ) : <p className="muted">{t('skills.projectsNone')}</p>}
      <form className="row" onSubmit={(event) => { event.preventDefault(); if (nextProjects && !busy) setProjects(nextProjects, () => setProject('')); }}>
        <label className="visually-hidden" htmlFor={ids.project}>{t('skills.projectNew')}</label>
        <input id={ids.project} className="input wide ltr" dir="ltr" list={ids.projects} value={project} placeholder={t('skills.projectNew')} spellCheck={false} onChange={(event) => setProject(event.target.value)}
          aria-invalid={project.trim() !== '' && !nextProjects} />
        <datalist id={ids.projects}>{candidates.filter((path) => !skill.projects.includes(path)).map((path) => <option key={path} value={path} />)}</datalist>
        <button type="submit" className="btn" disabled={!nextProjects || busy}>{t('skills.projectAdd')}</button>
      </form>
      {project.trim() !== '' && !nextProjects ? <p className="muted">{t('skills.projectInvalid')}</p> : null}

      <h4>{t('skills.files')}</h4>
      <ul className="plain-list skills-files">
        {value.files.map((file) => (
          <li key={file.path}>
            {file.text ? <button type="button" className="row-button ltr mono" aria-label={t('skills.fileView', { path: file.path })} aria-pressed={viewing === file.path} onClick={() => setViewing(file.path)}>{file.path}</button>
              : <span className="ltr mono">{file.path}</span>}
            <span className="muted">{t('skills.bytes', { n: num(file.size) })}</span>
            {file.script ? <Badge tone="warn">{t('skills.fileScript')}</Badge> : null}
            {!file.text ? <Badge tone="idle">{t('skills.fileBinary')}</Badge> : null}
          </li>
        ))}
      </ul>
      {value.hiddenFiles > 0 ? <p className="muted">{t('skills.filesHidden', { n: num(value.hiddenFiles) })}</p> : null}
      {value.filesTruncated ? <p className="muted">{t('skills.filesTruncated')}</p> : null}
      {viewing ? <FileViewer id={id} path={viewing} onClose={() => setViewing(null)} /> : null}

      <h4>{t('skills.manifestFile')}: <span className="ltr mono">{value.manifest.file}</span></h4>
      <Editor detail={value} onDirty={onDirty} onSaved={() => { detail.reload(); onChanged(); }} />
    </div>
  );
}

export function Skills(): ReactNode {
  const { state, request, t, num } = useApp();
  const online = state.link === 'online';
  const list = useRemote('skills', () => request({ method: 'skills.list' }), online, true);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<StateFilter>('all');
  const [category, setCategory] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const dirty = useRef(false);
  const onDirty = useCallback((value: boolean) => { dirty.current = value; }, []);
  const searchId = useId();
  const categoryId = useId();

  const overview = list.data;
  const skills = useMemo(() => (overview?.enabled ? overview.skills : []), [overview]);
  const shown = useMemo(() => filterSkills(skills, { query, state: filter, category }), [skills, query, filter, category]);

  if (!online) return <section className="card"><p className="notice" role="note">{t('common.notConnected')}</p></section>;
  if (list.error && !overview) return <section className="card"><p className="notice" role="alert">{t('common.error')} {list.error}</p></section>;
  if (!overview) return <section className="card"><p className="page-intro" role="status">{t('common.loading')}</p></section>;
  if (!overview.enabled) return <><p className="page-intro">{t('skills.intro')}</p><OffState overview={overview} /></>;

  const choose = (id: string): void => {
    if (id === selected) return;
    if (dirty.current) { setPending(id); return; }
    setSelected(id);
  };

  return (
    <>
      <p className="page-intro">{t('skills.intro')}</p>
      <Roots overview={overview} />
      <div className="toolbar">
        <div className="row">
          <label className="visually-hidden" htmlFor={searchId}>{t('skills.search')}</label>
          <input id={searchId} className="input" type="search" dir="auto" value={query} placeholder={t('skills.searchPlaceholder')} onChange={(event) => setQuery(event.target.value)} />
          <label className="visually-hidden" htmlFor={categoryId}>{t('skills.category')}</label>
          <select id={categoryId} className="input" value={category} onChange={(event) => setCategory(event.target.value)}>
            <option value="">{t('skills.categoryAll')}</option>
            {overview.categories.map((item) => <option key={item} value={item}>{item}</option>)}
          </select>
        </div>
        <Segmented<StateFilter> legend={t('skills.filterState')} value={filter} onChange={setFilter}
          options={[{ value: 'all', label: t('skills.filterAll') }, { value: 'enabled', label: t('skills.filterEnabled') }, { value: 'disabled', label: t('skills.filterDisabled') }, { value: 'invalid', label: t('skills.filterInvalid') }]} />
        <div className="row">
          <button type="button" className="btn" onClick={list.reload} disabled={list.loading}>{t('common.refresh')}</button>
          {overview.importDir && !importing ? <button type="button" className="btn" onClick={() => setImporting(true)}>{t('skills.import')}</button> : null}
        </div>
      </div>
      {!overview.importDir ? <p className="muted">{t('skills.importOff')}</p> : null}
      {list.error ? <p className="notice" role="alert">{t('common.error')} {list.error}</p> : null}
      {importing && overview.importDir ? <ImportPanel importDir={overview.importDir} onImported={list.reload} onClose={() => setImporting(false)} /> : null}

      {pending ? (
        <Confirm label={t('skills.discardConfirm')} text={t('skills.discardConfirm')} onEscape={() => setPending(null)}>
          <button type="button" className="btn" onClick={() => setPending(null)}>{t('skills.discardNo')}</button>
          <button type="button" className="btn btn-danger" onClick={() => { if (selected) draftStore.clear(selected); dirty.current = false; setSelected(pending); setPending(null); }}>{t('skills.discardYes')}</button>
        </Confirm>
      ) : null}

      <div className="split">
        <section className="card" aria-labelledby="skills-list-title">
          <h2 id="skills-list-title">{t('skills.list')}</h2>
          {skills.length === 0 ? (
            <div className="empty"><h2>{t('skills.empty')}</h2><p>{t('skills.emptyText')}</p></div>
          ) : (
            <>
              <p className="page-intro">{t('skills.count', { shown: num(shown.length), total: num(skills.length) })}</p>
              {shown.length === 0 ? <p className="page-intro">{t('skills.noMatch')}</p> : (
                <div className="table-wrap">
                  <table className="table skills-table">
                    <caption className="visually-hidden">{t('skills.list')}</caption>
                    <thead><tr><th scope="col">{t('skills.colName')}</th><th scope="col">{t('skills.colRoot')}</th><th scope="col">{t('skills.colState')}</th><th scope="col">{t('skills.colTools')}</th></tr></thead>
                    <tbody>
                      {shown.map((skill) => (
                        <tr key={skill.id} data-selected={selected === skill.id}>
                          <th scope="row">
                            <button type="button" className="row-button" dir="auto" aria-pressed={selected === skill.id} onClick={() => choose(skill.id)}>{skill.name}</button>
                            {skill.description ? <span className="skills-desc muted" dir="auto">{skill.description}</span> : null}
                          </th>
                          <td>{skill.root}</td>
                          <td><StateBadge skill={skill} /></td>
                          <td>{skill.tools.length === 0 ? <span className="muted">{t('skills.toolsNone')}</span> : skill.toolsUnavailable > 0 ? t('skills.toolsMissing', { n: num(skill.toolsUnavailable) }) : t('skills.toolsOk')}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          )}
        </section>

        <section className="card" aria-labelledby="skills-detail-title">
          <h2 id="skills-detail-title">{t('skills.detail')}</h2>
          {selected && skills.some((skill) => skill.id === selected)
            ? <SkillPane key={selected} id={selected} candidates={overview.projectCandidates} onChanged={list.reload} onDirty={onDirty} />
            : <p className="page-intro">{t('skills.pick')}</p>}
        </section>
      </div>
    </>
  );
}
