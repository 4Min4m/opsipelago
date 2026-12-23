import { useState } from 'react';
import { Alert, Text, type Ctx } from './common';

/** The OAuth server's pages: choose a provider, sign in, and show a token for the terminal. */
export function SignIn({ ctx }: { ctx: Ctx }) {
  return <div className="ocp-auth">{ctx.p.page === 'token' ? <Token ctx={ctx} /> : ctx.p.provider ? <Login key={ctx.p.provider} ctx={ctx} /> : <Providers ctx={ctx} />}</div>;
}

const loginUrl = (ctx: Ctx, provider: string) => `/login/${encodeURIComponent(provider)}?then=${encodeURIComponent(ctx.p.then)}`;

function Providers({ ctx }: { ctx: Ctx }) {
  return (
    <div className="ocp-auth-card">
      <h1>Log in with…</h1>
      {(ctx.p.providers as string[]).map((name) => (
        <button key={name} type="button" className="ocp-btn primary wide" onClick={() => ctx.navigate(loginUrl(ctx, name))}>
          {name}
        </button>
      ))}
      {!ctx.p.providers.length && <p>No identity provider is configured.</p>}
    </div>
  );
}

function Login({ ctx }: { ctx: Ctx }) {
  const [user, setUser] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  return (
    <form
      className="ocp-auth-card"
      onSubmit={(e) => {
        e.preventDefault();
        const r = ctx.api('POST', loginUrl(ctx, ctx.p.provider), { username: user, password }, { read: true });
        if (r.ok) ctx.navigate((r.data as { then: string }).then);
        else setError(r.error);
      }}
    >
      <h1>Log in to your account</h1>
      <p className="ocp-muted">Identity provider: {ctx.p.provider}</p>
      {error && <Alert tone="error" title={error} />}
      <Text label="Username" value={user} set={setUser} />
      <Text label="Password" type="password" value={password} set={setPassword} />
      <button type="submit" className="ocp-btn primary wide">
        Log in
      </button>
    </form>
  );
}

function Token({ ctx }: { ctx: Ctx }) {
  const [shown, setShown] = useState<{ token: string; server: string }>();
  if (!shown)
    return (
      <div className="ocp-auth-card">
        <button
          type="button"
          className="ocp-link"
          onClick={() => {
            const r = ctx.api('POST', '/oauth/token/display', undefined, { read: true });
            if (r.ok) setShown(r.data as { token: string; server: string });
            else ctx.notify(r.error);
          }}
        >
          Display Token
        </button>
      </div>
    );
  return (
    <div className="ocp-auth-card wide">
      <h1>Your API token is</h1>
      <code>{shown.token}</code>
      <h2>Log in with this token</h2>
      <pre aria-label="Login command">{`oc login --token=${shown.token} --server=${shown.server}`}</pre>
      <h2>Use this token directly against the API</h2>
      <pre>{`curl -H "Authorization: Bearer ${shown.token}" "${shown.server}/apis/user.openshift.io/v1/users/~"`}</pre>
      <button type="button" className="ocp-link" onClick={() => setShown(undefined)}>
        Request another token
      </button>
    </div>
  );
}
