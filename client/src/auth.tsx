import { useState } from 'react';
import { getLang, setLang, t, errorText, type Lang } from './i18n';
import { api, go, useLoad, useRoute } from './lib';
import { Field, Form, Notice, PinInput, Tabs } from './ui';

export const Brand = () => <div className="brand">
  <img src="/logo.png" alt="" onError={(e) => { e.currentTarget.style.display = 'none'; }} />{/* official logo file, if HR/IT supply one */}
  <span>MMRC Café</span>
</div>;
export const LangPicker = ({ onChange }: { onChange: () => void }) => <select className="lang" aria-label="Language" value={getLang()}
  onChange={(e) => { setLang(e.target.value as Lang); onChange(); }}><option value="en">English</option><option value="hi">हिन्दी</option><option value="mr">मराठी</option></select>;

export function SignIn({ message, onDone }: { message: string; onDone: () => void }) {
  const { path, query } = useRoute();
  const options = useLoad<{ microsoft: boolean; testLogin: boolean }>('/api/auth/options');
  const [tab, setTab] = useState<'office' | 'activate'>(path === '/activate' ? 'activate' : 'office');
  const [pin, setPin] = useState(''), [pin2, setPin2] = useState('');
  const [, redraw] = useState(0);
  const error = query.get('error');
  const done = () => { if (path === '/activate') go('/', true); onDone(); };
  return <main className="narrow signin">
    <header className="signin-head"><Brand /><LangPicker onChange={() => redraw((n) => n + 1)} /></header>
    {message === 'SIGNED_IN_ELSEWHERE' && <Notice kind="warn">{t('elsewhere')}. {t('notYou')}</Notice>}
    {error && <Notice kind="error">{errorText({ code: error })}</Notice>}
    <Tabs value={tab} onChange={setTab} options={[['office', t('signIn')], ['activate', t('activation')]]} />
    {tab === 'office' ? <>
      {options.data?.microsoft && <a className="btn primary wide" href="/auth/microsoft"
        onClick={() => { try { sessionStorage.setItem('next', location.pathname + location.search); } catch { /* fine */ } }}>{t('microsoft')}</a>}
      <Form submit={t('signIn')} reset={false} onSubmit={async (d) => { await api('/auth/login', { body: d }); done(); }}>
        <Field label={t('userId')}><input name="userId" autoComplete="username" autoCapitalize="none" required /></Field>
        <Field label={t('password')}><input name="password" type="password" autoComplete="current-password" required /></Field>
      </Form>
      {options.data?.testLogin && <Form title="Development sign-in (this computer only)" submit="Test sign-in" kind="ghost" onSubmit={async (d) => { await api('/auth/test-login', { body: d }); done(); }}>
        <Field label="Office email"><input name="email" type="email" required /></Field>
      </Form>}
    </> : <Form submit={t('activate')} reset={false} onSubmit={async (d) => {
      if (pin !== pin2) throw new Error(t('pinMismatch'));
      await api('/auth/activate', { body: { empCode: d.empCode, code: d.code, pin } });
      done();
    }}>
      <Field label={t('staffCode')}><input name="empCode" defaultValue={query.get('emp') ?? ''} autoCapitalize="characters" required /></Field>
      <Field label={t('codeOnSlip')}><input name="code" autoCapitalize="characters" autoComplete="off" required maxLength={12} /></Field>
      <PinInput label={t('choosePin')} value={pin} onChange={setPin} />
      <PinInput label={t('confirmPin')} value={pin2} onChange={setPin2} />
    </Form>}
  </main>;
}

export function ChangePassword({ mustChange, onDone }: { mustChange: boolean; onDone: () => void }) {
  return <Form title={mustChange ? 'Set your own password' : 'Change password'} submit="Save password" onSubmit={async (d) => {
    if (d.password !== d.again) throw new Error('The two passwords do not match.');
    await api('/api/change-password', { body: { password: d.password, ...(mustChange ? {} : { current: d.current }) } });
    onDone();
    return 'Password saved.';
  }}>
    {!mustChange && <Field label="Current password"><input name="current" type="password" autoComplete="current-password" required /></Field>}
    <Field label="New password" hint="At least 10 characters."><input name="password" type="password" autoComplete="new-password" minLength={10} required /></Field>
    <Field label="New password again"><input name="again" type="password" autoComplete="new-password" minLength={10} required /></Field>
  </Form>;
}

/** First use (section 12.1): set the 4-digit PIN, add the cabin, add to the home screen. */
export function SetPin({ supportStaff, onDone }: { supportStaff: boolean; onDone: () => void }) {
  const [pin, setPin] = useState(''), [pin2, setPin2] = useState('');
  return <main className="narrow"><Brand />
    <Form title={t('choosePin')} submit={t('save')} reset={false} onSubmit={async (d) => {
      if (pin !== pin2) throw new Error(t('pinMismatch'));
      await api('/api/me/pin', { body: { pin } });
      if (d.cabin) await api('/api/me/profile', { method: 'PUT', body: { cabin: d.cabin } });
      onDone();
    }}>
      <PinInput label={t('choosePin')} value={pin} onChange={setPin} auto />
      <PinInput label={t('confirmPin')} value={pin2} onChange={setPin2} />
      {!supportStaff && <Field label={t('cabin')}><input name="cabin" maxLength={40} /></Field>}
      <p className="hint">{t('addHome')}</p>
    </Form>
  </main>;
}
