import { useState } from "react";
import { useNavigate } from "react-router";
import { api, session } from "../lib/api";
import { Ember } from "../components/Ember";
import { Button } from "../components/ui";

export function Login() {
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const navigate = useNavigate();

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    try {
      const res = await api<{ token: string; name: string }>("/api/auth/login", { body: { name } });
      session.set(res.token, res.name);
      navigate("/");
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <div className="grid min-h-screen place-items-center bg-[radial-gradient(ellipse_at_top,rgba(255,122,47,.12),transparent_60%)] px-4">
      <form onSubmit={submit} className="w-full max-w-sm space-y-6 text-center">
        <div className="flex justify-center">
          <Ember mood="calm" size={110} />
        </div>
        <div>
          <h1 className="text-3xl font-bold tracking-tight">Pulse</h1>
          <p className="mt-1 text-sm text-zinc-400">The incident war room, with Ember on call beside you.</p>
        </div>
        <div className="space-y-2 text-left">
          <label htmlFor="name" className="text-xs font-medium uppercase tracking-wide text-zinc-500">
            Your name
          </label>
          <input
            id="name"
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Riley"
            className="w-full rounded-md bg-zinc-900 px-3 py-2 ring-1 ring-zinc-700 outline-none focus:ring-orange-400"
          />
          {error && <p className="text-sm text-red-400">{error}</p>}
        </div>
        <Button variant="ember" className="w-full py-2" disabled={name.trim().length < 2}>
          Join the on-call rotation
        </Button>
        <p className="text-xs text-zinc-600">Demo sign-in: name only. Swap in SSO (OIDC) for production.</p>
      </form>
    </div>
  );
}
