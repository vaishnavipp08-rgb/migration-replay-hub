import { createClient } from "@supabase/supabase-js";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SetPasswordScreen, SignIn } from "@/components/idt/SignIn";
import { useSessionState } from "@/hooks/use-session";

function RecoveryHarness() {
  const { session, passwordRecovery, authUrlError, clearPasswordRecovery, clearAuthUrlError } = useSessionState();
  if (session === undefined) return <div>Loading</div>;
  if (passwordRecovery && session) return <SetPasswordScreen onDone={clearPasswordRecovery} />;
  if (session === null) return <SignIn initialError={authUrlError} onClearInitialError={clearAuthUrlError} />;
  return <div>Dashboard</div>;
}

describe("Authentication and password recovery UI", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    window.history.replaceState(null, "", "/");
  });

  it("shows clear reset guidance when signInWithPassword returns Invalid login credentials", async () => {
    const { supabase } = await import("@/integrations/supabase/client");
    const spy = vi.spyOn(supabase.auth, "signInWithPassword").mockResolvedValue({
      data: { user: null, session: null },
      error: Object.assign(new Error("Invalid login credentials"), {
        name: "AuthApiError",
        status: 400,
        code: "invalid_credentials",
      }) as never,
    });

    render(<SignIn />);
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "  owner@example.com  " } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "wrongpass123" } });
    fireEvent.submit(screen.getByRole("button", { name: "Sign in" }).closest("form")!);

    await waitFor(() => expect(spy).toHaveBeenCalledWith({ email: "owner@example.com", password: "wrongpass123" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/Reset or set password/i);
  });

  it("submits password reset email via Supabase resetPasswordForEmail", async () => {
    const { supabase } = await import("@/integrations/supabase/client");
    const spy = vi.spyOn(supabase.auth, "resetPasswordForEmail").mockResolvedValue({ data: {}, error: null });

    render(<SignIn />);
    fireEvent.click(screen.getByRole("button", { name: /Forgot or never set a password/i }));
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "owner@example.com" } });
    fireEvent.submit(screen.getByRole("button", { name: "Send password reset link" }).closest("form")!);

    await waitFor(() => expect(spy).toHaveBeenCalledWith("owner@example.com", { redirectTo: window.location.origin }));
    expect(await screen.findByRole("status")).toHaveTextContent(/Password reset instructions have been sent/i);
  });

  it("warns when Create account is attempted for an existing email (identities: [])", async () => {
    const { supabase } = await import("@/integrations/supabase/client");
    vi.spyOn(supabase.auth, "signUp").mockResolvedValue({
      data: { user: { id: "u1", identities: [] } as never, session: null },
      error: null,
    });

    render(<SignIn />);
    fireEvent.click(screen.getByRole("button", { name: /Create an account/i }));
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "owner@example.com" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "password123" } });
    fireEvent.submit(screen.getByRole("button", { name: "Create account" }).closest("form")!);

    expect(await screen.findByRole("status")).toHaveTextContent(/already exists/i);
  });

  it("shows SetPasswordScreen on PASSWORD_RECOVERY, saves new password with confirmation, and enters app", async () => {
    const { supabase } = await import("@/integrations/supabase/client");
    const fakeSession = {
      access_token: "rec.jwt.tok",
      token_type: "bearer",
      expires_in: 3600,
      refresh_token: "rec-refresh",
      user: { id: "owner-1", email: "owner@example.com", aud: "authenticated", role: "authenticated" },
    } as never;

    vi.spyOn(supabase.auth, "onAuthStateChange").mockImplementation((cb) => {
      setTimeout(() => cb("PASSWORD_RECOVERY", fakeSession), 0);
      return { data: { subscription: { unsubscribe: () => {} } } } as never;
    });
    vi.spyOn(supabase.auth, "getSession").mockResolvedValue({ data: { session: fakeSession }, error: null });
    const updateSpy = vi.spyOn(supabase.auth, "updateUser").mockResolvedValue({
      data: { user: { id: "owner-1" } as never },
      error: null,
    });

    render(<RecoveryHarness />);

    const pwInput = await screen.findByLabelText("New password");
    fireEvent.change(pwInput, { target: { value: "newsecret123" } });
    fireEvent.change(screen.getByLabelText("Confirm password"), { target: { value: "newsecret123" } });
    fireEvent.submit(screen.getByRole("button", { name: "Save password" }).closest("form")!);

    await waitFor(() => expect(updateSpy).toHaveBeenCalledWith({ password: "newsecret123" }));
    expect(await screen.findByRole("status")).toHaveTextContent(/Your new password has been saved/i);

    fireEvent.click(screen.getByRole("button", { name: "Continue to Trading Desk" }));
    expect(await screen.findByText("Dashboard")).toBeInTheDocument();
  });

  it("handles expired recovery link URL errors and allows retrying password reset", async () => {
    const { supabase } = await import("@/integrations/supabase/client");
    vi.spyOn(supabase.auth, "onAuthStateChange").mockReturnValue({
      data: { subscription: { unsubscribe: () => {} } },
    } as never);
    vi.spyOn(supabase.auth, "getSession").mockResolvedValue({ data: { session: null }, error: null });

    window.history.replaceState(
      null,
      "",
      "/#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired",
    );

    render(<RecoveryHarness />);

    expect(await screen.findByRole("alert")).toHaveTextContent(/expired or was already used/i);
    expect(screen.getByRole("button", { name: "Send password reset link" })).toBeInTheDocument();
  });

  it("lets user recover to SignIn if SetPasswordScreen updateUser fails", async () => {
    const { supabase } = await import("@/integrations/supabase/client");
    vi.spyOn(supabase.auth, "updateUser").mockResolvedValue({
      data: { user: null } as never,
      error: Object.assign(new Error("Auth session missing!"), { name: "AuthSessionMissingError", status: 400 }) as never,
    });
    const signOutSpy = vi.spyOn(supabase.auth, "signOut").mockResolvedValue({ error: null });
    const onDone = vi.fn();

    render(<SetPasswordScreen onDone={onDone} />);
    fireEvent.change(screen.getByLabelText("New password"), { target: { value: "newsecret123" } });
    fireEvent.change(screen.getByLabelText("Confirm password"), { target: { value: "newsecret123" } });
    fireEvent.submit(screen.getByRole("button", { name: "Save password" }).closest("form")!);

    expect(await screen.findByRole("alert")).toHaveTextContent(/Auth session missing!/i);
    fireEvent.click(screen.getByRole("button", { name: /Back to Sign in/i }));
    await waitFor(() => expect(signOutSpy).toHaveBeenCalledTimes(1));
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it("handles real GoTrueClient recovery hash, password update, reload persistence, and sign-out", async () => {
    const mem = new Map<string, string>();
    const storage = {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => {
        mem.set(k, v);
      },
      removeItem: (k: string) => {
        mem.delete(k);
      },
    };
    const fakeJwt = [
      Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url"),
      Buffer.from(JSON.stringify({ sub: "owner-1", role: "authenticated", exp: Math.floor(Date.now() / 1000) + 3600 })).toString("base64url"),
      "sig",
    ].join(".");

    let updatedPassword = "";
    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/auth/v1/user") && init?.method === "PUT") {
        const body = JSON.parse(String(init.body ?? "{}"));
        updatedPassword = body.password;
        return new Response(
          JSON.stringify({ id: "owner-1", email: "owner@example.com", aud: "authenticated", role: "authenticated" }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/auth/v1/token")) {
        return new Response(
          JSON.stringify({
            access_token: fakeJwt,
            token_type: "bearer",
            expires_in: 3600,
            refresh_token: "refresh-token-1",
            user: { id: "owner-1", email: "owner@example.com", aud: "authenticated", role: "authenticated" },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/auth/v1/logout")) {
        return new Response(null, { status: 204 });
      }
      return new Response(JSON.stringify({}), { status: 200, headers: { "content-type": "application/json" } });
    };

    window.history.replaceState(
      null,
      "",
      `/#access_token=${fakeJwt}&expires_in=3600&refresh_token=refresh-token-1&token_type=bearer&type=recovery`,
    );

    const opts = {
      global: { fetch: mockFetch },
      auth: { storage, storageKey: "sb-test-auth-rec", persistSession: true, autoRefreshToken: false },
    };

    const events: string[] = [];
    const client1 = createClient("https://auth.example.test", "sb_publishable_test", opts);
    client1.auth.onAuthStateChange((ev) => events.push(ev));

    await waitFor(() => expect(events).toContain("PASSWORD_RECOVERY"));
    const updateRes = await client1.auth.updateUser({ password: "newlyChosenPassword123" });
    expect(updateRes.error).toBeNull();
    expect(updatedPassword).toBe("newlyChosenPassword123");

    // Simulate page reload with a fresh Supabase client reading the persisted session
    const client2 = createClient("https://auth.example.test", "sb_publishable_test", opts);
    const restored = await client2.auth.getSession();
    expect(restored.data.session?.user.id).toBe("owner-1");

    const out = await client2.auth.signOut();
    expect(out.error).toBeNull();
    const afterOut = await client2.auth.getSession();
    expect(afterOut.data.session).toBeNull();
  });
});
