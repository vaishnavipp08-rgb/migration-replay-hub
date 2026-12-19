// Password sign-in: what an emailed link means, and the reset and change-password screens.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Session } from "@supabase/supabase-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChangePassword } from "@/components/idt/ChangePassword";
import { ResetPassword, ResetRequest } from "@/components/idt/ResetPassword";
import { supabase } from "@/integrations/supabase/client";
import { LINK_EXPIRED, PUBLIC_APP_URL, authSiteUrl, passwordProblem, readAuthLink, resetRedirectUrl } from "@/lib/idt/auth";

const session = { user: { id: "u1", email: "owner@example.com" } } as unknown as Session;
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("emailed password links", () => {
  it("recognises a reset link", () => {
    expect(readAuthLink("https://app.test/reset-password#access_token=a.b.c&refresh_token=r&type=recovery")).toEqual({ recovery: true, tokenHash: null, error: null });
    expect(readAuthLink("https://app.test/reset-password?token_hash=abc&type=recovery")).toEqual({ recovery: true, tokenHash: "abc", error: null });
  });

  it("reports an expired or used link instead of treating it as a reset", () => {
    const link = readAuthLink("https://app.test/#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired");
    expect(link).toEqual({ recovery: false, tokenHash: null, error: LINK_EXPIRED });
  });

  it("an ordinary address is neither", () => {
    expect(readAuthLink("https://app.test/markets/NIFTY?x=1")).toEqual({ recovery: false, tokenHash: null, error: null });
  });

  it("uses the configured public site for reset links", () => {
    vi.stubEnv("VITE_APP_URL", "https://desk.example.com/");
    expect(authSiteUrl()).toBe("https://desk.example.com");
    expect(resetRedirectUrl()).toBe("https://desk.example.com/reset-password");
    vi.unstubAllEnvs();
    expect(PUBLIC_APP_URL).toBe("https://migration-replay-hub.lovable.app");
  });

  it("needs 8 characters and two matching entries", () => {
    expect(passwordProblem("short", "short")).toMatch(/at least 8/);
    expect(passwordProblem("longenough1", "longenough2")).toMatch(/do not match/);
    expect(passwordProblem("longenough1", "longenough1")).toBeNull();
  });
});

describe("reset screens", () => {
  it("asks for the link to open this site's reset page", async () => {
    const spy = vi.spyOn(supabase.auth, "resetPasswordForEmail").mockResolvedValue({ data: {}, error: null });
    render(<ResetRequest />);
    type("Email", "  owner@example.com ");
    fireEvent.click(screen.getByRole("button", { name: "Send password link" }));
    await waitFor(() => expect(spy).toHaveBeenCalledWith("owner@example.com", { redirectTo: resetRedirectUrl() }));
    expect(await screen.findByRole("status")).toHaveTextContent(/newest email/);
  });

  it("refuses mismatched passwords, then saves a matching one and confirms", async () => {
    const spy = vi.spyOn(supabase.auth, "updateUser").mockResolvedValue({ data: { user: session.user }, error: null } as never);
    render(<ResetPassword session={session} linkError={null} onDone={() => {}} />);
    expect(screen.getByRole("heading", { name: "Set a new password" })).toBeInTheDocument();
    type("New password", "newPassword123");
    type("Confirm new password", "different123");
    fireEvent.click(screen.getByRole("button", { name: "Save new password" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/do not match/);
    expect(spy).not.toHaveBeenCalled();
    type("Confirm new password", "newPassword123");
    fireEvent.click(screen.getByRole("button", { name: "Save new password" }));
    await waitFor(() => expect(spy).toHaveBeenCalledWith({ password: "newPassword123" }));
    expect(await screen.findByRole("heading", { name: "Password saved" })).toBeInTheDocument();
  });

  it("shows no password form for an expired link, only a way to get a new one", () => {
    render(<ResetPassword session={session} linkError={LINK_EXPIRED} onDone={() => {}} />);
    expect(screen.getByRole("alert")).toHaveTextContent(/expired or was already used/);
    expect(screen.queryByLabelText("New password")).toBeNull();
    expect(screen.getByRole("button", { name: "Send password link" })).toBeInTheDocument();
    expect(screen.getByLabelText("Email")).toHaveValue("owner@example.com");
  });

  it("shows no password form to a visitor who is not signed in", () => {
    render(<ResetPassword session={null} linkError={null} onDone={() => {}} />);
    expect(screen.queryByLabelText("New password")).toBeNull();
    expect(screen.getByRole("button", { name: "Send password link" })).toBeInTheDocument();
  });
});

describe("change password in Settings", () => {
  it("sends the current password when one is typed", async () => {
    const spy = vi.spyOn(supabase.auth, "updateUser").mockResolvedValue({ data: { user: session.user }, error: null } as never);
    render(<ChangePassword />);
    fireEvent.click(screen.getByRole("button", { name: "Set or change password" }));
    type("Current password", "oldPassword1");
    type("New password", "newPassword123");
    type("Confirm new password", "newPassword123");
    fireEvent.click(screen.getByRole("button", { name: "Save password" }));
    await waitFor(() => expect(spy).toHaveBeenCalledWith({ password: "newPassword123", current_password: "oldPassword1" }));
    expect(await screen.findByRole("status")).toHaveTextContent(/Password saved/);
  });
});
