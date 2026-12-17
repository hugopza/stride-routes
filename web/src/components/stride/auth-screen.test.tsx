import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const auth = vi.hoisted(() => ({ signInWithPassword: vi.fn(), signUp: vi.fn(), signInWithOtp: vi.fn(), resetPasswordForEmail: vi.fn() }));
const settings = vi.hoisted(() => ({ open: true as boolean | null }));
vi.mock("@/lib/supabase/client", () => ({ getBrowserSupabase: () => ({ auth }) }));
vi.mock("@/lib/auth", async (original) => ({ ...(await original<typeof import("@/lib/auth")>()), signupOpen: async () => settings.open }));
import { AuthScreen } from "./auth-screen";

beforeEach(() => {
  settings.open = true;
  Object.values(auth).forEach((f) => f.mockReset());
});
const show = () => {
  const onSignedIn = vi.fn();
  render(<AuthScreen onSignedIn={onSignedIn} />);
  return { user: userEvent.setup(), onSignedIn };
};

describe("AuthScreen", () => {
  it("signs in, and explains a wrong password without leaving the form", async () => {
    auth.signInWithPassword.mockResolvedValueOnce({ data: {}, error: { code: "invalid_credentials" } }).mockResolvedValueOnce({ data: { session: {} }, error: null });
    const { user, onSignedIn } = show();
    await user.type(screen.getByLabelText("Correu electrònic"), "a@example.com");
    await user.type(screen.getByLabelText("Contrasenya"), "synthetic-1");
    await user.click(screen.getByRole("button", { name: "Entrar" }));
    expect((await screen.findByRole("alert")).textContent).toContain("no són correctes");
    expect(onSignedIn).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Entrar" }));
    await waitFor(() => expect(onSignedIn).toHaveBeenCalledOnce());
  });
  it("creates an account and asks to confirm it when there is no session yet", async () => {
    auth.signUp.mockResolvedValue({ data: { session: null }, error: null });
    const { user, onSignedIn } = show();
    await user.click(await screen.findByRole("button", { name: "Crear compte" }));
    await user.type(screen.getByLabelText("Correu electrònic"), "b@example.com");
    await user.type(screen.getByLabelText("Contrasenya"), "synthetic-2");
    await user.click(screen.getByRole("button", { name: "Crear compte" }));
    expect((await screen.findByRole("status")).textContent).toContain("b@example.com");
    expect(onSignedIn).not.toHaveBeenCalled();
  });
  it("does not offer an account while the project is closed", async () => {
    settings.open = false;
    show();
    expect(await screen.findByText("Ara mateix Stride no accepta comptes nous.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Crear compte" })).toBeNull();
  });
  it("recovers the password and never creates an account from a link", async () => {
    auth.resetPasswordForEmail.mockResolvedValue({ error: null });
    auth.signInWithOtp.mockResolvedValue({ error: { code: "otp_disabled" } });
    const { user } = show();
    await user.type(screen.getByLabelText("Correu electrònic"), "c@example.com");
    await user.click(screen.getByRole("button", { name: "Entrar amb un enllaç al correu" }));
    await screen.findByText(/Si c@example.com té compte/);
    expect(auth.signInWithOtp.mock.calls[0][0].options.shouldCreateUser).toBe(false);
    await user.click(screen.getByRole("button", { name: "Tornar a l'entrada" }));
    await user.click(screen.getByRole("button", { name: "He oblidat la contrasenya" }));
    await user.click(screen.getByRole("button", { name: "Enviar l'enllaç" }));
    await screen.findByText(/canviar la contrasenya/);
    expect(auth.resetPasswordForEmail.mock.calls[0][1].redirectTo).toContain("/auth/callback?next=/auth/nova-contrasenya");
  });
});
